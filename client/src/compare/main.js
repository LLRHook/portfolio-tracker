import { dateNotice, statuses, summarize } from './reconcile.js';

const el = id => document.getElementById(id);
const text = (id, value) => { el(id).textContent = value; };
const pageSize = 40;
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const units = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 15 });
const money = value => value == null ? '—' : usd.format(value / 100);
const signed = value => (value > 0 ? '+' : '') + money(value);
const tone = value => value > 0 ? 'up' : value < 0 ? 'down' : '';
let files = [null, null];
let sample = false;
let worker = null;
let report = null;
let filtered = [];
let page = 1;

function node(tag, value, className = '') {
  const item = document.createElement(tag);
  item.textContent = value;
  if (className) item.className = className;
  return item;
}
function option(id, label, value) {
  el(id).add(new Option(label, value));
}
for (const [value, label] of Object.entries(statuses)) option('status', label, value);

function renderRow(row) {
  const item = node('details', '', 'row');
  const header = node('summary', '');
  const id = node('span', row.symbol, 'symbol');
  id.append(node('small', row.account));
  const detail = node('span', statuses[row.status], 'type');
  const values = node('span', money(row.first?.valueCents) + ' → ' + money(row.second?.valueCents), 'values');
  header.append(id, detail, values, node('b', signed(row.change), tone(row.change)));
  const table = node('table', '');
  table.append(node('caption', row.symbol + ' · ' + row.account));
  const tr = table.insertRow();
  for (const title of ['Field', 'First', 'Second']) tr.append(node('th', title));
  for (const [key, title] of [['quantity', 'Quantity'], ['valueCents', 'Value'], ['costCents', 'Total cost']]) {
    const line = table.insertRow();
    const field = node('th', title);
    field.scope = 'row';
    line.append(field);
    for (const pos of [row.first, row.second]) {
      const value = pos?.[key];
      line.append(node('td', key === 'quantity' ? value == null ? '—' : units.format(value) : money(value)));
    }
  }
  item.append(header, table);
  const li = node('div', '');
  li.setAttribute('role', 'listitem');
  li.append(item);
  return li;
}

function drawPage() {
  const start = (page - 1) * pageSize;
  const rows = filtered.slice(start, start + pageSize);
  el('list').replaceChildren(...rows.map(renderRow));
  if (!rows.length) el('list').append(node('p', 'No matching positions. Change the filters or search another symbol.'));
  const pages = Math.ceil(filtered.length / pageSize);
  el('pages').hidden = pages < 2;
  el('prev').disabled = page === 1;
  el('next').disabled = page === pages;
  text('page', 'Page ' + page + ' of ' + pages);
  text('count', rows.length ? (start + 1) + '–' + (start + rows.length) + ' of ' + filtered.length : '0 matches');
}

function filter() {
  if (!report) return;
  const query = el('search').value.trim().toLowerCase();
  const account = el('account').value;
  const status = el('status').value;
  filtered = report.rows.filter(row =>
    (!query || row.symbol.toLowerCase().includes(query)) &&
    (!account || account === row.account) &&
    (!status || (status === 'changed' ? row.status !== 'stable' : row.status === status)));
  if (el('order').value === 'smallest') filtered.reverse();
  if (el('order').value === 'symbol') filtered.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const subtotal = summarize(filtered);
  text('subtotal', 'Matching positions · ' + subtotal.changed + ' changed · ' + signed(subtotal.change) + ' combined');
  page = 1;
  drawPage();
}

function show(data) {
  report = data;
  const { firstDate, secondDate, totals, accounts, onlyFirst, onlySecond } = data;
  for (const id of accounts) option('account', id, id);
  text('start', 'First · ' + (firstDate || 'Date missing'));
  text('end', 'Second · ' + (secondDate || 'Date missing'));
  text('initial', money(totals.first));
  text('final', money(totals.second));
  text('delta', signed(totals.change));
  for (const key of ['shared', 'added', 'dropped']) text(key, signed(totals[key]));
  const notices = [dateNotice(firstDate, secondDate)];
  if (onlyFirst.length) notices.push('Missing from the second file — ' + onlyFirst.join(', ') + '.');
  if (onlySecond.length) notices.push('Missing from the first file — ' + onlySecond.join(', ') + '.');
  const warning = notices.filter(Boolean).join(' ');
  text('warning', warning);
  el('warning').hidden = !warning;
  text('message', (sample ? 'Fictional sample · ' : '') + totals.changed + ' of ' + data.rows.length + ' positions changed');
  filter();
  el('results').hidden = false;
}

function stop() {
  if (worker) worker.terminate();
  worker = null;
}
function fail(message) {
  stop();
  text('message', 'Comparison stopped');
  text('problem', message);
  el('problem').hidden = false;
}

function refresh() {
  stop();
  report = null;
  filtered = [];
  el('list').replaceChildren();
  el('results').hidden = true;
  el('problem').hidden = true;
  el('account').length = 1;
  for (const id of ['search', 'account', 'status']) el(id).value = '';
  for (const id of ['initial', 'final', 'delta', 'shared', 'added', 'dropped', 'start', 'end', 'count', 'warning', 'subtotal', 'problem', 'page']) text(id, '');
  el('order').selectedIndex = 0;
  for (const [index, id] of ['nameA', 'nameB'].entries()) text(id, files[index]?.name || 'Choose a CSV');
  el('reset').disabled = !files.some(Boolean);
  el('swap').disabled = !files.every(Boolean);
  if (!files.every(Boolean)) {
    text('message', files.some(Boolean) ? 'Choose the other snapshot to compare.' : 'Up to 10 MiB per file · UTF-8 · USD');
    return;
  }
  if (files.some(file => file.size > 10 * 1024 * 1024)) return fail('Choose two CSVs up to 10 MiB each.');
  text('message', 'Comparing locally…');
  const url = URL.createObjectURL(new Blob([el('worker').textContent], { type: 'text/javascript' }));
  try {
    const task = new Worker(url);
    worker = task;
    task.onmessage = event => {
      if (worker !== task) return;
      stop();
      if (event.data.error) return fail(event.data.error);
      show(event.data.result);
    };
    task.onerror = () => {
      if (worker === task) fail('This browser could not run the local file reader.');
    };
    // A cloned File can be unreadable in WebKit's worker. Transfer bytes
    // after the asynchronous reads. Ignore results from a previous selection.
    Promise.all(files.map(file => file.arrayBuffer())).then(buffers => {
      if (worker === task) task.postMessage(buffers, buffers);
    }).catch(() => {
      if (worker === task) fail('Could not read the files. Choose local copies again.');
    });
  } catch {
    fail('Enable web workers in this browser to compare files offline.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

for (const [i, id] of ['first', 'second'].entries()) {
  el(id).onchange = () => {
    const file = el(id).files[0];
    if (!file) return;
    if (sample) files = [null, null];
    sample = false;
    files[i] = file;
    el(id).value = '';
    refresh();
  };
}
el('swap').onclick = () => { files.reverse(); refresh(); };
el('reset').onclick = () => {
  files = [null, null];
  sample = false;
  refresh();
  el('first').focus();
};
el('demo').onclick = () => {
  const header = 'Account Number,Account Name,Symbol,Quantity,Current Value,Cost Basis Total\n';
  const snapshots = [
    'D101,Example,NORTH,12,1800,1500\nD101,Example,PINE,8,480,420\nD101,Example,SHORE,20,950,1000\nD101,Example,CASH,,360,\nD202,Example,NORTH,4,600,510\nD202,Example,QUAY,5,460,405\n"Date downloaded Apr-02-2026"',
    'D101,Example,NORTH,10,1650,1250\nD101,Example,NORTH,5,825,730\nD101,Example,SHORE,20,890,1000\nD101,Example,FIELD,4,340,310\nD101,Example,CASH,,240,\nD202,Example,NORTH,4,660,510\nD202,Example,QUAY,5,460,405\n"Date downloaded Apr-30-2026"',
  ];
  sample = true;
  files = snapshots.map((rows, i) => new File([header + rows], i ? 'Example · April 30.csv' : 'Example · April 2.csv'));
  refresh();
};
el('save').onclick = () => {
  if (!report) return;
  const data = new Blob([JSON.stringify({ version: 1, currency: 'USD', amounts: 'cents', ...report }, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(data);
  link.download = 'snapshot-comparison.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};
for (const id of ['account', 'status', 'order']) el(id).onchange = filter;
el('search').oninput = filter;
for (const [id, step] of [['prev', -1], ['next', 1]]) {
  el(id).onclick = () => {
    page += step;
    drawPage();
    el('count').scrollIntoView({ block: 'center' });
  };
}
