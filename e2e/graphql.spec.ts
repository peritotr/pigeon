import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, pickMethod, responseJson, send, setUrl } from './helpers';

test('GraphQL: fetch schema, schema-aware completion and a query with variables', async ({ page }) => {
  await openApp(page);
  await pickMethod(page, 'POST');
  await setUrl(page, `${ECHO}/graphql`);
  const request = page.locator('section[aria-label="Request"]');
  await request.getByRole('tab', { name: /^Body/ }).click();
  await request.getByRole('radio', { name: 'graphql' }).click();

  await request.getByRole('button', { name: 'Fetch Schema' }).click();
  await expect(request.getByText(/Schema: \d+ types/)).toBeVisible();

  const query = request.locator('.cm-content').first();
  await query.click();
  await page.keyboard.type('query U($id: Int!) { us');
  await expect(page.locator('.cm-tooltip-autocomplete').getByText('user', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.type('er(id: $id) { name } }');
  await request.locator('.cm-content').nth(1).fill('{"id": 1}');

  await send(page);
  await expectStatus(page, '200 OK');
  expect(await responseJson(page)).toEqual({ data: { user: { name: 'Ayşe' } } });
});
