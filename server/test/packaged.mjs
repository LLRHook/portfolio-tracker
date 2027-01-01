// Run via stdin inside the packaged image, with a new tmpfs and no network.
// Exercise the same nested transaction as a real backup restore. An in-memory
// test cannot detect SQLite's need for a writable temporary directory.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';

assert.equal(process.cwd(), '/app');
assert.notEqual(process.getuid(), 0);
assert.equal(process.env.BENCHMARK_MODE, 'offline');
const dir = mkdtempSync('/app/data/fixture-');
process.env.DB_PATH = join(dir, 'sample.db');
const { app } = await import('./server.js');
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const local = 'http://127.0.0.1:' + server.address().port;

async function json(path, options) {
  const res = await fetch(local + '/api/' + path, options);
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body.error));
  return body;
}
async function upload(kind, text) {
  const form = new FormData();
  const { revision } = await json('preview-context?kind=' + kind);
  form.append('file', new Blob([text]), kind === 'import' ? 'demo.csv' : 'demo.json');
  return json(kind, { method: 'POST', body: form, headers: { 'X-Portfolio-Revision': revision } });
}

try {
  const page = await fetch(local + '/compare.html');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.match(await page.text(), /What changed\?/);
  const rows = Array.from({ length: 800 }, (_, i) => 'D101,Demo,S' + i + ',1,15,10');
  for (const [day, count] of [[21, 800], [22, 500]]) {
    const csv = [
      'Account Number,Account Name,Symbol,Quantity,Current Value,Cost Basis Total',
      ...rows.slice(0, count), '"Date downloaded Mar-' + day + '-2026"',
    ].join('\n');
    const saved = await upload('import', csv);
    assert.equal(saved.imported, count);
    assert.equal(saved.spyShares, 0);
  }
  const backup = await json('backup');
  assert.equal(backup.closedPositions.length, 300);
  const restored = await upload('restore', JSON.stringify(backup));
  assert.equal(restored.snapshots, 1300);
  const summary = await json('holdings?summary=1');
  assert.equal(summary.holdings.length, 500);
  assert.equal(summary.closedCount, 300);
  assert.equal(summary.benchmarkEnabled, false);
  const last = await json('closed-positions?page=6');
  assert.equal(last.positions.length, 50);
  assert.equal(last.positions.at(-1).symbol, 'S799');
  console.log('Restored 1,300 snapshot rows with a read-only root');
} finally {
  server.close();
}
