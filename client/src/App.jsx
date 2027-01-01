import { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { api } from './api';
import Dashboard from './components/Dashboard';

const CsvUpload = lazy(() => import('./components/CsvUpload'));

function App() {
  const [holdings, setHoldings] = useState(null);
  const [closedPositions, setClosedPositions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [upload, setUpload] = useState(null);

  const fetchData = useCallback(() => {
    setLoading(true);
    Promise.all([
      api.getHoldings().then(data => {
        const list = data.holdings || data;
        return Array.isArray(list) ? list : [];
      }).catch(() => []),
      api.getClosedPositions().catch(() => []),
    ]).then(([h, cp]) => {
      setHoldings(h);
      setClosedPositions(cp);
    }).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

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
      closedPositions={closedPositions}
      onImportCsv={() => setUpload('import')}
      onRestore={() => setUpload('restore')}
      onClearHoldings={() => { setHoldings([]); setClosedPositions([]); }}
    />
  );
}

export default App;
