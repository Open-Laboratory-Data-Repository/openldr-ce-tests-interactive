import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { cpSync, writeFileSync, appendFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { loadKitRun, kitAlive, evidenceName, kitRunIdentity } from '../src/kit-run.mjs';
import { fixtureFolder, fakeProc, tmp, writeEvidence } from './helpers.mjs';

const folder = loadChecklistFolder(fixtureFolder({}));
const dir = fileURLToPath(new URL('./fixtures/kit-run', import.meta.url));
const now = new Date('2026-12-08T12:50:00');
const view = (over = {}) => loadKitRun({ dir, folder, now, alive: false, ...over });
const copy = () => { const d = join(tmp(), 'run'); cpSync(dir, d, { recursive: true, preserveTimestamps: true }); return d; };

test('the open row carries its exact words and its limit', () => {
  const v = view();
  assert.equal(v.state, 'running');
  assert.equal(v.current.id, 'B1');
  assert.equal(v.current.section, 'B');
  assert.equal(v.current.sectionTitle, 'Account');
  assert.equal(v.current.step, folder.checklist.rows.get('B1').step);
  assert.equal(v.current.passWhen, folder.checklist.rows.get('B1').passWhen);
  assert.equal(v.current.limitMs, 15 * 60000);
  assert.equal(v.current.elapsedMs, 10 * 60000);
  assert.equal(v.current.overLimit, false);
  assert.deepEqual(v.current.needs, [{ id: 'A2', state: 'pass' }, { id: 'A1', state: 'pass' }]);
});

test('the run header comes from "Where a run is"', () => {
  const v = view();
  assert.equal(v.model, 'claude-sonnet-5-5');
  assert.equal(v.startedAt, '2026-12-08 12:16 EAT');
  assert.equal(v.controls, false);
  assert.equal(v.title, 'Fixture');
});

test('scores and baseline coverage', () => {
  const v = view();
  assert.deepEqual(v.scores.counts, { pass: 2, fail: 0, bug: 0, blocked: 0, given: 0 });
  assert.equal(v.scores.agent, 2);
  assert.equal(v.scores.unattended, 2);
  assert.equal(v.scores.reviewed, 2);
  assert.equal(v.scores.scored, 2);
  assert.equal(v.scores.total, 4);
  assert.equal(v.scores.cliOnly, 1);
  assert.deepEqual(v.scores.baseline, { label: 'Dec 4 Claude', score: 2, unattended: 2, covers: 2, total: 4 });
});

test('rows carry state, cleaned notes, times and evidence', () => {
  const rows = Object.fromEntries(view().rows.map((r) => [r.id, r]));
  assert.equal(rows.A1.state, 'pass');
  assert.equal(rows.B1.state, 'open');
  assert.equal(rows.Y1.state, 'todo');
  assert.equal(rows.A2.note, 'Installed; the password is [hidden]');
  assert.equal(rows.A2.startedAt, '2026-12-08T12:20:00');
  assert.equal(rows.A2.endedAt, '2026-12-08T12:30:00');
  assert.equal(rows.A1.evidence.length, 1);
  assert.match(rows.A1.evidence[0].ref, /^A1-[0-9a-f]{16}$/);
  assert.equal(rows.A1.evidence[0].label, 'Text evidence 1');
  assert.equal(rows.A2.evidence[0].label, 'Screenshot 1');
  assert.equal(rows.Y1.step, '"Make a dataset from my own query."');
});

test('section output reaches the feed cleaned, newest first', () => {
  const v = view();
  const say = v.feed.find((e) => e.kind === 'say');
  assert.equal(say.t, '2026-12-08T12:31:00');
  assert.ok(say.text.includes('the password is [hidden]'));
  assert.ok(!say.text.includes('Xk9#pq2!'));
  assert.ok(!say.text.includes('section A start'));
  assert.equal(v.feed[0].t, '2026-12-08T12:40:00');
  assert.deepEqual([...new Set(v.feed.map((e) => e.kind))].sort(), ['log', 'say', 'system']);
});

test('state follows the runner and the log', () => {
  assert.equal(view({ now: new Date('2026-12-08T14:00:00') }).state, 'idle');
  assert.equal(view({ now: new Date('2026-12-08T14:00:00'), alive: true }).state, 'running');
  const d = copy();
  appendFileSync(join(d, 'runner.txt'), '2026-12-08T13:00:00 stopped: root row A3\n');
  assert.equal(loadKitRun({ dir: d, folder, now, alive: false }).state, 'stopped');
  appendFileSync(join(d, 'runner.txt'), '2026-12-08T13:10:00 run finished\n');
  assert.equal(loadKitRun({ dir: d, folder, now, alive: false }).state, 'finished');
});

test('a row past its limit is over', () => {
  assert.equal(view({ now: new Date('2026-12-08T12:56:00') }).current.overLimit, true);
});

test('a missing folder is a state, not an error', () => {
  const v = loadKitRun({ dir: '/nonexistent', folder, now, alive: false });
  assert.equal(v.state, 'missing');
  assert.equal(v.current, null);
  assert.equal(v.rows.length, 4);
});

test('problems list broken rows, rows left without END, and rows the checklist lacks', () => {
  const d = copy();
  writeFileSync(join(d, 'claude-cli.log'), '2026-12-08T12:40:00 START A1\n2026-12-08T12:41:00 START B1\n');
  appendFileSync(join(d, 'checklist.md'), '\n## Z. Extra\n\n| ID | Step | Pass when | Needs |\n|--|--|--|--|\n| Z1 | s | p | |\n');
  appendFileSync(join(d, 'results.md'), '| A1 | | PASS | MCP | again |\n');
  const v = loadKitRun({ dir: d, folder, now, alive: false });
  assert.ok(v.problems.includes('A1: 2 lines'));
  assert.ok(v.problems.includes('A1: no END line'));
  assert.ok(v.problems.includes('Z1: in the run\'s checklist but not in this one'));
});

test('kitAlive counts only a runner working in the watched kit folder', () => {
  const kit = tmp();
  const other = tmp();
  assert.equal(kitAlive({ dir: kit, procRoot: fakeProc([{ cmd: 'bash\0run-all.sh\0', cwd: kit }]) }), true);
  assert.equal(kitAlive({ dir: kit, procRoot: fakeProc([{ cmd: 'bash\0run-all.sh\0', cwd: other }]) }), false);
  assert.equal(kitAlive({ dir: kit, procRoot: fakeProc(['bash\0run-all.sh\0']) }), false);
});

test('kitAlive finds run-all.sh in a fake /proc', () => {
  assert.equal(kitAlive({ procRoot: fakeProc(['bash\0run-all.sh\0']) }), true);
  assert.equal(kitAlive({ procRoot: fakeProc(['bash\0/x/run-section.sh\0B\0']) }), true);
  assert.equal(kitAlive({ procRoot: fakeProc(['node\0server.mjs\0']) }), false);
  assert.equal(kitAlive({ procRoot: '/nonexistent' }), false);
});

test('a row with an END line but no score yet is ended, not to do', () => {
  const d = copy();
  appendFileSync(join(d, 'claude-cli.log'), '2026-12-08T12:45:00 END B1 PASS\n2026-12-08T12:45:00 START Y1\n');
  const v = loadKitRun({ dir: d, folder, now, alive: false });
  assert.equal(v.rows.find((r) => r.id === 'B1').state, 'ended');
  assert.equal(v.current.id, 'Y1');
  assert.equal(v.scores.scored, 2);
});

test('Stopped at in the results file stops the run, and the open row is interrupted', () => {
  const d = copy();
  const md = readFileSync(join(d, 'results.md'), 'utf8').replace('| Stopped at (if stopped) | |', '| Stopped at (if stopped) | preflight: no release |');
  writeFileSync(join(d, 'results.md'), md);
  const v = loadKitRun({ dir: d, folder, now, alive: true });
  assert.equal(v.state, 'stopped');
  assert.equal(v.current, null);
  assert.equal(v.rows.find((r) => r.id === 'B1').state, 'interrupted');
});

test('a finished run has no current row', () => {
  const d = copy();
  appendFileSync(join(d, 'runner.txt'), '2026-12-08T13:10:00 run finished\n');
  const v = loadKitRun({ dir: d, folder, now, alive: false });
  assert.equal(v.current, null);
  assert.equal(v.rows.find((r) => r.id === 'B1').state, 'interrupted');
});

test('only whole terminal records end a run', () => {
  const d = copy();
  appendFileSync(join(d, 'runner.txt'), '2026-12-08T12:45:00 section B try 1 end, exit 0 (not stopped: fine; the run finished)\n');
  assert.equal(loadKitRun({ dir: d, folder, now, alive: false }).state, 'running');
});

test('the run\'s own wording wins, and a changed row leaves the baseline comparison', () => {
  const d = copy();
  const md = readFileSync(join(d, 'checklist.md'), 'utf8').replace('| A2 | Install with a \\| b. | The installer finishes. |', '| A2 | Install it another way. | The installer finishes. |');
  writeFileSync(join(d, 'checklist.md'), md);
  const v = loadKitRun({ dir: d, folder, now, alive: false });
  assert.equal(v.rows.find((r) => r.id === 'A2').step, 'Install it another way.');
  assert.ok(v.problems.includes('A2: the run\'s checklist words it differently'));
  assert.deepEqual(v.scores.baseline, { label: 'Dec 4 Claude', score: 1, unattended: 1, covers: 1, total: 4 });
});

test('a long section output is cut', () => {
  const d = copy();
  writeFileSync(join(d, 'section-A.out'), `2026-12-08T12:16:00 section A start, limit 30m\n${'word '.repeat(2000)}\n2026-12-08T12:31:00 section A end, exit 0\n`);
  const say = loadKitRun({ dir: d, folder, now, alive: false }).feed.find((e) => e.kind === 'say');
  assert.ok(say.text.length <= 4100);
  assert.match(say.text, /\(cut, \d+ more characters\)$/);
});

test('evidence is listed by an opaque reference and a generic label, never by name', () => {
  const d = copy();
  writeEvidence(join(d, 'evidence', 'A2-a1b2c3d4e5f6g7h8i9j0.txt'), 'x');
  writeEvidence(join(d, 'evidence', 'A2 bad name.txt'), 'x');
  const a2 = loadKitRun({ dir: d, folder, now, alive: false }).rows.find((r) => r.id === 'A2');
  assert.deepEqual(a2.evidence.map((e) => e.label), ['Text evidence 1', 'Screenshot 1']);
  // Hex never holds g, h, s or t, so a name leaking into a ref would show here.
  for (const e of a2.evidence) { assert.match(e.ref, /^A2-[0-9a-f]{16}$/); assert.doesNotMatch(e.ref, /shot|g7h8/); }
});

test('a new earlier file cannot retarget a reference already shown', () => {
  const d = copy();
  const ids = folder.checklist.ids;
  const before = loadKitRun({ dir: d, folder, now, alive: false }).rows.find((r) => r.id === 'A2').evidence[0].ref;
  writeEvidence(join(d, 'evidence', 'A2-0early.png'), 'x');
  const after = loadKitRun({ dir: d, folder, now, alive: false }).rows.find((r) => r.id === 'A2').evidence;
  assert.ok(after.some((e) => e.ref === before));
  assert.equal(evidenceName(d, before, ids), 'A2-shot.png');
  rmSync(join(d, 'evidence', 'A2-shot.png'));
  assert.equal(evidenceName(d, before, ids), null);
  assert.equal(evidenceName(d, 'A2-0', ids), null);
});

test('rows the run\'s checklist cannot vouch for leave the baseline', () => {
  const d = copy();
  const md = readFileSync(join(d, 'checklist.md'), 'utf8').split('\n').filter((l) => !l.startsWith('| A1 |')).join('\n');
  writeFileSync(join(d, 'checklist.md'), md);
  let v = loadKitRun({ dir: d, folder, now, alive: false });
  assert.ok(v.problems.includes("A1: not in the run's checklist"));
  assert.equal(v.rows.find((r) => r.id === 'A1').step, folder.checklist.rows.get('A1').step);
  assert.deepEqual(v.scores.baseline, { label: 'Dec 4 Claude', score: 1, unattended: 1, covers: 1, total: 4 });
  rmSync(join(d, 'checklist.md'));
  v = loadKitRun({ dir: d, folder, now, alive: false });
  assert.ok(v.problems.includes("checklist.md: the run's own checklist is missing"));
  assert.equal(v.problems.filter((p) => p.includes("not in the run's checklist")).length, 0);
  assert.deepEqual(v.scores.baseline, { label: 'Dec 4 Claude', score: 0, unattended: 0, covers: 0, total: 4 });
});

test('the kit view reads reviews from the review folder it is given, and none without one', async () => {
  const { appendReview } = await import('../src/reviews.mjs');
  const reviewDir = join(tmp(), 'kit-review');
  appendReview(reviewDir, { row: 'A1', verdict: 'BUG', remark: 'odd output', pictures: [] }, { who: 'local' });
  const v = view({ reviewDirFor: () => reviewDir });
  assert.equal(v.rows.find((r) => r.id === 'A1').review.verdict, 'BUG');
  assert.equal(v.scores.reviewed, v.scores.agent - 1);
  assert.equal(v.forLater.length, 1);
  const plain = view();
  assert.equal(plain.rows.find((r) => r.id === 'A1').review, null);
  assert.deepEqual(plain.forLater, []);
});

test('the kit view takes its review folder and run identity from the results it shows', () => {
  const d = copy();
  const seen = [];
  const v = loadKitRun({
    dir: d, folder, now, alive: false,
    // A new run starts in the folder while the view is being built.
    reviewDirFor: (run) => {
      seen.push(run);
      writeFileSync(join(d, 'results.md'), readFileSync(join(d, 'results.md'), 'utf8').replace('2026-12-08 12:16 EAT', '2026-12-09 09:00 EAT'));
      return null;
    },
  });
  assert.match(v.reviewRun, /^kit:[0-9a-f]{16}$/);
  assert.deepEqual(seen, [v.reviewRun]);
  assert.match(v.startedAt, /2026-12-08 12:16/);
  assert.equal(v.reviewRun, kitRunIdentity(dir));
});

// A long runner log: the feed is sorted without passing it as call arguments, and same-second lines keep
// their written order, the last written on top.
test('a kit feed of 150,000 lines loads, and lines in the same second keep their order', () => {
  const d = copy();
  const lines = [];
  for (let i = 0; i < 150000; i += 1) lines.push(`2026-12-08T09:00:00 note ${i}`);
  lines.push('2026-12-08T13:20:00 late one', '2026-12-08T13:20:00 late two');
  writeFileSync(join(d, 'runner.txt'), `${lines.join('\n')}\n`);
  const v = loadKitRun({ dir: d, folder, now, alive: false });
  const sys = v.feed.filter((e) => e.kind === 'system').map((e) => e.text);
  assert.deepEqual(sys.slice(0, 2), ['late two', 'late one']);
});
