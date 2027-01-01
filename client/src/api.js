const BASE_URL = '/api';
const HISTORY_CACHE_TTL_MS = 30_000;

const historyCache = new Map();
const historyInFlight = new Map();
let activeProfileKey = null;
let cacheEpoch = 0;

export function clearHistoryCache() {
  cacheEpoch++;
  historyCache.clear();
  historyInFlight.clear();
}

export function setActiveProfile(profileKey) {
  const normalized = profileKey ? String(profileKey) : null;
  if (normalized !== activeProfileKey) {
    activeProfileKey = normalized;
    clearHistoryCache();
  }
}

export function getActiveProfile() {
  return activeProfileKey;
}

function dispatchUnauthorized() {
  activeProfileKey = null;
  clearHistoryCache();
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('auth:unauthorized'));
  }
}

async function request(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    ...options,
  });

  if (res.status === 401) {
    dispatchUnauthorized();
    throw new Error('Unauthorized');
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Request failed: ${res.status}`);
  }

  return res.json();
}

async function submitFile(kind, file, review) {
  if (!review?.revision) throw new Error('Review the file first.');
  const form = new FormData();
  // Leave the original filename on the device.
  form.append('file', file, kind === 'restore' ? 'backup.json' : 'positions.csv');
  if (kind === 'import' && review.choices) form.append('accountLabels', JSON.stringify(review.choices));
  const confirmed = kind === 'import' && review.missing ? '?confirmReplacement=yes' : '';
  const res = await fetch(BASE_URL + '/' + kind + confirmed, {
    method: 'POST', credentials: 'include', body: form,
    headers: { 'X-Portfolio-Revision': review.revision },
  });
  if (res.status === 401) dispatchUnauthorized();
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw Object.assign(new Error('File could not be applied.'), { code: body?.code });
  }
  clearHistoryCache();
  return res.json();
}

export const api = {
  // Auth (always evict cached financial history on profile/auth transitions)
  login: async (username, password) => {
    clearHistoryCache();
    const data = await request('/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    setActiveProfile(data?.username ?? username ?? null);
    return data;
  },
  logout: async () => {
    activeProfileKey = null;
    clearHistoryCache();
    try {
      return await request('/logout', { method: 'POST' });
    } finally {
      activeProfileKey = null;
      clearHistoryCache();
    }
  },
  status: async () => {
    const data = await request('/status');
    if (data && Object.prototype.hasOwnProperty.call(data, 'username')) {
      setActiveProfile(data.username ?? null);
    }
    return data;
  },

  // Portfolio data
  getSummary: signal => request('/holdings?summary=1', { signal }),
  getHoldings: () => request('/holdings'),

  previewContext: (kind, signal) => request('/preview-context?kind=' + kind, { cache: 'no-store', signal }),
  importCsv: (file, review) => submitFile('import', file, review),
  restoreBackup: (file, review) => submitFile('restore', file, review),

  // Delete all holdings
  deleteHoldings: async (includeHistory = false) => {
    const result = await request(includeHistory ? '/holdings?includeHistory=yes' : '/holdings', { method: 'DELETE' });
    clearHistoryCache();
    return result;
  },

  // Closed positions
  getClosedPage: (page, limit, signal) => request('/closed-positions?page=' + page + '&limit=' + limit, { signal }),
  getClosedPositions: () => request('/closed-positions'),

  // Backup / Restore
  exportBackup: async () => {
    const res = await fetch(`${BASE_URL}/backup`, { credentials: 'include' });
    if (res.status === 401) {
      dispatchUnauthorized();
      throw new Error('Unauthorized');
    }
    if (!res.ok) throw new Error('Failed to export backup');
    return res.blob();
  },
  // History (in-memory only, profile/epoch-scoped, with in-flight request deduplication)
  getHistory: (range = '1m', { force = false } = {}) => {
    const normalizedRange = String(range || '1m').toLowerCase();
    const key = `${activeProfileKey ?? '__anon__'}:${normalizedRange}`;
    const reqEpoch = cacheEpoch;

    if (!force) {
      const cached = historyCache.get(key);
      if (cached && cached.epoch === reqEpoch && Date.now() - cached.timestamp < HISTORY_CACHE_TTL_MS) {
        return Promise.resolve(cached.data);
      }
      const pending = historyInFlight.get(key);
      if (pending && pending.epoch === reqEpoch) {
        return pending.promise;
      }
    }

    const promise = request(`/history?range=${encodeURIComponent(normalizedRange)}`)
      .then((data) => {
        if (cacheEpoch === reqEpoch) {
          historyCache.set(key, { data, timestamp: Date.now(), epoch: reqEpoch });
        }
        return data;
      })
      .finally(() => {
        const current = historyInFlight.get(key);
        if (current && current.epoch === reqEpoch) {
          historyInFlight.delete(key);
        }
      });

    historyInFlight.set(key, { promise, epoch: reqEpoch });
    return promise;
  },

  getSymbolHistory: (symbol, range = '1m') =>
    request(`/history/${encodeURIComponent(symbol)}?range=${encodeURIComponent(range)}`),
};
