import { CsvInputError } from './csv.js';

// SQLite groups by the displayed name. Keep the file's account numbers inside
// this parse, and send only source record numbers and user-chosen names between
// the review and the server. Rebuild the grouping independently on both sides.
export const maxAccountChoices = 128;
export const labelLimit = 96;

export function checkChoices(choices) {
  if (!Array.isArray(choices) || !choices.length || choices.length > maxAccountChoices)
    throw new CsvInputError('Check the list of account names.');
  const names = new Set();
  for (const entry of choices) {
    if (!Number.isSafeInteger(entry?.row) || entry.row < 2 || typeof entry.name !== 'string')
      throw new CsvInputError('Check the account labels and source rows.');
    const value = entry.name.trim();
    if (!value || value.length > labelLimit || /[\x00-\x1f\x7f]/.test(value))
      throw new CsvInputError('Use a short name for each account, up to 96 characters.');
    if (names.has(value)) throw new CsvInputError('Choose a different name for each account.');
    names.add(value);
  }
}

export function readChoices(field) {
  if (field === undefined) return;
  if (typeof field === 'string') {
    try { return JSON.parse(field); } catch { /* show a controlled message */ }
  }
  throw new CsvInputError('Could not read the account choices.');
}

export function savedAccounts(choices) {
  if (choices !== undefined) checkChoices(choices);
  const groups = new Map();
  const slots = [];
  const seen = new Set();
  let collision = false;

  // The first data row is a stable reference for this exact file. Use an
  // integer while combining lots so a shared name never merges positions.
  function resolve(number, original, row, symbol) {
    let names = groups.get(number);
    if (!names) groups.set(number, names = new Map());
    let index = names.get(original);
    if (index == null) {
      index = slots.length;
      if (seen.has(original)) collision = true;
      seen.add(original);
      names.set(original, index);
      slots.push({ row, original, symbol: symbol.slice(0, 48), rows: 0 });
    }
    slots[index].rows++;
    return index;
  }

  function assign(holdings) {
    const editable = slots.length <= maxAccountChoices && slots.every(s => s.original.length <= labelLimit);
    if (choices === undefined && collision) {
      if (!editable)
        throw new CsvInputError('Some accounts have the same name. Give them distinct names in a copy of the export.');
      throw Object.assign(new CsvInputError('Multiple accounts share a name in this CSV. Give each a distinct nickname.'), {
        code: 'ACCOUNT_LABELS', slots,
      });
    }
    if (choices !== undefined) {
      if (!editable || choices.length !== slots.length || slots.some((slot, i) => choices[i].row !== slot.row))
        throw new CsvInputError('The account list changed. Select the CSV again.');
      if (choices.some(c => groups.has(c.name.trim())))
        throw new CsvInputError('Use a nickname instead of an account number.');
    }
    for (const position of holdings) {
      const index = position.accountName;
      position.accountName = choices ? choices[index].name.trim() : slots[index].original || null;
    }
    return editable ? slots : [];
  }

  return { resolve, assign };
}
