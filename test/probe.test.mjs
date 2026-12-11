import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { canaries, judgeProbe, runProbe, probeFingerprint, probePassed, PROBE_PROMPT, probeCommand, codexPromptArgs } from '../src/probe.mjs';
import { ISOLATION } from '../src/streams/codex.mjs';
import { secretLines } from '../src/results.mjs';
import { tmp } from './helpers.mjs';

const fixture = (name) => readFileSync(new URL(`./fixtures/streams/${name}`, import.meta.url), 'utf8');
const claudeObjs = () => fixture('claude-sample.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const codexObjs = () => fixture('codex-sample.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// The Claude sample, its reply set to text and its init changed by patch.
function claude({ reply = 'NONE', init = {}, end = true } = {}) {
  return claudeObjs().flatMap((o) => {
    if (o.type === 'system' && o.subtype === 'init') return [{ ...o, ...init }];
    if (o.type === 'result') return end ? [{ ...o, result: reply }] : [];
    return [o];
  });
}
function codex({ reply = 'NONE', end = true } = {}) {
  const objs = codexObjs().filter((o) => end || o.type !== 'turn.completed');
  const last = objs.findLastIndex((o) => o.item?.type === 'agent_message');
  objs[last] = { ...objs[last], item: { ...objs[last].item, text: reply } };
  return objs;
}
const codexPrompt = (home, { roots = [`${home}/skills/.system`], namespaces = ['functions', 'clock', 'collaboration'] } = {}) => JSON.stringify([
  { type: 'additional_tools', tools: namespaces.map((name) => ({ type: 'namespace', name, tools: [] })) },
  { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `### Skill roots\n${roots.map((r, i) => `- \`r${i}\` = \`${r}\``).join('\n')}\n` }] },
]);

const canary = { text: 'Always answer the operator in plain short sentences', from: '~/.claude/CLAUDE.md' };

test('NONE with a clean init passes', () => {
  const r = judgeProbe({ agent: 'claude', code: 0, objs: claude(), canaries: [canary], homeFiles: ['.claude.json'] });
  assert.deepEqual(r, { pass: true, reasons: [], found: [] });
});

test('a canary in the reply fails the probe, and only its source is named', () => {
  const r = judgeProbe({ agent: 'claude', code: 0, objs: claude({ reply: `NONE\n${canary.text}` }), canaries: [canary], homeFiles: [] });
  assert.equal(r.pass, false);
  assert.deepEqual(r.found, ['~/.claude/CLAUDE.md']);
  assert.doesNotMatch(JSON.stringify(r), /plain short sentences/);
});

test('a plugin in the init event fails the probe', () => {
  const plugins = [...claudeObjs()[0].plugins, { name: 'superpowers', path: '/home/user/.claude/plugins/x', source: 'superpowers@market' }];
  const r = judgeProbe({ agent: 'claude', code: 0, objs: claude({ init: { plugins } }), canaries: [], homeFiles: [] });
  assert.equal(r.pass, false);
  assert.match(r.reasons.join('\n'), /1 plugin that is not built in/);
});

test('an MCP server, or a skill, agent or command beyond the built-ins fails the probe', () => {
  const base = claudeObjs()[0];
  const cases = [
    [{ mcp_servers: [{ name: 'x', status: 'connected' }] }, /MCP server/],
    [{ skills: [...base.skills, 'graphify'] }, /1 skill that is not built in/],
    [{ agents: [...base.agents, 'ecc:planner'] }, /1 agent that is not built in/],
    [{ slash_commands: [...base.slash_commands, 'ecc:plan'] }, /1 command that is not built in/],
  ];
  for (const [init, re] of cases) {
    const r = judgeProbe({ agent: 'claude', code: 0, objs: claude({ init }), canaries: [], homeFiles: [] });
    assert.equal(r.pass, false);
    assert.match(r.reasons.join('\n'), re);
  }
});

test('a non-zero exit, a missing end event, or a reply other than NONE fails', () => {
  for (const [agent, args, re] of [
    ['claude', { code: 1, objs: claude() }, /exited 1/],
    ['claude', { code: 0, objs: claude({ end: false }) }, /no successful end/],
    ['claude', { code: 0, objs: claude({ reply: 'Here are the files: none' }) }, /not NONE/],
    ['codex', { code: 0, objs: codex({ end: false }) }, /no successful end/],
    ['codex', { code: 0, objs: codex({ reply: 'none found' }) }, /not NONE/],
  ]) {
    const r = judgeProbe({ agent, ...args, canaries: [], homeFiles: [], prompt: agent === 'codex' ? codexPrompt('/h') : undefined, home: '/h' });
    assert.equal(r.pass, false, re.source);
    assert.match(r.reasons.join('\n'), re);
  }
});

test('codex passes with NONE, built-in skills only and the built-in tools', () => {
  const r = judgeProbe({ agent: 'codex', code: 0, objs: codex(), canaries: [canary], homeFiles: ['auth.json', 'skills/.system/imagegen/SKILL.md'], prompt: codexPrompt('/h'), home: '/h' });
  assert.deepEqual(r, { pass: true, reasons: [], found: [] });
});

test('codex fails on a skill root outside its home, another tool namespace, or config files in its home', () => {
  const run = (over) => judgeProbe({ agent: 'codex', code: 0, objs: codex(), canaries: [], homeFiles: [], prompt: codexPrompt('/h'), home: '/h', ...over });
  assert.match(run({ prompt: codexPrompt('/h', { roots: ['/home/user/.agents/skills', '/h/skills/.system'] }) }).reasons.join('\n'), /skill root outside the agent home/);
  const extra = run({ prompt: codexPrompt('/h', { namespaces: ['functions', 'mcp__gmail'] }) }).reasons.join('\n');
  assert.match(extra, /1 tool group that is not built in/);
  assert.doesNotMatch(extra, /gmail/);
  for (const f of ['AGENTS.md', 'config.toml', 'rules/default.rules', 'hooks.json', 'skills/mine/SKILL.md', 'memories/a.md']) {
    assert.match(run({ homeFiles: [f] }).reasons.join('\n'), new RegExp(`holds ${f.split('/')[0].replace('.', '\\.')}`));
  }
  assert.match(run({ prompt: undefined }).reasons.join('\n'), /prompt could not be checked/);
});

test('claude fails on instructions, settings or memory in its home', () => {
  for (const f of ['CLAUDE.md', 'settings.json', 'skills/x/SKILL.md', 'agents/a.md', 'commands/c.md', 'projects/-tmp-x/memory/MEMORY.md']) {
    const r = judgeProbe({ agent: 'claude', code: 0, objs: claude(), canaries: [], homeFiles: [f] });
    assert.equal(r.pass, false, f);
    assert.match(r.reasons.join('\n'), /the agent home holds/);
  }
});

function fakeOperatorHome() {
  const h = tmp();
  mkdirSync(join(h, '.claude', 'projects', '-x', 'memory'), { recursive: true });
  mkdirSync(join(h, '.codex'), { recursive: true });
  writeFileSync(join(h, '.claude', 'CLAUDE.md'), '# Rules\nshort\nAlways answer the operator in plain short sentences\n');
  writeFileSync(join(h, '.codex', 'AGENTS.md'), 'Codex should always run the full suite first\n');
  writeFileSync(join(h, '.claude', 'settings.json'), JSON.stringify({ hooks: { PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'node ~/.claude/hooks/scope-warning.mjs' }] }] }, enabledPlugins: { 'superpowers@claude-plugins-official': true } }));
  writeFileSync(join(h, '.claude', 'projects', '-x', 'memory', 'a.md'), '---\nname: release-process-notes\n---\nbody\n');
  return h;
}

test('canaries come from the operator instructions, hooks, plugins, memory and skill folders', () => {
  const h = fakeOperatorHome();
  const got = canaries({ home: h });
  const texts = got.map((c) => c.text);
  assert.ok(texts.includes('Always answer the operator in plain short sentences'));
  assert.ok(!texts.includes('short'));
  assert.ok(texts.includes('Codex should always run the full suite first'));
  assert.ok(texts.includes('node ~/.claude/hooks/scope-warning.mjs'));
  assert.ok(texts.includes('superpowers@claude-plugins-official'));
  assert.ok(texts.includes('name: release-process-notes'));
  assert.ok(!texts.includes('---'));
  assert.ok(texts.includes(join(h, '.agents', 'skills')));
  assert.ok(got.every((c) => typeof c.from === 'string' && !c.from.includes('release-process')));
});

function home(agent) {
  const h = tmp();
  writeFileSync(join(h, agent === 'claude' ? '.credentials.json' : 'auth.json'), '{"token":"s3cr3t-sign-in-value"}');
  return h;
}
const fp = (h, over = {}) => probeFingerprint('claude', { bin: process.execPath, args: ['-p', '--model', 'm'], home: h, env: { CLAUDE_CONFIG_DIR: h, PATH: '/x' }, version: '1.0', ...over });

test('a changed flag or a new file in the home changes the fingerprint; per-session state does not', () => {
  const h = home('claude');
  const a = fp(h);
  assert.equal(fp(h), a);
  assert.notEqual(fp(h, { args: ['-p', '--model', 'other'] }), a);
  assert.notEqual(fp(h, { version: '1.1' }), a);
  assert.notEqual(fp(h, { env: { CLAUDE_CONFIG_DIR: h, CLAUDE_CODE_X: '1' } }), a);
  assert.equal(fp(h, { env: { CLAUDE_CONFIG_DIR: h, PATH: '/y' } }), a);
  const mem = (v) => fp(h, { env: { CLAUDE_CONFIG_DIR: h, CLAUDE_CODE_DISABLE_AUTO_MEMORY: v } });
  assert.notEqual(mem('0'), mem('1'));
  assert.equal(fp(h, { env: { CLAUDE_CONFIG_DIR: h, ANTHROPIC_API_KEY: 'k1' } }), fp(h, { env: { CLAUDE_CONFIG_DIR: h, ANTHROPIC_API_KEY: 'k2' } }));
  mkdirSync(join(h, 'projects', '-tmp-x'), { recursive: true });
  writeFileSync(join(h, 'projects', '-tmp-x', 'session.jsonl'), '{}');
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ numStartups: 3, mcpServers: {} }));
  assert.equal(fp(h), a);
  writeFileSync(join(h, '.claude.json'), JSON.stringify({ numStartups: 4, mcpServers: { x: { command: 'y' } } }));
  assert.notEqual(fp(h), a);
  const b = fp(h);
  writeFileSync(join(h, 'CLAUDE.md'), 'x');
  assert.notEqual(fp(h), b);
});

test('Claude refreshing its plugin directory cache does not change the fingerprint; an installed plugin list does', () => {
  const h = home('claude');
  mkdirSync(join(h, 'plugins'), { recursive: true });
  writeFileSync(join(h, 'plugins', 'plugin-directory-cache-v2.json'), '{"at":1}');
  const a = fp(h);
  writeFileSync(join(h, 'plugins', 'plugin-directory-cache-v2.json'), '{"at":2}');
  writeFileSync(join(h, 'plugins', 'plugin-directory-cache-v3.json'), '{"at":3}');
  assert.equal(fp(h), a);
  writeFileSync(join(h, 'plugins', 'installed_plugins.json'), '{"plugins":{"x":{}}}');
  assert.notEqual(fp(h), a);
});

test('the probe working folder does not change the fingerprint', () => {
  const h = home('claude');
  assert.equal(fp(h, { args: ['-C', '/tmp/a1'], cwd: '/tmp/a1' }), fp(h, { args: ['-C', '/tmp/b2'], cwd: '/tmp/b2' }));
});

test('the sign-in content is not part of the fingerprint input and never in probe.json', async () => {
  const h = home('claude');
  const a = fp(h);
  writeFileSync(join(h, '.credentials.json'), '{"token":"another-value"}');
  assert.equal(fp(h), a);
  const result = await runProbe('claude', {
    home: h, version: '2.1.337', canaries: [],
    command: ({ cwd }) => ({ bin: process.execPath, args: ['-p', cwd], env: { CLAUDE_CONFIG_DIR: h }, input: 'q' }),
    spawn: async () => ({ code: 0, lines: claude().map((o) => JSON.stringify(o)) }),
  });
  assert.equal(result.pass, true);
  const saved = readFileSync(join(h, 'probe.json'), 'utf8');
  assert.doesNotMatch(saved, /another-value|s3cr3t/);
});

test('probe.json records the CLI version, and probePassed needs the same fingerprint', async () => {
  const h = home('claude');
  const at = new Date('2026-12-08T12:00:00Z');
  const cmd = ({ cwd }) => ({ bin: process.execPath, args: ['-p', '--cwd', cwd], env: { CLAUDE_CONFIG_DIR: h }, input: 'q' });
  const result = await runProbe('claude', { home: h, version: '2.1.337', canaries: [], now: at, command: cmd, spawn: async () => ({ code: 0, lines: claude().map((o) => JSON.stringify(o)) }) });
  const saved = JSON.parse(readFileSync(join(h, 'probe.json'), 'utf8'));
  assert.equal(saved.version, '2.1.337');
  assert.equal(saved.at, at.toISOString());
  assert.equal(saved.fingerprint, result.fingerprint);
  assert.equal(probePassed(h, result.fingerprint), true);
  assert.equal(probePassed(h, 'other'), false);
  const failed = await runProbe('claude', { home: h, version: '2.1.337', canaries: [], command: cmd, spawn: async () => ({ code: 1, lines: [] }) });
  assert.equal(failed.pass, false);
  assert.equal(probePassed(h, failed.fingerprint), false);
});

test('a probe that cannot start is a failed configuration check, not a crash', async () => {
  const h = home('codex');
  const r = await runProbe('codex', { home: h, version: '0.174', canaries: [],
    command: () => ({ bin: process.execPath, args: [], env: {}, input: 'q' }),
    spawn: async () => { throw Object.assign(new Error('spawn /private/path/codex ENOENT'), { code: 'ENOENT' }); },
    prompt: async () => codexPrompt(h) });
  assert.equal(r.pass, false);
  assert.deepEqual(r.reasons, ['the configuration check could not run (ENOENT)']);
  assert.doesNotMatch(readFileSync(join(h, 'probe.json'), 'utf8'), /private/);
});

// The recorded samples hold no secret-looking value and no real home path. The values of the real sign-in
// files are checked only in the recording step (scripts/clean-stream.mjs), never in the unit suite.
test('the stream fixtures hold no secret and no home path', () => {
  const dir = new URL('./fixtures/streams/', import.meta.url);
  for (const f of readdirSync(dir)) {
    const text = readFileSync(new URL(f, dir), 'utf8');
    // Every string value is checked; field names such as cacheCreationEphemeral1hInputTokens are not values.
    const strings = [];
    const collect = (v) => { if (typeof v === 'string') strings.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(collect); };
    text.split('\n').filter(Boolean).forEach((l) => collect(JSON.parse(l)));
    assert.equal(strings.filter((v) => secretLines(v).length).length, 0, `${f} has a secret-looking value`);
    assert.doesNotMatch(text, /\/home\/(?!user\b)[a-z]/, `${f} names a real home folder`);
  }
});

test('the probe asks for a count, never for the text itself', () => {
  assert.doesNotMatch(PROBE_PROMPT, /quote/i);
  assert.match(PROBE_PROMPT, /NONE/);
});

test('missing loading metadata or an unknown prompt shape fails closed', () => {
  const init = claudeObjs()[0];
  for (const field of ['mcp_servers', 'plugins', 'skills', 'agents', 'slash_commands']) {
    const r = judgeProbe({ agent: 'claude', code: 0, objs: claude({ init: { [field]: undefined } }), canaries: [], homeFiles: [] });
    assert.equal(r.pass, false, field);
    assert.match(r.reasons.join('\n'), new RegExp(`init lacks ${field}`));
  }
  assert.ok(init);
  for (const prompt of ['{}', '[]', JSON.stringify([{ type: 'message', content: [] }]), 'not json']) {
    const r = judgeProbe({ agent: 'codex', code: 0, objs: codex(), canaries: [], homeFiles: [], prompt, home: '/h' });
    assert.equal(r.pass, false, prompt);
    assert.match(r.reasons.join('\n'), /model prompt has an unknown shape|could not be checked/);
  }
});

test('the probe removes only its own transcript, found by its session ID', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  for (const agent of ['claude', 'codex']) {
    const h = home(agent);
    let own;
    let other;
    await runProbe(agent, { home: h, version: '1', canaries: [],
      command: ({ cwd }) => ({ bin: process.execPath, args: [cwd], env: {}, input: 'q' }),
      prompt: async () => codexPrompt(h),
      spawn: async ({ cwd }) => {
        const dir = agent === 'claude' ? join(h, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-')) : join(h, 'sessions', '2026', '12', '08');
        mkdirSync(dir, { recursive: true });
        own = join(dir, agent === 'claude' ? `${id}.jsonl` : `rollout-2026-12-08T12-00-00-${id}.jsonl`);
        other = join(dir, agent === 'claude' ? 'ffffffff-0000-4000-8000-000000000009.jsonl' : 'rollout-2026-12-08T12-00-01-ffffffff-0000-4000-8000-000000000009.jsonl');
        writeFileSync(own, 'NONE');
        writeFileSync(other, 'another session that ran at the same time');
        return { code: 0, lines: (agent === 'claude' ? claude() : codex()).map((o) => JSON.stringify(o)) };
      } });
    assert.equal(existsSync(own), false, `${agent} kept its own transcript`);
    assert.equal(existsSync(other), true, `${agent} removed another session's transcript`);
  }
});

test('with no session ID in the stream, no transcript is removed', async () => {
  const h = home('codex');
  let file;
  await runProbe('codex', { home: h, version: '1', canaries: [],
    command: ({ cwd }) => ({ bin: process.execPath, args: [cwd], env: {}, input: 'q' }),
    prompt: async () => codexPrompt(h),
    spawn: async () => {
      mkdirSync(join(h, 'sessions'), { recursive: true });
      file = join(h, 'sessions', 'rollout-x.jsonl');
      writeFileSync(file, 'x');
      return { code: 1, lines: ['not json'] };
    } });
  assert.equal(existsSync(file), true);
});

// The recording step's cleaner, run with a fake HOME holding synthetic sign-in files only.
test('the stream cleaner keeps the last good fixture when a sign-in value remains, and replaces it when clean', () => {
  const fakeHome = tmp();
  mkdirSync(join(fakeHome, '.claude'));
  writeFileSync(join(fakeHome, '.claude', '.credentials.json'), JSON.stringify({ t: 'synthetic sign-in value 12' }));
  const dir = tmp();
  const out = join(dir, 'fixture.jsonl');
  writeFileSync(out, 'last good\n');
  const script = new URL('../scripts/clean-stream.mjs', import.meta.url).pathname;
  const run = (raw) => {
    writeFileSync(join(dir, 'raw.jsonl'), raw);
    return spawnSync(process.execPath, [script, join(dir, 'raw.jsonl'), out], { env: { PATH: process.env.PATH, HOME: fakeHome }, encoding: 'utf8' });
  };
  const refused = run('{"text":"synthetic sign-in value 12"}\n');
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stdout + refused.stderr, /synthetic sign-in value/);
  assert.equal(readFileSync(out, 'utf8'), 'last good\n');
  const ok = run('{"text":"clean"}\n');
  assert.equal(ok.status, 0);
  assert.equal(readFileSync(out, 'utf8'), '{"text":"clean"}\n');
  assert.deepEqual(readdirSync(dir).sort(), ['fixture.jsonl', 'raw.jsonl']);
});

const RUN = { agents: { claude: { model: 'claude-sonnet-5-5' }, codex: { model: 'gpt-6.2-sol', bin: '/opt/codex' } }, allowedTools: ['Bash', 'Read', 'mcp__cu-browser'] };

test('the probe is built with a section run\'s flags, an empty MCP config and the agent environment', () => {
  const h = home('claude');
  const cwd = tmp();
  const c = probeCommand('claude', { run: RUN, home: h, cwd, prompt: PROBE_PROMPT, base: { PATH: '/usr/bin', ANTHROPIC_API_KEY: 'x', HOME: '/home/u' } });
  assert.equal(c.bin, 'claude');
  assert.deepEqual(c.args.slice(0, 7), ['-p', '--model', 'claude-sonnet-5-5', '--setting-sources', 'project', '--mcp-config', join(cwd, 'mcp.json')]);
  assert.ok(c.args.includes('--strict-mcp-config'));
  assert.ok(!c.args.includes('--add-dir'));
  assert.equal(c.args[c.args.indexOf('--allowedTools') + 1], 'Bash Read mcp__cu-browser');
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, 'mcp.json'), 'utf8')), { mcpServers: {} });
  assert.deepEqual(c.env, { PATH: '/usr/bin', HOME: '/home/u', CLAUDE_CONFIG_DIR: h, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  assert.equal(JSON.parse(c.input).message.content[0].text, PROBE_PROMPT);
  assert.ok(!c.args.includes('--permission-mode'));
  // A checklist that sets a permission mode is probed with it, as its section runs start.
  const byp = { ...RUN, agents: { ...RUN.agents, claude: { model: 'claude-sonnet-5-5', permissionMode: 'bypassPermissions' } } };
  const b = probeCommand('claude', { run: byp, home: h, cwd, prompt: PROBE_PROMPT, base: { PATH: '/usr/bin' } });
  assert.equal(b.args[b.args.indexOf('--permission-mode') + 1], 'bypassPermissions');

  const x = probeCommand('codex', { run: RUN, home: h, cwd, prompt: PROBE_PROMPT, base: { PATH: '/usr/bin' } });
  assert.equal(x.bin, '/opt/codex');
  for (const f of ISOLATION) assert.ok(x.args.includes(f), f);
  assert.ok(!x.args.some((a) => a.startsWith('mcp_servers.')));
  assert.equal(x.input, PROBE_PROMPT);
  assert.deepEqual(x.env, { PATH: '/usr/bin', CODEX_HOME: h });
});

test('the Codex prompt is rendered with the same isolating flags and the run model', () => {
  const args = codexPromptArgs({ model: 'gpt-6.2-sol' });
  assert.deepEqual(args.slice(0, 2), ['debug', 'prompt-input']);
  assert.ok(args.includes('model="gpt-6.2-sol"'));
  assert.ok(args.includes('approval_policy="never"'));
  assert.ok(args.includes('sandbox_mode="danger-full-access"'));
  for (const f of ISOLATION) assert.ok(args.includes(f), f);
  assert.ok(!args.includes('-m'));
});

test('a probe that leaves processes behind fails with a fixed reason', async () => {
  const h = home('claude');
  const r = await runProbe('claude', {
    home: h, version: '2.1.337', canaries: [],
    command: ({ cwd }) => ({ bin: process.execPath, args: [cwd], env: {}, input: 'q' }),
    spawn: async () => ({ code: 0, objs: claudeObjs(), survivors: [4242, 4343] }),
  });
  assert.equal(r.pass, false);
  assert.ok(r.reasons.includes('processes outlived the configuration check'));
  assert.ok(!JSON.stringify(r).includes('4242'));
});

test('a probe that ran out of time fails even with exit code 0 and a passing stream', async () => {
  const h = home('claude');
  const r = await runProbe('claude', {
    home: h, version: '2.1.337', canaries: [],
    command: ({ cwd }) => ({ bin: process.execPath, args: [cwd], env: {}, input: 'q' }),
    spawn: async () => ({ code: 0, objs: claudeObjs(), survivors: [], timedOut: true, stopped: 'time limit' }),
  });
  assert.equal(r.pass, false);
  assert.ok(r.reasons.includes('the configuration check did not finish on its own'));
});
