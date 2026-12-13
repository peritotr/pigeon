import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { ECHO } from './echo-server';
import { openApp } from './helpers';

test('runs a collection in order and reports failures', async ({ page }) => {
  await openApp(page);
  const collection = {
    info: { name: 'Run Me', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [
      { name: 'One', request: { method: 'GET', url: `${ECHO}/one` } },
      { name: 'Missing', request: { method: 'GET', url: `${ECHO}/status/404` } },
      { name: 'Refused', request: { method: 'GET', url: 'http://localhost:4999/x' } },
    ],
  };
  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Postman v2.1 JSON' }).click();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Drop a Postman collection/ }).click();
  await (await chooser).setFiles({ name: 'run.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(collection)) });
  await dialog.getByRole('button', { name: 'Import Collection' }).click();

  await page.getByRole('treeitem', { name: /Run Me/ }).first().locator('> div').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Run Collection' }).click();
  const runner = page.getByRole('dialog');
  await runner.getByRole('button', { name: /Run 3/ }).click();
  await expect(runner.getByText('2 passed')).toBeVisible({ timeout: 15_000 });
  await expect(runner.getByText('1 errors')).toBeVisible();
  await expect(runner.getByText('ECONNREFUSED').first()).toBeVisible();

  // Reports: JUnit XML for CI and a standalone HTML page.
  const xmlDownload = page.waitForEvent('download');
  await runner.getByRole('button', { name: 'Export Report' }).click();
  await page.getByRole('menuitem', { name: 'JUnit XML (for CI)' }).click();
  const xmlFile = await xmlDownload;
  expect(xmlFile.suggestedFilename()).toMatch(/^Run-Me-run-\d{4}-\d{2}-\d{2}\.xml$/);
  const xml = await readFile(await xmlFile.path(), 'utf8');
  expect(xml).toContain('<testsuite name="Run Me" tests="3" failures="0" errors="1" skipped="0"');
  expect(xml).toContain('<testcase classname="Run Me" name="Refused"');
  expect(xml).toMatch(/<error message="[^"]*ECONNREFUSED/);

  const htmlDownload = page.waitForEvent('download');
  await runner.getByRole('button', { name: 'Export Report' }).click();
  await page.getByRole('menuitem', { name: 'HTML Report' }).click();
  const htmlFile = await htmlDownload;
  expect(htmlFile.suggestedFilename()).toMatch(/\.html$/);
  const html = await readFile(await htmlFile.path(), 'utf8');
  expect(html).toContain('<b class="verdict">Failed</b><span>2 passed · 0 failed · 1 errors</span>');

  // The report renders on its own.
  const report = await page.context().newPage();
  await report.setContent(html);
  await expect(report.getByRole('heading', { name: 'Run Me' })).toBeVisible();
  await expect(report.getByRole('row')).toHaveCount(4);
  await report.screenshot({ path: test.info().outputPath('report.png'), fullPage: true });
});

test('data file: one iteration per row, columns become variables', async ({ page }) => {
  await openApp(page);
  const collection = {
    info: { name: 'Data Run', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    item: [
      {
        name: 'User',
        request: { method: 'GET', url: `${ECHO}/users/{{id}}?name={{name}}` },
        'x-pigeon': { tests: [{ id: 't1', enabled: true, source: 'jsonpath', path: '$.query.name', operator: 'equals', expected: '{{expected}}' }] },
      },
    ],
  };
  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Postman v2.1 JSON' }).click();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Drop a Postman collection/ }).click();
  await (await chooser).setFiles({ name: 'data-run.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(collection)) });
  await dialog.getByRole('button', { name: 'Import Collection' }).click();

  await page.getByRole('treeitem', { name: /Data Run/ }).first().locator('> div').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Run Collection' }).click();
  const runner = page.getByRole('dialog');

  const dataChooser = page.waitForEvent('filechooser');
  await runner.getByRole('button', { name: /Data File/ }).click();
  await (await dataChooser).setFiles({
    name: 'users.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('id,name,expected\n1,Ada,Ada\n2,"Grace, H",Grace\n3,Linus,Linus\n'),
  });
  await expect(runner.getByText('3 rows')).toBeVisible();
  await expect(runner.getByText('3 iterations')).toBeVisible();

  await runner.getByRole('button', { name: 'Run 1 × 3' }).click();
  await expect(runner.getByText('2 passed')).toBeVisible({ timeout: 15_000 });
  await expect(runner.getByText('1 failed')).toBeVisible();
  await expect(runner.getByText('#2')).toBeVisible();
  // The failing row (2) starts expanded and shows the per-row expectation and the data in the URL.
  await expect(runner.getByText('$.query.name equals Grace')).toBeVisible();
  await expect(runner.getByText(`${ECHO}/users/2?name=Grace, H`)).toBeVisible();
  await runner.screenshot({ path: test.info().outputPath('runner-data.png') });
});
