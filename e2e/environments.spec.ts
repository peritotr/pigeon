import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, responseJson, send, setUrl } from './helpers';

test('environment variables resolve, tests run and captures update the environment', async ({ page }) => {
  await openApp(page);

  // Define {{base}} in Development and activate it.
  await page.getByRole('button', { name: /No Environment/ }).click();
  await page.getByRole('button', { name: 'Manage Environments…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /Development/ }).click();
  await dialog.getByRole('button', { name: '+ Add Variable' }).click();
  await dialog.getByLabel('Variable', { exact: true }).last().fill('base');
  await dialog.getByLabel('Value', { exact: true }).last().fill(ECHO);
  await dialog.getByRole('button', { name: 'Set as Active' }).click();
  await dialog.getByRole('button', { name: /Save Changes/ }).click();
  await expect(page.getByRole('button', { name: /Development/ })).toBeVisible();

  await setUrl(page, '{{base}}/items/{{item_id}}');
  const request = page.locator('section[aria-label="Request"]');
  await request.getByRole('tab', { name: /^Tests/ }).click();
  await request.getByRole('button', { name: '+ Add Assertion' }).click();
  await request.getByLabel('Expected').fill('200');
  await request.getByRole('button', { name: '+ Add Capture' }).click();
  await request.getByLabel('Capture path').fill('$.id');
  await request.getByLabel('Variable name').fill('item_id');

  await send(page);
  await expectStatus(page, '200 OK');
  // {{item_id}} is not defined yet, so it is sent literally the first time.
  const first = await responseJson<{ path: string; id: number }>(page);
  expect(first.path).toBe('/items/%7B%7Bitem_id%7D%7D');
  await expect(page.getByRole('button', { name: 'Tests 1/1 Passed' })).toBeVisible();

  // The capture stored $.id in Development; the next send resolves it.
  await send(page);
  await expect.poll(async () => (await responseJson<{ path: string }>(page)).path).toBe(`/items/${first.id}`);
});

test('dynamic variables get a fresh value on every send', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/ids/{{$guid}}?ts={{$timestamp}}&n={{$randomInt}}`);
  // Built-ins are highlighted as known variables, not as unresolved ones.
  await expect(page.locator('span.text-danger', { hasText: '{{$guid}}' })).toHaveCount(0);

  await send(page);
  await expectStatus(page, '200 OK');
  const first = await responseJson<{ path: string; query: Record<string, string> }>(page);
  expect(first.path).toMatch(/^\/ids\/[0-9a-f-]{36}$/);
  expect(Number(first.query.ts)).toBeGreaterThan(1_700_000_000);
  expect(first.query.n).toMatch(/^\d+$/);

  await send(page);
  await expect.poll(async () => (await responseJson<{ path: string }>(page)).path).not.toBe(first.path);
});
