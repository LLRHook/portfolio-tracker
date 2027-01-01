/**
 * Align sorted SPY historical prices with sorted daily portfolio spy_shares timeline
 * in O(M + N) using a single forward pointer instead of O(M * N) nested scanning.
 */
export function alignBenchmarkSeries(spyHistory, dailyTotals) {
  if (!Array.isArray(spyHistory) || spyHistory.length === 0 || !Array.isArray(dailyTotals) || dailyTotals.length === 0) {
    return [];
  }

  const sharesTimeline = [];
  for (let i = 0; i < dailyTotals.length; i++) {
    const r = dailyTotals[i];
    if (r.spy_shares > 0) {
      sharesTimeline.push({ date: r.snapshot_date, shares: r.spy_shares });
    }
  }
  if (sharesTimeline.length === 0) return [];

  const benchmark = [];
  let idx = 0;
  let activeShares = 0;
  const timelineLen = sharesTimeline.length;

  for (let i = 0; i < spyHistory.length; i++) {
    const day = spyHistory[i];
    while (idx < timelineLen && sharesTimeline[idx].date <= day.date) {
      activeShares = sharesTimeline[idx].shares;
      idx++;
    }
    if (activeShares > 0) {
      benchmark.push({
        date: day.date,
        spValue: activeShares * day.close,
      });
    }
  }

  return benchmark;
}

/**
 * Derive holding display metrics from a joined holding + latest snapshot price row.
 */
export function computeHoldingMetrics(row) {
  const currentPrice = row.current_price ?? null;
  const currentValue = row.current_value ?? null;
  const costBasis = row.cost_basis ?? null;
  const totalCost = costBasis != null ? costBasis * row.quantity : null;
  const gainLoss = currentValue != null && totalCost != null ? currentValue - totalCost : null;
  const gainLossPercent = gainLoss != null && totalCost ? (gainLoss / totalCost) * 100 : null;

  const dayChange = row.last_price_change ?? 0;
  const prevPrice = currentPrice != null ? currentPrice - dayChange : null;
  const dayChangePercent = prevPrice ? (dayChange / prevPrice) * 100 : null;

  return {
    symbol: row.symbol,
    description: row.description,
    quantity: row.quantity,
    costBasis,
    accountName: row.account_name || null,
    currentPrice,
    currentValue,
    dayChange,
    dayChangePercent,
    gainLoss,
    gainLossPercent,
  };
}
