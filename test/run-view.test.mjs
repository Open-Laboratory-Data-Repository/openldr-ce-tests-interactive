// The view of a run folder made by ti run: same shape as the kit view, plus the agent feed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { appendFileSync, writeFileSync, symlinkSync, mkdirSync, rmSync, readFileSync, statSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { loadKitRun } from '../src/kit-run.mjs';
import { loadRunFolder, toolDetail, runSummary, withEvidence, rowEvents } from '../src/run-view.mjs';
import { banners } from '../web/view.mjs';
import { fixtureFolder, fixtureRunFolder, tmp } from './helpers.mjs';

const require_readdir = (p) => readdirSync(p);
const roots = () => { const r = tmp(); return { runsRoot: join(r, 'runs'), operatorRoot: join(r, 'operator') }; };
const at = (s) => `2026-12-08T10:00:${String(s).padStart(2, '0')}.000Z`;
const ev = (s, e) => ({ t: at(s), section: 'A', row: 'A1', attempt: 'A-1', ...e });
const load = (made, over = {}) => loadRunFolder({ dir: made.dir, operatorDir: made.operatorDir, alive: () => false, now: new Date('2026-12-08T10:05:00'), ...over });

test('a run folder\'s view matches the kit view\'s shape', async () => {
  const made = await fixtureRunFolder(roots());
  const v = load(made);
  const kit = loadKitRun({ dir: fileURLToPath(new URL('./fixtures/kit-run', import.meta.url)), folder: loadChecklistFolder(fixtureFolder({})), alive: false });
  for (const k of Object.keys(kit)) assert.ok(k in v, `missing ${k}`);
  assert.deepEqual(Object.keys(v.rows[0]).sort(), Object.keys(kit.rows[0]).sort());
  assert.deepEqual(Object.keys(v.scores).sort(), Object.keys(kit.scores).sort());
  assert.equal(v.agent, 'claude');
  assert.equal(v.kind, 'folder');
  assert.equal(v.id, made.id);
  assert.equal(v.title, 'Mini');
  assert.equal(v.model, 'claude-sonnet-5-5');
  assert.equal(v.scores.total, 2);
  assert.equal(v.scores.baseline.label, 'Dec 4 Claude');
});

test('the feed carries labels and no raw arguments', async () => {
  const made = await fixtureRunFolder({
    ...roots(),
    lines: [
      ev(1, { kind: 'say', text: 'I will start the install.' }),
      ev(2, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_1', args: { command: 'cat ~/notes-place.txt' }, more: [] }),
      ev(3, { kind: 'result', id: 'toolu_1', text: 'the file says hello-there', error: false }),
    ],
  });
  const v = load(made);
  const tool = v.feed.find((e) => e.kind === 'tool');
  assert.equal(tool.label, 'Ran a command');
  assert.match(tool.eventId, /^[0-9]+$/);
  const result = v.feed.find((e) => e.kind === 'result');
  assert.equal(result.text, '');
  const text = JSON.stringify(v);
  assert.equal(text.includes('notes-place'), false);
  assert.equal(text.includes('hello-there'), false);
  assert.ok(v.feed.some((e) => e.kind === 'say' && e.text === 'I will start the install.'));
});

test('the tool detail is cleaned again when served', async () => {
  const made = await fixtureRunFolder({
    ...roots(),
    lines: [
      ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_9', args: { command: 'echo password=hunter2x' }, more: [{ name: 'timeout', size: 4, kind: 'number' }] }),
      ev(2, { kind: 'say', text: 'between' }),
      ev(3, { kind: 'result', id: 'toolu_9', attempt: 'A-1', text: 'token=abc123defg', error: false }),
    ],
  });
  const v = load(made);
  const d = toolDetail(made.dir, v.feed.find((e) => e.kind === 'tool').eventId);
  assert.equal(d.tool, 'Bash');
  assert.equal(d.label, 'Ran a command');
  assert.equal(d.args.command.includes('hunter2x'), false);
  assert.match(d.args.command, /\[hidden\]/);
  assert.deepEqual(d.more, [{ name: 'timeout', size: 4, kind: 'number' }]);
  assert.equal(d.result.text.includes('abc123defg'), false);
  assert.equal(d.result.error, false);
});

test('a tool detail is only found at the start of a tool line', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [ev(1, { kind: 'say', text: 'hello' }), ev(2, { kind: 'tool', server: null, tool: 'Read', label: 'Read a file', id: 'toolu_2', args: {}, more: [] })] });
  assert.equal(toolDetail(made.dir, '0'), null);
  assert.equal(toolDetail(made.dir, '5'), null);
  assert.equal(toolDetail(made.dir, '99999999'), null);
  assert.equal(toolDetail(made.dir, 'x'), null);
});

test('a broken events.jsonl line gives the page a plain error summary with no content from the line', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [ev(1, { kind: 'say', text: 'fine' }), 'not json {"secret":"zzz-leak"}'] });
  const v = load(made);
  assert.ok(v.problems.includes('events.jsonl: 1 line could not be read'));
  assert.equal(JSON.stringify(v).includes('zzz-leak'), false);
});

test('only the last 200 events are read', async () => {
  const lines = Array.from({ length: 300 }, (_, i) => ({ t: `2026-12-08T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`, section: 'A', row: null, attempt: 'A-1', kind: 'say', text: `event ${i}` }));
  const made = await fixtureRunFolder({ ...roots(), lines });
  const v = load(made);
  const said = v.feed.filter((e) => e.kind === 'say').map((e) => e.text);
  assert.equal(said.length, 200);
  assert.equal(said[0], 'event 299');
  assert.equal(said.includes('event 99'), false);
});

test('a run paused for the kit run shows the reason as a banner', async () => {
  const made = await fixtureRunFolder({ ...roots(), record: { state: 'paused', stoppedReason: 'the kit run is going: a kit runner process is alive' } });
  const v = load(made);
  assert.equal(v.state, 'paused');
  assert.equal(v.banner, 'The run is paused: the kit run is going: a kit runner process is alive. The runner is gone. Use ti resume to go on.');
  assert.ok(banners(v).includes(v.banner));
});

test('a run whose setup stopped before it finished shows as failed; one still being set up shows preparing', async () => {
  const made = await fixtureRunFolder({ ...roots(), record: { state: 'preparing', resumable: false } });
  const gone = load(made);
  assert.deepEqual([gone.state, gone.banner], ['failed', 'The run failed: its setup stopped before it finished.']);
  assert.equal(runSummary({ dir: made.dir, alive: () => false }).state, 'failed');
  const live = load(made, { alive: () => true });
  assert.deepEqual([live.state, live.banner], ['preparing', null]);
});

test('a running run whose runner is gone says so, and a live one is running', async () => {
  const made = await fixtureRunFolder(roots());
  const gone = load(made);
  assert.equal(gone.state, 'stopped');
  assert.match(gone.banner, /runner is gone/);
  const live = load(made, { alive: () => true });
  assert.equal(live.state, 'running');
  assert.equal(live.banner, null);
});

test('the scores and the open row come from the run folder', async () => {
  const made = await fixtureRunFolder(roots());
  appendFileSync(join(made.dir, 'progress.log'), '2026-12-08T10:01:00 START A1\n');
  const v = load(made, { alive: () => true });
  assert.equal(v.current.id, 'A1');
  writeFileSync(join(made.dir, 'results.md'), (await import('node:fs')).readFileSync(join(made.dir, 'results.md'), 'utf8').replace(/^\| A1 \|.*$/m, '| A1 | | PASS | CLI | ok |'));
  const v2 = load(made, { alive: () => true });
  assert.equal(v2.scores.scored, 1);
  assert.equal(v2.rows[0].state, 'open');
  appendFileSync(join(made.dir, 'progress.log'), '2026-12-08T10:02:00 END A1 PASS\n');
  const v3 = load(made, { alive: () => true });
  assert.equal(v3.rows[0].state, 'pass');
  assert.equal(v3.current, null);
});

test('banner reasons are cleaned and bounded', async () => {
  const long = `token=zzsecret99 ${'x'.repeat(6000)}`;
  const paused = load(await fixtureRunFolder({ ...roots(), record: { state: 'paused', stoppedReason: long } }));
  assert.equal(paused.banner.includes('zzsecret99'), false);
  assert.ok(paused.banner.length < 4200);
  const failed = load(await fixtureRunFolder({ ...roots(), record: { state: 'failed', failure: 'password: hunter2x' } }));
  assert.equal(failed.banner.includes('hunter2x'), false);
  const odd = load(await fixtureRunFolder({ ...roots(), record: { state: 'paused', stoppedReason: { nested: 'hunter2x' } } }));
  assert.equal(JSON.stringify(odd).includes('hunter2x'), false);
});

test('event times that are not plain UTC stamps are left out', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [
    { ...ev(1, { kind: 'say', text: 'odd time' }), t: 'password=hunter2x' },
    ev(2, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_t', args: { command: 'ls' }, more: [] }),
  ] });
  const v = load(made);
  assert.equal(JSON.stringify(v).includes('hunter2x'), false);
  assert.equal(v.feed.find((e) => e.text === 'odd time').t, '');
  const tool = v.feed.find((e) => e.kind === 'tool');
  assert.equal(tool.t, at(2));
  assert.equal(toolDetail(made.dir, tool.eventId).t, at(2));
});

test('the tool detail follows the writer\'s rules: unknown fields stay metadata, opaque results stay hidden', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [
    ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_a', args: { command: 'ls', stdin_text: 'zz-typed-in' }, more: [] }),
    ev(2, { kind: 'result', id: 'toolu_a', text: 'zz-listing', error: false }),
    ev(3, { kind: 'tool', server: null, tool: 'Read', label: 'Read a file', id: 'toolu_b', args: { file_path: '/tmp/x' }, more: [] }),
    ev(4, { kind: 'result', id: 'toolu_b', text: 'zz-file-body', error: false }),
    ev(5, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_c', args: { command: 'pwd' }, more: [] }),
    ev(6, { kind: 'result', id: 'toolu_c', text: '/home/run', error: false }),
  ] });
  const v = load(made);
  const tools = v.feed.filter((e) => e.kind === 'tool');
  const byId = Object.fromEntries(tools.map((e) => [toolDetail(made.dir, e.eventId).args.command ?? 'read', toolDetail(made.dir, e.eventId)]));
  const a = byId.ls;
  assert.equal(JSON.stringify(a).includes('zz-typed-in'), false);
  assert.deepEqual(a.more.map((f) => f.name), ['stdin_text']);
  assert.equal(a.result.text, '[hidden]');
  assert.equal(byId.read.result.text, '[hidden]');
  assert.equal(byId.pwd.result.text, '/home/run');
});

test('a secret command that the writer hid stays hidden in the detail', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [
    ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_s', args: '[hidden]', more: [] }),
    ev(2, { kind: 'result', id: 'toolu_s', text: 'zz-out', error: false }),
  ] });
  const d = toolDetail(made.dir, load(made).feed.find((e) => e.kind === 'tool').eventId);
  assert.equal(d.args, '[hidden]');
  assert.equal(d.result.text, '[hidden]');
});

test('linked or odd run files are not read', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [ev(1, { kind: 'say', text: 'mine' })] });
  const sibling = tmp();
  writeFileSync(join(sibling, 'events.jsonl'), `${JSON.stringify(ev(1, { kind: 'say', text: 'zz-sibling-event' }))}\n`);
  writeFileSync(join(sibling, 'run.json'), JSON.stringify({ state: 'paused', stoppedReason: 'zz-sibling-run' }));
  rmSync(join(made.dir, 'events.jsonl'));
  symlinkSync(join(sibling, 'events.jsonl'), join(made.dir, 'events.jsonl'));
  rmSync(join(made.dir, 'run.json'));
  symlinkSync(join(sibling, 'run.json'), join(made.dir, 'run.json'));
  const v = load(made);
  const text = JSON.stringify(v);
  assert.equal(text.includes('zz-sibling'), false);
  assert.ok(v.problems.some((p) => p.startsWith('run.json:')));
  assert.ok(v.problems.some((p) => p.startsWith('events.jsonl:')));
  assert.equal(toolDetail(made.dir, '0'), null);
  rmSync(join(made.dir, 'events.jsonl'));
  mkdirSync(join(made.dir, 'events.jsonl'));
  assert.ok(load(made).problems.some((p) => p.startsWith('events.jsonl:')));
});

test('a linked evidence folder is not listed or served', async () => {
  const made = await fixtureRunFolder({ ...roots(), evidence: { 'A1-shot.png': 'own' } });
  assert.deepEqual(withEvidence(made.dir, (p) => (require_readdir(p))), ['A1-shot.png']);
  const sibling = tmp();
  writeFileSync(join(sibling, 'A1-other.png'), 'zz');
  rmSync(join(made.dir, 'evidence'), { recursive: true });
  symlinkSync(sibling, join(made.dir, 'evidence'));
  assert.equal(withEvidence(made.dir, () => 'opened'), null);
  assert.deepEqual(load(made).rows[0].evidence, []);
});

test('the event tail reads a bounded number of bytes and keeps offsets right', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [ev(1, { kind: 'say', text: 'before' })] });
  const file = join(made.dir, 'events.jsonl');
  appendFileSync(file, `${'x'.repeat(3 * 1024 * 1024)}\n`);
  appendFileSync(file, `${JSON.stringify(ev(2, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_z', args: { command: 'pwd' }, more: [] }))}\n`);
  appendFileSync(file, `${'y'.repeat(1024 * 1024)}`);
  const v = load(made);
  const tool = v.feed.find((e) => e.kind === 'tool');
  assert.ok(tool, 'the tool line before the unfinished tail is still read');
  assert.equal(toolDetail(made.dir, tool.eventId).args.command, 'pwd');
  assert.equal(v.feed.some((e) => e.text === 'before'), false, 'lines past the byte budget are not read');
  assert.ok(v.problems.includes('events.jsonl: 1 long or unfinished line was left out'));
  // An unfinished file far past the budget gives no feed, only the problem line.
  appendFileSync(file, `${'z'.repeat(9 * 1024 * 1024)}`);
  assert.ok(statSync(file).size > 13 * 1024 * 1024);
  const big = load(made);
  assert.deepEqual(big.feed, []);
  assert.ok(big.problems.some((p) => p.startsWith('events.jsonl: 1 long or unfinished line')));
});

test('the run summary for the list reads no events', async () => {
  const made = await fixtureRunFolder({ ...roots(), agent: 'codex', record: { state: 'paused', stoppedReason: 'kit' } });
  mkdirSync(join(made.dir, 'events.jsonl'), { recursive: true });
  const s = runSummary({ dir: made.dir, alive: () => false });
  assert.deepEqual(Object.keys(s).sort(), ['agent', 'id', 'scored', 'startedAt', 'state', 'title', 'total', 'unattended']);
  assert.equal(s.agent, 'codex');
  assert.equal(s.state, 'paused');
  assert.equal(s.title, 'Mini');
  assert.equal(s.total, 2);
  assert.equal(s.scored, 0);
  assert.equal(readFileSync(join(made.dir, 'run.json'), 'utf8').includes('paused'), true);
});

test('the tool detail uses the run\'s pinned secret commands', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [
    ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_k', args: { command: 'openldr setup zzpinned now' }, more: [] }),
    ev(2, { kind: 'result', id: 'toolu_k', text: 'zz-out', error: false }),
  ] });
  const file = join(made.dir, 'settings.json');
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  settings.run.secretCommands = ['setup zzpinned'];
  writeFileSync(file, JSON.stringify(settings));
  const d = toolDetail(made.dir, load(made).feed.find((e) => e.kind === 'tool').eventId);
  assert.equal(d.args, '[hidden]');
  assert.equal(JSON.stringify(d).includes('zzpinned'), false);
  assert.equal(d.result.text, '[hidden]');
});

test('a call the writer kept fields back from keeps its result hidden', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [
    ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_m', args: { command: 'pwd' }, more: [{ name: 'stdin_text', size: 9, kind: 'string' }] }),
    ev(2, { kind: 'result', id: 'toolu_m', text: 'zz-after-held-field', error: false }),
  ] });
  const d = toolDetail(made.dir, load(made).feed.find((e) => e.kind === 'tool').eventId);
  assert.equal(d.args.command, 'pwd');
  assert.deepEqual(d.more.map((f) => f.name), ['stdin_text']);
  assert.equal(d.result.text, '[hidden]');
});

test('the result scan finds a result after many short lines and stops at its byte budget', async () => {
  const filler = Array.from({ length: 3000 }, (_, i) => ev(2, { kind: 'say', text: `line ${i}` }));
  const made = await fixtureRunFolder({ ...roots(), lines: [
    ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_f', args: { command: 'pwd' }, more: [] }),
    ...filler,
    ev(3, { kind: 'result', id: 'toolu_f', text: '/far', error: false }),
  ] });
  // The tool line is the file's first line, so its event ID is offset 0.
  assert.equal(toolDetail(made.dir, '0').result.text, '/far');
  const late = await fixtureRunFolder({ ...roots(), lines: [
    ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_g', args: { command: 'pwd' }, more: [] }),
  ] });
  appendFileSync(join(late.dir, 'events.jsonl'), `${'q'.repeat(9 * 1024 * 1024)}\n${JSON.stringify(ev(3, { kind: 'result', id: 'toolu_g', text: '/late', error: false }))}\n`);
  assert.equal(toolDetail(late.dir, '0').result, null);
});

test('an over-long result line is skipped even when it ends in a later chunk', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [
    ev(1, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_o', args: { command: 'pwd' }, more: [] }),
  ] });
  // The line is just over the 1 MB line cap, and its last 60 KB come in the final chunk read.
  const head = JSON.stringify(ev(2, { kind: 'result', id: 'toolu_o', text: '', error: false }));
  const pad = 1024 * 1024 + 10 - head.length;
  const line = head.replace('"text":""', `"text":"${'w'.repeat(pad)}"`);
  appendFileSync(join(made.dir, 'events.jsonl'), `${line}\n`);
  assert.ok(Buffer.byteLength(line) > 1024 * 1024);
  assert.equal(toolDetail(made.dir, '0').result, null);
});

test('buildView reads control/marks.jsonl into the unattended score', async () => {
  const made = await fixtureRunFolder({ ...roots() });
  const results = join(made.dir, 'results.md');
  writeFileSync(results, readFileSync(results, 'utf8')
    .replace(/^\| A1 \|.*$/m, '| A1 | | PASS | CLI | ok |')
    .replace(/^\| A2 \|.*$/m, '| A2 | | PASS | CLI | ok |'));
  mkdirSync(join(made.dir, 'control'), { mode: 0o700 });
  writeFileSync(join(made.dir, 'control', 'marks.jsonl'), `${JSON.stringify({ row: 'A2', attempt: 'A-1', kind: 'helped', requestId: 'r1', at: 't' })}\n`);
  const v = load(made);
  assert.equal(v.scores.agent, 2);
  assert.equal(v.scores.unattended, 0);
  assert.deepEqual(v.scores.helped, ['A2']);
  assert.deepEqual(v.scores.skipped, []);
  assert.deepEqual(v.scores.baseline, { label: 'Dec 4 Claude', score: 2, unattended: 0, covers: 2, total: 2 });
  assert.equal(runSummary({ dir: made.dir, alive: () => false }).unattended, 0);
});

test('a control folder that is a link leaves the marks out and says so', async () => {
  const made = await fixtureRunFolder({ ...roots() });
  symlinkSync(tmp(), join(made.dir, 'control'));
  const v = load(made);
  assert.ok(v.problems.some((p) => p.startsWith('control: could not be read')));
  assert.deepEqual(v.scores.helped, []);
});

test('a paused run whose runner is alive shows only the reason, with no recovery line', async () => {
  const made = await fixtureRunFolder({ ...roots(), record: { state: 'paused', stoppedReason: 'the operator paused the run', owner: { pid: 1 } } });
  const v = loadRunFolder({ dir: made.dir, alive: () => true });
  assert.equal(v.banner, 'The run is paused: the operator paused the run');
});

// ---- Replay (stage 2b) ----
test('rowEvents returns only that row\'s events, cleaned again', async () => {
  const made = await fixtureRunFolder({
    ...roots(),
    lines: [
      ev(1, { kind: 'say', text: 'on A1' }),
      ev(2, { row: 'A2', kind: 'say', text: 'on A2' }),
      ev(3, { kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'toolu_r', args: { command: 'echo password=hunter2x' }, more: [] }),
      ev(4, { kind: 'say', text: 'token=abc123defg' }),
    ],
  });
  const r = rowEvents(made.dir, 'A1');
  assert.deepEqual(r.events.map((e) => e.kind), ['say', 'tool', 'say']);
  assert.equal(r.events[0].text, 'on A1');
  assert.equal(r.next, null);
  assert.equal(JSON.stringify(r).includes('hunter2x'), false);
  assert.equal(JSON.stringify(r).includes('abc123defg'), false);
  assert.equal(toolDetail(made.dir, r.events[1].eventId).tool, 'Bash');
  assert.deepEqual(rowEvents(made.dir, 'A2').events.map((e) => e.text), ['on A2']);
});

test('rowEvents stops at the limit or the 8 MB budget and gives the offset to go on', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [1, 2, 3, 4, 5].map((n) => ev(n, { kind: 'say', text: `line ${n}` })) });
  const first = rowEvents(made.dir, 'A1', { limit: 2 });
  assert.deepEqual(first.events.map((e) => e.text), ['line 1', 'line 2']);
  assert.ok(Number.isInteger(first.next));
  const rest = rowEvents(made.dir, 'A1', { from: first.next, limit: 10 });
  assert.deepEqual(rest.events.map((e) => e.text), ['line 3', 'line 4', 'line 5']);
  assert.equal(rest.next, null);
  // Past 8 MB of other rows' lines, one call stops with an offset and no events.
  const file = join(made.dir, 'events.jsonl');
  const filler = `${JSON.stringify(ev(6, { row: 'A2', kind: 'say', text: 'f'.repeat(1000) }))}\n`;
  appendFileSync(file, filler.repeat(Math.ceil((9 * 1024 * 1024) / filler.length)));
  appendFileSync(file, `${JSON.stringify(ev(7, { kind: 'say', text: 'far away' }))}\n`);
  const cut = rowEvents(made.dir, 'A1', { from: rest.events.length ? first.next : 0 });
  assert.ok(Number.isInteger(cut.next) && cut.next <= statSync(file).size);
});

test('following next reaches a row past the first 8 MB', async () => {
  const made = await fixtureRunFolder({ ...roots(), lines: [ev(1, { kind: 'say', text: 'start' })] });
  const file = join(made.dir, 'events.jsonl');
  const filler = `${JSON.stringify(ev(2, { row: 'A2', kind: 'say', text: 'f'.repeat(1000) }))}\n`;
  appendFileSync(file, filler.repeat(Math.ceil((9 * 1024 * 1024) / filler.length)));
  appendFileSync(file, `${'x'.repeat(2 * 1024 * 1024)}\n`); // an over-long line is skipped
  appendFileSync(file, `${JSON.stringify(ev(3, { kind: 'say', text: 'the end' }))}\n`);
  const seen = [];
  let from = 0;
  for (let calls = 0; from !== null; calls += 1) {
    assert.ok(calls < 10, 'next always moves forward');
    const r = rowEvents(made.dir, 'A1', { from });
    seen.push(...r.events.map((e) => e.text));
    assert.ok(r.next === null || r.next > from);
    from = r.next;
  }
  assert.deepEqual(seen, ['start', 'the end']);
});

test('a skipped row with a START and no END is not reported as a problem', async () => {
  const made = await fixtureRunFolder({ ...roots() });
  writeFileSync(join(made.dir, 'progress.log'), '2026-12-08T10:00:01 START A1\n2026-12-08T10:00:02 END A1 PASS\n2026-12-08T10:00:03 START A2\n2026-12-08T10:00:09 START A3\n');
  mkdirSync(join(made.dir, 'control'), { mode: 0o700 });
  writeFileSync(join(made.dir, 'control', 'marks.jsonl'), `${JSON.stringify({ row: 'A2', attempt: 'A-1', kind: 'skip', requestId: 'r1', at: 't' })}\n`);
  const v = load(made);
  assert.equal(v.problems.some((p) => p.startsWith('A2: no END line')), false);
});

test('a request no runner took before the run ended shows as not taken', async () => {
  const made = await fixtureRunFolder({ ...roots(), record: { state: 'finished', resumable: false, owner: { pid: 111, bootId: 'boot', start: 1 } } });
  mkdirSync(join(made.dir, 'control'), { mode: 0o700 });
  const id = '00000000-0000-4000-8000-000000000001';
  const taking = '00000000-0000-4000-8000-000000000002';
  writeFileSync(join(made.dir, 'control', 'requests.jsonl'), [
    { id, kind: 'pause', attempt: 'A-1', row: 'A1', who: 'local', at: 't' },
    { id: taking, kind: 'note', attempt: 'A-1', row: 'A1', text: 'x', who: 'local', at: 't' },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(made.dir, 'control', 'applied.jsonl'), `${JSON.stringify({ id: taking, outcome: 'taking', at: 't' })}\n`);
  const status = (v, rid) => v.controls.requests.find((r) => r.id === rid).status;
  const gone = load(made);
  assert.equal(status(gone, id), 'not taken');
  assert.equal(status(gone, taking), 'taking', 'a reserved request is left for ti resume to finish');
  // While the runner is still alive (settling), the request is still its to answer.
  assert.equal(status(load(made, { alive: () => true }), id), 'requested');
});

// The operator's verdicts: kept in the operator folder, never in the run folder.
const passBoth = (made) => writeFileSync(join(made.dir, 'results.md'), readFileSync(join(made.dir, 'results.md'), 'utf8')
  .replace(/^\| A1 \|.*$/m, '| A1 | | PASS | CLI | ok |').replace(/^\| A2 \|.*$/m, '| A2 | | PASS | CLI | ok |'));

test("a run folder's reviews come from its operator folder and change only the reviewed score", async () => {
  const { appendReview } = await import('../src/reviews.mjs');
  const made = await fixtureRunFolder(roots());
  passBoth(made);
  const before = load(made);
  appendReview(made.operatorDir, { row: 'A2', verdict: 'FAIL', remark: 'wrong page', pictures: [] }, { who: 'local' });
  const v = load(made);
  assert.equal(v.scores.agent, before.scores.agent);
  assert.equal(v.scores.unattended, before.scores.unattended);
  assert.equal(v.scores.reviewed, before.scores.reviewed - 2);
  assert.equal(v.scores.reviewedRows, 1);
  const a2 = v.rows.find((r) => r.id === 'A2');
  assert.equal(a2.review.verdict, 'FAIL');
  assert.equal(a2.review.remark, 'wrong page');
  assert.equal(a2.reviewed, 'fail');
  assert.equal(v.rows.find((r) => r.id === 'A1').review, null);
  assert.equal(v.forLater[0].remark, 'wrong page');
  assert.equal(v.forLater[0].row, 'A2');
  assert.deepEqual(readdirSync(made.dir).filter((n) => n.startsWith('review')), []);
});

test('an operator FAIL marks the rows below it blocked by the verdict', async () => {
  const { appendReview } = await import('../src/reviews.mjs');
  const made = await fixtureRunFolder(roots());
  passBoth(made);
  appendReview(made.operatorDir, { row: 'A1', verdict: 'FAIL', remark: 'docker was down', pictures: [] }, { who: 'local' });
  const v = load(made);
  assert.deepEqual(v.scores.blockedReviewed, ['A2']);
  assert.equal(v.rows.find((r) => r.id === 'A2').blockedByReview, true);
  assert.equal(v.rows.find((r) => r.id === 'A1').blockedByReview, false);
});

test('a withdrawn review leaves the row unreviewed but keeps it in the history and the For later list', async () => {
  const { appendReview } = await import('../src/reviews.mjs');
  const made = await fixtureRunFolder(roots());
  passBoth(made);
  appendReview(made.operatorDir, { row: 'A2', verdict: 'FAIL', remark: 'first', pictures: [] }, { who: 'local' });
  appendReview(made.operatorDir, { row: 'A2', verdict: null, remark: 'it was fine', pictures: [] }, { who: 'local' });
  const v = load(made);
  const a2 = v.rows.find((r) => r.id === 'A2');
  assert.equal(a2.review, null);
  assert.deepEqual(a2.reviewHistory.map((e) => e.remark), ['it was fine', 'first']);
  assert.equal(v.scores.reviewed, v.scores.agent);
  assert.deepEqual(v.forLater.map((e) => e.verdict), [null, 'FAIL']);
});

test('a review file that cannot be read is a problem and counts no reviews', async () => {
  const made = await fixtureRunFolder(roots());
  mkdirSync(join(made.operatorDir, 'review.jsonl'));
  const v = load(made);
  assert.ok(v.problems.some((p) => p.startsWith('review: could not be read')));
  assert.deepEqual(v.forLater, []);
});

test('a review of a row no longer in the checklist is not counted but its remark stays in For later', async () => {
  const { appendReview } = await import('../src/reviews.mjs');
  const made = await fixtureRunFolder(roots());
  appendReview(made.operatorDir, { row: 'Z9', verdict: 'FAIL', remark: 'row since removed', pictures: [] }, { who: 'local' });
  const v = load(made);
  assert.equal(v.scores.reviewedRows, 0);
  assert.equal(v.scores.reviewed, v.scores.agent);
  assert.equal(v.forLater.length, 1);
  assert.equal(v.forLater[0].remark, 'row since removed');
  assert.equal(v.forLater[0].known, false);
});

test('a partial run marks each row chosen, setup or out, and scores the chosen rows only', async () => {
  const made = await fixtureRunFolder({ ...roots(), record: { scope: { chosen: ['A2'], setup: ['A1'], install: 'reuse' } } });
  passBoth(made);
  const v = load(made);
  assert.deepEqual(v.rows.map((r) => r.scope), ['setup', 'chosen']);
  assert.deepEqual(v.scope, { chosen: 1, setup: 1, install: 'reuse' });
  assert.equal(v.scores.total, 1);
  assert.equal(v.scores.scored, 1);
  assert.equal(v.scores.agent, 1);
  assert.equal(v.scores.baseline.total, 2);
  assert.deepEqual(v.rows.map((r) => r.compared), [false, v.rows[1].baseline !== '']);
  const s = runSummary({ dir: made.dir, alive: () => false });
  assert.equal(s.total, 1);
  assert.equal(s.scored, 1);
});

test('an out-of-scope row is not to do, and a whole run has no scope', async () => {
  const made = await fixtureRunFolder({ ...roots(), record: { scope: { chosen: ['A1'], setup: [], install: 'clean' } } });
  const v = load(made);
  assert.deepEqual(v.rows.map((r) => [r.scope, r.state]), [['chosen', 'todo'], ['out', 'out']]);
  const whole = load(await fixtureRunFolder(roots()));
  assert.equal(whole.scope, null);
  assert.deepEqual(whole.rows.map((r) => r.scope), [null, null]);
});

test('a partial run counts CLI-only and reviewed rows over its chosen rows, and the baseline over the whole checklist', async () => {
  const { appendReview } = await import('../src/reviews.mjs');
  const { compareWithBaseline } = await import('../src/compare.mjs');
  const made = await fixtureRunFolder({ ...roots(), record: { scope: { chosen: ['A2'], setup: ['A1'], install: 'clean' } } });
  passBoth(made);
  appendReview(made.operatorDir, { row: 'A1', verdict: 'FAIL', remark: 'setup', pictures: [] }, { who: 'local' });
  appendReview(made.operatorDir, { row: 'A2', verdict: 'BUG', remark: 'chosen', pictures: [] }, { who: 'local' });
  const v = load(made);
  assert.equal(v.scores.scored, 1);
  assert.equal(v.scores.total, 1);
  assert.equal(v.scores.cliOnly, 1);
  assert.equal(v.scores.reviewedRows, 1);
  assert.equal(v.scores.baseline.total, 2);
  assert.equal(compareWithBaseline(v).pair.total, 2);
  assert.equal(v.rows.find((r) => r.id === 'A1').review.verdict, 'FAIL');
});

// A link in the evidence folder is never served, so it is not listed either.
test('a link inside the evidence folder is not listed', async () => {
  const made = await fixtureRunFolder({ ...roots(), evidence: { 'A1-shot.png': 'own' } });
  const outside = join(tmp(), 'A1-elsewhere.png');
  writeFileSync(outside, 'zz');
  symlinkSync(outside, join(made.dir, 'evidence', 'A1-link.png'));
  assert.deepEqual(load(made).rows[0].evidence.map((e) => e.label), ['Screenshot 1']);
});

// The agent may pause while it writes a file: a file is listed, and served, only once it has not changed
// for 2 seconds (the operator's choice).
test('an evidence file changed in the last 2 seconds is not listed yet', async () => {
  const made = await fixtureRunFolder({ ...roots() });
  const file = join(made.dir, 'evidence', 'A1-shot.png');
  writeFileSync(file, 'half');
  assert.deepEqual(load(made).rows[0].evidence, []);
  const past = new Date(Date.now() - 3000);
  utimesSync(file, past, past);
  assert.deepEqual(load(made).rows[0].evidence.map((e) => e.label), ['Screenshot 1']);
});

// A file dated ahead of the clock is not being written now (a write sets its time to now), so it is listed.
test('an evidence file dated in the future is listed', async () => {
  const made = await fixtureRunFolder({ ...roots() });
  const file = join(made.dir, 'evidence', 'A1-shot.png');
  writeFileSync(file, 'whole');
  const ahead = new Date(Date.now() + 3600 * 1000);
  utimesSync(file, ahead, ahead);
  assert.deepEqual(load(made).rows[0].evidence.map((e) => e.label), ['Screenshot 1']);
});

// The feed is newest first; events in the same second keep their written order, so the last written is on top.
test('events in the same second keep the order they were written in', async () => {
  const made = await fixtureRunFolder({
    ...roots(),
    lines: [ev(1, { kind: 'say', text: 'one' }), ev(2, { kind: 'say', text: 'two' }), ev(2, { kind: 'say', text: 'three' }), ev(2, { kind: 'say', text: 'four' }), ev(3, { kind: 'say', text: 'five' })],
  });
  assert.deepEqual(load(made).feed.filter((e) => e.kind === 'say').map((e) => e.text), ['five', 'four', 'three', 'two', 'one']);
});

// Click proof: the browser tool's own log, by row.
const logBlock = (tool, args, result) => `### Tool call: ${tool}\n- Args\n\`\`\`json\n${JSON.stringify(args)}\n\`\`\`\n- Result\n\`\`\`json\n${JSON.stringify(result)}\n\`\`\`\n\n`;

test('a run with a browser log shows each row\'s clicks and the buttons not clicked', async () => {
  const made = await fixtureRunFolder(roots());
  writeFileSync(join(made.operatorDir, 'clicks.json'), JSON.stringify({ A1: ['Save as dataset', 'Delete'] }));
  mkdirSync(join(made.dir, 'browser', 'session-1'), { recursive: true });
  writeFileSync(join(made.dir, 'browser', 'session-1', 'session.md'),
    logBlock('browser_snapshot', { filename: 'A1-start.md' }, { page: '- Page URL: http://x/' })
    + logBlock('browser_click', { element: 'Save as dataset', target: 'e5' }, { code: "await page.getByRole('button', { name: 'Save as dataset' }).click();", page: '- Page URL: http://x/\n- Page Title: Query' }));
  const v = load(made);
  assert.equal(v.clickLog, true);
  const a1 = v.rows.find((r) => r.id === 'A1');
  assert.equal(a1.clicks.clicked, true);
  assert.deepEqual(a1.clicks.notClicked, ['Delete']);
  assert.equal(a1.clicks.calls[0].element, 'Save as dataset');
  assert.deepEqual(v.rows.find((r) => r.id === 'A2').clicks, { calls: [], clicked: false, notClicked: [] });
});

test('a run with no browser log says so once and flags no row', async () => {
  const made = await fixtureRunFolder(roots());
  const v = load(made);
  assert.equal(v.clickLog, false);
  assert.ok(v.rows.every((r) => r.clicks === null));
});

test('the runs list names a run of the local tester', async () => {
  const made = await fixtureRunFolder({ ...roots(), agent: 'codex' });
  const file = join(made.dir, 'run.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), agent: 'local' }));
  assert.equal(runSummary({ dir: made.dir, alive: () => false }).agent, 'local');
});
