import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createBook } from '../tools/local-agent/book.mjs';
import { buildResults, readScores, whereRunIs, problems, stoppedAt } from '../src/results.mjs';
import { parseChecklist } from '../src/checklist.mjs';
import { parseProgress } from '../src/progress.mjs';
import { tmp } from './helpers.mjs';

const checklist = parseChecklist(readFileSync(new URL('../checklists/smoke/checklist.md', import.meta.url), 'utf8'));

function runDir() {
  const dir = tmp();
  writeFileSync(join(dir, 'results.md'), buildResults(checklist));
  writeFileSync(join(dir, 'progress.log'), '');
  mkdirSync(join(dir, 'evidence'));
  return dir;
}
const at = (s) => () => new Date(2026, 11, 12, 10, 0, s);

test('end writes the score to results.md and an END line the log reader accepts', () => {
  const dir = runDir();
  const book = createBook({ runDir: dir, now: at(5) });
  book.start('A1');
  book.end('A1', 'PASS', { via: 'shell', note: 'the file holds 2026-12-12' });
  const md = readFileSync(join(dir, 'results.md'), 'utf8');
  assert.deepEqual(readScores(md).get('A1'), { score: 'PASS', via: 'shell', note: 'the file holds 2026-12-12' });
  assert.deepEqual(problems(md, checklist.ids), []);
  const log = readFileSync(join(dir, 'progress.log'), 'utf8');
  assert.equal(log, '2026-12-12T10:00:05 START A1\n2026-12-12T10:00:05 END A1 PASS\n');
  assert.equal(parseProgress(log).rows.get('A1').verdict, 'PASS');
});

test('a score with a pipe and a newline keeps the table and the log whole', () => {
  const dir = runDir();
  const book = createBook({ runDir: dir, now: at(1) });
  book.start('A2');
  book.end('A2', 'BUG: saw a|b\nand more', { via: 'shell', note: 'one\ntwo | three' });
  const md = readFileSync(join(dir, 'results.md'), 'utf8');
  assert.deepEqual(problems(md, checklist.ids), []);
  assert.equal(readScores(md).get('A2').score, 'BUG: saw a|b and more');
  assert.equal(readScores(md).get('A2').note, 'one two | three');
  const parsed = parseProgress(readFileSync(join(dir, 'progress.log'), 'utf8'));
  assert.equal(parsed.rows.get('A2').verdict, 'BUG: saw a|b and more');
  assert.equal(parsed.lines.filter((l) => l.type === 'OTHER').length, 0);
});

test('start, wait and end are three lines in order', () => {
  const dir = runDir();
  let s = 0;
  const book = createBook({ runDir: dir, now: () => new Date(2026, 11, 12, 10, 0, s++) });
  book.start('A1');
  book.wait('A1', 'the install (docker ps)');
  book.end('A1', 'FAIL: it never came up', {});
  const types = parseProgress(readFileSync(join(dir, 'progress.log'), 'utf8')).lines.map((l) => `${l.type} ${l.row}`);
  assert.deepEqual(types, ['START A1', 'WAIT A1', 'END A1']);
});

test('where fills one value and leaves the others', () => {
  const dir = runDir();
  const book = createBook({ runDir: dir });
  book.where('Preflight', 'docker is up | ports free');
  book.where('Last row done', 'A1');
  const where = whereRunIs(readFileSync(join(dir, 'results.md'), 'utf8'));
  assert.equal(where.Preflight, 'docker is up | ports free');
  assert.equal(where['Last row done'], 'A1');
  assert.equal(where['Total score'], '');
});

test('stoppedAt fills the line the runner reads', () => {
  const dir = runDir();
  createBook({ runDir: dir }).stoppedAt('A1 FAIL: no docker');
  assert.equal(stoppedAt(readFileSync(join(dir, 'results.md'), 'utf8')), 'A1 FAIL: no docker');
});

test('scored lists only rows that have a score', () => {
  const dir = runDir();
  const book = createBook({ runDir: dir });
  book.end('A1', 'PASS', {});
  assert.deepEqual([...book.scored().keys()], ['A1']);
});

test('evidence writes the file under evidence and returns its name', () => {
  const dir = runDir();
  const name = createBook({ runDir: dir }).evidence('A1', 'steps.md', '# steps\n');
  assert.equal(name, 'A1-steps.md');
  assert.equal(readFileSync(join(dir, 'evidence', 'A1-steps.md'), 'utf8'), '# steps\n');
});

test('runEnd writes the total', () => {
  const dir = runDir();
  createBook({ runDir: dir, now: at(9) }).runEnd(2);
  assert.equal(parseProgress(readFileSync(join(dir, 'progress.log'), 'utf8')).runEnd, '2');
});

test('no temporary file is left beside results.md', () => {
  const dir = runDir();
  createBook({ runDir: dir }).end('A1', 'PASS', {});
  assert.deepEqual(readdirSync(dir).sort(), ['evidence', 'progress.log', 'results.md']);
  assert.equal(existsSync(join(dir, 'results.md')), true);
});
