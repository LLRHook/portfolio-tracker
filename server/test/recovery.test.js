import test from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../db.js';
import { createApp } from '../server.js';
import { parseFidelityCsv } from '../csv.js';

const header = 'Account Number,Account Name,Symbol,Description,Quantity,Last Price,Last Price Change,Current Value,Average Cost Basis';

test('quotes are special only at field boundaries and units stay consistent', () => {
  const csv = [header,
    'A1,One,X1,3" device,10000,99.5,0.25,9950,98',
    'A1,One,X2,"Device, tiny",1,10,1,10,8',
    'A1,One,X3,2" device,2,10,1,20,8',
  ].join('\n');
  const {holdings} = parseFidelityCsv(csv);
  assert.equal(holdings.length, 3);
  assert.equal(holdings[0].lastPriceChange * holdings[0].quantity, 25);
  assert.ok(Math.abs(holdings[0].costBasis * holdings[0].quantity - 9800) < 1e-8);
  assert.throws(() => parseFidelityCsv(csv + '\nA1,One,X2,Missing,1,--,--,--,8'), /missing values/);
});

test('legacy backup keeps both unnamed lots, rejects ambiguous history before touching data', () => {
  const db = createDb(':memory:');
  try {
    const holdings = [10,5].map(quantity => ({ symbol: 'SYN', account_name: null, quantity, cost_basis: 80 }));
    const snapshots = holdings.map(h => ({...h, snapshot_date: '2026-01-01', current_price: 100, current_value: h.quantity*100}));
    const totals = [{snapshot_date: '2026-01-01', total_value: 1500, total_cost: 1200}];
    const counts = db.restoreUserData('admin', holdings, snapshots, totals, []);
    assert.deepEqual(counts, {holdings:1, snapshots:1});
    assert.equal(db.getHoldings('admin')[0].quantity, 15);
    assert.equal(db.getAllSnapshots('admin')[0].current_value, 1500);
    assert.throws(() => db.restoreUserData('admin', [], snapshots, [], []), /Ambiguous duplicate/);
    assert.equal(db.getHoldings('admin')[0].quantity, 15);
  } finally {db.close();}
});

test('future dates, missing accounts, cost gaps and deliberate restart are distinct operations', async () => {
  const store = createDb(':memory:');
  const app = createApp({
    store,
    quotes: {fetchSpyPriceOnDate: async () => 100},
    now: () => new Date('2026-01-10T17:00:00Z'),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((ok, fail) => server.once('listening', ok).once('error', fail));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  function upload(day, name, cost, query = '') {
    const form = new FormData();
    const body = [header, `A1,${name},X,Test,10,100,1,1000,${cost}`, `"Date downloaded Jan-${day}-2026"`].join('\n');
    form.append('file', new Blob([body]), 'sample.csv');
    return fetch(base + 'import' + query, {method:'POST',body:form});
  }
  try {
    assert.equal((await upload('11','One',100)).status, 400);
    assert.equal((await upload('04','One',100)).status, 200);
    assert.equal((await upload('04','Two',100)).status, 409);
    assert.equal(store.getAllSnapshots('admin')[0].account_name,'One');
    assert.equal((await upload('04','Two',100,'?confirmReplacement=yes')).status, 200);
    assert.equal((await upload('05','Two','--')).status, 200);
    assert.equal((await (await upload('06','Two',100)).json()).spyShares,10);
    await fetch(base+'holdings',{method:'DELETE'});
    assert.equal(store.getAllDailyTotals('admin').length,3);
    await fetch(base+'holdings?includeHistory=yes',{method:'DELETE'});
    assert.equal(store.getAllDailyTotals('admin').length,0);
    assert.equal((await upload('02','Two',100)).status,200);
  } finally {
    await new Promise(ok => server.close(ok));
    store.close();
  }
});
