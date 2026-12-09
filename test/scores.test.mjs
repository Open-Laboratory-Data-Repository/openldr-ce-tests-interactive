import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeScores } from '../src/scores.mjs';

// A1 root, A2, A3 needs A2, A4 needs A3, A5.
const ids = ['A1', 'A2', 'A3', 'A4', 'A5'];
const rows = new Map([
  ['A1', { needs: [], root: true }],
  ['A2', { needs: [], root: false }],
  ['A3', { needs: ['A2'], root: false }],
  ['A4', { needs: ['A3'], root: false }],
  ['A5', { needs: [], root: false }],
]);
const verdicts = (o) => new Map(Object.entries(o).map(([k, v]) => [k, { score: v }]));
const all = verdicts({ A1: 'PASS', A2: 'PASS', A3: 'PASS', A4: 'FAIL', A5: 'PASS' });
const mark = (row, kind) => ({ row, kind, attempt: 'A-1', requestId: `${row}-${kind}`, at: 't' });
const none = () => '';
const run = (o) => computeScores({ ids, rows, scores: all, marks: [], baseline: none, ...o });

test('no marks: unattended equals agent', () => {
  const s = run();
  assert.equal(s.agent, 3);
  assert.equal(s.unattended, 3);
  assert.equal(s.reviewed, 3);
  assert.equal(s.scored, 5);
  assert.equal(s.total, 5);
  assert.deepEqual(s.counts, { pass: 4, fail: 1, bug: 0, blocked: 0, given: 0 });
});

test('a helped A2 makes A2 a FAIL and A3 and A4 BLOCKED in the unattended score, agent unchanged', () => {
  const s = run({ marks: [mark('A2', 'helped')] });
  assert.equal(s.agent, 3);
  // A1 +1, A2 -1, A3 blocked, A4 keeps its own FAIL -1, A5 +1
  assert.equal(s.unattended, 0);
  assert.deepEqual(s.helped, ['A2']);
  assert.deepEqual(s.blockedUnattended, ['A3']);
});

test('a skipped row is outside the agent score and a FAIL in the unattended score', () => {
  const s = run({ marks: [mark('A5', 'skip')] });
  assert.equal(s.agent, 2);
  assert.equal(s.scored, 4);
  assert.equal(s.unattended, 1);
  assert.deepEqual(s.skipped, ['A5']);
});

test('a helped root row ends the unattended score there', () => {
  const s = run({ marks: [mark('A1', 'helped')] });
  assert.equal(s.agent, 3);
  assert.equal(s.unattended, -1);
});

test('a helped row that needs a helped row is a FAIL, not BLOCKED', () => {
  const s = run({ marks: [mark('A2', 'helped'), mark('A3', 'helped')] });
  assert.deepEqual(s.blockedUnattended, []);
  // A1 +1, A2 -1, A3 -1, A4 keeps its own FAIL -1, A5 +1
  assert.equal(s.unattended, -1);
});

test('a skipped row with a late verdict stays skipped', () => {
  const s = run({ marks: [mark('A3', 'skip')] });
  assert.deepEqual(s.skipped, ['A3']);
  assert.equal(s.agent, 2); // A3's PASS is not counted
  assert.equal(s.reviewed, 2);
  assert.equal(s.counts.pass, 3);
  // A1 +1, A2 +1, A3 -1, A4 keeps its own FAIL -1, A5 +1
  assert.equal(s.unattended, 1);
});

test('the comparison set is the rows with matching wording and a baseline verdict, and both numbers use it', () => {
  const base = { A1: 'PASS', A2: 'FAIL', A3: 'PASS', A5: 'PASS' };
  const changed = new Set(['A5']);
  const baseline = (id) => (changed.has(id) ? '' : base[id] ?? '');
  const scores = verdicts({ A1: 'PASS', A2: 'PASS', A4: 'FAIL', A5: 'PASS' }); // A3 not reached yet
  const s = run({ scores, baseline });
  assert.deepEqual(s.compared, ['A1', 'A2']);
  assert.equal(s.comparedUnattended, 2);
  assert.equal(s.comparedBaseline, 0);
});

test('skipping a baseline row cannot raise the unattended number compared with the baseline', () => {
  const base = { A1: 'PASS', A2: 'PASS', A3: 'PASS', A4: 'PASS', A5: 'PASS' };
  const baseline = (id) => base[id];
  const plain = run({ baseline });
  const skipped = run({ baseline, marks: [mark('A4', 'skip')] });
  assert.ok(skipped.compared.includes('A4'));
  assert.ok(skipped.comparedUnattended <= plain.comparedUnattended);
  assert.equal(skipped.comparedBaseline, plain.comparedBaseline);
  // An unreached row the operator skipped still counts against the run.
  const unreached = run({ baseline, scores: verdicts({ A1: 'PASS', A2: 'PASS', A3: 'PASS' }), marks: [mark('A5', 'skip')] });
  assert.ok(unreached.compared.includes('A5'));
  assert.equal(unreached.comparedUnattended, 2);
  assert.equal(unreached.comparedBaseline, 4);
});

test('a row the agent failed keeps its FAIL below a skipped row, so the skip cannot raise the comparison', () => {
  // The operator's ruling: BLOCKED replaces only a better verdict.
  const ids3 = ['A1', 'A2', 'A3'];
  const rows3 = new Map([['A1', { needs: [], root: false }], ['A2', { needs: ['A1'], root: false }], ['A3', { needs: [], root: false }]]);
  const scores = verdicts({ A1: 'FAIL', A2: 'FAIL', A3: 'PASS' });
  const baseline = () => 'PASS';
  const before = computeScores({ ids: ids3, rows: rows3, scores, marks: [], baseline });
  const after = computeScores({ ids: ids3, rows: rows3, scores, marks: [mark('A1', 'skip')], baseline });
  assert.equal(before.comparedUnattended, -1);
  assert.equal(after.comparedUnattended, -1);
  assert.deepEqual(after.blockedUnattended, []);
  assert.deepEqual([after.compared.length, after.comparedBaseline], [3, 3]);
});

test('the cutoff names the marked root row that ended the unattended count', () => {
  assert.equal(run().cutoff, null);
  assert.equal(run({ marks: [mark('A1', 'helped')] }).cutoff, 'A1');
});

// The Reviewed score: the operator's verdicts in place of the agent's, with their own chain.
const review = (o) => new Map(Object.entries(o));

test('no reviews: reviewed equals agent with the same scored count', () => {
  const s = run();
  assert.equal(s.reviewed, s.agent);
  assert.equal(s.reviewedScored, s.scored);
  assert.deepEqual(s.blockedReviewed, []);
});

test('an operator verdict replaces the agent verdict on a scored row', () => {
  const s = run({ reviews: review({ A5: 'bug' }) });
  assert.equal(s.reviewed, 2); // A5 +1 becomes 0
  assert.equal(s.agent, 3);
});

test('an operator verdict on a skipped row counts', () => {
  const s = run({ marks: [mark('A5', 'skip')], reviews: review({ A5: 'pass' }) });
  assert.equal(s.agent, 2);
  assert.equal(s.reviewed, 3);
  assert.equal(s.reviewedScored, 5);
});

test('an operator FAIL on an agent PASS blocks the rows below it, and an agent FAIL below stays FAIL', () => {
  const s = run({ reviews: review({ A2: 'fail' }) });
  // A1 +1, A2 -1, A3 blocked 0, A4 agent FAIL stays -1, A5 +1
  assert.equal(s.reviewed, 0);
  assert.deepEqual(s.blockedReviewed, ['A3']);
  assert.equal(s.reviewedOf.A3, 'blocked');
  assert.equal(s.reviewedOf.A4, 'fail');
});

test('an operator FAIL on a row the agent failed starts no chain', () => {
  const scores = verdicts({ A1: 'PASS', A2: 'FAIL', A3: 'PASS', A4: 'PASS', A5: 'PASS' });
  const s = run({ scores, reviews: review({ A2: 'fail' }) });
  assert.equal(s.reviewed, s.agent);
  assert.deepEqual(s.blockedReviewed, []);
});

test('a reviewed dependent keeps its own verdict and stops the chain', () => {
  const s = run({ reviews: review({ A2: 'fail', A3: 'pass' }) });
  // A3 is the operator's PASS, so A4 is not chained: it keeps its agent FAIL
  assert.deepEqual(s.blockedReviewed, []);
  assert.equal(s.reviewed, 1); // +1 -1 +1 -1 +1
});

test('a skipped or unscored row below the chain stays outside the count and passes the chain on', () => {
  const scores = verdicts({ A1: 'PASS', A2: 'PASS', A4: 'PASS', A5: 'PASS' }); // A3 unscored
  const s = run({ scores, reviews: review({ A2: 'fail' }) });
  assert.equal(s.reviewedOf.A3, undefined);
  assert.deepEqual(s.blockedReviewed, ['A4']);
});

test('a review of a row outside the checklist is ignored', () => {
  const s = run({ reviews: review({ Z9: 'fail' }) });
  assert.equal(s.reviewed, s.agent);
});

// A partial run: C1 chosen; A1, A2 (roots), B1, B2 its setup; C2 out of scope.
const pIds = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const pRows = new Map([
  ['A1', { needs: [], root: true }], ['A2', { needs: ['A1'], root: true }],
  ['B1', { needs: ['A2'], root: false }], ['B2', { needs: ['B1'], root: false }],
  ['C1', { needs: ['B2'], root: false }], ['C2', { needs: ['A2'], root: false }],
]);
const pScores = verdicts({ A1: 'PASS', A2: 'PASS', B1: 'PASS', B2: 'PASS', C1: 'PASS' });
const partial = (o) => computeScores({ ids: pIds, rows: pRows, scores: pScores, baseline: none, counted: new Set(['C1']), ...o });

test('a partial run counts only its chosen rows', () => {
  const s = partial();
  assert.equal(s.total, 1);
  assert.equal(s.scored, 1);
  assert.equal(s.agent, 1);
  assert.equal(s.unattended, 1);
  assert.equal(s.reviewed, 1);
  assert.equal(s.reviewedScored, 1);
  assert.deepEqual(s.counts, { pass: 1, fail: 0, bug: 0, blocked: 0, given: 0 });
});

test('a helped setup row still blocks the chosen row that needs it', () => {
  const s = partial({ marks: [mark('B2', 'helped')] });
  assert.equal(s.unattendedOf.C1, 'blocked');
  assert.equal(s.unattended, 0);
  assert.equal(s.agent, 1);
});

test('a GIVEN setup row counts nowhere', () => {
  const s = partial({ scores: verdicts({ A1: 'GIVEN', A2: 'GIVEN', B1: 'GIVEN', B2: 'GIVEN', C1: 'FAIL' }) });
  assert.deepEqual(s.counts, { pass: 0, fail: 1, bug: 0, blocked: 0, given: 0 });
  assert.equal(s.agent, -1);
  assert.equal(s.scored, 1);
});

test('a partial run compares with the baseline on its chosen rows only', () => {
  const s = partial({ baseline: () => 'PASS' });
  assert.deepEqual(s.compared, ['C1']);
  assert.equal(s.comparedBaseline, 1);
});

// The count line on the page shows each count and "N unscored": with GIVEN rows they must still add up.
test('GIVEN rows are counted and scored, so the counts add up to the scored rows', () => {
  const s = run({ scores: verdicts({ A1: 'GIVEN', A2: 'PASS', A3: 'GIVEN', A4: 'FAIL', A5: '' }) });
  assert.equal(s.counts.given, 2);
  assert.equal(Object.values(s.counts).reduce((a, b) => a + b, 0), s.scored);
  assert.equal(s.total - s.scored, 1);
});
