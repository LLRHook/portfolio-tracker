import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCurrency,
  formatCurrencyCompact,
  formatPercent,
  formatShortDate,
} from '../src/utils/format.js';
import {
  getHoldingKey,
  computePortfolioTotals,
  prepareHoldingsRows,
  filterAndSortHoldings,
  buildAllocationSegments,
  mergeHistorySeries,
  computeAlphaSeries,
  computeDaySummary,
  parseCsvPreview,
} from '../src/utils/portfolio.js';
import { api, clearHistoryCache, setActiveProfile } from '../src/api.js';

test('format utilities handle valid numbers, negatives, and nulls safely', () => {
  assert.equal(formatCurrency(1234.5), '$1,234.50');
  assert.equal(formatCurrency(null), '—');
  assert.equal(formatCurrencyCompact(1234.5), '$1,235');
  assert.equal(formatPercent(3.456), '+3.46%');
  assert.equal(formatPercent(-1.2), '-1.20%');
  assert.equal(formatShortDate('2026-03-05'), 'Mar 5');
});

test('prepareHoldingsRows and filterAndSortHoldings support multi-account keys, search, account filter, and sorting', () => {
  const holdings = [
    { symbol: 'SYN1', accountName: 'Individual', description: 'Synthetic Alpha', quantity: 10, currentPrice: 100, currentValue: 1000, gainLossPercent: 20, dayChangePercent: 1.5 },
    { symbol: 'SYN1', accountName: 'Roth IRA', description: 'Synthetic Alpha', quantity: 5, currentPrice: 100, currentValue: 500, gainLossPercent: 10, dayChangePercent: 1.5 },
    { symbol: 'SYN2', accountName: 'Individual', description: 'Synthetic Beta', quantity: 20, currentPrice: 25, currentValue: 500, gainLossPercent: -10, dayChangePercent: -2.0 },
  ];

  const { rows, totalValue, accounts } = prepareHoldingsRows(holdings);
  assert.equal(totalValue, 2000);
  assert.deepEqual(accounts, ['Individual', 'Roth IRA']);

  // Unique composite keys for same symbol across accounts
  assert.equal(new Set(rows.map(r => r.rowKey)).size, 3);
  assert.equal(getHoldingKey(holdings[0]), 'SYN1:Individual');
  assert.equal(getHoldingKey(holdings[1]), 'SYN1:Roth IRA');

  // Search filter
  const betaOnly = filterAndSortHoldings(rows, { query: 'beta' });
  assert.equal(betaOnly.length, 1);
  assert.equal(betaOnly[0].symbol, 'SYN2');

  // Account filter
  const iraOnly = filterAndSortHoldings(rows, { account: 'Roth IRA' });
  assert.equal(iraOnly.length, 1);
  assert.equal(iraOnly[0].rowKey, 'SYN1:Roth IRA');

  // Sort by contribution descending: SYN1 Ind (+10%), SYN1 IRA (+2.5%), SYN2 (-2.5%)
  const byContrib = filterAndSortHoldings(rows, { sortKey: 'contribution', sortAsc: false });
  assert.deepEqual(byContrib.map(r => r.rowKey), ['SYN1:Individual', 'SYN1:Roth IRA', 'SYN2:Individual']);
});

test('computePortfolioTotals computes single-pass value, gain/loss, and holdings day-change fallback', () => {
  const holdings = [
    { symbol: 'SYN1', quantity: 10, costBasis: 80, currentValue: 1000, gainLoss: 200, dayChange: 2 },
    { symbol: 'SYN2', quantity: 5, costBasis: 40, currentValue: 250, gainLoss: 50, dayChange: -1 },
  ];
  const totals = computePortfolioTotals(holdings);
  assert.equal(totals.totalValue, 1250);
  assert.equal(totals.totalCostBasis, 1000);
  assert.equal(totals.totalGainLoss, 250);
  assert.equal(totals.gainLossPercent, 25);
  assert.equal(totals.holdingsDayChange, 15); // 10*2 + 5*(-1)
});

test('buildAllocationSegments bounds SVG segments and labels on 200 holdings while preserving exact total', () => {
  const holdings200 = Array.from({ length: 200 }, (_, i) => ({
    symbol: `SYN${String(i % 100).padStart(3, '0')}`,
    accountName: i < 100 ? 'Individual' : 'Roth IRA',
    description: `Synthetic Corp ${i}`,
    currentValue: 1000 + i * 10,
    dayChangePercent: (i % 7) - 3,
  }));

  const expectedTotal = holdings200.reduce((s, h) => s + h.currentValue, 0);
  const { totalValue, segments, labels, segmentMap } = buildAllocationSegments(holdings200, { maxSlices: 12 });

  assert.equal(totalValue, expectedTotal);
  assert.equal(segments.length, 13, 'should bound to top 12 + 1 Other slice');
  assert.equal(labels.length, 13, 'should bound callout labels to 13');
  assert.equal(segmentMap.size, 13);
  assert.equal(segments[12].isOther, true);
  assert.equal(segments[12].otherCount, 188);

  const sumPct = segments.reduce((s, seg) => s + seg.pct, 0);
  assert.ok(Math.abs(sumPct - 1) < 1e-9, `segment percentages should sum to 1, got ${sumPct}`);

  // All callout label Y coordinates must remain inside viewBox [20, 380]
  for (const l of labels) {
    assert.ok(l.idealY >= 20 && l.idealY <= 380, `label ${l.symbol} Y=${l.idealY} out of bounds`);
  }
});

test('mergeHistorySeries, computeAlphaSeries, and computeDaySummary preserve exact semantics', () => {
  const portfolio = [
    { date: '2026-03-23', totalValue: 10000, dayGainLoss: 0 },
    { date: '2026-03-24', totalValue: 10500, dayGainLoss: 500 },
    { date: '2026-03-25', totalValue: 10400, dayGainLoss: -100 },
  ];
  const benchmark = [
    { date: '2026-03-23', spValue: 10000 },
    { date: '2026-03-24', spValue: 10200 },
    { date: '2026-03-25', spValue: 10300 },
    { date: '2026-03-26', spValue: 10350 },
  ];

  const merged = mergeHistorySeries(portfolio, benchmark);
  assert.equal(merged.length, 4);
  assert.deepEqual(merged[1], { date: '2026-03-24', totalValue: 10500, dayGainLoss: 500, spValue: 10200 });
  assert.deepEqual(merged[3], { date: '2026-03-26', spValue: 10350 });

  const alpha = computeAlphaSeries(portfolio, benchmark);
  assert.equal(alpha.length, 2);
  assert.equal(alpha[0].dailyAlpha, 300); // +500 - +200
  assert.equal(alpha[1].dailyAlpha, -200); // -100 - +100
  assert.equal(alpha[1].cumulativeAlpha, 100);

  const summary = computeDaySummary(portfolio, benchmark);
  assert.equal(summary.dayChange, -100);
  assert.equal(summary.spDayChange, 100);
  assert.equal(computeDaySummary([portfolio[0]], benchmark), null);
});

test('parseCsvPreview handles BOM, quoted commas, alphanumeric accounts, disclaimers, and bounded preview rows', () => {
  const lines = [
    '\uFEFFAccount Number,Account Name,Symbol,Description,Quantity,Last Price,Current Value,Average Cost Basis',
  ];
  for (let i = 0; i < 25; i++) {
    const acct = i % 2 === 0 ? '123456789' : 'Z98765432';
    lines.push(`${acct},Individual,SYN${i},"SYNTHETIC, CORP ${i}",10,$100.00,"$1,000.00",$80.00`);
  }
  lines.push('123456789,Individual,SPAXX**,FIDELITY MONEY MARKET,,--,"$2,500.00",--');
  lines.push('');
  lines.push('"The data and information in this spreadsheet is provided for your use."');
  lines.push('"Date downloaded Mar-24-2026"');

  const res = parseCsvPreview(lines.join('\n'), 10);
  assert.equal(res.totalCount, 26);
  assert.equal(res.previewRows.length, 10);
  assert.equal(res.previewRows[0].description, 'SYNTHETIC, CORP 0');
  assert.equal(res.previewRows[0].costBasis, '$80.00');
});

test('api.getHistory deduplicates concurrent Dashboard/PerformanceChart/AlphaChart fetches and invalidates on write', async () => {
  clearHistoryCache();
  let fetchCalls = 0;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    fetchCalls++;
    await new Promise(r => setTimeout(r, 10));
    if (String(url).includes('/history')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          portfolio: [{ date: '2026-03-24', totalValue: 1000 }],
          benchmark: [{ date: '2026-03-24', spValue: 1000 }],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };

  try {
    // Simulate Dashboard + PerformanceChart + AlphaChart mounting simultaneously
    const [r1, r2, r3] = await Promise.all([
      api.getHistory('1m'),
      api.getHistory('1m'),
      api.getHistory('1m'),
    ]);
    assert.equal(fetchCalls, 1, 'three concurrent callers for 1m should trigger exactly 1 HTTP request');
    assert.deepEqual(r1, r2);
    assert.deepEqual(r2, r3);

    // Subsequent call within TTL hits cache
    await api.getHistory('1m');
    assert.equal(fetchCalls, 1);

    // Deleting holdings invalidates cache
    await api.deleteHoldings();
    assert.equal(fetchCalls, 2);

    await api.getHistory('1m');
    assert.equal(fetchCalls, 3, 'cache should refresh after mutation');
  } finally {
    globalThis.fetch = origFetch;
    clearHistoryCache();
  }
});

test('api.getHistory isolates and evicts cached history on profile switch, logout, 401, and stale in-flight races', async () => {
  setActiveProfile(null);
  clearHistoryCache();

  let currentUser = 'profileA';
  let historyCalls = 0;
  let releaseProfileARequest = null;
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes('/login')) {
      return { ok: true, status: 200, json: async () => ({ success: true, username: currentUser }) };
    }
    if (s.includes('/logout')) {
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    if (s.includes('/status')) {
      return { ok: true, status: 200, json: async () => ({ linked: true, username: currentUser }) };
    }
    if (s.includes('/history')) {
      historyCalls++;
      const callNum = historyCalls;
      if (callNum === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ portfolio: [{ date: '2026-03-24', totalValue: 1111 }], benchmark: [] }),
        };
      }
      if (callNum === 2) {
        // Hold this request in-flight while profile switches to profileB
        await new Promise((resolve) => { releaseProfileARequest = resolve; });
        return {
          ok: true,
          status: 200,
          json: async () => ({ portfolio: [{ date: '2026-03-24', totalValue: 9999 }], benchmark: [] }),
        };
      }
      if (callNum === 3) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ portfolio: [{ date: '2026-03-24', totalValue: 2222 }], benchmark: [] }),
        };
      }
      if (callNum === 4) {
        return { ok: false, status: 401, json: async () => ({ error: 'Unauthorized' }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ portfolio: [{ date: '2026-03-24', totalValue: 3333 }], benchmark: [] }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  try {
    // Profile A caches 1m
    await api.status();
    const resA = await api.getHistory('1m');
    assert.equal(resA.portfolio[0].totalValue, 1111);
    assert.equal(historyCalls, 1);

    // Start an in-flight 3m request for profile A, then switch to profile B before it resolves
    const inFlightA = api.getHistory('3m');
    currentUser = 'profileB';
    await api.login('profileB', 'synthetic-pass');
    releaseProfileARequest();
    await inFlightA;

    // Profile B must NOT receive profile A's cached 1m or stale in-flight 3m data
    const resB = await api.getHistory('1m');
    assert.equal(resB.portfolio[0].totalValue, 2222);
    assert.equal(historyCalls, 3);

    // 401 evicts cache cleanly
    await assert.rejects(() => api.getHistory('1w'), /Unauthorized/);

    // Logout also evicts cache and forces fresh fetch on next profile
    await api.logout();
    const afterLogout = await api.getHistory('1m');
    assert.equal(afterLogout.portfolio[0].totalValue, 3333);
    assert.equal(historyCalls, 5);
  } finally {
    globalThis.fetch = origFetch;
    setActiveProfile(null);
    clearHistoryCache();
  }
});


test('the preview uses one row per imported position and excludes malformed files', () => {
  const csv = 'Account Number,Symbol,Quantity,Cost Basis Total,Average Cost Basis\n' +
    'X1,SYN,10,800,80\nX1,SYN,10,1000,100';
  const result = parseCsvPreview(csv);
  assert.equal(result.totalCount, 1);
  assert.equal(result.previewRows[0].quantity, '20');
  assert.equal(result.previewRows[0].costBasis, '$90.00');
  assert.equal(parseCsvPreview('Symbol,Quantity\nSYN,10').totalCount, 0);
});

test('weekend snapshots use the previous close and long gaps fall back to the imported change', () => {
  const series = [{ date: '2026-03-21', totalValue: 1000 }, { date: '2026-03-23', totalValue: 1100 }];
  const benchmark = [{ date: '2026-03-20', spValue: 1000 }, { date: '2026-03-23', spValue: 1100 }];
  assert.equal(computeAlphaSeries(series, benchmark)[0].dailyAlpha, 0);
  assert.equal(computeDaySummary(series, benchmark), null);
  assert.deepEqual(computeAlphaSeries(series, []), []);
});

test('negative balances never cause overlapping pie slices', () => {
  const data = buildAllocationSegments([{ symbol: 'A', currentValue: 400 }, { symbol: 'B', currentValue: -100 }]);
  assert.equal(data.totalValue, 400);
  assert.equal(data.segments[0].pct, 1);
});

test('file submission requires a review, strips filenames and never retries or echoes server details', async () => {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    return { ok: false, status: 409, json: async () => ({ code: 'MISSING_ACCOUNT', error: 'PRIVATE' }) };
  };
  try {
    const file = new File(['fictional'], 'PRIVATE.csv');
    await assert.rejects(api.importCsv(file), /Review the file/);
    await assert.rejects(api.restoreBackup(file), /Review the file/);
    assert.equal(requests.length, 0);
    await assert.rejects(api.importCsv(file, { revision: 'fixture', missing: 1 }),
      err => err.code === 'MISSING_ACCOUNT' && !err.message.includes('PRIVATE'));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/import?confirmReplacement=yes');
    assert.equal(requests[0].options.body.get('file').name, 'positions.csv');
    assert.equal(requests[0].options.headers['X-Portfolio-Revision'], 'fixture');
  } finally {
    globalThis.fetch = original;
  }
});

test('blank, literal all, and exchange-prefixed symbols keep separate filters and chart keys', () => {
  const { rows, accounts } = prepareHoldingsRows([
    { symbol: 'X:Y', accountName: 'all', currentValue: 3 },
    { symbol: 'X', accountName: 'Y:all', currentValue: 2 },
    { symbol: 'X%3AY', accountName: 'all', currentValue: 4 },
    { symbol: 'X:Y', accountName: '', currentValue: 1 },
  ]);
  assert.deepEqual(accounts, ['', 'Y:all', 'all']);
  assert.equal(new Set(rows.map(row => row.rowKey)).size, 4);
  assert.equal(filterAndSortHoldings(rows, { account: '' }).length, 1);
  assert.equal(filterAndSortHoldings(rows, { account: 'all' }).length, 2);
  assert.equal(filterAndSortHoldings(rows).length, 4);
});
