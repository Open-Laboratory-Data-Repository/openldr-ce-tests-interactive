import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  scoreKind, readScores, problems, whereRunIs, secretPatterns,
  buildResults, stripChecklist, unscoredIds, rootStop, stoppedAt, setStoppedAt, secretLines, restoreLostRows,
} from '../src/results.mjs';
import { parseChecklist } from '../src/checklist.mjs';

const real = readFileSync(new URL('../checklists/openldr-ce/checklist.md', import.meta.url), 'utf8');

// Ported from openldr_ce docs/testing/cli-run/results.test.mjs at cc5160760.
const head = '| ID | Dec 4 Claude | CLI run | Via | Note |\n|----|----|----|----|----|\n';
const row = (id, score = '', via = '', note = '') => `| ${id} | PASS | ${score} | ${via} | ${note} |\n`;

test('scores in backticks, bold or another case still count', () => {
  assert.equal(scoreKind('`FAIL: x`'), 'fail');
  assert.equal(scoreKind('**PASS**'), 'pass');
  assert.equal(scoreKind('Pass'), 'pass');
  assert.equal(scoreKind('`BUG: y`'), 'bug');
  assert.equal(scoreKind('BLOCKED by A2 (z)'), 'blocked');
  assert.equal(scoreKind('done'), 'unknown');
  assert.equal(scoreKind(''), 'empty');
  assert.equal(scoreKind('PASSED'), 'unknown');
});

test('GIVEN is a known score', () => assert.equal(scoreKind('GIVEN'), 'given'));

test('a damaged table leaves the damaged rows out', () => {
  const scores = readScores(head + row('A1', 'PASS', 'MCP') + '| A3 | PASS | PASS |\n');
  assert.equal(scores.get('A1').via, 'MCP');
  assert.equal(scores.has('A2'), false);
  assert.equal(scores.has('A3'), false);
});

test('a note with an escaped pipe reads as one row, shown plain', () => {
  const s = readScores(head + row('A5', 'PASS', 'MCP', 'used a \\| b'));
  assert.equal(s.get('A5').score, 'PASS');
  assert.equal(s.get('A5').note, 'used a | b');
});

test('problems reports unknown scores, broken rows, duplicates and gone rows', () => {
  const md = head + row('A1', 'OOPS') + '| A2 | | PASS | MCP | x | extra |\n' + row('A3', 'FAIL: x') + row('A3', 'PASS')
    + row('A5', 'PASS', 'MCP', 'used a \\| b') + row('Z9', 'PASS');
  assert.deepEqual(problems(md, ['A1', 'A2', 'A3', 'A4', 'A5']),
    ['A1: unknown score', 'A2: 6 cells, expected 5', 'A3: 2 lines', 'A4: no line', 'Z9: not a checklist row']);
});

test('a torn last line is a problem, not a crash', () => {
  const md = '| A1 | | PASS | MCP | ok |\n| A2 | | PA';
  assert.deepEqual(problems(md, ['A1', 'A2']), ['A2: line not finished']);
  assert.equal(readScores(md).get('A1').score, 'PASS');
});

test('whereRunIs reads the block', () => {
  const md = '## Where a run is\n\n| | Value |\n|---|---|\n| Model (exact ID) | claude-sonnet-5-5 |\n| Stopped at (if stopped) | preflight: v0.1.22 not published |\n| Last row done | |\n';
  const w = whereRunIs(md);
  assert.equal(w['Model (exact ID)'], 'claude-sonnet-5-5');
  assert.equal(w['Stopped at (if stopped)'], 'preflight: v0.1.22 not published');
  assert.equal(w['Last row done'], '');
});

test('the secret patterns are the kit\'s three', () => {
  assert.equal(secretPatterns.length, 3);
  assert.ok(secretPatterns.every((p) => p instanceof RegExp));
});

test('a five-cell line without its closing pipe is not a score', () => {
  const md = head + row('A1', 'PASS', 'MCP') + '| A2 | | PASS | MCP | note';
  assert.equal(readScores(md).has('A2'), false);
  assert.deepEqual(problems(md, ['A1', 'A2']), ['A2: line not finished']);
});

test('a row written twice gives no score', () => {
  const md = head + row('A3', 'FAIL: x') + row('A3', 'PASS') + row('A4', 'PASS');
  assert.equal(readScores(md).has('A3'), false);
  assert.equal(readScores(md).get('A4').score, 'PASS');
});

test('whereRunIs reads only its own block', () => {
  const md = '| Stopped at (if stopped) | fake |\n\n## Where a run is\n\n| Model (exact ID) | m |\n\n## A. X\n\n| Stopped at (if stopped) | also fake |\n';
  assert.deepEqual(whereRunIs(md), { 'Model (exact ID)': 'm' });
  assert.deepEqual(whereRunIs('| Model (exact ID) | m |\n'), {});
});

// Task 1 (stage 2a): the rest of the kit's results rules, ported with their tests.

test('buildResults gives every row an empty score', () => {
  const c = parseChecklist(real);
  const md = buildResults(c);
  const scores = readScores(md);
  assert.equal(scores.size, 197);
  for (const id of c.ids) assert.equal(scores.get(id).score, '');
  assert.match(md, /Where a run is/);
  assert.deepEqual(problems(md, c.ids), []);
});

test('buildResults writes the kit\'s layout byte for byte', () => {
  const c = parseChecklist('## A. One\n\n| ID | Step | Pass when | Needs | Claude |\n|--|--|--|--|--|\n| A1 | x | y | | PASS |\n');
  assert.equal(buildResults(c), [
    '# Checklist run through the CLI', '', '## Where a run is', '', '| | Value |', '|---|---|',
    '| Model (exact ID) | |', '| Started (date, time) | |', '| Releases | |', '| Install kind and settings | |',
    '| Preflight | |', '| Last row done | |', '| Stopped at (if stopped) | |', '| Total score | |',
    '| PASS / FAIL / BUG / BLOCKED counts | |', '',
    '## A. One', '', '| ID | Dec 4 Claude | CLI run | Via | Note |', '|----|--------------|---------|-----|------|',
    '| A1 | | | | |', '',
  ].join('\n'));
});

test('the results file carries no baseline notes', () => {
  assert.doesNotMatch(buildResults(parseChecklist(real)), /Add field|Laboratory\.tsx/);
});

test('stripChecklist removes the Claude and Codex columns everywhere', () => {
  const stripped = stripChecklist(real);
  assert.doesNotMatch(stripped, /\| Claude \||\| Codex \|/);
  assert.doesNotMatch(stripped, /Laboratory\.tsx|Add field/);
  assert.match(stripped, /^\| A1 \| Prepare the host .*\| Docker runs; .*\| \|$/m);
  const c = parseChecklist(stripped);
  assert.equal(c.ids.length, 197);
  assert.deepEqual(c.roots, ['A1', 'A2', 'A3', 'A4', 'A5']);
});

test('stripChecklist leaves tables without baseline columns as they are', () => {
  const part = (md) => md.slice(md.indexOf('## Scores'), md.indexOf('## Before each run'));
  assert.equal(part(stripChecklist(real)), part(real));
});

test('stripChecklist drops the pointer to the earlier goal audit', () => {
  const stripped = stripChecklist(real);
  assert.doesNotMatch(stripped, /goal-audit/);
  assert.match(stripped, /Missing features are what these rows are for/);
});

test('stripChecklist takes the baseline column names it is given', () => {
  const md = '| ID | Step | Mine |\n|--|--|--|\n| A1 | x | old note |\n';
  assert.equal(stripChecklist(md, ['Mine']), '| ID | Step |\n| -- | -- |\n| A1 | x |\n');
  assert.equal(stripChecklist(md), md);
});

test('unscoredIds lists only gaps', () => {
  const md = head + row('C5') + row('C6', 'PASS') + row('C8');
  assert.deepEqual(unscoredIds(md, ['C5', 'C6', 'C7', 'C8']), ['C5', 'C8']);
});

test('a row with an END line but an empty score is still to do', () => {
  assert.deepEqual(unscoredIds(head + row('A1') + row('A2', 'PASS', 'CLI', 'ok'), ['A1', 'A2']), ['A1']);
});

test('GIVEN is a known score that counts as done', () => {
  assert.deepEqual(unscoredIds(head + row('A1', 'GIVEN', '', 'from an earlier run'), ['A1']), []);
  assert.deepEqual(problems(head + row('A1', 'GIVEN', '', 'x'), ['A1']), []);
});

test('rootStop names a root row scored FAIL or BUG', () => {
  const roots = ['A1', 'A2', 'A3', 'A4', 'A5'];
  const ok = ['A1', 'A2', 'A4', 'A5'].map((id) => row(id, 'PASS')).join('');
  assert.equal(rootStop(head + ok + row('A3', 'BUG: x'), roots), 'A3');
  assert.equal(rootStop(head + ok + row('A3', 'PASS') + row('C1', 'FAIL: x'), roots), null);
  assert.equal(rootStop(head + row('A1', '`FAIL: x`'), roots), 'A1');
});

test('stoppedAt reads the Stopped at line of the Where a run is block', () => {
  const md = setStoppedAt(buildResults(parseChecklist(real)), 'preflight: v0.1.22 not published');
  assert.equal(stoppedAt(md), 'preflight: v0.1.22 not published');
  assert.equal(stoppedAt(buildResults(parseChecklist(real))), '');
});

test('a Stopped at line inside a section table is not the run\'s', () => {
  const md = buildResults(parseChecklist(real)) + '\n| Stopped at (if stopped) | fake |\n';
  assert.equal(stoppedAt(md), '');
});

test('setStoppedAt fills the Stopped at line and keeps the rest', () => {
  const before = buildResults(parseChecklist(real));
  const out = setStoppedAt(before, 'operator stop');
  assert.equal(stoppedAt(out), 'operator stop');
  assert.equal(out.split('\n').length, before.split('\n').length);
  assert.equal(out.replace('| Stopped at (if stopped) | operator stop |', '| Stopped at (if stopped) | |'), before);
});

test('a | in the Stopped at text is escaped', () => {
  const out = setStoppedAt(buildResults(parseChecklist(real)), 'a | b');
  assert.match(out, /\| Stopped at \(if stopped\) \| a \\\| b \|/);
  assert.equal(stoppedAt(out), 'a | b');
});

test('secretLines flags lines that look like a password or key', () => {
  assert.deepEqual(secretLines(head + row('C1', 'PASS', 'MCP', 'temporary password was bP5mJZQf4UqZvkeS')), [3]);
  assert.deepEqual(secretLines('ok\nthe password is Hunter2!pass\n'), [2]);
  assert.deepEqual(secretLines('key sk-ant-abc_def-ghijklmnop1 used\n'), [1]);
  assert.deepEqual(secretLines(head + row('C1', 'PASS', 'MCP', 'the temporary password was shown once')), []);
  assert.deepEqual(secretLines('| Model (exact ID) | claude-sonnet-5-5 |\nfixtures at 68efeed28\n'), []);
});

test('a data cell named like a baseline column does not move the stripped columns', () => {
  const md = '| ID | Step | Claude | Codex |\n|--|--|--|--|\n| A1 | Claude | PASS (old note 1) | PASS (old note 2) |\n| A2 | x | FAIL (old note 3) | PASS (old note 4) |\n';
  const out = stripChecklist(md);
  assert.equal(out, '| ID | Step |\n| -- | -- |\n| A1 | Claude |\n| A2 | x |\n');
  assert.doesNotMatch(out, /old note/);
});

test('a checklist row that mentions a goal audit stays', () => {
  const md = '| ID | Step | Claude |\n|--|--|--|\n| A1 | read goal-audit-x.md | PASS |\n\nThey come from the goal audit of 2026-12-04 (`docs/testing/goal-audit-2026-12-04.md`).\n';
  assert.equal(stripChecklist(md), '| ID | Step |\n| -- | -- |\n| A1 | read goal-audit-x.md |\n\n');
});

// 2026-12-11: an agent scored M1 with sed 's@^\\| Last row done \\|.*@...@'. GNU sed reads \\| as "or",
// so every one of 337 lines became "| Last row done | M1 |" and the run stopped with every row lost.
const mini = parseChecklist('# M\n\n## A. A\n\n| ID | Step |\n|--|--|\n| A1 | a |\n| A2 | b |\n\n## B. B\n\n| ID | Step |\n|--|--|\n| B1 | c |\n');
const fill = (md, id, line) => md.replace(new RegExp(`^\\| ${id} \\|.*$`, 'm'), line);

test('a file whose row lines were all replaced is rebuilt from the last good copy', () => {
  let good = buildResults(mini);
  good = fill(good, 'A1', '| A1 | | PASS | CLI | one |');
  good = fill(good, 'A2', '| A2 | | PASS | CLI | two |');
  const wrecked = good.split('\n').map(() => '| Last row done | B1 |').join('\n');
  const r = restoreLostRows(wrecked, good, mini.ids);
  assert.deepEqual(r.restored, ['A1', 'A2', 'B1']);
  assert.equal(r.md, good);
  assert.deepEqual(problems(r.md, mini.ids), []);
});

test('a valid line the agent wrote since the good copy is kept; only lost rows come back', () => {
  const good = fill(buildResults(mini), 'A1', '| A1 | | PASS | CLI | one |');
  const now = fill(good, 'B1', '| B1 | | FAIL: x | CLI | new |').replace(/^\| A1 \|.*\n/m, '');
  const r = restoreLostRows(now, good, mini.ids);
  assert.deepEqual(r.restored, ['A1']);
  assert.deepEqual([...readScores(r.md)].filter(([, s]) => s.score).map(([id, s]) => [id, s.score]), [['A1', 'PASS'], ['B1', 'FAIL: x']]);
});

test('a row written twice is put back to its one good line', () => {
  const good = fill(buildResults(mini), 'A1', '| A1 | | PASS | CLI | one |');
  const now = good.replace(/^(\| A1 \|.*)$/m, '$1\n| A1 | | BUG | CLI | dup |');
  const r = restoreLostRows(now, good, mini.ids);
  assert.deepEqual(r.restored, ['A1']);
  assert.equal(readScores(r.md).get('A1').score, 'PASS');
});

test('an unfinished or bad line is the agent\'s to fix, so nothing is restored for it', () => {
  const good = buildResults(mini);
  assert.equal(restoreLostRows(fill(good, 'A1', '| A1 | | PASS | CLI | half'), good, mini.ids), null);
  assert.equal(restoreLostRows(fill(good, 'A1', '| A1 | | MAYBE | CLI | x |'), good, mini.ids), null);
  assert.equal(restoreLostRows(good, good, mini.ids), null);
});

test('the Where block keeps its current values when the rows are restored', () => {
  const good = buildResults(mini);
  const now = good.replace('| Last row done | |', '| Last row done | A2 |').replace(/^\| B1 \|.*\n/m, '');
  const r = restoreLostRows(now, good, mini.ids);
  assert.equal(whereRunIs(r.md)['Last row done'], 'A2');
});

// A row's score written by a program (the local tester), not by an agent's edit.
import { setRowScore, setWhere } from '../src/results.mjs';

test('setRowScore fills the score, Via and Note of one row', () => {
  const md = head + row('A1') + row('A2');
  const out = setRowScore(md, 'A2', { score: 'PASS', via: 'CLI', note: 'ok' });
  assert.deepEqual(readScores(out).get('A2'), { score: 'PASS', via: 'CLI', note: 'ok' });
  assert.equal(readScores(out).get('A1').score, '');
  assert.match(out, /\| A2 \| PASS \| PASS \| CLI \| ok \|/);
});

test('setRowScore escapes a pipe and flattens a newline', () => {
  const out = setRowScore(head + row('A1'), 'A1', { score: 'BUG: saw a|b', via: 'shell', note: 'line one\nline two' });
  assert.deepEqual(problems(out, ['A1']), []);
  assert.equal(readScores(out).get('A1').score, 'BUG: saw a|b');
  assert.equal(readScores(out).get('A1').note, 'line one line two');
});

test('setRowScore keeps Via and Note when they are not given', () => {
  const out = setRowScore(head + row('A1', '', 'browser', 'earlier'), 'A1', { score: 'FAIL: x' });
  assert.deepEqual(readScores(out).get('A1'), { score: 'FAIL: x', via: 'browser', note: 'earlier' });
});

test('setRowScore refuses a row that is missing or doubled', () => {
  assert.throws(() => setRowScore(head + row('A1'), 'A9', { score: 'PASS' }), /A9/);
  assert.throws(() => setRowScore(head + row('A1') + row('A1'), 'A1', { score: 'PASS' }), /A1/);
});

test('setWhere fills one value of the Where a run is block', () => {
  const md = buildResults(parseChecklist(real));
  const out = setWhere(md, 'Preflight', 'ok | fine\nnext');
  assert.equal(whereRunIs(out).Preflight, 'ok | fine next');
  assert.equal(whereRunIs(out)['Last row done'], '');
  assert.throws(() => setWhere(md, 'No such line', 'x'), /No such line/);
});
