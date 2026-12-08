// Checks made before a run starts, and before each row: is the kit's own run going, and is anything of
// an install already in the way. Reads only; never signals, stops or removes anything.
import { readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { execFile } from 'node:child_process';
import { kitAlive } from './kit-run.mjs';
import { parseProgress } from './progress.mjs';
import { problems, unscoredIds, stoppedAt } from './results.mjs';
import { parseChecklist } from './checklist.mjs';
import { expandHome, isInside } from './paths.mjs';

const RECENT_MS = 30 * 60000;
const pad = (n) => String(n).padStart(2, '0');

// Local time the way `date +%Y-%m-%dT%H:%M:%S` writes it, as the kit's progress log has it.
export function localStamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function stampTime(t) {
  const [y, mo, d, h, mi, s] = t.split(/[-T:]/).map(Number);
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

// A file's text, null when it is not there. Any other failure is thrown: a file that cannot be read
// proves nothing about the kit.
function readOrNull(path) {
  try { return readFileSync(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}

// Why the kit's own run in kitDir may be going, or null when it is idle. Any kit runner process on this
// machine counts, wherever its folder is. A file that cannot be read counts as busy.
export function kitBusy({ kitDir, procRoot = '/proc', now = new Date() }) {
  if (kitAlive({ procRoot })) return 'a kit runner process is alive';
  const logPath = join(kitDir, 'claude-cli.log');
  let log;
  let md;
  try {
    log = readOrNull(logPath);
    md = readOrNull(join(kitDir, 'results.md'));
  } catch (e) {
    return `a file of its run cannot be read (${e.code ?? e.message})`;
  }
  if (log !== null) {
    let moved = -Infinity;
    try { moved = statSync(logPath).mtimeMs; } catch { /* gone since it was read: its lines still count */ }
    const stamped = parseProgress(log).lines.filter((l) => l.t);
    if (stamped.length) moved = Math.max(moved, stampTime(stamped.at(-1).t));
    if (now.getTime() - moved < RECENT_MS) return 'its progress log moved in the last 30 minutes';
  }
  // Results with no Stopped at are finished only when every row of the kit's checklist snapshot has one
  // whole line with a known score. Anything less is not known to be finished.
  if (md !== null && stoppedAt(md).trim() === '') {
    let ids = [];
    try { ids = parseChecklist(readOrNull(join(kitDir, 'checklist.md')) ?? '').ids; } catch (e) {
      return `its checklist snapshot cannot be read (${e.code ?? e.message})`;
    }
    if (ids.length === 0) return 'its results have no Stopped at and its checklist snapshot is missing, so it is not known to be finished';
    const bad = problems(md, ids);
    if (bad.length) return `its results are not whole: ${bad.slice(0, 3).join('; ')}`;
    if (unscoredIds(md, ids).length) return 'its results have unscored rows and no Stopped at';
  }
  return null;
}

// True when something answers on the port, on 127.0.0.1 or ::1. Only a refused connection counts as free.
function portOn(host, port, timeoutMs) {
  return new Promise((done) => {
    const s = connect({ host, port });
    const finish = (taken) => { s.destroy(); done(taken); };
    s.setTimeout(timeoutMs, () => finish(true));
    s.once('connect', () => finish(true));
    s.once('error', (e) => finish(!['ECONNREFUSED', 'EADDRNOTAVAIL', 'ENETUNREACH', 'EAFNOSUPPORT'].includes(e.code)));
  });
}

export async function portTaken(port, { timeoutMs = 1000 } = {}) {
  return (await portOn('127.0.0.1', port, timeoutMs)) || (await portOn('::1', port, timeoutMs));
}

// Names of the containers, running or not, that docker compose made from a folder inside dir.
export function containersUnder(dir) {
  const format = '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}';
  return new Promise((done, fail) => {
    execFile('docker', ['ps', '-a', '--format', format], { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      const names = [];
      for (const l of stdout.split('\n')) {
        const [name, wd = ''] = l.split('\t');
        if (name && wd && isInside(wd, dir)) names.push(name);
      }
      done(names);
    });
  });
}

// One line for each thing of an earlier install that is still here. Locked folders may exist: only the
// paths the environment names as absent must be gone. A listing that fails is an obstacle, not a pass.
export async function environmentInTheWay(env, { exists = existsSync, portTaken: taken = portTaken, containersUnder: under = containersUnder } = {}) {
  if (!env) return [];
  const out = [];
  for (const p of env.absent?.paths ?? []) if (exists(expandHome(p))) out.push(`${p} exists`);
  for (const port of env.lock?.ports ?? []) if (await taken(port)) out.push(`port ${port} is taken`);
  for (const folder of env.absent?.containersFrom ?? []) {
    let names;
    try { names = await under(expandHome(folder)); } catch (e) {
      out.push(`containers could not be listed: ${e.message}`);
      continue;
    }
    for (const n of names) out.push(`container ${n} belongs to an install under ${folder}`);
  }
  return out;
}
