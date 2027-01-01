import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

async function compareOffline(browser) {
  const context = await browser.newContext({ offline: true, viewport: { width: 320, height: 780 } });
  try {
    const page = await context.newPage();
    const external = [];
    page.on('request', req => { if (/^https?:/.test(req.url())) external.push(req.url()); });
    await page.goto(pathToFileURL(path.join(distDir, 'compare.html')).href);
    await page.getByRole('button', { name: 'Try a sample' }).click();
    await page.locator('#results').waitFor();
    assert.equal(await page.locator('#delta').innerText(), '+$415.00');
    await page.getByRole('searchbox').fill('NORTH');
    assert.equal(await page.locator('#list details').count(), 2);
    await page.getByRole('combobox', { name: 'Account', exact: true }).selectOption('Account 1');
    assert.equal(await page.locator('#list details').count(), 1);
    await page.locator('#list summary').press('Enter');
    assert.match(await page.getByRole('table').innerText(), /\$1,980.00/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#swap').click();
    await page.locator('#warning').waitFor();
    assert.equal(await page.locator('#delta').innerText(), '-$415.00');
    await page.locator('#reset').click();
    assert.equal(await page.locator('#list').innerText(), '');
    assert.deepEqual(external, []);
  } finally {
    await context.close();
  }
}

async function run() {
  const { chromium } = loadPlaywright();
  const staticSrv = await startStaticServer(distDir);
  let browser;

  try {
    browser = await chromium.launch({ headless: true });
    await compareOffline(browser);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const pageErrors = [];
    const consoleErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    let imported = false;
    const writes = [];
    const previewRequests = [];
    const chartRequests = [];
    const closedRequests = [];
    const backupFile = {
      name: 'PRIVATE.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        version: 1, holdings: [{ symbol: 'MOCK', quantity: 2 }],
        snapshots: [{ snapshot_date: '2026-01-01', symbol: 'MOCK', quantity: 2 }],
        dailyTotals: [{ snapshot_date: '2026-01-01', total_value: 4, total_cost: 2 }],
      })),
    };
    let fail3mHistory = false;
    let restored = false;
    let pausePreview;
    const historyRequests = [];
    let blockedExternalRequests = 0;

    await page.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());

      if (url.origin !== staticSrv.baseUrl) {
        blockedExternalRequests++;
        await route.abort();
        return;
      }

      if (url.pathname.includes('/assets/HistoryChart-')) chartRequests.push(url.pathname);
      if (!url.pathname.startsWith('/api/')) {
        await route.continue();
        return;
      }

      const json = (status, body) => route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });

      if (req.method() !== 'GET') writes.push({ path: url.pathname, revision: req.headers()['x-portfolio-revision'] });
      if (url.pathname === '/api/preview-context') {
        previewRequests.push({ method: req.method(), body: req.postData(), query: url.search });
        if (pausePreview) await pausePreview;
        const counts = imported
          ? { holdings: 4, snapshots: 12, dailyTotals: 3, closedPositions: 1 }
          : { holdings: 0, snapshots: 0, dailyTotals: 0, closedPositions: 0 };
        return json(200, {
          counts, revision: 'reviewed', today: '2026-03-26', latestDate: imported ? '2026-03-25' : null,
          latest: imported ? SYNTHETIC_HOLDINGS.map(h => ({ symbol: h.symbol, account_name: h.accountName })) : [],
          previous: [], accounts: imported ? ['Individual', 'Roth IRA'] : [], closedRows: [],
          savedRows: imported ? [
            { date: '2026-03-25', account_name: 'Individual', n: 3 },
            { date: '2026-03-25', account_name: 'Roth IRA', n: 1 },
          ] : [],
        });
      }
      if (url.pathname === '/api/restore' && req.method() === 'POST') {
        restored = true;
        return json(200, { restored: true, holdings: 1, snapshots: 1, dailyTotals: 1, closedPositions: 0 });
      }
      if (url.pathname === '/api/holdings' && req.method() === 'GET') {
        const holdings = restored ? [{ symbol: 'MOCK', quantity: 2, currentPrice: 2, currentValue: 4, costBasis: 1 }] : imported ? SYNTHETIC_HOLDINGS : [];
        return json(200, { holdings, closedCount: imported && !restored ? 1 : 0, benchmarkEnabled: true });
      }
      if (url.pathname === '/api/closed-positions' && req.method() === 'GET') {
        closedRequests.push(url.searchParams.get('page'));
        return json(200, { page: 1, positions: SYNTHETIC_CLOSED, limit: 50, total: 1 });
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
        if (restored) return json(200, { portfolio: [{ date: '2026-01-01', totalValue: 4, totalCost: 2 }], benchmark: [] });
        return json(200, SYNTHETIC_HISTORY);
      }
      return json(404, { error: `Unhandled test route: ${url.pathname}` });
    });

    // 1. Import Preview & Upload workflow
    await page.goto(staticSrv.baseUrl, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Import Holdings' }).waitFor();

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'two-similar.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Account Number,Account Name,Symbol,Quantity,Current Value\n' +
        'AB10001,Plan,ZED,3,12\nAB20002,Plan,ZED,5,40\nAB10001,Plan,ZED,4,16'),
    });
    const names = page.getByRole('form', { name: 'Account names' });
    await names.waitFor();
    assert.doesNotMatch(await names.innerText(), /AB10001|AB20002/);
    assert.equal(await page.getByTestId('apply-preview').count(), 0);
    const applyNames = names.getByRole('button', { name: 'Preview with names' });
    assert(await applyNames.isDisabled());
    await names.getByLabel('Record 2').fill('North');
    await names.getByLabel('Record 3').fill('South');
    await applyNames.click();
    await page.getByRole('button', { name: 'Import 2 Holdings' }).waitFor();
    const selected = await page.getByRole('table', { name: 'Sample holdings' }).innerText();
    assert.match(selected, /North/);
    assert.match(selected, /South/);
    assert.doesNotMatch(selected, /AB10001|AB20002/);
    await page.getByRole('button', { name: 'Edit account names' }).click();
    assert.equal(await names.getByLabel('Record 2').inputValue(), 'North');
    await names.getByRole('button', { name: 'Back to preview' }).click();
    await page.getByTestId('cancel-preview').click();
    assert.deepEqual(writes, []);

    await fileInput.setInputFiles({
      name: 'synthetic-fidelity.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(SYNTHETIC_CSV, 'utf-8'),
    });

    await page.getByRole('button', { name: 'Import 4 Holdings' }).waitFor();
    const previewText = await page.getByRole('table', { name: 'Sample holdings' }).innerText();
    assert.deepEqual(writes, []);
    assert.deepEqual(chartRequests, [], 'import must not download history charts');
    assert.deepEqual(await page.getByTestId('count-holdings').locator('td').allTextContents(), ['0', '4']);
    assert.match(previewText, /SYN1/, 'preview should display SYN1');
    assert.match(previewText, /SYNTHETIC ONE, INC/, 'preview should preserve quoted comma in description');
    assert.match(previewText, /SPAXX/, 'preview should strip asterisks from SPAXX**');

    await page.getByRole('button', { name: 'Import 4 Holdings' }).click();
    await page.getByRole('heading', { name: 'Portfolio Tracker' }).waitFor();
    await page.getByText('Total Value').waitFor();
    await page.waitForLoadState('networkidle');

    assert.deepEqual(writes, [{ path: '/api/import', revision: 'reviewed' }]);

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
    await page.getByText('$4,500.00', { exact: true }).waitFor();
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
    await accountSelect.selectOption({ label: 'Roth IRA' });
    await page.getByText('Showing 1 of 4').waitFor();
    assert.match(await page.locator('tbody').innerText(), /Roth IRA/);

    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    const bySymbol = page.getByRole('columnheader', { name: /Symbol/ });
    await bySymbol.getByRole('button').press('Enter');
    assert.equal(await bySymbol.getAttribute('aria-sort'), 'descending');
    assert.equal(await page.locator('tbody tr').count(), 4);

    // Closed positions expands in a single click (no double collapsible)
    assert.deepEqual(closedRequests, []);
    await page.getByRole('button', { name: /Closed Positions\s*1/ }).click();
    await page.getByText('SYNOLD').waitFor();
    assert.deepEqual(closedRequests, ['1']);

    // 4. Error state & recovery workflow
    fail3mHistory = true;
    const perfCard = page.locator('.glass', { hasText: 'Portfolio Performance' }).first();
    await perfCard.getByRole('button', { name: '3M' }).click();
    await perfCard.getByText('Failed to load history').waitFor();
    const retryBtn = perfCard.getByRole('button', { name: 'Retry' });
    await retryBtn.waitFor();

    fail3mHistory = false;
    await retryBtn.click();
    const chart = perfCard.getByRole('slider', { name: 'Portfolio Performance history' });
    await chart.waitFor();
    await chart.press('Home');
    assert.match(await chart.getAttribute('aria-valuetext'), /2026-03-23, Portfolio \$4,300\.00/);
    await chart.press('ArrowRight');
    assert.match(await chart.getAttribute('aria-valuetext'), /2026-03-24, Portfolio \$4,410\.00/);
    await chart.press('End');
    assert.equal(await chart.getAttribute('aria-valuenow'), '3');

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

    // Replacement stays local until the user reviews and confirms. Cancel,
    // replacing a selection and malformed files must not reuse prior consent.
    let releasePreview;
    pausePreview = new Promise(resolve => { releasePreview = resolve; });
    const started = page.waitForRequest(req => req.url().includes('/preview-context?kind=import'));
    await page.getByTestId('import-file').setInputFiles({
      name: 'cancel.csv', mimeType: 'text/csv', buffer: Buffer.from(SYNTHETIC_CSV),
    });
    await started;
    await page.getByTestId('cancel-preview').click();
    releasePreview();
    pausePreview = null;
    await page.getByRole('button', { name: 'Import CSV' }).click();
    await page.getByTestId('import-file').setInputFiles({
      name: 'PRIVATE.csv', mimeType: 'text/csv',
      buffer: Buffer.from(SYNTHETIC_CSV.split('\n').filter(line => !line.includes('Roth IRA')).join('\n')),
    });
    await page.getByTestId('file-preview').waitFor();
    assert.match(await page.getByTestId('preview-warnings').innerText(), /Accounts missing.*1/);
    assert.equal(await page.getByTestId('apply-preview').isDisabled(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByTestId('confirm-replacement').check();
    await page.getByTestId('cancel-preview').click();
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await page.getByTestId('restore-file').setInputFiles(backupFile);
    await page.getByTestId('file-preview').waitFor();
    assert.deepEqual(await page.getByTestId('count-holdings').locator('td').allTextContents(), ['4', '1']);
    assert.deepEqual(await page.getByTestId('count-dailyTotals').locator('td').allTextContents(), ['3', '1']);
    assert.equal(await page.getByTestId('apply-preview').isDisabled(), true);
    await page.getByTestId('confirm-replacement').check();
    await page.getByTestId('restore-file').setInputFiles({ ...backupFile, buffer: Buffer.from('{"PRIVATE":') });
    await page.getByRole('alert').waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /PRIVATE/);
    assert.equal(await page.getByTestId('apply-preview').count(), 0);
    await page.getByTestId('restore-file').setInputFiles(backupFile);
    await page.getByTestId('file-preview').waitFor();
    assert.equal(await page.getByTestId('apply-preview').isDisabled(), true);
    await page.getByTestId('cancel-preview').click();
    await page.getByText('Total Value', { exact: true }).first().waitFor();
    assert.equal(writes.length, 1);
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await page.getByTestId('restore-file').setInputFiles(backupFile);
    await page.getByTestId('confirm-replacement').check();
    assert.equal(writes.length, 1);
    await page.getByTestId('apply-preview').click();
    await page.getByRole('heading', { name: 'Portfolio Tracker' }).waitFor();
    await page.getByRole('button', { name: /Holdings\s*1/ }).click();
    await page.getByText('Showing 1 of 1').waitFor();
    assert.match(await page.locator('tbody').innerText(), /MOCK/);
    assert.deepEqual(writes, [{ path: '/api/import', revision: 'reviewed' }, { path: '/api/restore', revision: 'reviewed' }]);
    assert.ok(previewRequests.every(r => r.method === 'GET' && r.body === null && /^\?kind=(import|restore)$/.test(r.query)));
    assert.equal(blockedExternalRequests, 0, 'app should never attempt external network requests');
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(
      consoleErrors.filter(e => !e.includes('500')),
      [],
      `unexpected console errors: ${consoleErrors.join('; ')}`,
    );

    console.log(JSON.stringify({
      status: 'PASS',
      workflows: ['offline-comparison', 'import-preview', 'deduplicated-history', 'reload', 'filtering-sorting', 'error-recovery', 'mobile-375px',
        'local-replacement-review', 'cancel-pending-preview', 'cancel-import-and-restore', 'invalid-backup', 'confirm-restore'],
      readOnlyRequests: previewRequests.length,
      confirmedWrites: writes.length,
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
