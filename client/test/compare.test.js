import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSnapshots, dateNotice, summarize } from '../src/compare/reconcile.js';
import { parseImport } from '../../server/preview.js';

const header = 'Account Number,Account Name,Symbol,Quantity,Current Value,Cost Basis Total\n';
const csv = (content, day) => header + content + (day ? '\n"Date downloaded Apr-' + day + '-2026"' : '');
const compare = (a, b) => compareSnapshots(a, b, '2026-05-01');

test('separate same-name accounts across renames and lots, and never export identifiers or account labels', () => {
  const first = csv('X00011,Personal,ONE,2,12,9\nX00011,Personal,ONE,3,16,12\nY00022,Personal,ONE,9,12,7', '01');
  const second = csv('X00011,Alias,ONE,5,35,21\nY00022,Personal,ONE,10,30,19', '03');
  const a = compare(first, second);
  assert.deepEqual(a.accounts, ['Account 1', 'Account 2']);
  assert.deepEqual(a.rows.map(row => row.status), ['units', 'value']);
  assert.equal(a.rows[1].first.costCents, 2100);
  assert.deepEqual(a.totals, { first: 4000, second: 6500, change: 2500, added: 0, dropped: 0, shared: 2500, changed: 2 });
  assert.doesNotMatch(JSON.stringify(a), /X00011|Y00022|Personal|Alias/);
  assert.throws(() => parseImport(first, '2026-05-01'), { code: 'ACCOUNT_LABELS' });
  const choices = [{ row: 2, name: 'Primary' }, { row: 4, name: 'Second' }];
  const saved = parseImport(first, '2026-05-01', { choices });
  assert.deepEqual(saved.holdings.map(h => [h.quantity, h.accountName]), [[5, 'Primary'], [9, 'Second']]);
  assert.doesNotMatch(JSON.stringify(saved), /X00011|Y00022/);
});

test('separate missing accounts and new positions without labeling them trades', () => {
  const a = csv('X1,Demo,ONE,2,4.18,1\nX1,Demo,TWO,3,-6.11,2\nX2,Demo,THREE,1,4.14,2');
  const b = csv('X1,Demo,ONE,2,4.18,2\nX3,Demo,THREE,1,4.14,2');
  const out = compare(a, b);
  assert.deepEqual(out.onlyFirst, ['Account 2']);
  assert.deepEqual(out.onlySecond, ['Account 3']);
  assert.deepEqual(out.rows.map(row => row.status).sort(), ['cost', 'missing', 'missing', 'new']);
  assert.equal(out.firstDate, null);
  assert.equal(out.totals.change, 611);
  assert.equal(out.totals.change, out.totals.shared + out.totals.added + out.totals.dropped);
  assert.equal(compare(b, a).totals.change, -611);
  assert.equal(summarize(out.rows.filter(row => row.account === 'Account 3')).change, 414);
});

test('unknown basis, cash-only rows, cents, zero and fractional lot precision are explicit', () => {
  const a = csv('X1,Demo,A,0.1,0.12,--\nX1,Demo,A,0.2,0.18,0.3\nX1,Demo,CASH,,12.43,\nX1,Demo,F,1,-1.005,');
  const b = csv('X1,Demo,A,0.3,0.30,--\nX1,Demo,CASH,,12.43,\nX1,Demo,F,1,0,');
  const { rows, totals } = compare(a, b);
  assert.equal(rows.find(row => row.symbol === 'A').first.costCents, null);
  assert.equal(rows.find(row => row.symbol === 'CASH').first.quantity, null);
  assert.equal(totals.changed, 1);
  assert.equal(totals.change, 101);
  assert.equal(rows[0].second.valueCents, 0);
});

test('missing, identical and reverse dates are visible, malformed and oversized values fail explicitly', () => {
  const good = csv('X1,Demo,ONE,2,3,1', '03');
  assert.match(dateNotice(null, '2026-04-01'), /missing/);
  assert.match(dateNotice('2026-04-02', '2026-04-02'), /same date/);
  assert.match(dateNotice('2026-04-02', '2026-04-01'), /newer/);
  assert.equal(dateNotice('2026-04-01', '2026-04-02'), '');
  assert.throws(() => compare(good, 'not a csv'), /Second file/);
  assert.throws(() => compare(good.replace('2026', '2030'), good), /future/);
  assert.throws(() => compare(csv('X1,Demo,ONE,1,2000000000000000,1'), good), /too large/);
  assert.throws(() => compare(good, csv('X1,Demo,ONE,1,--,1')), /current value/);
});

test('a large comparison balances to the cent with no row dropped', () => {
  const shifts = n => csv(Array.from({ length: 10000 }, (_, i) => 'X1,Demo,P' + i + ',3,' + (i + n) + ',1').join('\n'));
  const result = compare(shifts(0), shifts(1));
  assert.equal(result.rows.length, 10000);
  assert.equal(result.totals.change, 1000000);
  assert.equal(result.totals.changed, 10000);
});
