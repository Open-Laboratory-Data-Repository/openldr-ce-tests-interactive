// The removal plan for Clean: fakes only. Nothing here touches Docker, ~/cu-test or the real /proc.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync, readFileSync, existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { removalPlan, removeInstall, parseComposeListing, parseBindMounts, removalDeps, cannotEmpty } from '../src/removal.mjs';
import { chmodSync } from 'node:fs';
import { tmp } from './helpers.mjs';

// A world with an install folder holding two compose projects, a data folder, an app folder and a fake /proc.
function world({ present = ['install', 'data', 'app'], procs = [], x99 = null, liveX99 = false, composeCode = 0, binds = [] } = {}) {
  const root = tmp();
  const at = (n) => join(root, n);
  const env = {
    lock: { folders: [at('install')], ports: [] },
    absent: { paths: [at('install'), at('data'), at('app')], containersFrom: [at('install')] },
    manual: [at('app')],
  };
  const proc = join(root, 'proc');
  mkdirSync(proc);
  for (const p of procs) {
    const d = join(proc, String(p.pid));
    mkdirSync(join(d, 'fd'), { recursive: true });
    writeFileSync(join(d, 'comm'), `${p.comm}\n`);
    symlinkSync(p.cwd(at), join(d, 'cwd'));
    (p.fds ?? []).forEach((f, i) => symlinkSync(f(at), join(d, 'fd', String(i))));
    if (p.exe) symlinkSync(p.exe, join(d, 'exe'));
    if (p.cmdline) writeFileSync(join(d, 'cmdline'), `${p.cmdline.join('\0')}\0`);
  }
  const lock = join(root, 'X99-lock');
  if (x99) writeFileSync(lock, `      ${x99}\n`);
  const state = join(root, 'state');
  mkdirSync(state);
  const calls = { run: [], rm: [], hosts: [], log: [] };
  const target = { host: 'unix:///run/docker.sock' };
  const exists = (p) => present.some((n) => p === at(n));
  // Each container as docker ps reports it; site has two, central one.
  const containers = [
    { id: 'aaa', name: 'site-db-1', project: 'site', dir: join(at('install'), 'site'), configFiles: [join(at('install'), 'site', 'compose.yml')] },
    { id: 'bbb', name: 'central-api-1', project: 'central', dir: join(at('install'), 'central'), configFiles: [join(at('install'), 'central', 'compose.yml')] },
    { id: 'ccc', name: 'site-api-1', project: 'site', dir: join(at('install'), 'site'), configFiles: [join(at('install'), 'site', 'compose.yml')] },
  ];
  // Each path's identity on disk; a test replaces one to stand for a new folder at the same path.
  const inodes = new Map(present.map((n, i) => [at(n), { dev: 1, ino: 100 + i }]));
  const hashes = new Map(containers.map((c) => [c.configFiles[0], `h-${c.project}`]));
  const envs = new Map();
  // The named volumes docker labels with each compose project; a test adds one to stand for a new volume.
  const volumes = new Map([['site', ['site_db-data']], ['central', []]]);
  const mounted = new Map();
  const declared = new Map();
  const deps = {
    exists,
    stat: (p) => inodes.get(p) ?? null,
    // The one local Docker connection every docker call uses; a test changes it.
    dockerTarget: async () => target.host,
    // Every compose container docker knows, wherever its folder is.
    listContainers: async (host) => { calls.hosts.push(host); return containers; },
    // The volumes of one compose project, by its label, on the same connection.
    listVolumes: async (host, project) => { calls.hosts.push(host); return volumes.get(project) ?? []; },
    // Volumes the project's containers mount, by container ID: anonymous ones carry no project label.
    mountedVolumes: async (host, ids) => { calls.hosts.push(host); return ids.flatMap((id) => mounted.get(id) ?? []); },
    // The non-external named volumes the project's config declares, by their resolved names.
    declaredVolumes: async (host, item) => { calls.hosts.push(host); return declared.get(item.project) ?? []; },
    // Running containers and the host paths they bind-mount, as docker inspect gives them.
    bindMounts: async (host) => { calls.hosts.push(host); if (binds instanceof Error) throw binds; return binds; },
    // A config file's content hash; a test changes one to stand for an edited compose.yml.
    fileHash: (f) => hashes.get(f) ?? null,
    // The project's .env: 'none' when there is none, null when it cannot be read.
    envHash: (dir) => (envs.has(dir) ? envs.get(dir) : 'none'),
    procRoot: proc,
    x99Lock: lock,
    alive: (pid) => liveX99 && pid === x99,
    run: async (cmd, args, o) => { calls.run.push([cmd, args, o.cwd]); calls.hosts.push(o.dockerHost); return o.cwd.endsWith('site') ? composeCode : 0; },
    rm: async (p) => { calls.rm.push(p); },
    inTheWay: async () => [],
    stateDir: state,
    now: () => new Date('2026-12-08T10:00:00Z'),
    log: (line) => calls.log.push(line),
    // The first folder inside a path that this user cannot empty; none by default.
    cannotEmpty: () => null,
    // A path as /proc spells it: links resolved. Each path is its own real path unless a test says otherwise.
    realPath: (p) => p,
  };
  return { env, deps, at, calls, state, containers, inodes, hashes, envs, proc, target, volumes, mounted, declared };
}

test('compose projects come before paths, and a manual path is a blocker, never an item', async () => {
  const w = world();
  const plan = await removalPlan(w.env, w.deps);
  const site = join(w.at('install'), 'site');
  const central = join(w.at('install'), 'central');
  assert.deepEqual(plan.items, [
    { kind: 'compose', project: 'site', dir: site, configFiles: [join(site, 'compose.yml')], configHashes: ['h-site'], envHash: 'none', containers: ['aaa site-db-1', 'ccc site-api-1'], volumes: ['site_db-data'] },
    { kind: 'compose', project: 'central', dir: central, configFiles: [join(central, 'compose.yml')], configHashes: ['h-central'], envHash: 'none', containers: ['bbb central-api-1'], volumes: [] },
    { kind: 'path', path: w.at('install'), id: '1:100' },
    { kind: 'path', path: w.at('data'), id: '1:101' },
  ]);
  assert.deepEqual(plan.blockers, [`${w.at('app')} is the desktop app. Remove it with the guide's Remove steps, then check again.`]);
  assert.match(plan.token, /^[0-9a-f]{64}$/);
});

// docker compose down -v removes the project's named volumes too: they are shown, listed on the pinned
// connection, and part of the token, so a volume that appears after the preview stops the removal.
test('a compose item lists its volumes on the pinned connection, and a new volume changes the token', async () => {
  const w = world();
  const plan = await removalPlan(w.env, w.deps);
  assert.ok(w.calls.hosts.length >= 3 && w.calls.hosts.every((h) => h === 'unix:///run/docker.sock'));
  w.volumes.set('central', ['central_shared']);
  const r = await removeInstall(w.env, plan.token, w.deps);
  assert.equal(r.status, 409);
  assert.deepEqual(w.calls.run, []);
});

test('volumes that cannot be listed block the removal of that project', async () => {
  for (const dep of ['listVolumes', 'mountedVolumes', 'declaredVolumes']) {
    const w = world();
    w.deps[dep] = async () => { throw new Error('permission denied'); };
    const plan = await removalPlan(w.env, w.deps);
    assert.deepEqual(plan.items.filter((i) => i.kind === 'compose'), [], dep);
    assert.ok(plan.blockers.includes('compose project site: its volumes could not be listed (permission denied), so it is not removed'), dep);
  }
});

// down -v removes the attached anonymous volumes and the declared named ones by their resolved names, label or
// not: the list shows all of them once, and a new one of either kind stops the removal.
test('the volumes shown are every one down -v can remove: labelled, attached anonymous, declared with a custom name', async () => {
  const w = world();
  w.mounted.set('aaa', ['3f9c0anon', 'site_db-data']);
  w.declared.set('site', ['custom-reports', 'site_db-data']);
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.items.find((i) => i.project === 'site').volumes, ['3f9c0anon', 'custom-reports', 'site_db-data']);
  const v = world();
  const first = await removalPlan(v.env, v.deps);
  v.mounted.set('ccc', ['7a1anon']);
  assert.equal((await removeInstall(v.env, first.token, v.deps)).status, 409);
  const u = world();
  const again = await removalPlan(u.env, u.deps);
  u.declared.set('central', ['shared-media']);
  assert.equal((await removeInstall(u.env, again.token, u.deps)).status, 409);
  assert.deepEqual(v.calls.run.concat(u.calls.run), []);
});

// Docker Desktop's file sharing, with its socket beside the world's docker socket (/run/docker.sock).
const sharing = (fd, cwd = () => '/') => ({
  pid: 7292, comm: 'virtiofsd', exe: '/opt/docker-desktop/bin/virtiofsd', cwd, fds: [fd],
  cmdline: ['/opt/docker-desktop/bin/virtiofsd', '--socket-path=/run/virtiofs.sock0', '--shared-dir=/home'],
});

test('Docker Desktop file sharing holding files under a listed path is not a blocker', async () => {
  const w = world({
    present: ['install'],
    procs: [
      sharing((at) => join(at('install'), 'site', 'config')),
      { pid: 8000, comm: 'virtiofsd', exe: '/usr/local/bin/virtiofsd', cwd: () => '/', fds: [(at) => join(at('install'), 'site')] },
    ],
  });
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, [`process 8000 (virtiofsd) is using ${join(w.at('install'), 'site')}`]);
});

test('a running container outside the removal that bind-mounts a path in the install is a blocker', async () => {
  const w = world({ present: ['install'], procs: [sharing((at) => join(at('install'), 'site', 'config'))] });
  const config = join(w.at('install'), 'site', 'config');
  w.deps.bindMounts = async () => [{ id: 'zzz', name: 'other-1', sources: [config] }];
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, [`container other-1 mounts ${config}, inside ${join(w.at('install'), 'site')}, and is not part of the removal`]);
});

test('docker inspect lines become bind mounts without the /host_mnt prefix', () => {
  assert.deepEqual(parseBindMounts('abc\t/site-api-1\t/host_mnt/home/u/cu-test/site/config\t/home/u/cu-test/site/data\nxyz\t/plain\n'), [
    { id: 'abc', name: 'site-api-1', sources: ['/home/u/cu-test/site/config', '/home/u/cu-test/site/data'] },
    { id: 'xyz', name: 'plain', sources: [] },
  ]);
});

test('a running container outside the removal that bind-mounts a parent of the install is a blocker', async () => {
  const w = world({ present: ['install'], procs: [sharing((at) => join(at('install'), 'site', 'config'))] });
  const root = w.at('install').replace(/\/install$/, '');
  w.deps.bindMounts = async () => [{ id: 'zzz', name: 'wide-1', sources: [root] }];
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, [`container wide-1 mounts ${root}, which holds ${join(w.at('install'), 'site')}, and is not part of the removal`]);
});

test('a docker connection other than Docker Desktop\'s does not clear its file sharing', async () => {
  const w = world({ present: ['install'], procs: [sharing((at) => join(at('install'), 'site', 'config'))] });
  w.target.host = 'unix:///var/run/engine.sock';
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, [`process 7292 (virtiofsd) is using ${join(w.at('install'), 'site')}`]);
});

test('bind mounts of the containers the removal stops are not blockers', async () => {
  const w = world({ present: ['install'] });
  w.deps.bindMounts = async () => [
    { id: 'aaa', name: 'site-db-1', sources: [join(w.at('install'), 'site', 'data')] },
    { id: 'yyy', name: 'elsewhere-1', sources: ['/srv/data'] },
  ];
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, []);
});

test('Docker Desktop file sharing whose working folder is in the install is still a blocker', async () => {
  const w = world({ present: ['install'], procs: [sharing(() => '/', (at) => join(at('install'), 'site'))] });
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, [`process 7292 (virtiofsd) is using ${join(w.at('install'), 'site')}`]);
});

test('when bind mounts cannot be listed, Docker Desktop file sharing still blocks', async () => {
  const w = world({ present: ['install'], procs: [sharing((at) => join(at('install'), 'site', 'config'))], binds: new Error('daemon gone') });
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, [
    `process 7292 (virtiofsd) is using ${join(w.at('install'), 'site')}`,
    'the running containers\' bind mounts could not be listed: daemon gone',
  ]);
});

test('a process whose folder or open file is under a listed path is a blocker', async () => {
  const w = world({
    present: ['install'],
    procs: [
      { pid: 4321, comm: 'node', cwd: (at) => join(at('install'), 'site') },
      { pid: 99, comm: 'tail', cwd: () => '/', fds: [(at) => join(at('install'), 'x.log')] },
      { pid: 7, comm: 'bash', cwd: (at) => at('elsewhere') },
    ],
  });
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, [`process 4321 (node) is using ${join(w.at('install'), 'site')}`, `process 99 (tail) is using ${w.at('install')}`]);
});

test('a live virtual screen is a blocker, and a stale lock is not', async () => {
  const w = world({ present: ['install'], x99: 777, liveX99: true });
  assert.deepEqual((await removalPlan(w.env, w.deps)).blockers, ['the virtual screen :99 is running (process 777)']);
  w.deps.alive = () => false;
  assert.deepEqual((await removalPlan(w.env, w.deps)).blockers, []);
});

test('a stale token is 409 and nothing runs', async () => {
  const w = world({ present: ['install', 'data'] });
  const r = await removeInstall(w.env, 'not-the-token', w.deps);
  assert.equal(r.status, 409);
  assert.equal(r.ok, false);
  assert.deepEqual([w.calls.run, w.calls.rm], [[], []]);
  assert.deepEqual(w.calls.log, ['ti: removal not run: what it would remove changed since it was shown']);
});

test('blockers are 423 and nothing is removed, even with the right token', async () => {
  const w = world();
  const { token } = await removalPlan(w.env, w.deps);
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.status, 423);
  assert.deepEqual([w.calls.run, w.calls.rm], [[], []]);
  assert.deepEqual(w.calls.log, [`ti: removal not run: ${r.left[0]}`]);
});

test('a removal that throws writes a log line and throws again', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  w.deps.stateDir = join(tmp(), 'gone', 'state');
  await assert.rejects(removeInstall(w.env, token, w.deps), /ENOENT/);
  assert.equal(w.calls.log.length, 1);
  assert.match(w.calls.log[0], /^ti: removal failed: ENOENT/);
});

test('a fresh token takes compose down in each project, then removes each path, and records each step', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.status, 200);
  assert.equal(r.ok, true);
  const site = join(w.at('install'), 'site');
  const central = join(w.at('install'), 'central');
  assert.deepEqual(w.calls.run, [
    ['docker', ['compose', '-p', 'site', '-f', join(site, 'compose.yml'), '--profile', '*', 'down', '-v'], site],
    ['docker', ['compose', '-p', 'central', '-f', join(central, 'compose.yml'), '--profile', '*', 'down', '-v'], central],
  ]);
  assert.deepEqual(w.calls.rm, [w.at('install'), w.at('data')]);
  assert.deepEqual(r.left, []);
  const lines = readFileSync(join(w.state, 'removals.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.what, l.code, l.t]), [
    [`docker compose down -v of project site in ${join(w.at('install'), 'site')}`, 0, '2026-12-08T10:00:00.000Z'],
    [`docker compose down -v of project central in ${join(w.at('install'), 'central')}`, 0, '2026-12-08T10:00:00.000Z'],
    [`remove ${w.at('install')}`, 0, '2026-12-08T10:00:00.000Z'],
    [`remove ${w.at('data')}`, 0, '2026-12-08T10:00:00.000Z'],
    ['done', 0, '2026-12-08T10:00:00.000Z'],
  ]);
  assert.deepEqual(lines.at(-1).left, []);
  assert.deepEqual(w.calls.log, ['ti: removal done: 4 steps, nothing left in the way']);
});

test('a planned container still running after a successful compose down stops the removal before any path goes', async () => {
  const w = world({ present: ['install', 'data'] });
  const data = join(w.at('install'), 'site', 'data');
  w.deps.bindMounts = async () => [{ id: 'aaa', name: 'site-db-1', sources: [data] }];
  const { token, blockers } = await removalPlan(w.env, w.deps);
  assert.deepEqual(blockers, []);
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, false);
  assert.equal(w.calls.run.length, 2);
  assert.deepEqual(w.calls.rm, []);
  assert.deepEqual(r.steps.at(-1), { what: `stopped: container site-db-1 still runs after docker compose down and mounts ${data}, inside ${join(w.at('install'), 'site')}`, code: 1 });
});

test('a failing compose down stops before anything is removed', async () => {
  const w = world({ present: ['install', 'data'], composeCode: 1 });
  w.deps.inTheWay = async () => ['container site-db-1 belongs to an install under ~/cu-test'];
  const { token } = await removalPlan(w.env, w.deps);
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, false);
  assert.equal(r.status, 200);
  assert.deepEqual(r.steps, [{ what: `docker compose down -v of project site in ${join(w.at('install'), 'site')}`, code: 1 }]);
  assert.deepEqual(w.calls.rm, []);
  assert.deepEqual(r.left, ['container site-db-1 belongs to an install under ~/cu-test']);
  // The record ends with what was still in the way, and the server log says the removal stopped.
  const last = JSON.parse(readFileSync(join(w.state, 'removals.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.deepEqual([last.what, last.code, last.left], ['done', 1, ['container site-db-1 belongs to an install under ~/cu-test']]);
  assert.deepEqual(w.calls.log, ['ti: removal stopped: 1 step, 1 thing left in the way; see removals.jsonl']);
});

test('a container added to a listed project after the preview is 409, and nothing runs', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  w.containers.push({ ...w.containers[0], id: 'ddd', name: 'site-extra-1' });
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.status, 409);
  assert.deepEqual([w.calls.run, w.calls.rm], [[], []]);
});

test('a new folder at the same path after the preview is 409, and nothing runs', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  w.inodes.set(w.at('data'), { dev: 1, ino: 999 });
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.status, 409);
  assert.deepEqual([w.calls.run, w.calls.rm], [[], []]);
});

test('a path replaced while compose runs is not removed', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  const run = w.deps.run;
  w.deps.run = async (...a) => { w.inodes.set(w.at('data'), { dev: 1, ino: 999 }); return run(...a); };
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, false);
  assert.deepEqual(w.calls.rm, [w.at('install')]);
  assert.deepEqual(r.steps.at(-1), { what: `remove ${w.at('data')}: it changed since the preview, not removed`, code: 1 });
});

test('a listed path whose identity cannot be read is a blocker', async () => {
  const w = world({ present: ['install', 'data'] });
  w.inodes.delete(w.at('data'));
  assert.deepEqual((await removalPlan(w.env, w.deps)).blockers, [`${w.at('data')} could not be checked, so it is not removed`]);
});

test('an edited compose config after the preview is 409, and nothing runs', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  w.hashes.set(join(w.at('install'), 'central', 'compose.yml'), 'h-edited');
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.status, 409);
  assert.deepEqual([w.calls.run, w.calls.rm], [[], []]);
});

test('a project that changes during an earlier step is not taken down', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  const run = w.deps.run;
  w.deps.run = async (...a) => { w.containers.push({ ...w.containers[1], id: 'eee', name: 'central-extra-1' }); return run(...a); };
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, false);
  assert.equal(w.calls.run.length, 1);
  assert.deepEqual(w.calls.rm, []);
  assert.deepEqual(r.steps.at(-1), { what: `docker compose down -v of project central in ${join(w.at('install'), 'central')}: it changed since the preview, not run`, code: 1 });
});

test('a compose config that is missing or unreadable is a blocker', async () => {
  const w = world({ present: ['install'] });
  w.hashes.delete(join(w.at('install'), 'site', 'compose.yml'));
  assert.deepEqual((await removalPlan(w.env, w.deps)).blockers, [`compose project site: config ${join(w.at('install'), 'site', 'compose.yml')} could not be read, so it is not removed`]);
  const v = world({ present: ['install'] });
  v.containers.forEach((c) => { if (c.project === 'central') c.configFiles = []; });
  assert.deepEqual((await removalPlan(v.env, v.deps)).blockers, ['compose project central names no config file, so it is not removed']);
});

test('a project with a member outside the install, or in another folder, is a blocker', async () => {
  const w = world({ present: ['install'] });
  w.containers.push({ id: 'fff', name: 'site-other-1', project: 'site', dir: '/srv/elsewhere', configFiles: ['/srv/elsewhere/compose.yml'] });
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, ['compose project site also has containers outside the install (in /srv/elsewhere), so it is not removed']);
  assert.deepEqual(plan.items.filter((i) => i.kind === 'compose').map((i) => i.project), ['central']);
  const v = world({ present: ['install'] });
  v.containers.push({ id: 'ggg', name: 'site-x-1', project: 'site', dir: join(v.at('install'), 'central'), configFiles: [join(v.at('install'), 'central', 'compose.yml')] });
  assert.deepEqual((await removalPlan(v.env, v.deps)).blockers, ['compose project site has containers in more than one folder, so it is not removed']);
});

test('a project whose containers share a folder but name different configs is removed with every config', async () => {
  // The site install's self-update adds docker-compose.updater.yml: the containers it recreates name both files,
  // the ones it left alone name only the first (checklist row X1).
  const w = world({ present: ['install'] });
  const site = join(w.at('install'), 'site');
  const extra = join(site, 'compose.updater.yml');
  w.hashes.set(extra, 'h-updater');
  w.containers.find((c) => c.id === 'ccc').configFiles = [join(site, 'compose.yml'), extra];
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, []);
  const item = plan.items.find((i) => i.kind === 'compose' && i.project === 'site');
  assert.deepEqual(item.configFiles, [join(site, 'compose.yml'), extra]);
  assert.deepEqual(item.configHashes, ['h-site', 'h-updater']);
});

test('a project whose containers name configs that do not extend one another is a blocker', async () => {
  // [base, a] and [base, b]: no container ran with both overlays, and their order would rest on the listing order.
  const w = world({ present: ['install'] });
  const site = join(w.at('install'), 'site');
  const [a, b] = [join(site, 'a.yml'), join(site, 'b.yml')];
  w.hashes.set(a, 'h-a'); w.hashes.set(b, 'h-b');
  w.containers.find((c) => c.id === 'aaa').configFiles = [join(site, 'compose.yml'), a];
  w.containers.find((c) => c.id === 'ccc').configFiles = [join(site, 'compose.yml'), b];
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, ['compose project site has containers whose config lists do not extend one another, so it is not removed']);
  assert.deepEqual(plan.items.filter((i) => i.kind === 'compose').map((i) => i.project), ['central']);
});

test('containers outside every install folder are left out of the plan', async () => {
  const w = world({ present: ['install'] });
  w.containers.push({ id: 'zzz', name: 'other-db-1', project: 'other', dir: '/srv/other', configFiles: ['/srv/other/compose.yml'] });
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.items.filter((i) => i.kind === 'compose').map((i) => i.project), ['site', 'central']);
  assert.deepEqual(plan.blockers, []);
});

test('the docker listing keeps a container with a project and no folder, and drops ones with neither', () => {
  const rows = [
    ['id1', 'site-db-1', 'site', '/home/u/cu-test/site', '/home/u/cu-test/site/compose.yml,/home/u/cu-test/site/extra.yml'].join('\t'),
    ['id2', 'site-odd-1', 'site', '', ''].join('\t'),
    ['id3', 'plain', '', '', ''].join('\t'),
    '',
  ].join('\n');
  assert.deepEqual(parseComposeListing(rows), [
    { id: 'id1', name: 'site-db-1', project: 'site', dir: '/home/u/cu-test/site', configFiles: ['/home/u/cu-test/site/compose.yml', '/home/u/cu-test/site/extra.yml'] },
    { id: 'id2', name: 'site-odd-1', project: 'site', dir: '', configFiles: [] },
  ]);
});

test('a project with a member that has no working folder is a blocker', async () => {
  const w = world({ present: ['install'] });
  w.containers.push({ id: 'hhh', name: 'site-odd-1', project: 'site', dir: '', configFiles: [] });
  const plan = await removalPlan(w.env, w.deps);
  assert.deepEqual(plan.blockers, ['compose project site has a container with no working folder, so it is not removed']);
  assert.deepEqual(plan.items.filter((i) => i.kind === 'compose').map((i) => i.project), ['central']);
});

test('a changed .env in a project after the preview is 409, and an unreadable one is a blocker', async () => {
  const w = world({ present: ['install', 'data'] });
  const site = join(w.at('install'), 'site');
  w.envs.set(site, 'h-env-1');
  const { token } = await removalPlan(w.env, w.deps);
  w.envs.set(site, 'h-env-2');
  assert.equal((await removeInstall(w.env, token, w.deps)).status, 409);
  assert.deepEqual([w.calls.run, w.calls.rm], [[], []]);
  w.envs.set(site, null);
  assert.deepEqual((await removalPlan(w.env, w.deps)).blockers, [`compose project site: ${join(site, '.env')} could not be read, so it is not removed`]);
});

test('a process that starts using a listed path during an earlier step stops the removal there', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  const run = w.deps.run;
  w.deps.run = async (...a) => {
    const d = join(w.proc, '555');
    if (!existsSync(d)) { mkdirSync(join(d, 'fd'), { recursive: true }); writeFileSync(join(d, 'comm'), 'vim\n'); symlinkSync(w.at('data'), join(d, 'cwd')); }
    return run(...a);
  };
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, false);
  assert.equal(w.calls.run.length, 1);
  assert.deepEqual(w.calls.rm, []);
  assert.deepEqual(r.steps.at(-1), { what: `stopped: process 555 (vim) is using ${w.at('data')}`, code: 1 });
});

test('every docker call uses the one connection the preview was made on, and a changed one is 409', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, true);
  assert.deepEqual([...new Set(w.calls.hosts)], ['unix:///run/docker.sock']);
  const v = world({ present: ['install', 'data'] });
  const t2 = (await removalPlan(v.env, v.deps)).token;
  v.target.host = 'unix:///run/user/1000/docker.sock';
  assert.equal((await removeInstall(v.env, t2, v.deps)).status, 409);
  assert.deepEqual([v.calls.run, v.calls.rm], [[], []]);
});

test('a remote or unknown docker connection is a blocker', async () => {
  const w = world({ present: ['install'] });
  w.target.host = 'tcp://10.0.0.5:2376';
  assert.deepEqual((await removalPlan(w.env, w.deps)).blockers, ['docker connects to tcp://10.0.0.5:2376, not a local socket, so nothing is removed']);
  w.deps.dockerTarget = async () => { throw new Error('context "x" does not exist'); };
  assert.deepEqual((await removalPlan(w.env, w.deps)).blockers, ['the docker connection could not be found: context "x" does not exist']);
});

test('a process that starts while the last listing before a step runs still stops it', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  const list = w.deps.listContainers;
  let n = 0;
  w.deps.listContainers = async (h) => {
    n += 1;
    // 1: the rebuilt plan in removeInstall; 2: the check right before the first compose step.
    if (n === 2) { const d = join(w.proc, '556'); mkdirSync(join(d, 'fd'), { recursive: true }); writeFileSync(join(d, 'comm'), 'less\n'); symlinkSync(join(w.at('install'), 'site'), join(d, 'cwd')); }
    return list(h);
  };
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, false);
  assert.deepEqual([w.calls.run, w.calls.rm], [[], []]);
  assert.deepEqual(r.steps.at(-1), { what: `stopped: process 556 (less) is using ${join(w.at('install'), 'site')}`, code: 1 });
});

test('the real docker calls pin the resolved connection and drop DOCKER_CONTEXT (fake docker program)', async () => {
  const bin = tmp();
  const log = join(bin, 'calls.log');
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
echo "ctx=$DOCKER_CONTEXT host=$DOCKER_HOST args=$*" >> ${log}
case "$1 $2" in
  "context inspect") echo "unix:///fake/docker.sock" ;;
  "ps -a") printf 'id1\tsite-db-1\tsite\t/x/site\t/x/site/compose.yml\n' ;;
  "volume ls") printf 'site_db-data\nsite_cache\n' ;;
esac
exit 0
`);
  chmodSync(join(bin, 'docker'), 0o755);
  const saved = { PATH: process.env.PATH, DOCKER_CONTEXT: process.env.DOCKER_CONTEXT, DOCKER_HOST: process.env.DOCKER_HOST };
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.DOCKER_CONTEXT = 'fixture-context';
  delete process.env.DOCKER_HOST;
  try {
    const d = removalDeps(tmp());
    const host = await d.dockerTarget();
    assert.equal(host, 'unix:///fake/docker.sock');
    assert.deepEqual((await d.listContainers(host)).map((c) => c.id), ['id1']);
    assert.deepEqual(await d.listVolumes(host, 'site'), ['site_db-data', 'site_cache']);
    assert.equal(await d.run('docker', ['compose', '-p', 'site', 'down', '-v'], { cwd: bin, dockerHost: host }), 0);
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(lines[0], 'ctx=fixture-context host= args=context inspect --format {{.Endpoints.docker.Host}}');
    for (const l of lines.slice(1)) assert.match(l, /^ctx= host=unix:\/\/\/fake\/docker\.sock args=/);
    assert.equal(lines[2], 'ctx= host=unix:///fake/docker.sock args=volume ls --filter label=com.docker.compose.project=site --format {{.Name}}');
    assert.equal(lines.length, 4);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.DOCKER_CONTEXT === undefined) delete process.env.DOCKER_CONTEXT; else process.env.DOCKER_CONTEXT = saved.DOCKER_CONTEXT;
    if (saved.DOCKER_HOST !== undefined) process.env.DOCKER_HOST = saved.DOCKER_HOST;
  }
});

test('the real volume calls find attached anonymous and declared custom-named volumes, not external ones (fake docker program)', async () => {
  const bin = tmp();
  const log = join(bin, 'calls.log');
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
echo "host=$DOCKER_HOST cwd=$(pwd) args=$*" >> ${log}
case "$1" in
  inspect) echo "3f9c0anon site_db-data " ;;
  compose) echo '{"name":"site","volumes":{"db-data":{"name":"site_db-data"},"reports":{"name":"custom-reports"},"plain":{},"shared":{"name":"shared-media","external":true}}}' ;;
esac
exit 0
`);
  chmodSync(join(bin, 'docker'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}:${saved}`;
  try {
    const d = removalDeps(tmp());
    const host = 'unix:///fake/docker.sock';
    assert.deepEqual(await d.mountedVolumes(host, ['aaa', 'ccc']), ['3f9c0anon', 'site_db-data']);
    assert.deepEqual(await d.mountedVolumes(host, []), []);
    assert.deepEqual(await d.declaredVolumes(host, { project: 'site', dir: bin, configFiles: ['/x/site/compose.yml'] }), ['site_db-data', 'custom-reports', 'site_plain']);
    const lines = readFileSync(log, 'utf8').trim().split('\n');
    assert.deepEqual(lines, [
      `host=${host} cwd=${process.cwd()} args=inspect --format {{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}} aaa ccc`,
      `host=${host} cwd=${bin} args=compose -p site -f /x/site/compose.yml --profile * config --format json`,
    ]);
  } finally { process.env.PATH = saved; }
});

test('an explicit DOCKER_CONTEXT wins over DOCKER_HOST, as docker itself decides (fake docker program)', async () => {
  const bin = tmp();
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\n[ "$1 $2" = "context inspect" ] && echo "tcp://10.0.0.5:2376"\nexit 0\n');
  chmodSync(join(bin, 'docker'), 0o755);
  const saved = { PATH: process.env.PATH, DOCKER_CONTEXT: process.env.DOCKER_CONTEXT, DOCKER_HOST: process.env.DOCKER_HOST };
  process.env.PATH = `${bin}:${saved.PATH}`;
  process.env.DOCKER_CONTEXT = 'remote-fixture';
  process.env.DOCKER_HOST = 'unix:///run/docker.sock';
  try {
    assert.equal(await removalDeps(tmp()).dockerTarget(), 'tcp://10.0.0.5:2376');
  } finally {
    process.env.PATH = saved.PATH;
    for (const k of ['DOCKER_CONTEXT', 'DOCKER_HOST']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});

test('a removal that runs every step but leaves something in the way says finished, not done', async () => {
  const w = world({ present: ['install', 'data'] });
  const { token } = await removalPlan(w.env, w.deps);
  w.deps.inTheWay = async () => ['port 8081 is taken'];
  const r = await removeInstall(w.env, token, w.deps);
  assert.equal(r.ok, false);
  assert.deepEqual(w.calls.log, ['ti: removal finished: 4 steps, 1 thing left in the way; see removals.jsonl']);
});

// A folder inside a listed path that this user cannot empty (root's, from a container) would stop the removal
// halfway: the preview names it, and nothing is removed.
test('a folder this user cannot empty blocks the removal, named, with sudo', async () => {
  const w = world({ present: ['install', 'data'] });
  const pg = join(w.at('install'), 'site', 'pgdata');
  w.deps.cannotEmpty = (p) => (p === w.at('install') ? pg : null);
  const plan = await removalPlan(w.env, w.deps);
  assert.ok(plan.blockers.includes(`${pg} cannot be changed by this user, so nothing is removed; fix it with sudo, then check again`));
  assert.equal((await removeInstall(w.env, plan.token, w.deps)).status, 423);
  assert.deepEqual([w.calls.rm, w.calls.run], [[], []]);
});

test('cannotEmpty finds a folder without write access, deep inside, and skips links (real files)', () => {
  if (process.getuid?.() === 0) return;
  const top = tmp();
  const deep = join(top, 'a', 'b');
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(deep, 'f'), 'x');
  const d = removalDeps(tmp());
  assert.equal(d.cannotEmpty(top), null);
  chmodSync(deep, 0o500);
  try {
    assert.equal(d.cannotEmpty(top), deep);
  } finally { chmodSync(deep, 0o700); }
  const other = tmp();
  chmodSync(other, 0o500);
  symlinkSync(other, join(top, 'link'));
  try { assert.equal(d.cannotEmpty(top), null); } finally { chmodSync(other, 0o700); }
  // The folder that holds the target must be writable too, for a folder, a file or a link alike.
  const parent = tmp();
  const install = join(parent, 'install');
  mkdirSync(install);
  writeFileSync(join(parent, 'file'), 'x');
  symlinkSync(other, join(parent, 'link'));
  chmodSync(parent, 0o500);
  try {
    for (const t of ['install', 'file', 'link']) assert.equal(d.cannotEmpty(join(parent, t)), parent, t);
  } finally { chmodSync(parent, 0o700); }
});

// rm needs write access to a folder only to delete what is in it: an empty folder it cannot write still goes.
test('cannotEmpty passes an empty folder this user cannot write, and stops at one with entries (real files)', () => {
  if (process.getuid?.() === 0) return;
  const top = tmp();
  const locked = join(top, 'locked');
  mkdirSync(locked);
  chmodSync(locked, 0o555);
  try {
    assert.equal(cannotEmpty(top), null);
    chmodSync(locked, 0o755);
    writeFileSync(join(locked, 'f'), 'x');
    chmodSync(locked, 0o555);
    assert.equal(cannotEmpty(top), locked);
  } finally { chmodSync(locked, 0o755); }
});

// In a sticky folder (like /tmp) only the owner of an entry, or of the folder, may delete the entry.
test('cannotEmpty stops at a sticky folder that holds an entry of another user', () => {
  const top = tmp();
  const sticky = join(top, 'shared');
  mkdirSync(sticky);
  writeFileSync(join(sticky, 'theirs'), 'x');
  const me = 1000;
  const other = 2000;
  // The test cannot make a file of another user, so ownership and the sticky bit are told through lstat.
  const lstat = (p) => {
    const st = lstatSync(p);
    const fake = { isDirectory: () => st.isDirectory(), mode: st.mode & ~0o1000, uid: me };
    if (p === sticky) { fake.mode |= 0o1000; fake.uid = other; }
    if (p === join(sticky, 'theirs')) fake.uid = other;
    return fake;
  };
  assert.equal(cannotEmpty(top, { uid: me, lstat, stat: lstat }), sticky);
  // The folder's owner may delete anything in it.
  assert.equal(cannotEmpty(top, { uid: other, lstat, stat: lstat }), null);
  // Only the entry of this user: it goes.
  const mine = (p) => { const f = lstat(p); if (p === join(sticky, 'theirs')) f.uid = me; return f; };
  assert.equal(cannotEmpty(top, { uid: me, lstat: mine, stat: mine }), null);
  // The same rule for the target itself, when the folder that holds it is sticky.
  const holderSticky = (p) => {
    const st = lstatSync(p);
    const fake = { isDirectory: () => st.isDirectory(), mode: st.mode & ~0o1000, uid: me };
    if (p === top) { fake.mode |= 0o1000; fake.uid = other; }
    if (p === sticky) fake.uid = other;
    return fake;
  };
  assert.equal(cannotEmpty(sticky, { uid: me, lstat: holderSticky, stat: holderSticky }), top);
});

// /proc names a process's folder by its real path; a listed path reached through a link is compared by its own.
test('a process inside a listed path reached through a link is a blocker', async () => {
  const w = world({ present: ['install'], procs: [{ pid: 555, comm: 'tail', cwd: () => '/real/disk/cu-test/site' }] });
  w.deps.realPath = (p) => (p === w.at('install') ? '/real/disk/cu-test' : p);
  const plan = await removalPlan(w.env, w.deps);
  assert.ok(plan.blockers.includes(`process 555 (tail) is using ${w.at('install')}`), plan.blockers.join('\n'));
});

// The last check before a removal runs the slow /proc scan first, then the quick ones, so a desktop app that
// appears while the scan reads is still seen.
test('a desktop app that appears during the process scan is a blocker', async () => {
  const w = world({ present: ['install'] });
  let appeared = false;
  const exists = w.deps.exists;
  w.deps.exists = (p) => (p === w.at('app') ? appeared : exists(p));
  w.deps.realPath = (p) => { appeared = true; return p; };
  const plan = await removalPlan(w.env, w.deps);
  assert.ok(plan.blockers.includes(`${w.at('app')} is the desktop app. Remove it with the guide's Remove steps, then check again.`), plan.blockers.join('\n'));
});
