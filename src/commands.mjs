// The ti commands: run, resume, stop, status, unlock, probe, admit and finish. Each takes its outside effects as
// deps (realDeps() gives the real ones), so the tests drive every path without a real agent or kit.
// bin/ti.mjs only parses arguments.
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, resolve, basename, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { loadChecklistFolder, parseChecklist, withProfile } from './checklist.mjs';
import { createRunFolder, readRun, writeRun } from './run-folder.mjs';
import { takeLocks, reclaimLocks, freeRunLocks, listLocks, unlockLocks, resourceKey, locksFree } from './locks.mjs';
import { runChecklist } from './runner.mjs';
import { startEngine, stopEngine, portOf } from './engine.mjs';
import { probeLocal, probeLocalOk } from './probe-local.mjs';
import { kitBusy, environmentInTheWay } from './preflight.mjs';
import { ownerNow, ownerAlive } from './owner.mjs';
import { prepareHome } from './agent-home.mjs';
import { probeAgent, probeCommand, probeFingerprint, probePassed, PROBE_PROMPT } from './probe.mjs';
import { runWorkers } from './agent-process.mjs';
import { admit, finish } from './admit.mjs';
import { unscoredIds, stoppedAt, writeStoppedAt } from './results.mjs';
import { writeApplied } from './control.mjs';
import { expandHome } from './paths.mjs';
import { scopeOf, parseRows, resolveScope } from './scope.mjs';

export const DEFAULT_ROOTS = {
  runs: '~/tests-interactive/runs',
  operator: '~/tests-interactive/operator',
  locks: '~/tests-interactive/locks',
  homes: '~/tests-interactive/agent-home',
};

// A root left undefined keeps its default.
export const expandRoots = (roots = {}) => Object.fromEntries(Object.entries({ ...DEFAULT_ROOTS, ...Object.fromEntries(Object.entries(roots).filter(([, v]) => v !== undefined)) }).map(([k, v]) => [k, expandHome(v)]));

const readRunOrNull = (dir) => { try { return readRun(dir); } catch { return null; } };

// The run folder a path names, as one spelling: <runs root>/<id>. A link or another path to the same
// folder gives the same ID and path, so one run never holds two sets of locks or two TI_RUN values.
function runFolderOf(runDir, roots) {
  let real;
  let root;
  try { real = realpathSync(resolve(runDir)); } catch { return { error: `There is no run at ${resolve(runDir)}.` }; }
  try { root = realpathSync(roots.runs); } catch { root = null; }
  if (!root || dirname(real) !== root) return { error: `${resolve(runDir)} is not a run folder under ${roots.runs}.` };
  const id = basename(real);
  return { id, dir: join(roots.runs, id) };
}

// Has the probe passed for exactly this setup? The fingerprint is built the way runProbe builds it.
function probeStatus(agent, run, home) {
  if (agent === 'local') return probeLocalOk(run.agents.local, home);
  const cwd = mkdtempSync(join(tmpdir(), 'ti-check-'));
  try {
    const c = probeCommand(agent, { run, home, cwd, prompt: PROBE_PROMPT });
    const fp = probeFingerprint(agent, { bin: c.bin, args: c.args, home, env: c.env, cwd });
    return probePassed(home, fp) ? null : `the ${agent} configuration check has not passed for this setup. Run ti probe ${agent} first.`;
  } catch (e) {
    return `the ${agent} configuration check could not be confirmed: ${String(e.message ?? e).split('\n')[0]}`;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function realDeps({ kitDir = '~/cli-run' } = {}) {
  const kd = expandHome(kitDir);
  return {
    loadFolder: loadChecklistFolder,
    prepareHome: (agent, root) => prepareHome(agent, { root }).dir,
    probeOk: probeStatus,
    kitBusy: () => kitBusy({ kitDir: kd }),
    inTheWay: (env, o = {}) => environmentInTheWay(env, o),
    createRunFolder,
    runChecklist,
    owner: () => ownerNow(),
    alive: (o) => ownerAlive(o),
    workers: (dir) => runWorkers(dir, { open: readRunOrNull(dir)?.open }),
    // A closed terminal (SIGHUP) stops the run like Ctrl-C, so the agent is not left running alone.
    onStopSignal: (fn) => {
      const sigs = ['SIGINT', 'SIGTERM', 'SIGHUP'];
      for (const s of sigs) process.on(s, fn);
      return () => { for (const s of sigs) process.off(s, fn); };
    },
    kill: (pid, sig) => process.kill(pid, sig),
    confirm: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try { return await rl.question(`${question} `); } finally { rl.close(); }
    },
    probeAgent,
    probeLocal,
    startEngine,
    stopEngine,
    admit,
    finish,
    env: process.env,
    out: (line) => console.log(line),
  };
}

// The lock keys a run's settings name: its folders and ports.
// A run of the local tester also holds the port of its model engine, so two such runs never share one.
export function lockKeys(run, agent = null) {
  const lock = run.environment?.lock ?? {};
  const ports = [...(lock.ports ?? [])];
  if (agent === 'local' && run.agents?.local?.url) {
    const port = portOf(run.agents.local.url);
    if (!ports.includes(port)) ports.push(port);
  }
  return [...(lock.folders ?? []).map((folder) => resourceKey({ folder })), ...ports.map((port) => resourceKey({ port }))];
}

// Processes that may still use the run's environment: recorded survivors and the open attempt's leader
// that are still the same process, and any process that carries the run's TI_RUN (a worker whose leader
// is gone, or one started before its identity was saved).
function stillAlive(dir, deps, record = readRunOrNull(dir)) {
  const found = new Map();
  for (const s of record?.survivors ?? []) if (deps.alive(s)) found.set(s.pid, s.pid);
  const p = record?.open?.process;
  if (p && deps.alive(p)) found.set(p.pid, p.pid);
  for (const w of deps.workers(dir) ?? []) found.set(w.pid, w.pid);
  return [...found.values()].sort((a, b) => a - b);
}

// The run settings with the model the run will use, so the probe fingerprint covers exactly that model.
export const withModel = (run, agent, model) => {
  const r = withProfile(run, agent, model);
  return { ...r, agents: { ...r.agents, [agent]: { ...r.agents[agent], model } } };
};

const pids = (list) => list.map((pid) => `PID ${pid}`).join(', ');

// Runs the checklist on a prepared run folder, then frees the locks unless the run still holds the
// environment: paused, a survivor, or any process of the run still alive.
async function drive({ dir, id, agent, home, owner, keepRaw, watch = false, roots, deps }) {
  const say = deps.out;
  const controller = new AbortController();
  const off = deps.onStopSignal(() => controller.abort());
  let result = null;
  let error = null;
  let engine = null;
  try {
    if (agent === 'local') {
      // The model engine lives for the run: started under the run's locks, stopped on every way out. An
      // engine an earlier process of this run left is stopped first, by the identity saved in run.json.
      const a = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).run.agents.local;
      try {
        const left = readRunOrNull(dir)?.engine ?? null;
        if (left) await deps.stopEngine(left);
        engine = await deps.startEngine(a, { stateDir: home, onSpawn: (h) => { engine = h; writeRun(dir, { engine: h }); } });
        writeRun(dir, { engine });
      } catch (e) {
        const why = `the model engine could not start: ${String(e.message ?? e).split('\n')[0]}`;
        writeRun(dir, { state: 'failed', failure: why, resumable: true, engine: null });
        throw new Error(why);
      }
    }
    result = await deps.runChecklist({ dir, agent, home, kitBusy: deps.kitBusy, signal: controller.signal, keepRaw, watch });
  } catch (e) {
    error = e;
  } finally {
    off();
    if (agent === 'local') {
      try { await deps.stopEngine(engine); writeRun(dir, { engine: null }); } catch (e) { say(`The model engine could not be stopped: ${e.message}`); }
    }
  }
  const code = error ? null : result.code;
  const live = stillAlive(dir, deps);
  if (code === 5) say('The locks stay with the run while it is paused. Use ti resume once the kit run is over.');
  else if (code === 6 || live.length) say(`The locks stay with the run: a process of the run is still alive (${pids(live)}).`);
  else {
    try { freeRunLocks(roots.locks, id, { owner, alive: deps.alive }); } catch (e) { say(`The locks could not be freed: ${e.message}. See ti status.`); }
  }
  if (error) { say(`ti: ${String(error.message ?? error).split('\n')[0]}`); return 1; }
  say(code === 0 ? 'The run finished.' : `The run stopped: ${result.reason}`);
  return code;
}

// The words ti run uses for locks it could not take, with one line per lock in the way.
export function locksText(taken, what = 'Not started') {
  const held = (taken.held ?? []).map((h) => `  ${h.key}: run ${h.lock?.run ?? 'unknown'}${h.stale ? ', its runner is gone (stale)' : ''}`);
  return [`${what}: the locks are ${taken.reason}.`, ...held].join('\n');
}

// The checklist folder and the rows a run of it would cover, checked as ti run checks them.
// { error } in ti run's words, or { folder, run, scope }; scope is null for the whole checklist.
export function runPlan({ checklistDir, rows = null, install = 'clean', deps }) {
  let folder;
  try { folder = deps.loadFolder(checklistDir); } catch (e) { return { error: `ti run: ${e.message}` }; }
  const run = folder.settings.run;
  if (!run) return { error: 'This checklist has no run block, so it cannot be run.' };
  let scope = null;
  if (rows !== null && rows !== undefined) {
    const picked = parseRows(rows, folder.checklist);
    if (!picked.ok) return { error: `Not started: ${picked.error}` };
    // Naming every row is the whole checklist.
    if (picked.chosen.length < folder.checklist.ids.length) scope = { ...resolveScope(folder.checklist, picked.chosen), install };
  }
  return { folder, run, scope };
}

// What stops a run of these settings starting right now, in ti run's words, each its own entry: the agent's
// configuration check (when an agent is named), the kit run, the locks, and an install in the way.
// obstacles: the environment check's own lines, for the page's removal offer.
export async function startBlockers({ run, agent = null, model, install = 'clean', roots, deps }) {
  const blockers = [];
  if (agent) {
    const home = deps.prepareHome(agent, roots.homes);
    const probe = deps.probeOk(agent, withModel(run, agent, model ?? run.agents[agent].model), home);
    if (probe) blockers.push(`Not started: ${probe}`);
  }
  if (run.environment) {
    const busy = deps.kitBusy();
    if (busy) blockers.push(`Not started: the kit run is going: ${busy}`);
  }
  try {
    const free = locksFree(roots.locks, lockKeys(run, agent), { alive: deps.alive });
    if (!free.ok) blockers.push(locksText(free));
  } catch (e) { blockers.push(`Not started: ${e.message}`); }
  const obstacles = await deps.inTheWay(run.environment, { install });
  if (obstacles.length) blockers.push([install === 'reuse' ? 'Not started: the install cannot be reused.' : 'Not started: an earlier install is in the way.', ...obstacles.map((o) => `  ${o}`)].join('\n'));
  return { blockers, obstacles };
}

function refuse(deps, text) {
  deps.out(text);
  return 1;
}

// ti run's exit code when one of its checks refuses the start; the page's start answers 409 for it. Most
// refusals make nothing; refusals after the run folder is created leave it marked failed. A failure to make
// the run folder stays 1.
export const REFUSED = 7;
function refuseRun(deps, text) {
  deps.out(text);
  return REFUSED;
}

// rows: "B, C2" or null for the whole checklist. install: clean, reuse, or both (both switches given, refused).
// by: who started it, "local" or "tailscale:<name>".
// --watch shows the browsers on the operator's screen, so it needs one.
const NO_SCREEN = '--watch needs a screen: neither DISPLAY nor WAYLAND_DISPLAY is set. Run it from a terminal on the desktop.';
const hasScreen = (env) => Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);

export async function cmdRun({ checklistDir, agent, model, rows = null, install = 'clean', by = 'local', keepRaw = false, watch = false, env = process.env, roots, deps }) {
  if (watch && !hasScreen(env)) return refuseRun(deps, NO_SCREEN);
  if (install === 'both') return refuseRun(deps, 'Choose --reuse or --clean, not both.');
  if (by !== 'local' && !/^tailscale:\S+$/.test(by)) return refuseRun(deps, 'Not started: --by must be local or tailscale:<name>.');
  const plan = runPlan({ checklistDir, rows, install, deps });
  if (plan.error) return refuseRun(deps, plan.error);
  const { folder, run, scope } = plan;
  if (!Object.hasOwn(run.agents ?? {}, agent)) return refuseRun(deps, `${agent} is not an agent of this checklist.`);
  if (install === 'reuse' && !scope) return refuseRun(deps, 'Reuse needs some rows; the whole checklist runs clean.');
  const effective = model ?? run.agents[agent].model;
  const home = deps.prepareHome(agent, roots.homes);
  const probe = deps.probeOk(agent, withModel(run, agent, effective), home);
  if (probe) return refuseRun(deps, `Not started: ${probe}`);
  if (run.environment) {
    const busy = deps.kitBusy();
    if (busy) return refuseRun(deps, `Not started: the kit run is going: ${busy}`);
  }
  const inTheWayText = (list) => [install === 'reuse' ? 'Not started: the install cannot be reused.' : 'Not started: an earlier install is in the way.', ...list.map((o) => `  ${o}`)].join('\n');
  const obstacles = await deps.inTheWay(run.environment, { install });
  if (obstacles.length) return refuseRun(deps, inTheWayText(obstacles));
  let keys;
  try { keys = lockKeys(run, agent); } catch (e) { return refuseRun(deps, `Not started: ${e.message}`); }

  const owner = deps.owner();
  let made;
  try {
    made = deps.createRunFolder({ folder, agent, model: effective, runsRoot: roots.runs, operatorRoot: roots.operator, scope, by, owner });
  } catch (e) { return refuse(deps, `Not started: ${String(e.message ?? e).split('\n')[0]}`); }
  deps.out(made.dir);
  let taken;
  // Locks another run holds are a refusal; locks that cannot be written at all are a failure.
  let thrown = false;
  try { taken = takeLocks(roots.locks, keys, { run: made.id, owner, alive: deps.alive }); } catch (e) { thrown = true; taken = { ok: false, reason: e.message, held: [] }; }
  if (!taken.ok) {
    writeRun(made.dir, { state: 'failed', failure: `the locks could not be taken: ${taken.reason}`, resumable: false });
    return thrown ? refuse(deps, locksText(taken)) : refuseRun(deps, locksText(taken));
  }
  // Checked again under the locks: a removal from the page holds them while it removes, so what is seen now
  // stays as it is until the run frees them.
  let now;
  try { now = await deps.inTheWay(run.environment, { install }); } catch (e) {
    const why = `the install could not be checked again: ${String(e.message ?? e).split('\n')[0]}`;
    try { freeRunLocks(roots.locks, made.id, { owner, alive: deps.alive }); } catch { /* ti status shows them */ }
    writeRun(made.dir, { state: 'failed', failure: why, resumable: false });
    return refuse(deps, `Not started: ${why}`);
  }
  // The clone can take minutes before the locks, so the kit run is checked again too.
  const kitNow = run.environment ? deps.kitBusy() : null;
  if (kitNow) {
    try { freeRunLocks(roots.locks, made.id, { owner, alive: deps.alive }); } catch { /* ti status shows them */ }
    writeRun(made.dir, { state: 'failed', failure: 'the kit run started before the run could start', resumable: false });
    return refuseRun(deps, `Not started: the kit run is going: ${kitNow}`);
  }
  if (now.length) {
    try { freeRunLocks(roots.locks, made.id, { owner, alive: deps.alive }); } catch { /* ti status shows them */ }
    writeRun(made.dir, { state: 'failed', failure: 'the install changed before the run could start', resumable: false });
    return refuseRun(deps, inTheWayText(now));
  }
  writeRun(made.dir, { owner, preflight: { probe: 'pass', kit: run.environment ? 'idle' : 'not checked', environment: install === 'reuse' ? 'reused' : 'clean', locks: keys } });
  return drive({ dir: made.dir, id: made.id, agent, home, owner, keepRaw, watch, roots, deps });
}

// A stop from the page whose agent left a process behind. Stopped at waits until no process of the run can
// still write results.md; then it is written under the run's locks, which are freed after. The run is never
// started again.
function finishFinalStop({ dir, id, record, roots, deps }) {
  const live = stillAlive(dir, deps, record);
  if (live.length) {
    return refuse(deps, `This run was stopped from the page. A process of it is still alive (${pids(live)}). Run ti resume again once it has ended to write Stopped at and free the locks.`);
  }
  const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  const owner = deps.owner();
  let r;
  try { r = reclaimLocks(roots.locks, id, { keys: lockKeys(settings.run, record.agent), owner, alive: deps.alive }); } catch (e) { r = { ok: false, reason: e.message }; }
  if (!r.ok) return refuse(deps, `Stopped at is not written yet: the locks cannot be taken back: ${r.reason}`);
  const fs = record.finalStop;
  const resultsPath = join(dir, 'results.md');
  if (stoppedAt(readFileSync(resultsPath, 'utf8')).trim() === '') writeStoppedAt(resultsPath, `${fs.row}, stopped by the operator`);
  if (typeof fs.requestId === 'string') writeApplied(dir, { id: fs.requestId, outcome: 'applied', at: new Date().toISOString() });
  writeRun(dir, { state: 'stopped', resumable: false, stoppedReason: 'stopped from the page', survivors: [], owner, finalStop: { ...fs, written: true } });
  try { freeRunLocks(roots.locks, id, { owner, alive: deps.alive }); } catch (e) { return refuse(deps, `Stopped at is written, but the locks could not be freed: ${e.message}. See ti status.`); }
  return refuse(deps, 'This run was stopped from the page, so it cannot be resumed. Stopped at is now written in its results, and its locks are free.');
}

export async function cmdResume({ runDir, keepRaw = false, watch = false, env = process.env, roots, deps }) {
  if (watch && !hasScreen(env)) return refuse(deps, NO_SCREEN);
  const where = runFolderOf(runDir, roots);
  if (where.error) return refuse(deps, where.error);
  const { dir, id } = where;
  const record = readRunOrNull(dir);
  if (!record) return refuse(deps, `There is no run at ${dir}.`);
  if (record.finalStop && !record.finalStop.written) return finishFinalStop({ dir, id, record, roots, deps });
  if (record.resumable !== true) {
    return refuse(deps, `This run cannot be resumed: it is ${record.state}${record.stoppedReason ? ` (${record.stoppedReason})` : ''}.`);
  }
  if (deps.alive(record.owner)) return refuse(deps, 'Not resumed: its runner is still alive. Use ti stop first.');
  const live = stillAlive(dir, deps, record);
  if (live.length) return refuse(deps, `Not resumed: a process of this run is still alive (${pids(live)}). Wait for it to end.`);
  const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  const run = settings.run;
  const agent = record.agent;
  const home = deps.prepareHome(agent, roots.homes);
  const probe = deps.probeOk(agent, withModel(run, agent, record.model ?? run.agents[agent].model), home);
  if (probe) return refuse(deps, `Not resumed: ${probe}`);
  if (run.environment) {
    const busy = deps.kitBusy();
    if (busy) return refuse(deps, `Not resumed: the kit run is going: ${busy}`);
  }
  const owner = deps.owner();
  let r;
  try { r = reclaimLocks(roots.locks, id, { keys: lockKeys(run, agent), owner, alive: deps.alive }); } catch (e) { r = { ok: false, reason: e.message }; }
  if (!r.ok) return refuse(deps, `Not resumed: the locks cannot be taken back: ${r.reason}`);
  writeRun(dir, { owner, survivors: [] });
  deps.out(dir);
  return drive({ dir, id, agent, home, owner, keepRaw, watch, roots, deps });
}

export async function cmdStop({ runDir, roots, deps }) {
  const where = runFolderOf(runDir, roots);
  if (where.error) return refuse(deps, where.error);
  const record = readRunOrNull(where.dir);
  if (!record) return refuse(deps, `There is no run at ${where.dir}.`);
  if (!deps.alive(record.owner)) return refuse(deps, 'Its runner is not running, so there is nothing to stop.');
  deps.kill(record.owner.pid, 'SIGTERM');
  deps.out(`Asked the runner (PID ${record.owner.pid}) to stop. It stops the agent and writes the run as stopped.`);
  return 0;
}

// A partial run counts only its chosen and setup rows.
function scoredCount(dir, record) {
  try {
    const sc = scopeOf(record);
    const ids = parseChecklist(readFileSync(join(dir, 'checklist.md'), 'utf8')).ids
      .filter((id) => !sc || sc.chosen.has(id) || sc.setup.has(id));
    const todo = unscoredIds(readFileSync(join(dir, 'results.md'), 'utf8'), ids);
    return `${ids.length - todo.length} of ${ids.length} rows scored`;
  } catch { return 'rows unknown'; }
}

export async function cmdStatus({ roots, deps }) {
  const lines = ['Runs'];
  const ids = existsSync(roots.runs) ? readdirSync(roots.runs).sort() : [];
  for (const id of ids) {
    const dir = join(roots.runs, id);
    const record = readRunOrNull(dir);
    if (!record) { lines.push(`  ${id}  unreadable`); continue; }
    const runner = deps.alive(record.owner) ? 'runner alive' : 'runner gone';
    lines.push(`  ${id}  ${record.state}  ${runner}  ${scoredCount(dir, record)}`);
  }
  if (!ids.length) lines.push('  none');
  lines.push('Locks');
  const locks = listLocks(roots.locks, { alive: deps.alive });
  for (const l of locks) lines.push(`  ${l.lock ? (l.stale ? 'stale' : 'held') : 'unreadable'}  ${l.key}${l.lock ? `  (run ${l.lock.run})` : ''}`);
  if (!locks.length) lines.push('  none');
  const text = lines.join('\n');
  deps.out(text);
  return text;
}

export async function cmdUnlock({ key, stale = false, roots, deps }) {
  const locks = listLocks(roots.locks, { alive: deps.alive });
  const chosen = stale ? locks.filter((l) => l.stale) : locks.filter((l) => l.key === key);
  if (!chosen.length) return refuse(deps, stale ? 'No lock is stale.' : `No lock is named ${key}.`);
  // Why a lock's run still holds the environment, or null. Asked before the question and again under
  // the mutex just before each free.
  const runBlock = (lock) => {
    const dir = join(roots.runs, lock.run);
    if (!existsSync(dir)) return null;
    const live = stillAlive(dir, deps);
    return live.length ? `a process of its run is still alive (${pids(live)})` : null;
  };
  const blocked = [];
  for (const l of chosen) {
    if (l.lock && deps.alive(l.lock.owner)) { blocked.push(`${l.key}: its owner is alive`); continue; }
    const why = l.lock ? runBlock(l.lock) : null;
    if (why) blocked.push(`${l.key}: ${why}`);
  }
  if (blocked.length) return refuse(deps, ['Nothing was freed.', ...blocked.map((b) => `  ${b}`)].join('\n'));
  deps.out(['These locks would be freed:', ...chosen.map((l) => `  ${l.key}${l.lock ? `  (run ${l.lock.run})` : ''}`)].join('\n'));
  const answer = await deps.confirm('Free these locks? Type yes');
  if (String(answer).trim() !== 'yes') return refuse(deps, 'Nothing was freed.');
  const { freed, skipped } = unlockLocks(roots.locks, chosen, { alive: deps.alive, blocked: runBlock });
  for (const k of freed) deps.out(`freed ${k}`);
  for (const s of skipped) deps.out(`not freed ${s.key}: ${s.reason}`);
  return skipped.length ? 1 : 0;
}

// The local tester's probe needs the model engine running: it is started for the probe and stopped after,
// unless the settings name no start command (the operator runs it).
async function probeLocalCmd({ a, roots, deps }) {
  const stateDir = deps.prepareHome('local', roots.homes);
  let engine = null;
  let r;
  try {
    engine = await deps.startEngine(a, { stateDir });
    r = await deps.probeLocal(a, { stateDir });
  } catch (e) {
    r = { pass: false, reasons: [String(e.message ?? e).split('\n')[0]] };
  } finally {
    try { await deps.stopEngine(engine); } catch { /* the reasons below say what happened */ }
  }
  if (r.pass) { deps.out('pass'); return 0; }
  deps.out(['fail', ...(r.reasons ?? []).map((x) => `  ${x}`)].join('\n'));
  return 1;
}

export async function cmdProbe({ agent, model, checklistDir, roots, deps }) {
  let folder;
  try { folder = deps.loadFolder(checklistDir); } catch (e) { return refuse(deps, `ti probe: ${e.message}`); }
  const run = folder.settings.run;
  if (!run || !Object.hasOwn(run.agents ?? {}, agent)) return refuse(deps, `${agent} is not an agent of this checklist.`);
  if (agent === 'local') return probeLocalCmd({ a: withModel(run, agent, model ?? run.agents.local.model).agents.local, roots, deps });
  const r = await deps.probeAgent(agent, { run: withModel(run, agent, model ?? run.agents[agent].model), root: roots.homes });
  if (r.pass) { deps.out('pass'); return 0; }
  deps.out(['fail', ...(r.reasons ?? []).map((x) => `  ${x}`)].join('\n'));
  return 1;
}

export async function cmdAdmit({ row, deps }) {
  const runDir = deps.env.TI_RUN;
  const attempt = deps.env.TI_ATTEMPT;
  if (!runDir || !attempt) return refuse(deps, 'ti admit works only inside a run: TI_RUN and TI_ATTEMPT are not set.');
  const r = deps.admit({ runDir, attempt, row, kitBusy: deps.kitBusy });
  if (r.ok) { deps.out(`admitted ${row}`); return 0; }
  if (r.fix) {
    const lines = r.fix.lines.length ? ` Fix the line for ${r.fix.lines.join(', ')} in the results file: one line, five cells, ending with " |". Keep the score already there.` : '';
    const scores = r.fix.scores.length ? ` Rewrite the score for ${r.fix.scores.join(', ')} from what you saw: it must start with PASS, FAIL, BUG or BLOCKED.` : '';
    return refuse(deps, `refused: ${r.reason}.${lines}${scores} Then ask again.`);
  }
  if (r.next?.admitted) return refuse(deps, `refused: ${r.reason}. Finish ${r.next.row} first: record its score and its END line if either is missing, then ask again.`);
  if (r.next) return refuse(deps, `refused: ${r.reason}. Ask for ${r.next.row} first: it is the next row.`);
  const skipped = /^the operator skipped (\S+)$/.exec(r.reason);
  if (skipped) return refuse(deps, `refused: ${r.reason}. Leave ${skipped[1]} unscored and ask for the next row.`);
  return refuse(deps, `refused: ${r.reason}. Stop now.`);
}

export async function cmdFinish({ row, score, via, note, deps }) {
  const runDir = deps.env.TI_RUN;
  const attempt = deps.env.TI_ATTEMPT;
  if (!runDir || !attempt) return refuse(deps, 'ti finish works only inside a run: TI_RUN and TI_ATTEMPT are not set.');
  const r = deps.finish({ runDir, attempt, row, score, via, note });
  if (!r.ok) return refuse(deps, `refused: ${r.reason}.`);
  deps.out(`finished ${row}`);
  return 0;
}
