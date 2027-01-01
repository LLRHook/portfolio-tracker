import test from 'node:test';
import assert from 'node:assert/strict';
import { extrema, plotSeries, snapshotChanges } from '../src/utils/plot.js';

test('large histories keep extrema, original order and first and last observations in each series', () => {
  const data = Array.from({ length: 50000 }, (_, i) => ({ a: i % 2 ? null : i, b: -i }));
  data[124].a = -40000;
  data[132].a = 100000;
  data[22000].b = -500000;
  const points = extrema(data, 'a');
  assert.ok(points.length <= 720);
  assert.deepEqual(points, [...new Set(points)].sort((a, b) => a - b));
  for (const i of [0, 124, 132, 49998]) assert.ok(points.includes(i));
  const graph = plotSeries(data, ['a', 'b']);
  assert.equal(graph.high, 100000);
  assert.equal(graph.low, -500000);
  assert.ok(graph.x(125) > graph.x(124));
  for (const { line } of graph.paths) assert.doesNotMatch(line, /null|NaN|Infinity/);
});

test('flat histories and isolated observations are drawable, missing benchmarks stay absent', () => {
  assert.equal(plotSeries([], ['a']), null);
  const { paths, x, y } = plotSeries([{ a: 0 }], ['a', 'b']);
  assert.equal(x(0), 300);
  assert.equal(y(0), 76);
  assert.equal(paths[0].single, 0);
  assert.equal(paths[1].line, '');
  assert.equal(paths[1].single, null);
  assert.deepEqual(extrema([{ a: null }, {}, { a: 0 }, { a: 1 }], 'a'), [2, 3]);
});

test('offline comparisons use observed differences with signed bars, without making up a benchmark', () => {
  const rows = snapshotChanges([10, 14, 9, 9].map((totalValue, i) => ({ date: String(i), totalValue })));
  assert.deepEqual(rows.map(({ change, sinceStart }) => [change, sinceStart]), [[4, 4], [-5, -1], [0, -1]]);
  const { paths, y } = plotSeries(rows, ['change', 'sinceStart'], true);
  assert.ok(paths[0].gains && paths[0].losses && paths[1].line);
  assert.ok(y(4) < y(0) && y(-5) > y(0));
});
