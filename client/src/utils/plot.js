// Scale by observation index. Preserve the first, low, high and last
// available values in every bucket. The cursor still reads the original array.
export function extrema(data, key, buckets = 180) {
  const points = [];
  const span = Math.max(1, Math.ceil(data.length / buckets));
  for (let start = 0; start < data.length; start += span) {
    const end = Math.min(start + span, data.length);
    let first, low, high, last;
    for (let i = start; i < end; i++) {
      const value = data[i][key];
      if (!Number.isFinite(value)) continue;
      if (first == null) first = low = high = i;
      if (value < data[low][key]) low = i;
      if (value > data[high][key]) high = i;
      last = i;
    }
    if (first == null) continue;
    for (const index of [first, Math.min(low, high), Math.max(low, high), last]) {
      if (index !== points.at(-1)) points.push(index);
    }
  }
  return points;
}

export function plotSeries(data, keys, bars) {
  let low = bars ? 0 : Infinity;
  let high = bars ? 0 : -Infinity;
  const series = keys.map(key => {
    const points = extrema(data, key);
    for (const i of points) {
      low = Math.min(low, data[i][key]);
      high = Math.max(high, data[i][key]);
    }
    return { key, points };
  });
  if (low === Infinity) return null;
  const pad = (high - low || Math.max(1, Math.abs(low))) * 0.05;
  const x = i => data.length <= 1 ? 300 : 6 + 588 * i / (data.length - 1);
  const y = value => 146 - 140 * ((value - low + pad) / (high - low + 2 * pad));
  const zero = y(0).toFixed(2);
  const paths = series.map(({ key, points }, j) => {
    let line = '', gains = '', losses = '';
    for (const i of points) {
      const value = data[i][key];
      const px = x(i).toFixed(2);
      const py = y(value).toFixed(2);
      if (bars && j === 0) {
        if (value > 0) gains += 'M' + px + ' ' + zero + 'V' + py;
        if (value < 0) losses += 'M' + px + ' ' + zero + 'V' + py;
      } else {
        line += (line ? 'L' : 'M') + px + ' ' + py;
      }
    }
    return { key, line, gains, losses, single: points.length === 1 ? points[0] : null };
  });
  return { x, y, low, high, paths };
}

export function snapshotChanges(portfolio) {
  return portfolio.slice(1).map(({ date, totalValue }, i) => ({
    date,
    change: totalValue - portfolio[i].totalValue,
    sinceStart: totalValue - portfolio[0].totalValue,
  }));
}
