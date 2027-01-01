import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');
const require = createRequire(import.meta.url);

function loadPlaywright() {
  const customPath = process.env.PLAYWRIGHT_CORE_PATH;
  if (customPath) {
    return require(customPath);
  }
  return require('playwright-core');
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(path.join(rootDir, 'index.html'))) {
      reject(new Error(`Missing build output at ${rootDir}. Run "npm run build" first.`));
      return;
    }

    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1');
      let filePath = path.join(rootDir, reqUrl.pathname === '/' ? 'index.html' : reqUrl.pathname);
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

const SYNTHETIC_CSV = [
  '\uFEFFAccount Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Average Cost Basis',
  '123456789,Individual,SYN1,"SYNTHETIC ONE, INC",10,$100.00,$2.00,"$1,000.00",$80.00',
  'Z98765432,Roth IRA,SYN1,"SYNTHETIC ONE, INC",5,$100.00,$2.00,$500.00,$90.00',
  '123456789,Individual,SYN2,"SYNTHETIC BETA CORP",20,$25.00,-$0.50,$500.00,$20.00',
  '123456789,Individual,SPAXX**,FIDELITY MONEY MARKET,,--,$0.00,"$2,500.00",--',
  '',
  '"The data and information in this spreadsheet is provided for your use."',
  '"Date downloaded Mar-25-2026 4:00 p.m ET"',
].join('\n');

const SYNTHETIC_HOLDINGS = [
  {
    symbol: 'SYN1', description: 'SYNTHETIC ONE, INC', quantity: 10, costBasis: 80,
    accountName: 'Individual', currentPrice: 100, currentValue: 1000,
    dayChange: 2, dayChangePercent: 2.04, gainLoss: 200, gainLossPercent: 25,
  },
  {
    symbol: 'SYN1', description: 'SYNTHETIC ONE, INC', quantity: 5, costBasis: 90,
    accountName: 'Roth IRA', currentPrice: 100, currentValue: 500,
    dayChange: 2, dayChangePercent: 2.04, gainLoss: 50, gainLossPercent: 11.11,
  },
  {
    symbol: 'SYN2', description: 'SYNTHETIC BETA CORP', quantity: 20, costBasis: 20,
    accountName: 'Individual', currentPrice: 25, currentValue: 500,
    dayChange: -0.5, dayChangePercent: -1.96, gainLoss: 100, gainLossPercent: 25,
  },
  {
    symbol: 'SPAXX', description: 'FIDELITY MONEY MARKET', quantity: 1, costBasis: 2500,
    accountName: 'Individual', currentPrice: 2500, currentValue: 2500,
    dayChange: 0, dayChangePercent: 0, gainLoss: 0, gainLossPercent: 0,
  },
];

const SYNTHETIC_CLOSED = [
  {
    symbol: 'SYNOLD', description: 'SYNTHETIC SOLD CORP', quantity: 4,
    costBasis: 50, lastPrice: 65, closeDate: '2026-03-24', accountName: 'Individual',
  },
];

const SYNTHETIC_HISTORY = {
  portfolio: [
    { date: '2026-03-23', totalValue: 4300, totalCost: 4150, dayGainLoss: 0, holdingsCount: 4, spyShares: 8.3 },
    { date: '2026-03-24', totalValue: 4410, totalCost: 4150, dayGainLoss: 110, holdingsCount: 4, spyShares: 8.3 },
    { date: '2026-03-25', totalValue: 4500, totalCost: 4150, dayGainLoss: 90, holdingsCount: 4, spyShares: 8.3 },
  ],
  benchmark: [
    { date: '2026-03-23', spValue: 4300 },
    { date: '2026-03-24', spValue: 4360 },
    { date: '2026-03-25', spValue: 4400 },
  ],
};

async function run() {
  const { chromium } = loadPlaywright();
  const staticSrv = await startStaticServer(distDir);
  let browser;

  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    let imported = false;
    let fail3mHistory = false;
    const historyRequests = [];
    let blockedExternalRequests = 0;

    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());

      if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
        blockedExternalRequests++;
        await route.abort();
        return;
      }

      if (!url.pathname.startsWith('/api/')) {
        await route.continue();
        return;
      }

      const json = (status, body) => route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });

      if (url.pathname === '/api/holdings' && req.method() === 'GET') {
        return json(200, imported ? SYNTHETIC_HOLDINGS : []);
      }
      if (url.pathname === '/api/closed-positions' && req.method() === 'GET') {
        return json(200, imported ? SYNTHETIC_CLOSED : []);
      }
      if (url.pathname === '/api/import' && req.method() === 'POST') {
        imported = true;
        return json(200, { imported: SYNTHETIC_HOLDINGS.length, snapshotDate: '2026-03-25', spyShares: 8.3 });
      }
      if (url.pathname === '/api/history' && req.method() === 'GET') {
        const range = url.searchParams.get('range') || '1m';
        historyRequests.push(range);
        if (range === '3m' && fail3mHistory) {
          return json(500, { error: 'Synthetic server error for 3m history' });
        }
        return json(200, SYNTHETIC_HISTORY);
      }
      return json(404, { error: `Unhandled test route: ${url.pathname}` });
    });

    // 1. Import Preview & Upload workflow
    await page.goto(staticSrv.baseUrl, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Import Holdings' }).waitFor();

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'synthetic-fidelity.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(SYNTHETIC_CSV, 'utf-8'),
    });

    await page.getByRole('button', { name: 'Import 4 Holdings' }).waitFor();
    const previewText = await page.locator('table').innerText();
    assert.match(previewText, /SYN1/, 'preview should display SYN1');
    assert.match(previewText, /SYNTHETIC ONE, INC/, 'preview should preserve quoted comma in description');
    assert.match(previewText, /SPAXX/, 'preview should strip asterisks from SPAXX**');

    await page.getByRole('button', { name: 'Import 4 Holdings' }).click();
    await page.getByRole('heading', { name: 'Portfolio Tracker' }).waitFor();
    await page.getByText('Total Value').waitFor();
    await page.waitForLoadState('networkidle');

    // Wait briefly for lazy charts to mount & settle
    await page.getByRole('heading', { name: 'Portfolio Performance' }).waitFor();
    await page.getByRole('heading', { name: 'Daily Alpha vs S&P 500' }).waitFor();
    await page.waitForTimeout(200);

    // Verify history deduplication (Dashboard + PerformanceChart + AlphaChart => 1 request)
    const initial1mCount = historyRequests.filter(r => r === '1m').length;
    assert.equal(initial1mCount, 1, `expected 1 deduplicated /api/history?range=1m call on mount, got ${initial1mCount}`);

    // Verify zero financial data persisted in browser storage
    const storageCounts = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    assert.deepEqual(storageCounts, { local: 0, session: 0 }, 'no financial data may be persisted in browser storage');

    // 2. Reload workflow
    historyRequests.length = 0;
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Portfolio Tracker' }).waitFor();
    await page.getByText('$4,500.00').waitFor();
    await page.getByRole('heading', { name: 'Portfolio Performance' }).waitFor();
    await page.waitForTimeout(200);
    assert.equal(historyRequests.filter(r => r === '1m').length, 1, 'reload should also deduplicate /api/history?range=1m to 1 call');

    // Cancelling a fresh start preserves the fully loaded dashboard.
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: 'Back up and reset history' }).click();
    await page.getByText('Total Value', { exact: true }).first().waitFor();

    // 3. Filtering, sorting, and single-click Closed Positions workflow
    await page.getByRole('button', { name: /Holdings\s*4/ }).click();
    await page.getByText('Showing 4 of 4').waitFor();

    const searchInput = page.getByLabel('Filter holdings');
    await searchInput.fill('beta');
    await page.getByText('Showing 1 of 4').waitFor();
    assert.equal(await page.locator('tbody tr').count(), 1);
    assert.match(await page.locator('tbody').innerText(), /SYN2/);

    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.getByText('Showing 4 of 4').waitFor();

    const accountSelect = page.getByLabel('Filter by account');
    await accountSelect.selectOption('Roth IRA');
    await page.getByText('Showing 1 of 4').waitFor();
    assert.match(await page.locator('tbody').innerText(), /Roth IRA/);

    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.getByRole('columnheader', { name: /Symbol/ }).click();
    assert.equal(await page.locator('tbody tr').count(), 4);

    // Closed positions expands in a single click (no double collapsible)
    await page.getByRole('button', { name: /Closed Positions\s*1/ }).click();
    await page.getByText('SYNOLD').waitFor();

    // 4. Error state & recovery workflow
    fail3mHistory = true;
    const perfCard = page.locator('.glass', { hasText: 'Portfolio Performance' }).first();
    await perfCard.getByRole('button', { name: '3M' }).click();
    await perfCard.getByText('Failed to load history').waitFor();
    const retryBtn = perfCard.getByRole('button', { name: 'Retry' });
    await retryBtn.waitFor();

    fail3mHistory = false;
    await retryBtn.click();
    await perfCard.locator('.recharts-wrapper').waitFor();

    // Invalid CSV preview error state + Back to Dashboard recovery
    await page.getByRole('button', { name: 'Import CSV' }).click();
    await page.getByRole('heading', { name: 'Import Holdings' }).waitFor();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'bad.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('HeaderOnly\nNoSymbolColumn', 'utf-8'),
    });
    await page.getByText('No valid holdings found.').waitFor();
    await page.getByRole('button', { name: /Back to Dashboard/ }).click();
    await page.getByRole('heading', { name: 'Portfolio Tracker' }).waitFor();

    // 5. Mobile narrow viewport workflow (375x812)
    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(150);

    const mobileDashboardMetrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      headerButtonsVisible: Array.from(document.querySelectorAll('header button')).every((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.right <= window.innerWidth + 1;
      }),
    }));
    assert.ok(
      mobileDashboardMetrics.scrollWidth <= mobileDashboardMetrics.innerWidth,
      `mobile dashboard horizontal overflow: scrollWidth=${mobileDashboardMetrics.scrollWidth} > innerWidth=${mobileDashboardMetrics.innerWidth}`,
    );
    assert.equal(mobileDashboardMetrics.headerButtonsVisible, true, 'all header buttons should fit within 375px viewport');

    // Expand Holdings on mobile and verify filter controls + zero page overflow
    await page.getByRole('button', { name: /Holdings\s*4/ }).click();
    await page.getByLabel('Filter holdings').waitFor();
    const mobileHoldingsMetrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.ok(
      mobileHoldingsMetrics.scrollWidth <= mobileHoldingsMetrics.innerWidth,
      `mobile holdings horizontal overflow: scrollWidth=${mobileHoldingsMetrics.scrollWidth} > innerWidth=${mobileHoldingsMetrics.innerWidth}`,
    );

    if (process.env.E2E_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.E2E_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(process.env.E2E_SCREENSHOT_DIR, 'mobile-dashboard-375.png'),
        fullPage: true,
      });
    }

    // Check CsvUpload on mobile 375px
    await page.getByRole('button', { name: 'Import CSV' }).click();
    await page.getByRole('heading', { name: 'Import Holdings' }).waitFor();
    const mobileUploadMetrics = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    assert.ok(
      mobileUploadMetrics.scrollWidth <= mobileUploadMetrics.innerWidth,
      `mobile upload horizontal overflow: scrollWidth=${mobileUploadMetrics.scrollWidth} > innerWidth=${mobileUploadMetrics.innerWidth}`,
    );

    assert.equal(blockedExternalRequests, 0, 'app should never attempt external network requests');
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(
      consoleErrors.filter(e => !e.includes('500')),
      [],
      `unexpected console errors: ${consoleErrors.join('; ')}`,
    );

    console.log(JSON.stringify({
      status: 'PASS',
      workflows: ['import-preview', 'deduplicated-history', 'reload', 'filtering-sorting', 'error-recovery', 'mobile-375px'],
      initial1mHistoryRequests: initial1mCount,
      storageCounts,
      mobileDashboardMetrics,
      mobileHoldingsMetrics,
      mobileUploadMetrics,
      blockedExternalRequests,
      pageErrors: pageErrors.length,
    }, null, 2));
  } finally {
    if (browser) await browser.close();
    await staticSrv.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
