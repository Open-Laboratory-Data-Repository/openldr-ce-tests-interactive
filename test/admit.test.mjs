import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { admit } from '../src/admit.mjs';
import { buildResults, setStoppedAt } from '../src/results.mjs';
import { parseChecklist } from '../src/checklist.mjs';
import { tmp } from './helpers.mjs';

const checklist = '## A. One\n\n| ID | Step | Pass when | Needs | Claude |\n|--|--|--|--|--|\n'
  + '| A1 | **root** x | y | | PASS |\n| A2 | x | y | A1 | PASS |\n| A3 | x | y | | PASS |\n';
const now = new Date(2026, 11, 8, 14, 0, 0);
const idle = () => null;

function runDir({ state = 'running', open = { attempt: 'A-1', section: 'A', rows: ['A1', 'A2', 'A3'] }, environment, results } = {}) {
  const dir = tmp();
  writeFileSync(join(dir, 'checklist.md'), checklist);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ run: { environment } }));
  writeFileSync(join(dir, 'results.md'), results ?? buildResults(parseChecklist(checklist)));
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ state, open }));
  return dir;
}
const score = (md, id, s) => md.replace(`| ${id} | | | | |`, `| ${id} | | ${s} | CLI | n |`);
const log = (dir) => (existsSync(join(dir, 'progress.log')) ? readFileSync(join(dir, 'progress.log'), 'utf8') : '');
const records = (dir, attempt = 'A-1') => readFileSync(join(dir, 'admits', `${attempt}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('admit writes START and says yes when the kit is idle', () => {
  const dir = runDir({ environment: { lock: { folders: [], ports: [] } } });
  assert.deepEqual(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now }), { ok: true });
  assert.equal(log(dir), '2026-12-08T14:00:00 START A1\n');
  assert.deepEqual(records(dir).map((r) => [r.row, r.ok]), [['A1', true]]);
});

test('admit refuses with the reason while the kit is busy, and writes no START', () => {
  const dir = runDir({ environment: { lock: { folders: [], ports: [] } } });
  const r = admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: () => 'a kit runner process is alive', now });
  assert.equal(r.ok, false);
  assert.match(r.reason, /kit run is going: a kit runner process is alive/);
  assert.equal(log(dir), '');
  assert.equal(records(dir)[0].ok, false);
});

test('admit for a checklist with no environment never looks at the kit', () => {
  const dir = runDir();
  let asked = false;
  assert.equal(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: () => { asked = true; return 'busy'; }, now }).ok, true);
  assert.equal(asked, false);
});

test('admit refuses a row outside the section\'s rows to do, or not the next eligible one', () => {
  const dir = runDir();
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: 'B1', kitBusy: idle, now }).reason, /B1 is not the next row: A1 is/);
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now }).reason, /A2 is not the next row: A1 is/);
});

test('a row-order refusal at the start of a section names the next row as not admitted yet', () => {
  const dir = runDir();
  const r = admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now });
  assert.equal(r.ok, false);
  assert.deepEqual(r.next, { row: 'A1', admitted: false });
});

test('a row-order refusal names an admitted row that still needs its score and END', () => {
  const dir = runDir();
  assert.equal(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now }).ok, true);
  const unscored = admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now });
  assert.deepEqual(unscored.next, { row: 'A1', admitted: true });
  writeFileSync(join(dir, 'results.md'), score(buildResults(parseChecklist(checklist)), 'A1', 'PASS'));
  const noEnd = admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now });
  assert.match(noEnd.reason, /A1 has no END yet/);
  assert.deepEqual(noEnd.next, { row: 'A1', admitted: true });
});

test('a broken line in the open rows names the rows to fix', () => {
  const dir = runDir();
  const md = score(buildResults(parseChecklist(checklist)), 'A1', 'PASS').replace('| A1 | | PASS | CLI | n |', '| A1 | | PASS | CLI | n');
  writeFileSync(join(dir, 'results.md'), md);
  const r = admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now });
  assert.equal(r.ok, false);
  assert.match(r.reason, /^the results are broken: A1: line not finished$/);
  assert.deepEqual(r.fix, { lines: ['A1'], scores: [] });
  assert.equal(r.next, undefined);
});

test('an unknown score in the open rows is named as a score to rewrite, not a line to fix', () => {
  const dir = runDir();
  writeFileSync(join(dir, 'results.md'), score(buildResults(parseChecklist(checklist)), 'A1', 'MAYBE'));
  const r = admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now });
  assert.equal(r.ok, false);
  assert.match(r.reason, /^the results are broken: A1: unknown score$/);
  assert.deepEqual(r.fix, { lines: [], scores: ['A1'] });
});

test('other refusals name no next row', () => {
  assert.equal(admit({ runDir: runDir({ state: 'paused' }), attempt: 'A-1', row: 'A1', kitBusy: idle, now }).next, undefined);
  assert.equal(admit({ runDir: runDir({ state: 'paused' }), attempt: 'A-1', row: 'A1', kitBusy: idle, now }).fix, undefined);
});

test('the next eligible row skips rows that already have a valid score', () => {
  const dir = runDir();
  writeFileSync(join(dir, 'results.md'), score(buildResults(parseChecklist(checklist)), 'A1', 'PASS'));
  assert.equal(admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now }).ok, true);
});

test('admit refuses for an attempt that is not the open one', () => {
  const dir = runDir();
  assert.match(admit({ runDir: dir, attempt: 'A-0', row: 'A1', kitBusy: idle, now }).reason, /attempt A-0 is not the open one/);
  assert.match(admit({ runDir: runDir({ open: null }), attempt: 'A-1', row: 'A1', kitBusy: idle, now }).reason, /no attempt is open/);
});

test('admit refuses while the run is paused or stopped', () => {
  for (const state of ['paused', 'stopped']) {
    assert.match(admit({ runDir: runDir({ state }), attempt: 'A-1', row: 'A1', kitBusy: idle, now }).reason, new RegExp(`run is ${state}`));
  }
});

test('admit refuses the next row at once after a root FAIL is written, before any watch poll', () => {
  const dir = runDir();
  writeFileSync(join(dir, 'results.md'), score(buildResults(parseChecklist(checklist)), 'A1', 'FAIL: no docker'));
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now }).reason, /root row A1 scored FAIL or BUG/);
});

test('admit refuses after Stopped at is filled', () => {
  const dir = runDir({ results: setStoppedAt(buildResults(parseChecklist(checklist)), 'preflight: x') });
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now }).reason, /Stopped at is filled/);
});

test('a repeated admit for the same row and attempt says yes and writes no second START', () => {
  const dir = runDir();
  admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now });
  assert.deepEqual(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now }), { ok: true });
  assert.equal(log(dir).match(/START A1/g).length, 1);
});

test('admit never writes run.json', () => {
  const dir = runDir();
  const before = readFileSync(join(dir, 'run.json'), 'utf8');
  const mtime = statSync(join(dir, 'run.json')).mtimeMs;
  admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now });
  admit({ runDir: dir, attempt: 'A-1', row: 'A3', kitBusy: idle, now });
  assert.equal(readFileSync(join(dir, 'run.json'), 'utf8'), before);
  assert.equal(statSync(join(dir, 'run.json')).mtimeMs, mtime);
});

test('a row name that is not a row ID is refused before anything is written', () => {
  const dir = runDir();
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: '../x', kitBusy: idle, now }).reason, /not a row ID/);
  assert.match(admit({ runDir: dir, attempt: '../x', row: 'A1', kitBusy: idle, now }).reason, /not an attempt/);
  assert.equal(existsSync(join(dir, 'admits')), false);
});

const appendLog = (dir, text) => writeFileSync(join(dir, 'progress.log'), log(dir) + text);

test('admit refuses unless the run is running', () => {
  for (const state of ['finished', 'failed', 'starting']) {
    assert.match(admit({ runDir: runDir({ state }), attempt: 'A-1', row: 'A1', kitBusy: idle, now }).reason, new RegExp(`run is ${state}`));
  }
});

test('admit refuses an open attempt that does not match its section or the checklist', () => {
  const other = runDir({ open: { attempt: 'B-1', section: 'A', rows: ['A1'] } });
  assert.match(admit({ runDir: other, attempt: 'B-1', row: 'A1', kitBusy: idle, now }).reason, /open attempt does not match/);
  const stray = runDir({ open: { attempt: 'A-1', section: 'A', rows: ['A1', 'Z9'] } });
  assert.match(admit({ runDir: stray, attempt: 'A-1', row: 'A1', kitBusy: idle, now }).reason, /open attempt does not match/);
});

test('a row admitted in this attempt needs its END before the next is admitted, even with a saved PASS', () => {
  const dir = runDir();
  admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now });
  writeFileSync(join(dir, 'results.md'), score(buildResults(parseChecklist(checklist)), 'A1', 'PASS'));
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now }).reason, /A1 has no END yet/);
  appendLog(dir, '2026-12-08T14:05:00 END A1 PASS\n');
  assert.equal(admit({ runDir: dir, attempt: 'A-1', row: 'A2', kitBusy: idle, now }).ok, true);
});

test('a score with no END from an earlier attempt counts once that attempt is over', () => {
  const dir = runDir({ open: { attempt: 'A-2', section: 'A', rows: ['A1', 'A2', 'A3'] } });
  writeFileSync(join(dir, 'results.md'), score(buildResults(parseChecklist(checklist)), 'A1', 'PASS'));
  appendLog(dir, '2026-12-08T13:00:00 START A1\n');
  assert.equal(admit({ runDir: dir, attempt: 'A-2', row: 'A2', kitBusy: idle, now }).ok, true);
});

test('broken result lines in the attempt are refused, not run', () => {
  const dir = runDir();
  const md = buildResults(parseChecklist(checklist));
  writeFileSync(join(dir, 'results.md'), md.replace('| A2 | | | | |', '| A2 | | | | |\n| A2 | | | | |'));
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now }).reason, /results are broken: A2: 2 lines/);
  writeFileSync(join(dir, 'results.md'), score(md, 'A1', 'MAYBE'));
  assert.match(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now }).reason, /A1: unknown score/);
});

test('a yes on record whose START never reached the log gets exactly one START on retry', () => {
  const dir = runDir();
  mkdirSync(join(dir, 'admits'));
  writeFileSync(join(dir, 'admits', 'A-1.jsonl'), `${JSON.stringify({ row: 'A1', ok: true, t: now.toISOString(), logAt: 0 })}\n`);
  assert.deepEqual(admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now }), { ok: true });
  assert.equal(log(dir), '2026-12-08T14:00:00 START A1\n');
  admit({ runDir: dir, attempt: 'A-1', row: 'A1', kitBusy: idle, now });
  assert.equal(log(dir).match(/START A1/g).length, 1);
});
