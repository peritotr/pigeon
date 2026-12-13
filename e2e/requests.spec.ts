import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { GRPC_URL, GRPC_WEB_URL } from './grpc-port';
import { expectStatus, openApp, pickMethod, response, responseJson, send, setUrl } from './helpers';

test('sends a GET through the proxy and shows status, headers and body', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/hello?x=1`);
  await expect(page.getByRole('row').filter({ has: page.getByLabel('Key') }).first().getByLabel('Key')).toHaveValue('x');
  await send(page);
  await expectStatus(page, '200 OK');
  const body = await responseJson<{ path: string; query: Record<string, string> }>(page);
  expect(body.path).toBe('/hello');
  expect(body.query).toEqual({ x: '1' });
  await response(page).getByRole('tab', { name: /Headers/ }).click();
  await expect(response(page).getByText('x-echo')).toBeVisible();
});

test('POST json body and headers arrive', async ({ page }) => {
  await openApp(page);
  await pickMethod(page, 'POST');
  await setUrl(page, `${ECHO}/orders`);
  await page.locator('section[aria-label="Request"]').getByRole('tab', { name: /^Body/ }).click();
  await page.getByRole('radio', { name: 'json' }).click();
  await page.locator('section[aria-label="Request"] .cm-content').fill('{"currency":"TRY"}');
  await send(page);
  await expectStatus(page, '200 OK');
  const body = await responseJson<{ method: string; body: string; headers: Record<string, string> }>(page);
  expect(body.method).toBe('POST');
  expect(JSON.parse(body.body)).toEqual({ currency: 'TRY' });
  expect(body.headers['content-type']).toBe('application/json');
});

test('tabs keep their own responses while a slow request finishes in the background', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/delay/1500`);
  await send(page);
  await page.getByRole('button', { name: 'New request' }).click();
  await setUrl(page, `${ECHO}/fast`);
  await send(page);
  await expectStatus(page, '200 OK');
  expect((await responseJson<{ path: string }>(page)).path).toBe('/fast');
  await page.getByRole('tab', { name: /delay/ }).click();
  await expect.poll(async () => (await responseJson<{ path: string }>(page).catch(() => ({ path: '' }))).path, { timeout: 5000 }).toBe('/delay/1500');
});

test('cancel stops a slow request', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/delay/10000`);
  await send(page);
  await expect(page.getByRole('button', { name: /Cancel/ }).first()).toBeVisible();
  await page.getByRole('button', { name: /Cancel/ }).first().click();
  await expect(response(page).getByText('CANCELLED').first()).toBeVisible({ timeout: 3000 });
});

test('connection refused shows the ECONNREFUSED state', async ({ page }) => {
  await openApp(page);
  await setUrl(page, 'http://localhost:4999/nothing');
  await send(page);
  await expect(response(page).getByText('Connection refused')).toBeVisible({ timeout: 10_000 });
});

test('cookie jar keeps a cookie set on a redirect and sends it back', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/set-cookie?v=jar-1`);
  await send(page);
  await expectStatus(page, '200 OK');
  const first = await responseJson<{ path: string; headers: Record<string, string> }>(page);
  expect(first.path).toBe('/after-login');
  expect(first.headers.cookie).toBe('sid=jar-1');

  await setUrl(page, `${ECHO}/later`);
  await send(page);
  await expect.poll(async () => (await responseJson<{ path: string; headers: Record<string, string> }>(page)).headers.cookie).toBe('sid=jar-1');

  // Settings lists the cookie (masked) and can delete it.
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('1 cookie stored on this device')).toBeVisible();
  await dialog.getByRole('button', { name: /^localhost/ }).click();
  await expect(dialog.getByText('sid', { exact: true })).toBeVisible();
  await dialog.screenshot({ path: test.info().outputPath('cookies.png') });
  await dialog.getByRole('button', { name: 'Delete cookie sid' }).click();
  await expect(dialog.getByText('0 cookies stored on this device')).toBeVisible();
  await page.keyboard.press('Escape');

  await send(page);
  await expect.poll(async () => (await responseJson<{ headers: Record<string, string> }>(page)).headers.cookie ?? null).toBeNull();
});

test('pre-request script changes the request, logs to the console tab and stops on errors', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/scripted`);
  const request = page.locator('section[aria-label="Request"]');
  await request.getByRole('tab', { name: /Pre-request/ }).click();
  const editor = request.getByLabel('Pre-request script').locator('.cm-content');
  await editor.click();
  await page.keyboard.insertText(
    [
      "pm.request.headers.upsert({ key: 'X-Sig', value: CryptoJS.HmacSHA256('abc', 'k').toString() });",
      "pm.request.url = pm.request.url + '?from=script';",
      "console.log('hello from', pm.info.requestName);",
    ].join('\n'),
  );
  await send(page);
  await expectStatus(page, '200 OK');
  const body = await responseJson<{ path: string; query: Record<string, string>; headers: Record<string, string> }>(page);
  expect(body.query.from).toBe('script');
  expect(body.headers['x-sig']).toBe(createHmac('sha256', 'k').update('abc').digest('hex'));

  await response(page).getByRole('tab', { name: /Console/ }).click();
  await expect(response(page).getByText(/^hello from /)).toBeVisible();

  // A failing script blocks the send and explains why.
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('undefinedFunction();');
  await send(page);
  await expect(response(page).getByText(/ReferenceError/).first()).toBeVisible();
  await response(page).getByRole('tab', { name: /Body/ }).click();
  await expect(response(page).getByText(/Pre-request script failed/)).toBeVisible();
});

test('Digest and AWS Signature auth', async ({ page }) => {
  await openApp(page);
  const request = page.locator('section[aria-label="Request"]');
  await setUrl(page, `${ECHO}/digest`);
  await request.getByRole('tab', { name: /^Auth/ }).click();
  await request.getByLabel('Type').selectOption({ label: 'Digest Auth' });
  await request.getByLabel('Username').fill('e2e');
  await request.getByLabel('Password').fill('secret');
  await send(page);
  await expectStatus(page, '200 OK');
  expect(await responseJson(page)).toEqual({ authenticated: true });

  await setUrl(page, `${ECHO}/aws/items?b=2&a=1`);
  await request.getByLabel('Type').selectOption({ label: 'AWS Signature' });
  await request.getByLabel('Access Key').fill('AKIDEXAMPLE');
  await request.getByLabel('Secret Key').fill('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY');
  await request.getByLabel('Service').fill('execute-api');
  await send(page);
  await expectStatus(page, '200 OK');
  const echoed = await responseJson<{ headers: Record<string, string> }>(page);
  expect(echoed.headers.authorization).toMatch(
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/execute-api\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/,
  );
  expect(echoed.headers['x-amz-date']).toMatch(/^\d{8}T\d{6}Z$/);
});

test('load test runs virtual users for the duration and checks thresholds', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/load/{{$randomInt}}`);
  await page.locator('[role="tab"][aria-selected="true"]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Load Test…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Virtual users').fill('3');
  await dialog.getByLabel('Duration').fill('2');
  await dialog.getByLabel('p95 below').fill('2000');
  await dialog.getByLabel('errors below').fill('1');
  await dialog.getByRole('button', { name: /Start/ }).click();
  await expect(dialog.getByText(/^Passed · \d+ requests in /)).toBeVisible({ timeout: 15_000 });
  await expect(dialog.getByText('✓ p95 < 2000 ms')).toBeVisible();
  await expect(dialog.getByText('✓ errors < 1%')).toBeVisible();
  const total = Number(await dialog.getByText('requests', { exact: true }).locator('..').locator('span').first().innerText());
  expect(total).toBeGreaterThan(5);
  await dialog.screenshot({ path: test.info().outputPath('load.png') });
});

test('gRPC through the web proxy: load services by reflection, invoke unary and streaming', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'HTTP method' }).click();
  await page.getByRole('option', { name: /gRPC/ }).click();
  await setUrl(page, GRPC_URL);
  const request = page.locator('section[aria-label="Request"]');
  await request.getByRole('button', { name: /Load Services/ }).click();
  await expect(request.getByLabel('Service')).toHaveValue('');
  await request.getByLabel('Service').selectOption('test.v1.Echo');
  await expect(request.getByLabel('Method')).toHaveValue('Say');
  await expect(request.getByText('unary')).toBeVisible();
  await expect(request.getByText('test.v1.SayRequest → test.v1.SayReply')).toBeVisible();

  // The editor got the message template; replace it.
  const editor = request.getByLabel('gRPC message').locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('{"name":"web"}');
  await request.getByRole('tab', { name: /Metadata/ }).click();
  await request.getByPlaceholder('Metadata key').first().fill('authorization');
  await request.getByPlaceholder('Value').first().fill('Bearer w3b');
  await send(page);
  await expect(response(page).getByText('OK', { exact: true })).toBeVisible({ timeout: 10_000 });
  expect(await responseJson(page)).toMatchObject({ text: 'hello web Bearer w3b', n: '1' });

  // Server streaming: the response is the list of messages.
  await request.getByRole('tab', { name: /^Message/ }).click();
  await request.getByLabel('Method').selectOption('Count');
  await expect(request.getByText('server streaming')).toBeVisible();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('{"times":2}');
  await send(page);
  await expect.poll(async () => (await responseJson<Array<{ text: string }>>(page)).map((m) => m.text)).toEqual(['#1', '#2']);

  // A gRPC error status is a response, not a failure.
  await request.getByLabel('Method').selectOption('Say');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('{"name":"missing"}');
  await send(page);
  await expect(response(page).getByText('NOT_FOUND: no such name')).toBeVisible();
});

test('gRPC interactive bidi stream: send messages one by one, replies arrive live, then end', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'HTTP method' }).click();
  await page.getByRole('option', { name: /gRPC/ }).click();
  await setUrl(page, GRPC_URL);
  const request = page.locator('section[aria-label="Request"]');
  await request.getByRole('button', { name: /Load Services/ }).click();
  await request.getByLabel('Service').selectOption('test.v1.Echo');
  await request.getByLabel('Method').selectOption('Chat');
  await expect(request.getByText('bidi streaming')).toBeVisible();
  await request.getByRole('button', { name: 'Open Stream' }).click();
  await expect(request.getByRole('button', { name: 'Send Message' })).toBeEnabled();

  const editor = request.getByLabel('gRPC message').locator('.cm-content');
  for (const name of ['first', 'second']) {
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(`{"name":"${name}"}`);
    await request.getByRole('button', { name: 'Send Message' }).click();
    // The reply shows up while the stream is still open.
    await expect(response(page).getByText(`re: ${name}`)).toBeVisible();
  }
  await expect(request.getByText('2 sent · 2 received')).toBeVisible();
  await request.getByRole('button', { name: 'End Stream' }).click();
  await expect(response(page).getByText('Status OK · 2 messages')).toBeVisible();
  await expect(request.getByRole('button', { name: 'Open Stream' })).toBeVisible();
});

test('gRPC-Web with uploaded .proto contents, and native gRPC from uploaded .proto in the browser', async ({ page }) => {
  const { PROTO } = await import('../server/src/testing/grpcTestServer');
  await openApp(page);
  await page.getByRole('button', { name: 'HTTP method' }).click();
  await page.getByRole('option', { name: /gRPC/ }).click();
  await setUrl(page, GRPC_WEB_URL);
  const request = page.locator('section[aria-label="Request"]');
  await request.getByLabel('Transport').selectOption('grpc-web');
  await expect(request.getByText(/gRPC-Web needs the service's .proto files/)).toBeVisible();
  await expect(request.getByRole('button', { name: /Load Services/ })).toBeDisabled();

  const chooser = page.waitForEvent('filechooser');
  await request.getByRole('button', { name: /Import .proto/ }).click();
  await (await chooser).setFiles({ name: 'echo.proto', mimeType: 'text/plain', buffer: Buffer.from(PROTO) });
  await expect(request.getByText('Schema: echo.proto (saved with the request)')).toBeVisible();
  await expect(request.getByLabel('Service')).toHaveValue('test.v1.Echo');
  const editor = request.getByLabel('gRPC message').locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('{"name":"browser"}');
  await send(page);
  await expect(response(page).getByText('OK', { exact: true })).toBeVisible({ timeout: 10_000 });
  expect(await responseJson(page)).toMatchObject({ text: 'web hello browser' });

  // Back to native gRPC on the reflection-less path: the uploaded contents go to the proxy.
  await request.getByLabel('Transport').selectOption('grpc');
  await setUrl(page, GRPC_URL);
  await send(page);
  await expect.poll(async () => (await responseJson<{ text: string }>(page)).text).toBe('hello browser ');
});

test('a gRPC request with a saved .proto schema loads its services by itself after a reload', async ({ page }) => {
  const { PROTO } = await import('../server/src/testing/grpcTestServer');
  await openApp(page);
  await page.getByRole('button', { name: 'HTTP method' }).click();
  await page.getByRole('option', { name: /gRPC/ }).click();
  await setUrl(page, GRPC_WEB_URL);
  const request = page.locator('section[aria-label="Request"]');
  await request.getByLabel('Transport').selectOption('grpc-web');
  const chooser = page.waitForEvent('filechooser');
  await request.getByRole('button', { name: /Import .proto/ }).click();
  await (await chooser).setFiles({ name: 'echo.proto', mimeType: 'text/plain', buffer: Buffer.from(PROTO) });
  await request.getByLabel('Method').selectOption('Count');
  // The open tab is restored from the saved session.
  await page.waitForTimeout(800);
  await page.reload();
  await expect(request.getByLabel('Method')).toHaveValue('Count', { timeout: 10_000 });
  await expect(request.getByText('server streaming')).toBeVisible();
});
