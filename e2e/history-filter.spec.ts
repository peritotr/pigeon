import { expect, test, type Page } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, pickMethod, send, setUrl } from './helpers';

async function sendTo(page: Page, url: string, status: string) {
  await setUrl(page, url);
  await send(page);
  await expectStatus(page, status);
}

function rows(page: Page) {
  return page.locator('aside li > [role="button"]');
}

test('history can be filtered by status chips and query terms', async ({ page }) => {
  await openApp(page);
  await sendTo(page, `${ECHO}/users`, '200');
  await sendTo(page, `${ECHO}/status/404`, '404');
  await sendTo(page, `${ECHO}/status/503`, '503');
  await pickMethod(page, 'POST');
  await sendTo(page, `${ECHO}/orders`, '200');

  await page.getByRole('radio', { name: 'History' }).click();
  await expect(rows(page)).toHaveCount(4);

  const chips = page.getByRole('group', { name: 'Response status' });
  await chips.getByRole('button', { name: '4xx' }).click();
  await expect(page.getByRole('textbox', { name: 'Filter' })).toHaveValue('status:4xx');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('/status/404');
  await expect(chips.getByText('1 of 4')).toBeVisible();

  await chips.getByRole('button', { name: '5xx' }).click();
  await expect(page.getByRole('textbox', { name: 'Filter' })).toHaveValue('status:4xx,5xx');
  await expect(rows(page)).toHaveCount(2);

  await page.getByRole('textbox', { name: 'Filter' }).fill('method:post');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('/orders');
  await expect(chips.getByRole('button', { name: '4xx' })).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('textbox', { name: 'Filter' }).fill('status:2xx users');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('/users');

  await page.getByRole('textbox', { name: 'Filter' }).fill('body:nothing-like-this');
  await expect(page.getByText('No requests match this filter.')).toBeVisible();
});
