// Each agent runs with its own config folder, holding only a copy of the operator's sign-in, so none of
// the operator's instructions, memory, hooks, plugins or MCP servers load into a run. The sign-in is copied
// as bytes and never printed here.
import { mkdirSync, chmodSync, renameSync, statSync, lstatSync, openSync, writeSync, closeSync, readFileSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expandHome, realPath, isInside } from './paths.mjs';

export const AGENTS = {
  claude: { file: '.credentials.json', source: '~/.claude/.credentials.json', env: 'CLAUDE_CONFIG_DIR', controls: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } },
  codex: { file: 'auth.json', source: '~/.codex/auth.json', env: 'CODEX_HOME', controls: {} },
  // The local tester is a program of this repo: it has no sign-in to copy. Its folder holds the probe's record.
  local: { file: null, source: null, env: null, controls: {} },
};

const mtime = (p) => { try { return statSync(p).mtimeMs; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

export function prepareHome(agent, { root = '~/tests-interactive/agent-home', source } = {}) {
  if (!Object.hasOwn(AGENTS, agent)) throw new Error(`${agent} is not an agent this runner knows`);
  const a = AGENTS[agent];
  const top = expandHome(root);
  const dir = join(top, agent);
  if (a.file === null) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(top, 0o700);
    chmodSync(dir, 0o700);
    return { dir, env: {} };
  }
  const from = expandHome(source ?? a.source);
  // The private home may not be, hold, or sit inside the folder of the operator's own sign-in.
  const fromDir = realPath(dirname(from));
  const home = realPath(dir);
  if (isInside(home, fromDir) || isInside(fromDir, home)) {
    throw new Error(`the ${agent} agent home ${dir} may not overlap the sign-in folder ${dirname(from)}`);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(top, 0o700);
  chmodSync(dir, 0o700);
  const fromTime = mtime(from);
  if (fromTime === null) throw new Error(`the ${agent} sign-in ${from} is missing; sign in with ${agent} first`);
  const copy = join(dir, a.file);
  let copyTime = null;
  try {
    const st = lstatSync(copy);
    if (st.isSymbolicLink()) throw new Error(`the ${agent} sign-in copy ${copy} is a link; remove it by hand`);
    copyTime = st.mtimeMs;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // The agent may refresh its own copy; the operator's file wins only when it is newer.
  if (copyTime === null || fromTime > copyTime) {
    const tmp = `${copy}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeSync(fd, readFileSync(from));
      closeSync(fd);
      renameSync(tmp, copy);
    } catch (e) {
      try { closeSync(fd); } catch { /* already closed */ }
      try { unlinkSync(tmp); } catch { /* not there */ }
      throw e;
    }
  }
  chmodSync(copy, 0o600);
  return { dir, env: { [a.env]: dir } };
}

// Plain variables an agent process may inherit. Everything else of the runner's environment is dropped:
// keys, tokens and any variable that changes what the CLI loads.
const PLAIN = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_[A-Z]+|TERM|TZ|TMPDIR|XDG_RUNTIME_DIR)$/;
// Variables the runner itself may add for a run.
const RUNNER = /^(DISPLAY|TI_RUN|TI_ATTEMPT|TI_LOCAL)$/;

// The whole environment of an agent process, for the probe and for section runs alike.
export function agentEnv(agent, { home, base = process.env, extra = {} }) {
  if (!Object.hasOwn(AGENTS, agent)) throw new Error(`${agent} is not an agent this runner knows`);
  const env = {};
  for (const [k, v] of Object.entries(base)) if (PLAIN.test(k) && typeof v === 'string') env[k] = v;
  for (const [k, v] of Object.entries(extra)) {
    if (!PLAIN.test(k) && !RUNNER.test(k)) throw new Error(`${k} is not allowed in an agent's environment`);
    env[k] = String(v);
  }
  const a = AGENTS[agent];
  return { ...env, ...(a.env ? { [a.env]: home } : {}), ...a.controls };
}
