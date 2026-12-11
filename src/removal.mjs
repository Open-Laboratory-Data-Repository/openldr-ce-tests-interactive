// Removing an earlier install so a run can start clean. Only the checklist's environment decides what may go:
// the compose projects found under its containersFrom folders (docker compose down -v) and its absent paths.
// A manual path (the desktop app) is never removed: it blocks until the operator removes it. The plan carries a
// token, a hash of what it shows; removal builds the plan again and refuses unless the token still matches,
// so what is removed is what the operator saw.
import { createHash } from 'node:crypto';
import { readdir as readdirP, readFile as readFileP, readlink as readlinkP } from 'node:fs/promises';
import { accessSync, constants, appendFileSync, existsSync, realpathSync, lstatSync, statSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { expandHome, isInside } from './paths.mjs';
import { containersUnder, environmentInTheWay, publishedPortsUnder, dockerEnv, dockerTarget } from './preflight.mjs';

export { dockerTarget };

// The docker ps rows: ID, name, project, working folder, config files, tab separated. A row with a project
// is kept even without a folder, so a project with such a member can be refused; one with neither is not compose.
export function parseComposeListing(stdout) {
  const out = [];
  for (const l of String(stdout).split('\n')) {
    const [id, name = '', project = '', wd = '', files = ''] = l.split('\t');
    if (!id || (!project && !wd)) continue;
    out.push({ id, name, project, dir: wd, configFiles: files.split(',').map((f) => f.trim()).filter(Boolean) });
  }
  return out;
}

// Every container, running or not, that docker compose made, wherever its folder is: each with its ID, name,
// compose project, working folder and config files, as the containers' own labels record them.
export function composeContainers(host) {
  const label = (k) => `{{.Label "com.docker.compose.${k}"}}`;
  const format = ['{{.ID}}', '{{.Names}}', label('project'), label('project.working_dir'), label('project.config_files')].join('\t');
  return new Promise((done, fail) => {
    execFile('docker', ['ps', '-a', '--no-trunc', '--format', format], { timeout: 15000, env: dockerEnv(host) }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      done(parseComposeListing(stdout));
    });
  });
}

// The named volumes docker labels with this compose project, on the pinned connection.
export function composeVolumes(host, project) {
  return new Promise((done, fail) => {
    execFile('docker', ['volume', 'ls', '--filter', `label=com.docker.compose.project=${project}`, '--format', '{{.Name}}'], { timeout: 15000, env: dockerEnv(host) }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      done(stdout.split('\n').map((l) => l.trim()).filter(Boolean));
    });
  });
}

// The volumes these containers mount, anonymous ones included, on the pinned connection.
export function mountedVolumes(host, ids) {
  if (!ids.length) return Promise.resolve([]);
  const format = '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}';
  return new Promise((done, fail) => {
    execFile('docker', ['inspect', '--format', format, ...ids], { timeout: 15000, env: dockerEnv(host) }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      done(stdout.split(/\s+/).filter(Boolean));
    });
  });
}

// Each running container and the host paths it bind-mounts, on the pinned connection. Docker Desktop may spell a
// host path with a /host_mnt prefix; it is given without it.
export function bindMounts(host) {
  const run = (args) => new Promise((done, fail) => {
    execFile('docker', args, { timeout: 15000, env: dockerEnv(host), maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      done(stdout);
    });
  });
  return run(['ps', '-q', '--no-trunc']).then(async (out) => {
    const ids = out.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!ids.length) return [];
    const format = '{{.Id}}\t{{.Name}}{{range .Mounts}}{{if eq .Type "bind"}}\t{{.Source}}{{end}}{{end}}';
    return parseBindMounts(await run(['inspect', '--format', format, ...ids]));
  });
}

export function parseBindMounts(text) {
  return text.split('\n').filter((l) => l.trim()).map((l) => {
    const [id, name, ...sources] = l.split('\t');
    return { id, name: name.replace(/^\//, ''), sources: sources.filter(Boolean).map((p) => p.replace(/^\/host_mnt(?=\/)/, '')) };
  });
}

// The non-external named volumes the project's config declares, by the names compose resolves for them. Read only:
// docker compose config prints the resolved config and changes nothing.
export function declaredVolumes(host, { project, dir, configFiles }) {
  // --profile '*' as compose down gets it, so a volume only a service in an off profile uses is listed too.
  const args = ['compose', '-p', project, ...configFiles.flatMap((f) => ['-f', f]), '--profile', '*', 'config', '--format', 'json'];
  return new Promise((done, fail) => {
    execFile('docker', args, { cwd: dir, timeout: 15000, env: dockerEnv(host), maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { fail(new Error((stderr || err.message).trim().split('\n')[0])); return; }
      let config;
      try { config = JSON.parse(stdout); } catch { fail(new Error('docker compose config did not print JSON')); return; }
      const out = [];
      for (const [key, v] of Object.entries(config.volumes ?? {})) {
        if (v?.external) continue;
        out.push(typeof v?.name === 'string' && v.name ? v.name : `${project}_${key}`);
      }
      done(out);
    });
  });
}

// The first folder rm -r of path would fail in, null when none: the folder that holds path (for a folder, a file
// or a link alike), then every folder at or under it. rm must list a folder (read and search), and change it
// (write) only when something is in it. In a sticky folder (like /tmp) an entry goes only if this user owns it or
// the folder. Links are not followed: rm removes a link, never what it points to. The holder is read through
// links, as the kernel does; uid, lstat and stat are for tests. A permission check only: it cannot foresee a
// change made after it, or every other limit a filesystem may set (a read-only mount, an immutable file).
export function cannotEmpty(path, { uid = process.getuid?.() ?? -1, lstat = lstatSync, stat = statSync } = {}) {
  const mayDelete = (folder, entry) => uid === 0 || (folder.mode & 0o1000) === 0 || folder.uid === uid || entry.uid === uid;
  const walk = (dir, dirSt) => {
    let entries;
    try {
      accessSync(dir, constants.R_OK | constants.X_OK);
      entries = readdirSync(dir);
    } catch { return dir; }
    if (entries.length === 0) return null;
    try { accessSync(dir, constants.W_OK); } catch { return dir; }
    for (const name of entries) {
      const p = join(dir, name);
      let st;
      try { st = lstat(p); } catch { return dir; }
      if (!mayDelete(dirSt, st)) return dir;
      if (st.isDirectory()) {
        const found = walk(p, st);
        if (found) return found;
      }
    }
    return null;
  };
  let st;
  try { st = lstat(path); } catch { return null; }
  const holder = dirname(path);
  let holderSt;
  try {
    accessSync(holder, constants.W_OK | constants.X_OK);
    holderSt = stat(holder);
  } catch { return holder; }
  if (!mayDelete(holderSt, st)) return holder;
  return st.isDirectory() ? walk(path, st) : null;
}

function aliveNow(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function removalDeps(stateDir) {
  return {
    exists: existsSync,
    dockerTarget,
    listContainers: composeContainers,
    listVolumes: composeVolumes,
    log: (line) => console.log(line),
    cannotEmpty,
    realPath: (p) => { try { return realpathSync(p); } catch { return p; } },
    mountedVolumes,
    declaredVolumes,
    bindMounts,
    fileHash: (f) => { try { return createHash('sha256').update(readFileSync(f)).digest('hex'); } catch { return null; } },
    // The default .env compose reads from the project folder: its hash only, never its values.
    envHash: (dir) => {
      const f = join(dir, '.env');
      if (!existsSync(f)) return 'none';
      try { return createHash('sha256').update(readFileSync(f)).digest('hex'); } catch { return null; }
    },
    stat: (p) => { try { const s = lstatSync(p); return { dev: s.dev, ino: s.ino }; } catch { return null; } },
    procRoot: '/proc',
    x99Lock: '/tmp/.X99-lock',
    alive: aliveNow,
    // Compose runs on the pinned connection with the small fixed environment.
    run: (cmd, args, { cwd, dockerHost }) => new Promise((done) => {
      const child = spawn(cmd, args, { cwd, env: dockerEnv(dockerHost), stdio: 'ignore' });
      child.on('error', () => done(127));
      child.on('close', (code) => done(code ?? 1));
    }),
    rm: async (p) => rmSync(p, { recursive: true, force: false }),
    // The check after removal asks the same docker the removal used.
    inTheWay: (env, host) => environmentInTheWay(env, host ? {
      containersUnder: (d) => containersUnder(d, dockerEnv(host)),
      publishedPortsUnder: (d) => publishedPortsUnder(d, dockerEnv(host)),
    } : {}),
    stateDir,
    now: () => new Date(),
  };
}

const readLink = async (p) => { try { return await readlinkP(p); } catch { return null; } };
// Docker Desktop's file sharing shares all of /home with its VM and keeps files open after the containers that
// used them are gone, until Docker Desktop restarts. Removing a folder it holds still works. Matched by its exact
// program, never by its name; its working folder is still checked.
const DOCKER_FILE_SHARING = '/opt/docker-desktop/bin/virtiofsd';

// The docker connection of the Docker Desktop a file-sharing process belongs to: its socket sits beside the
// file-sharing socket the process is given. null when the process names none.
async function sharingSocket(dir) {
  let args;
  try { args = (await readFileP(join(dir, 'cmdline'), 'utf8')).split('\0'); } catch { return null; }
  const arg = args.find((a) => a.startsWith('--socket-path='));
  if (!arg) return null;
  const path = arg.slice('--socket-path='.length);
  return path.startsWith('/') ? `unix://${join(dirname(path), 'docker.sock')}` : null;
}
const under = (target, place) => target === place || isInside(target, place);

// Each live process whose working folder or an open file is under one of the places: one line per process.
// /proc gives real paths, so each place is matched by its own path and by its real path. Read without blocking
// the server. Processes of other users cannot be read and are not seen.
async function processesUsing(procRoot, places, realPath, { sharingCleared = null } = {}) {
  const out = [];
  const spots = places.map((p) => ({ ...p, reals: [...new Set([p.real, realPath(p.real)])] }));
  let pids;
  try { pids = (await readdirP(procRoot)).filter((n) => /^\d+$/.test(n)); } catch { return out; }
  for (const pid of pids) {
    const dir = join(procRoot, pid);
    const targets = [await readLink(join(dir, 'cwd'))];
    // Docker Desktop's file sharing: its open files are left out only once the running containers' bind mounts
    // have been checked, since a container still at work reaches the install through those same files.
    const sharing = Boolean(sharingCleared) && await readLink(join(dir, 'exe')) === DOCKER_FILE_SHARING
      && await sharingSocket(dir) === sharingCleared;
    let fds = [];
    if (!sharing) { try { fds = await readdirP(join(dir, 'fd')); } catch { fds = []; } }
    for (const fd of fds) targets.push(await readLink(join(dir, 'fd', fd)));
    let hit = null;
    for (const t of targets) {
      if (!t || !t.startsWith('/')) continue;
      hit = spots.find((p) => p.reals.some((r) => under(t, r)));
      if (hit) break;
    }
    if (!hit) continue;
    let comm = '?';
    try { comm = (await readFileP(join(dir, 'comm'), 'utf8')).trim() || '?'; } catch { comm = '?'; }
    out.push(`process ${pid} (${comm}) is using ${hit.shown}`);
  }
  return out;
}

// The compose projects of the install: each project with a container under a containersFrom folder. A project
// is an item only when every container docker has under that project name sits in one folder of the install,
// with one readable config; its item holds the exact containers and the config's content hash, so any change
// is a new token. Anything less certain is a blocker, never a guess.
function composeFolders(env, deps) {
  return (env?.absent?.containersFrom ?? []).map((f) => ({ shown: f, real: expandHome(f) })).filter((f) => deps.exists(f.real));
}

// The one docker connection a removal uses, resolved for the preview and bound into its token. Only a local
// socket is accepted: a remote daemon's containers are not this computer's install.
async function dockerConnection(deps, blockers) {
  let host;
  try { host = await deps.dockerTarget(); } catch (e) { blockers.push(`the docker connection could not be found: ${e.message}`); return null; }
  if (!String(host).startsWith('unix://')) { blockers.push(`docker connects to ${host}, not a local socket, so nothing is removed`); return null; }
  return host;
}

async function composeItems(env, deps, blockers, host) {
  const folders = composeFolders(env, deps);
  if (!folders.length || !host) return [];
  let all;
  try { all = await deps.listContainers(host); } catch (e) { blockers.push(`containers could not be listed: ${e.message}`); return []; }
  const inInstall = (c) => Boolean(c.dir) && folders.some((f) => under(c.dir, f.real));
  const projects = [];
  for (const c of all.filter(inInstall)) {
    if (!c.project) { blockers.push(`container ${c.name} in ${c.dir} has no compose project, so it is not removed`); continue; }
    if (!projects.includes(c.project)) projects.push(c.project);
  }
  const items = [];
  for (const project of projects) {
    const members = all.filter((c) => c.project === project);
    if (members.some((c) => !c.dir)) { blockers.push(`compose project ${project} has a container with no working folder, so it is not removed`); continue; }
    const outside = [...new Set(members.filter((c) => !inInstall(c)).map((c) => c.dir))];
    if (outside.length) { blockers.push(`compose project ${project} also has containers outside the install (in ${outside.join(', ')}), so it is not removed`); continue; }
    if (new Set(members.map((c) => c.dir)).size > 1) {
      blockers.push(`compose project ${project} has containers in more than one folder, so it is not removed`);
      continue;
    }
    // One folder, but the containers may name different configs: a self-update adds an overlay file, and only the
    // containers it recreated name it. The longest list is taken when every other list is its start, so compose
    // down gets a list some container ran with. Lists that branch ([base, a] and [base, b]) are left alone.
    const { dir } = members[0];
    const configFiles = members.map((c) => c.configFiles).reduce((a, b) => (b.length > a.length ? b : a), []);
    if (members.some((c) => c.configFiles.some((f, i) => configFiles[i] !== f))) {
      blockers.push(`compose project ${project} has containers whose config lists do not extend one another, so it is not removed`);
      continue;
    }
    if (!configFiles.length) { blockers.push(`compose project ${project} names no config file, so it is not removed`); continue; }
    const configHashes = configFiles.map((f) => deps.fileHash(f));
    const unread = configFiles.find((f, i) => !configHashes[i]);
    if (unread) { blockers.push(`compose project ${project}: config ${unread} could not be read, so it is not removed`); continue; }
    const envHash = deps.envHash(dir);
    if (!envHash) { blockers.push(`compose project ${project}: ${join(dir, '.env')} could not be read, so it is not removed`); continue; }
    // docker compose down -v also removes volumes: the project's labelled ones, the anonymous ones attached to its
    // containers, and the non-external ones its config declares, by their resolved names. All of them are shown and
    // bound into the token; when any of the three cannot be listed, the project is not removed.
    let volumes;
    try {
      const ids = members.map((c) => c.id);
      const sets = await Promise.all([deps.listVolumes(host, project), deps.mountedVolumes(host, ids), deps.declaredVolumes(host, { project, dir, configFiles })]);
      volumes = [...new Set(sets.flat())].sort();
    } catch (e) {
      blockers.push(`compose project ${project}: its volumes could not be listed (${e.message}), so it is not removed`);
      continue;
    }
    items.push({ kind: 'compose', project, dir, configFiles, configHashes, envHash, containers: members.map((c) => `${c.id} ${c.name}`).sort(), volumes });
  }
  return items;
}

// What blocks removing these items right now: the desktop app, a process using one of them, the virtual screen.
// Checked for the preview and again right before each step that removes something.
// exemptPlanned: the containers compose down will stop are left out; false once compose down has run.
async function liveBlockers(env, deps, items, host, { exemptPlanned = true } = {}) {
  const places = items.map((i) => (i.kind === 'compose' ? { real: i.dir, shown: i.dir } : { real: expandHome(i.path), shown: i.path }));
  const realPath = deps.realPath ?? ((p) => p);
  // Running containers that bind-mount a path of the install and are not stopped by this removal.
  const bound = [];
  let bindsChecked = false;
  if (host) {
    try {
      const planned = new Set(items.filter((i) => i.kind === 'compose').flatMap((i) => i.containers.map((c) => c.split(' ')[0])));
      for (const c of await deps.bindMounts(host)) {
        if (exemptPlanned && planned.has(c.id)) continue;
        const why = planned.has(c.id) ? 'still runs after docker compose down and' : null;
        for (const src of c.sources) {
          // A mount inside a place, or one that holds a place: either way the container reaches the install.
          const srcs = [...new Set([src, realPath(src)])];
          const reals = (p) => [p.real, realPath(p.real)];
          const inside = places.find((p) => reals(p).some((r) => srcs.some((x) => under(x, r))));
          const holds = inside ? null : places.find((p) => reals(p).some((r) => srcs.some((x) => under(r, x))));
          const where = inside ? `inside ${inside.shown}` : holds ? `which holds ${holds.shown}` : null;
          if (where && why) bound.push(`container ${c.name} ${why} mounts ${src}, ${where}`);
          else if (where) bound.push(`container ${c.name} mounts ${src}, ${where}, and is not part of the removal`);
        }
      }
      bindsChecked = true;
    } catch (e) {
      bound.push(`the running containers' bind mounts could not be listed: ${e.message}`);
    }
  }
  // The slow /proc scan first, then the quick checks, so nothing that appears while it reads is missed.
  // Docker Desktop's open files are left out only when the bind mounts came from that same Docker Desktop.
  const using = await processesUsing(deps.procRoot, places, realPath, { sharingCleared: bindsChecked ? host : null });
  const out = [];
  for (const p of env?.manual ?? []) {
    if (deps.exists(expandHome(p))) out.push(`${p} is the desktop app. Remove it with the guide's Remove steps, then check again.`);
  }
  out.push(...using, ...bound);
  let x99 = null;
  try { x99 = Number.parseInt(readFileSync(deps.x99Lock, 'utf8').trim(), 10); } catch { x99 = null; }
  if (Number.isInteger(x99) && x99 > 0 && deps.alive(x99)) out.push(`the virtual screen :99 is running (process ${x99})`);
  return out;
}

export async function removalPlan(env, deps) {
  const manual = new Set((env?.manual ?? []).map((p) => expandHome(p)));
  const blockers = [];
  const docker = composeFolders(env, deps).length ? await dockerConnection(deps, blockers) : null;
  const items = await composeItems(env, deps, blockers, docker);
  for (const p of env?.absent?.paths ?? []) {
    const real = expandHome(p);
    if (manual.has(real) || !deps.exists(real)) continue;
    // The path's identity on disk: a new folder at the same path is a different item.
    const id = deps.stat(real);
    if (!id) { blockers.push(`${p} could not be checked, so it is not removed`); continue; }
    // Removing a folder empties every folder inside it: one this user cannot write would stop rm halfway.
    const stuck = deps.cannotEmpty(real);
    if (stuck) blockers.push(`${stuck} cannot be changed by this user, so nothing is removed; fix it with sudo, then check again`);
    items.push({ kind: 'path', path: p, id: `${id.dev}:${id.ino}` });
  }
  blockers.push(...await liveBlockers(env, deps, items, docker));
  const token = createHash('sha256').update(JSON.stringify({ docker, items, blockers })).digest('hex');
  return { docker, items, blockers, token };
}

// 409 when the plan changed since the operator saw it, 423 while something blocks; nothing runs in either.
// Otherwise compose down in each project, stopping at the first that fails, then each path. left: what
// still stands in the way of a clean start afterwards.
// Every ending writes one server log line, so a removal that did not run is seen there too.
export async function removeInstall(env, token, deps) {
  try {
    return await removeChecked(env, token, deps);
  } catch (e) {
    deps.log?.(`ti: removal failed: ${String(e?.message ?? e).split('\n')[0].slice(0, 300)}`);
    throw e;
  }
}

async function removeChecked(env, token, deps) {
  const plan = await removalPlan(env, deps);
  if (plan.token !== token) {
    deps.log?.('ti: removal not run: what it would remove changed since it was shown');
    return { ok: false, status: 409, steps: [], left: [] };
  }
  if (plan.blockers.length) {
    deps.log?.(`ti: removal not run: ${plan.blockers[0]}`);
    return { ok: false, status: 423, steps: [], left: plan.blockers };
  }
  const steps = [];
  const record = (what, code) => {
    steps.push({ what, code });
    appendFileSync(join(deps.stateDir, 'removals.jsonl'), `${JSON.stringify({ what, code, t: deps.now().toISOString() })}\n`, { mode: 0o600 });
    return code === 0;
  };
  // A blocker that appears during the removal stops it before the next step, which is left untouched.
  const clear = async ({ exemptPlanned = true } = {}) => {
    const now = await liveBlockers(env, deps, plan.items, plan.docker, { exemptPlanned });
    if (now.length) record(`stopped: ${now[0]}`, 1);
    return now.length === 0;
  };
  let ok = true;
  for (const item of plan.items.filter((i) => i.kind === 'compose')) {
    // Checked again right before it goes, on the same connection: a project that changed since the preview is
    // left alone. The live blockers come after that listing, so nothing that started during it is missed.
    const now = (await composeItems(env, deps, [], plan.docker)).find((i) => i.project === item.project);
    if (JSON.stringify(now) !== JSON.stringify(item)) { ok = record(`docker compose down -v of project ${item.project} in ${item.dir}: it changed since the preview, not run`, 1); break; }
    if (!(await clear())) { ok = false; break; }
    const files = item.configFiles.flatMap((f) => ['-f', f]);
    ok = record(`docker compose down -v of project ${item.project} in ${item.dir}`, await deps.run('docker', ['compose', '-p', item.project, ...files, '--profile', '*', 'down', '-v'], { cwd: item.dir, dockerHost: plan.docker }));
    if (!ok) break;
  }
  if (ok) {
    for (const item of plan.items.filter((i) => i.kind === 'path')) {
      // compose down has run: every running container counts now, the planned ones too.
      if (!(await clear({ exemptPlanned: false }))) { ok = false; break; }
      // Checked again right before it goes: a path that changed since the preview is left alone.
      const now = deps.stat(expandHome(item.path));
      if (!now || `${now.dev}:${now.ino}` !== item.id) { ok = record(`remove ${item.path}: it changed since the preview, not removed`, 1); break; }
      let code = 0;
      try { await deps.rm(expandHome(item.path)); } catch { code = 1; }
      ok = record(`remove ${item.path}`, code);
      if (!ok) break;
    }
  }
  const left = await deps.inTheWay(env, plan.docker);
  const done = ok && left.length === 0;
  // The record ends with what was still in the way, and the server log says how the removal ended.
  appendFileSync(join(deps.stateDir, 'removals.jsonl'), `${JSON.stringify({ what: 'done', code: done ? 0 : 1, left, t: deps.now().toISOString() })}\n`, { mode: 0o600 });
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const ran = n(steps.length, 'step', 'steps');
  const rest = `${n(left.length, 'thing', 'things')} left in the way; see removals.jsonl`;
  deps.log?.(done ? `ti: removal done: ${ran}, nothing left in the way` : ok ? `ti: removal finished: ${ran}, ${rest}` : `ti: removal stopped: ${ran}, ${rest}`);
  return { ok: done, status: 200, steps, left };
}
