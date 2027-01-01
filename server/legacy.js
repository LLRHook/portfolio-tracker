export class BackupFormatError extends Error {}

function combineLots(rows, snapshot = false) {
  const last = rows[rows.length - 1];
  const quantity = rows.reduce((s, r) => s + r.quantity, 0);
  if (!Number.isFinite(quantity) || !quantity) {
    throw new BackupFormatError('Cannot combine legacy lots with invalid or offsetting quantities.');
  }
  const weighted = key => rows.every(r => r[key] != null)
    ? rows.reduce((s, r) => s + r[key] * r.quantity, 0) / quantity : null;
  const result = { ...last, quantity, cost_basis: weighted('cost_basis') };
  if (snapshot) {
    result.current_value = rows.every(r => r.current_value != null)
      ? rows.reduce((s, r) => s + r.current_value, 0) : null;
    result.current_price = result.current_value == null ? weighted('current_price') : result.current_value / quantity;
  }
  return result;
}

function duplicateGroups(rows, snapshot, restoring = false) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([restoring ? null : row.user_id, row.symbol, row.account_name || '', snapshot ? row.snapshot_date : '']);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups.values();
}

// A positions import replaced all live holdings. Legacy NULL-name duplicates
// there are lots. A historical snapshot may instead contain repeated uploads.
// Only merge snapshot lots corroborated by the latest holdings or daily total.
function matchingSnapshot(rows, holding, total, exportedTotal) {
  const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-7;
  const quantity = rows.reduce((s, r) => s + r.quantity, 0);
  if (near(quantity, holding?.quantity) || near(total, exportedTotal)) return combineLots(rows, true);
  const last = rows[rows.length - 1];
  if (near(last.quantity, holding?.quantity)) return last;
  return null;
}

export function prepareRestore(holdings, snapshots, dailyTotals) {
  const current = [];
  const byKey = new Map();
  const key = row => JSON.stringify([row.symbol, row.account_name || '']);
  for (const group of duplicateGroups(holdings, false, true)) {
    const row = group.length === 1 ? group[0] : combineLots(group);
    byKey.set(key(row), row);
    current.push(row);
  }
  const totals = new Map(dailyTotals.map(d => [d.snapshot_date, d.total_value]));
  const exported = new Map();
  let latest = '';
  for (const r of snapshots) {
    if (r.snapshot_date > latest) latest = r.snapshot_date;
    exported.set(r.snapshot_date, (exported.get(r.snapshot_date) ?? 0) + (r.current_value ?? 0));
  }
  const history = [];
  for (const group of duplicateGroups(snapshots, true, true)) {
    const row = group[0];
    if (group.length === 1) { history.push(row); continue; }
    const selected = matchingSnapshot(group, row.snapshot_date === latest ? byKey.get(key(row)) : null,
      totals.get(row.snapshot_date), exported.get(row.snapshot_date));
    if (!selected) throw new BackupFormatError('Ambiguous duplicate snapshots in backup. No changes were made.');
    history.push(selected);
  }
  return { holdings: current, snapshots: history };
}

// Work only on duplicate groups, inside the caller's single migration transaction.
// Keep every original in the archive before changing a quantity.
export function preserveLegacyLots(db, table) {
  if (table !== 'holdings' && table !== 'snapshots') return;
  const snapshot = table === 'snapshots';
  const dateKey = snapshot ? ', snapshot_date' : '';
  const duplicates = db.prepare(`
    SELECT * FROM (
      SELECT *, COUNT(*) OVER (PARTITION BY user_id, symbol${dateKey}) AS n
      FROM ${table} WHERE account_name IS NULL OR account_name = ''
    ) WHERE n > 1 ORDER BY id
  `).all();
  if (!duplicates.length) return;
  const archive = db.prepare(`INSERT INTO legacy_${table}_duplicates SELECT * FROM ${table} WHERE id = ?`);
  const update = db.prepare(snapshot
    ? 'UPDATE snapshots SET quantity=?, cost_basis=?, current_price=?, current_value=? WHERE id=?'
    : 'UPDATE holdings SET quantity=?, cost_basis=? WHERE id=?');
  const newest = db.prepare(`
    SELECT quantity FROM holdings WHERE user_id = ? AND symbol = ? AND account_name = ''
      AND ? = (SELECT MAX(snapshot_date) FROM snapshots WHERE user_id = ?)
  `);
  const totals = db.prepare(`
    SELECT total_value AS recorded,
      (SELECT SUM(current_value) FROM snapshots WHERE user_id=? AND snapshot_date=?) AS actual
    FROM daily_totals WHERE user_id=? AND snapshot_date=?
  `);
  const totalsByDay = new Map();
  const pending = [];
  for (const group of duplicateGroups(duplicates, snapshot)) {
    const last = group[group.length - 1];
    let merged;
    if (snapshot) {
      const { user_id: user, symbol, snapshot_date: date } = last;
      const key = JSON.stringify([user, date]);
      if (!totalsByDay.has(key)) totalsByDay.set(key, totals.get(user, date, user, date) || {});
      const day = totalsByDay.get(key);
      merged = matchingSnapshot(group, newest.get(user, symbol, date, user), day.recorded, day.actual);
      if (!merged || merged === last) continue;
    } else {
      merged = combineLots(group);
    }
    pending.push(merged);
  }
  for (const row of pending) {
    archive.run(row.id);
    if (snapshot) update.run(row.quantity, row.cost_basis, row.current_price, row.current_value, row.id);
    else update.run(row.quantity, row.cost_basis, row.id);
  }
}
