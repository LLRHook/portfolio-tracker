import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { formatCurrency, formatShortDate } from '../utils/format';
import { computeAlphaSeries, mergeHistorySeries } from '../utils/portfolio';
import { plotSeries, snapshotChanges } from '../utils/plot';

const RANGES = ['1W', '1M', '3M', '6M', '1Y', 'All'];
const axis = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 4 });
const modes = {
  performance: {
    title: 'Portfolio Performance',
    keys: ['totalValue', 'spValue'],
    labels: ['Portfolio', 'S&P 500'],
    colors: ['#67e8f9', '#fdba74'],
    extra: [['dayGainLoss', 'Day']],
    series: mergeHistorySeries,
    empty: 'Import a CSV to start tracking.',
  },
  alpha: {
    title: 'Daily Alpha vs S&P 500',
    keys: ['dailyAlpha', 'cumulativeAlpha'],
    labels: ['Daily', 'Cumulative'],
    colors: ['#6ee7b7', '#c4b5fd'],
    extra: [['portfolioChange', 'Portfolio'], ['spChange', 'S&P 500']],
    series: computeAlphaSeries,
    empty: 'This comparison needs two snapshots with benchmark data.',
    bars: true,
  },
  offline: {
    title: 'Value changes',
    keys: ['change', 'sinceStart'],
    labels: ['Since previous', 'Since first'],
    colors: ['#6ee7b7', '#c4b5fd'],
    extra: [],
    series: snapshotChanges,
    empty: 'Import snapshots for two dates. Offline mode uses file values only.',
    bars: true,
  },
};

function HistoryPlot({ data, mode }) {
  const [cursor, setCursor] = useState(data.length - 1);
  const graph = useMemo(() => plotSeries(data, mode.keys, mode.bars), [data, mode]);
  if (!graph || !data.length) {
    return <p className="px-3 py-16 text-center text-sm text-slate-300">{mode.empty}</p>;
  }
  if (!mode.bars && graph.paths[0].single != null) {
    const point = data[graph.paths[0].single];
    return (
      <div className="space-y-2 py-12 text-center">
        <p className="text-2xl font-semibold text-white">{formatCurrency(point.totalValue)}</p>
        <p className="text-xs text-slate-300">{point.date}</p>
        <p className="text-sm text-slate-300">Import another date to see trends.</p>
      </div>
    );
  }
  const { x, y, low, high, paths } = graph;
  const last = data.length - 1;
  const index = Math.min(cursor, last);
  const point = data[index];
  const showAt = event => {
    const box = event.currentTarget.getBoundingClientRect();
    const location = ((event.clientX - box.left) / box.width * 600 - 6) / 588;
    setCursor(Math.min(last, Math.max(0, Math.round(location * last))));
  };
  function navigate(event) {
    const jump = Math.max(1, Math.floor(data.length / 10));
    const next = {
      ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
      Home: 0, End: last, PageUp: index + jump, PageDown: index - jump,
    }[event.key];
    if (typeof next === 'number') {
      event.preventDefault();
      setCursor(Math.max(0, Math.min(last, next)));
    }
  }

  const main = mode.keys.map((key, i) => ({
    label: mode.labels[i],
    value: formatCurrency(point[key]),
    color: mode.bars && !i && point[key] < 0 ? '#fda4af' : mode.colors[i],
  })).filter((_, i) => paths[i].line || paths[i].gains || paths[i].losses || mode.bars);
  const extra = mode.extra.filter(([key]) => point[key] != null)
    .map(([key, label]) => label + ' ' + formatCurrency(point[key]));
  const summary = [point.date, ...main.map(m => m.label + ' ' + m.value), ...extra].join(', ');
  const barWidth = Math.max(1, Math.min(11, 460 / data.length));
  return (
    <div className="flex grow flex-col gap-1 tabular-nums [overflow-wrap:anywhere]">
      <div className="flex flex-wrap justify-between gap-2 text-[11px] text-slate-300">
        <span>{axis.format(high)}</span>
        <span>{point.date}</span>
      </div>
      <div
        className="relative min-h-32 grow touch-pan-y cursor-crosshair rounded focus-visible:outline-2 focus-visible:outline-cyan-300"
        role="slider" tabIndex={0} aria-label={mode.title + ' history'}
        aria-valuemin={1} aria-valuemax={data.length} aria-valuenow={index + 1}
        aria-valuetext={summary} onKeyDown={navigate}
        onPointerMove={showAt} onPointerDown={showAt}
        onPointerLeave={event => { if (event.pointerType === 'mouse') setCursor(last); }}
      >
        <svg className="absolute inset-0 h-full w-full" viewBox="0 0 600 152" preserveAspectRatio="none" aria-hidden="true">
          {[high, (high + low) / 2, low].map((n, i) => (
            <path key={i} d={'M0 ' + y(n) + 'H600'} stroke="#475569" strokeDasharray="4 6" />
          ))}
          {mode.bars && <path d={'M0 ' + y(0) + 'H600'} stroke="#94a3b8" />}
          {paths.map(({ key, line, gains, losses, single }, i) => (
            <g key={key} fill="none">
              {gains && <path d={gains} stroke="#6ee7b7" strokeWidth={barWidth} />}
              {losses && <path d={losses} stroke="#fda4af" strokeWidth={barWidth} />}
              {line && <path d={line} stroke={mode.colors[i]} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
              {single != null && <circle cx={x(single)} cy={y(data[single][key])} r="4" fill={mode.colors[i]} />}
            </g>
          ))}
          <path d={'M' + x(index) + ' 0V152'} stroke="#cbd5e1" strokeDasharray="3 3" />
          {mode.keys.map((key, i) => Number.isFinite(point[key]) && (
            <circle key={key} cx={x(index)} cy={y(point[key])} r="5" fill="#0f172a" stroke={mode.colors[i]} strokeWidth="2" />
          ))}
        </svg>
      </div>
      <div className="flex flex-wrap justify-between gap-1 text-[11px] text-slate-300">
        <span>{axis.format(low)}</span>
        <span>{formatShortDate(data[0].date)} – {formatShortDate(data[last].date)}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {main.map(m => <span key={m.label} style={{ color: m.color }}>{m.label} {m.value}</span>)}
      </div>
      <p className="text-xs text-slate-300">
        {mode === modes.offline ? 'Includes deposits and withdrawals. Benchmark offline.' : extra.join(' · ')}
      </p>
    </div>
  );
}

export default function HistoryChart({ kind = 'performance' }) {
  const [query, setQuery] = useState({ range: '1M' });
  const [result, setResult] = useState(null);
  const mode = modes[kind];
  useEffect(() => {
    let current = true;
    api.getHistory(query.range.toLowerCase(), { force: query.force })
      .then(({ portfolio, benchmark }) => {
        if (current) setResult({ query, data: mode.series(portfolio, benchmark) });
      })
      .catch(() => {
        if (current) setResult({ query, failed: true });
      });
    return () => { current = false; };
  }, [query, mode]);

  return (
    <div className="glass flex min-w-0 flex-col rounded-xl p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white">{mode.title}</h2>
        <div role="group" aria-label={mode.title + ' range'} className="flex flex-wrap gap-0.5">
          {RANGES.map(range => (
            <button key={range} aria-pressed={query.range === range} onClick={() => setQuery({ range })}
              className="rounded px-2 py-1 text-xs text-slate-300 hover:bg-white/5 aria-pressed:bg-cyan-500/20 aria-pressed:text-cyan-200">
              {range}
            </button>
          ))}
        </div>
      </div>
      {result?.query !== query ? (
        <p role="status" className="py-16 text-center text-sm">Loading history…</p>
      ) : result.failed ? (
        <div role="alert" className="space-y-3 py-16 text-center text-sm">
          <p className="text-rose-300">Failed to load history</p>
          <button onClick={() => setQuery({ ...query, force: true })} className="text-cyan-300 underline">Retry</button>
        </div>
      ) : (
        <HistoryPlot data={result.data} mode={mode} />
      )}
    </div>
  );
}
