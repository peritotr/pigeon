import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { expectStatus, openApp, responseJson, send } from './helpers';

const SPEC = `openapi: 3.0.3
info:
  title: Echo Spec
  version: "1"
servers:
  - url: ${ECHO}/v1
security:
  - key: []
tags:
  - name: users
paths:
  /users/{userId}:
    get:
      tags: [users]
      summary: Get user
      parameters:
        - { name: userId, in: path, required: true, schema: { type: string, example: u-7 } }
        - { name: expand, in: query, required: true, schema: { type: string, enum: [profile] } }
  /orders:
    post:
      summary: Create order
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                sku: { type: string, example: ABC-1 }
                qty: { type: integer, example: 2 }
components:
  securitySchemes:
    key: { type: apiKey, in: header, name: X-API-Key }
`;

test('imports an OpenAPI YAML file into a collection and environment', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'OpenAPI / Swagger' }).click();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Drop an OpenAPI or Swagger file/ }).click();
  await (await chooser).setFiles({ name: 'echo.yaml', mimeType: 'application/yaml', buffer: Buffer.from(SPEC) });
  await expect(dialog.getByText('Echo Spec')).toBeVisible();
  await expect(dialog.getByText('2 Requests')).toBeVisible();
  await expect(dialog.getByText('1 Folder')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import Collection' }).click();
  await expect(page.getByText(/Imported "Echo Spec": 2 requests, 1 folders, 3 variables/)).toBeVisible();

  // Use the environment created from the spec and fill in the API key.
  await page.getByRole('button', { name: /No Environment/ }).click();
  await page.getByRole('button', { name: 'Manage Environments…' }).click();
  const envDialog = page.getByRole('dialog');
  await envDialog.getByRole('button', { name: /Echo Spec/ }).click();
  await expect(envDialog.getByLabel('Value', { exact: true }).first()).toHaveValue(`${ECHO}/v1`);
  const keyRow = envDialog.getByLabel('Variable', { exact: true });
  const values = envDialog.getByLabel('Value', { exact: true });
  const count = await keyRow.count();
  for (let i = 0; i < count; i++) {
    if ((await keyRow.nth(i).inputValue()) === 'apiKey') await values.nth(i).fill('secret-123');
  }
  await envDialog.getByRole('button', { name: 'Set as Active' }).click();
  await envDialog.getByRole('button', { name: /Save Changes/ }).click();

  await page.getByRole('treeitem', { name: /users/ }).first().click();
  await page.getByRole('treeitem', { name: /Get user/ }).click();
  await send(page);
  await expectStatus(page, '200 OK');
  const get = await responseJson<{ path: string; query: Record<string, string>; headers: Record<string, string> }>(page);
  expect(get.path).toBe('/v1/users/u-7');
  expect(get.query).toEqual({ expand: 'profile' });
  expect(get.headers['x-api-key']).toBe('secret-123');

  await page.getByRole('treeitem', { name: /Create order/ }).click();
  await send(page);
  await expectStatus(page, '200 OK');
  const post = await responseJson<{ method: string; path: string; body: string }>(page);
  expect(post.method).toBe('POST');
  expect(post.path).toBe('/v1/orders');
  expect(JSON.parse(post.body)).toEqual({ sku: 'ABC-1', qty: 2 });
});

test('an OpenAPI JSON file chosen on the Postman tab is imported as OpenAPI', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Postman v2.1 JSON' }).click();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Drop a Postman collection/ }).click();
  const doc = { swagger: '2.0', info: { title: 'Old Spec' }, host: 'localhost:4010', paths: { '/ping': { get: { summary: 'Ping' } } } };
  await (await chooser).setFiles({ name: 'swagger.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(doc)) });
  await expect(dialog.getByRole('tab', { name: 'OpenAPI / Swagger' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByText('Old Spec')).toBeVisible();
  await expect(dialog.getByText('1 Request', { exact: true })).toBeVisible();
});
