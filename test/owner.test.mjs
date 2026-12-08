import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ownerNow, ownerAlive, startTime, bootId } from '../src/owner.mjs';
import { tmp } from './helpers.mjs';

// A fake /proc with a boot ID and processes given as pid -> start time.
function fakeProcWith(boot, procs) {
  const root = tmp();
  mkdirSync(join(root, 'sys/kernel/random'), { recursive: true });
  writeFileSync(join(root, 'sys/kernel/random/boot_id'), `${boot}\n`);
  for (const [pid, start] of Object.entries(procs)) {
    mkdirSync(join(root, pid));
    // The command name may hold spaces and brackets; field 22 is counted after the last ")".
    const fields = ['S', '1', '1', '1', '0', '-1', '0', '0', '0', '0', '0', '0', '0', '0', '0', '20', '0', '1', '0', String(start)];
    writeFileSync(join(root, pid, 'stat'), `${pid} (a (b) c) ${fields.join(' ')} 0 0\n`);
  }
  return root;
}

test('startTime reads field 22 of stat, even with a ) in the command name', () => {
  const proc = fakeProcWith('boot-1', { 42: 9001 });
  assert.equal(startTime(42, proc), 9001);
  assert.equal(startTime(43, proc), null);
});

test('ownerNow records this boot, the pid and its start time', () => {
  const proc = fakeProcWith('boot-1', { 42: 9001 });
  assert.deepEqual(ownerNow({ procRoot: proc, pid: 42 }), { pid: 42, bootId: 'boot-1', start: 9001 });
});

test('an owner is alive only on the same boot with the same start time', () => {
  const proc = fakeProcWith('boot-1', { 42: 9001 });
  assert.equal(ownerAlive({ pid: 42, bootId: 'boot-1', start: 9001 }, { procRoot: proc }), true);
});

test('a reused PID with another start time is not alive', () => {
  const proc = fakeProcWith('boot-1', { 42: 7777 });
  assert.equal(ownerAlive({ pid: 42, bootId: 'boot-1', start: 9001 }, { procRoot: proc }), false);
});

test('an owner from another boot is not alive', () => {
  const proc = fakeProcWith('boot-2', { 42: 9001 });
  assert.equal(ownerAlive({ pid: 42, bootId: 'boot-1', start: 9001 }, { procRoot: proc }), false);
});

test('a gone PID or a missing owner is not alive', () => {
  const proc = fakeProcWith('boot-1', {});
  assert.equal(ownerAlive({ pid: 42, bootId: 'boot-1', start: 9001 }, { procRoot: proc }), false);
  assert.equal(ownerAlive(null, { procRoot: proc }), false);
});

test('the real process is alive by its own record', () => {
  const me = ownerNow();
  assert.equal(me.pid, process.pid);
  assert.match(bootId(), /^[0-9a-f-]{36}$/);
  assert.equal(ownerAlive(me), true);
});
