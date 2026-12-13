// Regenerates the app screenshots used by the website.
// Usage: start the web app (`npm run dev:web`), then `node site/scripts/screenshots.mjs`.
import { createServer } from 'node:http';
import { chromium } from '@playwright/test';

const APP = process.env.APP_URL ?? 'http://localhost:5173';
const OUT = new URL('../assets/', import.meta.url);
const PORT = 4099;
const API = `http://localhost:${PORT}`;

// A small demo API so the screenshots show real responses.
const demo = createServer((req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'X-Request-Id': 'b1f3-2c9a', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (req.url?.startsWith('/v1/deliveries/')) {
    return json(200, {
      id: 'dlv_8f2k1',
      status: 'delivered',
      from: { city: 'Istanbul', loft: 'Galata' },
      to: { city: 'Lisbon', loft: 'Alfama' },
      distanceKm: 3245,
      flightTime: '2d 4h',
      carrier: { name: 'Pip', breed: 'Racing Homer', ring: 'TR-2026-0042' },
      events: [
        { at: '2026-12-11T08:02:11Z', type: 'departed' },
        { at: '2026-12-13T12:40:05Z', type: 'delivered' },
      ],
    });
  }
  if (req.url?.startsWith('/v1/deliveries')) return json(201, { id: 'dlv_9x3m0', status: 'scheduled' });
  if (req.url?.startsWith('/v1/lofts')) return json(200, [{ id: 'galata', birds: 42 }, { id: 'alfama', birds: 17 }]);
  if (req.url?.startsWith('/oauth/token')) return json(200, { access_token: 'demo', token_type: 'Bearer', expires_in: 3600 });
  json(200, { ok: true });
});
await new Promise((r) => demo.listen(PORT, r));

const collection = {
  info: { name: 'Pigeon Post API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  item: [
    {
      name: 'Deliveries',
      item: [
        {
          name: 'Get delivery',
          request: { method: 'GET', url: `${API}/v1/deliveries/dlv_8f2k1?expand=events`, header: [{ key: 'Accept', value: 'application/json' }] },
          'x-pigeon': {
            tests: [
              { id: 't1', enabled: true, source: 'status', path: '', operator: 'equals', expected: '200' },
              { id: 't2', enabled: true, source: 'jsonpath', path: '$.status', operator: 'equals', expected: 'delivered' },
              { id: 't3', enabled: true, source: 'time', path: '', operator: 'less_than', expected: '500' },
            ],
          },
        },
        { name: 'Schedule delivery', request: { method: 'POST', url: `${API}/v1/deliveries`, body: { mode: 'raw', raw: '{\n  "to": "alfama"\n}' } } },
        { name: 'Cancel delivery', request: { method: 'DELETE', url: `${API}/v1/deliveries/dlv_9x3m0` } },
      ],
    },
    {
      name: 'Lofts',
      item: [
        { name: 'List lofts', request: { method: 'GET', url: `${API}/v1/lofts` } },
        { name: 'Update loft', request: { method: 'PATCH', url: `${API}/v1/lofts/galata` } },
      ],
    },
    { name: 'Get token', request: { method: 'POST', url: `${API}/oauth/token` } },
  ],
};

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
  await page.goto(APP);
  await page.getByLabel('URL').waitFor();

  await page.getByRole('button', { name: /Import/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Postman v2.1 JSON' }).click();
  const chooser = page.waitForEvent('filechooser');
  await dialog.getByRole('button', { name: /Drop a Postman collection/ }).click();
  await (await chooser).setFiles({ name: 'pigeon.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(collection)) });
  await dialog.getByRole('button', { name: 'Import Collection' }).click();
  await dialog.waitFor({ state: 'hidden' });
  // Close the "Imported …" toast so it is not in the picture.
  await page.getByRole('button', { name: 'Dismiss' }).first().click().catch(() => {});

  for (const name of ['Deliveries', 'Lofts']) {
    const item = page.getByRole('treeitem', { name: new RegExp(name) }).first();
    if ((await item.getAttribute('aria-expanded')) === 'false') await item.locator('> div').click();
  }
  await page.getByRole('treeitem', { name: /Get delivery/ }).first().locator('> div').click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.locator('section[aria-label="Response"]').getByText('200', { exact: false }).first().waitFor();
  await page.waitForTimeout(400);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: new URL('app-dark.png', OUT).pathname });

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await page.waitForTimeout(300);
  await page.screenshot({ path: new URL('app-light.png', OUT).pathname });
  console.log('Saved app-dark.png and app-light.png');
} finally {
  await browser.close();
  demo.close();
}
