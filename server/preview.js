// Shared by the lazy browser review screen and both write endpoints.
// Only controlled error messages can reach the review UI.
import { CsvInputError, parseFidelityCsv } from './csv.js';
import { savedAccounts, maxAccountChoices, labelLimit } from './accounts.js';
import { BackupFormatError, prepareRestore } from './legacy.js';

export function decodeFile(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new CsvInputError('Choose a UTF-8 file.');
  }
}

export function parseImport(text, today, options) {
  if (text.includes('\0')) throw new CsvInputError('Choose a UTF-8 positions CSV.');
  const accounts = options?.accountAlias ? null : savedAccounts(options?.choices);
  const parsed = parseFidelityCsv(text, accounts ? today : null,
    accounts ? { savedAccount: accounts.resolve } : options);
  const { holdings, snapshotDate } = parsed;
  if (!holdings.length) {
    throw new CsvInputError('No valid holdings found. Check for Account Number and Symbol columns and at least one position.');
  }
  if (snapshotDate > today) throw new CsvInputError('The download date is in the future. Check the export date.');
  if (holdings.some(h => h.currentValue == null)) {
    throw new CsvInputError('Every position needs a current value or price. Check the positions export.');
  }
  if (holdings.some(h => [h.currentValue, h.currentPrice, h.quantity, h.costBasis, h.lastPriceChange]
    .some(n => n != null && !Number.isFinite(n)))) {
    throw new CsvInputError('Position values are out of range. Check the amounts in the CSV.');
  }
  if (accounts) {
    const slots = accounts.assign(holdings);
    if (options?.review) parsed.slots = slots;
  }
  return parsed;
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

const textField = value => value == null || (typeof value === 'string' && !value.includes('\0'));
const validNumber = value => value == null || Number.isFinite(value);

function checkPosition(row, section, index) {
  if (!row || typeof row.symbol !== 'string' || !row.symbol.trim() || !textField(row.symbol) ||
      !textField(row.description) || !textField(row.account_name) || !Number.isFinite(row.quantity) ||
      ![row.cost_basis, row.current_value, row.current_price, row.last_price_change, row.last_price].every(validNumber) ||
      (section === 'snapshots' && !validDate(row.snapshot_date)) ||
      (section === 'closed positions' && !validDate(row.close_date))) {
    throw new BackupFormatError('Invalid ' + section + ' row ' + (index + 1) + '. Check the symbol, numbers and dates or use another backup.');
  }
}

export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new BackupFormatError('Unreadable JSON. Choose a complete Portfolio Tracker backup.');
  }
  if (data?.version !== 1) throw new BackupFormatError('Choose a version 1 Portfolio Tracker backup.');
  const { holdings, snapshots, dailyTotals, closedPositions = [] } = data;
  if (![holdings, snapshots, dailyTotals, closedPositions].every(Array.isArray)) {
    throw new BackupFormatError('Invalid backup lists. Check holdings, snapshots, daily totals and optional closed positions.');
  }
  let owner;
  function checkOwner(row) {
    if (row.user_id == null) return;
    owner ??= row.user_id;
    if (owner !== row.user_id) throw new BackupFormatError('Choose a backup from a single profile.');
  }
  const dates = new Set();
  for (const [i, row] of dailyTotals.entries()) {
    if (!validDate(row?.snapshot_date) || dates.has(row.snapshot_date) ||
        !Number.isFinite(row.total_value) || !Number.isFinite(row.total_cost) ||
        !validNumber(row.day_gain_loss) || !validNumber(row.spy_shares) ||
        (row.holdings_count != null && (!Number.isSafeInteger(row.holdings_count) || row.holdings_count < 0))) {
      throw new BackupFormatError('Invalid daily totals row ' + (i + 1) + '. Check for duplicate dates or invalid numbers.');
    }
    checkOwner(row);
    dates.add(row.snapshot_date);
  }
  for (const [label, rows] of [['holdings', holdings], ['snapshots', snapshots], ['closed positions', closedPositions]]) {
    for (const [i, row] of rows.entries()) {
      checkPosition(row, label, i);
      checkOwner(row);
    }
  }
  // Legacy unnamed lots may have NULL or blank names. All rows are restored
  // under the local profile, independent of exported ids.
  const clean = prepareRestore(holdings, snapshots, dailyTotals);
  const merged = holdings.length + snapshots.length - clean.holdings.length - clean.snapshots.length;
  if (merged) {
    clean.holdings.forEach((row, i) => checkPosition(row, 'holdings', i));
    clean.snapshots.forEach((row, i) => checkPosition(row, 'snapshots', i));
  }
  const closedKeys = new Set();
  for (const row of closedPositions) {
    const key = JSON.stringify([row.symbol, row.account_name || '', row.close_date]);
    if (closedKeys.has(key)) throw new BackupFormatError('Duplicate closed positions. Choose an unmodified backup.');
    closedKeys.add(key);
  }
  return { ...clean, dailyTotals, closedPositions, merged };
}

export function previewBackup(text, context) {
  const { holdings, snapshots, dailyTotals, closedPositions, merged } = parseBackup(text);
  const after = { holdings: holdings.length, snapshots: snapshots.length,
    dailyTotals: dailyTotals.length, closedPositions: closedPositions.length };
  if (Object.values(after).every(n => n === 0)) {
    throw new BackupFormatError('This backup is empty. Select a backup with positions or history.');
  }
  const warnings = ['Restoring replaces all holdings, saved dates and closed positions. Nothing is merged with your current portfolio.'];
  if (!after.holdings) warnings.push('This backup has no current holdings. Only saved history will remain.');
  if (!after.dailyTotals) warnings.push('This backup contains no saved dates.');
  if (merged) warnings.push('The app combined ' + merged + ' duplicate legacy rows. The counts reflect this change.');
  return { before: context.counts, after, warnings, revision: context.revision };
}

export function previewImport(text, context, choices) {
  // Only the local preview gets the bounded assignment list. Never include
  // account numbers in a form field, validation error or SQLite key.
  const savedNames = context.accounts.filter(name => name && name.length <= labelLimit).slice(0, maxAccountChoices);
  let parsed;
  try {
    parsed = parseImport(text, context.today, { choices, review: true });
  } catch (err) {
    if (err.code === 'ACCOUNT_LABELS') err.savedNames = savedNames;
    throw err;
  }
  const { holdings, snapshotDate, slots } = parsed;
  const { counts, latest, previous, latestDate, savedRows, closedRows, accounts, revision } = context;
  if (latestDate && snapshotDate < latestDate) {
    throw Object.assign(new CsvInputError('This CSV predates the latest snapshot. Choose the latest date or a newer export.'), { code: 'OLDER_DATE' });
  }
  const correction = latestDate === snapshotDate;
  const newKeys = new Set(holdings.map(h => JSON.stringify([h.symbol, h.accountName || ''])));
  const incoming = new Set(holdings.map(h => h.accountName || ''));
  const replaced = savedRows.filter(row => row.date === snapshotDate);
  const replacedClosed = closedRows.find(row => row.date === snapshotDate)?.n ?? 0;
  const affected = new Set([...accounts, ...latest.map(row => row.account_name), ...replaced.map(row => row.account_name)]);
  const missing = [...affected].filter(name => !incoming.has(name)).length;
  const closed = (correction ? previous : latest)
    .filter(row => !newKeys.has(JSON.stringify([row.symbol, row.account_name]))).length;
  const after = {
    holdings: holdings.length,
    snapshots: counts.snapshots + holdings.length - replaced.reduce((sum, row) => sum + row.n, 0),
    dailyTotals: counts.dailyTotals + (correction ? 0 : 1),
    closedPositions: counts.closedPositions + closed - replacedClosed,
  };
  const warnings = [correction || replaced.length || replacedClosed
    ? 'This replaces the entire saved snapshot for this date and all current holdings. Earlier dates stay intact.'
    : 'This sets all current holdings from the file. Include every account. Earlier dates stay intact.'];
  if (missing) warnings.push('Accounts missing from this file (' + missing + ') will disappear from the current portfolio.');
  if (closed) warnings.push('The app will mark ' + closed + (closed === 1 ? ' position' : ' positions') + ' as closed on this date.');
  if (!/^\s*"?Date downloaded\b/im.test(text)) warnings.push('No download date found. Using today in US Eastern time.');
  return { before: counts, after, warnings, revision, snapshotDate, rows: holdings.slice(0, 10), missing,
    slots, savedNames, choices };
}
