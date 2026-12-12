import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mapLine, cleanEvent, createEventLog } from '../src/events.mjs';
import { secretLines } from '../src/results.mjs';

const SECRET_COMMANDS = ['auth setup-code', 'user reset-password'];
const opts = () => ({ secretCommands: SECRET_COMMANDS, shown: new Set() });
const tool = (args, id = 't1', extra = {}) => ({ kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', args, id, ...extra });
const result = (text, id = 't1') => ({ kind: 'result', id, text, error: false });

test('a line that is not JSON becomes one system event with its size', () => {
  const evs = mapLine('claude', 'not json at all');
  assert.equal(evs.length, 1);
  assert.equal(evs[0].kind, 'system');
  assert.match(evs[0].text, /15 bytes/);
  assert.ok(!evs[0].text.includes('not json'));
  // JSON that is not an object is not read either.
  assert.equal(mapLine('codex', '"a string"')[0].kind, 'system');
  assert.equal(mapLine('codex', '').length, 0);
});

test('a line over 1 MB becomes one system event with its size', () => {
  const big = JSON.stringify({ type: 'assistant', pad: 'x'.repeat(1024 * 1024) });
  const evs = mapLine('claude', big);
  assert.equal(evs.length, 1);
  assert.equal(evs[0].kind, 'system');
  assert.match(evs[0].text, new RegExp(`${Buffer.byteLength(big)} bytes`));
});

test('a password argument is hidden', () => {
  const o = opts();
  const ev = cleanEvent(tool({ command: 'openldr user add ana', password: 'Opaque9Value' }), o);
  assert.deepEqual(ev.args, { command: 'openldr user add ana' });
  assert.deepEqual(ev.more, [{ name: 'password', size: 14, kind: 'string' }]);
  assert.ok(!JSON.stringify(ev).includes('Opaque9Value'));
  // A tool whose arguments had a field dropped also has its result hidden.
  assert.equal(cleanEvent(result('the new login works'), o).text, '[hidden]');
  // A fully shown call keeps its result.
  cleanEvent(tool({ command: 'ls' }, 't2'), o);
  assert.equal(cleanEvent(result('plain', 't2'), o).text, 'plain');
});

test('a known tool passes only its listed scalar arguments; nested and unknown fields keep metadata only', () => {
  const o = opts();
  const ev = cleanEvent(tool({ command: 'ls', description: 'list', nested: { inner: 'OpaqueNested42' }, extra: 'OpaqueExtra42' }, 'n1'), o);
  assert.deepEqual(ev.args, { command: 'ls', description: 'list' });
  assert.deepEqual(ev.more.map((f) => f.name), ['nested', 'extra']);
  assert.ok(!JSON.stringify(ev).includes('Opaque'));
  assert.equal(cleanEvent(result('out', 'n1'), o).text, '[hidden]');
  // Text typed into the browser is never shown, nor its result (Playwright echoes it).
  const typed = cleanEvent(tool({ element: 'Password box', ref: 'e12', text: 'OpaqueTyped42' }, 'b1', { server: 'cu-browser', tool: 'browser_type' }), o);
  assert.deepEqual(typed.args, { element: 'Password box', ref: 'e12' });
  assert.equal(cleanEvent(result("await page.fill('OpaqueTyped42')", 'b1'), o).text, '[hidden]');
  // An unknown tool keeps no argument values at all.
  const odd = cleanEvent(tool({ q: 'OpaqueQuery42' }, 'u1', { server: 'other', tool: 'search' }), o);
  assert.deepEqual(odd.args, {});
  assert.deepEqual(odd.more, [{ name: 'q', size: 15, kind: 'string' }]);
  assert.equal(cleanEvent(result('found it', 'u1'), o).text, '[hidden]');
});

test('a result whose call was never seen, or whose ID is odd, is hidden', () => {
  const o = opts();
  assert.equal(cleanEvent(result('OpaqueOrphan42', 'never-seen'), o).text, '[hidden]');
  assert.equal(cleanEvent(result('OpaqueOrphan42', '[odd]'), o).text, '[hidden]');
  cleanEvent(tool({ command: 'ls' }, '[odd]'), o);
  assert.equal(cleanEvent(result('OpaqueOrphan42', '[odd]'), o).text, '[hidden]');
});

test('a saved record holds only its kind\'s fields and cannot override its stamps', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-events-'));
  const file = join(dir, 'events.jsonl');
  const log = createEventLog(file, { section: 'A', rowOf: () => 'A1', attemptOf: () => 'A-1', now: () => new Date('2026-12-08T10:00:00Z') });
  log.add({ kind: 'say', text: 'hi', t: 'forged', section: 'Z', attempt: 'Z-9', row: 'Z9', stowaway: 'OpaqueStow42' });
  log.add({ kind: 'verdict', row: 'A1', score: 'PASS Ab3dEf6hIj9kLm2nOp', via: 'cli token=abc', note: 'ok', extra: 'OpaqueStow42' });
  log.add({ kind: 'system', text: 'x', session: 'bad session id!' });
  log.add({ kind: 'mystery', text: 'OpaqueStow42' });
  const [say, verdict, sys, odd] = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(say, { t: '2026-12-08T10:00:00.000Z', section: 'A', row: 'A1', attempt: 'A-1', kind: 'say', text: 'hi' });
  assert.deepEqual(Object.keys(verdict).sort(), ['attempt', 'kind', 'note', 'row', 'score', 'section', 't', 'via']);
  assert.equal(verdict.score, '[odd]');
  assert.equal(verdict.via, 'cli token=[hidden]');
  assert.equal(sys.session, undefined);
  assert.equal(odd.kind, 'system');
  assert.ok(!readFileSync(file, 'utf8').includes('OpaqueStow42'));
});

test('a setup-code command hides its arguments and result', () => {
  const o = opts();
  const ev = cleanEvent(tool({ command: 'openldr auth setup-code --user ana', description: 'make a code' }), o);
  assert.equal(ev.args, '[hidden]');
  assert.equal(ev.label, 'Ran a command');
  assert.equal(cleanEvent(result('code: 123-456'), o).text, '[hidden]');
  // The same holds for an MCP call whose command argument names a secret command.
  const mcp = cleanEvent(tool({ command: 'user reset-password ana' }, 'm1', { server: 'openldr-site', tool: 'run_command' }), o);
  assert.equal(mcp.args, '[hidden]');
});

test('a result is hidden by its call ID when it carries no command text', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-events-'));
  const file = join(dir, 'events.jsonl');
  const log = createEventLog(file, { section: 'A', rowOf: () => 'A1', attemptOf: () => 'A-1', now: () => new Date('2026-12-08T10:00:00Z'), secretCommands: SECRET_COMMANDS });
  log.add(tool({ command: 'openldr auth setup-code' }, 'call_9'));
  log.add(result('XYZ-123', 'call_9'));
  log.add(tool({ command: 'ls' }, 'call_10'));
  log.add(result('other output', 'call_10'));
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows[1].text, '[hidden]');
  assert.equal(rows[3].text, 'other output');
  assert.ok(!readFileSync(file, 'utf8').includes('XYZ-123'));
});

test('a secret-looking result with no known prefix is hidden by secretLines', () => {
  const o = opts();
  cleanEvent(tool({ command: 'cat x' }), o);
  const ev = cleanEvent(result('first line\nAb3dEf6hIj9kLm2nOp\nlast line'), o);
  assert.equal(ev.text, 'first line\n[hidden]\nlast line');
});

test('a flagged line in agent text is hidden, and the rest stays', () => {
  const ev = cleanEvent({ kind: 'say', text: 'Here it is.\nthe password is Hunter2!\nDone.' }, opts());
  assert.equal(ev.text, 'Here it is.\n[hidden]\nDone.');
  // An explicit credential field is cleaned in place.
  assert.equal(cleanEvent({ kind: 'say', text: 'token: abc' }, opts()).text, 'token: [hidden]');
});

test('stderr is cleaned whole before it is cut, and an over-long line keeps its size only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-events-'));
  const file = join(dir, 'events.jsonl');
  const log = createEventLog(file, { section: 'A' });
  log.stderr(`${'x '.repeat(245)}token=OpaqueAcross9Boundary`);
  log.stderr(`token=OpaqueHuge9 ${'y'.repeat(70 * 1024)}`);
  const [cut, huge] = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(cut.text.length <= 500);
  assert.ok(!cut.text.includes('Opaque'));
  assert.match(huge.text, /bytes/);
  assert.ok(!readFileSync(file, 'utf8').includes('Opaque'));
});

test('a result is cut to 2000 characters', () => {
  const o = opts();
  cleanEvent(tool({ command: 'cat x' }, 'r'), o);
  const ev = cleanEvent(result('word '.repeat(1000), 'r'), o);
  assert.equal(ev.text.length, 2000);
});

test('the event log stamps each event with its time, section, row and attempt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-events-'));
  const file = join(dir, 'events.jsonl');
  let row = 'A1';
  const log = createEventLog(file, { section: 'A', rowOf: () => row, attemptOf: () => 'A-1', now: () => new Date('2026-12-08T10:00:00Z') });
  log.add({ kind: 'say', text: 'hi' });
  row = 'A2';
  log.stderr(`warning: token=abc ${'y'.repeat(600)}`);
  log.unreadable(2048);
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows[0], { t: '2026-12-08T10:00:00.000Z', section: 'A', row: 'A1', attempt: 'A-1', kind: 'say', text: 'hi' });
  assert.equal(rows[1].kind, 'system');
  assert.equal(rows[1].row, 'A2');
  assert.ok(rows[1].text.length <= 500);
  assert.ok(rows[1].text.includes('token=[hidden]'));
  assert.equal(rows[2].kind, 'system');
  assert.match(rows[2].text, /2048 bytes/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('a secret command split by quotes, extra spaces or separate arguments is still hidden', () => {
  for (const args of [
    { command: "/bin/bash -lc 'openldr auth  setup-code'" },
    { command: 'openldr auth "setup-code" --user ana' },
    { command: 'openldr auth \\\n  setup-code' },
    { command: 'openldr', description: 'auth setup-code' },
  ]) assert.equal(cleanEvent(tool(args), opts()).args, '[hidden]', JSON.stringify(args));
});

test('a deeply nested event is written as one system event, not a crash', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-events-'));
  const file = join(dir, 'events.jsonl');
  const log = createEventLog(file, { section: 'A' });
  let deep = {};
  for (let i = 0; i < 20000; i += 1) deep = { a: deep };
  assert.doesNotThrow(() => log.add(tool(deep, 'd1')));
  const [rec] = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rec.kind, 'system');
  assert.match(rec.text, /could not be cleaned/);
  const nested = `${'{"a":'.repeat(20000)}1${'}'.repeat(20000)}`;
  const evs = mapLine('claude', `{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"x","name":"Bash","input":${nested}}]}}`);
  assert.ok(Array.isArray(evs));
});

test('malformed or missing tool arguments fail closed, and an empty call shows only for a zero-argument tool', () => {
  const o = opts();
  for (const [args, id] of [['password=Opaque9Cred', 'm1'], [null, 'm2'], [undefined, 'm3'], [['ls'], 'm4']]) {
    const ev = cleanEvent(tool(args, id), o);
    assert.deepEqual(ev.args, {});
    assert.ok(!JSON.stringify(ev).includes('Opaque'));
    assert.equal(cleanEvent(result('Opaque9Cred output', id), o).text, '[hidden]', String(args));
  }
  // Bash with an empty object has no command: not a valid call.
  cleanEvent(tool({}, 'm5'), o);
  assert.equal(cleanEvent(result('Opaque9Cred', 'm5'), o).text, '[hidden]');
  // A snapshot takes no arguments, so an empty call is whole.
  cleanEvent(tool({}, 'z1', { server: 'cu-browser', tool: 'browser_snapshot' }), o);
  assert.equal(cleanEvent(result('page text', 'z1'), o).text, 'page text');
});

test('a tool whose output is arbitrary file text, logs or headers keeps its result hidden', () => {
  const o = opts();
  for (const [server, name, args] of [
    [null, 'Read', { file_path: '/home/u/.env' }],
    [null, 'Grep', { pattern: 'KEY', path: '/home/u' }],
    ['cu-browser', 'browser_network_requests', {}],
    ['cu-browser', 'browser_console_messages', {}],
  ]) {
    const ev = cleanEvent(tool(args, name, { server, tool: name }), o);
    assert.deepEqual(ev.args, args);
    assert.equal(cleanEvent(result('Authorization: Opaque9Header', name), o).text, '[hidden]', name);
  }
});

test('a stderr line reported by size only keeps its size', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-events-'));
  const file = join(dir, 'events.jsonl');
  const log = createEventLog(file, { section: 'A' });
  log.stderr(null, 99999);
  const [rec] = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.match(rec.text, /99999 bytes was too long/);
});

test('the log keeps a short call number, not the agent\'s own call ID, and pairs results with it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ti-events-'));
  const file = join(dir, 'events.jsonl');
  const log = createEventLog(file, { section: 'A', rowOf: () => 'A1', attemptOf: () => 'A-1', now: () => new Date('2026-12-08T10:00:00Z') });
  const ids = ['toolu_01AbCdEfGhIjKlMnOpQrStUv', 'toolu_02ZyXwVuTsRqPoNmLkJiHgFe'];
  log.add({ kind: 'tool', server: null, tool: 'Bash', id: ids[0], args: { command: 'pwd' } });
  log.add({ kind: 'tool', server: null, tool: 'Bash', id: ids[1], args: { command: 'ls' } });
  log.add({ kind: 'result', id: ids[1], text: 'a', error: false });
  log.add({ kind: 'result', id: ids[0], text: '/home', error: false });
  const text = readFileSync(file, 'utf8');
  assert.deepEqual(secretLines(text), []);
  for (const id of ids) assert.equal(text.includes(id.slice(6)), false);
  const [t1, t2, r2, r1] = text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual([t1.id, t2.id, r2.id, r1.id], ['call-1', 'call-2', 'call-2', 'call-1']);
  assert.equal(r1.text, '/home');
});

// A name that passes the name rule can still look like a key: names go through the secret check too. IDs are
// left as they are: they pair a tool call with its result, and the agents make them.
test('a tool, server, type or field name that looks like a secret is written as [odd]; tool IDs are kept', () => {
  const key = 'sk-FAKE0abcdefghijklmnop';
  const ev = cleanEvent(tool({ command: 'ls' }, 'toolu_01XFayfSMMLwMJizEkWdGxtW', { tool: key, server: 'ghp_FAKE0abcdefghijkl' }));
  assert.deepEqual([ev.tool, ev.server, ev.id], ['[odd]', '[odd]', 'toolu_01XFayfSMMLwMJizEkWdGxtW']);
  const odd = cleanEvent({ kind: 'unknown', type: key, fields: [{ name: key, size: 3, kind: 'string' }] });
  assert.deepEqual([odd.type, odd.fields[0].name], ['[odd]', '[odd]']);
  assert.deepEqual(secretLines(JSON.stringify([ev.tool, ev.server, odd])), []);
  const fine = cleanEvent(tool({ command: 'ls' }, 't9', { tool: 'Bash', server: 'claude-in-chrome' }));
  assert.deepEqual([fine.tool, fine.server], ['Bash', 'claude-in-chrome']);
});

// The local tester prints Codex-shaped lines, so its stream is read the same way.
import { sessionIdOf as sessionOf } from '../src/events.mjs';

test('a line from the local tester maps as a Codex line does', () => {
  const line = JSON.stringify({ type: 'item.completed', item: { id: 's1', type: 'command_execution', command: 'ls', aggregated_output: 'a\n', exit_code: 0, status: 'completed' } });
  assert.deepEqual(mapLine('local', line), mapLine('codex', line));
  assert.equal(mapLine('local', line)[0].kind, 'tool');
  assert.equal(sessionOf('local', { type: 'thread.started', thread_id: 'local-A-1-ab12cd34' }), 'local-A-1-ab12cd34');
});
