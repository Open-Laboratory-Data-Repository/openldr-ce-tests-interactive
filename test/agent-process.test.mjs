import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startAgent, groupIdentities, sameGroup } from '../src/agent-process.mjs';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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
