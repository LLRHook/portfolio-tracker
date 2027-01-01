import { useEffect, useState } from 'react';
import { api } from '../api';
import { restartHistory } from '../utils/backups';
import { formatCurrency } from '../utils/format';
import AccountNames from './AccountNames';
import { useToast } from './Toast';

const labels = {
  holdings: 'Current holdings', dailyTotals: 'Saved dates',
  snapshots: 'Snapshot rows', closedPositions: 'Closed positions',
};
const secondary = 'rounded-lg border border-white/15 px-3 py-2 text-sm text-slate-200 hover:bg-white/5 disabled:opacity-50';

function Review({ preview }) {
  return (
    <section aria-label="Read-only preview" data-testid="file-preview" className="space-y-3">
      <h3 className="font-semibold text-white">
        Read-only preview{preview.snapshotDate && ' for ' + preview.snapshotDate}
      </h3>
      <table aria-label="Portfolio changes" className="w-full text-right text-sm tabular-nums text-slate-200">
        <thead className="text-xs text-slate-400">
          <tr><th className="text-left">Portfolio</th><th>Before</th><th>After</th></tr>
        </thead>
        <tbody>
          {Object.entries(labels).map(([key, label]) => (
            <tr key={key} data-testid={'count-' + key} className="border-t border-white/10">
              <th scope="row" className="py-2 text-left font-normal">{label}</th>
              <td>{preview.before[key]}</td>
              <td className="font-semibold text-cyan-300">{preview.after[key]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul data-testid="preview-warnings" className="space-y-2 rounded-lg border border-amber-400/20 bg-amber-400/10 p-3 text-sm text-amber-200">
        {preview.warnings.map(warning => <li key={warning}>{warning}</li>)}
      </ul>
      {preview.rows && (
        <div tabIndex={0} role="region" aria-label="Preview rows" className="overflow-x-auto rounded-lg border border-white/10">
          <table aria-label="Sample holdings" className="min-w-full text-left text-sm text-slate-300">
            <thead className="text-xs text-slate-400">
              <tr>
                {['Symbol', 'Account', 'Description', 'Quantity', 'Cost Basis'].map(label =>
                  <th className="px-3 py-2" key={label}>{label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {preview.rows.map((row, i) => (
                <tr key={i}>
                  <td className="px-3 py-2 text-cyan-400">{row.symbol}</td>
                  <td className="px-3 py-2">{row.accountName || 'Unnamed'}</td>
                  <td className="px-3 py-2">{row.description}</td>
                  <td className="px-3 py-2">{row.quantity}</td>
                  <td className="px-3 py-2">{row.costBasis == null ? 'Unknown' : formatCurrency(row.costBasis)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.after.holdings > preview.rows.length && (
            <p className="px-3 py-2 text-xs text-slate-400">Showing the first {preview.rows.length} holdings.</p>
          )}
        </div>
      )}
    </section>
  );
}

export default function CsvUpload({ restore, onSuccess, onBack, onRestore, hasHoldings }) {
  const [review, setReview] = useState(null);
  const [job, setJob] = useState(null);
  const [naming, setNaming] = useState(null);
  const [saving, setSaving] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState(null);
  const reading = Boolean(job && !review && !error);
  const { addToast, clearSuccess } = useToast();
  const kind = restore ? 'restore' : 'import';
  const extension = restore ? '.json' : '.csv';
  const limit = restore ? 128 : 10;

  function discard() {
    setJob(null);
    setNaming(null);
    setAccepted(false);
    setReview(null);
    setError(null);
  }

  function select(file) {
    if (saving) return;
    discard();
    if (!file) return;
    clearSuccess();
    if (!file.name.toLowerCase().endsWith(extension) || file.size > limit * 1024 * 1024) {
      setError({ message: 'Choose a ' + extension + ' file up to ' + limit + ' MiB.' });
      return;
    }
    setJob({ file });
  }

  function names(choices) {
    const editing = naming;
    discard();
    setJob({ file: editing.file, choices, editing });
  }

  function cancelNames() {
    const original = naming.original;
    discard();
    if (original) setReview(original);
  }

  useEffect(() => {
    if (!job) return;
    const { file, choices, editing } = job;
    const controller = new AbortController();
    let worker;
    function failed() {
      if (controller.signal.aborted) return;
      worker?.terminate();
      setJob(null);
      setError({ message: 'Could not load the preview. Check the local app and select the file again.' });
    }
    // Some WebKit versions cannot read File objects cloned to a worker.
    // Read bytes asynchronously here and transfer ownership without a copy.
    Promise.all([api.previewContext(kind, controller.signal), file.arrayBuffer()]).then(([context, buffer]) => {
      if (controller.signal.aborted) return;
      if (!context?.revision || !context.counts) return failed();
      worker = new Worker(new URL('../utils/preview.worker.js', import.meta.url), { type: 'module' });
      worker.onerror = failed;
      worker.onmessage = ({ data }) => {
        if (controller.signal.aborted) return;
        worker.terminate();
        setJob(null);
        if (data.error?.code === 'ACCOUNT_LABELS') setNaming({ file, ...data.error });
        else if (data.error && editing && !data.error.code) {
          setNaming({ ...editing, message: data.error.message, choices });
        }
        else if (data.error) setError(data.error);
        else setReview({ file, preview: data.preview });
      };
      worker.postMessage({ buffer, context, kind, choices }, [buffer]);
    }).catch(failed);
    return () => {
      controller.abort();
      worker?.terminate();
    };
  }, [job, kind]);

  const replacing = review && (restore || Object.values(review.preview.before).some(n => n > 0));
  const ready = review && (!replacing || accepted) && !saving;
  async function apply() {
    if (!ready) return;
    setSaving(true);
    try {
      const submit = restore ? api.restoreBackup : api.importCsv;
      await submit(review.file, review.preview);
      addToast(restore ? 'Backup restored.' : 'Holdings imported successfully!', 'success');
      onSuccess();
    } catch (err) {
      discard();
      setError({ message: ['STALE_PREVIEW', 'MISSING_ACCOUNT', 'OLDER_DATE'].includes(err.code)
        ? 'The portfolio or date changed. Select the file again to review the latest counts.'
        : 'Could not confirm the update. Check the dashboard before trying again.' });
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    setSaving(true);
    try {
      if (await restartHistory()) {
        discard();
        addToast('History cleared. Select a file to review it again.', 'success');
      }
    } catch {
      setError({ message: 'Could not reset history. Check your backup and reload.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="flex min-h-[60vh] items-center justify-center p-3 sm:p-4">
      <div className="glass glow-cyan w-full min-w-0 max-w-2xl space-y-4 rounded-2xl p-5 sm:p-8">
        {onBack && (
          <button type="button" disabled={saving} onClick={() => { discard(); onBack(); }} className={secondary}>
            &larr; {hasHoldings ? 'Back to Dashboard' : 'Back to Import'}
          </button>
        )}
        <h2 className="text-xl font-semibold text-white">{restore ? 'Restore Backup' : 'Import Holdings'}</h2>
        <p className="text-sm text-slate-300">
          {restore ? 'Choose a Portfolio Tracker JSON backup.' : 'Choose a complete Fidelity positions CSV.'}
          {' '}Review changes here first. The file stays in this browser until you confirm.
        </p>
        <label
          onDragOver={e => e.preventDefault()}
          onDrop={e => { e.preventDefault(); select(e.dataTransfer.files?.[0]); }}
          className="block cursor-pointer rounded-xl border-2 border-dashed border-white/15 p-5 text-center text-sm font-medium text-cyan-300 hover:border-cyan-400 focus-within:border-cyan-400"
        >
          {restore ? 'Choose a backup' : 'Choose a positions CSV'} or drop it here
          <span className="mt-1 block text-xs text-slate-400">{extension} up to {limit} MiB</span>
          <input
            type="file" className="sr-only" accept={extension} disabled={saving}
            aria-label={restore ? 'Choose a backup' : 'Choose a positions CSV'}
            data-testid={kind + '-file'}
            onChange={e => { select(e.target.files?.[0]); e.target.value = ''; }}
          />
        </label>
        {reading && <p role="status">Checking the file and current counts...</p>}
        {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-300">{error.message}</p>}
        {error?.code === 'OLDER_DATE' && !hasHoldings && (
          <button type="button" className={secondary} disabled={saving} onClick={reset}>Back up and reset history</button>
        )}
        {naming && <AccountNames source={naming} onReview={names} onCancel={cancelNames} />}
        {review && <Review preview={review.preview} />}
        {review?.preview.slots?.length > 0 && (
          <button type="button" className={secondary} disabled={saving} onClick={() => {
            setNaming({ file: review.file, original: review, ...review.preview });
            setReview(null);
            setAccepted(false);
          }}>Edit account names</button>
        )}
        {replacing && (
          <label className="flex items-start gap-2 text-sm text-slate-200">
            <input type="checkbox" data-testid="confirm-replacement" disabled={saving} checked={accepted}
              className="mt-1 accent-cyan-500" onChange={e => setAccepted(e.target.checked)} />
            {restore ? 'Replace my entire portfolio and history with this backup.' : 'Replace current holdings and any snapshot for this date.'}
          </label>
        )}
        <a className="block w-fit text-sm text-cyan-300 underline underline-offset-4" href="/compare.html" target="_blank" rel="noopener">
          Compare two CSVs offline ↗
        </a>
        <div className="flex flex-wrap gap-2">
          {(reading || review) && (
            <button type="button" data-testid="cancel-preview" disabled={saving} className={secondary}
              onClick={() => { discard(); onBack?.(); }}>Cancel</button>
          )}
          {review && (
            <button type="button" data-testid="apply-preview" onClick={apply} disabled={!ready}
              className="flex-1 rounded-lg bg-cyan-300 px-4 py-3 text-sm font-semibold text-slate-950 hover:bg-cyan-200 disabled:opacity-50">
              {saving ? 'Saving...' : restore ? 'Restore Backup' : 'Import ' + review.preview.after.holdings + ' Holdings'}
            </button>
          )}
          {!restore && !hasHoldings && !reading && !review && !naming && (
            <button type="button" className={secondary} onClick={onRestore} disabled={saving}>Restore Backup</button>
          )}
        </div>
      </div>
    </main>
  );
}
