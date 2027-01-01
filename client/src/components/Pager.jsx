export const PAGE_SIZE = 50;

export default function Pager({ name, page, total, onChange, busy = false }) {
  if (total <= PAGE_SIZE) return null;
  const last = Math.ceil(total / PAGE_SIZE);
  return (
    <nav aria-label={name + ' pages'} className="my-3 flex flex-wrap items-center gap-2 text-xs text-slate-200">
      <span role="status" className="mr-auto tabular-nums">
        {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} of {total}
      </span>
      {[['First', 1], ['Previous', page - 1], ['Next', page + 1], ['Last', last]].map(([label, target]) => (
        <button
          key={label} type="button" aria-label={label + ' ' + name + ' page'}
          disabled={busy || target < 1 || target === page || target > last}
          onClick={() => onChange(target)}
          className="rounded border border-white/20 px-2 py-1.5 hover:bg-white/10 disabled:opacity-40"
        >{label}</button>
      ))}
    </nav>
  );
}
