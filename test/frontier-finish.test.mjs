import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync, renameSync, symlinkSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { admit } from '../src/admit.mjs';
import { appendRequest, writeMark } from '../src/control.mjs';
import { createRunFolder } from '../src/run-folder.mjs';
import { loadChecklistFolder, parseChecklist } from '../src/checklist.mjs';
import { buildResults, readScores, setRowScore, setStoppedAt, whereRunIs } from '../src/results.mjs';
import { tmp } from './helpers.mjs';

const execFile = promisify(execFileCallback);
const bin = fileURLToPath(new URL('../bin/ti.mjs', import.meta.url));
const checklist = readFileSync(new URL('../checklists/smoke/checklist.md', import.meta.url), 'utf8');
const now = new Date(2026, 11, 15, 10, 1, 0);

function fixture({ agent = 'codex', state = 'running', attempt = 'A-1' } = {}) {
  const dir = tmp();
  const open = { section: 'A', rows: ['A1', 'A2', 'A3'], attempt };
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  const write = (name, text) => writeFileSync(join(dir, name), text);
  const env = { ...process.env, TI_RUN: dir, TI_ATTEMPT: attempt };
  write('checklist.md', checklist);
  write('settings.json', '{}');
  write('run.json', JSON.stringify({ agent, state, open }));
  write('results.md', buildResults(parseChecklist(checklist)));
  const start = (row = 'A1') => admit({ runDir: dir, attempt, row, kitBusy: () => null, now });
  const finish = (row = 'A1', score = 'PASS', via = 'CLI+browser', note = 'Displayed 7 | orders.', overrides = {}) =>
    spawnSync(process.execPath, [bin, 'finish', row, score, via, note], { env: { ...env, ...overrides }, encoding: 'utf8' });
  return { dir, attempt, finish, env, read, write, start };
}

test('frontier finish writes one score and Last row done before adding one END', () => {
  const f = fixture();
  assert.equal(f.start().ok, true);
  const record = f.read('run.json');
  const r = f.finish();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /finished A1/);
  const results = f.read('results.md');
  assert.deepEqual(readScores(results).get('A1'), { score: 'PASS', via: 'CLI+browser', note: 'Displayed 7 | orders.' });
  assert.equal(whereRunIs(results)['Last row done'], 'A1');
  assert.equal(readScores(results).get('A2').score, '');
  assert.match(f.read('progress.log'), /START A1\n\S+ END A1 PASS\n$/);
  assert.equal(f.read('run.json'), record);
  assert.equal(f.start('A2').ok, true);
});

test('frontier finish is limited to the active attempt and Claude or Codex', () => {
  const f = fixture();
  f.start();
  assert.match(f.finish(undefined, undefined, undefined, undefined, { TI_ATTEMPT: '' }).stdout, /only inside a run/);
  assert.match(f.finish(undefined, undefined, undefined, undefined, { TI_ATTEMPT: 'A-2' }).stdout, /not the open/);
  assert.match(f.finish('B1').stdout, /open attempt|section/);
  const local = fixture({ agent: 'local' });
  local.start();
  assert.match(local.finish().stdout, /Claude or Codex/);
  const paused = fixture();
  paused.start();
  paused.write('run.json', JSON.stringify({ ...JSON.parse(paused.read('run.json')), state: 'paused' }));
  assert.match(paused.finish().stdout, /paused/);
});

test('finish requires the row to have both a current admission and its START', () => {
  const f = fixture();
  f.write('progress.log', '2026-12-15T08:01:00 START A1\n');
  assert.match(f.finish().stdout, /admit/i);
  f.start();
  assert.match(f.finish('A2').stdout, /admit|next/i);
  f.write('progress.log', '2026-12-15T08:01:00 START A1\n');
  assert.match(f.finish().stdout, /START/);
});

test('finish rejects rows already ended, scored, skipped, or stopped', () => {
  const ended = fixture();
  ended.start();
  appendFileSync(join(ended.dir, 'progress.log'), '2026-12-15T10:02:00 END A1 PASS\n');
  assert.match(ended.finish().stdout, /already ended/);
  const scored = fixture();
  scored.start();
  scored.write('results.md', setRowScore(scored.read('results.md'), 'A1', { score: 'PASS' }));
  assert.match(scored.finish().stdout, /already scored/);
  const skipped = fixture();
  skipped.start();
  writeMark(skipped.dir, { requestId: 'skip', kind: 'skip', row: 'A1', attempt: skipped.attempt });
  assert.match(skipped.finish().stdout, /skipped/);
  const stopped = fixture();
  stopped.start();
  stopped.write('results.md', setStoppedAt(stopped.read('results.md'), 'operator stopped'));
  assert.match(stopped.finish().stdout, /Stopped at/);
  const stopping = fixture();
  stopping.start();
  appendRequest(stopping.dir, { kind: 'stop', attempt: stopping.attempt, row: 'A1' }, { who: 'operator' });
  assert.match(stopping.finish().stdout, /stop requested|asked to stop/i);
  for (const run of [ended, scored, skipped, stopped, stopping]) {
    assert.equal((run.read('progress.log').match(/ END /g) ?? []).length, run === ended ? 1 : 0);
  }
});

test('finish rejects invalid scores, vias, and text that could inject rows or log entries', () => {
  const f = fixture();
  f.start();
  const original = f.read('results.md');
  for (const [score, via, note] of [
    ['MAYBE', 'MCP', 'text'], ['FAIL:', 'MCP', 'text'], ['PASS', 'other', 'text'],
    ['PASS', 'CLI+CLI', 'text'], ['PASS', '', 'text'], ['PASS', 'CLI', '  '],
    ['FAIL: no result\n2026-12-15T10:02:00 END A2 PASS', 'CLI', 'text'],
    ['PASS', 'CLI', 'text\n| A4 | | PASS | CLI | bogus |'],
  ]) {
    const r = f.finish('A1', score, via, note);
    assert.equal(r.status, 1, r.stdout + r.stderr);
  }
  assert.equal(f.read('results.md'), original);
  assert.doesNotMatch(f.read('progress.log'), / END /);
});

test('concurrent finish commands share the admission mutex and write exactly one END', async () => {
  const f = fixture({ agent: 'claude' });
  f.start();
  const args = [bin, 'finish', 'A1', 'BUG: app displayed an error', 'browser', 'The page displayed an error.'];
  const settled = await Promise.allSettled([execFile(process.execPath, args, { env: f.env }), execFile(process.execPath, args, { env: f.env })]);
  assert.deepEqual(settled.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(readScores(f.read('results.md')).get('A1').score, 'BUG: app displayed an error');
  assert.equal((f.read('progress.log').match(/ END A1 BUG/g) ?? []).length, 1);
  assert.match(f.start('A2').reason, /root row A1 scored FAIL or BUG/);
});

test('finish refuses a linked progress log before modifying results', () => {
  const f = fixture();
  f.start();
  const original = f.read('results.md');
  const path = join(f.dir, 'progress.log');
  const outside = join(tmp(), 'outside.log');
  renameSync(path, outside);
  symlinkSync(outside, path);
  assert.notEqual(f.finish().status, 0);
  assert.equal(f.read('results.md'), original);
  assert.doesNotMatch(readFileSync(outside, 'utf8'), / END /);
});

test('the run folder fills the default frontier finish command in the brief', () => {
  const source = fileURLToPath(new URL('../checklists/openldr-ce', import.meta.url));
  const folder = loadChecklistFolder(source);
  const root = tmp();
  const run = createRunFolder({ folder, agent: 'codex', model: 'fixture', runsRoot: join(root, 'runs'), operatorRoot: join(root, 'operator'), clone: () => 'test' });
  const brief = readFileSync(join(run.dir, 'brief.md'), 'utf8');
  assert.match(brief, /bin\/ti\.mjs finish A2 PASS CLI/);
  assert.doesNotMatch(brief, /\{\{FINISH\}\}/);
});

test('frontier finish requires a justified BLOCKED result for a failed dependency and allows blank Via', () => {
  const f = fixture();
  f.start();
  assert.equal(f.finish().status, 0);
  f.start('A2');
  assert.equal(f.finish('A2', 'FAIL: no version was printed', 'CLI').status, 0);
  assert.equal(f.start('A3').ok, true);

  for (const score of ['PASS', 'BLOCKED by Z999 (missing version)', 'BLOCKED by A1 (missing version)']) {
    const r = f.finish('A3', score, 'CLI');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /BLOCKED by A2/);
  }
  const r = f.finish('A3', 'BLOCKED by A2 (missing version)', '', 'A prerequisite failed.');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readScores(f.read('results.md')).get('A3'), {
    score: 'BLOCKED by A2 (missing version)', via: '', note: 'A prerequisite failed.',
  });
});

test('frontier finish refuses BLOCKED for an unrelated row or a skipped prerequisite with no score', () => {
  const f = fixture();
  f.start();
  assert.equal(f.finish().status, 0);
  writeMark(f.dir, { requestId: 'skip', kind: 'skip', row: 'A2', attempt: f.attempt });
  assert.equal(f.start('A3').ok, true);
  assert.match(f.finish('A3', 'BLOCKED by A2 (skipped)', 'CLI').stdout, /no failed prerequisite/i);
  assert.equal(f.finish('A3', 'PASS', 'CLI', 'The date was present.').status, 0);
});
