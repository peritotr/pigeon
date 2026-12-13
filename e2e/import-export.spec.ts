import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, responseJson, send } from './helpers';

test('imports a DevTools-style cURL command and sends it', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('cURL command').fill(
    `curl '${ECHO}/api/orders?page=2' \\\n  -H 'authorization: Bearer abc' \\\n  -b 'session=1' \\\n  --data-raw $'{"note":"it\\'s ok"}'`,
  );
  await expect(dialog.getByText('Parsed')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import Request' }).click();
  await send(page);
  await expectStatus(page, '200 OK');
  const body = await responseJson<{ method: string; query: Record<string, string>; headers: Record<string, string>; body: string }>(page);
  expect(body.method).toBe('POST');
  expect(body.query.page).toBe('2');
  expect(body.headers.authorization).toBe('Bearer abc');
  expect(body.headers.cookie).toBe('session=1');
  expect(JSON.parse(body.body)).toEqual({ note: "it's ok" });
});

test('imports a Postman collection from a file and exports it again', async ({ page }) => {
  await openApp(page);
  const collection = {
    info: { name: 'Echo API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    variable: [{ key: 'base', value: ECHO }],
    auth: { type: 'bearer', bearer: [{ key: 'token', value: 'pm-token' }] },
    item: [{ name: 'Things', item: [{ name: 'List Things', request: { method: 'GET', url: '{{base}}/things' } }] }],
  };
  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Postman v2.1 JSON' }).click();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Drop a Postman collection/ }).click();
  await (await chooser).setFiles({ name: 'echo.postman_collection.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(collection)) });
  await expect(dialog.getByText('1 Request')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import Collection' }).click();
  await expect(page.getByRole('treeitem', { name: /Echo API/ })).toBeVisible();

  // The collection variables became an environment; select it and send the inherited-auth request.
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('combobox').fill('switch echo');
  await page.keyboard.press('Enter');
  await page.getByRole('treeitem', { name: /Things/ }).first().click();
  await page.getByRole('treeitem', { name: /List Things/ }).click();
  await send(page);
  await expectStatus(page, '200 OK');
  const body = await responseJson<{ path: string; headers: Record<string, string> }>(page);
  expect(body.path).toBe('/things');
  expect(body.headers.authorization).toBe('Bearer pm-token');

  const download = page.waitForEvent('download');
  await page.getByRole('treeitem', { name: /Echo API/ }).first().locator('> div').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Export as Postman/ }).click();
  const file = await (await download).path();
  const exported = JSON.parse(await readFile(file, 'utf8'));
  expect(exported.info.name).toBe('Echo API');
  expect(exported.auth.type).toBe('bearer');
  expect(exported.item[0].item[0].request.url.raw).toBe('{{base}}/things');
});
