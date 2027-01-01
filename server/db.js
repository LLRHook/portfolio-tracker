import { prepareRestore, preserveLegacyLots } from './legacy.js';
export { BackupFormatError } from './legacy.js';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultDataDir = process.env.NODE_ENV === 'production' ? '/app/data' : __dirname;

// --- Encryption helpers ---
const ALGORITHM = 'aes-256-gcm';
const KEY = Buffer.from(process.env.ENCRYPTION_KEY || '', 'hex');

export function encrypt(plaintext) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, KEY, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${tag}:${encrypted}`;
}

export function decrypt(ciphertext) {
  const [ivHex, tagHex, encrypted] = ciphertext.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const tag = Buffer.from(tagHex, 'hex');
  const decipher = crypto.createDecipheriv(ALGORITHM, KEY, iv);
  decipher.setAuthTag(tag);
  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function normalizeAccountName(accountName) {
  return accountName ?? '';
}

export function createDb(dbPath) {
  const resolvedPath = dbPath ?? process.env.DB_PATH ?? path.join(defaultDataDir, 'portfolio.db');
  const db = new Database(resolvedPath);

  if (resolvedPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }

  // --- Schema (all tables created BEFORE migrations so fresh DBs never fail) ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS holdings (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      description TEXT,
      quantity REAL NOT NULL,
      cost_basis REAL,
      last_price_change REAL,
      account_name TEXT NOT NULL DEFAULT '',
      imported_at TEXT DEFAULT (datetime('now')),
      UNIQUE(user_id, symbol, account_name)
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      snapshot_date TEXT NOT NULL,
      symbol TEXT NOT NULL,
      description TEXT,
      quantity REAL NOT NULL,
      cost_basis REAL,
      current_price REAL,
      current_value REAL,
      account_name TEXT NOT NULL DEFAULT '',
      UNIQUE(user_id, snapshot_date, symbol, account_name)
    );

    CREATE TABLE IF NOT EXISTS daily_totals (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      snapshot_date TEXT NOT NULL,
      total_value REAL NOT NULL,
      total_cost REAL NOT NULL,
      day_gain_loss REAL,
      holdings_count INTEGER,
      spy_shares REAL DEFAULT 0,
      UNIQUE(user_id, snapshot_date)
    );

    CREATE TABLE IF NOT EXISTS closed_positions (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      description TEXT,
      quantity REAL NOT NULL,
      cost_basis REAL,
      last_price REAL,
      close_date TEXT NOT NULL,
      account_name TEXT NOT NULL DEFAULT '',
      UNIQUE(user_id, symbol, close_date, account_name)
    );
  `);

  // --- Legacy migrations (safe on both fresh and pre-existing databases) ---
  try {
    db.exec('ALTER TABLE holdings ADD COLUMN last_price_change REAL');
  } catch (_) { /* column already exists */ }
  try {
    db.exec('ALTER TABLE daily_totals ADD COLUMN spy_shares REAL DEFAULT 0');
  } catch (_) { /* column already exists */ }

  // Old SQLite UNIQUE keys permit multiple NULL account names. Preserve
  // superseded rows in the same database before folding NULL into ''.
  db.transaction(() => {
    const tables = [['holdings', ''], ['snapshots', ', snapshot_date'], ['closed_positions', ', close_date']];
    for (const [table, dateKey] of tables) {
      const account = db.pragma(`table_info(${table})`).find(col => col.name === 'account_name');
      if (account?.notnull || !db.prepare(`SELECT 1 FROM ${table} WHERE account_name IS NULL LIMIT 1`).get()) continue;
      db.exec(`
        CREATE TABLE IF NOT EXISTS legacy_${table}_duplicates AS SELECT * FROM ${table} WHERE 0;
      `);
      preserveLegacyLots(db, table);
      db.exec(`
        CREATE TEMP TABLE duplicate_ids AS
          SELECT id FROM (
            SELECT id, row_number() OVER (
              PARTITION BY user_id, symbol${dateKey} ORDER BY id DESC
            ) AS position
            FROM ${table} WHERE account_name IS NULL OR account_name = ''
          ) WHERE position > 1;
        INSERT INTO legacy_${table}_duplicates SELECT * FROM ${table} WHERE id IN duplicate_ids;
        DELETE FROM ${table} WHERE id IN duplicate_ids;
        DROP TABLE duplicate_ids;
        UPDATE ${table} SET account_name = '' WHERE account_name IS NULL;
      `);
    }
  })();

  // --- Indexes for hot query paths ---
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_snapshots_user_symbol_date
      ON snapshots(user_id, symbol, snapshot_date);
    CREATE INDEX IF NOT EXISTS idx_closed_user_date_symbol_account
      ON closed_positions(user_id, close_date DESC, symbol, account_name);
  `);

  // --- Prepared statements ---
  const upsertHoldingStmt = db.prepare(`
    INSERT INTO holdings (user_id, symbol, description, quantity, cost_basis, last_price_change, account_name)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, symbol, account_name) DO UPDATE SET
      description = excluded.description,
      quantity = excluded.quantity,
      cost_basis = excluded.cost_basis,
      last_price_change = excluded.last_price_change,
      imported_at = datetime('now')
  `);

  const getHoldingsStmt = db.prepare('SELECT * FROM holdings WHERE user_id = ?');
  const deleteHoldingsStmt = db.prepare('DELETE FROM holdings WHERE user_id = ?');
  const holdingsExistStmt = db.prepare('SELECT EXISTS(SELECT 1 FROM holdings WHERE user_id = ?) as exists_flag');

  const getHoldingsWithLatestPricesStmt = db.prepare(`
    WITH latest(dt) AS (
      SELECT MAX(snapshot_date) FROM snapshots WHERE user_id = ?
    )
    SELECT
      h.symbol,
      h.description,
      h.quantity,
      h.cost_basis,
      h.last_price_change,
      h.account_name,
      s.current_price,
      s.current_value
    FROM holdings h
    LEFT JOIN snapshots s
      ON s.user_id = h.user_id
      AND s.snapshot_date = (SELECT dt FROM latest)
      AND s.symbol = h.symbol
      AND s.account_name = h.account_name
    WHERE h.user_id = ?
  `);

  const insertUserStmt = db.prepare('INSERT OR IGNORE INTO users (username, password_hash) VALUES (?, ?)');
  const getUserByUsernameStmt = db.prepare('SELECT * FROM users WHERE username = ?');
  const userCountStmt = db.prepare('SELECT COUNT(*) as count FROM users');

  const insertSnapshotStmt = db.prepare(`
    INSERT INTO snapshots (user_id, snapshot_date, symbol, description, quantity, cost_basis, current_price, current_value, account_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, snapshot_date, symbol, account_name) DO UPDATE SET
      description = excluded.description,
      quantity = excluded.quantity,
      cost_basis = excluded.cost_basis,
      current_price = excluded.current_price,
      current_value = excluded.current_value
  `);

  const insertDailyTotalStmt = db.prepare(`
    INSERT INTO daily_totals (user_id, snapshot_date, total_value, total_cost, day_gain_loss, holdings_count, spy_shares)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, snapshot_date) DO UPDATE SET
      total_value = excluded.total_value,
      total_cost = excluded.total_cost,
      day_gain_loss = excluded.day_gain_loss,
      holdings_count = excluded.holdings_count,
      spy_shares = excluded.spy_shares
  `);

  const getDailyTotalsStmt = db.prepare(
    'SELECT * FROM daily_totals WHERE user_id = ? AND snapshot_date BETWEEN ? AND ? ORDER BY snapshot_date'
  );

  const getHoldingHistoryStmt = db.prepare(
    'SELECT * FROM snapshots WHERE user_id = ? AND symbol = ? AND snapshot_date BETWEEN ? AND ? ORDER BY snapshot_date'
  );

  const getLatestSnapshotDateStmt = db.prepare(
    'SELECT MAX(snapshot_date) as latest FROM daily_totals WHERE user_id = ?'
  );

  const getPreviousDailyTotalStmt = db.prepare(
    'SELECT * FROM daily_totals WHERE user_id = ? AND snapshot_date < ? ORDER BY snapshot_date DESC LIMIT 1'
  );

  const getLatestSnapshotPricesStmt = db.prepare(`
    SELECT symbol, account_name, current_price, current_value
    FROM snapshots WHERE user_id = ? AND snapshot_date = (
      SELECT MAX(snapshot_date) FROM snapshots WHERE user_id = ?
    )
  `);

  const getAllSnapshotsStmt = db.prepare(
    'SELECT * FROM snapshots WHERE user_id = ? ORDER BY snapshot_date, symbol'
  );
  const getAllDailyTotalsStmt = db.prepare(
    'SELECT * FROM daily_totals WHERE user_id = ? ORDER BY snapshot_date'
  );
  const deleteSnapshotsStmt = db.prepare('DELETE FROM snapshots WHERE user_id = ?');
  const deleteDailyTotalsStmt = db.prepare('DELETE FROM daily_totals WHERE user_id = ?');

  const insertClosedPositionStmt = db.prepare(`
    INSERT INTO closed_positions (user_id, symbol, description, quantity, cost_basis, last_price, close_date, account_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, symbol, close_date, account_name) DO UPDATE SET
      description = excluded.description,
      quantity = excluded.quantity,
      cost_basis = excluded.cost_basis,
      last_price = excluded.last_price
  `);

  const closedSql = 'SELECT * FROM closed_positions WHERE user_id = ? ORDER BY close_date DESC, symbol, account_name';
  const getClosedPositionsStmt = db.prepare(closedSql);
  const closedPageStmt = db.prepare(closedSql + ' LIMIT ? OFFSET ?');
  const closedCountStmt = db.prepare('SELECT count(*) FROM closed_positions WHERE user_id = ?').pluck();

  const deleteClosedPositionsStmt = db.prepare(
    'DELETE FROM closed_positions WHERE user_id = ?'
  );

  function upsertHolding(userId, holding) {
    upsertHoldingStmt.run(
      userId,
      holding.symbol,
      holding.description ?? null,
      holding.quantity,
      holding.costBasis ?? null,
      holding.lastPriceChange ?? null,
      normalizeAccountName(holding.accountName),
    );
  }

  function getHoldings(userId) {
    return getHoldingsStmt.all(userId);
  }

  function getHoldingsWithLatestPrices(userId) {
    return getHoldingsWithLatestPricesStmt.all(userId, userId);
  }

  function deleteHoldings(userId) {
    deleteHoldingsStmt.run(userId);
  }

  function hasHoldings(userId) {
    return holdingsExistStmt.get(userId).exists_flag === 1;
  }

  function createUser(username, passwordHash) {
    return insertUserStmt.run(username, passwordHash);
  }

  function findUser(username) {
    return getUserByUsernameStmt.get(username);
  }

  function getUserCount() {
    return userCountStmt.get().count;
  }

  function insertSnapshot(userId, date, holding) {
    insertSnapshotStmt.run(
      userId,
      date,
      holding.symbol,
      holding.description ?? null,
      holding.quantity,
      holding.costBasis ?? null,
      holding.currentPrice ?? null,
      holding.currentValue ?? null,
      normalizeAccountName(holding.accountName),
    );
  }

  function insertDailyTotal(userId, date, totals) {
    insertDailyTotalStmt.run(
      userId,
      date,
      totals.totalValue,
      totals.totalCost,
      totals.dayGainLoss ?? null,
      totals.holdingsCount ?? null,
      totals.spyShares ?? 0,
    );
  }

  function getDailyTotals(userId, startDate, endDate) {
    return getDailyTotalsStmt.all(userId, startDate, endDate);
  }

  function getHoldingHistory(userId, symbol, startDate, endDate) {
    return getHoldingHistoryStmt.all(userId, symbol, startDate, endDate);
  }

  function getLatestSnapshotDate(userId) {
    const row = getLatestSnapshotDateStmt.get(userId);
    return row ? row.latest : null;
  }

  function getPreviousDailyTotal(userId, beforeDate) {
    return getPreviousDailyTotalStmt.get(userId, beforeDate) || null;
  }

  function getLatestSnapshotPrices(userId) {
    return getLatestSnapshotPricesStmt.all(userId, userId);
  }

  function getAllSnapshots(userId) {
    return getAllSnapshotsStmt.all(userId);
  }

  function getAllDailyTotals(userId) {
    return getAllDailyTotalsStmt.all(userId);
  }

  function insertClosedPosition(userId, pos) {
    insertClosedPositionStmt.run(
      userId,
      pos.symbol,
      pos.description ?? null,
      pos.quantity,
      pos.cost_basis ?? null,
      pos.last_price ?? null,
      pos.close_date,
      normalizeAccountName(pos.account_name),
    );
  }

  function getClosedPositions(userId) {
    return getClosedPositionsStmt.all(userId);
  }

  function countClosedPositions(userId) {
    return closedCountStmt.get(userId);
  }

  const closedPage = db.transaction((userId, requested, limit) => {
    const total = countClosedPositions(userId);
    const page = Math.min(requested, Math.max(1, Math.ceil(total / limit)));
    const positions = closedPageStmt.all(userId, limit, (page - 1) * limit);
    return { positions, page, limit, total };
  });

  function deleteClosedPositions(userId) {
    deleteClosedPositionsStmt.run(userId);
  }

  const restoreUserDataTx = db.transaction((userId, holdings, snapshots, dailyTotals, closedPositions) => {
    deleteHoldingsStmt.run(userId);
    deleteSnapshotsStmt.run(userId);
    deleteDailyTotalsStmt.run(userId);
    deleteClosedPositionsStmt.run(userId);

    if (closedPositions) {
      for (const cp of closedPositions) {
        insertClosedPositionStmt.run(
          userId, cp.symbol, cp.description ?? null, cp.quantity,
          cp.cost_basis ?? null, cp.last_price ?? null, cp.close_date,
          normalizeAccountName(cp.account_name),
        );
      }
    }

    for (const h of holdings) {
      upsertHoldingStmt.run(
        userId, h.symbol, h.description ?? null, h.quantity,
        h.cost_basis ?? null, h.last_price_change ?? null,
        normalizeAccountName(h.account_name),
      );
    }
    for (const s of snapshots) {
      insertSnapshotStmt.run(
        userId, s.snapshot_date, s.symbol, s.description ?? null,
        s.quantity, s.cost_basis ?? null, s.current_price ?? null, s.current_value ?? null,
        normalizeAccountName(s.account_name),
      );
    }
    for (const d of dailyTotals) {
      insertDailyTotalStmt.run(
        userId, d.snapshot_date, d.total_value, d.total_cost,
        d.day_gain_loss ?? null, d.holdings_count ?? null, d.spy_shares ?? 0,
      );
    }
  });

  function restorePrepared(userId, { holdings, snapshots, dailyTotals, closedPositions }) {
    restoreUserDataTx(userId, holdings, snapshots, dailyTotals, closedPositions);
  }

  function restoreUserData(userId, holdings, snapshots, dailyTotals, closedPositions) {
    const clean = prepareRestore(holdings, snapshots, dailyTotals);
    restoreUserDataTx(userId, clean.holdings, clean.snapshots, dailyTotals, closedPositions);
    return { holdings: clean.holdings.length, snapshots: clean.snapshots.length };
  }

  return {
    db,
    upsertHolding,
    getHoldings,
    getHoldingsWithLatestPrices,
    deleteHoldings,
    hasHoldings,
    createUser,
    findUser,
    getUserCount,
    insertSnapshot,
    insertDailyTotal,
    getDailyTotals,
    getHoldingHistory,
    getLatestSnapshotDate,
    getPreviousDailyTotal,
    getLatestSnapshotPrices,
    getAllSnapshots,
    getAllDailyTotals,
    restoreUserData,
    restorePrepared,
    insertClosedPosition,
    getClosedPositions,
    countClosedPositions,
    closedPage,
    deleteClosedPositions,
    close: () => db.close(),
  };
}

let defaultStore = null;
function getDefaultStore() {
  if (!defaultStore) {
    defaultStore = createDb();
  }
  return defaultStore;
}

export const db = new Proxy({}, {
  get(_target, prop) {
    const instance = getDefaultStore().db;
    const val = instance[prop];
    return typeof val === 'function' ? val.bind(instance) : val;
  },
});

export const upsertHolding = (...args) => getDefaultStore().upsertHolding(...args);
export const getHoldings = (...args) => getDefaultStore().getHoldings(...args);
export const getHoldingsWithLatestPrices = (...args) => getDefaultStore().getHoldingsWithLatestPrices(...args);
export const deleteHoldings = (...args) => getDefaultStore().deleteHoldings(...args);
export const hasHoldings = (...args) => getDefaultStore().hasHoldings(...args);
export const createUser = (...args) => getDefaultStore().createUser(...args);
export const findUser = (...args) => getDefaultStore().findUser(...args);
export const getUserCount = (...args) => getDefaultStore().getUserCount(...args);
export const insertSnapshot = (...args) => getDefaultStore().insertSnapshot(...args);
export const insertDailyTotal = (...args) => getDefaultStore().insertDailyTotal(...args);
export const getDailyTotals = (...args) => getDefaultStore().getDailyTotals(...args);
export const getHoldingHistory = (...args) => getDefaultStore().getHoldingHistory(...args);
export const getLatestSnapshotDate = (...args) => getDefaultStore().getLatestSnapshotDate(...args);
export const getPreviousDailyTotal = (...args) => getDefaultStore().getPreviousDailyTotal(...args);
export const getLatestSnapshotPrices = (...args) => getDefaultStore().getLatestSnapshotPrices(...args);
export const getAllSnapshots = (...args) => getDefaultStore().getAllSnapshots(...args);
export const getAllDailyTotals = (...args) => getDefaultStore().getAllDailyTotals(...args);
export const restorePrepared = (...args) => getDefaultStore().restorePrepared(...args);
export const restoreUserData = (...args) => getDefaultStore().restoreUserData(...args);
export const insertClosedPosition = (...args) => getDefaultStore().insertClosedPosition(...args);
export const getClosedPositions = (...args) => getDefaultStore().getClosedPositions(...args);
export const closedPage = (...args) => getDefaultStore().closedPage(...args);
export const countClosedPositions = (...args) => getDefaultStore().countClosedPositions(...args);
export const deleteClosedPositions = (...args) => getDefaultStore().deleteClosedPositions(...args);
