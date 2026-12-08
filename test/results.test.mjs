import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreKind, readScores, problems, whereRunIs, secretPatterns } from '../src/results.mjs';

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
