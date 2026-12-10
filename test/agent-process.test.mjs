import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startAgent, groupIdentities, sameGroup, runWorkers } from '../src/agent-process.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FAKE = fileURLToPath(new URL('./fixtures/fake-agent.mjs', import.meta.url));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Kills only a PID this test started and saved.
const reap = (pid) => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } };

function run(spec, extra = {}) {
  const got = { json: [], unreadable: [], stderr: [] };
  const a = startAgent({
    bin: process.execPath, args: [FAKE, JSON.stringify(spec)], env: { PATH: process.env.PATH }, cwd: process.cwd(),
    input: 'hello\n', limitMs: 20000, graceMs: 300,
    onJson: (o) => got.json.push(o), onUnreadable: (n) => got.unreadable.push(n), onStderr: (l, n) => got.stderr.push([l, n]),
    ...extra,
  });
  return { a, got };
}

test('every JSON line reaches onJson in order', async () => {
  const { a, got } = run({ lines: [{ text: '{"n":1}\n' }, { text: '{"n":2}\n{"n":3}\n', delayMs: 20 }, { text: '{"n":', delayMs: 10 }, { text: '4}\n' }] });
  const r = await a.done;
  assert.equal(r.code, 0);
  assert.equal(r.timedOut, false);
  assert.deepEqual(got.json, [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }]);
  assert.deepEqual(got.unreadable, []);
  assert.ok(a.pid > 1);
  assert.equal(a.pgid, a.pid);
});

test('a cut last line reaches onUnreadable', async () => {
  const { a, got } = run({ lines: [{ text: '{"n":1}\nnot json\n{"cut":' }] });
  await a.done;
  assert.deepEqual(got.json, [{ n: 1 }]);
  assert.deepEqual(got.unreadable, [8, 7]);
});

test('a stdout line with no newline for 1 MB is reported unreadable and reading goes on', async () => {
  const { a, got } = run({ longLineBytes: 3 * 1024 * 1024, after: ['{"n":"after"}\n'] });
  await a.done;
  assert.deepEqual(got.unreadable, [3 * 1024 * 1024]);
  assert.deepEqual(got.json, [{ n: 'after' }]);
});

test('stderr lines reach onStderr whole up to 64 KB, and a longer line by its size only', async () => {
  const { a, got } = run({ stderr: ['warn one\nwarn two\n', `${'z'.repeat(70 * 1024)}\n`] });
  await a.done;
  assert.deepEqual(got.stderr, [['warn one', 8], ['warn two', 8], [null, 70 * 1024]]);
});

test('the wall clock stops the group and says timedOut', async () => {
  const { a } = run({ hang: true }, { limitMs: 300 });
  const r = await a.done;
  assert.equal(r.timedOut, true);
  assert.equal(r.signal, 'SIGTERM');
  assert.equal(alive(a.pid), false);
});

test('stop ends a hanging agent, with SIGKILL after the grace when SIGTERM is ignored', async () => {
  const { a } = run({ hang: 'stubborn' });
  setTimeout(() => a.stop('operator'), 200);
  const r = await a.done;
  assert.equal(r.timedOut, false);
  assert.equal(r.signal, 'SIGKILL');
  assert.equal(r.stopped, 'operator');
});

test('a child that outlives the agent is listed as a survivor', async () => {
  const { a, got } = run({ child: true });
  const r = await a.done;
  const child = got.json[0].child;
  try {
    assert.ok(Number.isInteger(child));
    assert.deepEqual(r.survivors.map((m) => m.pid), [child]);
    assert.ok(/^[0-9]+$/.test(String(r.survivors[0].start)));
  } finally { reap(child); }
});

test('only the agent\'s own group is signalled', async () => {
  const sibling = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    const { a } = run({ hang: true });
    setTimeout(() => a.stop('operator'), 200);
    await a.done;
    assert.equal(alive(sibling.pid), true);
    assert.equal(alive(process.pid), true);
  } finally { reap(sibling.pid); }
});

test('a missing program rejects done with its error code', async () => {
  const a = startAgent({ bin: '/nonexistent/agent', args: [], env: {}, cwd: process.cwd(), input: '', limitMs: 1000, onJson() {}, onUnreadable() {}, onStderr() {} });
  await assert.rejects(a.done, (e) => e.code === 'ENOENT');
});

test('a stop reaches a worker that ignores SIGTERM after the leader exits on it', async () => {
  const { a, got } = run({ child: 'stubborn', hang: true });
  await new Promise((r) => setTimeout(r, 300));
  const child = got.json[0].child;
  try {
    a.stop('operator');
    const r = await a.done;
    assert.equal(r.signal, 'SIGTERM');
    assert.deepEqual(r.survivors, []);
    assert.equal(alive(child), false);
  } finally { reap(child); }
});

// A worker that ends on its own soon after the stop: the stop is over when the group is empty, not at the grace.
test('a stop is over as soon as the group is empty, before the grace', async () => {
  const { a, got } = run({ child: 'lingering', hang: true }, { graceMs: 10000 });
  await new Promise((r) => setTimeout(r, 300));
  const child = got.json[0].child;
  try {
    const t0 = Date.now();
    a.stop('operator');
    const r = await a.done;
    assert.ok(Date.now() - t0 < 4000, `took ${Date.now() - t0} ms`);
    assert.deepEqual(r.survivors, []);
    assert.equal(alive(child), false);
  } finally { reap(child); }
});

// A process the agent starts only when it is stopped was never seen before the stop: the stop still waits
// for it, so it is not reported as a survivor.
test('a cleanup process started on SIGTERM is waited for, not reported as a survivor', async () => {
  const { a, got } = run({ hang: 'cleanup' }, { graceMs: 10000 });
  await new Promise((r) => setTimeout(r, 300));
  a.stop('operator');
  const r = await a.done;
  const cleanup = got.json.find((o) => o.cleanup)?.cleanup;
  try {
    assert.ok(cleanup, 'the cleanup process was started');
    assert.deepEqual(r.survivors, []);
    assert.equal(alive(cleanup), false);
  } finally { if (cleanup) reap(cleanup); }
});

test('the wall clock also reaches a worker that ignores SIGTERM', async () => {
  const { a, got } = run({ child: 'stubborn', hang: true }, { limitMs: 300 });
  const r = await a.done;
  const child = got.json[0].child;
  try {
    assert.equal(r.timedOut, true);
    assert.deepEqual(r.survivors, []);
  } finally { reap(child); }
});

// A /proc/<pid>/stat line: pid (comm) state ppid pgrp ... with starttime as field 22.
const statLine = (pid, pgrp, start, state = 'S') => `${pid} (node) ${state} 1 ${pgrp} ${pgrp} 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${start} 1000 10`;
function fakeProc(rows) {
  const root = mkdtempSync(join(tmpdir(), 'ti-proc-'));
  for (const [pid, pgrp, start, state] of rows) {
    mkdirSync(join(root, String(pid)));
    writeFileSync(join(root, String(pid), 'stat'), statLine(pid, pgrp, start, state));
  }
  return root;
}

test('a reused group ID is not the same group, so the delayed kill is skipped', () => {
  const before = fakeProc([[100, 100, 5000], [101, 100, 5001], [7, 7, 1]]);
  const known = groupIdentities(100, before);
  assert.deepEqual([...known].sort(), ['100:5000', '101:5001']);
  // The original worker is still there: same group.
  assert.equal(sameGroup(100, known, fakeProc([[101, 100, 5001], [102, 100, 6000]])), true);
  // The group emptied and the ID came back with new processes: not the same group.
  assert.equal(sameGroup(100, known, fakeProc([[100, 100, 9000], [103, 100, 9001]])), false);
  // A zombie does not count, and an empty group is not signalled.
  assert.equal(sameGroup(100, known, fakeProc([[101, 100, 5001, 'Z']])), false);
  assert.equal(sameGroup(100, known, fakeProc([])), false);
});

// A fake /proc entry: its stat (state, process group, start time) and its environment.
function procEntry(root, pid, { state = 'S', pgrp = pid, start = 10, env = [] }) {
  mkdirSync(join(root, String(pid)));
  const fields = [state, '1', String(pgrp), ...Array(16).fill('0'), String(start), '0'];
  writeFileSync(join(root, String(pid), 'stat'), `${pid} (a b) ${fields.join(' ')}`);
  writeFileSync(join(root, String(pid), 'environ'), env.map((e) => `${e}\0`).join(''));
}

test('runWorkers finds a live process that carries the run, with no identity recorded', () => {
  const root = mkdtempSync(join(tmpdir(), 'ti-proc-'));
  procEntry(root, 300, { env: ['PATH=/bin', 'TI_RUN=/runs/r1', 'TI_ATTEMPT=A-2'], start: 50 });
  procEntry(root, 301, { env: ['TI_RUN=/runs/r10'] });
  procEntry(root, 302, { env: ['TI_RUN=/runs/r1'], state: 'Z' });
  procEntry(root, 303, { env: ['X=TI_RUN=/runs/r1'] });
  assert.deepEqual(runWorkers('/runs/r1', { procRoot: root, self: 1 }), [{ pid: 300, start: 50 }]);
});

test('runWorkers finds a member of the open attempt\'s group after its leader died, but not an older one', () => {
  const root = mkdtempSync(join(tmpdir(), 'ti-proc-'));
  procEntry(root, 401, { pgrp: 400, start: 120 });
  procEntry(root, 402, { pgrp: 400, start: 90 });
  const open = { process: { pid: 400, bootId: null, start: 100 } };
  assert.deepEqual(runWorkers('/runs/r1', { procRoot: root, self: 1, open, boot: null }), [{ pid: 401, start: 120 }]);
  assert.deepEqual(runWorkers('/runs/r1', { procRoot: root, self: 1, open: { process: { ...open.process, bootId: 'old' } }, boot: 'new' }), []);
});

test('runWorkers finds a real child started with the run in its environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-run-'));
  const child = spawn('sleep', ['30'], { env: { PATH: process.env.PATH, TI_RUN: dir }, stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(runWorkers(dir).some((w) => w.pid === child.pid));
  } finally { reap(child.pid); }
});

test('rawStdout and rawStderr keep the agent\'s own bytes, mode 600', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-raw-'));
  const rawStdout = join(dir, 'A-1.jsonl');
  const rawStderr = join(dir, 'A-1.stderr');
  const { a } = run({ lines: [{ text: '{"type":"a"}\n' }, { text: 'not json\n' }], stderr: ['warn\n'] }, { rawStdout, rawStderr });
  await a.done;
  assert.match(readFileSync(rawStdout, 'utf8'), /\{"type":"a"\}\nnot json/);
  assert.match(readFileSync(rawStderr, 'utf8'), /warn/);
  assert.equal(statSync(rawStdout).mode & 0o777, 0o600);
});

test('an unwritable raw path stops the agent and is reported, not thrown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-raw-'));
  const rawStdout = join(dir, 'missing', 'A-1.jsonl');
  const { a, got } = run({ lines: [{ text: '{"type":"a"}\n' }], hang: true }, { rawStdout });
  const done = await a.done;
  assert.equal(done.rawError, 'ENOENT');
  assert.equal(done.stopped, 'raw output could not be written');
  assert.deepEqual(got.json, [{ type: 'a' }]);
});

test('a handler that throws stops the agent and is reported, not thrown', async () => {
  const fail = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  const { a } = run({ lines: [{ text: '{"type":"a"}\n' }], hang: true }, { onJson: fail });
  const done = await a.done;
  assert.equal(done.sinkError, 'ENOSPC');
  assert.equal(done.stopped, 'the events could not be written');
  const e = run({ lines: [], stderr: ['oops\n'], hang: true }, { onStderr: fail });
  assert.equal((await e.a.done).sinkError, 'ENOSPC');
});

test('raw copies never keep a line the secret check flags, even a last line with no newline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-raw-'));
  const rawStdout = join(dir, 'A-1.jsonl');
  const rawStderr = join(dir, 'A-1.stderr');
  const fake = 'sk-ant-oat01-SYNTHETICsignin0123456789';
  const { a } = run({
    lines: [{ text: '{"type":"a"}\n' }, { text: `{"accessToken":"${fake}"}\n` }, { text: `token: ${fake}` }],
    stderr: ['warn\n', `password=${fake}\n`],
  }, { rawStdout, rawStderr });
  await a.done;
  const out = readFileSync(rawStdout, 'utf8');
  const err = readFileSync(rawStderr, 'utf8');
  assert.doesNotMatch(out + err, /SYNTHETICsignin/);
  assert.match(out, /^\{"type":"a"\}\n/);
  assert.equal(out.split('\n').filter((l) => /^\[a line the secret check flagged, \d+ bytes, was not kept\]$/.test(l)).length, 2);
  assert.match(err, /^warn\n\[a line the secret check flagged, \d+ bytes, was not kept\]\n$/);
  assert.equal(statSync(rawStdout).mode & 0o777, 0o600);
});

const until = async (ok, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); }
};
const echoes = (got) => got.json.filter((o) => o.type === 'echo').map((o) => o.text);

test('keepInput leaves stdin open until endInput', async () => {
  const { a, got } = run({ echoInput: true }, { keepInput: true });
  await until(() => echoes(got).includes('hello'));
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(alive(a.pid));
  a.endInput();
  const r = await a.done;
  assert.equal(r.code, 0);
});

test('send resolves written once the agent has the line', async () => {
  const { a, got } = run({ echoInput: true }, { keepInput: true });
  assert.equal(await a.send('more\n'), 'written');
  await until(() => echoes(got).includes('more'));
  a.endInput();
  await a.done;
  assert.deepEqual(echoes(got), ['hello', 'more']);
});

test('send after endInput resolves failed', async () => {
  const { a } = run({ echoInput: true }, { keepInput: true });
  a.endInput();
  assert.equal(await a.send('late\n'), 'failed');
  await a.done;
});

test('without keepInput the input is closed and send resolves failed', async () => {
  const { a, got } = run({ echoInput: true });
  await a.done;
  assert.deepEqual(echoes(got), ['hello']);
  assert.equal(await a.send('late\n'), 'failed');
});
