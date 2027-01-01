import { CsvInputError, snapshotDay } from '../../../server/csv.js';
import { parseImport } from '../../../server/preview.js';

export const statuses = {
  new: 'Only in second', missing: 'Only in first',
  units: 'Quantity changed', value: 'Value changed',
  cost: 'Cost changed', stable: 'Unchanged',
};

function checked(amount) {
  if (!Number.isSafeInteger(amount)) {
    throw new CsvInputError('An amount is too large to compare to the cent.');
  }
  return amount;
}

function cents(amount) {
  // Compare exported position totals to the cent after combining lots.
  const [base, exponent = '0'] = Math.abs(amount).toString().split('e');
  const scaled = Number(base + 'e' + (Number(exponent) + 2));
  return checked(Math.sign(amount) * Math.round(scaled)) || 0;
}

function position(holding) {
  if (!holding) return null;
  return {
    quantity: holding.valueOnly ? null : holding.quantity,
    valueCents: cents(holding.currentValue),
    costCents: holding.valueOnly || holding.costBasis == null ? null : cents(holding.quantity * holding.costBasis),
  };
}

function classify(a, b) {
  if (!a) return 'new';
  if (!b) return 'missing';
  if (a.quantity !== b.quantity && (
    a.quantity == null || b.quantity == null ||
    Math.abs(a.quantity - b.quantity) > Number.EPSILON * 8 * Math.max(Math.abs(a.quantity), Math.abs(b.quantity))
  )) return 'units';
  if (a.valueCents !== b.valueCents) return 'value';
  if (a.costCents !== b.costCents) return 'cost';
  return 'stable';
}

export function summarize(rows) {
  const totals = { first: 0, second: 0, change: 0, added: 0, dropped: 0, shared: 0, changed: 0 };
  for (const { first, second, change, status } of rows) {
    totals.first = checked(totals.first + (first?.valueCents ?? 0));
    totals.second = checked(totals.second + (second?.valueCents ?? 0));
    const group = first && second ? 'shared' : first ? 'dropped' : 'added';
    totals[group] = checked(totals[group] + change);
    if (status !== 'stable') totals.changed++;
  }
  totals.change = checked(totals.second - totals.first);
  return totals;
}

export function compareSnapshots(first, second, today = snapshotDay()) {
  const aliases = new Map();
  const accountAlias = number => {
    if (!aliases.has(number)) aliases.set(number, 'Account ' + (aliases.size + 1));
    return aliases.get(number);
  };
  function parse(text, which) {
    try {
      return parseImport(text, today, { accountAlias });
    } catch (err) {
      if (err instanceof CsvInputError) throw new CsvInputError(which + ' file — ' + err.message);
      throw err;
    }
  }
  const a = parse(first, 'First');
  const b = parse(second, 'Second');
  const match = new Map();
  const seen = { first: new Set(), second: new Set() };
  for (const [source, snapshot] of [['first', a], ['second', b]]) {
    for (const holding of snapshot.holdings) {
      const { symbol, accountName: account } = holding;
      const key = JSON.stringify([account, symbol]);
      seen[source].add(account);
      if (!match.has(key)) match.set(key, { account, symbol, first: null, second: null });
      match.get(key)[source] = position(holding);
    }
  }
  const rows = Array.from(match.values(), row => ({
    ...row,
    change: checked((row.second?.valueCents ?? 0) - (row.first?.valueCents ?? 0)),
    status: classify(row.first, row.second),
  }));
  rows.sort((x, y) => Math.abs(y.change) - Math.abs(x.change) || x.symbol.localeCompare(y.symbol));
  const accounts = Array.from(aliases.values());
  return {
    firstDate: a.snapshotDate, secondDate: b.snapshotDate, accounts,
    onlyFirst: accounts.filter(k => !seen.second.has(k)),
    onlySecond: accounts.filter(k => !seen.first.has(k)),
    totals: summarize(rows), rows,
  };
}

export function dateNotice(first, second) {
  if (!first || !second) return 'A date is missing. The files are compared in the order selected.';
  if (first > second) return 'The first export is newer. Use Swap files for chronological order.';
  if (first === second) return 'Both exports have the same date. Check that these are the intended files.';
  return '';
}
