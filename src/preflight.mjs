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

export async function portTaken(port, { timeoutMs = 1000, hosts = ['127.0.0.1', '::1'] } = {}) {
  for (const h of hosts) if (await portOn(h, port, timeoutMs)) return true;
  return false;
}

// Names of the containers, running or not, that docker compose made from a folder inside dir.
// execEnv: the environment docker runs with; left out, the server's own.
export function containersUnder(dir, execEnv) {
  const format = '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}';
  return new Promise((done, fail) => {
    execFile('docker', ['ps', '-a', '--format', format], { timeout: 15000, env: execEnv }, (err, stdout, stderr) => {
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

// The published mappings in a docker ps Ports column, one per host port:
// "0.0.0.0:8082->80/tcp, [::]:8082->80/tcp, 127.0.0.1:3100-3101->3100-3101/udp". Unpublished ports are left out.
export function parsePorts(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/([^\s,]*):(\d+)(?:-(\d+))?->[^/\s,]+\/(\w+)/g)) {
    const host = m[1].replace(/^\[|\]$/g, '') || '::';
    const from = Number(m[2]);
    const to = m[3] ? Number(m[3]) : from;
    for (let n = from; n <= to && n - from < 1000; n += 1) out.push({ host, port: n, proto: m[4] });
  }
  return out;
}

// The small fixed environment every docker call of a removal runs with: one pinned connection, DOCKER_HOST,
// and no DOCKER_CONTEXT or other variable of the server's own that could point docker somewhere else.
export function dockerEnv(host) {
  const env = Object.fromEntries(['PATH', 'HOME', 'DOCKER_CONFIG', 'XDG_RUNTIME_DIR'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  return { ...env, DOCKER_HOST: host };
}

// The docker connection the server's own settings point at, resolved once, in docker's own order: an explicit
// DOCKER_CONTEXT first, then DOCKER_HOST, then the chosen context's endpoint.
export function dockerTarget() {
  if (!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST) return Promise.resolve(process.env.DOCKER_HOST);
  return new Promise((done, fail) => {
    execFile('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { timeout: 15000 }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      const host = stdout.trim();
      if (!host) { fail(new Error('the current context names no endpoint')); return; }
      done(host);
    });
  });
}

// The loopback hosts portTaken probes, each with the published hosts that reach it.
const LOOPBACK = { '127.0.0.1': ['0.0.0.0', '127.0.0.1'], '::1': ['::', '::1'] };

// The mappings that running containers docker compose made from a folder inside dir publish.
export function publishedPortsUnder(dir, execEnv) {
  const format = '{{.Ports}}\t{{.Label "com.docker.compose.project.working_dir"}}';
  return new Promise((done, fail) => {
    execFile('docker', ['ps', '--format', format], { timeout: 15000, env: execEnv }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      const maps = [];
      for (const l of stdout.split('\n')) {
        const [p = '', wd = ''] = l.split('\t');
        if (wd && isInside(wd, dir)) maps.push(...parsePorts(p));
      }
      done(maps);
    });
  });
}

// One line for each thing of an earlier install that is still here. Locked folders may exist: only the
// paths the environment names as absent must be gone. A listing that fails is an obstacle, not a pass.
// Under reuse the install is wanted: its paths and containers are not obstacles, and a lock port that answers
// is the install's own when one of its containers publishes it. A missing install folder is the obstacle.
export async function environmentInTheWay(env, { install = 'clean', exists = existsSync, portTaken: taken = portTaken, containersUnder: under = containersUnder, publishedPortsUnder: published = publishedPortsUnder, dockerTarget: target = dockerTarget } = {}) {
  if (!env) return [];
  if (install === 'reuse') return reuseInTheWay(env, { exists, taken, published, target });
  const out = [];
  // A manual path (the desktop app) is never removed by the tool: it stands in the way until the operator removes it.
  const manual = env.manual ?? [];
  const isManual = (p) => manual.some((m) => expandHome(m) === expandHome(p));
  for (const p of env.absent?.paths ?? []) if (!isManual(p) && exists(expandHome(p))) out.push(`${p} exists`);
  for (const p of manual) if (exists(expandHome(p))) out.push(`${p} is the desktop app: remove it yourself, then check again`);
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

async function reuseInTheWay(env, { exists, taken, published, target }) {
  const out = [];
  const maps = [];
  // A mapping proves a local port is the install's own only when docker runs on this computer: a remote or
  // unknown connection lists another machine's ports, so then every lock port is probed as it is.
  let host = null;
  try { host = String(await target()); } catch { host = null; }
  const local = host?.startsWith('unix://') ? dockerEnv(host) : null;
  for (const folder of env.absent?.containersFrom ?? []) {
    if (!exists(expandHome(folder))) { out.push(`nothing to reuse: ${folder} does not exist`); continue; }
    if (!local) continue;
    try { maps.push(...await published(expandHome(folder), local)); } catch (e) { out.push(`containers could not be listed: ${e.message}`); }
  }
  // A loopback host is the install's own only where a running container publishes that TCP port to it.
  for (const port of env.lock?.ports ?? []) {
    const ownTo = (via) => maps.some((m) => m.proto === 'tcp' && m.port === port && via.includes(m.host));
    const hosts = Object.keys(LOOPBACK).filter((h) => !ownTo(LOOPBACK[h]));
    if (hosts.length && await taken(port, { hosts })) out.push(`port ${port} is taken`);
  }
  return out;
}
