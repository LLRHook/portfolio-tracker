import { formatCurrency } from '../utils/format';

export default function ClosedPositions({ positions }) {
  if (!positions || positions.length === 0) {
    return <p className="text-slate-500 text-sm">No closed positions recorded yet.</p>;
  }

  return (
    <div className="glass overflow-x-auto rounded-2xl">
      <table className="min-w-full divide-y divide-white/5 text-xs sm:text-sm">
        <thead>
          <tr>
            <th className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-left text-xs font-medium uppercase tracking-wider text-slate-400">Symbol</th>
            <th className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-left text-xs font-medium uppercase tracking-wider text-slate-400">Description</th>
            <th className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-xs font-medium uppercase tracking-wider text-slate-400">Qty</th>
            <th className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-xs font-medium uppercase tracking-wider text-slate-400">Cost Basis</th>
            <th className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-xs font-medium uppercase tracking-wider text-slate-400">Last Price</th>
            <th className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-xs font-medium uppercase tracking-wider text-slate-400">Est. Gain/Loss</th>
            <th className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-xs font-medium uppercase tracking-wider text-slate-400">Closed</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/5">
          {positions.map((p, i) => {
            const gainLoss = (p.lastPrice != null && p.costBasis != null)
              ? (p.lastPrice - p.costBasis) * p.quantity
              : null;
            return (
              <tr key={`${p.symbol}-${p.accountName || ''}-${p.closeDate}-${i}`} className="transition hover:bg-white/[0.03]">
                <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 font-medium text-slate-300">{p.symbol}</td>
                <td className="max-w-[160px] sm:max-w-xs truncate px-2.5 py-2.5 sm:px-4 sm:py-3 text-slate-400" title={p.description || ''}>{p.description}</td>
                <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-slate-300">{p.quantity}</td>
                <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-slate-300">
                  {p.costBasis != null ? formatCurrency(p.costBasis) : '—'}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-slate-300">
                  {p.lastPrice != null ? formatCurrency(p.lastPrice) : '—'}
                </td>
                <td className={`whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right font-medium ${
                  gainLoss == null ? 'text-slate-500' : gainLoss >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {gainLoss != null ? `${gainLoss >= 0 ? '+' : ''}${formatCurrency(gainLoss)}` : '—'}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-slate-400">{p.closeDate}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
