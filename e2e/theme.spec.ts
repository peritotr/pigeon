import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

test('theme: Light applies immediately, persists across reloads, System follows the OS', async ({ page }) => {
  await openApp(page);
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');

  await page.getByRole('button', { name: 'Settings' }).click();
  // In the browser, secret values stay in IndexedDB (the desktop app uses the OS keychain).
  await expect(page.getByLabel('Secret storage')).toHaveText('This browser (IndexedDB)');
  await page.getByRole('radio', { name: 'Light' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
  const canvas = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(canvas).toBe('rgb(255, 255, 255)');

  await page.reload();
  await expect(page.getByLabel('URL')).toBeVisible();
  await expect(html).toHaveAttribute('data-theme', 'light');

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('radio', { name: 'System' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(html).toHaveAttribute('data-theme', 'light');
});
