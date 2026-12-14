// Starts and stops the model engine for a run of the local tester. The engine is started only from the
// checklist's own "start" command, and stopped only by the process ID this module started.
import { spawn as nodeSpawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expandHome } from './paths.mjs';
import { fill } from './run-folder.mjs';
import { portTaken as realPortTaken } from './preflight.mjs';
import { ownerNow, ownerAlive } from './owner.mjs';

const SPARE_KB = 6 * 1024 * 1024;
// The engine inherits only plain variables: no key, no token, and no TI_RUN, so it is never taken for a
// worker of the run.
const PLAIN = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_[A-Z]+|TZ|TMPDIR|XDG_RUNTIME_DIR|LD_LIBRARY_PATH)$/;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function memAvailableKb() {
  const m = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync('/proc/meminfo', 'utf8'));
  return m ? Number(m[1]) : Infinity;
}

export const portOf = (url) => {
  const u = new URL(url);
  return Number(u.port || (u.protocol === 'https:' ? 443 : 80));
};
export const modelsUrl = (url) => new URL('/v1/models', url).href;

// Makes the key file when it is missing: a random key only this computer knows.
export function ensureKey(keyFile) {
  if (!keyFile) return null;
  const path = expandHome(keyFile);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${randomBytes(24).toString('hex')}\n`, { mode: 0o600 });
  }
  return path;
}

// a: the checklist's run.agents.local. Returns { pid, owner }, or null when the settings name no start
// command (the operator runs the engine).
export async function startEngine(a, {
  stateDir, base = process.env, availableKb = memAvailableKb, spawn = nodeSpawn, portTaken = realPortTaken, waitMs = 120000, pollMs = 1000, onSpawn = null,
} = {}) {
  if (!Array.isArray(a.start) || a.start.length === 0) return null;
  const port = portOf(a.url);
  if (await portTaken(port)) throw new Error(`port ${port} is in use: another model engine or program holds it`);
  const modelFile = a.modelFile ? expandHome(a.modelFile) : null;
  // The file that lets the model read pictures, when the settings name one.
  const mmprojFile = a.mmprojFile ? expandHome(a.mmprojFile) : null;
  if (mmprojFile && !existsSync(mmprojFile)) throw new Error(`the picture model file ${mmprojFile} is missing`);
  if (modelFile) {
    if (!existsSync(modelFile)) throw new Error(`the model file ${modelFile} is missing`);
    const needKb = Math.ceil((statSync(modelFile).size + (mmprojFile ? statSync(mmprojFile).size : 0)) / 1024) + SPARE_KB;
    const haveKb = availableKb();
    if (needKb > haveKb) throw new Error(`not enough free memory for the model: it needs about ${Math.ceil(needKb / 1048576)} GB and ${Math.floor(haveKb / 1048576)} GB is free`);
  }
  const keyFile = ensureKey(a.keyFile);
  const state = expandHome(stateDir);
  mkdirSync(join(state, 'local-engine'), { recursive: true, mode: 0o700 });
  const values = { MODEL_FILE: modelFile ?? '', MMPROJ_FILE: mmprojFile ?? '', KEY_FILE: keyFile ?? '', STATE: state };
  // Only a word written with ~ is a path to expand: expandHome would turn a flag into a path.
  const word = (w) => { const f = fill(String(w), values); return f === '~' || f.startsWith('~/') ? expandHome(f) : f; };
  const [bin, ...args] = a.start.map(word);
  const env = {};
  for (const [k, v] of Object.entries(base)) if (PLAIN.test(k) && typeof v === 'string') env[k] = v;
  const logPath = join(state, 'local-engine', 'engine.log');
  const logFd = openSync(logPath, 'w', 0o600);
  let child;
  try {
    // Its own process group, so stopping the run's agent group never reaches it.
    child = spawn(bin, args, { env, detached: true, stdio: ['ignore', logFd, logFd] });
  } finally {
    closeSync(logFd);
  }
  let exited = null;
  child.once('exit', (code, signal) => { exited = signal ?? `exit code ${code}`; });
  const failed = new Promise((done) => child.once('error', (e) => { exited = e.message; done(); }));
  await Promise.race([new Promise((done) => child.once('spawn', done)), failed]);
  const lastLog = () => { try { return readFileSync(logPath, 'utf8').slice(-600).trim(); } catch { return ''; } };
  if (exited) throw new Error(`the model engine stopped before it answered (${exited}): ${lastLog()}`);
  const handle = { pid: child.pid, owner: ownerNow({ pid: child.pid }) };
  // Told at once, so a caller killed while the engine loads has already saved who to stop.
  if (onSpawn) onSpawn(handle);
  child.unref();
  const end = Date.now() + waitMs;
  for (;;) {
    if (exited) throw new Error(`the model engine stopped before it answered (${exited}): ${lastLog()}`);
    try {
      // llama-server answers /v1/models only with the key (Bonsai), so the check sends it.
      const key = keyFile && existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '';
      const res = await fetch(modelsUrl(a.url), { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(Math.max(pollMs, 2000)) });
      if (res.ok) return handle;
    } catch { /* not up yet */ }
    if (Date.now() > end) {
      await stopEngine(handle);
      throw new Error(`the model engine did not answer at ${modelsUrl(a.url)} in ${Math.round(waitMs / 1000)} s: ${lastLog()}`);
    }
    await sleep(pollMs);
  }
}

// Stops the engine this module started, and only while that PID is still the same process.
export async function stopEngine(handle, { kill = (pid, sig) => process.kill(pid, sig), alive = ownerAlive, waitMs = 10000 } = {}) {
  if (!handle || !alive(handle.owner)) return;
  // The engine leads its own process group (it was started detached), so the group is signalled.
  try { kill(-handle.pid, 'SIGTERM'); } catch { return; }
  const end = Date.now() + waitMs;
  while (alive(handle.owner)) {
    if (Date.now() > end) { try { kill(-handle.pid, 'SIGKILL'); } catch { /* gone */ } break; }
    await sleep(100);
  }
  for (let i = 0; i < 20 && alive(handle.owner); i += 1) await sleep(100);
}
