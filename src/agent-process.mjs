// Runs one agent in its own process group: input on stdin, JSON lines from stdout, cleaned stderr
// lines, a wall clock, and a list of anything left in the group when the agent exits. Only this
// group is ever signalled.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, appendFileSync } from 'node:fs';
import { secretLines } from './results.mjs';

const STDOUT_LINE_MAX = 1024 * 1024;
const STDERR_LINE_MAX = 64 * 1024;
const NL = Buffer.from('\n');
const PIPE_WAIT_MS = 2000;

// Splits a byte stream on "\n" without holding more than max bytes of one line. A longer line is
// reported once, by its full size, when it ends.
export function lineSplitter(max, onLine, onOver) {
  let parts = [];
  let held = 0;
  let skipping = false;
  let skipped = 0;
  return {
    push(chunk) {
      let rest = chunk;
      for (;;) {
        const i = rest.indexOf(10);
        if (i < 0) {
          if (skipping) skipped += rest.length;
          else if (rest.length) {
            parts.push(rest);
            held += rest.length;
            if (held > max) { skipping = true; skipped = held; parts = []; held = 0; }
          }
          return;
        }
        const part = rest.subarray(0, i);
        if (skipping) {
          onOver(skipped + part.length);
          skipping = false;
          skipped = 0;
        } else {
          const line = parts.length ? Buffer.concat([...parts, part]) : part;
          parts = [];
          held = 0;
          if (line.length > max) onOver(line.length); else onLine(line);
        }
        rest = rest.subarray(i + 1);
      }
    },
    end() {
      if (skipping) onOver(skipped);
      else if (held) onLine(Buffer.concat(parts));
      parts = [];
      held = 0;
      skipping = false;
    },
  };
}

// Live members of a process group from /proc/<pid>/stat: field 5 is the group, field 22 the start time
// (zombies left out).
function readGroup(pgid, procRoot) {
  const out = [];
  let names = [];
  try { names = readdirSync(procRoot); } catch { return out; }
  for (const n of names) {
    if (!/^[0-9]+$/.test(n)) continue;
    let stat;
    try { stat = readFileSync(`${procRoot}/${n}/stat`, 'utf8'); } catch { continue; }
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (Number(f[2]) === pgid && f[0] !== 'Z') out.push({ pid: Number(n), start: f[19] });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

export function groupMembers(pgid, procRoot = '/proc') {
  return readGroup(pgid, procRoot).map((m) => m.pid);
}

// "pid:start" for each member: a process is the same one only if both match.
export function groupIdentities(pgid, procRoot = '/proc') {
  return new Set(readGroup(pgid, procRoot).map((m) => `${m.pid}:${m.start}`));
}

// The group is still the agent's own only while a member seen before is alive. A group ID cannot be
// reused while any member of the old group lives, so one known member proves continuity.
export function sameGroup(pgid, known, procRoot = '/proc') {
  return readGroup(pgid, procRoot).some((m) => known.has(`${m.pid}:${m.start}`));
}

// Processes that may still work for a run, for resume and unlock to wait on. A process counts when its
// environment holds exactly TI_RUN=<runDir> (every agent and its children inherit it, so this finds a
// worker whose leader is gone, or one started before the leader's identity was saved), or when it is in
// the open attempt's process group on this boot and started no earlier than that leader. Zombies and
// this process are left out. A process of another user cannot be read and cannot be the run's.
export function runWorkers(runDir, { procRoot = '/proc', open, self = process.pid, boot } = {}) {
  const want = `TI_RUN=${runDir}`;
  const found = new Map();
  let names = [];
  try { names = readdirSync(procRoot); } catch { return []; }
  for (const n of names) {
    if (!/^[0-9]+$/.test(n) || Number(n) === self) continue;
    let env;
    try { env = readFileSync(`${procRoot}/${n}/environ`, 'latin1'); } catch { continue; }
    if (!env.split('\0').includes(want)) continue;
    let stat;
    try { stat = readFileSync(`${procRoot}/${n}/stat`, 'utf8'); } catch { continue; }
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (f[0] === 'Z') continue;
    found.set(Number(n), { pid: Number(n), start: Number(f[19]) });
  }
  const p = open?.process;
  if (Number.isInteger(p?.pid) && Number.isInteger(p?.start)) {
    let now = boot;
    if (now === undefined) { try { now = readFileSync(`${procRoot}/sys/kernel/random/boot_id`, 'utf8').trim(); } catch { now = null; } }
    if ((p.bootId ?? null) === now) {
      for (const m of readGroup(p.pid, procRoot)) {
        if (m.pid !== self && Number(m.start) >= p.start) found.set(m.pid, { pid: m.pid, start: Number(m.start) });
      }
    }
  }
  return [...found.values()].sort((a, b) => a.pid - b.pid);
}

export function startAgent({
  bin, args = [], env, cwd, input = '', keepInput = false, limitMs, graceMs = 120000, rawStdout, rawStderr, procRoot = '/proc',
  onJson = () => {}, onUnreadable = () => {}, onStderr = () => {},
}) {
  const child = spawn(bin, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const pgid = child.pid;
  // With keepInput the first input is written and stdin stays open for send() until endInput().
  let inputOpen = false;
  const endInput = () => { if (inputOpen) { inputOpen = false; child.stdin.end(); } };
  // 'written' once the pipe took the whole line (the write callback), 'failed' when the input is closed
  // or the write errors. A queued write under backpressure resolves only when it completes.
  const send = (text) => new Promise((resolve) => {
    if (!inputOpen || child.stdin.destroyed) { resolve('failed'); return; }
    child.stdin.write(text, (err) => resolve(err ? 'failed' : 'written'));
  });
  child.stdin.on('close', () => { inputOpen = false; });
  let timedOut = false;
  let stopped = null;
  let finished = false;
  let killTimer = null;

  // Signals only the agent's own group, and only while a member known to be of it still lives.
  const known = new Set();
  const learn = () => { if (pgid) for (const id of groupIdentities(pgid, procRoot)) known.add(id); };
  learn();
  const signal = (sig) => {
    if (!pgid || pgid <= 1 || !sameGroup(pgid, known, procRoot)) return;
    try { process.kill(-pgid, sig); } catch { /* the group is gone */ }
  };
  // After an explicit stop or the wall clock, SIGKILL follows the grace even when the leader has
  // already exited, so a worker that ignores SIGTERM does not outlive the stop.
  let killed = null;
  let killFired = false;
  const killedNow = new Promise((r) => { killed = r; });
  const stop = (reason = 'stopped') => {
    if (finished || stopped) return;
    stopped = reason;
    // Workers the agent started are learned only while a member known since the spawn still lives, from
    // one snapshot: the same scan proves continuity and names the members.
    if (pgid) {
      const snap = readGroup(pgid, procRoot);
      if (snap.some((m) => known.has(`${m.pid}:${m.start}`))) for (const m of snap) known.add(`${m.pid}:${m.start}`);
    }
    signal('SIGTERM');
    killTimer = setTimeout(() => { killFired = true; signal('SIGKILL'); killed(); }, graceMs);
  };
  // A raw copy that cannot be written stops the agent through the normal stop; done reports its code.
  // The copy is kept line by line: a line the secret check (secretLines) flags and a line too long to
  // check are replaced with a marker. It is a pattern check, so a value it does not recognise can pass.
  let rawError = null;
  const write = (path, data) => {
    if (rawError) return;
    try { appendFileSync(path, data, { mode: 0o600 }); } catch (e) {
      rawError = /^[A-Z0-9_]+$/.test(e?.code ?? '') ? e.code : 'error';
      stop('raw output could not be written');
    }
  };
  const rawCopy = (path, max) => (path ? lineSplitter(max, (buf) => {
    write(path, secretLines(buf.toString('utf8')).length ? `[a line the secret check flagged, ${buf.length} bytes, was not kept]\n` : Buffer.concat([buf, NL]));
  }, (size) => write(path, `[a line over ${size} bytes was not kept]\n`)) : { push() {}, end() {} });
  const rawOut = rawCopy(rawStdout, STDOUT_LINE_MAX);
  const rawErr = rawCopy(rawStderr, STDERR_LINE_MAX);
  const limitTimer = limitMs ? setTimeout(() => { timedOut = true; stop('time limit'); }, limitMs) : null;
  // A handler that throws (the event log cannot be written) stops the agent the same way; later lines are dropped.
  let sinkError = null;
  const guard = (fn) => (...args) => {
    if (sinkError) return;
    try { fn(...args); } catch (e) {
      sinkError = /^[A-Z0-9_]+$/.test(e?.code ?? '') ? e.code : 'error';
      stop('the events could not be written');
    }
  };
  const json = guard(onJson);
  const unreadable = guard(onUnreadable);
  const stderr = guard(onStderr);

  const out = lineSplitter(STDOUT_LINE_MAX, (buf) => {
    const s = buf.toString('utf8');
    if (s.trim() === '') return;
    let obj;
    try { obj = JSON.parse(s); } catch { unreadable(buf.length); return; }
    json(obj, buf.length);
  }, unreadable);
  const err = lineSplitter(STDERR_LINE_MAX, (buf) => stderr(buf.toString('utf8'), buf.length), (size) => stderr(null, size));

  const done = new Promise((resolve, reject) => {
    child.on('error', (e) => {
      if (finished) return;
      finished = true;
      clearTimeout(limitTimer);
      clearTimeout(killTimer);
      reject(e);
    });
    if (!pgid) return;
    let outClosed = false;
    let errClosed = false;
    child.stdout.on('data', (c) => {
      rawOut.push(c);
      out.push(c);
    });
    child.stderr.on('data', (c) => {
      rawErr.push(c);
      err.push(c);
    });
    child.stdout.on('close', () => { outClosed = true; });
    child.stderr.on('close', () => { errClosed = true; });
    child.on('exit', (code, sig) => {
      clearTimeout(limitTimer);
      // A survivor may still hold the pipes: wait a little for them, then read what came.
      const started = Date.now();
      const report = () => resolve({ code, signal: sig, timedOut, stopped, rawError, sinkError, survivors: readGroup(pgid, procRoot).map((m) => ({ pid: m.pid, start: Number(m.start) })) });
      const finish = async () => {
        if (!(outClosed && errClosed) && Date.now() - started < PIPE_WAIT_MS) { setTimeout(finish, 20); return; }
        finished = true;
        child.stdout.destroy();
        child.stderr.destroy();
        out.end();
        err.end();
        rawOut.end();
        rawErr.end();
        // Any member counts: the leader has just exited, so a member now is one of the agent's own.
        if (stopped && groupMembers(pgid, procRoot).length > 0) {
          // The stop is over when the group is empty, or at the group's SIGKILL after the grace, whichever is
          // first; after the SIGKILL, give the kernel a moment to reap. Empty means no member at all, so a
          // process the agent starts only on SIGTERM is waited for too. A group ID is not reused while any
          // member lives, and the grace caps the wait in any case.
          while (!killFired && groupMembers(pgid, procRoot).length > 0) await new Promise((r) => setTimeout(r, 50));
          if (killFired) {
            await killedNow;
            for (let i = 0; i < 50 && groupMembers(pgid, procRoot).length; i += 1) await new Promise((r) => setTimeout(r, 20));
          } else clearTimeout(killTimer);
        } else clearTimeout(killTimer);
        report();
      };
      finish();
    });
  });
  child.stdin.on('error', () => { /* the agent closed its input */ });
  if (pgid && keepInput) { inputOpen = true; child.stdin.write(input); } else if (pgid) child.stdin.end(input);

  return { pid: child.pid, pgid, done, stop, send, endInput };
}
