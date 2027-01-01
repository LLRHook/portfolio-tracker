import { useMemo, useState } from 'react';
import { formatCurrency, formatCurrencyCompact, formatPercent } from '../utils/format';
import { buildAllocationSegments } from '../utils/portfolio';

// The same index colors the slice and its key. Day movement is shown
// separately so positions moving together do not all look identical.
const palette = ['#67e8f9', '#c4b5fd', '#fcd34d', '#6ee7b7', '#fda4af', '#93c5fd',
  '#fdba74', '#99f6e4', '#f0abfc', '#bef264', '#a5b4fc', '#f9a8d4'];
const color = (segment, i) => segment.isOther ? '#64748b' : palette[i];
const pct = segment => (segment.pct * 100).toFixed(1) + '%';

export default function AllocationChart({ holdings }) {
  const [hover, setHover] = useState(null);
  const [selected, setSelected] = useState(null);
  const { totalValue, segments, segmentMap } = useMemo(
    () => buildAllocationSegments(holdings, { maxSlices: 12 }),
    [holdings],
  );
  const current = segmentMap.get(hover ?? selected);
  const toggle = key => setSelected(prev => prev === key ? null : key);
  const title = holdings?.some(h => h.currentValue < 0) ? 'Positive positions' : 'Asset Allocation';

  return (
    <div className="glass min-w-0 rounded-xl p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-white">{title}</h2>
        <span className="break-all text-xs text-slate-300">{formatCurrencyCompact(totalValue)}</span>
      </div>
      {!segments.length ? (
        <p className="py-16 text-center text-sm text-slate-300">No positive values to display.</p>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3">
            <div className="relative">
              <svg viewBox="84 84 232 232" className="w-full" aria-hidden="true">
                {segments.map((seg, i) => (
                  <path key={seg.key} d={seg.path} fill={color(seg, i)}
                    opacity={current && seg !== current ? 0.45 : 1}
                    className="cursor-pointer transition-opacity"
                    onMouseEnter={() => setHover(seg.key)} onMouseLeave={() => setHover(null)}
                    onClick={() => toggle(seg.key)} />
                ))}
              </svg>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-xs">
                <span className="text-slate-300">{current ? 'Weight' : 'Slices'}</span>
                <b>{current ? pct(current) : segments.length}</b>
              </div>
            </div>
            <ul className="text-xs tabular-nums">
              {segments.map((seg, i) => (
                <li key={seg.key}>
                  <button type="button" aria-pressed={selected === seg.key}
                    className="flex min-h-6 w-full items-center gap-1.5 rounded px-1 text-left hover:bg-white/10 aria-pressed:bg-white/10"
                    onMouseEnter={() => setHover(seg.key)} onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(seg.key)} onBlur={() => setHover(null)}
                    onClick={() => toggle(seg.key)}>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color(seg, i) }} />
                    <span className="truncate">{seg.symbol}</span>
                    <span className="ml-auto text-slate-300">{pct(seg)}</span>
                    <span className="sr-only">{[seg.accountName, formatCurrency(seg.currentValue)].filter(Boolean).join(', ')}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="mt-2 min-h-10 border-t border-white/10 pt-2 text-xs text-slate-300 [overflow-wrap:anywhere]">
            {current ? (
              <>
                <p className="text-white">{[current.symbol, current.accountName, formatCurrency(current.currentValue)].filter(Boolean).join(' · ')}</p>
                <p>{current.description} {Number.isFinite(current.dayChangePercent) && ' · Day ' + formatPercent(current.dayChangePercent)}</p>
              </>
            ) : 'Select a position for its value and daily change.'}
          </div>
        </>
      )}
    </div>
  );
}
