import { useState, useEffect, lazy, Suspense } from 'react';
import { api } from './api';
import Dashboard from './components/Dashboard';

const CsvUpload = lazy(() => import('./components/CsvUpload'));

function App() {
  const [holdings, setHoldings] = useState(null);
  const [summary, setSummary] = useState(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [upload, setUpload] = useState(null);

  function fetchData() {
    setFailed(false);
    setLoading(true);
    setRevision(n => n + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api.getSummary(signal).then(data => {
      if (signal.aborted) return;
      const list = data.holdings || data;
      if (!Array.isArray(list)) throw new Error('Missing holdings');
      setHoldings(list);
      setSummary(data);
    }).catch(() => {
      if (!signal.aborted) setFailed(true);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [revision]);

  if (failed) {
    return (
      <main className="mx-auto max-w-lg space-y-4 p-6">
        <p role="alert">Could not read your holdings. Check that the server is running.</p>
        <button className="text-cyan-300 underline" onClick={fetchData}>Retry</button>
        <a className="ml-5 text-cyan-300 underline" href="/compare.html">Compare two CSVs</a>
      </main>
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-cyan-500 border-t-transparent" />
      </div>
    );
  }

  const hasExistingHoldings = Boolean(holdings && holdings.length > 0);

  if (!hasExistingHoldings || upload) {
    return (
      <Suspense fallback={<p role="status" className="p-6">Opening file review...</p>}>
        <CsvUpload
          key={upload || 'import'}
          restore={upload === 'restore'}
          onRestore={() => setUpload('restore')}
          onSuccess={() => {
            setUpload(null);
            fetchData();
          }}
          onBack={hasExistingHoldings || upload === 'restore' ? () => setUpload(null) : undefined}
          hasHoldings={hasExistingHoldings}
        />
      </Suspense>
    );
  }

  return (
    <Dashboard
      holdings={holdings}
      closedCount={summary?.closedCount}
      benchmarkEnabled={summary?.benchmarkEnabled !== false}
      onImportCsv={() => setUpload('import')}
      onRestore={() => setUpload('restore')}
      onClearHoldings={() => { setHoldings([]); setSummary(null); }}
    />
  );
}

export default App;
