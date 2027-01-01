import { restartHistory } from '../utils/backups';
import { useState, useCallback, useRef } from 'react';
import { api } from '../api';
import { parseCsvPreview } from '../utils/portfolio';
import { useToast } from './Toast';

export default function CsvUpload({ onSuccess, onCancel }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState({ totalCount: 0, previewRows: [] });
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const [olderDate, setOlderDate] = useState(false);
  const inputRef = useRef(null);
  const readVersion = useRef(0);
  const { addToast } = useToast();

  const handleFile = useCallback((f) => {
    if (!f) return;
    const version = ++readVersion.current;
    setOlderDate(false);
    setPreview({ totalCount: 0, previewRows: [] });
    setFile(null);
    if (f.size > 10 * 1024 * 1024) {
      setError('Choose a CSV under 10 MB.');
      return;
    }
    if (!f.name.toLowerCase().endsWith('.csv')) {
      setError('Please select a CSV file.');
      return;
    }
    setError(null);
    setFile(f);
    const reader = new FileReader();
    reader.onload = (e) => {
      if (version !== readVersion.current) return;
      let parsed;
      try {
        parsed = parseCsvPreview(e.target.result, 10);
      } catch (err) {
        setError(err.message);
        return;
      }
      if (parsed.totalCount === 0) {
        setError('No valid holdings found.');
        setPreview({ totalCount: 0, previewRows: [] });
      } else {
        setPreview(parsed);
      }
    };
    reader.onerror = () => { if (version === readVersion.current) setError('Could not read CSV.'); };
    reader.readAsText(f);
  }, []);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    setDragOver(false);
    handleFile(e.dataTransfer.files?.[0]);
  }, [handleFile]);

  const handleImport = async () => {
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      await api.importCsv(file);
      addToast('Holdings imported successfully!', 'success');
      onSuccess?.();
    } catch (err) {
      setOlderDate(err.code === 'OLDER_DATE');
      setError(err.message || 'Failed to import CSV');
      addToast(err.message || 'Failed to import CSV', 'error');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-3 sm:p-4">
      <div className="glass glow-cyan w-full max-w-2xl rounded-2xl p-5 sm:p-8">
        {onCancel && (
          <div className="mb-4">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-white/10 px-3 py-1 text-xs font-medium text-slate-300 hover:bg-white/5 hover:text-white transition"
            >
              &larr; Back to Dashboard
            </button>
          </div>
        )}

        <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-cyan-500/20">
          <svg className="h-8 w-8 text-cyan-400" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5m-13.5-9L12 3m0 0 4.5 4.5M12 3v13.5" />
          </svg>
        </div>

        <h2 className="mb-2 text-center text-xl font-semibold text-white">Import Holdings</h2>
        <p className="mb-6 text-center text-sm text-slate-400">
          Export your holdings from Fidelity as CSV and upload here.
        </p>

        {error && (
          <div className="mb-4 rounded-lg bg-rose-500/10 border border-rose-500/20 p-3 text-sm text-rose-400">{error}</div>
        )}

        {olderDate && !onCancel && (
          <button type="button" className="mb-4 underline" disabled={uploading}
            onClick={async () => {
              setUploading(true);
              try {
                if (await restartHistory()) {
                  setOlderDate(false);
                  setError(null);
                  addToast('History cleared. Review the preview before importing.', 'success');
                }
              } catch (err) {
                setError(err.message || 'Could not reset history.');
              } finally {
                setUploading(false);
              }
            }}>
            Back up and reset history
          </button>
        )}

        <div
          role="button"
          tabIndex={0}
          aria-label="Choose a positions CSV"
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          className={`mb-6 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-5 sm:p-8 text-center transition ${
            dragOver ? 'border-cyan-400 bg-cyan-500/10' : 'border-white/10 bg-white/[0.02] hover:border-cyan-500/30 hover:bg-white/[0.04]'
          }`}
        >
          <svg className="mb-3 h-10 w-10 text-slate-500" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m6.75 12-3-3m0 0-3 3m3-3v6m-1.5-15H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
          </svg>
          <p className="text-sm font-medium text-slate-300">
            {file ? file.name : 'Drop your CSV here or click to browse'}
          </p>
          <p className="mt-1 text-xs text-slate-500">CSV files only</p>
          <input ref={inputRef} type="file" accept=".csv" className="hidden" onClick={e => e.stopPropagation()} onChange={(e) => handleFile(e.target.files?.[0])} />
        </div>

        {preview.totalCount > 0 && (
          <>
            <p className="text-sm text-slate-300">Snapshot for {preview.snapshotDate}. This replaces all holdings for that date. Include every account.</p>
            <div className="mb-4 overflow-x-auto rounded-lg border border-white/10">
              <table className="min-w-full divide-y divide-white/5 text-sm">
                <thead>
                  <tr>
                    <th className="px-3 py-2 text-left text-xs font-medium text-slate-400">Symbol</th>
                    <th className="px-3 py-2 text-left text-xs font-medium text-slate-400">Description</th>
                    <th className="px-3 py-2 text-right text-xs font-medium text-slate-400">Quantity</th>
                    <th className="px-3 py-2 text-right text-xs font-medium text-slate-400">Cost Basis</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {preview.previewRows.map((row, i) => (
                    <tr key={`${row.symbol}-${i}`}>
                      <td className="px-3 py-2 font-medium text-cyan-400">{row.symbol}</td>
                      <td className="px-3 py-2 text-slate-300">{row.description}</td>
                      <td className="px-3 py-2 text-right text-slate-200">{row.quantity}</td>
                      <td className="px-3 py-2 text-right text-slate-200">{row.costBasis}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.totalCount > preview.previewRows.length && (
                <p className="px-3 py-2 text-xs text-slate-500">
                  ...and {preview.totalCount - preview.previewRows.length} more rows
                </p>
              )}
            </div>
            <button
              onClick={handleImport}
              disabled={uploading}
              className="w-full rounded-lg bg-cyan-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-cyan-500 disabled:opacity-50 shadow-lg shadow-cyan-500/25"
            >
              {uploading ? 'Importing...' : `Import ${preview.totalCount} Holdings`}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
