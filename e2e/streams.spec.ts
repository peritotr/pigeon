import { expect, test, type Page } from '@playwright/test';
import { ECHO, WS_ECHO } from './echo-server';
import { openApp, response, setUrl } from './helpers';

async function pickProtocol(page: Page, name: 'WS' | 'SSE') {
  await page.getByRole('button', { name: 'HTTP method' }).click();
  await page.getByRole('option', { name: new RegExp(`^${name}`) }).click();
}

test('SSE: streams events live and closes when the server ends the stream', async ({ page }) => {
  await openApp(page);
  await pickProtocol(page, 'SSE');
  await setUrl(page, `${ECHO}/sse`);
  await page.getByRole('button', { name: /Stream/ }).click();
  await expect(response(page).getByText('STREAMING', { exact: true })).toBeVisible();
  await expect(response(page).getByText('{"n":3}')).toBeVisible({ timeout: 5000 });
  await expect(response(page).getByText('CLOSED', { exact: true })).toBeVisible();
  await expect(response(page).getByText('3 events')).toBeVisible();
  await expect(response(page).getByText('tick', { exact: true })).toHaveCount(3);
});

test('WebSocket: connect, send, receive the echo and disconnect', async ({ page }) => {
  await openApp(page);
  await pickProtocol(page, 'WS');
  await setUrl(page, WS_ECHO);
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(response(page).getByText('CONNECTED', { exact: true })).toBeVisible();
  await page.locator('section[aria-label="Request"] .cm-content').fill('hello {{nothing}}');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(response(page).getByText('echo: hello {{nothing}}')).toBeVisible();
  await expect(response(page).getByText('2 messages')).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(response(page).getByText('CLOSED', { exact: true })).toBeVisible();
});
