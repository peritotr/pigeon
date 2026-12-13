import { expect, type Page } from '@playwright/test';

export async function openApp(page: Page) {
  await page.goto('/');
  await expect(page.getByLabel('URL')).toBeVisible();
}

export async function setUrl(page: Page, url: string) {
  const input = page.getByLabel('URL');
  await input.fill(url);
}

export async function send(page: Page) {
  await page.keyboard.press('ControlOrMeta+Enter');
}

export function response(page: Page) {
  return page.locator('section[aria-label="Response"]');
}

/** Parsed JSON body shown in the response editor. */
export async function responseJson<T = Record<string, unknown>>(page: Page): Promise<T> {
  const text = await response(page).locator('.cm-content').innerText();
  return JSON.parse(text) as T;
}

export async function expectStatus(page: Page, status: string) {
  await expect(response(page).getByText(status, { exact: false }).first()).toBeVisible({ timeout: 10_000 });
}

export async function pickMethod(page: Page, method: string) {
  await page.getByRole('button', { name: 'HTTP method' }).click();
  await page.getByRole('option', { name: method, exact: true }).click();
}
