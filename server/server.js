import 'dotenv/config';
import express from 'express';
import compression from 'compression';
import cors from 'cors';
import session from 'express-session';
import memoryStore from 'memorystore';
import bcrypt from 'bcrypt';
import multer from 'multer';
import { readChoices } from './accounts.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchSpyPriceOnDate, fetchSpyHistory } from './quotes.js';
import { createHash, randomUUID } from 'node:crypto';
import { CsvInputError, snapshotDay } from './csv.js';
import { decodeFile, parseImport, parseBackup } from './preview.js';
import { alignBenchmarkSeries, computeHoldingMetrics } from './analytics.js';
import * as defaultDb from './db.js';

const SessionStore = memoryStore(session);
const PORT = process.env.PORT || 34892;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const MAX_BACKUP_BYTES = 128 * 1024 * 1024;

const RANGE_DAYS = { '1w': 7, '1m': 30, '3m': 90, '6m': 180, '1y': 365 };

export function parseDateRange(range, now = new Date()) {
  const endDate = now.toISOString().split('T')[0];
  if (range === 'all') return { startDate: '2000-01-01', endDate };
  const d = new Date(now.getTime());
  d.setUTCDate(d.getUTCDate() - (RANGE_DAYS[range] || 30));
  return { startDate: d.toISOString().split('T')[0], endDate };
}

export function createApp({
  store = defaultDb,
  quotes = { fetchSpyPriceOnDate, fetchSpyHistory },
  benchmarkEnabled = process.env.BENCHMARK_MODE !== 'offline',
  clientDir = process.env.CLIENT_DIST,
  now = () => new Date(),
} = {}) {
  const app = express();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES },
  });

  const restore = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BACKUP_BYTES, files: 1 },
  });

  app.use(compression());
  if (clientDir) {
    const dist = path.resolve(clientDir);
    app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(dist, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
  }
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:34891', credentials: true }));
  app.use(express.json());

  // --- Session middleware ---
  app.use(session({
    // This single-process app only needs a small, expiring local store.
    store: new SessionStore({ max: 256, checkPeriod: 15 * 60 * 1000 }),
    secret: process.env.SESSION_SECRET || randomUUID(),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: false, // set true behind HTTPS in production
      maxAge: 24 * 60 * 60 * 1000, // 24 hours
    },
  }));

  // --- Auth middleware (auto-login for localhost) ---
  function requireAuth(req, _res, next) {
    if (!req.session.userId) {
      req.session.userId = 1;
      req.session.username = 'admin';
    }
    next();
  }

  function getUserId(req) {
    return req.session.username || 'default-user';
  }

  // Public routes: login, health
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/api/login', async (req, res) => {
    try {
      const { username, password } = req.body;
      if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required' });
      }
      const user = store.findUser(username);
      if (!user) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      const match = await bcrypt.compare(password, user.password_hash);
      if (!match) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      req.session.userId = user.id;
      req.session.username = user.username;
      res.json({ success: true, username: user.username });
    } catch (err) {
      console.error('Login error:', err.message);
      res.status(500).json({ error: 'Login failed' });
    }
  });

  app.post('/api/logout', (req, res) => {
    req.session.destroy(() => {
      res.clearCookie('connect.sid');
      res.json({ success: true });
    });
  });

  // --- Protected routes ---
  app.use('/api', requireAuth);

  app.get('/api/status', (req, res) => {
    const userId = getUserId(req);
    const linked = store.hasHoldings(userId);
    res.json({ linked, username: req.session.username });
  });

  // No file, portfolio copy or pending write is stored for a preview. A
  // different profile, process, Eastern day or SQLite write expires the review.
  const instance = randomUUID();
  function revision(userId) {
    const changes = store.db.prepare('SELECT total_changes()').pluck().get();
    const external = store.db.pragma('data_version', { simple: true });
    return createHash('sha256').update(JSON.stringify([instance, userId, snapshotDay(now()), changes, external])).digest('hex');
  }

  function stale(req, userId) {
    const expected = req.get('X-Portfolio-Revision');
    return expected !== undefined && expected !== revision(userId);
  }

  function reviewAgain(res) {
    return res.status(409).json({ code: 'STALE_PREVIEW', error: 'The portfolio or date changed. Review the file again.' });
  }

  function portfolioCounts(userId) {
    return store.db.prepare(`
      SELECT (SELECT count(*) FROM holdings WHERE user_id = @userId) AS holdings,
             (SELECT count(*) FROM snapshots WHERE user_id = @userId) AS snapshots,
             (SELECT count(*) FROM daily_totals WHERE user_id = @userId) AS dailyTotals,
             (SELECT count(*) FROM closed_positions WHERE user_id = @userId) AS closedPositions
    `).get({ userId });
  }

  app.get('/api/preview-context', (req, res) => {
    const userId = getUserId(req);
    res.set('Cache-Control', 'no-store');
    const read = store.db.transaction(() => {
      const counts = portfolioCounts(userId);
      const context = { revision: revision(userId), counts };
      if (req.query.kind === 'restore') return context;
      // Only two sets of symbol keys are needed to predict closures.
      const latestDate = store.getLatestSnapshotDate(userId);
      const previousDate = latestDate && store.getPreviousDailyTotal(userId, latestDate)?.snapshot_date;
      const keys = store.db.prepare('SELECT symbol, account_name FROM snapshots WHERE user_id = ? AND snapshot_date = ?');
      return {
        ...context, today: snapshotDay(now()), latestDate,
        latest: latestDate ? keys.all(userId, latestDate) : [],
        previous: previousDate ? keys.all(userId, previousDate) : [],
        accounts: store.db.prepare('SELECT DISTINCT account_name FROM holdings WHERE user_id = ?').pluck().all(userId),
        // Older backups may have rows without a corresponding daily total.
        // Include only dates that an incoming CSV can replace.
        savedRows: store.db.prepare(
          'SELECT snapshot_date AS date, account_name, count(*) AS n FROM snapshots ' +
          'WHERE user_id = ? AND snapshot_date >= ? GROUP BY snapshot_date, account_name'
        ).all(userId, latestDate || ''),
        closedRows: store.db.prepare(
          'SELECT close_date AS date, count(*) AS n FROM closed_positions ' +
          'WHERE user_id = ? AND close_date >= ? GROUP BY close_date'
        ).all(userId, latestDate || ''),
      };
    });
    res.json(read());
  });

  app.post('/api/import', upload.single('file'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
      const userId = getUserId(req);
      if (stale(req, userId)) return reviewAgain(res);
      const { holdings, snapshotDate } = parseImport(decodeFile(req.file.buffer), snapshotDay(now()), {
        choices: readChoices(req.body?.accountLabels),
      });
      const accounts = new Set(holdings.map(h => h.accountName || ''));
      const missingAccount = () => req.query.confirmReplacement !== 'yes' &&
        store.db.prepare('SELECT DISTINCT account_name FROM snapshots WHERE user_id = ? AND snapshot_date = ?')
          .all(userId, snapshotDate).some(row => !accounts.has(row.account_name || ''));
      const warn = () => res.status(409).json({
        code: 'MISSING_ACCOUNT',
        error: 'This file omits an account in the saved snapshot for this day. Replacing it removes that account from the snapshot.',
      });

      // Compute daily totals
      let totalValue = 0;
      let totalCost = 0;
      for (const h of holdings) {
        totalValue += (h.currentValue ?? 0);
        totalCost += ((h.costBasis ?? 0) * h.quantity);
      }

      // Imports are complete daily snapshots. A backfill must never silently
      // replace the current positions or create false closures.
      const isHistoric = () => (store.getLatestSnapshotDate(userId) || '') > snapshotDate;
      const conflict = () => res.status(409).json({
        code: 'OLDER_DATE',
        error: 'This CSV predates the latest snapshot. No holdings were changed.',
      });
      if (isHistoric()) return conflict();
      if (missingAccount()) return warn();

      let price = null;
      try {
        if (benchmarkEnabled) price = await quotes.fetchSpyPriceOnDate(snapshotDate);
      } catch {
        // Keep this import. The next priced day uses the previous priced basis.
      }

      // All reads that drive writes occur after the asynchronous quote lookup.
      const importSnapshot = store.db.transaction(() => {
        if (stale(req, userId)) return 'stale';
        if (isHistoric()) return null;
        if (missingAccount()) return 'warn';
        const prev = store.getPreviousDailyTotal(userId, snapshotDate);
        const priced = prev?.spy_shares > 0 ? prev : store.db.prepare(`
          SELECT total_cost, spy_shares FROM daily_totals
          WHERE user_id = ? AND snapshot_date < ? AND spy_shares > 0
          ORDER BY snapshot_date DESC LIMIT 1
        `).get(userId, snapshotDate);
        const change = Math.max(0, totalCost - (priced?.total_cost ?? 0));
        const spyShares = holdings.every(h => h.costBasis != null) && Number.isFinite(price) && price > 0
          ? (priced?.spy_shares ?? 0) + change / price : 0;

        // Replacing today's file must also remove rows that were corrected
        // away. Closures compare against the previous *date*, never a typo
        // from an earlier import on this date.
        store.db.prepare('DELETE FROM snapshots WHERE user_id = ? AND snapshot_date = ?')
          .run(userId, snapshotDate);
        store.db.prepare('DELETE FROM closed_positions WHERE user_id = ? AND close_date = ?')
          .run(userId, snapshotDate);
        store.deleteHoldings(userId);
        for (const holding of holdings) {
          store.upsertHolding(userId, holding);
          store.insertSnapshot(userId, snapshotDate, holding);
        }
        // Compare against the just-written accounts. The existing composite
        // keys let SQLite match a complete day without materializing every
        // previous row in JS or sending one statement per closed position.
        if (prev) store.db.prepare(`
          INSERT INTO closed_positions
            (user_id, symbol, description, quantity, cost_basis, last_price, close_date, account_name)
          SELECT s.user_id, s.symbol, s.description, s.quantity, s.cost_basis,
                 COALESCE(s.current_price, s.cost_basis), ?, s.account_name
          FROM snapshots AS s
          WHERE s.user_id = ? AND s.snapshot_date = ?
            AND NOT EXISTS (
              SELECT 1 FROM holdings AS h
              WHERE h.user_id = s.user_id AND h.symbol = s.symbol AND h.account_name = s.account_name
            )
        `).run(snapshotDate, userId, prev.snapshot_date);

        store.insertDailyTotal(userId, snapshotDate, {
          totalValue,
          totalCost,
          dayGainLoss: prev ? totalValue - prev.total_value : 0,
          holdingsCount: holdings.length,
          spyShares,
        });
        return spyShares;
      });
      const spyShares = importSnapshot.immediate();
      if (spyShares === 'stale') return reviewAgain(res);
      if (spyShares === null) return conflict();
      if (spyShares === 'warn') return warn();
      res.json({ imported: holdings.length, snapshotDate, spyShares });
    } catch (err) {
      if (err instanceof CsvInputError) return res.status(400).json({ error: err.message, code: err.code });
      res.status(500).json({ error: 'Failed to import CSV' });
    }
  });

  // --- Holdings (single joined SQL query against latest snapshot) ---
  app.get('/api/holdings', (req, res) => {
    try {
      const userId = getUserId(req);
      const holdings = () => store.getHoldingsWithLatestPrices(userId).map(computeHoldingMetrics);
      if (req.query.summary === '1') {
        return res.json(store.db.transaction(() => ({
          holdings: holdings(),
          closedCount: store.countClosedPositions(userId),
          benchmarkEnabled,
        }))());
      }
      res.json(holdings());
    } catch (err) {
      console.error('Error fetching holdings:', err.message);
      res.status(500).json({ error: 'Failed to fetch holdings' });
    }
  });

  app.delete('/api/holdings', (req, res) => {
    try {
      const userId = getUserId(req);
      if (req.query.includeHistory === 'yes') {
        store.restoreUserData(userId, [], [], [], []);
      } else {
        store.db.transaction(() => {
          store.deleteHoldings(userId);
          store.deleteClosedPositions(userId);
        })();
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Error deleting holdings:', err.message);
      res.status(500).json({ error: 'Failed to delete holdings' });
    }
  });

  // --- Closed Positions ---
  app.get('/api/closed-positions', (req, res) => {
    try {
      const userId = getUserId(req);
      const format = p => ({
        symbol: p.symbol,
        description: p.description,
        quantity: p.quantity,
        costBasis: p.cost_basis,
        lastPrice: p.last_price,
        closeDate: p.close_date,
        accountName: p.account_name || null,
      });
      if (req.query.page == null && req.query.limit == null) {
        return res.json(store.getClosedPositions(userId).map(format));
      }
      const { page = '1', limit = '50' } = req.query;
      const positiveInt = value => typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value);
      if (!positiveInt(page) || !positiveInt(limit) || Number(limit) > 100) {
        return res.status(400).json({ error: 'Use a positive page number and a limit from 1 to 100.' });
      }
      const result = store.closedPage(userId, Number(page), Number(limit));
      res.json({ ...result, positions: result.positions.map(format) });
    } catch (err) {
      console.error('Error fetching closed positions:', err.message);
      res.status(500).json({ error: 'Failed to fetch closed positions' });
    }
  });

  // --- Backup / Restore ---
  app.get('/api/backup', (req, res) => {
    try {
      const userId = getUserId(req);
      const backup = {
        version: 1,
        exportedAt: now().toISOString(),
        user: userId,
        holdings: store.getHoldings(userId),
        snapshots: store.getAllSnapshots(userId),
        dailyTotals: store.getAllDailyTotals(userId),
        closedPositions: store.getClosedPositions(userId),
      };
      const filename = `portfolio-backup-${now().toISOString().split('T')[0]}.json`;
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.json(backup);
    } catch (err) {
      console.error('Backup error:', err.message);
      res.status(500).json({ error: 'Failed to create backup' });
    }
  });

  app.post('/api/restore', restore.single('file'), (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

      const userId = getUserId(req);
      const data = parseBackup(decodeFile(req.file.buffer));
      const apply = store.db.transaction(() => {
        if (stale(req, userId)) return false;
        if (!data.holdings.length && !data.snapshots.length && !data.dailyTotals.length && !data.closedPositions.length) {
          // An empty legacy export may round-trip into an empty database only.
          if (Object.values(portfolioCounts(userId)).every(n => n === 0)) return true;
          throw new defaultDb.BackupFormatError('This backup is empty. Select a backup with positions or history.');
        }
        store.restorePrepared(userId, data);
        return true;
      });
      if (!apply.immediate()) return reviewAgain(res);
      res.json({
        restored: true, holdings: data.holdings.length, snapshots: data.snapshots.length,
        dailyTotals: data.dailyTotals.length, closedPositions: data.closedPositions.length,
      });
    } catch (err) {
      if (err instanceof defaultDb.BackupFormatError || err instanceof CsvInputError) {
        return res.status(400).json({ error: err.message });
      }
      console.error('Restore failed', err.code || err.name);
      res.status(500).json({ error: 'Failed to restore backup' });
    }
  });

  // --- History endpoints ---
  app.get('/api/history', async (req, res) => {
    const userId = getUserId(req);
    const { startDate, endDate } = parseDateRange(req.query.range || '1m', now());

    const rows = store.getDailyTotals(userId, startDate, endDate);

    const portfolio = rows.map(r => ({
      date: r.snapshot_date,
      totalValue: r.total_value,
      totalCost: r.total_cost,
      dayGainLoss: r.day_gain_loss,
      holdingsCount: r.holdings_count,
      spyShares: r.spy_shares,
    }));

    let benchmark = [];
    try {
      if (benchmarkEnabled && rows.length > 0) {
        const spyStart = rows[0].snapshot_date;
        const spyHistory = await quotes.fetchSpyHistory(spyStart, endDate);
        benchmark = alignBenchmarkSeries(spyHistory, rows);
      }
    } catch (err) {
      console.error('SPY history fetch failed:', err.message);
    }

    res.json({ portfolio, benchmark });
  });

  app.get('/api/history/:symbol', (req, res) => {
    const userId = getUserId(req);
    const { symbol } = req.params;
    const { startDate, endDate } = parseDateRange(req.query.range || '1m', now());

    const rows = store.getHoldingHistory(userId, symbol, startDate, endDate);
    res.json(rows.map(r => ({
      date: r.snapshot_date,
      quantity: r.quantity,
      costBasis: r.cost_basis,
      currentPrice: r.current_price,
      currentValue: r.current_value,
    })));
  });

  // Multer error handler (e.g. file too large)
  app.use((err, _req, res, next) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: _req.path === '/api/restore' ? 'Backup exceeds 128 MB limit' : 'CSV exceeds 10 MB limit' });
      }
      return res.status(400).json({ error: 'Upload one file in the file field.' });
    }
    if (_req.path === '/api/preview-context') {
      return res.status(500).json({ error: 'Unable to load portfolio counts.' });
    }
    if (['/api/import', '/api/restore'].includes(_req.path)) {
      return res.status(400).json({ error: 'Unreadable upload. Select a complete file.' });
    }
    next(err);
  });

  return app;
}

export const app = createApp();

const isMainModule = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  app.listen(PORT, process.env.LISTEN_HOST || '127.0.0.1', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}
