import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowLabel, clock, coverageLine, banners, createSelection, openSections, liveCurrent } from '../web/view.mjs';

test('spoken labels', () => {
  assert.equal(rowLabel('C2', 'pass'), 'C2, passed');
  assert.equal(rowLabel('C3', 'open'), 'C3, open');
  assert.equal(rowLabel('C4', 'todo'), 'C4, to do');
  assert.equal(rowLabel('B3', 'bug'), 'B3, bug');
  assert.equal(rowLabel('A8', 'fail'), 'A8, failed');
  assert.equal(rowLabel('X1', 'blocked'), 'X1, blocked');
  assert.equal(rowLabel('E1', 'given'), 'E1, given');
  assert.equal(rowLabel('J1', 'ended'), 'J1, ended, score not written yet');
  assert.equal(rowLabel('J2', 'interrupted'), 'J2, interrupted');
  assert.equal(rowLabel('Q1', 'unknown'), 'Q1, unknown score');
  assert.equal(rowLabel('Q2', 'something new'), 'Q2, unknown score');
});

test('clock', () => {
  assert.equal(clock(372000), '6:12');
  assert.equal(clock(5400000), '1:30:00');
  assert.equal(clock(0), '0:00');
  assert.equal(clock(-5), '0:00');
});

test('coverage', () => {
  assert.equal(coverageLine({ label: 'Dec 4 Claude', score: 2, covers: 2, total: 3 }), 'Dec 4 Claude: 2, compares 2 of 3 rows');
});

test('banners for missing, stopped, finished and past the limit', () => {
  assert.deepEqual(banners({ state: 'missing', current: null }), ['No kit run found yet. The page updates when one starts.']);
  assert.deepEqual(banners({ state: 'stopped', stoppedAt: 'preflight: no release', current: null }), ['The run stopped: preflight: no release']);
  assert.deepEqual(banners({ state: 'stopped', stoppedAt: '', current: null }), ['The run stopped.']);
  assert.deepEqual(banners({ state: 'finished', current: null }), ['The run finished.']);
  assert.deepEqual(banners({ state: 'running', current: { id: 'C3', overLimit: true, limitMs: 900000 } }), ['C3 is past its 15 minute limit.']);
  assert.deepEqual(banners({ state: 'running', current: { id: 'C3', overLimit: false, limitMs: 900000 } }), []);
});

test('a selection token goes stale when another is taken or the dialog closes', () => {
  const sel = createSelection();
  const first = sel.take();
  assert.equal(sel.current(first), true);
  const second = sel.take();
  assert.equal(sel.current(first), false);
  assert.equal(sel.current(second), true);
  sel.drop();
  assert.equal(sel.current(second), false);
});

const SECTIONS = ['A', 'B', 'C', 'D', 'E'].map((letter) => ({ letter, ids: [`${letter}1`, `${letter}2`] }));

test('the open sections are the one holding the row and its neighbours', () => {
  assert.deepEqual([...openSections(SECTIONS, 'C2')], ['B', 'C', 'D']);
  assert.deepEqual([...openSections(SECTIONS, 'A1')], ['A', 'B']);
  assert.deepEqual([...openSections(SECTIONS, 'E1')], ['D', 'E']);
  assert.deepEqual([...openSections(SECTIONS, null)], ['A', 'B']);
  assert.deepEqual([...openSections(SECTIONS, 'Z9')], ['A', 'B']);
});

test('the page moves the clock on from the time the view arrived', () => {
  const c = { id: 'C3', elapsedMs: 60000, limitMs: 900000, overLimit: false };
  assert.deepEqual(liveCurrent(c, 5000), { ...c, elapsedMs: 65000, overLimit: false });
  assert.equal(liveCurrent(c, 840001).overLimit, true);
  assert.equal(liveCurrent(c, 840000).overLimit, false);
  assert.equal(liveCurrent(c, -10).elapsedMs, 60000);
  assert.equal(liveCurrent(null, 5000), null);
  assert.equal(c.elapsedMs, 60000);
});
