import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, readlinkSync, appendFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createStarter, startRun, checklistList } from '../src/start.mjs';
import { removalPlan, removeInstall } from '../src/removal.mjs';
import { takeLocks, reclaimLocks, listLocks, resourceKey, freeDeadChildLocks } from '../src/locks.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expandRoots } from '../src/commands.mjs';
import { tmp } from './helpers.mjs';

const HEAD = '| ID | Step | Pass when | Needs | Base |\n|----|------|-----------|-------|------|';
const CHECKLIST = [
  '# Mini', '', '## A. Install', '', HEAD,
  '| A1 | Prepare. **root** | Ready. | | PASS |',
  '| A2 | Install. **root** | Installed. | A1 | PASS |',
  '', '## B. Account', '', HEAD,
  '| B1 | Sign in. | In. | A2 | PASS |',
  '| B2 | Change it. | Changed. | B1 | PASS |',
  '', '## C. Users', '', HEAD,
  '| C1 | Add a user. | Listed. | B2 | PASS |',
  '| C2 | List users. | Shown. | A2 | PASS |',
  '',
].join('\n');

// A checklists folder: "mini" can run, "plain" has no run block. The install lives under base.
function world({ kit = null, obstacles = [], spawn } = {}) {
  const base = tmp();
  const install = join(base, 'install');
  const checklists = join(base, 'checklists');
  const mk = (id, run) => {
    const d = join(checklists, id);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'checklist.md'), CHECKLIST);
    writeFileSync(join(d, 'brief.md'), 'Brief.\n');
    writeFileSync(join(d, 'section-prompt.md'), 'Do {{ROWS_TO_DO}}.\n');
    const s = { name: `The ${id} list`, timeLimits: { default: 5 }, evidence: 'open', heldRows: [], baseline: { column: 'Base', label: 'Base' } };
    if (run) s.run = run;
    writeFileSync(join(d, 'settings.json'), JSON.stringify(s, null, 2));
  };
  mk('mini', {
    agents: { claude: { model: 'm1' }, codex: { model: 'm2' } },
    notes: { start: {}, resume: 'r {{FIRST}}', resumeExtra: {}, reuse: 'reuse' },
    environment: { lock: { folders: [install], ports: [] }, absent: { paths: [install], containersFrom: [] } },
  });
  mk('plain', null);
  const roots = { runs: join(base, 'runs'), operator: join(base, 'operator'), locks: join(base, 'locks'), homes: join(base, 'homes') };
  const state = { kit, obstacles, launched: [], homes: [], removed: [] };
  const deps = {
    prepareHome: (agent, root) => { state.homes.push(agent); return join(root, agent); },
    probeOk: () => null,
    kitBusy: () => state.kit,
    inTheWay: async () => state.obstacles,
    alive: () => true,
    owner: () => ({ pid: process.pid, bootId: 'b', start: null }),
  };
  // The real removal plan and removal over fake removal deps: rm only records.
  const rdeps = {
    exists: (p) => existsSync(p),
    dockerTarget: async () => 'unix:///run/docker.sock',
    listContainers: async () => [],
    fileHash: () => 'h',
    envHash: () => 'none',
    stat: (p) => (existsSync(p) ? { dev: 1, ino: 2 } : null),
    cannotEmpty: () => null,
    procRoot: join(base, 'no-proc'),
    x99Lock: join(base, 'no-lock'),
    alive: () => false,
    run: async () => 0,
    rm: async (p) => { state.removed.push(p); },
    inTheWay: async () => [],
    stateDir: base,
    now: () => new Date('2026-12-09T10:00:00Z'),
  };
  const removal = { plan: (env) => removalPlan(env, rdeps), remove: (env, token) => removeInstall(env, token, rdeps) };
  let release = null;
  const launch = async (args) => {
    state.launched.push(args);
    if (state.hold) await new Promise((r) => { release = r; });
    return state.launchResult ?? { id: '2026-12-09-1000-claude' };
  };
  const starter = createStarter({ checklistsDir: checklists, stateDir: join(base, 'state'), kitDir: '/kit', roots, deps, removal, launch: spawn ? undefined : launch, spawn });
  return { base, install, checklists, roots, state, starter, rdeps, deps, releaseLaunch: () => release?.() };
}

test('the checklists are the folders with a run block, with their agents, models and rows, and no agent home', async () => {
  const w = world();
  const list = w.starter.list();
  assert.deepEqual(list.map((c) => c.id), ['mini']);
  assert.equal(list[0].name, 'The mini list');
  assert.deepEqual(list[0].agents, { claude: { model: 'm1' }, codex: { model: 'm2' } });
  assert.deepEqual(list[0].sections.map((s) => [s.letter, s.title, s.rows.map((r) => r.id)]), [['A', 'Install', ['A1', 'A2']], ['B', 'Account', ['B1', 'B2']], ['C', 'Users', ['C1', 'C2']]]);
  assert.equal(list[0].sections[2].rows[0].step, 'Add a user.');
  assert.equal(JSON.stringify(list).includes(w.roots.homes), false);
  assert.deepEqual(w.state.homes, []);
  assert.deepEqual(checklistList(w.checklists), list);
});

test('the preview names the chosen and setup rows; an unknown checklist is 404', async () => {
  const w = world();
  const r = await w.starter.preview({ checklist: 'mini', rows: 'C1', install: 'clean' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { chosen: ['C1'], setup: ['A1', 'A2', 'B1', 'B2'], blockers: [], removal: null });
  const all = await w.starter.preview({ checklist: 'mini', rows: null, install: 'clean' });
  assert.deepEqual(all.body.chosen, ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);
  assert.deepEqual(all.body.setup, []);
  assert.equal((await w.starter.preview({ checklist: 'plain', rows: null, install: 'clean' })).status, 404);
  assert.equal((await w.starter.preview({ checklist: '../mini', rows: null, install: 'clean' })).status, 404);
  const bad = await w.starter.preview({ checklist: 'mini', rows: 'Z', install: 'clean' });
  assert.deepEqual(bad.body.blockers, ['Not started: Z is not a section or row of this checklist.']);
});

test('the preview gives ti run its reasons: reuse of the whole list, the kit run, held locks', async () => {
  const w = world({ kit: 'kit run 2026-12-09T09:00:00 is going' });
  const reuse = await w.starter.preview({ checklist: 'mini', rows: null, install: 'reuse' });
  assert.ok(reuse.body.blockers.includes('Reuse needs some rows.'));
  assert.ok(reuse.body.blockers.includes('Not started: the kit run is going: kit run 2026-12-09T09:00:00 is going'));
  w.state.kit = null;
  takeLocks(w.roots.locks, [resourceKey({ folder: w.install })], { run: 'other', owner: { pid: 1, bootId: 'b', start: null }, alive: () => true });
  const held = await w.starter.preview({ checklist: 'mini', rows: 'C2', install: 'clean' });
  assert.equal(held.body.blockers.length, 1);
  const [head, ...lines] = held.body.blockers[0].split('\n');
  assert.equal(head, 'Not started: the locks are held by another run.');
  assert.deepEqual(lines.map((l) => l.replace(/folder:\S+install/, 'folder:install')).sort(), ['  folder:install: run other', '  run:other: run other']);
});

test('an install in the way: clean offers its removal, reuse cannot start', async () => {
  const w = world({ obstacles: ['old install folder'] });
  mkdirSync(w.install);
  const clean = await w.starter.preview({ checklist: 'mini', rows: 'C1', install: 'clean' });
  assert.deepEqual(clean.body.blockers, ['Not started: an earlier install is in the way.\n  old install folder']);
  assert.deepEqual(clean.body.removal.items, [{ kind: 'path', path: w.install, id: '1:2' }]);
  assert.match(clean.body.removal.token, /^[0-9a-f]{64}$/);
  const reuse = await w.starter.preview({ checklist: 'mini', rows: 'C1', install: 'reuse' });
  assert.deepEqual(reuse.body.blockers, ['Not started: the install cannot be reused.\n  old install folder']);
  assert.equal(reuse.body.removal, null);
});

test('remove with the preview token removes; a stale token is 409 and nothing is removed', async () => {
  const w = world({ obstacles: ['old install folder'] });
  mkdirSync(w.install);
  const { token } = (await w.starter.preview({ checklist: 'mini', rows: null, install: 'clean' })).body.removal;
  const stale = await w.starter.remove({ checklist: 'mini', token: 'f'.repeat(64), agent: 'claude', model: 'm1' });
  assert.equal(stale.status, 409);
  assert.deepEqual(w.state.removed, []);
  const ok = await w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm1' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.ok, true);
  assert.deepEqual(w.state.removed, [w.install]);
});

test('remove while the kit run is busy or a lock is held is 409 with the reason, and nothing is removed', async () => {
  const w = world({ obstacles: ['old install folder'] });
  mkdirSync(w.install);
  const { token } = (await w.starter.preview({ checklist: 'mini', rows: null, install: 'clean' })).body.removal;
  w.state.kit = 'kit run X is going';
  const busy = await w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm1' });
  assert.deepEqual([busy.status, busy.body.error], [409, 'Not removed: the kit run is going: kit run X is going']);
  w.state.kit = null;
  takeLocks(w.roots.locks, [resourceKey({ folder: w.install })], { run: 'other', owner: { pid: 1, bootId: 'b', start: null }, alive: () => true });
  const held = await w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm1' });
  assert.equal(held.status, 409);
  assert.match(held.body.error, /^Not removed: the locks are held by another run\./);
  assert.deepEqual(w.state.removed, []);
});

test('two starts at once launch one run; the second is told a run is starting', async () => {
  const w = world();
  w.state.hold = true;
  const first = w.starter.start({ checklist: 'mini', agent: 'claude', rows: 'C1', install: 'clean' }, 'local');
  while (!w.state.launched.length) await new Promise((r) => setImmediate(r));
  const second = await w.starter.start({ checklist: 'mini', agent: 'claude', rows: 'C1', install: 'clean' }, 'local');
  assert.deepEqual([second.status, second.body], [409, { error: 'A run is starting. Copying its checkout can take up to 5 minutes.' }]);
  const blocked = await w.starter.remove({ checklist: 'mini', token: 'x', agent: 'claude', model: 'm1' });
  assert.deepEqual([blocked.status, blocked.body], [409, { error: 'A run is starting. Copying its checkout can take up to 5 minutes.' }]);
  w.releaseLaunch();
  assert.deepEqual(await first, { status: 201, body: { id: '2026-12-09-1000-claude' } });
  assert.equal(w.state.launched.length, 1);
  w.state.hold = false;
  assert.equal((await w.starter.start({ checklist: 'mini', agent: 'claude', rows: 'C1', install: 'clean' }, 'local')).status, 201);
});

test('a start while an install is being removed is 409, for the whole removal', async () => {
  const w = world({ obstacles: ['old install folder'] });
  mkdirSync(w.install);
  const { token } = (await w.starter.preview({ checklist: 'mini', rows: null, install: 'clean' })).body.removal;
  let release;
  w.rdeps.rm = async () => { await new Promise((r) => { release = r; }); };
  const removing = w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm1' });
  while (!release) await new Promise((r) => setImmediate(r));
  const s = await w.starter.start({ checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, 'local');
  assert.deepEqual([s.status, s.body], [409, { error: 'An install is being removed.' }]);
  const again = await w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm1' });
  assert.deepEqual([again.status, again.body], [409, { error: 'An install is being removed.' }]);
  release();
  assert.equal((await removing).status, 200);
  assert.equal(w.state.launched.length, 0);
});

test('with the kit run busy nothing is launched and the reason is 409', async () => {
  const w = world({ kit: 'kit run X is going' });
  const r = await w.starter.start({ checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, 'local');
  assert.deepEqual([r.status, r.body], [409, { error: 'Not started: the kit run is going: kit run X is going' }]);
  assert.deepEqual(w.state.launched, []);
});

test('start runs ti run with the rows, install and who asked; a bad agent, model or install is 400', async () => {
  const w = world();
  await w.starter.start({ checklist: 'mini', agent: 'codex', model: 'gpt-x', rows: 'B, C2', install: 'reuse' }, 'tailscale:u123');
  await w.starter.start({ checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, 'local');
  const same = ['--runs', w.roots.runs, '--operator', w.roots.operator, '--kit', '/kit'];
  assert.deepEqual(w.state.launched, [
    ['run', join(w.checklists, 'mini'), '--agent', 'codex', '--model', 'gpt-x', '--rows', 'B, C2', '--reuse', '--by', 'tailscale:u123', ...same],
    ['run', join(w.checklists, 'mini'), '--agent', 'claude', '--clean', '--by', 'local', ...same],
  ]);
  assert.equal((await w.starter.start({ checklist: 'mini', agent: 'gemini', rows: null, install: 'clean' }, 'local')).status, 400);
  assert.equal((await w.starter.start({ checklist: 'mini', agent: 'claude', model: '--keep-raw', rows: null, install: 'clean' }, 'local')).status, 400);
  assert.equal((await w.starter.start({ checklist: 'mini', agent: 'claude', rows: null, install: 'both' }, 'local')).status, 400);
  assert.equal(w.state.launched.length, 2);
});

test('a launch that gives no run answers 500 with its log', async () => {
  const w = world();
  w.state.launchResult = { error: 'The run did not start. See /x/starts/a.log.', log: '/x/starts/a.log' };
  const r = await w.starter.start({ checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, 'local');
  assert.deepEqual([r.status, r.body], [500, { error: 'The run did not start. See /x/starts/a.log.', log: '/x/starts/a.log' }]);
});

// ti run's own refusal is a conflict with what is going on, as the server's own refusals are: 409, not 500.
test('a launch that ti run refuses answers 409 with its text', async () => {
  const w = world();
  w.state.launchResult = { error: 'Not started: the kit run is going: X', log: '/x/starts/b.log', refused: true };
  const r = await w.starter.start({ checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, 'local');
  assert.deepEqual([r.status, r.body], [409, { error: 'Not started: the kit run is going: X' }]);
});

// A fake spawn: writes what the run would print to the log behind its stdout descriptor.
function fakeSpawn(lines, { exitAfter = false, code = 1, record = [] } = {}) {
  return (cmd, args, o) => {
    const log = readlinkSync(`/proc/self/fd/${o.stdio[1]}`);
    const handlers = {};
    setTimeout(() => {
      for (const l of lines) appendFileSync(log, `${l}\n`);
      if (exitAfter) handlers.exit?.(code);
    }, 5);
    const child = { pid: 4242, on: (ev, fn) => { handlers[ev] = fn; }, unref: () => record.push('unref'), end: () => handlers.exit?.(null) };
    record.push({ cmd, args, o, child });
    return child;
  };
}

test('startRun spawns ti run detached into a private log and answers the run ID once it holds its locks', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const stateDir = tmp();
  const record = [];
  let checks = 0;
  const holds = (id) => { checks += 1; return id === '2026-12-09-1000-claude' && checks > 2; };
  const r = await startRun({ args: ['run', 'x'], stateDir, spawn: fakeSpawn(['/runs/2026-12-09-1000-claude', 'more'], { record }), started: holds, pollMs: 5 });
  assert.deepEqual(r, { id: '2026-12-09-1000-claude' });
  assert.ok(checks > 2);
  assert.equal(record[0].cmd, process.execPath);
  assert.match(record[0].args[0], /bin\/ti\.mjs$/);
  assert.deepEqual(record[0].args.slice(1), ['run', 'x']);
  assert.equal(record[0].o.detached, true);
  // Only a start from the page asks ti run to keep its refusal code; a terminal ti run exits 1 as before.
  assert.equal(record[0].o.env.TI_KEEP_REFUSED, '1');
  assert.ok(record.includes('unref'));
  const log = join(stateDir, 'starts', readdirSync(join(stateDir, 'starts'))[0]);
  assert.equal(statSync(log).mode & 0o777, 0o600);
  assert.match(readFileSync(log, 'utf8'), /2026-12-09-1000-claude/);
});

test('startRun: a refusal answers its text; no line in time answers the log path', async () => {
  const refused = await startRun({ args: [], stateDir: tmp(), spawn: fakeSpawn(['Not started: the kit run is going: X'], { exitAfter: true, code: 7 }), started: () => false, pollMs: 5 });
  assert.equal(refused.error, 'Not started: the kit run is going: X');
  assert.equal(refused.refused, true);
  const silent = await startRun({ args: [], stateDir: tmp(), spawn: fakeSpawn([]), started: () => false, waitMs: 60, cloneMs: 60, pollMs: 5 });
  assert.equal(silent.error, `The run did not start. See ${silent.log}.`);
  assert.equal(silent.refused, undefined);
  const crashed = await startRun({ args: [], stateDir: tmp(), spawn: fakeSpawn(['TypeError: boom'], { exitAfter: true }), started: () => false, pollMs: 5 });
  assert.deepEqual([crashed.error, crashed.refused], ['TypeError: boom', undefined]);
  // ti run says "Not started:" when its run folder cannot be made too, but exits 1: a failure, not a refusal.
  const failed = await startRun({ args: [], stateDir: tmp(), spawn: fakeSpawn(['Not started: EACCES: permission denied'], { exitAfter: true, code: 1 }), started: () => false, pollMs: 5 });
  assert.deepEqual([failed.error, failed.refused], ['Not started: EACCES: permission denied', undefined]);
  // A refusal without the prefix still counts, by its exit code.
  const plain = await startRun({ args: [], stateDir: tmp(), spawn: fakeSpawn(['nobody is not an agent of this checklist.'], { exitAfter: true, code: 7 }), started: () => false, pollMs: 5 });
  assert.equal(plain.refused, true);
  assert.match(silent.log, /\/starts\/[^/]+\.log$/);
});

test('remove refuses while any lock is held, even a run lock on nothing of this install', async () => {
  const w = world({ obstacles: ['old install folder'] });
  mkdirSync(w.install);
  const { token } = (await w.starter.preview({ checklist: 'mini', rows: null, install: 'clean' })).body.removal;
  takeLocks(w.roots.locks, [], { run: 'elsewhere', owner: { pid: 1, bootId: 'b', start: null }, alive: () => true });
  const r = await w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm1' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'Not removed: the locks are held by another run.\n  run:elsewhere: run elsewhere');
  assert.deepEqual(w.state.removed, []);
});

test('while a removal runs it holds the install locks on disk: a terminal ti run or resume cannot take them; they are freed after', async () => {
  const w = world({ obstacles: ['old install folder'] });
  mkdirSync(w.install);
  const { token } = (await w.starter.preview({ checklist: 'mini', rows: null, install: 'clean' })).body.removal;
  let release;
  w.rdeps.rm = async () => { await new Promise((r) => { release = r; }); };
  const removing = w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm1' });
  while (!release) await new Promise((r) => setImmediate(r));
  const key = resourceKey({ folder: w.install });
  const other = { pid: 2, bootId: 'b', start: null };
  const run = takeLocks(w.roots.locks, [key], { run: 'terminal', owner: other, alive: () => false });
  assert.equal(run.ok, false);
  assert.match(run.held.map((h) => h.lock.run).join(), /^removal-/);
  const resume = reclaimLocks(w.roots.locks, 'paused', { keys: [key], owner: other, alive: () => false });
  assert.equal(resume.ok, false);
  assert.match(resume.reason, /run removal-\S+ holds every lock/);
  release();
  assert.equal((await removing).status, 200);
  assert.deepEqual(listLocks(w.roots.locks, { alive: () => true }), []);
});

test('startRun answers no ID for a folder line alone: refused locks after the folder, or no locks in time (then stopped)', async () => {
  const refused = await startRun({ args: [], stateDir: tmp(), spawn: fakeSpawn(['/runs/2026-12-09-0100-mini', 'Not started: the locks are held by another run.'], { exitAfter: true }), started: () => false, pollMs: 5 });
  assert.equal(refused.error, 'Not started: the locks are held by another run.');
  const kills = [];
  const record = [];
  const slow = await startRun({
    args: [], stateDir: tmp(), spawn: fakeSpawn(['/runs/2026-12-09-0100-mini'], { record }), started: () => false, waitMs: 30, stopMs: 50, pollMs: 5,
    kill: (pid, sig) => { kills.push([pid, sig]); if (sig === 'SIGTERM') setTimeout(() => record[0].child.end(), 5); },
  });
  assert.equal(slow.error, `The run did not start. See ${slow.log}.`);
  assert.deepEqual(kills, [[-4242, 'SIGTERM']]);
});

test('a start from the page gives the run the server roots, and answers it once the run is under them', async () => {
  // The fake ti run makes its folder where --runs says and writes its preflight, as ti run does after its locks.
  const spawn = (cmd, args, o) => {
    const log = readlinkSync(`/proc/self/fd/${o.stdio[1]}`);
    const runs = args[args.indexOf('--runs') + 1];
    const dir = join(runs, '2026-12-09-1000-claude');
    setTimeout(() => {
      mkdirSync(dir, { recursive: true });
      appendFileSync(log, `${dir}\n`);
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ preflight: { probe: 'pass' } }));
    }, 5);
    return { pid: 1, on: () => {}, unref: () => {} };
  };
  const w = world({ spawn });
  const r = await w.starter.start({ checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, 'local');
  assert.deepEqual(r, { status: 201, body: { id: '2026-12-09-1000-claude' } });
  assert.ok(existsSync(join(w.roots.runs, '2026-12-09-1000-claude', 'run.json')));
});

test('ti run takes --runs, --operator and --kit; a root left out keeps its default', () => {
  const w = world();
  const bin = fileURLToPath(new URL('../bin/ti.mjs', import.meta.url));
  let out = '';
  let code = 0;
  try {
    execFileSync(process.execPath, [bin, 'run', join(w.checklists, 'plain'), '--agent', 'claude', '--runs', w.roots.runs, '--operator', w.roots.operator, '--kit', join(w.base, 'kit')], { encoding: 'utf8', stdio: 'pipe' });
  } catch (e) { out = e.stdout; code = e.status; }
  assert.equal(code, 1);
  assert.match(out, /no run block/);
  // The same refusal launched as the page launches it keeps its own code, so the page can answer 409.
  let kept = 0;
  try {
    execFileSync(process.execPath, [bin, 'run', join(w.checklists, 'plain'), '--agent', 'claude', '--runs', w.roots.runs], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, TI_KEEP_REFUSED: '1' } });
  } catch (e) { kept = e.status; }
  assert.equal(kept, 7);
  assert.equal(expandRoots({ runs: '/x/runs', operator: undefined }).runs, '/x/runs');
  assert.match(expandRoots({ runs: '/x/runs', operator: undefined }).operator, /tests-interactive\/operator$/);
});

test('a removal lock shuts out every other lock, even a run with no resources or a disjoint one, and their resume', () => {
  const dir = tmp();
  const o = (pid) => ({ pid, bootId: 'b', start: null });
  assert.equal(takeLocks(dir, [resourceKey({ folder: join(dir, 'install') })], { run: 'removal-1', owner: o(1), alive: () => true, alone: true }).ok, true);
  const bare = takeLocks(dir, [], { run: 'terminal', owner: o(2), alive: () => true });
  assert.equal(bare.ok, false);
  assert.match(bare.held.map((h) => h.key).join(), /run:removal-1/);
  assert.equal(takeLocks(dir, [resourceKey({ port: 9999 })], { run: 'other', owner: o(3), alive: () => true }).ok, false);
  assert.match(reclaimLocks(dir, 'paused', { keys: [resourceKey({ port: 9998 })], owner: o(4), alive: () => false }).reason, /removal-1/);
});

test('startRun keeps waiting after SIGKILL until the child has really exited', async () => {
  const record = [];
  const kills = [];
  let exitedAt = 0;
  const r = await startRun({
    args: [], stateDir: tmp(), spawn: fakeSpawn([], { record }), started: () => false, waitMs: 20, cloneMs: 20, stopMs: 20, pollMs: 5,
    kill: (pid, sig) => { kills.push(sig); if (sig === 'SIGKILL') setTimeout(() => { exitedAt = Date.now(); record[0].child.end(); }, 60); },
  });
  assert.deepEqual(kills, ['SIGTERM', 'SIGKILL']);
  assert.ok(exitedAt > 0 && Date.now() >= exitedAt, 'answered only after the exit');
  assert.equal(r.error, `The run did not start. See ${r.log}.`);
});

// Removal is the first half of Remove and start: the agent it would start is checked before anything goes,
// so an install is never removed for a start that is then refused.
test('remove checks the agent and model it will start with, before removing anything', async () => {
  const w = world({ obstacles: ['x exists'] });
  mkdirSync(w.install, { recursive: true });
  const { token } = (await w.starter.preview({ checklist: 'mini', rows: 'C2', install: 'clean' })).body.removal;
  assert.equal((await w.starter.remove({ checklist: 'mini', token })).status, 400);
  assert.equal((await w.starter.remove({ checklist: 'mini', token, agent: 'nobody', model: 'm1' })).status, 400);
  assert.equal((await w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: '--bad' })).status, 400);
  w.deps.probeOk = () => 'the claude probe has not passed for model m9';
  const r = await w.starter.remove({ checklist: 'mini', token, agent: 'claude', model: 'm9' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'Not removed: the claude probe has not passed for model m9');
  assert.deepEqual(w.state.removed, []);
});

// A checklist whose settings fail to load is listed with the reason, not dropped, and cannot be previewed or started.
test('a checklist that cannot be loaded is listed with its reason and cannot be used', async () => {
  const w = world();
  const bad = join(w.checklists, 'broken');
  mkdirSync(bad);
  writeFileSync(join(bad, 'checklist.md'), 'not a checklist\n');
  writeFileSync(join(bad, 'settings.json'), '{ "name": "Broken", ');
  mkdirSync(join(w.checklists, 'notes'));
  const list = w.starter.list();
  assert.deepEqual(list.map((c) => c.id), ['broken', 'mini']);
  assert.equal(list[0].name, 'broken');
  assert.match(list[0].error, /\S/);
  assert.equal(list[0].sections, undefined);
  assert.equal((await w.starter.preview({ checklist: 'broken' })).status, 404);
  assert.equal((await w.starter.start({ checklist: 'broken', agent: 'claude' }, 'op')).status, 404);
});

// The reason the page shows never carries a settings value or a path on this computer.
test('a broken checklist reason quotes no settings value and no local path', async () => {
  const w = world();
  for (const [id, text] of [['badjson', '{ "name": "MARKER-SYNTAX-0001'], ['badrun', '{ "name": "MARKER-VALID-0002", "run": { "agents": "MARKER-VALID-0003" } }']]) {
    const d = join(w.checklists, id);
    mkdirSync(d);
    writeFileSync(join(d, 'checklist.md'), CHECKLIST);
    writeFileSync(join(d, 'settings.json'), text);
  }
  const list = w.starter.list();
  const text = JSON.stringify(list);
  assert.equal(/MARKER/.test(text), false);
  assert.equal(text.includes(w.checklists), false);
  assert.equal(list.find((c) => c.id === 'badjson').error, 'settings.json is not valid JSON');
  assert.equal(list.find((c) => c.id === 'badrun').error, 'its settings or checklist do not pass the checks; run ti run on it in a terminal to see why');
});

// A lock port held by something other than the install's own containers stays taken after a removal, so the
// removal is not offered, and a removal asked for anyway is refused before anything goes.
test('removal is not offered, and is refused, while a lock port is taken by something removal will not free', async () => {
  const w = world();
  mkdirSync(w.install, { recursive: true });
  w.deps.inTheWay = async (env, { install }) => (install === 'reuse' ? ['port 8081 is taken'] : [`${w.install} exists`, 'port 8081 is taken']);
  const offer = (await w.starter.preview({ checklist: 'mini', install: 'clean' })).body.removal;
  assert.ok(offer.items.length > 0);
  assert.deepEqual(offer.blockers, ['port 8081 is taken, and removing the install will not free it']);
  const r = await w.starter.remove({ checklist: 'mini', token: offer.token, agent: 'claude', model: 'm1' });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'Not removed: port 8081 is taken, and removing the install will not free it');
  assert.deepEqual(w.state.removed, []);
});

// A fake ti run that prints its run folder only after a slow clone, then holds its locks.
function slowSpawn(cloneMs, record) {
  return (cmd, args, o) => {
    const log = readlinkSync(`/proc/self/fd/${o.stdio[1]}`);
    const handlers = {};
    const timer = setTimeout(() => appendFileSync(log, '/runs/2026-12-09-1000-claude\n'), cloneMs);
    const child = { pid: 4343, on: (ev, fn) => { handlers[ev] = fn; }, unref: () => {}, stop: () => { clearTimeout(timer); record.push('stopped'); handlers.exit?.(null); } };
    record.push(child);
    return child;
  };
}

// The start limit counts from the end of the clone (the run folder line), not from the launch.
test('startRun: a clone longer than the start limit still starts; a clone past the clone limit is stopped', async () => {
  const record = [];
  const kill = () => record.find((x) => x.stop).stop();
  let seen = 0;
  const holds = (id) => { if (id) seen += 1; return id === '2026-12-09-1000-claude' && seen > 1; };
  const slow = await startRun({ args: [], stateDir: tmp(), spawn: slowSpawn(120, record), started: holds, kill, waitMs: 40, cloneMs: 1000, pollMs: 5 });
  assert.deepEqual(slow, { id: '2026-12-09-1000-claude' });
  assert.equal(record.includes('stopped'), false);
  const hung = [];
  const r = await startRun({ args: [], stateDir: tmp(), spawn: slowSpawn(5000, hung), started: () => false, kill: () => hung.find((x) => x.stop).stop(), waitMs: 40, cloneMs: 80, pollMs: 5 });
  assert.match(r.error, /^The run did not start/);
  assert.ok(hung.includes('stopped'));
});

// A start stopped after its run folder exists leaves that folder failed, with why, not "starting" for ever.
test('startRun: a stopped start marks its own run folder failed; one past starting, or outside the runs root, is left alone', async () => {
  const runsRoot = tmp();
  for (const [state, expected, root] of [['starting', 'failed', runsRoot], ['running', 'running', runsRoot], ['starting', 'starting', tmp()]]) {
    const dir = join(root, '2026-12-09-1000-claude');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ id: '2026-12-09-1000-claude', state }));
    const record = [];
    const r = await startRun({
      args: [], stateDir: tmp(), spawn: fakeSpawn([dir], { record }), started: () => false, runsRoot, waitMs: 30, stopMs: 50, pollMs: 5,
      kill: (pid, sig) => { if (sig === 'SIGTERM') setTimeout(() => record[0].child.end(), 5); },
    });
    assert.equal(r.error, `The run did not start. See ${r.log}.`);
    const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
    assert.equal(run.state, expected);
    if (expected === 'failed') {
      assert.equal(run.failure, 'the start from the page was stopped: it did not take its locks in time');
      assert.equal(run.resumable, false);
    }
  }
});

// The page's own child took its run lock and was stopped before its preflight: once it has exited, its locks
// are freed (only its own), so the next start is not blocked by a dead run.
test('startRun: a stopped child that took its locks has them freed once it has exited', async () => {
  const runsRoot = tmp();
  const locks = tmp();
  const dir = join(runsRoot, '2026-12-09-1000-claude');
  mkdirSync(dir);
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ id: '2026-12-09-1000-claude', state: 'starting' }));
  takeLocks(locks, ['folder:/h/cu-test'], { run: '2026-12-09-1000-claude', owner: { pid: 4242, bootId: 'b', start: 1 }, alive: () => true });
  let gone = false;
  const record = [];
  const r = await startRun({
    args: [], stateDir: tmp(), spawn: fakeSpawn([dir], { record }), started: () => false, runsRoot, waitMs: 30, stopMs: 50, pollMs: 5,
    kill: (pid, sig) => { if (sig === 'SIGTERM') setTimeout(() => { gone = true; record[0].child.end(); }, 5); },
    freeLocks: (id, pid) => freeDeadChildLocks(locks, id, pid, { alive: () => !gone }),
  });
  assert.match(r.error, /^The run did not start/);
  assert.deepEqual(listLocks(locks, { alive: () => true }), []);
  assert.equal(JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')).state, 'failed');
});
