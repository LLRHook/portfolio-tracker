import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, unlinkSync, rmdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createDb } from '../db.js';
import { createApp } from '../server.js';
import { previewImport, parseImport } from '../preview.js';

const today = '2026-06-15';
const header = 'Account Number,Account Name,Symbol,Description,Quantity,Current Value,Cost Basis Total';
const a = 'AB10001,Plan,ZED,"A, line\nbreak",3,12,9';
const b = 'AB20002,Plan,ZED,Same ticker,5,40,35';
const more = 'AB10001,Plan,ZED,Second lot,4,16,12';
const csv = (day, ...rows) => [header, ...rows, '"Date downloaded Jun-' + day + '-2026"'].join('\r\n');
const pair = csv('01', a, b, more);
const choices = [{ row: 2, name: 'North' }, { row: 3, name: 'South' }];
const privateIds = /AB10001|AB20002/;

test('duplicate names require a decision before combining lots, even with no name column', () => {
  for (const text of [pair, pair.replaceAll(',Plan,', ',,'), pair.replace(',Account Name,', ',').replaceAll(',Plan,', ',')]) {
    assert.throws(() => parseImport(text, today), e => {
      assert.equal(e.code, 'ACCOUNT_LABELS');
      assert.deepEqual(e.slots.map(s => [s.row, s.rows]), [[2, 2], [3, 1]]);
      assert.doesNotMatch(JSON.stringify(e), privateIds);
      return true;
    });
    const { holdings } = parseImport(text, today, { choices });
    assert.deepEqual(holdings.map(h => [h.accountName, h.quantity, h.currentValue, h.costBasis]),
      [['North', 7, 28, 3], ['South', 5, 40, 7]]);
    assert.doesNotMatch(JSON.stringify(holdings), privateIds);
  }
});

test('distinct accounts with different position types do not share a cash bucket', () => {
  const data = csv('01', a, 'AB20002,Plan,ZED**,Cash,,40,');
  const rows = parseImport(data, today, { choices }).holdings;
  assert.deepEqual(rows.map(r => [r.accountName, r.quantity, r.costBasis]),
    [['North', 3, 3], ['South', 1, 40]]);
  assert.deepEqual(parseImport(csv('01', a, more), today).holdings.map(h => [h.accountName, h.quantity]),
    [['Plan', 7]]);
});

test('choices must match the exact list and have unique, nonempty short names', () => {
  const [first, second] = choices;
  for (const invalid of [
    null, 'no', {}, [], [first], [second, first], [first, second, first],
    [first, { row: 4, name: 'Other' }], [first, null], [first, { ...second, name: 3 }],
    ...['', '   ', ' North ', 'A\nB', 'A\u0000B', 'U'.repeat(97), 'AB20002'].map(name => [first, { ...second, name }]),
  ]) assert.throws(() => parseImport(pair, today, { choices: invalid }), /account|name/i);
});

test('assignment work is bounded without truncating an ordinary import', () => {
  const rows = Array.from({ length: 129 }, (_, i) => 'F' + i + ',Plan ' + i + ',ZED,Test,1,1,1');
  const clean = parseImport(csv('01', ...rows), today, { review: true });
  assert.equal(clean.holdings.length, 129);
  assert.deepEqual(clean.slots, []);
  assert.throws(() => parseImport(csv('01', ...rows, b, a), today), /copy of the export/);
});

async function local(t, store, getQuote = async () => 10) {
  const server = createApp({ store, now: () => new Date(today + 'T19:30:00Z'),
    quotes: { fetchSpyPriceOnDate: getQuote }, benchmarkEnabled: true }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const api = 'http://127.0.0.1:' + server.address().port + '/api/';
  const get = async path => {
    const result = await fetch(api + path);
    assert.equal(result.status, 200);
    return result.json();
  };
  const post = async (data, review, rawChoices, kind = 'import') => {
    const form = new FormData();
    form.append('file', new Blob([data]), 'fixture');
    if (rawChoices !== undefined) form.append('accountLabels', rawChoices);
    const response = await fetch(api + kind + (review.missing ? '?confirmReplacement=yes' : ''), {
      method: 'POST', body: form, headers: { 'X-Portfolio-Revision': review.revision },
    });
    return { status: response.status, body: await response.json() };
  };
  const context = () => get('preview-context');
  const backup = () => get('backup');
  const apply = async (text, names) => {
    const review = previewImport(text, await context(), names);
    const saved = await post(text, review, JSON.stringify(names));
    assert.equal(saved.status, 200);
    assert.deepEqual((await context()).counts, review.after);
    return backup();
  };
  return { post, context, backup, apply };
}

test('API refuses unresolved, malformed and mismatched choices before quotes or writes', async t => {
  let calls = 0;
  const app = await local(t, createDb(':memory:'), async () => { calls++; return 1; });
  const state = await app.context();
  for (const input of [undefined, '', '{', 'null', '[]', '[{}]', JSON.stringify(choices.slice(0, 1))]) {
    const result = await app.post(pair, state, input);
    assert.equal(result.status, 400);
    assert.doesNotMatch(JSON.stringify(result), privateIds);
    if (input === undefined) assert.equal(result.body.code, 'ACCOUNT_LABELS');
  }
  assert.deepEqual(await app.context(), state);
  assert.equal(calls, 0);
});

test('reordered input, one missing account, same-date replacement and backup round trip', async t => {
  const app = await local(t, createDb(':memory:'));
  const first = await app.apply(pair, choices);
  assert.doesNotMatch(JSON.stringify(first), privateIds);
  const reversed = choices.map((c, i) => ({ row: c.row, name: choices[1 - i].name }));
  const next = await app.apply(csv('02', b, a, more), reversed);
  assert.equal(next.closedPositions.length, 0);
  assert.equal(next.snapshots.length, 4);
  const changed = await app.apply(csv('02', a, more), [choices[0]]);
  assert.deepEqual(changed.closedPositions.map(c => [c.account_name, c.quantity]), [['South', 5]]);
  const restored = await app.post(JSON.stringify(next), await app.context(), undefined, 'restore');
  assert.equal(restored.status, 200);
  const backup = await app.backup();
  assert.deepEqual(backup.holdings.map(h => [h.account_name, h.quantity]).sort(), [['North', 7], ['South', 5]]);
  assert.deepEqual(backup.closedPositions, []);
  assert.equal(backup.snapshots.length, 4);
  assert.doesNotMatch(JSON.stringify(backup), privateIds);
});

test('a failing write after holdings replacement rolls back all four tables', async t => {
  const store = createDb(':memory:');
  const app = await local(t, store);
  await app.apply(pair, choices);
  const before = await app.apply(csv('02', a), [choices[0]]);
  assert.equal(before.closedPositions.length, 1);
  store.db.exec("CREATE TEMP TRIGGER stop_final BEFORE INSERT ON daily_totals BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  const failure = await app.post(csv('02', a, b), await app.context(), JSON.stringify(choices));
  assert.equal(failure.status, 500);
  assert.deepEqual(await app.backup(), before);
  store.db.exec('DROP TRIGGER stop_final');
  const after = await app.apply(csv('02', a, b), choices);
  assert.deepEqual(after.closedPositions, []);
});

test('two app instances sharing one file reject a stale writer after the quote returns', async t => {
  const folder = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.tracker-concurrent-'));
  const dbFile = join(folder, 'synthetic.sqlite');
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const left = await local(t, createDb(dbFile), async () => {
    paused.resolve();
    await resume.promise;
    return 15;
  });
  const right = await local(t, createDb(dbFile));
  t.after(() => {
    for (const ext of ['', '-shm', '-wal', '-journal']) if (existsSync(dbFile + ext)) unlinkSync(dbFile + ext);
    rmdirSync(folder);
  });
  const request = left.post(pair, await left.context(), JSON.stringify(choices));
  await paused.promise;
  let winner;
  try { winner = await right.apply(csv('01', a, b), choices); }
  finally { resume.resolve(); }
  const delayed = await request;
  assert.equal(delayed.status, 409);
  assert.equal(delayed.body.code, 'STALE_PREVIEW');
  assert.deepEqual(await left.backup(), winner);
  const reopened = createDb(dbFile);
  try {
    assert.equal(reopened.db.prepare('SELECT sum(quantity) AS qty FROM holdings').get().qty, 8);
  } finally { reopened.close(); }
});

test('account-specific closures keep zero prices, basis fallback and other profiles separate', async t => {
  const store = createDb(':memory:');
  const app = await local(t, store);
  const first = await app.apply(csv('01', a, b,
    'AB10001,Plan,DIM,Unknown quote,1,9,8',
    'AB20002,Plan,ZERO,Zero value,1,0,8'), choices);
  store.db.prepare("UPDATE snapshots SET current_price=0 WHERE symbol='ZERO'").run();
  const other = { symbol: 'DIM', accountName: 'North', quantity: 2 };
  store.upsertHolding('another', other);
  store.insertSnapshot('another', '2026-06-01', other);
  const next = await app.apply(csv('02', a), [choices[0]]);
  assert.equal(first.holdings.length, 4);
  assert.deepEqual(next.closedPositions.map(r => [r.symbol, r.account_name, r.last_price]),
    [['DIM', 'North', 8], ['ZED', 'South', 7], ['ZERO', 'South', 0]]);
  assert.equal(store.getClosedPositions('another').length, 0);
  assert.equal(store.getHoldings('another').length, 1);
});

test('restore cannot leave a partial replacement when SQLite refuses the last table', async t => {
  const store = createDb(':memory:');
  const app = await local(t, store);
  const copy = await app.apply(pair, choices);
  const before = await app.apply(csv('02', a), [choices[0]]);
  const stop = store.restorePrepared;
  store.db.exec("CREATE TEMP TRIGGER fail_restore BEFORE INSERT ON daily_totals BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  assert.throws(() => stop('admin', copy), /fixture/);
  assert.deepEqual(await app.backup(), before);
  assert.equal(store.db.inTransaction, false);
});
