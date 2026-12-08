import test from 'node:test';
import assert from 'node:assert/strict';
import { compareRuns, compareWithBaseline } from '../src/compare.mjs';

const row = (id, score, via = '', baseline = '', extra = {}) => ({ id, step: `Step ${id}`, score, via, baseline, unattended: '', compared: false, ...extra });
const plain = (score, via) => ({ score, via, skipped: false, helped: false, counts: null });
const run = (id, rows, extra = {}) => ({
  id, title: 'Smoke', agent: 'claude', model: 'm', startedAt: 't', state: 'finished',
  scores: { agent: 1, unattended: 1, reviewed: 1, scored: 2, total: rows.length, skipped: [], helped: [], cutoff: null, baseline: { label: 'Dec 4 Claude', score: 1, unattended: 0, covers: 2, total: rows.length } },
  rows, ...extra,
});

test('two runs list only rows whose verdict or Via differs', () => {
  const a = run('r1', [row('A1', 'PASS', 'CLI'), row('A2', 'PASS', 'CLI'), row('A3', 'FAIL', 'UI'), row('A4', '')]);
  const b = run('r2', [row('A1', 'PASS', 'CLI'), row('A2', 'PASS', 'UI'), row('A3', 'PASS', 'UI'), row('A4', '')]);
  const c = compareRuns(a, b);
  assert.deepEqual(c.rows.map((r) => r.id), ['A2', 'A3']);
  assert.deepEqual(c.rows[0], { id: 'A2', step: 'Step A2', a: plain('PASS', 'CLI'), b: plain('PASS', 'UI') });
  assert.equal(c.pair, null);
  assert.equal(c.covers, 3);
  assert.equal(c.total, 4);
  assert.equal(c.a.id, 'r1');
  assert.equal(c.b.id, 'r2');
  assert.equal('rows' in c.a, false, 'a side carries its scores, not its rows');
});

test('a verdict written differently but of the same kind is not a difference', () => {
  const a = run('r1', [row('A1', 'PASS', 'CLI')]);
  const b = run('r2', [row('A1', 'pass — ok', ' CLI ')]);
  assert.deepEqual(compareRuns(a, b).rows, []);
});

test('against the baseline only rows in the comparison set are listed, by their unattended verdict', () => {
  const a = run('r1', [
    row('A1', 'PASS', 'CLI', 'PASS', { unattended: 'pass', compared: true }),
    row('A2', 'FAIL', 'CLI', 'PASS', { unattended: 'fail', compared: true }),
    row('A3', 'PASS', 'CLI', '', { unattended: 'pass' }),
    row('A4', '', '', 'FAIL'),
  ]);
  const c = compareWithBaseline(a);
  assert.equal(c.b.id, 'baseline');
  assert.equal(c.b.label, 'Dec 4 Claude');
  assert.deepEqual(c.pair, { unattended: 0, baseline: 1, covers: 2, total: 4, cutoff: null });
  assert.equal(c.covers, 2);
  assert.deepEqual(c.rows.map((r) => r.id), ['A2']);
  assert.deepEqual(c.rows[0].a, { score: 'FAIL', via: 'CLI', skipped: false, helped: false, counts: 'fail' });
  assert.deepEqual(c.rows[0].b, plain('PASS', ''));
});

test('a helped row the agent passed differs from a baseline PASS, since it counts as FAIL', () => {
  const a = run('r1', [row('A1', 'PASS', 'CLI', 'PASS', { unattended: 'fail', compared: true })], {});
  a.scores.helped = ['A1'];
  const c = compareWithBaseline(a);
  assert.deepEqual(c.rows[0].a, { score: 'PASS', via: 'CLI', skipped: false, helped: true, counts: 'fail' });
});

test('rows only one run has are listed as differences', () => {
  const a = run('r1', [row('A1', 'PASS')]);
  const b = run('r2', [row('A1', 'PASS'), row('B1', 'FAIL')]);
  assert.deepEqual(compareRuns(a, b).rows, [{ id: 'B1', step: 'Step B1', a: plain('', ''), b: plain('FAIL', '') }]);
});

test('a partial run compares with another run only on its chosen rows', () => {
  const a = run('part', [row('A1', 'PASS', 'CLI', '', { scope: 'setup' }), row('A2', 'PASS', 'CLI', '', { scope: 'chosen' }), row('A3', '', '', '', { scope: 'out' })]);
  const b = run('whole', [row('A1', 'FAIL', 'UI'), row('A2', 'FAIL', 'CLI'), row('A3', 'PASS', 'CLI')]);
  for (const c of [compareRuns(a, b), compareRuns(b, a)]) {
    assert.deepEqual(c.rows.map((r) => r.id), ['A2']);
    assert.equal(c.covers, 1);
    assert.equal(c.total, 1);
  }
});

test('a row a partial run does not have never takes part, but two whole runs still list one-sided rows', () => {
  const a = run('part', [row('A1', 'PASS', 'CLI', '', { scope: 'chosen' })], { scope: { chosen: 1, setup: 0, install: 'clean' } });
  const b = run('whole', [row('A1', 'PASS', 'CLI'), row('B1', 'FAIL', 'UI')]);
  for (const c of [compareRuns(a, b), compareRuns(b, a)]) {
    assert.deepEqual(c.rows, []);
    assert.equal(c.covers, 1);
    assert.equal(c.total, 1);
  }
  const w = run('w2', [row('A1', 'PASS', 'CLI')]);
  assert.deepEqual(compareRuns(w, b).rows.map((r) => r.id), ['B1']);
});
