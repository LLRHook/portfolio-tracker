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
  getHoldings: () => request('/holdings'),

  // CSV import (multipart/form-data — no JSON content-type)
  importCsv: async (file, confirmed = false) => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${BASE_URL}/import${confirmed ? '?confirmReplacement=yes' : ''}`, {
      method: 'POST',
      credentials: 'include',
      body: formData,
    });
    if (res.status === 401) {
      dispatchUnauthorized();
      throw new Error('Unauthorized');
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (!confirmed && body.code === 'MISSING_ACCOUNT' && window.confirm(body.error + ' Replace the whole day?')) {
        return api.importCsv(file, true);
      }
      throw Object.assign(new Error(body.error || 'Failed to import CSV'), { code: body.code });
    }
    clearHistoryCache();
    return res.json();
  },

  // Delete all holdings
  deleteHoldings: async (includeHistory = false) => {
    const result = await request(includeHistory ? '/holdings?includeHistory=yes' : '/holdings', { method: 'DELETE' });
    clearHistoryCache();
    return result;
  },

  // Closed positions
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
  restoreBackup: async (file) => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${BASE_URL}/restore`, {
      method: 'POST',
      credentials: 'include',
      body: formData,
    });
    if (res.status === 401) {
      dispatchUnauthorized();
      throw new Error('Unauthorized');
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || 'Failed to restore backup');
    }
    clearHistoryCache();
    return res.json();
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
