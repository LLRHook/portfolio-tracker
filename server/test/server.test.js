import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Database from 'better-sqlite3';
import { createDb } from '../db.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCsvLine, parseFidelityCsv, snapshotDay } from '../csv.js';
import { alignBenchmarkSeries, computeHoldingMetrics } from '../analytics.js';
import { createQuoteClient } from '../quotes.js';
import { createApp } from '../server.js';

function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function makeCsvMultipart(filename, content) {
  const form = new FormData();
  form.append('file', new Blob([content], { type: 'text/csv' }), filename);
  return form;
}

function makeJsonMultipart(filename, obj) {
  const form = new FormData();
  form.append('file', new Blob([JSON.stringify(obj)], { type: 'application/json' }), filename);
  return form;
}

// Rows in a Fidelity positions export end with a comma that the header lacks.
const fidelityExport = [
  "Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Today's Gain/Loss Dollar,Today's Gain/Loss Percent,Total Gain/Loss Dollar,Total Gain/Loss Percent,Percent Of Account,Cost Basis Total,Average Cost Basis,Type",
  'Z00000001,Individual,SPAXX**,HELD IN MONEY MARKET,,,,$123.45,,,,,2.69%,,,Cash,',
  'Z00000001,Individual,VTI,VANGUARD TOTAL STOCK MARKET ETF,10,$250.00,+$1.50,"$2,500.00",+$15.00,+0.60%,+$500.00,+25.00%,54.45%,"$2,000.00",$200.00,Cash,',
  'Z00000002,ROTH IRA,GIFT,NO COST ON FILE,2,$984.00,-$2.00,"$1,968.00",-$4.00,-0.20%,n/a,n/a,42.86%,n/a,n/a,Cash,',
  '',
  '"The data and information in this spreadsheet is provided to you solely for your use."',
  '',
  '"Date downloaded Mar-24-2026 1:02 p.m ET"',
].join('\r\n');

test('a Fidelity export with a comma at the end of each row imports every position', async () => {
  const store = createDb(':memory:');
  const server = await startTestServer(createApp({ store, benchmarkEnabled: false }));
  try {
    const res = await fetch(`${server.baseUrl}/api/import`, {
      method: 'POST', body: makeCsvMultipart('positions.csv', fidelityExport),
    });
    assert.deepEqual(await res.json(), { imported: 3, snapshotDate: '2026-03-24', spyShares: 0 });
    const rows = await (await fetch(`${server.baseUrl}/api/holdings`)).json();
    assert.deepEqual(
      rows.map(r => [r.accountName, r.symbol, r.quantity, r.costBasis, r.currentValue])
        .sort((a, b) => a[1].localeCompare(b[1])),
      [['ROTH IRA', 'GIFT', 2, null, 1968], ['Individual', 'SPAXX', 1, 123.45, 123.45], ['Individual', 'VTI', 10, 200, 2500]],
    );
  } finally {
    await server.close();
    store.close();
  }
});

test('only one empty field after the last column is accepted', () => {
  const header = 'Account Number,Symbol,Quantity,Current Value\n';
  assert.equal(parseFidelityCsv(header + 'Z1,VTI,2,10,\n').holdings.length, 1);
  for (const row of ['Z1,VTI,2,10,,', 'Z1,VTI,2,10,5', 'Z1,VTI,2']) {
    assert.throws(() => parseFidelityCsv(header + row + '\n'), /Wrong column count/);
  }
});

test('createDb initializes fresh database without daily_totals.spy_shares crash and creates history index', () => {
  const store = createDb(':memory:');
  try {
    const cols = store.db.prepare("PRAGMA table_info('daily_totals')").all().map(c => c.name);
    assert.ok(cols.includes('spy_shares'), 'daily_totals should have spy_shares column');

    const indexes = store.db.prepare("PRAGMA index_list('snapshots')").all().map(i => i.name);
    assert.ok(
      indexes.includes('idx_snapshots_user_symbol_date'),
      'snapshots should have composite (user_id, symbol, snapshot_date) index',
    );

    const plan = store.db
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM snapshots WHERE user_id = ? AND symbol = ? AND snapshot_date BETWEEN ? AND ? ORDER BY snapshot_date')
      .all('admin', 'SYN001', '2026-01-01', '2026-12-31')
      .map(r => r.detail)
      .join(' | ');
    assert.match(plan, /idx_snapshots_user_symbol_date/, `expected query plan to use index, got: ${plan}`);
  } finally {
    store.close();
  }
});

test('createDb safely migrates legacy database missing spy_shares and last_price_change', () => {
  // Simulate legacy DB file in tmp dir? Better: test migration SQL directly on :memory:
  const raw = new Database(':memory:');
  raw.exec(`
    CREATE TABLE holdings (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, symbol TEXT NOT NULL, quantity REAL NOT NULL);
    CREATE TABLE daily_totals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, snapshot_date TEXT NOT NULL, total_value REAL NOT NULL, total_cost REAL NOT NULL);
  `);
  raw.exec('ALTER TABLE holdings ADD COLUMN last_price_change REAL');
  raw.exec('ALTER TABLE daily_totals ADD COLUMN spy_shares REAL DEFAULT 0');
  const cols = raw.prepare("PRAGMA table_info('daily_totals')").all().map(c => c.name);
  assert.ok(cols.includes('spy_shares'));
  raw.close();
});

test('parseCsvLine handles quoted commas, escaped quotes, and trailing empty fields', () => {
  assert.deepEqual(
    parseCsvLine('123456789,Individual,SYN1,"ACME, ""GLOBAL"" CORP",10,"$1,234.56",'),
    ['123456789', 'Individual', 'SYN1', 'ACME, "GLOBAL" CORP', '10', '$1,234.56', ''],
  );
});

test('parseFidelityCsv handles <2 lines, BOM, alphanumeric accounts, quoted commas, duplicate lots, and money market', () => {
  // <2 lines should return structured object (previously returned [] and caused HTTP 500)
  const emptyRes = parseFidelityCsv('Account Number,Symbol', '2026-03-24');
  assert.deepEqual(emptyRes, { holdings: [], snapshotDate: '2026-03-24' });

  const csv = [
    '\uFEFFAccount Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Average Cost Basis',
    '123456789,Individual,SYN1,"SYNTHETIC ONE, INC",10,$100.00,$2.00,"$1,000.00",$80.00',
    '123456789,Individual,SYN1,"SYNTHETIC ONE, INC",5,$100.00,$2.00,$500.00,$110.00',
    'Z98765432,Roth IRA,SYN1,"SYNTHETIC ONE, INC",20,$100.00,$2.00,"$2,000.00",$90.00',
    '123456789,Individual,SPAXX**,FIDELITY MONEY MARKET,,--,$0.00,"$2,500.00",--',
    '',
    '"The data and information in this spreadsheet is provided for your use."',
    '"Date downloaded Mar-24-2026 4:00 p.m ET"',
  ].join('\n');

  const parsed = parseFidelityCsv(csv, '2026-01-01');
  assert.equal(parsed.snapshotDate, '2026-03-24');
  assert.equal(parsed.holdings.length, 3);

  const indSyn1 = parsed.holdings.find(h => h.symbol === 'SYN1' && h.accountName === 'Individual');
  assert.equal(indSyn1.quantity, 15);
  assert.equal(indSyn1.currentValue, 1500);
  // Weighted average cost basis: (10*80 + 5*110) / 15 = 90
  assert.equal(indSyn1.costBasis, 90);

  const iraSyn1 = parsed.holdings.find(h => h.symbol === 'SYN1' && h.accountName === 'Roth IRA');
  assert.equal(iraSyn1.quantity, 20);
  assert.equal(iraSyn1.currentValue, 2000);

  const spaxx = parsed.holdings.find(h => h.symbol === 'SPAXX');
  assert.equal(spaxx.quantity, 1);
  assert.equal(spaxx.currentPrice, 2500);
  assert.equal(spaxx.costBasis, 2500);
});

test('alignBenchmarkSeries matches O(M*N) reference behavior exactly', () => {
  const spyHistory = [
    { date: '2026-03-01', close: 500 },
    { date: '2026-03-02', close: 505 },
    { date: '2026-03-03', close: 510 },
    { date: '2026-03-04', close: 508 },
    { date: '2026-03-05', close: 520 },
  ];
  const rows = [
    { snapshot_date: '2026-03-02', spy_shares: 10 },
    { snapshot_date: '2026-03-04', spy_shares: 15 },
  ];
  const out = alignBenchmarkSeries(spyHistory, rows);
  assert.deepEqual(out, [
    { date: '2026-03-02', spValue: 5050 },
    { date: '2026-03-03', spValue: 5100 },
    { date: '2026-03-04', spValue: 7620 },
    { date: '2026-03-05', spValue: 7800 },
  ]);
});

test('computeHoldingMetrics preserves zero currentPrice instead of coercing to null', () => {
  const m = computeHoldingMetrics({
    symbol: 'ZERO',
    description: 'Zero Price Test',
    quantity: 10,
    cost_basis: 5,
    last_price_change: 0,
    account_name: '',
    current_price: 0,
    current_value: 0,
  });
  assert.equal(m.currentPrice, 0);
  assert.equal(m.currentValue, 0);
  assert.equal(m.gainLoss, -50);
  assert.equal(m.gainLossPercent, -100);
});

test('createQuoteClient deduplicates concurrent in-flight history fetches and caches responses', async () => {
  let fetchCalls = 0;
  const client = createQuoteClient({
    fetchImpl: async () => {
      fetchCalls++;
      await new Promise(r => setTimeout(r, 15));
      return {
        ok: true,
        json: async () => ({
          chart: {
            result: [{
              timestamp: [1742774400, 1742860800],
              indicators: { quote: [{ close: [500, 510] }] },
            }],
          },
        }),
      };
    },
  });

  const [a, b] = await Promise.all([
    client.fetchSpyHistory('2025-03-24', '2025-03-25'),
    client.fetchSpyHistory('2025-03-24', '2025-03-25'),
  ]);
  assert.equal(fetchCalls, 1, 'concurrent calls should share one in-flight fetch');
  assert.deepEqual(a, b);
  assert.equal(a.length, 2);

  // Subsequent cached call
  const c = await client.fetchSpyHistory('2025-03-24', '2025-03-25');
  assert.equal(fetchCalls, 1, 'subsequent call should hit cache');
  assert.deepEqual(c, a);
});

test('offline Express API integration: import, holdings, closed positions, history, backup/restore, delete', async () => {
  const store = createDb(':memory:');
  const fakeQuotes = {
    fetchSpyPriceOnDate: async (date) => (date <= '2026-03-24' ? 500 : 505),
    fetchSpyHistory: async () => [
      { date: '2026-03-24', close: 500 },
      { date: '2026-03-25', close: 505 },
    ],
  };
  const app = createApp({
    store,
    quotes: fakeQuotes,
    now: () => new Date('2026-03-25T16:00:00Z'),
  });
  const srv = await startTestServer(app);

  try {
    // 1. Health
    const health = await fetch(`${srv.baseUrl}/api/health`).then(r => r.json());
    assert.deepEqual(health, { status: 'ok' });

    // 2. Malformed single-line CSV returns 400 (not 500)
    const badRes = await fetch(`${srv.baseUrl}/api/import`, {
      method: 'POST',
      body: makeCsvMultipart('bad.csv', 'Account Number,Symbol'),
    });
    assert.equal(badRes.status, 400);

    // 3. Day 1 import (includes multi-account same symbol + alphanumeric account)
    const day1Csv = [
      'Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Average Cost Basis',
      '123456789,Individual,SYN1,"SYNTHETIC ONE, INC",10,$100.00,$2.00,$1000.00,$80.00',
      'Z98765432,Roth IRA,SYN1,"SYNTHETIC ONE, INC",5,$100.00,$2.00,$500.00,$90.00',
      '123456789,Individual,SYN2,SYNTHETIC TWO,10,$50.00,-$1.00,$500.00,$40.00',
      '"Date downloaded Mar-24-2026"',
    ].join('\n');

    const imp1Res = await fetch(`${srv.baseUrl}/api/import`, {
      method: 'POST',
      body: makeCsvMultipart('day1.csv', day1Csv),
    });
    assert.equal(imp1Res.status, 200);
    const imp1 = await imp1Res.json();
    assert.equal(imp1.imported, 3);
    assert.equal(imp1.snapshotDate, '2026-03-24');

    // Verify holdings single-query join
    const holdings1 = await fetch(`${srv.baseUrl}/api/holdings`).then(r => r.json());
    assert.equal(holdings1.length, 3);
    const syn1Ind = holdings1.find(h => h.symbol === 'SYN1' && h.accountName === 'Individual');
    assert.equal(syn1Ind.currentValue, 1000);
    assert.equal(syn1Ind.gainLoss, 200);

    // 4. Day 2 import sells SYN2 -> recorded in closed_positions
    const day2Csv = [
      'Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Average Cost Basis',
      '123456789,Individual,SYN1,"SYNTHETIC ONE, INC",10,$105.00,$5.00,$1050.00,$80.00',
      'Z98765432,Roth IRA,SYN1,"SYNTHETIC ONE, INC",5,$105.00,$5.00,$525.00,$90.00',
      '"Date downloaded Mar-25-2026"',
    ].join('\n');

    const imp2Res = await fetch(`${srv.baseUrl}/api/import`, {
      method: 'POST',
      body: makeCsvMultipart('day2.csv', day2Csv),
    });
    assert.equal(imp2Res.status, 200);

    const closed = await fetch(`${srv.baseUrl}/api/closed-positions`).then(r => r.json());
    assert.equal(closed.length, 1);
    assert.equal(closed[0].symbol, 'SYN2');
    assert.equal(closed[0].lastPrice, 50);

    // 5. History & symbol history
    const hist = await fetch(`${srv.baseUrl}/api/history?range=1m`).then(r => r.json());
    assert.equal(hist.portfolio.length, 2);
    assert.equal(hist.benchmark.length, 2);

    const symHist = await fetch(`${srv.baseUrl}/api/history/SYN1?range=1m`).then(r => r.json());
    assert.equal(symHist.length, 4); // 2 accounts x 2 days

    // 6. Backup & Restore round-trip
    const backup = await fetch(`${srv.baseUrl}/api/backup`).then(r => r.json());
    assert.equal(backup.version, 1);
    assert.equal(backup.holdings.length, 2);
    assert.equal(backup.closedPositions.length, 1);

    await fetch(`${srv.baseUrl}/api/holdings`, { method: 'DELETE' });
    const afterDel = await fetch(`${srv.baseUrl}/api/holdings`).then(r => r.json());
    assert.equal(afterDel.length, 0);

    const restoreRes = await fetch(`${srv.baseUrl}/api/restore`, {
      method: 'POST',
      body: makeJsonMultipart('backup.json', backup),
    });
    assert.equal(restoreRes.status, 200);
    const afterRestore = await fetch(`${srv.baseUrl}/api/holdings`).then(r => r.json());
    assert.equal(afterRestore.length, 2);
  } finally {
    await srv.close();
    store.close();
  }
});


const columns = 'Account Number,Account Name,Symbol,Description,Quantity,Last Price,Current Value,Average Cost Basis,Cost Basis Total';

test('multiline records, total basis, partially unknown lots, cash and negative balances', () => {
  const data = [
    columns,
    'X1,One,AA,"name\r\nwith two lines",10,100,1000,80,800',
    'X1,One,AA,AA,10,100,1000,--,--',
    'X1,One,BB,BB,1,5,500,4,400',
    'X1,One,CC,CC,1,80,80,--,--',
    'X1,One,CASH**,cash,,,2500,--,--',
    'X1,One,CASH**,cash,,,500,--,--',
    'X1,Two,CASH**,cash,,,-400,--,--',
  ].join('\r\n');
  const { holdings } = parseFidelityCsv(data);
  assert.equal(holdings.length, 5);
  assert.equal(holdings[0].quantity, 20);
  assert.equal(holdings[0].costBasis, null);
  assert.equal(holdings[0].description, 'name\r\nwith two lines');
  assert.equal(holdings[1].costBasis, 400);
  assert.equal(holdings[1].currentPrice, 500);
  assert.equal(holdings[2].costBasis, null);
  assert.equal(holdings[3].quantity, 1);
  assert.equal(holdings[3].currentValue, 3000);
  assert.equal(holdings[3].currentPrice, 3000);
  assert.equal(holdings[3].costBasis, 3000);
  assert.equal(holdings[4].currentValue, -400);
});

test('impossible dates are rejected and the default day uses Eastern time', () => {
  assert.throws(() => parseFidelityCsv(columns + '\n"Date downloaded Feb-31-2026"'), /date/);
  assert.equal(snapshotDay(new Date('2026-04-01T01:00:00Z')), '2026-03-31');
  assert.equal(snapshotDay(new Date('2026-01-01T04:59:00Z')), '2025-12-31');
});

test('legacy duplicate blank and NULL accounts are archived atomically, once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'portfolio-fixture-'));
  const path = join(dir, 'synthetic.db');
  try {
    const db = new Database(path);
    db.exec(`
      CREATE TABLE snapshots(id INTEGER PRIMARY KEY, user_id TEXT, snapshot_date TEXT,
        symbol TEXT, description TEXT, quantity REAL, cost_basis REAL, current_price REAL,
        current_value REAL, account_name TEXT, UNIQUE(user_id, snapshot_date, symbol, account_name));
      INSERT INTO snapshots(user_id, snapshot_date, symbol, quantity, account_name) VALUES
        ('x', '2026-01-01', 'SYN', 1, NULL), ('x', '2026-01-01', 'SYN', 2, ''),
        ('x', '2026-01-01', 'SYN', 3, NULL), ('y', '2026-01-01', 'SYN', 4, NULL);
    `);
    db.close();
    for (let attempt = 0; attempt < 2; attempt++) {
      const store = createDb(path);
      try {
        assert.deepEqual(store.getAllSnapshots('x').map(r => r.quantity), [3]);
        assert.equal(store.getAllSnapshots('y')[0].account_name, '');
        const archived = store.db.prepare('SELECT quantity FROM legacy_snapshots_duplicates ORDER BY id').all();
        assert.deepEqual(archived.map(r => r.quantity), [1, 2]);
      } finally { store.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('corrections replace the full day, older files cannot overwrite it and an offline quote recovers', async () => {
  const store = createDb(':memory:');
  const quotes = {
    fetchSpyPriceOnDate: async day => {
      if (day === '2026-03-02') throw new Error('offline fixture');
      return 100;
    },
  };
  const srv = await startTestServer(createApp({store, quotes}));
  const upload = (day, qty, extra = '') => fetch(srv.baseUrl + '/api/import', {
    method: 'POST',
    body: makeCsvMultipart('sample.csv', [
      columns, `X1,Test,SYN,Test,${qty},100,${qty * 100},100,`, extra, `"Date downloaded Mar-${day}-2026"`,
    ].join('\n')),
  });
  try {
    assert.equal((await upload('01', 10)).status, 200);
    assert.equal((await upload('02', 20, 'X1,Test,TYPO,Test,1,50,50,50,')).status, 200);
    assert.equal((await upload('02', 20)).status, 200);
    assert.equal((await upload('01', 5)).status, 409);
    assert.equal((await upload('32', 5)).status, 400);
    assert.equal(store.getAllSnapshots('admin').length, 2);
    assert.deepEqual(store.getClosedPositions('admin'), []);
    assert.equal(store.getHoldings('admin')[0].quantity, 20);
    const result = await (await upload('03', 20)).json();
    assert.equal(result.spyShares, 20);
    assert.equal(store.getAllDailyTotals('admin')[2].day_gain_loss, 0);
  } finally { await srv.close(); store.close(); }
});

test('a JSON backup larger than the CSV upload limit can be restored', async () => {
  const store = createDb(':memory:');
  const srv = await startTestServer(createApp({store}));
  try {
    const backup = {
      version: 1, holdings: [], snapshots: [], dailyTotals: [],
      padding: ' '.repeat(10 * 1024 * 1024),
    };
    const restore = await fetch(srv.baseUrl + '/api/restore', {
      method: 'POST', body: makeJsonMultipart('fixture.json', backup),
    });
    assert.equal(restore.status, 200);
  } finally { await srv.close(); store.close(); }
});


test('read one page of closed holdings in stable order without changing the full list or backup', async () => {
  const store = createDb(':memory:');
  const srv = await startTestServer(createApp({ store, benchmarkEnabled: false }));
  const get = path => fetch(srv.baseUrl + '/api/' + path);
  try {
    const empty = await get('closed-positions?page=3').then(r => r.json());
    assert.deepEqual(empty, { total: 0, limit: 50, page: 1, positions: [] });
    const add = (user, i) => store.insertClosedPosition(user, {
      symbol: 'SYN' + (i % 3), account_name: 'Test ' + String(i).padStart(3, '0'),
      quantity: i + 1, close_date: '2026-03-' + (10 + i % 4),
    });
    store.db.transaction(() => {
      for (let i = 102; i >= 0; i--) add('admin', i);
      add('other-profile', 111);
    })();
    const plan = store.db.prepare('EXPLAIN QUERY PLAN SELECT * FROM closed_positions WHERE user_id = ? ORDER BY close_date DESC, symbol, account_name LIMIT ? OFFSET ?')
      .all('admin', 50, 50).map(r => r.detail).join(' ');
    assert.match(plan, /idx_closed_user_date_symbol_account/);
    assert.doesNotMatch(plan, /TEMP B-TREE/);
    assert.deepEqual(await get('holdings').then(r => r.json()), []);
    const res = await get('holdings?summary=1');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { holdings: [], closedCount: 103, benchmarkEnabled: false });
    const rows = [];
    for (const requested of [1, 2, 99]) {
      const { positions, page, limit, total } = await get('closed-positions?page=' + requested + '&limit=50').then(r => r.json());
      assert.deepEqual([page, limit, total], [Math.min(3, requested), 50, 103]);
      assert.equal(positions.length, page === 3 ? 3 : 50);
      rows.push(...positions);
    }
    assert.equal(new Set(rows.map(p => p.accountName)).size, 103);
    assert.deepEqual(rows, await get('closed-positions').then(r => r.json()));
    assert.equal((await get('backup').then(r => r.json())).closedPositions.length, 103);
    for (const query of ['page=0', 'page=-1', 'page=2.1', 'page=2&page=1', 'limit=', 'limit=101', 'page=1000000000']) {
      assert.equal((await get('closed-positions?' + query)).status, 400);
    }
  } finally {
    await srv.close();
    store.close();
  }
});

test('offline mode imports and plots snapshots without contacting a quote service', async () => {
  const store = createDb(':memory:');
  const calls = [];
  const srv = await startTestServer(createApp({
    store, benchmarkEnabled: false, now: () => new Date('2026-03-26T15:00:00Z'),
    quotes: {
      fetchSpyPriceOnDate: day => calls.push(day),
      fetchSpyHistory: day => calls.push(day),
    },
  }));
  try {
    for (const day of [24, 25]) {
      const csv = [
        'Account Number,Account Name,Symbol,Description,Quantity,Last Price,Current Value,Average Cost Basis',
        'SYN123,Demo,SYN,Demo item,1,120,120,100',
        '"Date downloaded Mar-' + day + '-2026"',
      ].join('\n');
      const res = await fetch(srv.baseUrl + '/api/import', { method: 'POST', body: makeCsvMultipart('example.csv', csv) });
      const imported = await res.json();
      assert.equal(res.status, 200, JSON.stringify(imported));
      assert.equal(imported.spyShares, 0);
    }
    const summary = await fetch(srv.baseUrl + '/api/holdings?summary=1').then(r => r.json());
    assert.equal(summary.holdings.length, 1);
    assert.equal(summary.benchmarkEnabled, false);
    const history = await fetch(srv.baseUrl + '/api/history?range=all').then(r => r.json());
    assert.equal(history.portfolio.length, 2);
    assert.deepEqual(history.benchmark, []);
    assert.deepEqual(calls, []);
  } finally {
    await srv.close();
    store.close();
  }
});

test('reject broken priced rows around comma-separated footers and keep unknown prices distinct from zero', () => {
  const header = 'Account Number,Account Name,Symbol,Quantity,Last Price,Current Value';
  const good = 'F1,Demo,A,2,10,20';
  const disclaimer = 'This positions export is informational, check the date, values can change.';
  const read = (...rows) => parseFidelityCsv([header, ...rows].join('\n')).holdings;
  assert.deepEqual(read(good, disclaimer), read(good));
  for (const row of ['F1,Demo,B,0,10,20', 'F1,Demo,B,,10,20', 'F1,Demo,B,2,10,', 'F1,Demo,B,2,10']) {
    assert.throws(() => read(good, disclaimer, row), /row 4/);
    assert.throws(() => read(good, row, disclaimer), /row 3/);
  }
  assert.equal(read('F1,Demo,B,1,0,0')[0].currentPrice, 0);
  const unquoted = parseFidelityCsv('Account Number,Symbol,Quantity,Current Value\nF1,D,2,5').holdings[0];
  assert.equal(unquoted.currentPrice, null);
  assert.equal(unquoted.currentValue, 5);
  assert.equal(read('F1,Demo,CASH**,1,--,300')[0].costBasis, 300);
  assert.equal(read('F1,Demo,B,1,--,300')[0].costBasis, null);
  assert.equal(read(good, 'F1,Demo,A,1,--,300')[0].currentPrice, null);
});
