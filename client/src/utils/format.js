const CURRENCY_FMT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const CURRENCY_COMPACT_FMT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

export function formatCurrency(value) {
  if (value == null || !Number.isFinite(value)) return '—';
  return CURRENCY_FMT.format(value);
}

export function formatCurrencyCompact(value) {
  if (value == null || !Number.isFinite(value)) return '—';
  return CURRENCY_COMPACT_FMT.format(value);
}

export function formatPercent(value) {
  if (value == null || !Number.isFinite(value)) return '0.00%';
  const sign = value >= 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function formatShortDate(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length < 3) return dateStr;
  const monthIdx = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);
  if (monthIdx < 0 || monthIdx > 11 || Number.isNaN(day)) return dateStr;
  return `${SHORT_MONTHS[monthIdx]} ${day}`;
}
