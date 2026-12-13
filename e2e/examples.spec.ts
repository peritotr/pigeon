import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, send, setUrl } from './helpers';

test('responses saved as examples persist, export as Postman responses, and need a saved request', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/status/404`);
  await send(page);
  await expectStatus(page, '404');

  // An unsaved tab cannot keep examples.
  await page.getByRole('button', { name: 'Save as Example' }).click();
  await expect(page.getByText(/Save the request to a collection first/)).toBeVisible();

  await page.keyboard.press('ControlOrMeta+s');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Missing thing');
  await dialog.getByLabel('Location').selectOption({ label: '+ New collection…' });
  await dialog.getByLabel('Collection').fill('Mockable');
  await dialog.getByRole('button', { name: /^Save/ }).click();

  await page.getByRole('button', { name: 'Save as Example' }).click();
  await expect(page.getByText(/Saved example "404 Not Found" to "Missing thing"/)).toBeVisible();
  const request = page.locator('section[aria-label="Request"]');
  await request.getByRole('tab', { name: /Examples/ }).click();
  await expect(request.getByRole('tab', { name: /Examples \(1\)/ })).toBeVisible();
  await expect(request.getByLabel('Example status')).toHaveValue('404');
  await request.getByLabel('Example name').fill('Not here');
  await request.getByLabel('Example status').fill('410');
  await expect(request.getByRole('list', { name: 'Examples' })).toContainText('410');
  await page.waitForTimeout(600); // example edits are saved after a short pause

  // Examples don't make the tab dirty and survive a reload.
  await expect(page.getByRole('tab', { name: /Missing thing/ })).not.toContainText('•');
  await page.reload();
  await page.getByRole('treeitem', { name: /Missing thing/ }).click();
  await request.getByRole('tab', { name: /Examples/ }).click();
  await expect(request.getByLabel('Example name')).toHaveValue('Not here');
  await expect(request.getByLabel('Example status')).toHaveValue('410');

  const download = page.waitForEvent('download');
  await page.getByRole('treeitem', { name: /Mockable/ }).first().locator('> div').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Export as Postman/ }).click();
  const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  expect(exported.item[0].response[0]).toMatchObject({ name: 'Not here', code: 410 });
  expect(JSON.parse(exported.item[0].response[0].body).path).toBe('/status/404');

  // The browser cannot listen on a port: the window points to the desktop app and the CLI.
  await page.getByRole('treeitem', { name: /Mockable/ }).first().locator('> div').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mock Server…' }).click();
  const mock = page.getByRole('dialog');
  await expect(mock.getByText('The mock server runs in the desktop app or with the CLI')).toBeVisible();
  await expect(mock.getByRole('region', { name: 'Mock routes' })).toContainText('/status/404');
  await expect(mock.getByRole('region', { name: 'Mock routes' })).toContainText('1 ex.');
});
