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
      // Advance to next comma
      while (i < len && line.charCodeAt(i) !== 44) i++;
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

function amount(field) {
  const str = stripMoney(field).replace(/^\((.+)\)$/, '-$1');
  if (!str || str === '--') return null;
  const value = Number(str);
  return Number.isFinite(value) ? value : null;
}

export function parseFidelityCsv(text, fallbackDate = snapshotDay()) {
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
  if (account < 0 || ticker < 0) return { holdings: [], snapshotDate };

  const lots = new Map();
  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]);
    if (!VALID_ACCOUNT_RE.test(row[account] || '')) continue;
    const symbol = (row[ticker] || '').replace(/\*+$/, '');
    if (!symbol || symbol.startsWith('**') || symbol.toLowerCase() === 'symbol') continue;
    const accountName = row[name] || null;
    const currentValue = amount(row[value]);
    const qty = amount(row[shares]);
    const cash = qty == null || qty === 0;
    if (cash && !currentValue) continue;

    // Prefer the exported totals. Deriving a per-unit value also handles a
    // contract whose quoted unit differs from the position's quantity unit.
    const quantity = cash ? 1 : qty;
    const quoted = amount(row[price]);
    const currentPrice = currentValue == null ? quoted : currentValue / quantity;
    const multiplier = quoted && currentPrice != null ? currentPrice / quoted : 1;
    const unitScale = multiplier > 0 && Number.isFinite(multiplier) ? multiplier : 1;
    const valueTotal = currentValue ?? (quoted != null ? quoted * quantity : null);
    const average = amount(row[avg]);
    const cost = cash ? currentValue : amount(row[total]) ??
      (average == null ? null : average * unitScale * quantity);
    const lastPriceChange = cash ? 0 : (amount(row[change]) ?? 0) * unitScale;
    const key = JSON.stringify([symbol, accountName]);
    const existing = lots.get(key);
    if (!existing) {
      lots.set(key, { symbol, description: row[description] || null, accountName,
        cash, quantity, cost, currentValue: valueTotal, currentPrice, lastPriceChange });
      continue;
    }
    if (cash !== existing.cash) throw new CsvInputError('A position mixes cash and share quantities.');
    if (!cash) existing.quantity += quantity;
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
    if (entry.currentValue != null) entry.currentPrice = entry.currentValue / entry.quantity;
    holdings.push(entry);
  }
  return { holdings, snapshotDate };
}
