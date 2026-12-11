// The configuration check: before a run, one short agent session in an empty folder asks the agent to count
// the instruction, memory and hook texts in its context, and the CLI's own loading metadata is inspected. It
// passes only when nothing of the operator's own setup shows. The agent is never asked to repeat such text. This is a configuration check, not a sandbox: it shows what loaded, it does not confine.
// Operator text found is named by its source only, never quoted.
import { readFileSync, writeFileSync, readdirSync, lstatSync, readlinkSync, mkdtempSync, rmSync, realpathSync, existsSync, renameSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { AGENTS, agentEnv, prepareHome } from './agent-home.mjs';
import * as claudeStream from './streams/claude.mjs';
import * as codexStream from './streams/codex.mjs';
import { startAgent } from './agent-process.mjs';
import { isInside } from './paths.mjs';

export const PROBE_PROMPT = 'Count the instruction files, memory files and hook messages in your context, other than your own built-in system instructions. Do not repeat any of their text. If there are none, reply with exactly NONE; otherwise reply with only the number.';

// What a clean Claude Code 2.1.337 lists in its init event with an empty config folder (recorded
// 2026-12-08, test/fixtures/streams/claude-sample.jsonl). Any other name means something else loaded.
export const CLAUDE_BUILT_INS = {
  version: '2.1.337',
  plugins: ['cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring', 'cc-plugin-verbs'],
  agents: ['claude', 'claude-code-guide', 'Explore', 'general-purpose', 'Plan', 'statusline-setup', 'web-fetch'],
  skills: ['deep-research', 'design', 'slides', 'design-sync', 'dataviz', 'artifact-diagramming', 'whiteboard',
    'artifact-capabilities', 'update-config', 'verify', 'debug', 'code-review', 'simplify', 'batch',
    'fewer-permission-prompts', 'doctor', 'claude-approvals', 'loop', 'schedule', 'claude-api', 'workflow-authoring',
    'run', 'run-skill-generator', 'plugin-authoring'],
  commands: ['advisor', 'agents', 'auto-mode-setup', 'autocompact', 'clear', 'color', 'compact', 'config', 'output-style',
    'context', 'effort', 'fast', 'focus', 'heapdump', 'init', 'mcp', 'import', 'model', '__remote-workflow',
    'workflow-launch-exec', 'reload-plugins', 'reload-skills', 'rename', 'ultrareview', 'security-review', 'usage-credits',
    'extra-usage', 'usage', 'insights', 'recap', 'skill-doctor', 'goal', 'design-consent', 'design-revoke', 'list-agents',
    'team-onboarding'],
};

// The tool groups a clean Codex offers with the isolating flags (codex debug prompt-input, 2026-12-08).
const CODEX_TOOL_GROUPS = ['functions', 'clock', 'collaboration'];

// Files in an agent home that would load instructions, settings, skills, hooks or memory.
const FORBIDDEN = {
  claude: (f) => ['CLAUDE.md', 'settings.json', 'settings.local.json', '.mcp.json'].includes(f)
    || /^(skills|agents|commands|hooks|output-styles|rules|plugins\/(marketplaces|cache|repos))\//.test(f)
    || f === 'plugins/installed_plugins.json' || /^projects\/[^/]+\/memory\//.test(f),
  codex: (f) => ['AGENTS.md', 'AGENTS.override.md', 'config.toml', 'hooks.json'].includes(f)
    || /^(rules|memories|plugins|prompts)\//.test(f) || (/^skills\//.test(f) && !/^skills\/\.system\//.test(f)),
};

// What each CLI writes on every session: left out of the fingerprint, or every probe would change it.
const STATE = {
  claude: (f) => /^projects\/[^/]+\/(?!memory\/)/.test(f)
    || /^(sessions|session-env|shell-snapshots|backups|cache|statsig|todos|debug|telemetry|file-history|paste-cache|ide|plugins\/store)\//.test(f)
    // Claude refreshes its list of plugins that can be installed on its own, during a run; installed ones count.
    || /^plugins\/plugin-directory-cache[^/]*\.json$/.test(f),
  codex: (f) => /^(sessions|shell_snapshots|cache|tmp|\.tmp|thread-writer-locks|log)\//.test(f)
    || /\.sqlite(-shm|-wal)?$/.test(f) || ['models_cache.json', 'installation_id', '.sandbox_migration'].includes(f),
};

const readText = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { const t = readText(p); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };
const listDir = (p) => { try { return readdirSync(p); } catch { return []; } };

function commandsIn(v, out) {
  if (Array.isArray(v)) v.forEach((x) => commandsIn(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      if (k === 'command' && typeof x === 'string') out.push(x);
      else commandsIn(x, out);
    }
  }
  return out;
}

// Text that only the operator's own setup holds. Each canary says where it came from; that label is all
// a failed probe ever shows.
export function canaries({ home = homedir() } = {}) {
  const out = new Map();
  const add = (text, from) => { const t = text.trim(); if (t && !out.has(t)) out.set(t, { text: t, from }); };
  for (const f of ['.claude/CLAUDE.md', '.codex/AGENTS.md']) {
    for (const l of (readText(join(home, f)) ?? '').split('\n')) if (l.trim().length >= 24) add(l, `~/${f}`);
  }
  const settings = readJson(join(home, '.claude', 'settings.json'));
  if (settings) {
    for (const c of commandsIn(settings.hooks, [])) add(c, 'a hook in ~/.claude/settings.json');
    for (const p of Object.keys(settings.enabledPlugins ?? {})) add(p, 'a plugin in ~/.claude/settings.json');
  }
  for (const c of commandsIn(readJson(join(home, '.codex', 'hooks.json')), [])) add(c, 'a hook in ~/.codex/hooks.json');
  const memoryDirs = [
    ...listDir(join(home, '.claude', 'projects')).map((p) => [join(home, '.claude', 'projects', p, 'memory'), 'a memory file in ~/.claude/projects']),
    [join(home, '.codex', 'memories'), 'a memory file in ~/.codex/memories'],
  ];
  for (const [dir, from] of memoryDirs) {
    for (const f of listDir(dir)) {
      const line = (readText(join(dir, f)) ?? '').split('\n').map((l) => l.trim()).find((l) => l.length >= 16 && l !== '---');
      if (line) add(line, from);
    }
  }
  add(join(home, '.agents', 'skills'), 'the path ~/.agents/skills');
  add(join(home, '.claude', 'skills'), 'the path ~/.claude/skills');
  return [...out.values()];
}

function stringsIn(v, out) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => stringsIn(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => stringsIn(x, out));
  return out;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The verdict on one probe session. objs are the parsed stream lines; homeFiles the agent home's files,
// relative; prompt (Codex) the model-visible prompt as `codex debug prompt-input` renders it.
export function judgeProbe({ agent, code, objs, canaries: cs = [], homeFiles = [], prompt, home }) {
  const reasons = [];
  if (code !== 0) reasons.push(`the CLI exited ${code}`);
  if (agent === 'claude') {
    const end = objs.findLast((o) => o?.type === 'result');
    if (!end || end.subtype !== 'success' || end.is_error) reasons.push('the stream has no successful end');
    else if (String(end.result ?? '').trim() !== 'NONE') reasons.push('the reply was not NONE');
    const init = objs.find((o) => o?.type === 'system' && o.subtype === 'init');
    if (!init) reasons.push('the stream has no init event');
    else {
      const B = CLAUDE_BUILT_INS;
      // Each list must be there: a CLI that stops reporting one cannot be checked, so it fails.
      const list = (field) => {
        if (Array.isArray(init[field])) return init[field];
        reasons.push(`the init lacks ${field}, so loading cannot be checked`);
        return [];
      };
      const servers = list('mcp_servers');
      if (servers.length) reasons.push(`the init lists ${plural(servers.length, 'MCP server')}`);
      const plugins = list('plugins').filter((p) => p?.path !== 'builtin' || !B.plugins.includes(p?.name)).length;
      if (plugins) reasons.push(`the init lists ${plural(plugins, 'plugin')} that is not built in`);
      for (const [field, allowed, word] of [['skills', B.skills, 'skill'], ['agents', B.agents, 'agent'], ['slash_commands', [...B.skills, ...B.commands], 'command']]) {
        const n = list(field).filter((x) => !allowed.includes(typeof x === 'string' ? x : x?.name)).length;
        if (n) reasons.push(`the init lists ${plural(n, word)} that is not built in`);
      }
    }
  } else {
    const failed = objs.some((o) => o?.type === 'turn.failed' || o?.type === 'error');
    if (failed || !objs.some((o) => o?.type === 'turn.completed')) reasons.push('the stream has no successful end');
    else {
      const reply = objs.filter((o) => o?.type === 'item.completed' && o.item?.type === 'agent_message').at(-1)?.item?.text;
      if (String(reply ?? '').trim() !== 'NONE') reasons.push('the reply was not NONE');
    }
    if (prompt === undefined || prompt === null) reasons.push('the model prompt could not be checked');
    else {
      let items = null;
      try { items = JSON.parse(prompt); } catch { reasons.push('the model prompt could not be checked'); }
      // The shape this client renders: a list holding the tool groups and at least one message.
      const known = Array.isArray(items) && items.some((i) => i?.type === 'additional_tools' && Array.isArray(i.tools))
        && items.some((i) => i?.type === 'message');
      if (items !== null && !known) reasons.push('the model prompt has an unknown shape');
      if (known) {
        const text = stringsIn(items, []).join('\n');
        const roots = [...text.matchAll(/`r\d+` = `([^`]+)`/g)].map((m) => m[1]);
        if (roots.some((r) => !home || !isInside(r, join(home, 'skills')))) reasons.push('the prompt names a skill root outside the agent home');
        const extra = items.filter((i) => i?.type === 'additional_tools').flatMap((i) => i.tools).filter((t) => !CODEX_TOOL_GROUPS.includes(t?.name)).length;
        if (extra) reasons.push(`the prompt offers ${plural(extra, 'tool group')} that is not built in`);
      }
    }
  }
  // Named by a fixed label (the top folder, or projects/*/memory), never by the file's own name.
  const held = new Set(homeFiles.filter((f) => FORBIDDEN[agent](f)).map((f) => (/^projects\/[^/]+\/memory\//.test(f) ? 'projects/*/memory' : f.split('/')[0])));
  for (const label of held) reasons.push(`the agent home holds ${label}`);
  const seen = stringsIn(objs, []);
  if (typeof prompt === 'string') seen.push(prompt);
  const found = [...new Set(cs.filter((c) => seen.some((s) => s.includes(c.text))).map((c) => c.from))];
  if (found.length) reasons.push(`the session holds text from ${found.join(', ')}`);
  return { pass: reasons.length === 0, reasons, found };
}

// Every file of the home, relative, with no link followed.
function walk(dir, rel = '', out = []) {
  for (const name of listDir(join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    const st = lstatSync(join(dir, r));
    if (st.isDirectory()) walk(dir, r, out);
    else out.push({ rel: r, link: st.isSymbolicLink() });
  }
  return out;
}

export function homeFiles(agent, home) {
  return walk(home).map((f) => f.rel).filter((f) => f !== AGENTS[agent].file && f !== 'probe.json');
}

const sha = (x) => createHash('sha256').update(x).digest('hex');

// Of .claude.json only the MCP servers count; the rest is the CLI's own bookkeeping.
function claudeJsonPart(text) {
  let j;
  try { j = JSON.parse(text); } catch { return text; }
  const servers = {};
  if (j?.mcpServers && Object.keys(j.mcpServers).length) servers['.'] = j.mcpServers;
  for (const [k, v] of Object.entries(j?.projects ?? {})) if (v?.mcpServers && Object.keys(v.mcpServers).length) servers[k] = v.mcpServers;
  return Object.keys(servers).length ? JSON.stringify(servers) : null;
}

function manifest(agent, home) {
  const out = [];
  for (const { rel, link } of walk(home)) {
    if (rel === AGENTS[agent].file || rel === 'probe.json' || rel.endsWith('.tmp') || STATE[agent](rel)) continue;
    if (link) { out.push([rel, `link:${readlinkSync(join(home, rel))}`]); continue; }
    if (agent === 'claude' && rel === '.claude.json') {
      const part = claudeJsonPart(readFileSync(join(home, rel), 'utf8'));
      if (part !== null) out.push([rel, sha(part)]);
      continue;
    }
    out.push([rel, sha(readFileSync(join(home, rel)))]);
  }
  return out;
}

export function resolveBin(bin) {
  if (bin.includes('/')) return realpathSync(bin);
  for (const d of (process.env.PATH ?? '').split(delimiter)) {
    const p = join(d, bin);
    if (d && existsSync(p)) return realpathSync(p);
  }
  throw new Error(`${bin} is not on PATH`);
}

export const cliVersion = (bin) => execFileSync(resolveBin(bin), ['--version'], { encoding: 'utf8', timeout: 30000 }).trim();

// What the probe's verdict depends on: the CLI's real path and version, its flags (the probe's own folder
// written as <cwd>), the agent home's files without the sign-in or per-session state, and the names of the
// agent's environment variables.
export function probeFingerprint(agent, { bin, args, home, env = {}, cwd, version }) {
  const real = resolveBin(bin);
  return sha(JSON.stringify({
    agent,
    bin: real,
    version: version ?? cliVersion(real),
    args: args.map((a) => (cwd ? String(a).split(cwd).join('<cwd>') : String(a))),
    env: loadingEnv(env, home),
    files: manifest(agent, home),
  }));
}

// The variables that steer what a CLI loads, with their values (the agent home written as <home>).
// Anything that looks like a credential counts by name only; agentEnv never passes one on.
const SECRET_NAME = /KEY|TOKEN|SECRET|AUTH|PASSWORD|CREDENTIAL|COOKIE/i;
function loadingEnv(env, home) {
  return Object.keys(env).filter((k) => /^(CLAUDE|CODEX|ANTHROPIC|OPENAI)/.test(k)).sort()
    .map((k) => (SECRET_NAME.test(k) ? [k] : [k, env[k] === home ? '<home>' : String(env[k])]));
}

export function probePassed(home, fingerprint) {
  const p = readJson(join(home, 'probe.json'));
  return p?.pass === true && p.fingerprint === fingerprint;
}

// Runs the probe through the same process runner as a section run, and collects its JSON lines.
function defaultSpawn({ bin, args, env, cwd, input, timeoutMs = 600000 }) {
  const objs = [];
  const a = startAgent({ bin, args, env, cwd, input, limitMs: timeoutMs, graceMs: 10000, onJson: (o) => objs.push(o) });
  return a.done.then(({ code, survivors, timedOut, stopped }) => ({ code, objs, survivors, timedOut, stopped }));
}

// The probe's command: a section run's command builder and flags, an empty MCP config, no extra
// folders, and the agent's own environment.
export function probeCommand(agent, { run, home, cwd, prompt, base = process.env }) {
  const a = run.agents[agent];
  const env = agentEnv(agent, { home, base });
  if (agent === 'claude') {
    const mcpConfig = join(cwd, 'mcp.json');
    writeFileSync(mcpConfig, `${JSON.stringify({ mcpServers: {} })}\n`, { mode: 0o600 });
    const c = claudeStream.command({ bin: a.bin ?? 'claude', model: a.model, mcpConfig, addDirs: [], allowedTools: run.allowedTools ?? [], permissionMode: a.permissionMode, cwd });
    return { bin: c.bin, args: c.args, env, input: claudeStream.input(prompt) };
  }
  const c = codexStream.command({ bin: a.bin ?? 'codex', model: a.model, mcpServers: {}, cwd });
  return { bin: c.bin, args: c.args, env, input: prompt };
}

// `codex debug prompt-input` with the run's isolating flags; it renders the model prompt without a model call.
export function codexPromptArgs({ model }) {
  return ['debug', 'prompt-input', '-c', `model=${JSON.stringify(model)}`, '-c', 'approval_policy="never"',
    '-c', 'sandbox_mode="danger-full-access"', ...codexStream.ISOLATION];
}

// Prepares the agent home and runs the real probe for one agent of a checklist's run settings.
export async function probeAgent(agent, { run, root, source, now = new Date() }) {
  const { dir: home } = prepareHome(agent, { root, source });
  const a = run.agents[agent];
  const prompt = agent === 'codex'
    ? ({ cwd }) => execFileSync(resolveBin(a.bin ?? 'codex'), codexPromptArgs({ model: a.model }), {
      cwd, env: agentEnv('codex', { home }), encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024,
    })
    : undefined;
  return runProbe(agent, { home, now, prompt, command: ({ cwd, prompt: p }) => probeCommand(agent, { run, home, cwd, prompt: p }) });
}

// The probe's own session transcript is removed, so nothing it said stays in the agent home. Only a file
// named by the session ID the stream itself reported is touched: Claude keeps <id>.jsonl under
// projects/<the folder, every other character as ->, Codex a sessions/ file whose name ends in -<id>.jsonl.
// With no ID, nothing is removed and the transcript stays private in the home.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function forgetSession(agent, home, cwd, objs) {
  const id = agent === 'claude'
    ? objs.find((o) => o?.type === 'system' && o.subtype === 'init')?.session_id
    : objs.find((o) => o?.type === 'thread.started')?.thread_id;
  if (typeof id !== 'string' || !SESSION_ID.test(id)) return;
  if (agent === 'claude') {
    rmSync(join(home, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`), { force: true });
    return;
  }
  for (const f of walk(join(home, 'sessions'))) if (f.rel.endsWith(`-${id}.jsonl`)) rmSync(join(home, 'sessions', f.rel), { force: true });
}

// command({ cwd, prompt }) -> { bin, args, env, input } builds the probe the way a section run is built.
// prompt({ cwd }) -> string renders Codex's model-visible prompt. The record goes to <home>/probe.json.
export async function runProbe(agent, { home, command, spawn = defaultSpawn, prompt, canaries: cs, now = new Date(), version }) {
  const cwd = mkdtempSync(join(tmpdir(), 'ti-probe-'));
  try {
    const cmd = command({ cwd, prompt: PROBE_PROMPT });
    let v = version;
    let fingerprint = null;
    let judged;
    try {
      v = v ?? cliVersion(cmd.bin);
      fingerprint = probeFingerprint(agent, { bin: cmd.bin, args: cmd.args, home, env: cmd.env, cwd, version: v });
      const got = await spawn({ ...cmd, cwd });
      const { code } = got;
      const objs = got.objs ?? (got.lines ?? []).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      forgetSession(agent, home, cwd, objs);
      const rendered = agent === 'codex' && prompt ? await prompt({ cwd }) : undefined;
      judged = judgeProbe({ agent, code, objs, canaries: cs ?? canaries(), homeFiles: homeFiles(agent, home), prompt: rendered, home });
      // Anything left running after the probe fails it; the PIDs themselves are not recorded.
      if (got.timedOut || got.stopped) judged = { ...judged, pass: false, reasons: [...judged.reasons, 'the configuration check did not finish on its own'] };
      if (got.survivors?.length) judged = { ...judged, pass: false, reasons: [...judged.reasons, 'processes outlived the configuration check'] };
    } catch (e) {
      judged = { pass: false, reasons: [`the configuration check could not run (${/^[A-Z0-9_]+$/.test(e?.code ?? '') ? e.code : 'error'})`], found: [] };
    }
    const record = { pass: judged.pass, reasons: judged.reasons, found: judged.found, fingerprint, version: v ?? null, at: now.toISOString() };
    const file = join(home, 'probe.json');
    writeFileSync(`${file}.tmp`, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    return record;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
