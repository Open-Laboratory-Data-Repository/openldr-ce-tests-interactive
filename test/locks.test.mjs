import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, readdirSync, readFileSync, statSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { resourceKey, takeLocks, reclaimLocks, listLocks, freeRunLocks, unlockLocks, locksFree, freeDeadChildLocks } from '../src/locks.mjs';
import { tmp } from './helpers.mjs';

const ownerA = { pid: 1, bootId: 'b', start: 1 };
const ownerB = { pid: 2, bootId: 'b', start: 2 };
const t = '2026-12-08T12:00:00.000Z';
// Who is alive, for each test: a set of pids.
const aliveOf = (...pids) => (o) => Boolean(o) && pids.includes(o.pid);

function withHome(home, fn) {
  const old = process.env.HOME;
  process.env.HOME = home;
  try { return fn(); } finally { process.env.HOME = old; }
}

test('a folder by three names gives one key', () => {
  const home = tmp();
  mkdirSync(join(home, 'x'));
  symlinkSync(join(home, 'x'), join(home, 'link'));
  withHome(home, () => {
    const k = resourceKey({ folder: '~/x' });
    assert.equal(resourceKey({ folder: `${home}/x/` }), k);
    assert.equal(resourceKey({ folder: join(home, 'link') }), k);
    assert.match(k, /^folder:\//);
  });
});

test('a folder that does not exist yet still gets its real key', () => {
  const home = tmp();
  symlinkSync(home, join(home, 'alias'));
  withHome(home, () => assert.equal(resourceKey({ folder: '~/alias/later' }), resourceKey({ folder: '~/later' })));
});

test('a port as a number or a string gives one key', () => {
  assert.equal(resourceKey({ port: 8081 }), 'port:8081');
  assert.equal(resourceKey({ port: '8081' }), 'port:8081');
  assert.throws(() => resourceKey({ port: 'x' }), /port/);
  assert.throws(() => resourceKey({ port: 70000 }), /port/);
});

test('two runs cannot hold the same resource', () => {
  const dir = tmp();
  assert.deepEqual(takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) }), { ok: true });
  const second = takeLocks(dir, ['port:8081'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(1, 2) });
  assert.equal(second.ok, false);
  assert.equal(second.held[0].key, 'port:8081');
  assert.equal(second.held[0].lock.run, 'r1');
  assert.equal(second.held[0].stale, false);
});

test('a run cannot lock a folder inside one another run holds, or the folder around it', () => {
  const dir = tmp();
  takeLocks(dir, ['folder:/h/cu-test'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  assert.equal(takeLocks(dir, ['folder:/h/cu-test/site'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(1, 2) }).ok, false);
  assert.equal(takeLocks(dir, ['folder:/h'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(1, 2) }).ok, false);
});

// One run at a time (operator, 2026-12-09): any lock of another run blocks a new run, its preview and a resume.
test('one run at a time: a run with disjoint keys, or none, is refused while another run holds a lock', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  for (const keys of [['folder:/h/cu-test-2'], []]) {
    const r = takeLocks(dir, keys, { run: 'r2', owner: ownerB, now: t, alive: aliveOf(1, 2) });
    assert.equal(r.ok, false);
    assert.deepEqual(r.held.map((h) => h.lock.run), ['r1', 'r1']);
    assert.equal(locksFree(dir, keys, { alive: aliveOf(1) }).ok, false);
  }
  freeRunLocks(dir, 'r1', { owner: ownerA });
  assert.equal(locksFree(dir, ['folder:/h/cu-test-2'], { alive: aliveOf() }).ok, true);
  assert.equal(takeLocks(dir, ['folder:/h/cu-test-2'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(2) }).ok, true);
});

test('one run at a time: resume is refused while another run holds any lock', () => {
  const dir = tmp();
  takeLocks(dir, ['port:9000'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(2) });
  const r = reclaimLocks(dir, 'r1', { keys: ['port:8081'], owner: ownerA, alive: aliveOf(1, 2) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /r2/);
  assert.deepEqual(listLocks(dir, { alive: aliveOf(2) }).map((l) => l.lock.run), ['r2', 'r2']);
});

test('a partial take leaves nothing behind', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8082'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const before = readdirSync(dir).sort();
  const r = takeLocks(dir, ['port:8081', 'port:8082', 'port:8083'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(1, 2) });
  assert.equal(r.ok, false);
  assert.deepEqual(readdirSync(dir).sort(), before);
});

test('lock files are private and record the key, run, owner and time', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const file = readdirSync(dir).find((f) => f.endsWith('.lock') && readFileSync(join(dir, f), 'utf8').includes('port:8081'));
  assert.match(file, /^[0-9a-f]{32}\.lock$/);
  assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, file), 'utf8')), { key: 'port:8081', run: 'r1', owner: ownerA, t });
});

test('a lock from another boot or a gone PID is stale and still held', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const r = takeLocks(dir, ['port:8081'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(2) });
  assert.equal(r.ok, false);
  assert.equal(r.held[0].stale, true);
  assert.deepEqual(listLocks(dir, { alive: aliveOf(2) }).filter((l) => l.key === 'port:8081').map((l) => [l.key, l.stale]), [['port:8081', true]]);
});

test('resume reclaims its own stale locks in one step', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081', 'port:8082'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const newOwner = { pid: 3, bootId: 'b2', start: 3 };
  assert.deepEqual(reclaimLocks(dir, 'r1', { keys: ['port:8081', 'port:8082'], owner: newOwner, alive: aliveOf(3) }), { ok: true });
  for (const l of listLocks(dir, { alive: aliveOf(3) })) {
    assert.deepEqual(l.lock.owner, newOwner);
    assert.equal(l.stale, false);
  }
});

test('resume is refused while the recorded owner is alive', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const r = reclaimLocks(dir, 'r1', { keys: ['port:8081'], owner: ownerB, alive: aliveOf(1, 2) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /alive/);
  assert.deepEqual(listLocks(dir, { alive: aliveOf(1) })[0].lock.owner, ownerA);
});

test('another run cannot reclaim them', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const r = reclaimLocks(dir, 'r2', { keys: ['port:8081'], owner: ownerB, alive: aliveOf(2) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /run r1 is going/);
  assert.equal(listLocks(dir, { alive: aliveOf(2) })[0].lock.run, 'r1');
});

test('freeRunLocks frees only that run\'s locks held by that owner', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081', 'port:8082'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  freeRunLocks(dir, 'r1', { owner: ownerB });
  freeRunLocks(dir, 'r2', { owner: ownerA });
  assert.equal(listLocks(dir, { alive: aliveOf(1) }).length, 3);
  freeRunLocks(dir, 'r1', { owner: ownerA });
  assert.deepEqual(listLocks(dir, { alive: aliveOf() }), []);
});

test('unlockLocks frees what the operator confirmed, and only while its owner is gone', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const shown = listLocks(dir, { alive: aliveOf() });
  const live = unlockLocks(dir, shown, { alive: aliveOf(1) });
  assert.deepEqual(live.freed, []);
  assert.match(live.skipped[0].reason, /alive/);
  assert.deepEqual(unlockLocks(dir, shown, { alive: aliveOf() }).freed.sort(), ['port:8081', 'run:r1']);
  assert.deepEqual(listLocks(dir, { alive: aliveOf() }), []);
});

test('a lock whose owner changed after the operator confirmed is not freed', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const shown = listLocks(dir, { alive: aliveOf() });
  reclaimLocks(dir, 'r1', { keys: ['port:8081'], owner: { pid: 3, bootId: 'b', start: 3 }, alive: aliveOf() });
  const r = unlockLocks(dir, shown, { alive: aliveOf() });
  assert.deepEqual(r.freed, []);
  assert.match(r.skipped[0].reason, /changed/);
  assert.equal(listLocks(dir, { alive: aliveOf() }).length, 2);
});

test('an unlock names only listed locks, never a path', () => {
  const dir = tmp();
  const r = unlockLocks(dir, [{ key: 'unreadable:../../etc/passwd', digest: 'x' }], { alive: aliveOf() });
  assert.deepEqual(r.freed, []);
  assert.match(r.skipped[0].reason, /no such lock/);
});

test('an unreadable lock blocks every new claim, and can be freed once confirmed', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const file = readdirSync(dir).find((f) => f.endsWith('.lock') && readFileSync(join(dir, f), 'utf8').includes('port:8081'));
  writeFileSync(join(dir, file), '{ broken');
  const r = takeLocks(dir, ['port:9999'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(2) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /cannot be read.*ti unlock/);
  const shown = listLocks(dir, { alive: aliveOf(2) }).filter((l) => l.lock === null);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].stale, false);
  assert.deepEqual(unlockLocks(dir, shown, { alive: aliveOf() }).freed, [shown[0].key]);
});

test('a lock record of the wrong shape counts as unreadable', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const file = listLocks(dir, { alive: aliveOf() }).find((l) => l.key === 'port:8081') && readdirSync(dir).find((f) => readFileSync(join(dir, f), 'utf8').includes('port:8081'));
  writeFileSync(join(dir, file), JSON.stringify({ key: 'port:8081', run: 'r1', owner: { pid: 'x' }, t }));
  assert.equal(listLocks(dir, { alive: aliveOf() }).filter((l) => l.lock === null).length, 1);
});

test('a mutex is never removed by a ti command; a dead holder is named in the error', () => {
  const dir = tmp();
  writeFileSync(join(dir, '.mutex'), JSON.stringify(ownerA));
  const old = new Date(Date.now() - 60000);
  utimesSync(join(dir, '.mutex'), old, old);
  assert.throws(() => takeLocks(dir, ['port:8081'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(2), waitMs: 50 }), /busy.*holder is gone.*all ti commands are stopped/);
  writeFileSync(join(dir, '.mutex'), '{ half');
  assert.throws(() => takeLocks(dir, ['port:8081'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(2), waitMs: 50 }), (e) => /busy/.test(e.message) && !/gone/.test(e.message));
  assert.ok(readdirSync(dir).includes('.mutex'));
});

test('every ti command that takes the mutex writes a real owner into it', () => {
  const dir = tmp();
  let seen = null;
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: (o) => { seen = JSON.parse(readFileSync(join(dir, '.mutex'), 'utf8')); return false; } });
  takeLocks(dir, ['port:8081'], { run: 'r2', owner: ownerB, now: t, alive: (o) => { seen = JSON.parse(readFileSync(join(dir, '.mutex'), 'utf8')); return o?.pid === 1; } });
  assert.deepEqual(seen, ownerB);
  const shown = listLocks(dir, { alive: aliveOf() });
  unlockLocks(dir, shown, { alive: () => { seen = JSON.parse(readFileSync(join(dir, '.mutex'), 'utf8')); return false; } });
  assert.equal(seen.pid, process.pid);
  assert.equal(typeof seen.bootId, 'string');
});

test('every run holds a run lock, so a run with no shared resources is still guarded', () => {
  const dir = tmp();
  assert.equal(takeLocks(dir, [], { run: 'smoke', owner: ownerA, now: t, alive: aliveOf(1) }).ok, true);
  assert.deepEqual(listLocks(dir, { alive: aliveOf(1) }).map((l) => l.key), ['run:smoke']);
  assert.equal(takeLocks(dir, [], { run: 'smoke', owner: ownerB, now: t, alive: aliveOf(1, 2) }).ok, false);
  assert.match(reclaimLocks(dir, 'smoke', { keys: [], owner: ownerB, alive: aliveOf(1, 2) }).reason, /alive/);
  assert.equal(reclaimLocks(dir, 'smoke', { keys: [], owner: ownerB, alive: aliveOf(2) }).ok, true);
});

test('reclaim takes back missing keys only when no other run holds a lock', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081', 'port:8082'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  unlockLocks(dir, listLocks(dir, { alive: aliveOf() }), { alive: aliveOf() });
  takeLocks(dir, ['port:8082'], { run: 'r2', owner: ownerB, now: t, alive: aliveOf(2) });
  const r = reclaimLocks(dir, 'r1', { keys: ['port:8081', 'port:8082'], owner: { pid: 3, bootId: 'b', start: 3 }, alive: aliveOf(2, 3) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /r2/);
  freeRunLocks(dir, 'r2', { owner: ownerB });
  assert.equal(reclaimLocks(dir, 'r1', { keys: ['port:8081', 'port:8082'], owner: { pid: 3, bootId: 'b', start: 3 }, alive: aliveOf(3) }).ok, true);
  assert.deepEqual(listLocks(dir, { alive: aliveOf(3) }).filter((l) => l.lock.run === 'r1').map((l) => l.key).sort(), ['port:8081', 'port:8082', 'run:r1']);
});

test('reclaim refuses a lock the run holds that its keys no longer name', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081', 'port:8082'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  assert.match(reclaimLocks(dir, 'r1', { keys: ['port:8081'], owner: ownerB, alive: aliveOf(2) }).reason, /port:8082.*not/);
});

test('parallel processes taking the same lock: exactly one wins', async () => {
  const dir = tmp();
  const url = new URL('../src/locks.mjs', import.meta.url).href;
  const one = (i) => new Promise((resolve) => {
    const code = `import(${JSON.stringify(url)}).then((m) => { const r = m.takeLocks(${JSON.stringify(dir)}, ['port:8081', 'folder:/h/x'], { run: 'r${i}', owner: { pid: ${i}, bootId: 'b', start: ${i} }, alive: () => true, waitMs: 10000 }); process.stdout.write(String(r.ok)); });`;
    const p = spawn(process.execPath, ['-e', code]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => resolve(out));
  });
  const results = await Promise.all([1, 2, 3, 4, 5, 6].map(one));
  assert.equal(results.filter((r) => r === 'true').length, 1, results.join(','));
  assert.equal(results.filter((r) => r === 'false').length, 5, results.join(','));
  assert.equal(readdirSync(dir).filter((f) => f.endsWith('.lock')).length, 3);
});

test('unlockLocks asks blocked under the mutex, right before each free', () => {
  const dir = tmp();
  takeLocks(dir, ['port:8081'], { run: 'r1', owner: ownerA, now: t, alive: aliveOf(1) });
  const shown = listLocks(dir, { alive: aliveOf() });
  const seen = [];
  const r = unlockLocks(dir, shown, { alive: aliveOf(), blocked: (lock) => { seen.push(lock.run); return 'a process of its run is still alive (PID 6000)'; } });
  assert.deepEqual(r.freed, []);
  assert.match(r.skipped[0].reason, /PID 6000/);
  assert.deepEqual(seen, ['r1', 'r1']);
  assert.equal(listLocks(dir, { alive: aliveOf() }).length, 2);
});

// A page start stopped after its child took its locks: the server frees them, but only that child's locks of
// that run, and only once that child is dead.
test('freeDeadChildLocks frees a dead child\'s locks of its run only', () => {
  const dir = tmp();
  const child = { pid: 4242, bootId: 'b', start: 7 };
  takeLocks(dir, ['folder:/h/cu-test', 'port:8081'], { run: 'r1', owner: child, alive: () => true });
  assert.equal(freeDeadChildLocks(dir, 'r1', 4242, { alive: () => true }), 0);
  assert.equal(freeDeadChildLocks(dir, 'r1', 9999, { alive: () => false }), 0);
  assert.equal(freeDeadChildLocks(dir, 'other', 4242, { alive: () => false }), 0);
  // The two keys and the run's lock on itself.
  assert.equal(listLocks(dir, { alive: () => true }).length, 3);
  assert.equal(freeDeadChildLocks(dir, 'r1', 4242, { alive: () => false }), 3);
  assert.deepEqual(listLocks(dir, { alive: () => true }), []);
});
