import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { api } from '../api';
import { formatCurrencyCompact, formatShortDate } from '../utils/format';
import { mergeHistorySeries } from '../utils/portfolio';

const RANGES = ['1W', '1M', '3M', '6M', '1Y', 'All'];

function CustomTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  return (
    <div className="glass rounded-lg px-3 py-2 text-sm shadow-xl">
      <p className="font-medium text-white">{formatShortDate(d.date)}</p>
      {d.totalValue != null && (
        <p className="text-cyan-400">Portfolio: {formatCurrencyCompact(d.totalValue)}</p>
      )}
      {d.spValue != null && (
        <p className="text-orange-400">S&P 500: {formatCurrencyCompact(d.spValue)}</p>
      )}
      {d.dayGainLoss != null && (
        <p className={d.dayGainLoss >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
          {d.dayGainLoss >= 0 ? '+' : ''}{formatCurrencyCompact(d.dayGainLoss)}
        </p>
      )}
    </div>
  );
}

function SinglePointView({ data }) {
  const point = data.find(d => d.totalValue != null);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2">
      <p className="text-2xl font-semibold text-white">
        {formatCurrencyCompact(point?.totalValue || 0)}
      </p>
      <p className="text-xs text-slate-400">
        {formatShortDate(point?.date || '')}
      </p>
      <p className="text-sm text-slate-500">
        Import more CSVs to see trends
      </p>
    </div>
  );
}

export default function PerformanceChart({ compact }) {
  const [range, setRange] = useState('1M');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadHistory = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.getHistory(range.toLowerCase(), { force });
      return mergeHistorySeries(result.portfolio, result.benchmark);
    } catch (err) {
      throw err;
    }
  }, [range]);

  useEffect(() => {
    let cancelled = false;
    loadHistory(false)
      .then((merged) => {
        if (!cancelled) setData(merged);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Failed to load history');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [loadHistory]);

  const handleRetry = useCallback(() => {
    loadHistory(true)
      .then((merged) => setData(merged))
      .catch((err) => setError(err.message || 'Failed to load history'))
      .finally(() => setLoading(false));
  }, [loadHistory]);

  const portfolioPointCount = useMemo(
    () => data?.reduce((count, d) => count + (d.totalValue != null ? 1 : 0), 0) ?? 0,
    [data],
  );

  return (
    <div className={`glass ${compact ? 'rounded-xl p-3' : 'rounded-2xl p-6'}`}>
      <div className={`${compact ? 'mb-2' : 'mb-4'} flex flex-wrap items-center justify-between gap-2`}>
        <h2 className={`${compact ? 'text-sm' : 'text-lg'} font-semibold text-white`}>
          Portfolio Performance
        </h2>
        <div className="flex flex-wrap gap-0.5">
          {RANGES.map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              className={`rounded px-2 py-0.5 text-[10px] font-medium transition ${
                range === r
                  ? 'bg-cyan-500/20 text-cyan-400 border border-cyan-500/30'
                  : 'text-slate-400 hover:text-white hover:bg-white/5'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className={compact ? 'h-52' : 'h-72'}>
        {loading ? (
          <div className="flex h-full flex-col justify-between">
            <div className="h-4 w-24 animate-pulse rounded bg-white/10" />
            <div className="h-48 w-full animate-pulse rounded bg-white/5" />
            <div className="h-4 w-full animate-pulse rounded bg-white/10" />
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-3">
            <p className="text-sm text-rose-400">Failed to load history</p>
            <button
              onClick={handleRetry}
              className="rounded-lg bg-cyan-500/10 border border-cyan-500/30 px-3 py-1.5 text-sm font-medium text-cyan-400 transition hover:bg-cyan-500/20"
            >
              Retry
            </button>
          </div>
        ) : portfolioPointCount === 0 ? (
          <div className="flex h-full items-center justify-center">
            <p className="text-center text-sm text-slate-500">
              No historical data yet. Import a CSV to start tracking.
            </p>
          </div>
        ) : portfolioPointCount === 1 ? (
          <SinglePointView data={data} />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
              <XAxis
                dataKey="date"
                tickFormatter={formatShortDate}
                tick={{ fontSize: 12, fill: '#64748b' }}
                axisLine={{ stroke: 'rgba(255,255,255,0.1)' }}
                tickLine={false}
              />
              <YAxis
                tickFormatter={formatCurrencyCompact}
                tick={{ fontSize: 11, fill: '#64748b' }}
                axisLine={false}
                tickLine={false}
                width={64}
                domain={['dataMin - 500', 'dataMax + 500']}
              />
              <Tooltip content={<CustomTooltip />} />
              <Legend
                wrapperStyle={{ paddingTop: '8px' }}
                formatter={(value) => <span className="text-slate-300 text-xs">{value}</span>}
              />
              <Line
                type="monotone"
                dataKey="totalValue"
                name="Portfolio"
                stroke="#22d3ee"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4, fill: '#22d3ee' }}
                connectNulls
              />
              <Line
                type="monotone"
                dataKey="spValue"
                name="S&P 500"
                stroke="#f97316"
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4, fill: '#f97316' }}
                connectNulls
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
