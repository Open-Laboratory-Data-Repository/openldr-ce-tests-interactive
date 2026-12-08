import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { withDir } from '../src/run-view.mjs';
import { join } from 'node:path';
import { KINDS, NOTE_MAX, checkRequest, appendRequest, readControl, writeApplied, writeMark, requestStatus } from '../src/control.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'ti-control-'));
const NOW = () => new Date('2026-12-08T17:00:00.000Z');

test('the kinds and the note limit', () => {
  assert.deepEqual(KINDS, ['pause', 'resume', 'stop', 'skip', 'note']);
  assert.equal(NOTE_MAX, 2000);
});

test('checkRequest refuses unknown kinds, bad rows, notes without text and notes over 2000 characters', () => {
  assert.equal(checkRequest({ kind: 'skip', attempt: 'A-2', row: 'A1' }).ok, true);
  assert.equal(checkRequest({ kind: 'jump', attempt: 'A-2', row: 'A1' }).ok, false);
  assert.equal(checkRequest({ kind: 'skip', attempt: 'A-2', row: 'a1' }).ok, false);
  assert.equal(checkRequest({ kind: 'skip', attempt: 'A2', row: 'A1' }).ok, false);
  assert.equal(checkRequest({ kind: 'note', attempt: 'A-2', row: 'A1' }).ok, false);
  assert.equal(checkRequest({ kind: 'note', attempt: 'A-2', row: 'A1', text: '   ' }).ok, false);
  assert.equal(checkRequest({ kind: 'note', attempt: 'A-2', row: 'A1', text: 'x'.repeat(2001) }).ok, false);
  assert.equal(checkRequest({ kind: 'skip', attempt: 'A-2', row: 'A1', text: 'hi' }).ok, false);
  assert.equal(checkRequest(null).ok, false);
  const ok = checkRequest({ kind: 'note', attempt: 'A-2', row: 'A1', text: '  use the CLI  ', extra: 1 });
  assert.deepEqual(ok, { ok: true, request: { kind: 'note', attempt: 'A-2', row: 'A1', text: 'use the CLI' } });
});

test('appendRequest writes one line with a fresh id, mode 600', () => {
  const dir = tmp();
  const { request } = checkRequest({ kind: 'skip', attempt: 'A-2', row: 'A1' });
  const a = appendRequest(dir, request, { who: 'local', now: NOW });
  const b = appendRequest(dir, request, { who: 'local', now: NOW });
  assert.notEqual(a, b);
  const file = join(dir, 'control', 'requests.jsonl');
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines[0], { id: a, kind: 'skip', attempt: 'A-2', row: 'A1', who: 'local', at: '2026-12-08T17:00:00.000Z' });
  assert.equal(lines.length, 2);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'control')).mode & 0o777, 0o700);
});

test('readControl skips broken lines and lets the latest applied line win', () => {
  const dir = tmp();
  mkdirSync(join(dir, 'control'));
  writeFileSync(join(dir, 'control', 'requests.jsonl'), '{"id":"r1","kind":"pause"}\nnot json\n[1]\n{"kind":"x"}\n{"id":"r2","kind":"stop"}\n');
  writeApplied(dir, { id: 'r1', outcome: 'waiting', at: 't1' });
  writeApplied(dir, { id: 'r1', outcome: 'applied', at: 't2' });
  const c = readControl(dir);
  assert.deepEqual(c.requests.map((r) => r.id), ['r1', 'r2']);
  assert.equal(c.applied.get('r1').outcome, 'applied');
  assert.equal(c.applied.has('r2'), false);
  assert.deepEqual(c.marks, []);
});

test('readControl of a run with no control folder is empty', () => {
  const c = readControl(tmp());
  assert.deepEqual(c.requests, []);
  assert.equal(c.applied.size, 0);
  assert.deepEqual(c.marks, []);
});

test('writeMark writes a request\'s mark once', () => {
  const dir = tmp();
  const m = { row: 'A2', attempt: 'A-1', kind: 'skip', requestId: 'r1', at: 't' };
  assert.equal(writeMark(dir, m), true);
  assert.equal(writeMark(dir, { ...m, at: 'later' }), false);
  assert.equal(writeMark(dir, { ...m, requestId: 'r2', kind: 'helped' }), true);
  assert.deepEqual(readControl(dir).marks.map((x) => [x.requestId, x.kind]), [['r1', 'skip'], ['r2', 'helped']]);
});

test('a control file that is a link is refused', () => {
  const dir = tmp();
  const elsewhere = join(tmp(), 'x.jsonl');
  writeFileSync(elsewhere, '');
  mkdirSync(join(dir, 'control'));
  symlinkSync(elsewhere, join(dir, 'control', 'requests.jsonl'));
  const { request } = checkRequest({ kind: 'stop', attempt: 'A-1', row: 'A1' });
  assert.throws(() => appendRequest(dir, request, { who: 'local', now: NOW }));
  assert.equal(readFileSync(elsewhere, 'utf8'), '');
  const linked = tmp();
  symlinkSync(tmp(), join(linked, 'control'));
  assert.throws(() => appendRequest(linked, request, { who: 'local', now: NOW }));
});

test('requestStatus is requested until applied.jsonl names the id', () => {
  const applied = new Map([['r1', { id: 'r1', outcome: 'refused', reason: 'the row is no longer open' }]]);
  assert.equal(requestStatus({ id: 'r1' }, applied), 'refused');
  assert.equal(requestStatus({ id: 'r2' }, applied), 'requested');
});

test('a control file that is not a regular file is refused without waiting', () => {
  const dir = tmp();
  mkdirSync(join(dir, 'control'));
  execFileSync('mkfifo', [join(dir, 'control', 'requests.jsonl')]);
  const { request } = checkRequest({ kind: 'stop', attempt: 'A-1', row: 'A1' });
  assert.throws(() => appendRequest(dir, request, { who: 'local', now: NOW }));
});

test('a record appended after a torn tail starts on its own line', () => {
  const dir = tmp();
  mkdirSync(join(dir, 'control'));
  writeFileSync(join(dir, 'control', 'requests.jsonl'), '{"id":"r0","kind":"pa');
  const { request } = checkRequest({ kind: 'pause', attempt: 'A-1', row: 'A1' });
  const id = appendRequest(dir, request, { who: 'local', now: NOW });
  assert.deepEqual(readControl(dir).requests.map((r) => r.id), [id]);
});

test('the control functions accept a run folder already held open', () => {
  const dir = tmp();
  const { request } = checkRequest({ kind: 'pause', attempt: 'A-1', row: 'A1' });
  const id = withDir(dir, (p) => appendRequest(p, request, { who: 'local', now: NOW }));
  withDir(dir, (p) => writeApplied(p, { id, outcome: 'applied', at: 't' }));
  assert.equal(withDir(dir, (p) => writeMark(p, { row: 'A1', attempt: 'A-1', kind: 'skip', requestId: id, at: 't' })), true);
  const c = withDir(dir, (p) => readControl(p));
  assert.deepEqual([c.requests[0].id, c.applied.get(id).outcome, c.marks.length], [id, 'applied', 1]);
});
