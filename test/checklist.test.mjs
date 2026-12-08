import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cells } from '../src/table.mjs';
import { parseChecklist } from '../src/checklist.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('parseChecklist reads sections, rows, roots and baseline columns', () => {
  const c = parseChecklist(read('fixtures/checklist.md'));
  assert.deepEqual(c.sections.map((s) => s.letter), ['A', 'B', 'Y']);
  assert.deepEqual(c.ids, ['A1', 'A2', 'B1', 'Y1']);
  assert.deepEqual(c.roots, ['A1']);
  assert.deepEqual(c.baselineNames, ['Claude', 'Codex']);
  assert.deepEqual(c.rows.get('B1').needs, ['A2', 'A1']);
  assert.equal(c.rows.get('A2').step, 'Install with a | b.');
  assert.equal(c.rows.get('A2').passWhen, 'The installer finishes.');
  assert.equal(c.rows.get('A2').section, 'A');
  assert.equal(c.rows.get('B1').baseline.Claude, 'FAIL: x | y');
  assert.equal(c.rows.get('A1').root, true);
  assert.equal(c.rows.get('A2').root, false);
});

test('a ## heading that is not a section ends the section', () => {
  assert.equal(parseChecklist(read('fixtures/checklist.md')).rows.has('Z9'), false);
});

test('cells keeps an escaped pipe inside its cell', () => {
  assert.deepEqual(cells('| A1 | a \\| b | c |'), ['A1', 'a \\| b', 'c']);
});

test('baseline names come from a section table with a Needs column', () => {
  const md = '| ID | Step |\n|---|---|\n\n## A. X\n\n| ID | Step | Pass when | Needs | Claude |\n|--|--|--|--|--|\n| A1 | s | p | | PASS |\n';
  const c = parseChecklist(md);
  assert.deepEqual(c.baselineNames, ['Claude']);
  assert.deepEqual(c.rows.get('A1').baseline, { Claude: 'PASS' });
});

test('a Goal column is read as the step, word for word', () => {
  const c = parseChecklist(read('fixtures/checklist.md'));
  assert.equal(c.rows.get('Y1').step, '"Make a dataset from my own query."');
  assert.deepEqual(c.rows.get('Y1').needs, ['A1']);
});
