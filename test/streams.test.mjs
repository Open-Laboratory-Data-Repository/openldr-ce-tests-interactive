import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as claude from '../src/streams/claude.mjs';
import * as codex from '../src/streams/codex.mjs';
import { mapClaude, mapCodex, sessionIdOf, toolLabel } from '../src/events.mjs';

const lines = (name) => readFileSync(new URL(`./fixtures/streams/${name}`, import.meta.url), 'utf8')
  .split('\n').filter(Boolean).map((l) => JSON.parse(l));
const SID = '00000000-0000-4000-8000-000000000001';

test('the Claude sample maps to say, tool, result and system events, and keeps the session ID', () => {
  const objs = lines('claude-sample.jsonl');
  const events = objs.flatMap(mapClaude);
  assert.deepEqual(events.map((e) => e.kind), ['system', 'tool', 'result', 'say', 'system']);
  assert.equal(objs.map((o) => sessionIdOf('claude', o)).find(Boolean), SID);
  assert.equal(events[0].session, SID);
  const tool = events[1];
  assert.equal(tool.tool, 'Bash');
  assert.equal(tool.label, 'Ran a command');
  assert.equal(tool.args.command, 'node --version');
  assert.equal(events[2].id, tool.id);
  assert.equal(events[2].text, 'v24.1.0');
  assert.equal(events[2].error, false);
  assert.equal(events[3].text, 'The installed Node.js version is v24.1.0.');
  assert.match(events[4].text, /success/);
});

test('the Codex sample maps to say, tool, result and system events, and keeps the session ID', () => {
  const objs = lines('codex-sample.jsonl');
  const events = objs.flatMap(mapCodex);
  assert.deepEqual(events.map((e) => e.kind), ['system', 'say', 'tool', 'result', 'say', 'system']);
  assert.equal(objs.map((o) => sessionIdOf('codex', o)).find(Boolean), SID);
  assert.equal(events[0].session, SID);
  assert.equal(events[2].label, 'Ran a command');
  assert.equal(events[2].args.command, "/bin/bash -lc 'node --version'");
  assert.equal(events[3].id, events[2].id);
  assert.equal(events[3].text, 'v24.1.0\n');
  assert.equal(events[3].error, false);
});

test('an unknown event type keeps only its field names, sizes and kinds', () => {
  const [ev] = mapClaude({ type: 'mystery', secret: 'abc', n: 3, list: [1, 2], nested: { a: 1 } });
  assert.equal(ev.kind, 'unknown');
  assert.equal(ev.type, 'mystery');
  assert.deepEqual(ev.fields, [
    { name: 'type', size: 9, kind: 'string' },
    { name: 'secret', size: 5, kind: 'string' },
    { name: 'n', size: 1, kind: 'number' },
    { name: 'list', size: 5, kind: 'array' },
    { name: 'nested', size: 7, kind: 'object' },
  ]);
  assert.ok(!JSON.stringify(ev).includes('abc'));
  const [cx] = mapCodex({ type: 'item.completed', item: { id: 'i', type: 'reasoning', text: 'private thoughts' } });
  assert.equal(cx.kind, 'unknown');
  assert.equal(cx.type, 'item.reasoning');
  assert.ok(!JSON.stringify(cx).includes('private'));
});

test('an odd type or field name is not copied into the metadata', () => {
  const [ev] = mapClaude({ type: 'has spaces and a value=x9secret', 'odd name!': 1 });
  assert.equal(ev.type, '[odd]');
  assert.equal(ev.fields[1].name, '[odd]');
});

test('an unknown field inside a known event is dropped to metadata', () => {
  const events = mapClaude({
    type: 'assistant', session_id: SID, surprise: 'leak me',
    message: { role: 'assistant', content: [{ type: 'text', text: 'hi', extra: 'leak too' }] },
  });
  assert.deepEqual(events.map((e) => e.kind), ['say', 'unknown', 'unknown']);
  assert.equal(events[0].text, 'hi');
  assert.deepEqual(events[1].fields.map((f) => f.name), ['extra']);
  assert.deepEqual(events[2].fields.map((f) => f.name), ['surprise']);
  assert.ok(!JSON.stringify(events).includes('leak'));
});

test('a known tool with an extra field passes its known fields and only the extra field\'s metadata', () => {
  const events = mapClaude({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/x' }, sidecar: 'hidden stuff' }] },
  });
  assert.equal(events[0].kind, 'tool');
  assert.equal(events[0].label, 'Read a file');
  assert.deepEqual(events[0].args, { file_path: '/x' });
  assert.equal(events[1].kind, 'unknown');
  assert.deepEqual(events[1].fields, [{ name: 'sidecar', size: 14, kind: 'string' }]);
  const cx = mapCodex({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'ls', aggregated_output: '', exit_code: 0, status: 'completed', env: 'X' } });
  assert.deepEqual(cx.map((e) => e.kind), ['tool', 'result', 'unknown']);
  assert.deepEqual(cx[2].fields.map((f) => f.name), ['env']);
});

test('a Codex MCP tool call maps to a tool and its result', () => {
  const cx = mapCodex({ type: 'item.completed', item: {
    id: 'm1', type: 'mcp_tool_call', server: 'openldr-site', tool: 'run_command',
    arguments: { command: 'status --json' }, result: { content: [{ type: 'text', text: 'ok' }] }, error: null, status: 'completed',
  } });
  assert.deepEqual(cx.map((e) => e.kind), ['tool', 'result']);
  assert.equal(cx[0].label, 'Ran openldr status');
  assert.equal(cx[1].text, 'ok');
  assert.equal(cx[1].error, false);
});

test('each tool gets its label', () => {
  assert.equal(toolLabel(null, 'Bash', { command: 'ls' }), 'Ran a command');
  assert.equal(toolLabel('openldr-site', 'run_command', { command: 'user list --all' }), 'Ran openldr user');
  assert.equal(toolLabel('openldr-central', 'run_command', { command: '; rm -rf x' }), 'Ran openldr');
  assert.equal(toolLabel('cu-browser', 'screenshot', {}), 'Used the browser: screenshot');
  assert.equal(toolLabel('cu-browser-2', 'click', {}), 'Used the browser: click');
  assert.equal(toolLabel(null, 'Read', {}), 'Read a file');
  assert.equal(toolLabel(null, 'Write', {}), 'Changed a file');
  assert.equal(toolLabel(null, 'Edit', {}), 'Changed a file');
  assert.equal(toolLabel(null, 'Glob', {}), 'Used Glob');
  // A Claude MCP name is split into its server and tool.
  const [ev] = mapClaude({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'mcp__cu-browser__screenshot', input: {} }] } });
  assert.equal(ev.server, 'cu-browser');
  assert.equal(ev.tool, 'screenshot');
  assert.equal(ev.label, 'Used the browser: screenshot');
});

test('the command lines carry the kit\'s flags', () => {
  const c = claude.command({
    model: 'claude-sonnet-5-5', mcpConfig: '/run/mcp.json', addDirs: ['/run/checkout', '/home/u/cu-test'],
    allowedTools: ['Bash', 'Read', 'mcp__cu-browser'], cwd: '/run/checkout',
  });
  assert.equal(c.bin, 'claude');
  assert.equal(c.cwd, '/run/checkout');
  assert.deepEqual(c.args, [
    '-p', '--model', 'claude-sonnet-5-5', '--setting-sources', 'project',
    '--mcp-config', '/run/mcp.json', '--strict-mcp-config',
    '--add-dir', '/run/checkout', '--add-dir', '/home/u/cu-test',
    '--allowedTools', 'Bash Read mcp__cu-browser',
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  ]);
  // A checklist that names a permission mode gets it; one that does not keeps the default mode.
  const b = claude.command({ model: 'm', mcpConfig: '/m.json', allowedTools: ['Bash'], cwd: '/c', permissionMode: 'bypassPermissions' });
  assert.deepEqual(b.args.slice(b.args.indexOf('--allowedTools'), b.args.indexOf('--allowedTools') + 4), ['--allowedTools', 'Bash', '--permission-mode', 'bypassPermissions']);
  assert.equal(c.args.includes('--permission-mode'), false);
  const line = claude.input('do A1');
  assert.ok(line.endsWith('\n'));
  assert.deepEqual(JSON.parse(line), { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'do A1' }] } });

  const x = codex.command({
    bin: '/usr/lib/chatgpt/resources/codex', model: 'gpt-6.2-sol', cwd: '/run/checkout',
    mcpServers: { 'cu-browser': { command: '/c/cu-browser', args: ['2'], env: { CU_BROWSER_OUT: '/run/browser' }, ifExists: true } },
  });
  assert.equal(x.bin, '/usr/lib/chatgpt/resources/codex');
  const a = x.args;
  assert.deepEqual(a.slice(0, 11), ['exec', '--json', '-m', 'gpt-6.2-sol', '-s', 'danger-full-access', '-c', 'approval_policy="never"', '-C', '/run/checkout', '--skip-git-repo-check']);
  for (const f of codex.ISOLATION) assert.ok(a.join('\n').includes(f), f);
  assert.ok(a.includes('mcp_servers.cu-browser.command="/c/cu-browser"'));
  assert.ok(a.includes('mcp_servers.cu-browser.args=["2"]'));
  assert.ok(a.includes('mcp_servers.cu-browser.env={CU_BROWSER_OUT="/run/browser"}'));
  assert.ok(!a.join(' ').includes('ifExists'));
  assert.equal(a.at(-1), '-');
  assert.throws(() => codex.command({ model: 'm', cwd: '/', mcpServers: { 'bad name': { command: 'x' } } }), /server name/);
});

test('claude command adds --resume', () => {
  const c = claude.command({ model: 'm', mcpConfig: '/m.json', cwd: '/run/checkout', resume: 'sess-1' });
  const i = c.args.indexOf('--resume');
  assert.ok(i > 0);
  assert.equal(c.args[i + 1], 'sess-1');
  assert.equal(claude.command({ model: 'm', mcpConfig: '/m.json', cwd: '/' }).args.includes('--resume'), false);
});

test('codex resume keeps every run flag before resume, then the session id and -', () => {
  const opts = { model: 'gpt-6.2-sol', cwd: '/run/checkout', mcpServers: { s: { command: '/c/s' } } };
  const fresh = codex.command(opts).args;
  const resumed = codex.command({ ...opts, resume: 'thread-9' }).args;
  assert.deepEqual(resumed.slice(0, fresh.length - 1), fresh.slice(0, -1));
  assert.deepEqual(resumed.slice(fresh.length - 1), ['resume', 'thread-9', '-']);
});

// The local tester's command and settings.
import * as local from '../src/streams/local.mjs';

test('the local tester command is node and the program of this repo', () => {
  const c = local.command({ node: '/usr/bin/node' });
  assert.equal(c.bin, '/usr/bin/node');
  assert.equal(c.args.length, 1);
  assert.match(c.args[0], /^\/.*\/tools\/local-agent\/main\.mjs$/);
});

test('the local tester settings take their defaults and the run\'s own values', () => {
  const base = { dir: '/runs/r1', values: { RUN: '/runs/r1', CHECKOUT: '/runs/r1/checkout' }, mcpServers: { 'cu-browser': { command: '/x', args: [] } }, todo: ['A1'], roots: ['A1'], lockFolders: ['/home/u/cu-test'], sectionNote: 'n' };
  const d = local.localSettings({ ...base, a: { model: 'm', url: 'http://h/v1/chat/completions' } });
  assert.deepEqual(d, {
    url: 'http://h/v1/chat/completions', keyFile: null, model: 'm', stage: 'a', thinkTokens: 600, rowMinutes: 60, maxSteps: 80,
    help: { noEarlyGiveUp: true, repeatStop: true, proof: true }, mcpServers: base.mcpServers, folders: ['/runs/r1/evidence', '/runs/r1/checkout', '/home/u/cu-test'],
    guides: [], checkout: '/runs/r1/checkout', rootIds: ['A1'], rows: ['A1'], sectionNote: 'n', preflight: false, context: [], facts: [],
  });
  const o = local.localSettings({ ...base, model: 'other', a: { model: 'm', url: 'u', keyFile: '~/k', thinkTokens: 0, rowMinutes: 90, maxSteps: 40, help: { proof: false }, guides: ['{{CHECKOUT}}/docs'], preflight: true } });
  assert.equal(o.model, 'other');
  assert.equal(o.keyFile, '~/k');
  assert.equal(o.thinkTokens, 0);
  assert.equal(o.rowMinutes, 90);
  assert.equal(o.maxSteps, 40);
  assert.deepEqual(o.help, { noEarlyGiveUp: true, repeatStop: true, proof: false });
  assert.deepEqual(o.guides, ['/runs/r1/checkout/docs']);
  assert.equal(o.preflight, true);
  assert.equal(o.kit, undefined);
  const b = local.localSettings({ ...base, a: { model: 'm', url: 'u', stage: 'b', kit: '{{CHECKOUT}}/kit/vscreen', tesseract: '/opt/tesseract' } });
  assert.equal(b.stage, 'b');
  assert.equal(b.kit, '/runs/r1/checkout/kit/vscreen');
  assert.equal(b.tesseract, '/opt/tesseract');
  assert.equal(b.uploadFolders, undefined);
  assert.deepEqual(local.localSettings({ ...base, a: { model: 'm', url: 'u', uploadFolders: ['/data/licensed'] } }).uploadFolders, ['/data/licensed']);
  // A model that reads text only (Bonsai) gets no picture tools.
  assert.equal(local.localSettings({ ...base, a: { model: 'm', url: 'u', pictures: false } }).pictures, false);
  assert.equal(b.pictures, undefined);
});

test('local settings pass facts through, with values filled in', () => {
  const base = { dir: '/runs/r1', values: { RUN: '/runs/r1', CHECKOUT: '/runs/r1/checkout' }, mcpServers: {}, todo: ['A1'], roots: ['A1'] };
  const o = local.localSettings({ ...base, a: { model: 'm', url: 'u', facts: ['Studio is at {{CHECKOUT}}.'] } });
  assert.equal(o.facts.length, 1);
  assert.doesNotMatch(o.facts[0], /\{\{CHECKOUT\}\}/);
  assert.deepEqual(local.localSettings({ ...base, a: { model: 'm', url: 'u' } }).facts, []);
});
