export function stripMoney(str) {
  if (!str) return '';
  return str.replace(/[$,%+"]/g, '').trim();
}

/**
 * RFC-4180 aware single-line CSV parser.
 * Uses index slicing instead of per-character concatenation and handles escaped quotes ("").
 */
export function parseCsvLine(line) {
  const fields = [];
  const len = line.length;
  let i = 0;

  while (i <= len) {
    if (i === len) {
      if (len > 0 && line.charCodeAt(len - 1) === 44) {
        fields.push('');
      }
      break;
    }

    // Skip leading spaces before an opening quote
    let start = i;
    while (start < len && line.charCodeAt(start) === 32) start++;

    if (start < len && line.charCodeAt(start) === 34) {
      // Quoted field
      i = start + 1;
      let field = '';
      let segStart = i;
      while (i < len) {
        if (line.charCodeAt(i) === 34) {
          if (i + 1 < len && line.charCodeAt(i + 1) === 34) {
            field += line.slice(segStart, i) + '"';
            i += 2;
            segStart = i;
          } else {
            field += line.slice(segStart, i);
            i++;
            break;
          }
        } else {
          i++;
        }
      }
      while (i < len && /\s/.test(line[i])) i++;
      if (i < len && line[i] !== ',') throw new CsvInputError('Unexpected text after a quoted field. Check the CSV columns.');
      fields.push(field.trim());
      if (i < len && line.charCodeAt(i) === 44) i++;
      else break;
    } else {
      // Unquoted field
      const comma = line.indexOf(',', i);
      if (comma === -1) {
        fields.push(line.slice(i).trim());
        break;
      }
      fields.push(line.slice(i, comma).trim());
      i = comma + 1;
    }
  }

  return fields;
}

const MONTHS = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
};

// Fidelity account numbers are numeric (e.g. 123456789) or alphanumeric with digits (e.g. Z12345678, X12345678)
const VALID_ACCOUNT_RE = /^(?=.*\d)[A-Za-z0-9-]+$/;

const eastern = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric',
});

export function snapshotDay(date = new Date()) {
  const parts = Object.fromEntries(eastern.formatToParts(date).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export class CsvInputError extends Error {}

export function extractSnapshotDate(lines, fallbackDate = snapshotDay()) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^\s*"?Date downloaded\b/i.test(lines[i])) continue;
    const match = lines[i].match(/Date downloaded\s+([A-Za-z]{3})-(\d{1,2})-(\d{4})\b/i);
    if (match) {
      const [, mon, day, year] = match;
      const mm = MONTHS[mon.charAt(0).toUpperCase() + mon.slice(1).toLowerCase()];
      const iso = `${year}-${mm}-${day.padStart(2, '0')}`;
      const ms = Date.parse(iso);
      if (mm && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === iso) return iso;
    }
    throw new CsvInputError('Invalid download date. Choose the original positions export.');
  }
  return fallbackDate;
}

// Split only at record boundaries. A quoted description may contain CRLF or escaped quotes.
function records(text) {
  const rows = [];
  let start = 0;
  let quoted = false;
  let fieldStart = true;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i+1] === '"') i++;
      else if (char === '"') quoted = false;
    } else if (char === ',') {
      fieldStart = true;
    } else if (char === '"' && fieldStart) {
      quoted = true;
      fieldStart = false;
    } else if (char === '\n' || char === '\r') {
      fieldStart = true;
      if (i > start) rows.push(text.slice(start, i));
      start = i + 1;
    } else if (char !== ' ') {
      fieldStart = false;
    }
  }
  if (quoted) throw new CsvInputError('Unclosed quote in CSV. No changes were made.');
  if (start < text.length) rows.push(text.slice(start));
  return rows;
}

function amount(field, column, record) {
  if (!field || field === '--' || /^n\/a$/i.test(field)) return null;
  const str = stripMoney(field).replace(/^\((.+)\)$/, '-$1');
  const value = Number(str);
  const numeric = field.replace(/^\((.+)\)$/, '$1').replace(/^(?:\$[+-]?|[+-]\$?)/, '').replace(/%$/, '');
  if (!Number.isFinite(value) || !/^(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)$/.test(numeric)) {
    throw new CsvInputError('Check ' + column + ' in CSV row ' + record + '. Use a number, a blank, -- or n/a.');
  }
  return value;
}

export function parseFidelityCsv(text, fallbackDate = snapshotDay(), { accountAlias, savedAccount, previewOnly = false } = {}) {
  const lines = typeof text === 'string' ? records(text.replace(/^\uFEFF/, '')) : [];
  const snapshotDate = extractSnapshotDate(lines, fallbackDate);
  if (lines.length < 2) return { holdings: [], snapshotDate };

  const headers = parseCsvLine(lines[0]).map(h => h.toLowerCase());
  const account = headers.indexOf('account number');
  const name = headers.indexOf('account name');
  const ticker = headers.indexOf('symbol');
  const description = headers.indexOf('description');
  const shares = headers.indexOf('quantity');
  const value = headers.findIndex(h => h.includes('current value'));
  const price = headers.indexOf('last price');
  const change = headers.indexOf('last price change');
  const avg = headers.indexOf('average cost basis');
  const total = headers.indexOf('cost basis total');
  // A read-only column sample may omit market values, unlike saved snapshots.
  if (previewOnly && (account < 0 || ticker < 0 || shares < 0)) return { holdings: [], snapshotDate };
  if (account < 0 || ticker < 0 || shares < 0 || (!previewOnly && value < 0 && price < 0)) {
    throw new CsvInputError('No valid holdings found. Check the Account Number, Symbol, Quantity and Current Value or Last Price columns.');
  }

  const required = headers.filter(h => h && ['account number', 'account name', 'symbol', 'quantity',
    'last price', 'last price change', 'average cost basis', 'cost basis total'].includes(h));
  if (new Set(required).size !== required.length || headers.filter(h => h.includes('current value')).length > 1) {
    throw new CsvInputError('Duplicate column in the CSV header. Choose the original positions export.');
  }
  const lots = new Map();
  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    if (row.every(field => !field) || /^(?:Date downloaded\b|The data and information\b|This\b.{0,120}\bexport\b.{0,120}\binformational\b|\*\*)/i.test(row[0])) continue;
    if (!VALID_ACCOUNT_RE.test(row[account] || '')) {
      if (row.length === 1 && /^\s*"/.test(lines[i])) continue; // Quoted export disclaimer
      throw new CsvInputError('Check the account number in CSV row ' + (i + 1) + '. Use the original positions export.');
    }
    if (row[ticker]?.startsWith('**')) continue;
    // Fidelity ends position rows with a comma the header does not have.
    if (row.length === headers.length + 1 && !row.at(-1)) row.pop();
    if (row.length !== headers.length) {
      throw new CsvInputError('Wrong column count in CSV row ' + (i + 1) + '. Check commas and quotes.');
    }
    const symbol = (row[ticker] || '').replace(/\*+$/, '');
    if (!symbol || symbol.toLowerCase() === 'symbol') {
      throw new CsvInputError('Missing symbol in CSV row ' + (i + 1) + '. Check the positions export.');
    }

    const number = (index, label) => amount(row[index], label, i + 1);
    const currentValue = number(value, 'current value');
    const qty = number(shares, 'quantity');
    const quoted = number(price, 'last price');
    const average = number(avg, 'average cost basis');
    const basisTotal = number(total, 'cost basis total');
    const priceChange = number(change, 'last price change');
    if (value >= 0 && currentValue == null) {
      throw new CsvInputError('CSV row ' + (i + 1) + ' has missing values. Check the current value.');
    }
    if ((qty == null || qty === 0) && quoted != null) {
      throw new CsvInputError('Missing or zero quantity for a quoted position in CSV row ' + (i + 1) + '.');
    }
    const cash = qty == null || qty === 0 || (quoted == null && row[ticker].endsWith('**'));
    if (cash && currentValue == null) {
      throw new CsvInputError('Missing quantity and value in CSV row ' + (i + 1) + '. Check the positions export.');
    }
    if (cash && !currentValue) continue;

    // Prefer the exported totals. Deriving a per-unit value also handles a
    // contract whose quoted unit differs from the position's quantity unit.
    const quantity = cash ? 1 : qty;
    const currentPrice = currentValue == null ? quoted : currentValue / quantity;
    const multiplier = quoted && currentPrice != null ? currentPrice / quoted : 1;
    const unitScale = multiplier > 0 && Number.isFinite(multiplier) ? multiplier : 1;
    const valueTotal = currentValue ?? (quoted != null ? quoted * quantity : null);
    const cost = cash ? currentValue : basisTotal ??
      (average == null ? null : average * unitScale * quantity);
    const lastPriceChange = cash ? 0 : (priceChange ?? 0) * unitScale;
    // The offline comparison has its own per-run aliases. A saved review
    // assigns an independent slot per source account before combining lots.
    const accountName = savedAccount ? savedAccount(row[account], row[name] || '', i + 1, symbol)
      : accountAlias ? accountAlias(row[account]) : row[name] || null;
    const key = JSON.stringify([symbol, accountName]);
    const existing = lots.get(key);
    if (!existing) {
      lots.set(key, { symbol, description: row[description] || null, accountName,
        cash, quantity, cost, currentValue: valueTotal, currentPrice: !cash && quoted == null ? null : currentPrice, lastPriceChange });
      continue;
    }
    if (cash !== existing.cash) throw new CsvInputError('A position mixes cash and share quantities.');
    if (!cash) {
      existing.quantity += quantity;
      if (quoted == null) existing.currentPrice = null;
    }
    // Never infer the cost of unknown lots from a partial weighted average.
    existing.cost = existing.cost == null || cost == null ? null : existing.cost + cost;
    if ((existing.currentValue == null) !== (valueTotal == null)) {
      throw new CsvInputError('Some lots have missing values. Review the CSV before importing.');
    }
    if (valueTotal != null) existing.currentValue += valueTotal;
    if (!existing.description && row[description]) existing.description = row[description];
  }
  const holdings = [];
  for (const { cost, cash, ...entry } of lots.values()) {
    if (!entry.quantity) throw new CsvInputError('A position has offsetting quantities. Review it before import.');
    entry.costBasis = cost == null ? null : cost / entry.quantity;
    // Keep a missing quote distinct from zero, even across duplicate lots.
    if (entry.currentValue != null && entry.currentPrice != null) {
      entry.currentPrice = entry.currentValue / entry.quantity;
    }
    if (accountAlias && cash) entry.valueOnly = true;
    holdings.push(entry);
  }
  return { holdings, snapshotDate };
}
