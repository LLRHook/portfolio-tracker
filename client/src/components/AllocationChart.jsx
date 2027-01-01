import { useMemo, useState } from 'react';
import { formatCurrencyCompact } from '../utils/format';
import { arcPath, buildAllocationSegments } from '../utils/portfolio';

const CX = 200;
const CY = 200;
const INNER_R = 70;
const OUTER_R = 110;
const LINE_R = 116;

export default function AllocationChart({ holdings, compact }) {
  const [hoveredKey, setHoveredKey] = useState(null);

  // All hooks run unconditionally before any early return (fixes Rules of Hooks bug)
  const { totalValue, segments, labels, segmentMap } = useMemo(
    () => buildAllocationSegments(holdings, {
      maxSlices: 12,
      cx: CX,
      cy: CY,
      innerR: INNER_R,
      outerR: OUTER_R,
      lineR: LINE_R,
    }),
    [holdings],
  );

  const hoveredSeg = hoveredKey ? segmentMap.get(hoveredKey) ?? null : null;

  if (!holdings || holdings.length === 0 || segments.length === 0) {
    return (
      <div className={`glass ${compact ? 'rounded-xl p-3' : 'rounded-2xl p-6'}`}>
        <h2 className={`${compact ? 'text-sm' : 'text-lg'} font-semibold text-white`}>{holdings?.some(h => h.currentValue < 0) ? 'Positive positions' : 'Asset Allocation'}</h2>
        <div className="flex h-52 items-center justify-center">
          <p className="text-sm text-slate-500">No holdings to display.</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`glass ${compact ? 'rounded-xl p-3' : 'rounded-2xl p-6'}`}>
      <div className={`${compact ? 'mb-1' : 'mb-3'} flex items-center justify-between`}>
        <h2 className={`${compact ? 'text-sm' : 'text-lg'} font-semibold text-white`}>{holdings?.some(h => h.currentValue < 0) ? 'Positive positions' : 'Asset Allocation'}</h2>
        <span className={`${compact ? 'text-xs' : 'text-sm'} text-slate-400`}>{formatCurrencyCompact(totalValue)}</span>
      </div>

      <div className="flex justify-center overflow-hidden">
        <svg viewBox="0 0 400 400" className="w-full max-w-[400px] h-auto">
          {/* Bounded segments (top 12 + aggregated Other) with precomputed base paths */}
          {segments.map((seg) => {
            const isHovered = hoveredKey === seg.key;
            const d = isHovered
              ? arcPath(CX, CY, INNER_R, OUTER_R + 6, seg.startAngle, seg.endAngle)
              : seg.path;
            return (
              <path
                key={seg.key}
                d={d}
                fill={seg.color}
                opacity={hoveredKey && !isHovered ? 0.4 : 1}
                stroke="rgba(0,0,0,0.3)"
                strokeWidth={1}
                className="transition-all duration-200 cursor-pointer"
                onMouseEnter={() => setHoveredKey(seg.key)}
                onMouseLeave={() => setHoveredKey(null)}
                style={{ filter: isHovered ? 'brightness(1.3)' : undefined }}
              />
            );
          })}

          {/* Label lines + text (collision-free and bounded inside viewBox) */}
          {labels.map((label) => {
            const tx = label.isRight ? CX + 145 : CX - 145;
            const elbowX = label.isRight ? CX + 130 : CX - 130;
            const isHov = hoveredKey === label.key;
            const dayPct = label.dayChangePercent;

            return (
              <g key={`label-${label.key}`} opacity={hoveredKey && !isHov ? 0.4 : 1} className="transition-opacity duration-200">
                <polyline
                  points={`${label.anchorX},${label.anchorY} ${elbowX},${label.idealY} ${tx},${label.idealY}`}
                  fill="none"
                  stroke="rgba(255,255,255,0.2)"
                  strokeWidth={1}
                />
                <text
                  x={tx + (label.isRight ? 4 : -4)} y={label.idealY - 4}
                  textAnchor={label.isRight ? 'start' : 'end'}
                  fill="white"
                  fontSize="10.5"
                  fontWeight="600"
                >
                  {label.symbol}
                </text>
                <text
                  x={tx + (label.isRight ? 4 : -4)} y={label.idealY + 9}
                  textAnchor={label.isRight ? 'start' : 'end'}
                  fill={dayPct >= 0 ? '#4ade80' : '#f87171'}
                  fontSize="9"
                >
                  {dayPct >= 0 ? '+' : ''}{dayPct.toFixed(2)}% · {(label.pct * 100).toFixed(1)}%
                </text>
              </g>
            );
          })}

          {/* Center text */}
          <text x={CX} y={CY - 8} textAnchor="middle" fill="#94a3b8" fontSize="11">
            Total
          </text>
          <text x={CX} y={CY + 12} textAnchor="middle" fill="white" fontSize="16" fontWeight="700">
            {formatCurrencyCompact(totalValue)}
          </text>
        </svg>
      </div>

      {/* Hover detail card (O(1) Map lookup) */}
      {hoveredSeg && (() => {
        const dayPct = hoveredSeg.dayChangePercent || 0;
        return (
          <div className="glass rounded-lg px-3 py-2.5 sm:px-4 sm:py-3 mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="font-bold text-white text-sm">{hoveredSeg.symbol}</span>
              {hoveredSeg.accountName && (
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-slate-300 ml-1.5">
                  {hoveredSeg.accountName}
                </span>
              )}
              <span className="text-slate-400 text-xs ml-2 break-words">{hoveredSeg.description}</span>
            </div>
            <div className="flex items-center gap-3 sm:gap-4 text-xs sm:text-sm">
              <span className={dayPct >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                {dayPct >= 0 ? '+' : ''}{dayPct.toFixed(2)}%
              </span>
              <span className="text-white font-medium">{formatCurrencyCompact(hoveredSeg.currentValue)}</span>
              <span className="text-slate-400">{(hoveredSeg.pct * 100).toFixed(1)}%</span>
            </div>
          </div>
        );
      })()}

      {/* Legend */}
      <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 justify-center">
        {segments.map((seg) => (
          <div
            key={seg.key}
            className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer hover:text-white transition"
            onMouseEnter={() => setHoveredKey(seg.key)}
            onMouseLeave={() => setHoveredKey(null)}
          >
            <span className="h-2.5 w-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: seg.color }} />
            {seg.symbol}
          </div>
        ))}
      </div>
    </div>
  );
}
