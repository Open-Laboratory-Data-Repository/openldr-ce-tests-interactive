// The ti commands, with every outside effect injected: the probe, the kit, the environment, the runner,
// processes and signals. Locks and run folders are real, in temporary folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, readdirSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { createRunFolder, readRun, writeRun } from '../src/run-folder.mjs';
import { listLocks, takeLocks, resourceKey } from '../src/locks.mjs';
import { cmdRun, cmdResume, cmdStop, cmdStatus, cmdUnlock, cmdProbe, cmdAdmit, realDeps, REFUSED } from '../src/commands.mjs';
import { tmp } from './helpers.mjs';
import { stoppedAt } from '../src/results.mjs';
import { readControl } from '../src/control.mjs';

const CHECKLIST = `# Mini

## A. Root

| ID | Step | Pass when | Needs | Claude |
|----|------|-----------|-------|--------|
| A1 | **root** Do a. | a | | PASS |
| A2 | Do b. | b | A1 | PASS |
`;

function checklistDir({ environment } = {}) {
  const src = tmp();
  writeFileSync(join(src, 'checklist.md'), CHECKLIST);
  const run = {
    agents: { claude: { model: 'claude-sonnet-5-5' }, codex: { model: 'gpt-6.2-sol' } },
    addDirs: [], allowedTools: ['Bash'], mcpServers: {},
    notes: { start: {}, resume: 'Resume at {{FIRST}}.', resumeExtra: {} },
  };
  if (environment) run.environment = environment;
  writeFileSync(join(src, 'settings.json'), JSON.stringify({
    name: 'Mini', timeLimits: { default: 15 }, evidence: 'open', heldRows: [], baseline: { column: 'Claude', label: 'x' }, run,
  }));
  writeFileSync(join(src, 'brief.md'), 'Brief {{RUN}} {{ADMIT}}\n');
  writeFileSync(join(src, 'section-prompt.md'), 'Section {{SECTION}} {{ROWS_TO_DO}}\n');
  return src;
}

const ME = { pid: 4242, bootId: 'boot', start: 7 };
const key = (o) => `${o.pid}:${o.start}`;

// Fake outside world. live: identities ("pid:start") that are alive. code: what the fake runner returns.
function world({ probe = null, probeFor, busy = null, obstacles = [], code = 0, live = [], workers = [], runner, answer = 'yes' } = {}) {
  const root = tmp();
  const roots = { runs: join(root, 'runs'), operator: join(root, 'operator'), locks: join(root, 'locks'), homes: join(root, 'homes') };
  const out = [];
  const alive = new Set(live);
  const handlers = [];
  const calls = { runner: [], kills: [], asked: [], probeAgent: [], admit: [] };
  const deps = {
    loadFolder: loadChecklistFolder,
    prepareHome: (agent) => join(roots.homes, agent),
    probeOk: (agent, run) => (probeFor ? probeFor(agent, run) : probe),
    kitBusy: () => busy,
    inTheWay: async () => obstacles,
    createRunFolder: (o) => createRunFolder({ ...o, clone: () => 'abc' }),
    runChecklist: async (o) => { calls.runner.push(o); return runner ? runner(o) : { code, reason: `code ${code}` }; },
    owner: () => ME,
    alive: (o) => Boolean(o) && alive.has(key(o)),
    workers: (dir) => (typeof workers === 'function' ? workers(dir) : workers),
    onStopSignal: (fn) => { handlers.push(fn); return () => {}; },
    kill: (pid, sig) => calls.kills.push([pid, sig]),
    confirm: async (q) => { calls.asked.push(q); return answer; },
    probeAgent: async (agent, o) => { calls.probeAgent.push([agent, o]); return { pass: false, reasons: ['a hook message loaded'] }; },
    admit: (o) => { calls.admit.push(o); return { ok: false, reason: 'A1 is not the next row: A2 is' }; },
    env: {},
    out: (line) => out.push(line),
  };
  return { roots, deps, out, alive, handlers, calls, text: () => out.join('\n') };
}

const runDirs = (w) => (existsSync(w.roots.runs) ? readdirSync(w.roots.runs).map((d) => join(w.roots.runs, d)) : []);
const heldKeys = (w) => listLocks(w.roots.locks).map((l) => l.key).sort();
const env = (folder) => ({ lock: { folders: [folder], ports: [] } });

// A run folder as ti run leaves it, with its locks held by a dead owner.
function madeRun(w, { patch = {} } = {}) {
  const folder = loadChecklistFolder(checklistDir({ environment: env(tmp()) }));
  const { id, dir } = createRunFolder({ folder, agent: 'claude', model: 'm', runsRoot: w.roots.runs, operatorRoot: w.roots.operator, clone: () => 'abc' });
  const old = { pid: 111, bootId: 'boot', start: 1 };
  const keys = folder.settings.run.environment.lock.folders.map((f) => resourceKey({ folder: f }));
  takeLocks(w.roots.locks, keys, { run: id, owner: old, alive: w.deps.alive });
  writeRun(dir, { state: 'paused', resumable: true, owner: old, sections: { A: { tries: 1, interrupted: 1, attempts: 2, sessions: [], exits: [0], complete: [] } }, ...patch });
  return { id, dir, old };
}

test('run refuses without a probe for the current fingerprint', async () => {
  const w = world({ probe: 'the claude configuration check has not passed for this setup' });
  const code = await cmdRun({ checklistDir: checklistDir(), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, REFUSED);
  assert.match(w.text(), /configuration check has not passed/);
  assert.equal(runDirs(w).length, 0);
  assert.equal(w.calls.runner.length, 0);
});

test('run refuses while the kit is busy and takes no lock', async () => {
  const w = world({ busy: 'a kit runner process is alive' });
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, REFUSED);
  assert.match(w.text(), /the kit run is going: a kit runner process is alive/);
  assert.deepEqual(heldKeys(w), []);
  assert.equal(runDirs(w).length, 0);
});

test('run refuses with the list of obstacles', async () => {
  const w = world({ obstacles: ['~/cu-test/openldr exists', 'port 8081 is taken'] });
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, REFUSED);
  assert.match(w.text(), /~\/cu-test\/openldr exists/);
  assert.match(w.text(), /port 8081 is taken/);
  assert.deepEqual(heldKeys(w), []);
});

test('run refuses when a lock is held, and names the holder', async () => {
  const w = world({ live: ['900:3'] });
  const folder = tmp();
  takeLocks(w.roots.locks, [resourceKey({ folder })], { run: 'other-run', owner: { pid: 900, bootId: 'boot', start: 3 }, alive: w.deps.alive });
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(folder) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, REFUSED);
  assert.match(w.text(), /held by another run/);
  assert.match(w.text(), /other-run/);
  assert.equal(w.calls.runner.length, 0);
  const [dir] = runDirs(w);
  assert.equal(readRun(dir).state, 'failed');
});

test('run prints the run folder first and records the owner before the runner starts', async () => {
  let seen = null;
  const w = world({ runner: (o) => { seen = readRun(o.dir); return { code: 0, reason: 'finished' }; } });
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, 0);
  assert.equal(w.out[0], runDirs(w)[0]);
  assert.deepEqual(seen.owner, ME);
  assert.equal(seen.preflight.probe, 'pass');
  assert.equal(seen.preflight.kit, 'idle');
});

test('run gives the run folder its owner while it is set up', async () => {
  const w = world();
  let given;
  const made = w.deps.createRunFolder;
  w.deps.createRunFolder = (o) => { given = o.owner; return made(o); };
  await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.deepEqual(given, ME);
});

test('run frees its locks on codes 0, 1, 3 and 4, and keeps them on 5 and 6', async () => {
  for (const [c, kept] of [[0, false], [1, false], [3, false], [4, false], [5, true], [6, true]]) {
    const w = world({ code: c });
    const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
    assert.equal(code, c);
    assert.equal(heldKeys(w).length > 0, kept, `code ${c}`);
  }
});

test('run keeps its locks while a worker of the run is still alive', async () => {
  const w = world({ code: 0, workers: [{ pid: 5000, start: 9 }] });
  await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.ok(heldKeys(w).length > 0);
  assert.match(w.text(), /still alive/);
});

test('an operator stop with a survivor keeps the locks', async () => {
  const w = world({
    live: ['5000:9'],
    runner: (o) => new Promise((resolve) => {
      o.signal.addEventListener('abort', () => {
        writeRun(o.dir, { state: 'stopped', resumable: true, survivors: [{ pid: 5000, bootId: 'boot', start: 9 }] });
        resolve({ code: 2, reason: 'stopped by the operator' });
      });
      w.handlers[0]();
    }),
  });
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, 2);
  assert.ok(heldKeys(w).length > 0);
});

test('an operator stop leaves results.md as it was and marks the run resumable', async () => {
  let before = null;
  const w = world({
    runner: (o) => new Promise((resolve) => {
      before = readFileSync(join(o.dir, 'results.md'), 'utf8');
      o.signal.addEventListener('abort', () => {
        writeRun(o.dir, { state: 'stopped', resumable: true, stoppedReason: 'stopped by the operator' });
        resolve({ code: 2, reason: 'stopped by the operator' });
      });
      w.handlers[0]();
    }),
  });
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, 2);
  const [dir] = runDirs(w);
  assert.equal(readFileSync(join(dir, 'results.md'), 'utf8'), before);
  assert.equal(readRun(dir).resumable, true);
  assert.equal(readRun(dir).state, 'stopped');
  assert.deepEqual(heldKeys(w), []);
});

test('stop refuses when the recorded owner is not alive or has another start time', async () => {
  const w = world({ live: ['111:2'] });
  const { dir } = madeRun(w);
  assert.equal(await cmdStop({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /not running/);
  assert.deepEqual(w.calls.kills, []);
  w.alive.add('111:1');
  assert.equal(await cmdStop({ runDir: dir, deps: w.deps, roots: w.roots }), 0);
  assert.deepEqual(w.calls.kills, [[111, 'SIGTERM']]);
});

test('resume refuses a root stop (code 3) and a tester stop (code 4)', async () => {
  for (const reason of ['root row A1', 'the tester wrote "Stopped at"']) {
    const w = world();
    const { dir } = madeRun(w, { patch: { state: 'stopped', resumable: false, stoppedReason: reason } });
    assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
    assert.match(w.text(), /cannot be resumed/);
    assert.equal(w.calls.runner.length, 0);
  }
});

test('resume refuses while the owner is alive', async () => {
  const w = world({ live: ['111:1'] });
  const { dir } = madeRun(w);
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /its runner is still alive/);
  assert.equal(w.calls.runner.length, 0);
});

test('resume refuses while a recorded survivor is alive, after the owner has exited', async () => {
  const w = world({ live: ['5000:9'] });
  const { dir } = madeRun(w, { patch: { survivors: [{ pid: 5000, bootId: 'boot', start: 9 }] } });
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /5000/);
  assert.equal(w.calls.runner.length, 0);
});

test('resume refuses while a worker of the run is alive, even with no identity recorded', async () => {
  const w = world({ workers: [{ pid: 6000, start: 4 }] });
  const { dir } = madeRun(w, { patch: { open: { attempt: 'A-3', section: 'A', rows: ['A1'] } } });
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /6000/);
  assert.equal(w.calls.runner.length, 0);
});

test('a survivor whose PID now has another start time does not block resume', async () => {
  const w = world({ live: ['5000:10'] });
  const { dir } = madeRun(w, { patch: { survivors: [{ pid: 5000, bootId: 'boot', start: 9 }] } });
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 0);
  assert.equal(w.calls.runner.length, 1);
});

test('resume reclaims the locks and keeps the try counts', async () => {
  let seen = null;
  const w = world({ runner: (o) => { seen = { run: readRun(o.dir), locks: listLocks(w.roots.locks) }; return { code: 5, reason: 'paused' }; } });
  const { dir, id } = madeRun(w);
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 5);
  assert.deepEqual(seen.run.owner, ME);
  assert.equal(seen.run.sections.A.tries, 1);
  assert.equal(seen.run.sections.A.interrupted, 1);
  assert.ok(seen.locks.length >= 2);
  assert.ok(seen.locks.every((l) => l.lock.run === id && l.lock.owner.pid === ME.pid));
});

test('resume takes the locks again when the run holds none', async () => {
  let held = null;
  const w = world({ runner: () => { held = heldKeys(w); return { code: 0, reason: 'finished' }; } });
  const { dir } = madeRun(w);
  for (const f of readdirSync(w.roots.locks)) if (f.endsWith('.lock')) unlinkSync(join(w.roots.locks, f));
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 0);
  assert.equal(held.length, 2);
});

test('unlock frees nothing without yes', async () => {
  const w = world({ answer: 'y' });
  madeRun(w);
  const before = heldKeys(w);
  assert.equal(await cmdUnlock({ stale: true, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.calls.asked[0], /Free these locks\? Type yes/);
  assert.deepEqual(heldKeys(w), before);
  assert.match(w.text(), /Nothing was freed/);
});

test('unlock frees stale locks after yes', async () => {
  const w = world();
  madeRun(w);
  assert.equal(await cmdUnlock({ stale: true, deps: w.deps, roots: w.roots }), 0);
  assert.deepEqual(heldKeys(w), []);
});

test('unlock refuses while the owner or a survivor is alive', async () => {
  const w1 = world({ live: ['111:1'] });
  madeRun(w1);
  const k1 = heldKeys(w1)[0];
  assert.equal(await cmdUnlock({ key: k1, deps: w1.deps, roots: w1.roots }), 1);
  assert.match(w1.text(), /its owner is alive/);
  assert.deepEqual(w1.calls.asked, []);

  const w2 = world({ live: ['5000:9'] });
  madeRun(w2, { patch: { survivors: [{ pid: 5000, bootId: 'boot', start: 9 }] } });
  assert.equal(await cmdUnlock({ stale: true, deps: w2.deps, roots: w2.roots }), 1);
  assert.match(w2.text(), /a process of its run is still alive/);
  assert.ok(heldKeys(w2).length > 0);

  const w3 = world({ workers: [{ pid: 6000, start: 4 }] });
  madeRun(w3);
  assert.equal(await cmdUnlock({ stale: true, deps: w3.deps, roots: w3.roots }), 1);
  assert.ok(heldKeys(w3).length > 0);
});

test('status marks a stale lock', async () => {
  const w = world();
  const { id } = madeRun(w);
  const text = await cmdStatus({ roots: w.roots, deps: w.deps });
  assert.match(text, new RegExp(`${id}\\s+paused`));
  assert.match(text, /runner gone/);
  assert.match(text, /0 of 2 rows scored/);
  assert.match(text, /stale\s+run:/);
});

test('probe prints each reason it failed', async () => {
  const w = world();
  const code = await cmdProbe({ agent: 'claude', checklistDir: checklistDir(), deps: w.deps, roots: w.roots });
  assert.equal(code, 1);
  assert.match(w.text(), /a hook message loaded/);
  assert.equal(w.calls.probeAgent[0][0], 'claude');
});

test('admit uses the run and attempt the runner gave the agent', async () => {
  const w = world();
  w.deps.env = { TI_RUN: '/runs/x', TI_ATTEMPT: 'A-1' };
  const code = await cmdAdmit({ row: 'A1', deps: w.deps });
  assert.equal(code, 1);
  assert.equal(w.calls.admit[0].runDir, '/runs/x');
  assert.equal(w.calls.admit[0].attempt, 'A-1');
  assert.match(w.text(), /not the next row/);
});

test('admit tells the agent to finish an admitted row that still needs its score and END', async () => {
  const w = world();
  w.deps.env = { TI_RUN: '/runs/x', TI_ATTEMPT: 'A-1' };
  w.deps.admit = () => ({ ok: false, reason: 'A2 is not the next row: A1 is', next: { row: 'A1', admitted: true } });
  await cmdAdmit({ row: 'A2', deps: w.deps });
  assert.match(w.text(), /refused: A2 is not the next row: A1 is/);
  assert.match(w.text(), /Finish A1 first: record its score and its END line if either is missing, then ask again/);
  assert.doesNotMatch(w.text(), /Stop now/);
});

test('admit tells the agent to ask for the next row when it was never admitted', async () => {
  const w = world();
  w.deps.env = { TI_RUN: '/runs/x', TI_ATTEMPT: 'A-1' };
  w.deps.admit = () => ({ ok: false, reason: 'A2 is not the next row: A1 is', next: { row: 'A1', admitted: false } });
  await cmdAdmit({ row: 'A2', deps: w.deps });
  assert.match(w.text(), /Ask for A1 first: it is the next row/);
  assert.doesNotMatch(w.text(), /Finish|Stop now/);
});

test('admit tells the agent to leave a skipped row unscored and go on', async () => {
  const w = world();
  w.deps.env = { TI_RUN: '/runs/x', TI_ATTEMPT: 'A-1' };
  w.deps.admit = () => ({ ok: false, reason: 'the operator skipped A2' });
  await cmdAdmit({ row: 'A2', deps: w.deps });
  assert.match(w.text(), /refused: the operator skipped A2/);
  assert.match(w.text(), /Leave A2 unscored and ask for the next row/);
  assert.doesNotMatch(w.text(), /Stop now/);
});

test('admit tells the agent to fix a broken results line and ask again', async () => {
  const w = world();
  w.deps.env = { TI_RUN: '/runs/x', TI_ATTEMPT: 'A-1' };
  w.deps.admit = () => ({ ok: false, reason: 'the results are broken: A1: line not finished', fix: { lines: ['A1'], scores: [] } });
  await cmdAdmit({ row: 'A2', deps: w.deps });
  assert.match(w.text(), /refused: the results are broken: A1: line not finished/);
  assert.match(w.text(), /Fix the line for A1 in the results file: one line, five cells, ending with " \|"\. Keep the score already there\. Then ask again/);
  assert.doesNotMatch(w.text(), /Rewrite the score|Stop now/);
});

test('admit tells the agent to rewrite an unknown score from what it saw', async () => {
  const w = world();
  w.deps.env = { TI_RUN: '/runs/x', TI_ATTEMPT: 'A-1' };
  w.deps.admit = () => ({ ok: false, reason: 'the results are broken: A1: unknown score', fix: { lines: [], scores: ['A1'] } });
  await cmdAdmit({ row: 'A2', deps: w.deps });
  assert.match(w.text(), /Rewrite the score for A1 from what you saw: it must start with PASS, FAIL, BUG or BLOCKED\. Then ask again/);
  assert.doesNotMatch(w.text(), /Keep the score|Stop now/);
});

test('admit tells the agent to stop after any other refusal', async () => {
  const w = world();
  w.deps.env = { TI_RUN: '/runs/x', TI_ATTEMPT: 'A-1' };
  w.deps.admit = () => ({ ok: false, reason: 'root row A1 scored FAIL or BUG' });
  await cmdAdmit({ row: 'A2', deps: w.deps });
  assert.match(w.text(), /refused: root row A1 scored FAIL or BUG/);
  assert.match(w.text(), /Stop now/);
});

// The fake probe passed only for the default model.
const onlyDefault = (agent, run) => (run.agents[agent].model === 'claude-sonnet-5-5' ? null : `not probed for ${run.agents[agent].model}`);

test('a probe pass for the default model does not let a run use another model', async () => {
  const w = world({ probeFor: onlyDefault });
  const code = await cmdRun({ checklistDir: checklistDir(), agent: 'claude', model: 'claude-opus-5-5', roots: w.roots, deps: w.deps });
  assert.equal(code, REFUSED);
  assert.match(w.text(), /not probed for claude-opus-5-5/);
  assert.equal(runDirs(w).length, 0);
  const w2 = world({ probeFor: onlyDefault });
  assert.equal(await cmdRun({ checklistDir: checklistDir(), agent: 'claude', roots: w2.roots, deps: w2.deps }), 0);
});

test('resume checks the probe for the model the run pinned', async () => {
  const w = world({ probeFor: onlyDefault });
  const { dir } = madeRun(w);
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /not probed for m\b/);
  assert.equal(w.calls.runner.length, 0);
});

test('probe checks a model given on the command line', async () => {
  const w = world();
  await cmdProbe({ agent: 'claude', model: 'claude-opus-5-5', checklistDir: checklistDir(), deps: w.deps, roots: w.roots });
  assert.equal(w.calls.probeAgent[0][1].run.agents.claude.model, 'claude-opus-5-5');
});

test('unlock frees nothing when a worker of the run shows up after the question', async () => {
  const w = world({ workers: () => (w.calls.asked.length ? [{ pid: 6000, start: 4 }] : []) });
  madeRun(w);
  const before = heldKeys(w);
  assert.equal(await cmdUnlock({ stale: true, deps: w.deps, roots: w.roots }), 1);
  assert.deepEqual(heldKeys(w), before);
  assert.match(w.text(), /not freed .*PID 6000/);
});

test('resume and stop use the one real run folder, whatever path names it', async () => {
  const { symlinkSync, cpSync } = await import('node:fs');
  let lockRuns = null;
  const w = world({ runner: () => { lockRuns = listLocks(w.roots.locks).map((l) => l.lock.run); return { code: 0, reason: 'finished' }; } });
  const { dir, id } = madeRun(w);
  const alias = join(tmp(), 'another-name');
  symlinkSync(dir, alias);
  assert.equal(await cmdResume({ runDir: alias, deps: w.deps, roots: w.roots }), 0);
  assert.equal(w.calls.runner[0].dir, join(w.roots.runs, id));
  assert.ok(lockRuns.length >= 2 && lockRuns.every((r) => r === id));

  const copy = join(tmp(), id);
  cpSync(dir, copy, { recursive: true });
  writeRun(copy, { state: 'paused', resumable: true });
  const w2 = world();
  assert.equal(await cmdResume({ runDir: copy, deps: w2.deps, roots: w.roots }), 1);
  assert.match(w2.text(), /not a run folder under/);
  assert.equal(w2.calls.runner.length, 0);
  assert.equal(await cmdStop({ runDir: copy, deps: w2.deps, roots: w.roots }), 1);
  assert.match(w2.text(), /not a run folder under/);
});

test('a closed terminal (SIGHUP) stops the run the way Ctrl-C does', () => {
  const before = Object.fromEntries(['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => [s, process.listenerCount(s)]));
  const off = realDeps().onStopSignal(() => {});
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) assert.equal(process.listenerCount(s), before[s] + 1, s);
  off();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) assert.equal(process.listenerCount(s), before[s], s);
});

test('ti resume on a final stop refuses, and once no process is alive writes Stopped at and frees the locks', async () => {
  const w = world({ live: ['5000:9'] });
  const { dir } = madeRun(w, { patch: { state: 'stopped', resumable: false, stoppedReason: 'a process outlived the agent', survivors: [{ pid: 5000, bootId: 'boot', start: 9 }], finalStop: { row: 'A1', at: 't', requestId: 'r1' } } });
  const resultsMd = () => readFileSync(join(dir, 'results.md'), 'utf8');
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /stopped from the page.*5000/s);
  assert.equal(stoppedAt(resultsMd()).trim(), '');
  assert.ok(heldKeys(w).length > 0);
  w.alive.delete('5000:9');
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.equal(stoppedAt(resultsMd()).trim(), 'A1, stopped by the operator');
  assert.deepEqual(heldKeys(w), []);
  assert.equal(readControl(dir).applied.get('r1').outcome, 'applied');
  const run = readRun(dir);
  assert.equal(run.state, 'stopped');
  assert.equal(run.resumable, false);
  assert.equal(run.finalStop.written, true);
  assert.deepEqual(run.survivors, []);
  assert.equal(w.calls.runner.length, 0);
  // A third try finds nothing left to do and still refuses.
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /cannot be resumed/);
});

test('ti resume after a written page stop refuses and leaves the locks to the run that holds them now', async () => {
  const w = world();
  const { dir } = madeRun(w, { patch: { state: 'stopped', resumable: false, stoppedReason: 'stopped from the page', finalStop: { row: 'A1', at: 't', requestId: 'r1', written: true } } });
  const before = listLocks(w.roots.locks).map((l) => [l.key, l.lock?.run]).sort();
  assert.equal(await cmdResume({ runDir: dir, deps: w.deps, roots: w.roots }), 1);
  assert.match(w.text(), /cannot be resumed/);
  assert.deepEqual(listLocks(w.roots.locks).map((l) => [l.key, l.lock?.run]).sort(), before);
  assert.equal(w.calls.runner.length, 0);
});

test('status counts a partial run over its chosen and setup rows', async () => {
  const w = world();
  madeRun(w, { patch: { scope: { chosen: ['A1'], setup: [], install: 'clean' } } });
  const text = await cmdStatus({ roots: w.roots, deps: w.deps });
  assert.match(text, /0 of 1 rows scored/);
});

test('run refuses reuse without rows, both switches, an unknown row and a bad --by', async () => {
  const cases = [
    [{ install: 'reuse' }, 'Reuse needs some rows; the whole checklist runs clean.'],
    [{ rows: 'A1,A2', install: 'reuse' }, 'Reuse needs some rows; the whole checklist runs clean.'],
    [{ rows: 'A2', install: 'both' }, 'Choose --reuse or --clean, not both.'],
    [{ rows: 'Z' }, 'Not started: Z is not a section or row of this checklist.'],
    [{ rows: 'A2', by: 'someone' }, 'Not started: --by must be local or tailscale:<name>.'],
  ];
  for (const [o, text] of cases) {
    const w = world();
    assert.equal(await cmdRun({ checklistDir: checklistDir(), agent: 'claude', ...o, roots: w.roots, deps: w.deps }), REFUSED);
    assert.equal(w.text(), text);
    assert.deepEqual(runDirs(w), []);
  }
});

test('run --rows A2 --reuse records the scope and passes reuse to the environment check', async () => {
  const w = world();
  const seen = [];
  w.deps.inTheWay = async (e, o) => { seen.push(o); return []; };
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', rows: 'A2', install: 'reuse', by: 'tailscale:x', roots: w.roots, deps: w.deps });
  assert.equal(code, 0);
  assert.deepEqual(seen, [{ install: 'reuse' }, { install: 'reuse' }]);
  const run = readRun(runDirs(w)[0]);
  assert.deepEqual(run.scope, { chosen: ['A2'], setup: ['A1'], install: 'reuse' });
  assert.equal(run.startedBy, 'tailscale:x');
  assert.equal(run.preflight.environment, 'reused');
});

test('run --rows naming every row is a whole run', async () => {
  const w = world();
  assert.equal(await cmdRun({ checklistDir: checklistDir(), agent: 'claude', rows: 'A', roots: w.roots, deps: w.deps }), 0);
  assert.equal(readRun(runDirs(w)[0]).scope, 'all');
});

// ti run exits with REFUSED only for a check it refuses on; a run folder that cannot be made is a failure (1).
test('run exits REFUSED for a check, and 1 when its run folder cannot be made', async () => {
  assert.equal(REFUSED, 7);
  const w = world();
  w.deps.createRunFolder = () => { throw new Error('EACCES: permission denied, mkdir /runs/x'); };
  const code = await cmdRun({ checklistDir: checklistDir(), agent: 'claude', roots: w.roots, deps: { ...w.deps, probeOk: () => null } });
  assert.equal(code, 1);
  assert.match(w.out.join('\n'), /Not started: EACCES/);
  assert.equal(await cmdRun({ checklistDir: checklistDir(), agent: 'nobody', roots: w.roots, deps: w.deps }), REFUSED);
  assert.equal(await cmdRun({ checklistDir: checklistDir(), agent: 'claude', install: 'both', roots: w.roots, deps: w.deps }), REFUSED);
});

// Locks that cannot be written are a failure (1), with the reason; locks another run holds are a refusal.
test('run exits 1 when its locks cannot be written', async () => {
  const w = world();
  const file = join(tmp(), 'not-a-folder');
  writeFileSync(file, 'x');
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: { ...w.roots, locks: join(file, 'locks') }, deps: w.deps });
  assert.equal(code, 1);
  assert.match(w.text(), /ENOTDIR|not a directory/i);
});

// The install is checked again once the locks are held: a removal from the page in between (it holds the
// same locks while it removes) cannot leave a reuse run with no install.
test('run checks the install again under its locks, and refuses if it changed', async () => {
  const w = world();
  let calls = 0;
  w.deps.inTheWay = async () => { calls += 1; return calls === 1 ? [] : ['nothing to reuse: ~/cu-test does not exist']; };
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', rows: 'A2', install: 'reuse', roots: w.roots, deps: w.deps });
  assert.equal(code, REFUSED);
  assert.equal(calls, 2);
  assert.match(w.text(), /Not started: the install cannot be reused\.\n  nothing to reuse: ~\/cu-test does not exist/);
  assert.deepEqual(heldKeys(w), []);
  assert.equal(w.calls.runner.length, 0);
  const [dir] = runDirs(w);
  assert.equal(readRun(dir).state, 'failed');
  assert.match(readRun(dir).failure, /the install changed before the run could start/);
});

// The clone may take minutes before the locks: a kit run started meanwhile is caught under the locks.
test('run refuses, frees its locks and fails its folder when the kit run starts before the locks', async () => {
  const w = world();
  let calls = 0;
  w.deps.kitBusy = () => { calls += 1; return calls === 2 ? 'pid 4242' : null; };
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, REFUSED);
  assert.match(w.text(), /Not started: the kit run is going: pid 4242/);
  assert.deepEqual(heldKeys(w), []);
  assert.equal(w.calls.runner.length, 0);
  const [dir] = runDirs(w);
  assert.equal(readRun(dir).state, 'failed');
  assert.match(readRun(dir).failure, /the kit run started before the run could start/);
});

test('run frees its locks and fails its folder when the second install check throws', async () => {
  const w = world();
  let calls = 0;
  w.deps.inTheWay = async () => { calls += 1; if (calls === 2) throw new Error('docker did not answer'); return []; };
  const code = await cmdRun({ checklistDir: checklistDir({ environment: env(tmp()) }), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(code, 1);
  assert.match(w.text(), /Not started: the install could not be checked again: docker did not answer/);
  assert.deepEqual(heldKeys(w), []);
  const [dir] = runDirs(w);
  assert.equal(readRun(dir).state, 'failed');
  assert.match(readRun(dir).failure, /the install could not be checked again: docker did not answer/);
});

test('run --watch and resume --watch hand watch to the runner, and refuse without a screen', async () => {
  const w = world();
  assert.equal(await cmdRun({ checklistDir: checklistDir(), agent: 'claude', watch: true, env: { DISPLAY: ':0' }, roots: w.roots, deps: w.deps }), 0);
  assert.equal(w.calls.runner[0].watch, true);
  const w2 = world();
  assert.equal(await cmdRun({ checklistDir: checklistDir(), agent: 'claude', watch: true, env: {}, roots: w2.roots, deps: w2.deps }), REFUSED);
  assert.match(w2.text(), /--watch needs a screen/);
  assert.equal(w2.calls.runner.length, 0);
  const w3 = world();
  const { dir } = madeRun(w3, { patch: { state: 'stopped', resumable: true } });
  assert.equal(await cmdResume({ runDir: dir, watch: true, env: { WAYLAND_DISPLAY: 'wayland-0' }, deps: w3.deps, roots: w3.roots }), 0);
  assert.equal(w3.calls.runner[0].watch, true);
});

// The local tester: its engine port is a lock, its engine is started for the run and stopped after it.
import { lockKeys as keysOf } from '../src/commands.mjs';

function localChecklistDir(extra = {}) {
  const dir = checklistDir({ environment: env(tmp()) });
  const file = join(dir, 'settings.json');
  const s = JSON.parse(readFileSync(file, 'utf8'));
  s.run.agents.local = { model: 'x', url: 'http://127.0.0.1:18431/v1/chat/completions', start: ['engine'], ...extra };
  writeFileSync(file, JSON.stringify(s));
  return dir;
}
function withEngine(w, { fail = null } = {}) {
  const seen = { started: [], stopped: [], during: null };
  w.deps.startEngine = async (a, o) => { if (fail) throw new Error(fail); seen.started.push([a, o]); return { pid: 777, owner: { pid: 777, bootId: 'boot', start: 9 } }; };
  w.deps.stopEngine = async (h) => { seen.stopped.push(h); };
  return seen;
}

test('the local tester holds its engine port as a lock, the other testers do not', () => {
  const run = loadChecklistFolder(localChecklistDir()).settings.run;
  assert.ok(keysOf(run, 'local').includes('port:18431'));
  assert.equal(keysOf(run, 'claude').includes('port:18431'), false);
  assert.deepEqual(keysOf(run), keysOf(run, 'claude'));
});

test('a local run starts the engine before the runner and stops it after', async () => {
  const w = world({ runner: (o) => { seen.during = readRun(o.dir).engine; return { code: 0, reason: 'done' }; } });
  const seen = withEngine(w);
  const code = await cmdRun({ checklistDir: localChecklistDir(), agent: 'local', roots: w.roots, deps: w.deps });
  assert.equal(code, 0);
  assert.equal(seen.started.length, 1);
  assert.equal(seen.started[0][0].model, 'x');
  assert.equal(seen.started[0][1].stateDir, join(w.roots.homes, 'local'));
  assert.deepEqual(seen.during, { pid: 777, owner: { pid: 777, bootId: 'boot', start: 9 } });
  assert.deepEqual(seen.stopped, [seen.during]);
  assert.equal(readRun(runDirs(w)[0]).engine, null);
  assert.deepEqual(heldKeys(w), []);
});

test('a local run whose engine cannot start does not run, says why, and frees the locks', async () => {
  const w = world();
  withEngine(w, { fail: 'port 18431 is in use: another model engine or program holds it' });
  const code = await cmdRun({ checklistDir: localChecklistDir(), agent: 'local', roots: w.roots, deps: w.deps });
  assert.equal(code, 1);
  assert.match(w.text(), /the model engine could not start: port 18431 is in use/);
  assert.equal(w.calls.runner.length, 0);
  assert.deepEqual(heldKeys(w), []);
  const record = readRun(runDirs(w)[0]);
  assert.equal(record.state, 'failed');
  assert.equal(record.resumable, true);
});

test('the engine is stopped even when the runner throws', async () => {
  const w = world({ runner: () => { throw new Error('boom'); } });
  const seen = withEngine(w);
  const code = await cmdRun({ checklistDir: localChecklistDir(), agent: 'local', roots: w.roots, deps: w.deps });
  assert.equal(code, 1);
  assert.equal(seen.stopped.length, 1);
});

test('a run of another tester starts no engine', async () => {
  const w = world();
  const seen = withEngine(w);
  await cmdRun({ checklistDir: localChecklistDir(), agent: 'claude', roots: w.roots, deps: w.deps });
  assert.equal(seen.started.length, 0);
});

test('ti probe local starts the engine, asks the model, and stops the engine', async () => {
  const w = world();
  const seen = withEngine(w);
  const probed = [];
  w.deps.probeLocal = async (a, o) => { probed.push([a, o]); return { pass: true, reasons: [] }; };
  const code = await cmdProbe({ agent: 'local', checklistDir: localChecklistDir(), deps: w.deps, roots: w.roots });
  assert.equal(code, 0);
  assert.equal(w.text(), 'pass');
  assert.equal(probed[0][0].model, 'x');
  assert.equal(probed[0][1].stateDir, join(w.roots.homes, 'local'));
  assert.equal(seen.started.length, 1);
  assert.equal(seen.stopped.length, 1);
  assert.equal(w.calls.probeAgent.length, 0);
});

test('ti probe local with a profile model starts that profile\'s engine', async () => {
  // Bonsai on 2026-12-14: the probe started Gemma's engine and asked it for the Bonsai model.
  const w = world();
  const seen = withEngine(w);
  const probed = [];
  w.deps.probeLocal = async (a, o) => { probed.push([a, o]); return { pass: true, reasons: [] }; };
  const dir = localChecklistDir({ profiles: { b9: { url: 'http://127.0.0.1:18432/v1/chat/completions', start: ['serve', '9b'], pictures: false } } });
  const code = await cmdProbe({ agent: 'local', model: 'b9', checklistDir: dir, deps: w.deps, roots: w.roots });
  assert.equal(code, 0);
  assert.equal(probed[0][0].model, 'b9');
  assert.equal(probed[0][0].url, 'http://127.0.0.1:18432/v1/chat/completions');
  assert.deepEqual(seen.started[0][0].start, ['serve', '9b']);
});

test('ti probe local says why it failed', async () => {
  const w = world();
  withEngine(w);
  w.deps.probeLocal = async () => ({ pass: false, reasons: ['the model did not call the tool: it answered in text'] });
  const code = await cmdProbe({ agent: 'local', checklistDir: localChecklistDir(), deps: w.deps, roots: w.roots });
  assert.equal(code, 1);
  assert.match(w.text(), /^fail\n {2}the model did not call the tool/);
});

test('a local tester without an address is refused when the checklist is loaded', () => {
  assert.throws(() => loadChecklistFolder(localChecklistDir({ url: undefined })), /run agents local needs a url/);
  assert.throws(() => loadChecklistFolder(localChecklistDir({ url: 'not an address' })), /run agents local needs a url/);
  assert.throws(() => loadChecklistFolder(localChecklistDir({ start: 'kasi serve' })), /run agents local start must be a list of words/);
  assert.throws(() => loadChecklistFolder(localChecklistDir({ stage: 'c' })), /run agents local stage must be "a" or "b"/);
  assert.equal(loadChecklistFolder(localChecklistDir({ stage: 'b' })).settings.run.agents.local.stage, 'b');
});

test('a local profile is checked like the local agent, with the engine placeholders in its start', () => {
  loadChecklistFolder(localChecklistDir({ profiles: { b9: { url: 'http://127.0.0.1:18432/v1/chat/completions', start: ['serve', '{{MODEL_FILE}}', '{{STATE}}'], pictures: false } } }));
  assert.throws(() => loadChecklistFolder(localChecklistDir({ profiles: { b9: { url: 'nope' } } })), /run agents local profiles b9 needs a url/);
  assert.throws(() => loadChecklistFolder(localChecklistDir({ profiles: { b9: { url: 'http://h/v1', start: 'serve' } } })), /run agents local profiles b9 start must be a list of words/);
  assert.throws(() => loadChecklistFolder(localChecklistDir({ profiles: { b9: { url: 'http://h/v1', start: ['serve', '{{NOPE}}'] } } })), /unknown placeholder \{\{NOPE\}\}/);
  assert.throws(() => loadChecklistFolder(localChecklistDir({ profiles: { b9: { url: 'http://h/v1', pictures: 'no' } } })), /run agents local profiles b9 pictures must be true or false/);
});

test('the engine placeholders are allowed in the start command only', () => {
  loadChecklistFolder(localChecklistDir({ start: ['engine', '{{MODEL_FILE}}', '{{KEY_FILE}}', '{{STATE}}', '{{MMPROJ_FILE}}'] }));
  assert.throws(() => loadChecklistFolder(localChecklistDir({ start: ['engine', '{{NOPE}}'] })), /unknown placeholder \{\{NOPE\}\}/);
  assert.throws(() => loadChecklistFolder(localChecklistDir({ keyFile: '{{STATE}}/key' })), /unknown placeholder \{\{STATE\}\}/);
});
