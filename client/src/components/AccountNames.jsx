import { useState } from 'react';
import { checkChoices, labelLimit } from '../../../server/accounts.js';

export default function AccountNames({ source, onReview, onCancel }) {
  const { slots, savedNames, choices } = source;
  const [draft, setDraft] = useState(() => choices ?? slots.map(s => ({ row: s.row, name: s.original })));
  let issue;
  try { checkChoices(draft); } catch (e) { issue = e.message; }
  function rename(index, name) {
    setDraft(draft.map((entry, i) => i === index ? { ...entry, name } : entry));
  }
  function submit(event) {
    event.preventDefault();
    if (!issue) onReview(draft.map(entry => ({ ...entry, name: entry.name.trim() })));
  }

  return (
    <form aria-label="Account names" onSubmit={submit}
      className="space-y-4 rounded-xl border border-cyan-300/25 bg-slate-950/40 p-4 text-sm text-slate-200">
      <header className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wider text-cyan-300">Before preview</p>
        <h3 className="text-lg font-semibold text-white">Match {slots.length === 1 ? 'this account' : 'your accounts'}</h3>
        <p>{source.message || 'Check which account each group of positions belongs to.'}</p>
        <p className="text-slate-300">
          Find each account by its first record in the CSV. Count the header as record 1.
          Keep these nicknames next time, even if the order changes.
        </p>
      </header>
      {savedNames.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs text-slate-300">Current names</p>
          <div className="flex flex-wrap gap-1.5">
            {savedNames.map(name => <span key={name}
              className="max-w-full rounded-md bg-cyan-300/10 px-2 py-1 text-cyan-200 [overflow-wrap:anywhere]">{name}</span>)}
          </div>
          <datalist id="current-names">
            {savedNames.map(name => <option value={name} key={name} />)}
          </datalist>
        </div>
      )}
      <div className="divide-y divide-white/10">
        {slots.map((slot, i) => (
          <div key={slot.row} className="grid min-w-0 gap-2 py-3 sm:grid-cols-2 sm:items-center sm:gap-4">
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <label htmlFor={'label-' + slot.row} className="block font-semibold text-white">
                Record {slot.row} · {slot.original || 'Unnamed'}
              </label>
              <p className="text-sm text-slate-300">Starts with {slot.symbol} · {slot.rows} {slot.rows === 1 ? 'row' : 'rows'}</p>
            </div>
            <input id={'label-' + slot.row} value={draft[i].name}
              aria-describedby="label-status" list={savedNames.length ? 'current-names' : undefined}
              autoComplete="off" maxLength={labelLimit} spellCheck={false}
              className="min-w-0 w-full rounded-lg border border-slate-500 bg-slate-950 px-3 py-2 text-base text-white placeholder:text-slate-400 focus:outline-2 focus:outline-offset-2 focus:outline-cyan-300"
              placeholder="Account nickname" onChange={event => rename(i, event.target.value)} />
          </div>
        ))}
      </div>
      <p role="status" id="label-status" className={issue ? 'text-amber-200' : 'text-cyan-200'}>
        {issue || 'The names are distinct. Check the preview before saving.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!!issue}
          className="rounded-lg bg-cyan-300 px-4 py-2.5 font-semibold text-slate-950 hover:bg-cyan-200 disabled:opacity-50">
          Preview with names
        </button>
        <button type="button" onClick={onCancel}
          className="rounded-lg border border-white/25 px-3 py-2 text-slate-200 hover:bg-white/5">
          {source.original ? 'Back to preview' : 'Cancel'}
        </button>
      </div>
    </form>
  );
}
