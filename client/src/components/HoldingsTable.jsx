import { useState, useMemo, useDeferredValue } from 'react';
import Pager, { PAGE_SIZE } from './Pager';
import { formatCurrency, formatPercent } from '../utils/format';
import { prepareHoldingsRows, filterAndSortHoldings } from '../utils/portfolio';

const COLUMNS = [
  { key: 'symbol', label: 'Symbol' },
  { key: 'description', label: 'Description' },
  { key: 'quantity', label: 'Qty' },
  { key: 'currentPrice', label: 'Price' },
  { key: 'currentValue', label: 'Value' },
  { key: 'dayChangePercent', label: 'Day %' },
  { key: 'gainLossPercent', label: 'Gain/Loss %' },
  { key: 'contribution', label: 'Contrib' },
  { key: 'allocation', label: 'Alloc %' },
];

export default function HoldingsTable({ holdings }) {
  const [sortKey, setSortKey] = useState('currentValue');
  const [sortAsc, setSortAsc] = useState(false);
  const [query, setQuery] = useState('');
  const [chosenAccount, setAccount] = useState(null);
  const [page, setPage] = useState(1);
  const deferredQuery = useDeferredValue(query);

  const { rows: preparedRows, accounts } = useMemo(
    () => prepareHoldingsRows(holdings),
    [holdings],
  );

  const account = chosenAccount !== null && accounts.includes(chosenAccount) ? chosenAccount : null;
  const sorted = useMemo(
    () => filterAndSortHoldings(preparedRows, {
      query: deferredQuery,
      account,
      sortKey,
      sortAsc,
    }),
    [preparedRows, deferredQuery, account, sortKey, sortAsc],
  );

  const current = Math.min(page, Math.max(1, Math.ceil(sorted.length / PAGE_SIZE)));
  const visible = sorted.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  function handleSort(key) {
    setPage(1);
    if (key === sortKey) setSortAsc(!sortAsc);
    else { setSortKey(key); setSortAsc(false); }
  }

  if (!holdings || holdings.length === 0) {
    return <p className="text-slate-500 text-sm">No holdings found.</p>;
  }

  const arrow = sortAsc ? ' \u25B2' : ' \u25BC';
  const showAccountBadge = accounts.length > 1;
  const isFiltered = query.trim().length > 0 || account !== null;

  return (
    <div className="space-y-3 min-w-0">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <input
            type="search"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(1); }}
            placeholder="Filter by symbol or description..."
            aria-label="Filter holdings"
            className="w-full sm:w-64 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-sm text-white placeholder-slate-500 focus:border-cyan-500/50 focus:outline-none transition"
          />
          {accounts.length > 1 && (
            <select
              value={account === null ? '' : 'name:' + account}
              onChange={(e) => { setAccount(e.target.value ? e.target.value.slice(5) : null); setPage(1); }}
              aria-label="Filter by account"
              className="w-full sm:w-auto rounded-lg border border-white/10 bg-slate-900/90 px-3 py-1.5 text-sm text-slate-200 focus:border-cyan-500/50 focus:outline-none transition"
            >
              <option value="">All accounts ({accounts.length})</option>
              {accounts.map((acc) => (
                <option key={acc} value={'name:' + acc}>{acc || '(unnamed)'}</option>
              ))}
            </select>
          )}
          {isFiltered && (
            <button
              type="button"
              onClick={() => { setPage(1); setQuery(''); setAccount(null); }}
              className="self-start sm:self-auto rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-400 hover:text-white hover:bg-white/5 transition"
            >
              Reset
            </button>
          )}
        </div>
        <span className="text-xs text-slate-400">
          {sorted.length > PAGE_SIZE ? 'Matched' : 'Showing'} {sorted.length} of {preparedRows.length}
        </span>
      </div>

      <Pager name="holdings" page={current} total={sorted.length} onChange={setPage} />
      <div tabIndex={0} role="region" aria-label="Current positions" className="glass overflow-x-auto rounded-2xl">
        {sorted.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-slate-500">
            No holdings match the current filter.
          </p>
        ) : (
          <table className="min-w-full divide-y divide-white/5 text-xs sm:text-sm">
            <thead>
              <tr>
                {COLUMNS.map((col) => (
                  <th
                    key={col.key}
                    aria-sort={sortKey === col.key ? (sortAsc ? 'ascending' : 'descending') : undefined}
                    className="cursor-pointer whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-left text-xs font-medium uppercase tracking-wider text-slate-400 select-none hover:text-cyan-400 transition"
                  >
                    <button type="button" className="w-full text-left uppercase" onClick={() => handleSort(col.key)}>
                      {col.label}
                      {sortKey === col.key ? <span aria-hidden="true" className="text-cyan-400">{arrow}</span> : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {visible.map((h) => {
                const dayPct = h.dayChangePercent || 0;
                const glPct = h.gainLossPercent || 0;
                return (
                  <tr key={h.rowKey} className="transition hover:bg-white/[0.03]">
                    <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 font-medium text-cyan-400">
                      <div className="flex items-center gap-1.5">
                        <span>{h.symbol}</span>
                        {showAccountBadge && (
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-normal text-slate-200">
                            {h.accountName || '(unnamed)'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="max-w-[160px] sm:max-w-xs truncate px-2.5 py-2.5 sm:px-4 sm:py-3 text-slate-300" title={h.description || ''}>{h.description}</td>
                    <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-slate-200">{h.quantity}</td>
                    <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-slate-200">{formatCurrency(h.currentPrice)}</td>
                    <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-white font-medium">{formatCurrency(h.currentValue)}</td>
                    <td className={`whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right font-medium ${dayPct >= 0 ? 'text-emerald-400' : 'text-rose-300'}`}>
                      {Number.isFinite(h.dayChangePercent) ? formatPercent(dayPct) : '—'}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right font-medium ${glPct >= 0 ? 'text-emerald-400' : 'text-rose-300'}`}>
                      {Number.isFinite(h.gainLossPercent) ? formatPercent(glPct) : '—'}
                    </td>
                    <td className={`whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right font-medium ${h.contribution >= 0 ? 'text-emerald-400' : 'text-rose-300'}`}>
                      {Number.isFinite(h.gainLossPercent) ? formatPercent(h.contribution) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-slate-400">
                      {h.allocation.toFixed(1)}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
