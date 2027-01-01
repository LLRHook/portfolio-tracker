import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createDb } from '../db.js';
import { createApp } from '../server.js';
import { previewBackup, previewImport } from '../preview.js';

const day = '2026-03-01';
const header = 'Account Number,Account Name,Symbol,Quantity,Current Value,Average Cost Basis';
const first = 'X1,One,FAKE,3,12,2';
const second = 'X2,Two,OTHER,4,16,--';
const csv = (date, ...rows) => [header, ...rows, '"Date downloaded Mar-' + date + '-2026"'].join('\n');
const position = { symbol: 'FAKE', quantity: 3, account_name: null, cost_basis: 2 };
const snapshot = { ...position, snapshot_date: day, current_price: 4, current_value: 12 };
const total = { snapshot_date: day, total_cost: 12, total_value: 24 };
const legacy = {
  version: 1,
  holdings: [position, { ...position, account_name: '' }],
  snapshots: [snapshot, { ...snapshot, account_name: '' }],
  dailyTotals: [total],
};

async function fixture(t) {
  const store = createDb(':memory:');
  const quotes = { calls: 0, async fetchSpyPriceOnDate() { this.calls++; return 10; } };
  const server = createApp({ store, quotes, now: () => new Date('2026-03-10T15:00:00Z') }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const context = async kind => {
    const response = await fetch(base + 'preview-context?kind=' + kind);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const send = async (kind, text, review) => {
    const form = new FormData();
    form.append('file', new Blob([text]), 'PRIVATE.fixture');
    const res = await fetch(base + kind + (review.missing ? '?confirmReplacement=yes' : ''), {
      method: 'POST', headers: { 'X-Portfolio-Revision': review.revision }, body: form,
    });
    return { status: res.status, body: await res.json() };
  };
  const backup = () => fetch(base + 'backup').then(r => r.json());
  const counts = async () => {
    const data = await backup();
    return Object.fromEntries(['holdings', 'snapshots', 'dailyTotals', 'closedPositions'].map(k => [k, data[k].length]));
  };
  return { store, quotes, context, send, backup, counts };
}

test('read-only CSV preview matches actual rows for lots, closures, corrections and omitted accounts', async t => {
  const { quotes, context, send, backup, counts } = await fixture(t);
  for (const [i, text] of [
    csv('01', first, first, second), csv('02', first), csv('02', first, second), csv('02', second),
  ].entries()) {
    const before = await backup();
    const state = await context('import');
    const review = previewImport(text, state);
    assert.deepEqual(review.before, await counts());
    assert.deepEqual(await backup(), before);
    assert.equal(quotes.calls, i);
    if (i === 3) {
      assert.equal(review.missing, 1);
      assert.match(review.warnings.join(' '), /entire saved snapshot.*Accounts missing/);
      assert.equal((await send('import', text, state)).status, 409);
      assert.deepEqual(await backup(), before);
    }
    const result = await send('import', text, review);
    assert.equal(result.status, 200);
    assert.equal(result.body.snapshotDate, review.snapshotDate);
    assert.deepEqual(await counts(), review.after);
    const actual = await backup();
    assert.deepEqual(actual.holdings.map(row => row.quantity), review.rows.map(row => row.quantity));
    assert.equal(quotes.calls, i + 1);
  }
});

test('legacy backup review and commit agree after normalization, with optional closed positions', async t => {
  const { store, quotes, context, send, backup, counts } = await fixture(t);
  store.restoreUserData('admin', [position], [snapshot], [total], [{ ...position, close_date: day }]);
  for (const data of [legacy, { ...legacy, closedPositions: [{ ...position, close_date: day }] }]) {
    const text = '\uFEFF' + JSON.stringify(data);
    const before = await backup();
    const state = await context('restore');
    assert.deepEqual(Object.keys(state).sort(), ['counts', 'revision']);
    const review = previewBackup(text, state);
    assert.deepEqual(review.before, await counts());
    assert.deepEqual(await backup(), before);
    assert.equal(review.after.holdings, 1);
    assert.equal(review.after.snapshots, 1);
    assert.match(review.warnings.join(' '), /duplicate legacy rows/);
    const result = await send('restore', text, review);
    assert.equal(result.status, 200);
    assert.deepEqual(await counts(), review.after);
    assert.equal((await backup()).holdings[0].quantity, 6);
    assert.equal(quotes.calls, 0);
  }
});

test('invalid files never partially replace data, leak inputs or contact quotes', async t => {
  const { store, quotes, context, send, backup } = await fixture(t);
  store.restoreUserData('admin', [position], [snapshot], [total], []);
  const before = await backup();
  const state = await context('import');
  const invalidCsv = [
    csv('02', first, 'X2,PRIVATE,OTHER,NaN,100,2'),
    csv('02', first, 'INVALID,PRIVATE,OTHER,10,100,2'),
    csv('02', first, 'X2,PRIVATE,,1,100,2'),
    csv('02', first, 'X2,PRIVATE,OTHER,1,100'),
    csv('02', first, 'X2,PRIVATE,OTHER,1,--,2'),
    csv('02', first, 'X2,PRIVATE,OTHER,1,20,PRIVATE'),
    csv('02', first, 'X2,"PRIVATE"x,OTHER,1,20,2'),
    csv('02', first, 'X2,"PRIVATE,OTHER,1,20,2'),
    csv('32', first), csv('11', first),
  ];
  const invalidBackups = ['null', '{"PRIVATE":', ...[
    { version: 2 }, { holdings: [position, { ...position, quantity: 'PRIVATE' }] },
    { holdings: [null] }, { snapshots: [{ ...snapshot, snapshot_date: '2026-02-31' }] },
    { dailyTotals: [total, total] }, { closedPositions: {} }, { closedPositions: [position] },
    { holdings: [], snapshots: [], dailyTotals: [] },
    { holdings: [], dailyTotals: [{ ...total, total_value: 123 }] },
  ].map(change => JSON.stringify({ ...legacy, ...change }))];
  for (const [kind, preview, cases] of [['import', previewImport, invalidCsv], ['restore', previewBackup, invalidBackups]]) {
    for (const text of cases) {
      assert.throws(() => preview(text, state), err => !err.message.includes('PRIVATE'));
      const result = await send(kind, text, state);
      assert.equal(result.status, 400);
      assert.doesNotMatch(JSON.stringify(result.body), /PRIVATE/);
      assert.deepEqual(await backup(), before);
    }
  }
  assert.equal((await context('import')).revision, state.revision);
  assert.equal(quotes.calls, 0);
});

test('stale reviews cannot replace a newer portfolio even during a delayed quote', async t => {
  const { store, quotes, context, send, backup } = await fixture(t);
  const state = await context('import');
  const text = csv('02', second);
  const review = previewImport(text, state);
  quotes.fetchSpyPriceOnDate = async () => {
    store.restoreUserData('admin', [position], [snapshot], [total], []);
    return 10;
  };
  const result = await send('import', text, review);
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'STALE_PREVIEW');
  const saved = await backup();
  assert.equal(saved.holdings[0].symbol, position.symbol);
  assert.equal((await send('restore', JSON.stringify(legacy), state)).status, 409);
  assert.deepEqual(await backup(), saved);
});

test('older snapshot-only backups and CSVs without a download footer retain preview parity', async t => {
  const { context, send, counts } = await fixture(t);
  const historical = JSON.stringify({
    version: 1, holdings: [], snapshots: [snapshot], dailyTotals: [],
    closedPositions: [{ ...position, close_date: day }],
  });
  const restore = previewBackup(historical, await context('restore'));
  assert.equal((await send('restore', historical, restore)).status, 200);
  for (const file of [csv('01', second), header + '\n' + first]) {
    const review = previewImport(file, await context('import'));
    if (!file.includes('Date downloaded')) {
      assert.equal(review.snapshotDate, '2026-03-10');
      assert.match(review.warnings.join(' '), /Eastern/);
    }
    assert.equal((await send('import', file, review)).status, 200);
    assert.deepEqual(await counts(), review.after);
  }
});
