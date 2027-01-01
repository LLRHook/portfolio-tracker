import { parseFidelityCsv } from '../../../server/csv.js';
import { formatCurrency } from './format.js';
export { parseCsvLine } from '../../../server/csv.js';

export function getHoldingKey(h) {
  // A ticker can contain a market prefix. Only the first literal colon
  // separates the symbol from the name, even if the name has punctuation.
  const symbol = /[%:]/.test(h.symbol) ? h.symbol.replaceAll('%', '%25').replaceAll(':', '%3A') : h.symbol;
  return symbol + ':' + (h.accountName || '');
}

export function gainColor(pct) {
  if (pct >= 2) return '#22c55e';
  if (pct >= 0.5) return '#16a34a';
  if (pct >= 0) return '#15803d';
  if (pct >= -0.5) return '#dc2626';
  if (pct >= -2) return '#b91c1c';
  return '#991b1b';
}

export function arcPath(cx, cy, innerR, outerR, startAngle, endAngle) {
  const fullCircle = endAngle - startAngle >= Math.PI * 2 - 0.001;
  const gap = fullCircle ? 0.001 : Math.min(0.02, (endAngle - startAngle) / 4);
  const s = startAngle + gap;
  const e = endAngle - gap;
  if (e <= s) return '';

  const largeArc = e - s > Math.PI ? 1 : 0;

  const x1 = cx + outerR * Math.cos(s);
  const y1 = cy + outerR * Math.sin(s);
  const x2 = cx + outerR * Math.cos(e);
  const y2 = cy + outerR * Math.sin(e);
  const x3 = cx + innerR * Math.cos(e);
  const y3 = cy + innerR * Math.sin(e);
  const x4 = cx + innerR * Math.cos(s);
  const y4 = cy + innerR * Math.sin(s);

  return [
    `M ${x1} ${y1}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2}`,
    `L ${x3} ${y3}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4} ${y4}`,
    'Z',
  ].join(' ');
}

export function computePortfolioTotals(holdings) {
  if (!holdings || holdings.length === 0) {
    return {
      totalValue: 0,
      totalCostBasis: 0,
      totalGainLoss: 0,
      gainLossPercent: 0,
      holdingsDayChange: 0,
      holdingsDayChangePercent: 0,
    };
  }

  let totalValue = 0;
  let totalCostBasis = 0;
  let totalGainLoss = 0;
  let holdingsDayChange = 0;
  let holdingsPrevValue = 0;

  for (let i = 0; i < holdings.length; i++) {
    const h = holdings[i];
    const val = h.currentValue || 0;
    const qty = h.quantity || 0;
    totalValue += val;
    totalCostBasis += (h.costBasis || 0) * qty;
    totalGainLoss += (h.gainLoss || 0);

    const dayDelta = (h.dayChange || 0) * qty;
    holdingsDayChange += dayDelta;
    holdingsPrevValue += (val - dayDelta);
  }

  const gainLossPercent = totalCostBasis > 0 ? (totalGainLoss / totalCostBasis) * 100 : 0;
  const holdingsDayChangePercent = holdingsPrevValue > 0 ? (holdingsDayChange / holdingsPrevValue) * 100 : 0;

  return {
    totalValue,
    totalCostBasis,
    totalGainLoss,
    gainLossPercent,
    holdingsDayChange,
    holdingsDayChangePercent,
  };
}

export function prepareHoldingsRows(holdings) {
  if (!holdings || holdings.length === 0) {
    return { rows: [], totalValue: 0, accounts: [] };
  }

  let totalValue = 0;
  const accountSet = new Set();
  for (let i = 0; i < holdings.length; i++) {
    const h = holdings[i];
    totalValue += (h.currentValue || 0);
    accountSet.add(h.accountName || '');
  }

  const rows = new Array(holdings.length);
  for (let i = 0; i < holdings.length; i++) {
    const h = holdings[i];
    const val = h.currentValue || 0;
    const allocation = totalValue > 0 ? (val / totalValue) * 100 : 0;
    const contribution = (h.gainLossPercent || 0) * (allocation / 100);
    rows[i] = {
      ...h,
      rowKey: getHoldingKey(h),
      allocation,
      contribution,
      searchText: `${h.symbol || ''} ${h.description || ''} ${h.accountName || ''}`.toLowerCase(),
    };
  }

  const accounts = Array.from(accountSet).sort();
  return { rows, totalValue, accounts };
}

export function filterAndSortHoldings(preparedRows, {
  query = '',
  account = null,
  sortKey = 'currentValue',
  sortAsc = false,
} = {}) {
  const q = query.trim().toLowerCase();
  const hasQuery = q.length > 0;
  const filterAccount = account != null;

  let filtered;
  if (!hasQuery && !filterAccount) {
    filtered = preparedRows.slice();
  } else {
    filtered = [];
    for (let i = 0; i < preparedRows.length; i++) {
      const row = preparedRows[i];
      if (filterAccount && (row.accountName || '') !== account) continue;
      if (hasQuery && !row.searchText.includes(q)) continue;
      filtered.push(row);
    }
  }

  const dir = sortAsc ? 1 : -1;
  filtered.sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];
    if (sortKey === 'symbol' || sortKey === 'description') {
      const as = av || '';
      const bs = bv || '';
      if (as < bs) return -1 * dir;
      if (as > bs) return 1 * dir;
      return 0;
    }
    return ((av ?? 0) - (bv ?? 0)) * dir;
  });

  return filtered;
}

export function buildAllocationSegments(holdings, {
  maxSlices = 12,
  cx = 200,
  cy = 200,
  innerR = 70,
  outerR = 110,
  lineR = 116,
  minSpacing = 22,
} = {}) {
  if (!holdings || holdings.length === 0) {
    return { totalValue: 0, segments: [], labels: [], segmentMap: new Map() };
  }

  let totalValue = 0;
  for (let i = 0; i < holdings.length; i++) {
    totalValue += Math.max(0, holdings[i].currentValue || 0);
  }
  if (totalValue <= 0) {
    return { totalValue: 0, segments: [], labels: [], segmentMap: new Map() };
  }

  const sorted = holdings
    .filter(h => (h.currentValue || 0) > 0)
    .sort((a, b) => (b.currentValue || 0) - (a.currentValue || 0));

  let items;
  if (sorted.length > maxSlices) {
    items = sorted.slice(0, maxSlices).map(h => ({
      ...h,
      key: getHoldingKey(h),
      isOther: false,
    }));
    let otherValue = 0;
    let weightedDayChange = 0;
    const restCount = sorted.length - maxSlices;
    for (let i = maxSlices; i < sorted.length; i++) {
      const v = sorted[i].currentValue || 0;
      otherValue += v;
      weightedDayChange += (sorted[i].dayChangePercent || 0) * v;
    }
    items.push({
      key: '__other__',
      symbol: 'Other',
      description: `${restCount} smaller holdings`,
      currentValue: otherValue,
      dayChangePercent: otherValue > 0 ? weightedDayChange / otherValue : 0,
      accountName: null,
      isOther: true,
      otherCount: restCount,
    });
  } else {
    items = sorted.map(h => ({
      ...h,
      key: getHoldingKey(h),
      isOther: false,
    }));
  }

  let angle = -Math.PI / 2;
  const segments = new Array(items.length);
  const segmentMap = new Map();
  const rawLabels = new Array(items.length);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const pct = (item.currentValue || 0) / totalValue;
    const startAngle = angle;
    const sweep = pct * Math.PI * 2;
    const endAngle = startAngle + sweep;
    angle = endAngle;

    const seg = {
      ...item,
      pct,
      startAngle,
      endAngle,
      color: gainColor(item.dayChangePercent || 0),
      path: arcPath(cx, cy, innerR, outerR, startAngle, endAngle),
    };
    segments[i] = seg;
    segmentMap.set(seg.key, seg);

    const mid = (startAngle + endAngle) / 2;
    const isRight = Math.cos(mid) >= 0;
    rawLabels[i] = {
      key: seg.key,
      symbol: seg.symbol,
      dayChangePercent: seg.dayChangePercent || 0,
      pct: seg.pct,
      idealY: cy + 138 * Math.sin(mid),
      anchorX: cx + lineR * Math.cos(mid),
      anchorY: cy + lineR * Math.sin(mid),
      isRight,
    };
  }

  // Space labels on each side without overflowing top/bottom bounds [cy - 180, cy + 180]
  const minY = cy - 180;
  const maxY = cy + 180;
  for (const side of [true, false]) {
    const group = rawLabels.filter(l => l.isRight === side).sort((a, b) => a.idealY - b.idealY);
    if (group.length === 0) continue;

    // Clamp top, push down for minimum spacing
    if (group[0].idealY < minY) group[0].idealY = minY;
    for (let i = 1; i < group.length; i++) {
      if (group[i].idealY - group[i - 1].idealY < minSpacing) {
        group[i].idealY = group[i - 1].idealY + minSpacing;
      }
    }
    // If overflowing bottom, shift up while respecting minY
    const overflow = group[group.length - 1].idealY - maxY;
    if (overflow > 0) {
      for (let i = 0; i < group.length; i++) {
        group[i].idealY = Math.max(minY, group[i].idealY - overflow);
      }
    }
  }

  return { totalValue, segments, labels: rawLabels, segmentMap };
}

/**
 * Linear O(N + M) merge of sorted portfolio and benchmark daily series by ISO date.
 */
export function mergeHistorySeries(portfolio = [], benchmark = []) {
  const merged = [];
  let i = 0;
  let j = 0;
  const pLen = portfolio.length;
  const bLen = benchmark.length;

  while (i < pLen && j < bLen) {
    const p = portfolio[i];
    const b = benchmark[j];
    if (p.date === b.date) {
      merged.push({
        date: p.date,
        totalValue: p.totalValue,
        dayGainLoss: p.dayGainLoss,
        spValue: b.spValue,
      });
      i++;
      j++;
    } else if (p.date < b.date) {
      merged.push({
        date: p.date,
        totalValue: p.totalValue,
        dayGainLoss: p.dayGainLoss,
      });
      i++;
    } else {
      merged.push({
        date: b.date,
        spValue: b.spValue,
      });
      j++;
    }
  }

  while (i < pLen) {
    const p = portfolio[i++];
    merged.push({ date: p.date, totalValue: p.totalValue, dayGainLoss: p.dayGainLoss });
  }
  while (j < bLen) {
    const b = benchmark[j++];
    merged.push({ date: b.date, spValue: b.spValue });
  }

  return merged;
}

export function computeAlphaSeries(portfolio = [], benchmark = []) {
  if (portfolio.length < 2) return [];

  // Align each snapshot with the latest available close on or before that day.
  const alphaData = [];
  let cumAlpha = 0;
  let b = 0;
  let previous = null;
  for (let i = 0; i < portfolio.length; i++) {
    const curr = portfolio[i];
    while (b < benchmark.length && benchmark[b].date <= curr.date) b++;
    const current = b ? benchmark[b - 1].spValue : null;
    if (i && previous != null && current != null) {
      const portfolioChange = curr.totalValue - portfolio[i - 1].totalValue;
      const spChange = current - previous;
      const dailyAlpha = portfolioChange - spChange;
      cumAlpha += dailyAlpha;
      alphaData.push({ date: curr.date, dailyAlpha, cumulativeAlpha: cumAlpha, portfolioChange, spChange });
    }
    previous = current;
  }
  return alphaData;
}

export function computeDaySummary(portfolio = [], benchmark = []) {
  if (!portfolio || portfolio.length < 2) return null;

  const today = portfolio[portfolio.length - 1];
  const yesterday = portfolio[portfolio.length - 2];
  // Sparse imports do not measure a single day. Fall back to the CSV's day change.
  if (Date.parse(today.date) - Date.parse(yesterday.date) !== 86400000) return null;
  const dayChange = today.totalValue - yesterday.totalValue;
  const dayChangePercent = yesterday.totalValue ? (dayChange / yesterday.totalValue) * 100 : 0;

  let spToday = null;
  let spYesterday = null;
  for (let i = benchmark.length - 1; i >= 0; i--) {
    const b = benchmark[i];
    if (b.date === today.date) spToday = b;
    else if (b.date === yesterday.date) spYesterday = b;
    if (spToday && spYesterday) break;
  }

  const spDayChange = spToday && spYesterday ? spToday.spValue - spYesterday.spValue : null;
  const spDayChangePercent = spToday && spYesterday?.spValue ? (spDayChange / spYesterday.spValue) * 100 : null;

  return { dayChange, dayChangePercent, spDayChange, spDayChangePercent };
}

// Preview the same aggregate positions as the importer, without uploading anything.
export function parseCsvPreview(text, maxPreviewRows = 10) {
  const { holdings, snapshotDate } = parseFidelityCsv(text, undefined, { previewOnly: true });
  return {
    totalCount: holdings.length,
    snapshotDate,
    previewRows: holdings.slice(0, maxPreviewRows).map(h => ({
      symbol: h.symbol,
      description: h.description || '',
      quantity: String(h.quantity),
      costBasis: h.costBasis == null ? 'Unknown' : formatCurrency(h.costBasis),
    })),
  };
}
