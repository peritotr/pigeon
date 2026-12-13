import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { openApp } from './helpers';

const CLI = 'cli/dist/pigeon.mjs';

test.beforeAll(() => {
  execFileSync('npm', ['run', '--silent', 'build:cli'], { stdio: 'ignore' });
});

test('a collection and environment exported from the app run with the CLI', async ({ page }) => {
  await openApp(page);

  // A collection whose requests carry tests and a capture (the x-pigeon extension).
  const collection = {
    info: { name: 'CLI Flow', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [
      {
        name: 'Create',
        request: { method: 'POST', url: '{{base}}/items', header: [{ key: 'Content-Type', value: 'application/json' }], body: { mode: 'raw', raw: '{"n":1}' } },
        'x-pigeon': {
          tests: [{ id: 't1', enabled: true, source: 'status', path: '', operator: 'equals', expected: '200' }],
          captures: [{ id: 'c1', enabled: true, source: 'jsonpath', path: '$.id', variable: 'itemId' }],
        },
      },
      {
        name: 'Read',
        request: { method: 'GET', url: '{{base}}/items/{{itemId}}' },
        'x-pigeon': { tests: [{ id: 't2', enabled: true, source: 'jsonpath', path: '$.method', operator: 'equals', expected: 'GET' }] },
      },
    ],
  };
  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Postman v2.1 JSON' }).click();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Drop a Postman collection/ }).click();
  await (await chooser).setFiles({ name: 'flow.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(collection)) });
  await dialog.getByRole('button', { name: 'Import Collection' }).click();

  const download = page.waitForEvent('download');
  await page.getByRole('treeitem', { name: /CLI Flow/ }).first().locator('> div').click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Export as Postman/ }).click();
  const collectionFile = await (await download).path();
  const exported = JSON.parse(await readFile(collectionFile, 'utf8'));
  expect(exported.item[0]['x-pigeon'].captures[0].variable).toBe('itemId');

  // Environment with {{base}} and a secret, exported from Manage Environments.
  await page.getByRole('button', { name: /No Environment/ }).click();
  await page.getByRole('button', { name: 'Manage Environments…' }).click();
  const envDialog = page.getByRole('dialog');
  await envDialog.getByRole('button', { name: /Development/ }).click();
  await envDialog.getByRole('button', { name: '+ Add Variable' }).click();
  await envDialog.getByLabel('Variable', { exact: true }).last().fill('base');
  await envDialog.getByLabel('Value', { exact: true }).last().fill(ECHO);
  await envDialog.getByRole('button', { name: '+ Add Variable' }).click();
  await envDialog.getByLabel('Variable', { exact: true }).last().fill('apiToken');
  await envDialog.getByLabel('Value', { exact: true }).last().fill('do-not-export');
  await envDialog.getByRole('button', { name: 'Secret', exact: true }).last().click();
  const envDownload = page.waitForEvent('download');
  await envDialog.getByRole('button', { name: 'Export environment' }).click();
  const envFile = await (await envDownload).path();
  expect((await envDownload).suggestedFilename()).toBe('Development.postman_environment.json');
  const envText = await readFile(envFile, 'utf8');
  expect(envText).not.toContain('do-not-export');
  await expect(page.getByText(/1 secret value left empty/)).toBeVisible();

  const result = spawnSync('node', [CLI, 'run', collectionFile, '-e', envFile, '--no-color'], { encoding: 'utf8' });
  expect(result.stderr).toBe('');
  expect(result.stdout).toContain('Environment: Development');
  expect(result.stdout).toMatch(/PASS POST {3}Create/);
  expect(result.stdout).toMatch(/PASS GET {4}Read/);
  expect(result.stdout).toContain('✓ 2 requests: 2 passed, 0 failed, 0 errors · tests 2/2');
  expect(result.status).toBe(0);
});
