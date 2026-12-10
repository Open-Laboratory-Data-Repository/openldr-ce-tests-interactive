// Starting a run from the page, and clearing an earlier install first. The page server holds one starter,
// shared by its loopback and Tailscale listeners, so one start or one removal happens at a time across both.
// A start runs `ti run` detached, exactly as the command line would, with --by naming who asked.
import { spawn as nodeSpawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadChecklistFolder } from './checklist.mjs';
import { REFUSED, lockKeys, locksText, runPlan, startBlockers, withModel } from './commands.mjs';
import { freeDeadChildLocks, freeRunLocks, takeLocks } from './locks.mjs';
import { localStamp } from './preflight.mjs';
import { readRun, writeRun } from './run-folder.mjs';
import { CLONE_MS, CLONE_MINUTES } from '../web/view.mjs';

const BIN = fileURLToPath(new URL('../bin/ti.mjs', import.meta.url));
const RUN_ID = /^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{4}-[a-z0-9-]+$/;
const CHECKLIST_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/;
const ROWS_MAX = 500;
const INSTALLS = ['clean', 'reuse'];


// The checklists the page can start: each folder of dir with a run block, with its agents' models and rows.
function brokenReason(e) {
  return e instanceof SyntaxError ? 'settings.json is not valid JSON' : 'its settings or checklist do not pass the checks; run ti run on it in a terminal to see why';
}

export function checklistList(dir) {
  let names;
  try { names = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { return []; }
  const out = [];
  for (const id of names) {
    if (!CHECKLIST_ID.test(id)) continue;
    let f;
    try { f = loadChecklistFolder(join(dir, id)); } catch (e) {
      // A folder with settings that do not load is shown with the reason, so it does not vanish unexplained.
      // Only a fixed reason: the loader's own message can quote settings values and paths on this computer.
      if (existsSync(join(dir, id, 'settings.json'))) out.push({ id, name: id, error: brokenReason(e) });
      continue;
    }
    if (!f.settings.run) continue;
    out.push({
      id,
      name: f.settings.name,
      agents: Object.fromEntries(Object.entries(f.settings.run.agents ?? {}).map(([a, s]) => [a, { model: s.model }])),
      sections: f.checklist.sections.map((s) => ({ letter: s.letter, title: s.title, rows: s.ids.map((rid) => ({ id: rid, step: f.checklist.rows.get(rid).step })) })),
    });
  }
  return out;
}

function underRoot(dir, root) {
  try { return dirname(realpathSync(dir)) === realpathSync(root); } catch { return false; }
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
let logCount = 0;

// Spawns `ti run <args>` detached, its output in a private log under stateDir/starts. Answers { id } only once
// started(id) says the run took its locks; a folder line alone proves only that the folder exists. A child
// that ends first answers what it printed. One that has not printed its run folder within cloneMs, or not
// started within waitMs of that line, is stopped (its process group, SIGTERM, then SIGKILL after stopMs), so it
// can no longer start once the answer is given.
export async function startRun({ args, stateDir, spawn = nodeSpawn, started, kill = (pid, sig) => process.kill(pid, sig), runsRoot = null, freeLocks = null, waitMs = 20000, cloneMs = CLONE_MS, stopMs = 5000, pollMs = 100 }) {
  const dir = join(stateDir, 'starts');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  logCount += 1;
  const log = join(dir, `${localStamp()}-${process.pid}-${logCount}.log`);
  const fd = openSync(log, 'wx', 0o600);
  let ended = false;
  let exitCode = null;
  let pid = null;
  try {
    // TI_KEEP_REFUSED: ti run exits REFUSED for a refusal, so the answer can be 409; a terminal ti run exits 1.
    const child = spawn(process.execPath, [BIN, ...args], { detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, TI_KEEP_REFUSED: '1' } });
    pid = child.pid ?? null;
    child.on('exit', (code) => { exitCode = code; ended = true; });
    child.on('error', () => { ended = true; });
    child.unref();
  } catch {
    ended = true;
  } finally {
    closeSync(fd);
  }
  const read = () => { try { return readFileSync(log, 'utf8'); } catch { return ''; } };
  const folderOf = (text) => {
    const nl = text.indexOf('\n');
    const first = nl >= 0 ? text.slice(0, nl).trim() : '';
    return isAbsolute(first) && RUN_ID.test(basename(first)) ? first : null;
  };
  const idOf = (text) => {
    const f = folderOf(text);
    return f ? basename(f) : null;
  };
  const said = (text) => text.trim().split('\n').filter((l) => !(isAbsolute(l.trim()) && RUN_ID.test(basename(l.trim())))).slice(0, 20).join('\n');
  const notStarted = { error: `The run did not start. See ${log}.`, log };
  // Until the run folder line, ti run is checking and cloning the checkout (cloneMs); the start limit (waitMs)
  // counts from that line, so a slow clone does not use it up.
  let deadline = Date.now() + cloneMs;
  let cloned = false;
  for (;;) {
    const id = idOf(read());
    if (id && !cloned) { cloned = true; deadline = Date.now() + waitMs; }
    if (id && started(id)) return { id };
    if (ended) {
      // One more look: the run may have taken its locks, or said why not, just before it ended.
      const text = read();
      const last = idOf(text);
      if (last && started(last)) return { id: last };
      const words = said(text);
      if (!words) return notStarted;
      return exitCode === REFUSED ? { error: words, log, refused: true } : { error: words, log };
    }
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  }
  const late = idOf(read());
  if (late && started(late)) return { id: late };
  // Stopped, and the answer waits for its exit: until then it could still take its locks.
  const signal = (sig) => { try { kill(-pid, sig); } catch (e) { if (e.code === 'ESRCH') ended = true; } };
  if (pid) {
    signal('SIGTERM');
    const stopBy = Date.now() + stopMs;
    while (!ended && Date.now() < stopBy) await sleep(pollMs);
    if (!ended) signal('SIGKILL');
    while (!ended) await sleep(pollMs);
  }
  const after = idOf(read());
  if (after && started(after)) return { id: after };
  // The child is gone and never took its locks. The run folder it printed says starting until told otherwise:
  // mark it failed, only if it is still starting (nothing else has written it since).
  // Only a folder right under the configured runs root, as its real path, is ever written.
  const folder = folderOf(read());
  if (folder && runsRoot && underRoot(folder, runsRoot)) {
    // The child may have taken its locks before it was stopped: free those it held, now that it is gone.
    if (freeLocks && pid) { try { freeLocks(basename(folder), pid); } catch { /* ti status shows them as stale */ } }
    try {
      if (readRun(folder).state === 'starting') writeRun(folder, { state: 'failed', failure: 'the start from the page was stopped: it did not take its locks in time', resumable: false });
    } catch { /* no run.json yet: the clone limit stopped it before the folder was whole */ }
  }
  return notStarted;
}

// One starter per server process. busy is 'start' or 'remove' while either is under way; the other waits
// its turn with a 409. A removal holds it from its first check to its last step.
// kitDir and roots are the server's own; the run it starts is given the same, so the page can show it.
export function createStarter({ checklistsDir, stateDir, kitDir, roots, deps, removal, launch, spawn }) {
  let busy = null;
  const busyText = () => (busy === 'start' ? `A run is starting. Copying its checkout can take up to ${CLONE_MINUTES} minutes.` : 'An install is being removed.');
  // A run has started once it has written its preflight, which it does only after its locks are all taken.
  // Its run lock alone is not enough: it is written first and is undone if another lock cannot be taken.
  const started = (id) => Boolean((() => { try { return readRun(join(roots.runs, id)).preflight; } catch { return null; } })());
  const launchRun = launch ?? ((args) => startRun({ args, stateDir, started, runsRoot: roots.runs, freeLocks: (id, pid) => freeDeadChildLocks(roots.locks, id, pid), ...(spawn ? { spawn, pollMs: 5 } : {}) }));
  const sameRoots = ['--runs', roots.runs, '--operator', roots.operator, ...(kitDir ? ['--kit', kitDir] : [])];
  const loadDeps = { ...deps, loadFolder: loadChecklistFolder };

  // The checklist folder a request names: only one the list shows.
  const folderOf = (id) => (typeof id === 'string' && CHECKLIST_ID.test(id) && checklistList(checklistsDir).some((c) => c.id === id && !c.error) ? join(checklistsDir, id) : null);
  const rowsOk = (rows) => rows === null || rows === undefined || (typeof rows === 'string' && rows.length <= ROWS_MAX);
  const bad = (error) => ({ status: 400, body: { error } });

  // Lock ports taken by something other than the install's own containers: the reuse view of the environment
  // probes only those, so a removal would leave them taken and the start would still be refused.
  async function notFreed(env) {
    if (!env) return [];
    const lines = await deps.inTheWay(env, { install: 'reuse' });
    return lines.filter((l) => /^port \d+ is taken$/.test(l)).map((l) => `${l}, and removing the install will not free it`);
  }

  async function preview({ checklist, rows = null, install = 'clean' } = {}) {
    const dir = folderOf(checklist);
    if (!dir) return { status: 404, body: { error: 'no such checklist' } };
    if (!rowsOk(rows) || !INSTALLS.includes(install)) return bad('bad rows or install');
    const plan = runPlan({ checklistDir: dir, rows, install, deps: loadDeps });
    if (plan.error) return { status: 200, body: { chosen: [], setup: [], blockers: [plan.error], removal: null } };
    const { run, scope, folder } = plan;
    const blockers = [];
    if (install === 'reuse' && !scope) blockers.push('Reuse needs some rows.');
    const found = await startBlockers({ run, install, roots, deps });
    blockers.push(...found.blockers);
    let offer = install === 'clean' && found.obstacles.length ? await removal.plan(run.environment) : null;
    if (offer) {
      const left = await notFreed(run.environment);
      if (left.length) offer = { ...offer, blockers: [...offer.blockers, ...left] };
    }
    return { status: 200, body: { chosen: scope ? scope.chosen : [...folder.checklist.ids], setup: scope ? scope.setup : [], blockers, removal: offer } };
  }

  // agent and model: the run Remove and start goes on to; checked first, so nothing is removed for a start
  // that would then be refused.
  async function remove({ checklist, token, agent, model } = {}) {
    const dir = folderOf(checklist);
    if (!dir) return { status: 404, body: { error: 'no such checklist' } };
    if (typeof token !== 'string') return bad('no token');
    if (model !== undefined && model !== null && (typeof model !== 'string' || !MODEL.test(model))) return bad('bad model');
    if (busy) return { status: 409, body: { error: busyText() } };
    busy = 'remove';
    try {
      const plan = runPlan({ checklistDir: dir, deps: loadDeps });
      if (plan.error) return { status: 409, body: { error: plan.error } };
      const run = plan.run;
      if (typeof agent !== 'string' || !Object.hasOwn(run.agents ?? {}, agent)) return bad('not an agent of this checklist');
      const probe = deps.probeOk(agent, withModel(run, agent, model ?? run.agents[agent].model), deps.prepareHome(agent, roots.homes));
      if (probe) return { status: 409, body: { error: `Not removed: ${probe}` } };
      const left = await notFreed(run.environment);
      if (left.length) return { status: 409, body: { error: left.map((l) => `Not removed: ${l}`).join('\n') } };
      if (run.environment) {
        const kit = deps.kitBusy();
        if (kit) return { status: 409, body: { error: `Not removed: the kit run is going: ${kit}` } };
      }
      // No run may hold any lock, and the removal holds the environment's locks on disk until it is done,
      // so a ti run or ti resume from a terminal cannot begin on it meanwhile.
      const owner = deps.owner();
      const id = `removal-${localStamp().replace(/[-:]/g, '').replace('T', '-')}`;
      let taken;
      try { taken = takeLocks(roots.locks, lockKeys(run), { run: id, owner, alive: deps.alive, alone: true }); } catch (e) { taken = { ok: false, reason: e.message, held: [] }; }
      if (!taken.ok) return { status: 409, body: { error: locksText(taken, 'Not removed') } };
      try {
        const r = await removal.remove(run.environment, token);
        return { status: r.status, body: r };
      } finally {
        try { freeRunLocks(roots.locks, id, { owner, alive: deps.alive }); } catch { /* ti status shows it */ }
      }
    } finally {
      busy = null;
    }
  }

  async function start({ checklist, agent, model, rows = null, install = 'clean' } = {}, by) {
    const dir = folderOf(checklist);
    if (!dir) return { status: 404, body: { error: 'no such checklist' } };
    if (!rowsOk(rows) || !INSTALLS.includes(install)) return bad('bad rows or install');
    if (model !== undefined && model !== null && (typeof model !== 'string' || !MODEL.test(model))) return bad('bad model');
    if (busy) return { status: 409, body: { error: busyText() } };
    busy = 'start';
    try {
      const plan = runPlan({ checklistDir: dir, rows, install, deps: loadDeps });
      if (plan.error) return { status: 409, body: { error: plan.error } };
      const { run } = plan;
      if (typeof agent !== 'string' || !Object.hasOwn(run.agents ?? {}, agent)) return bad('not an agent of this checklist');
      if (install === 'reuse' && !plan.scope) return { status: 409, body: { error: 'Reuse needs some rows.' } };
      const found = await startBlockers({ run, agent, model: model ?? undefined, install, roots, deps });
      if (found.blockers.length) return { status: 409, body: { error: found.blockers.join('\n') } };
      const args = ['run', dir, '--agent', agent];
      if (model) args.push('--model', model);
      if (rows !== null && rows !== undefined) args.push('--rows', rows);
      args.push(install === 'reuse' ? '--reuse' : '--clean', '--by', by, ...sameRoots);
      const r = await launchRun(args);
      if (r.id) return { status: 201, body: { id: r.id } };
      // ti run refused on its own check (a race with another start, the kit run): a conflict, as the server's own.
      return r.refused ? { status: 409, body: { error: r.error } } : { status: 500, body: { error: r.error, log: r.log } };
    } finally {
      busy = null;
    }
  }

  return { list: () => checklistList(checklistsDir), preview, remove, start };
}
