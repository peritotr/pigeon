import { expect, test, type Page } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, responseJson, send, setUrl } from './helpers';

async function openOAuth(page: Page) {
  await openApp(page);
  await setUrl(page, `${ECHO}/oauth/me`);
  const request = page.locator('section[aria-label="Request"]');
  await request.getByRole('tab', { name: /^Auth/ }).click();
  await request.getByLabel('Type').selectOption('oauth2');
  return request;
}

test('OAuth 2.0 client credentials: the token is fetched on send and used as Bearer', async ({ page }) => {
  const request = await openOAuth(page);
  await request.getByLabel('Grant').selectOption('client_credentials');
  await request.getByLabel('Access Token URL').fill(`${ECHO}/oauth/token`);
  await request.getByLabel('Client ID').fill('e2e-client');
  await send(page);
  await expectStatus(page, '200 OK');
  expect(await responseJson(page)).toMatchObject({ user: 'e2e' });
  await expect(request.getByText(/expires in/)).toBeVisible();
});

test('OAuth 2.0 authorization code + PKCE: popup sign-in, then the request is authorized', async ({ page }) => {
  const request = await openOAuth(page);
  await request.getByLabel('Auth URL').fill(`${ECHO}/oauth/authorize`);
  await request.getByLabel('Access Token URL').fill(`${ECHO}/oauth/token`);
  await request.getByLabel('Client ID').fill('e2e-client');
  await expect(request.getByText(/oauth-callback\.html/)).toBeVisible();

  const popup = page.waitForEvent('popup');
  await request.getByRole('button', { name: 'Get New Access Token' }).click();
  await (await popup).waitForEvent('close');
  await expect(request.getByText(/refreshable/)).toBeVisible();

  await send(page);
  await expectStatus(page, '200 OK');
  expect(await responseJson(page)).toMatchObject({ user: 'e2e' });

  await request.getByRole('button', { name: 'Clear token' }).click();
  await expect(request.getByText('No token yet')).toBeVisible();
  await send(page);
  await expect(page.getByText(/No OAuth 2.0 token yet/)).toBeVisible();
  await expectStatus(page, '401');
});
