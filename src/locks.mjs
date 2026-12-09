// Locks on the shared environment of a run: one file per resource, taken all at once under a mutex.
// A lock never ends by itself: a stale one (its owner is gone) is still held until its own run's resume
// reclaims it or the operator frees it.
import { mkdirSync, chmodSync, openSync, writeSync, closeSync, readdirSync, readFileSync, unlinkSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { expandHome, realPath, isInside } from './paths.mjs';
import { ownerAlive, ownerNow } from './owner.mjs';

const MUTEX = '.mutex';

// Every run holds this lock as well, so a run with no shared resources still has one live owner.
export const runKey = (run) => `run:${run}`;

export function resourceKey(r) {
  if (r.folder !== undefined) return `folder:${realPath(expandHome(String(r.folder)))}`;
  const n = typeof r.port === 'string' && /^[0-9]+$/.test(r.port) ? Number(r.port) : r.port;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`port ${JSON.stringify(r.port)} must be a whole number from 1 to 65535`);
  return `port:${n}`;
}

const fileOf = (key) => `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.lock`;

// Two keys name the same resource, or one folder is inside the other.
function overlap(a, b) {
  if (a === b) return true;
  if (a.startsWith('folder:') && b.startsWith('folder:')) {
    const x = a.slice(7);
    const y = b.slice(7);
    return isInside(x, y) || isInside(y, x);
  }
  return false;
}

function prepare(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Writes text into a file that must not exist yet. The descriptor is closed even when the write fails,
// and a failed write leaves no file behind.
function createExclusive(path, text) {
  const fd = openSync(path, 'wx', 0o600);
  try { writeSync(fd, text); } catch (e) {
    closeSync(fd);
    try { unlinkSync(path); } catch { /* already gone */ }
    throw e;
  }
  closeSync(fd);
}

// Runs fn while holding the mutex (the file name in dir, .mutex by default), which records the owner of
// this ti command. Each holder removes it when done. No ti command ever removes another's mutex: one left
// by a killed command is deleted by hand, with every ti command stopped.
export function withMutex(dir, fn, { owner, alive = defaultAlive, waitMs = 5000, name = MUTEX } = {}) {
  prepare(dir);
  const path = join(dir, name);
  const until = Date.now() + waitMs;
  const me = owner ?? ownerNow();
  for (;;) {
    try { createExclusive(path, JSON.stringify(me)); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (Date.now() > until) {
        let holder = null;
        try { holder = JSON.parse(readFileSync(path, 'utf8')); } catch { /* half written: proves nothing */ }
        const gone = isOwner(holder) && !alive(holder)
          ? ` Its holder is gone. If all ti commands are stopped, delete ${path} by hand.` : '';
        throw new Error(`the locks are busy: another ti command holds them.${gone}`);
      }
      sleep(20);
    }
  }
  try { return fn(); } finally {
    try { unlinkSync(path); } catch { /* already gone */ }
  }
}

const isOwner = (o) => o !== null && typeof o === 'object' && Number.isInteger(o.pid) && typeof o.bootId === 'string'
  && (o.start === null || Number.isInteger(o.start));
const isRecord = (l) => l !== null && typeof l === 'object' && typeof l.key === 'string' && typeof l.run === 'string'
  && isOwner(l.owner) && typeof l.t === 'string';

function readAll(dir) {
  let names;
  try { names = readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return names.filter((f) => /^[0-9a-f]{32}\.lock$/.test(f)).sort().flatMap((file) => {
    let raw;
    try { raw = readFileSync(join(dir, file), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; raw = ''; }
    let lock = null;
    try { lock = JSON.parse(raw); } catch { /* unreadable: still held */ }
    const valid = isRecord(lock) && fileOf(lock.key) === file;
    const digest = createHash('sha256').update(raw).digest('hex');
    return [{ file, key: valid ? lock.key : `unreadable:${file}`, lock: valid ? lock : null, digest }];
  });
}

// An unreadable lock is never called stale: nobody can tell whose it is.
const describe = (e, alive) => ({ key: e.key, lock: e.lock, stale: e.lock ? !alive(e.lock.owner) : false, digest: e.digest });

const defaultAlive = (o) => ownerAlive(o);

export function listLocks(dir, { alive = defaultAlive } = {}) {
  return readAll(dir).map((e) => describe(e, alive));
}

// What keeps these keys from being taken: an unreadable lock, or any lock at all. One run at a time (the
// operator's rule, 2026-12-09): a run, its preview and a removal each need every lock free. null when free.
function conflicts(existing, alive) {
  // An unreadable lock hides which folder it holds, so no overlap can be ruled out.
  const unreadable = existing.filter((e) => e.lock === null);
  if (unreadable.length) {
    return { ok: false, held: unreadable.map((e) => describe(e, alive)),
      reason: 'a lock file cannot be read, so its resource is unknown. See ti status, then free it with ti unlock.' };
  }
  if (existing.length) return { ok: false, held: existing.map((e) => describe(e, alive)), reason: 'held by another run' };
  return null;
}

// takeLocks' own check, read only, for a preview: { ok: true } or why the keys could not be taken now.
export function locksFree(dir, keys, { alive = defaultAlive } = {}) {
  return conflicts(readAll(dir), alive) ?? { ok: true };
}

// alone: taken only when no lock at all is held, for work that must not overlap any run (removing an install).
export function takeLocks(dir, keys, { run, owner, now = new Date().toISOString(), alive = defaultAlive, waitMs, alone = false }) {
  const all = [runKey(run), ...keys];
  return withMutex(dir, () => {
    const blocked = conflicts(readAll(dir), alive);
    if (blocked) return blocked;
    const taken = [];
    try {
      for (const key of all) {
        const path = join(dir, fileOf(key));
        createExclusive(path, JSON.stringify({ key, run, owner, t: now, ...(alone ? { alone: true } : {}) }));
        taken.push(path);
      }
    } catch (e) {
      for (const path of taken) { try { unlinkSync(path); } catch { /* already gone */ } }
      throw e;
    }
    return { ok: true };
  }, { owner, alive, waitMs });
}

// For ti resume. keys are the run's resources as its settings name them. Under the mutex: the old owner
// must be gone, the run must hold nothing its keys do not name, and any key it lost must be free. Then
// every lock of the run gets the new owner and the lost ones are taken again, in one step.
export function reclaimLocks(dir, run, { keys, owner, alive = defaultAlive, waitMs }) {
  const all = [runKey(run), ...keys];
  return withMutex(dir, () => {
    const existing = readAll(dir);
    if (existing.some((e) => e.lock === null)) {
      return { ok: false, reason: 'a lock file cannot be read, so its resource is unknown. See ti status, then free it with ti unlock.' };
    }
    // One run at a time: any lock of another run keeps this one from going on.
    const other = existing.find((e) => e.lock.run !== run);
    if (other) return { ok: false, reason: other.lock.alone ? `run ${other.lock.run} holds every lock until it is done` : `run ${other.lock.run} is going; one run at a time` };
    const mine = existing.filter((e) => e.lock.run === run);
    if (mine.some((e) => alive(e.lock.owner))) return { ok: false, reason: 'the run\'s owner is still alive' };
    const extra = mine.find((e) => !all.includes(e.key));
    if (extra) return { ok: false, reason: `the run holds ${extra.key}, which its settings do not name` };
    const missing = all.filter((k) => !mine.some((e) => e.key === k));
    for (const e of mine) {
      const tmp = join(dir, `${e.file}.tmp`);
      writeFileSync(tmp, JSON.stringify({ ...e.lock, owner }), { mode: 0o600 });
      renameSync(tmp, join(dir, e.file));
    }
    for (const k of missing) createExclusive(join(dir, fileOf(k)), JSON.stringify({ key: k, run, owner, t: new Date().toISOString() }));
    return { ok: true };
  }, { owner, alive, waitMs });
}

const sameOwner = (a, b) => isOwner(a) && isOwner(b) && a.pid === b.pid && a.bootId === b.bootId && a.start === b.start;

// The server's cleanup after a page start it stopped: the locks of that run held by that child process, once
// the child is dead. Any other run's locks, or a live owner's, are left alone. Answers how many were freed.
export function freeDeadChildLocks(dir, run, pid, { alive = defaultAlive, waitMs } = {}) {
  return withMutex(dir, () => {
    let n = 0;
    for (const e of readAll(dir)) {
      if (e.lock?.run === run && e.lock.owner?.pid === pid && !alive(e.lock.owner)) { unlinkSync(join(dir, e.file)); n += 1; }
    }
    return n;
  }, { alive, waitMs });
}

// The runner's own cleanup: only this run's locks held by this owner.
export function freeRunLocks(dir, run, { owner, alive = defaultAlive, waitMs } = {}) {
  return withMutex(dir, () => {
    for (const e of readAll(dir)) if (e.lock?.run === run && sameOwner(e.lock.owner, owner)) unlinkSync(join(dir, e.file));
  }, { owner, alive, waitMs });
}

// The operator's unlock. Each entry is one listLocks gave and the operator confirmed. Inside the mutex,
// a lock is freed only when it is still byte for byte what was confirmed and its owner is gone.
// blocked(lock) -> reason or null is asked here too, under the mutex just before each free, so a process
// of the lock's run that appeared while the operator was answering still keeps the lock.
export function unlockLocks(dir, confirmed, { alive = defaultAlive, waitMs, blocked } = {}) {
  return withMutex(dir, () => {
    const now = new Map(readAll(dir).map((e) => [e.key, e]));
    const freed = [];
    const skipped = [];
    for (const c of confirmed) {
      const e = now.get(c.key);
      if (!e) { skipped.push({ key: c.key, reason: 'no such lock' }); continue; }
      if (e.digest !== c.digest) { skipped.push({ key: c.key, reason: 'it changed since you confirmed; look again' }); continue; }
      if (e.lock && alive(e.lock.owner)) { skipped.push({ key: c.key, reason: 'its owner is alive' }); continue; }
      const why = e.lock && blocked ? blocked(e.lock) : null;
      if (why) { skipped.push({ key: c.key, reason: why }); continue; }
      unlinkSync(join(dir, e.file));
      freed.push(c.key);
    }
    return { freed, skipped };
  }, { alive, waitMs });
}
