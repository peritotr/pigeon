import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, response, send, setUrl } from './helpers';

test('a token-protected proxy: 401 shows guidance, the Settings token is sent as X-Proxy-Token', async ({ page }) => {
  const seen: Array<string | undefined> = [];
  await page.route('**/api/proxy', async (route) => {
    const token = route.request().headers()['x-proxy-token'];
    seen.push(token);
    if (token !== 's3cret') {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'invalid_request', code: 'PROXY_UNAUTHORIZED', message: 'This proxy requires an access token.' }),
      });
    } else {
      await route.continue();
    }
  });

  await openApp(page);
  await setUrl(page, `${ECHO}/secure`);
  await send(page);
  await expect(response(page).getByText('The web proxy requires an access token')).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  const token = page.getByLabel('Web proxy token');
  await token.fill('s3cret');
  await token.press('Enter');
  await page.getByRole('button', { name: 'Done' }).click();

  await send(page);
  await expectStatus(page, '200 OK');
  expect(seen).toEqual([undefined, 's3cret']);
});
