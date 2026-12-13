import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, send, setUrl } from './helpers';

test('saved requests, collections, history and open tabs survive a reload', async ({ page }) => {
  await openApp(page);
  await setUrl(page, `${ECHO}/users`);
  await send(page);
  await expectStatus(page, '200 OK');

  await page.keyboard.press('ControlOrMeta+s');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('List Users');
  await dialog.getByLabel('Location').selectOption({ label: '+ New collection…' });
  await dialog.getByLabel('Collection').fill('E2E Collection');
  await dialog.getByRole('button', { name: /^Save/ }).click();
  await expect(page.getByRole('treeitem', { name: /List Users/ })).toBeVisible();

  await page.getByRole('button', { name: 'New request' }).click();
  await setUrl(page, `${ECHO}/draft`);
  await page.waitForTimeout(600); // session autosave debounce

  await page.reload();
  await expect(page.getByRole('treeitem', { name: /E2E Collection/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /List Users/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /draft/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('radio', { name: 'History' }).click();
  await expect(page.getByText('/users').first()).toBeVisible();
});
