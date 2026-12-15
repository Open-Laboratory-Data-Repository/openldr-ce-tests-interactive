import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as main from '../tools/local-agent/main.mjs';
import { loadChecklistFolder, parseChecklist } from '../src/checklist.mjs';
import { buildResults, readScores, whereRunIs } from '../src/results.mjs';
import { localSettings } from '../src/streams/local.mjs';
import { startMcp } from '../tools/local-agent/mcp.mjs';
import { createScreen } from '../tools/local-agent/screen.mjs';
import { runTool, toolDefs } from '../tools/local-agent/tools.mjs';
import { tmp } from './helpers.mjs';

function context(call, extra = {}) {
  return { rowId: 'A1', servers: { 'openldr-site': { call } }, ...extra };
}

const command = { name: 'openldr_run', args: { path: 'project list' } };
const response = (structuredContent, { isError = false, parts = [JSON.stringify(structuredContent)] } = {}) => ({
  structuredContent, error: isError, text: parts.join('\n'), textParts: parts,
});

test('the stdio client preserves structured content and separate text blocks', async (t) => {
  const server = await startMcp({
    command: process.execPath,
    args: ['--input-type=module', '-e', `
import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === 'initialize' ? {} : {
    structuredContent: { exitCode: 2, stdout: '', stderr: 'denied', truncated: false },
    content: [{ type: 'text', text: 'first' }, { type: 'text', text: 'second' }],
    isError: true,
  };
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
}
`],
  });
  t.after(() => server.close());
  const out = await server.call('run_command');
  assert.deepEqual(out.structuredContent, { exitCode: 2, stdout: '', stderr: 'denied', truncated: false });
  assert.deepEqual(out.textParts, ['first', 'second']);
  assert.equal(out.text, 'first\nsecond');
  assert.equal(out.error, true);
});

test('structured run output reports both streams and the exit code once', async () => {
  const data = { exitCode: 3, stdout: 'partial result\n', stderr: 'permission denied\n', truncated: true };
  const r = await runTool(command, context(async () => response(data)));
  assert.equal(r.exitCode, 3);
  assert.equal(r.error, true);
  assert.equal(r.refused, false);
  assert.match(r.text, /\[exit code 3\]/);
  assert.match(r.text, /truncated/i);
  assert.equal(r.full.match(/partial result/g)?.length, 1);
  assert.equal(r.full.match(/permission denied/g)?.length, 1);
});

test('run reads a legacy JSON exit code or uses unchanged plain text', async () => {
  const data = { exitCode: 7, stdout: '', stderr: 'missing resource', truncated: false };
  const legacy = await runTool(command, context(async () => ({ text: JSON.stringify(data), error: false })));
  assert.equal(legacy.exitCode, 7);
  assert.equal(legacy.error, true);
  assert.match(legacy.text, /missing resource/);
  const plain = await runTool(command, context(async () => ({ text: 'project list is empty', error: false })));
  assert.equal(plain.text, 'project list is empty');
  assert.equal(plain.exitCode, undefined);
  assert.equal(plain.error, false);
});

test('structured refusal has no exit code and reports the reason once', async () => {
  const refusal = 'Confirmation is required.';
  const r = await runTool(command, context(async () => response({ refused: refusal }, { isError: true, parts: [refusal] })));
  assert.equal(r.text, refusal);
  assert.equal(r.exitCode, undefined);
  assert.equal(r.error, true);
  assert.equal(r.refused, true);
});

test('temporary credential handling uses structured stdout only on success', async () => {
  const notes = [];
  const journal = { add: (...entry) => notes.push(entry) };
  const data = { exitCode: 0, stdout: 'created demo (test)\ntemporary password: fixture-value\n', stderr: '', truncated: false };
  for (const exitCode of [1, 0]) {
    const dataWithExit = { ...data, exitCode };
    await runTool(command, context(async () => response(dataWithExit, { parts: [] }), { journal }));
  }
  assert.equal(notes.length, 1);
  assert.match(notes[0][0], /the account "demo"/);
  assert.deepEqual(notes[0][1], { keep: true });
});

test('stale sign-in from structured stderr reconnects exactly once', async () => {
  const stale = 'This AI connection still holds the sign-in from when it started, and OpenLDR no longer takes it. Restart your AI app.';
  let calls = 0;
  let reconnects = 0;
  const ctx = context(async () => {
    calls += 1;
    return calls === 1
      ? response({ exitCode: 1, stdout: '', stderr: stale, truncated: false }, { parts: [] })
      : response({ exitCode: 0, stdout: 'project-a', stderr: '', truncated: false });
  });
  ctx.servers['openldr-site'].restart = async () => { reconnects += 1; };
  const r = await runTool(command, ctx);
  assert.equal(calls, 2);
  assert.equal(reconnects, 1);
  assert.equal(r.error, false);
  assert.match(r.text, /reconnected[\s\S]*project-a/);
});

test('a command that prints stale-sign-in wording to stdout is never retried', async () => {
  const stale = 'This AI connection still holds the sign-in from when it started, and OpenLDR no longer takes it.';
  for (const exitCode of [0, 2]) {
    const ctx = context(async () => response({ exitCode, stdout: stale, stderr: '', truncated: false }));
    let reconnects = 0;
    ctx.servers['openldr-site'].restart = async () => { reconnects += 1; };
    const r = await runTool(command, ctx);
    assert.equal(reconnects, 0);
    assert.equal(r.error, exitCode !== 0);
  }
});

test('search makes complete metadata and guidance visible without duplicating text blocks', async () => {
  const row = { path: 'project list', description: 'List projects', kind: 'app', destructive: false };
  const full = { ...row, arguments: [], options: [{ flags: '--archived', description: 'Include archived projects' }], capability: 'project:read', alsoRequires: [] };
  const hint = 'Add words to narrow the search.';
  const ctx = context(async () => response({ matches: [row], bestMatch: full }, { parts: [JSON.stringify([row]), hint, JSON.stringify(full)] }));
  const r = await runTool({ name: 'openldr_search', args: { query: 'project' } }, ctx);
  assert.match(r.text, /full details for project list/i);
  assert.equal(r.text.match(/Include archived projects/g)?.length, 1);
  assert.equal(r.text.match(/Add words to narrow the search/g)?.length, 1);
});

test('finish advertises literal evidence for PASS without requiring it for other scores', () => {
  const { properties, required } = toolDefs().find((d) => d.function.name === 'finish').function.parameters;
  assert.deepEqual(properties.evidence.items.required, ['ref', 'observation']);
  assert.match(properties.evidence.description, /PASS/);
  assert.match(properties.evidence.items.properties.observation.description, /verbatim/i);
  assert.ok(!required.includes('evidence'));
});

test('a text-only screen tool describes OCR and gives no unusable picture instruction', async () => {
  const dir = tmp();
  const kit = fileURLToPath(new URL('./fixtures/fake-vscreen.mjs', import.meta.url));
  const screen = createScreen({ kit, tesseract: join(dir, 'missing'), cwd: dir, env: { FAKE_VSCREEN_LOG: join(dir, 'calls.log') }, pictures: false });
  const defs = toolDefs({ stage: 'b', pictures: false, screen: true });
  const description = defs.find((d) => d.function.name === 'screen_look').function.description;
  const r = await runTool({ name: 'screen_look' }, { stage: 'b', pictures: false, screen });
  assert.doesNotMatch(description, /picture/);
  assert.equal(r.picture, undefined);
  assert.equal(r.error, true);
  assert.doesNotMatch(r.text, /Use the picture/);
  assert.match(r.text, /text-only/);
});

test('a browser action reports removal when a duplicate visible item disappears', async () => {
  const page = (rows) => ['- Page URL: https://localhost:8444/', '- Page Snapshot:', '```yaml', ...rows, '```'].join('\n');
  const row = (ref) => `- row "blue shirt" [ref=${ref}]`;
  const browser = { call: async (tool) => ({ text: tool === 'browser_snapshot' ? page(['- button "remove" [ref=e1]', row('e2')]) : 'Clicked.', error: false }) };
  const r = await runTool({ name: 'click', args: { ref: 'e1' } }, {
    servers: { 'cu-browser': browser },
    state: { lastPage: page(['- button "remove" [ref=e1]', row('e2'), row('e3')]) },
  });
  assert.match(r.text, /The page changed/);
  assert.doesNotMatch(r.text, /Nothing on the page changed/);
  assert.match(r.full, /\[ref=e2\]/);
});

test('guide search includes an adjacent paragraph and a whole fenced command example', async () => {
  const dir = tmp();
  const guide = join(dir, 'install.md');
  writeFileSync(guide, '# Install\n\n## Setup\nChoose the installation port.\n\n```sh\nopenldr setup --port 8080\n\n# Continue with the example\nopenldr setup --check\n```\n\n## Other\nSkip this.\n');
  const r = await runTool({ name: 'read_guide', args: { name: 'install.md', find: 'port' } }, { guides: [dir] });
  assert.match(r.text, /## Setup\n\nChoose the installation port\./);
  assert.match(r.text, /```sh\nopenldr setup --port 8080\n\n# Continue with the example\nopenldr setup --check\n```/);
  assert.doesNotMatch(r.text, /Skip this/);
});

test('stage B rules describe only the capabilities available in the run', () => {
  const text = main.stageBRules({ browser: true, secondBrowser: false, screen: true, pictures: false });
  assert.doesNotMatch(text, /call see_page/i);
  assert.doesNotMatch(text, /add "browser": "2"/i);
  assert.match(text, /text-only[\s\S]*appearance/i);
  assert.match(text, /FAIL/);
  assert.match(text, /screen_look/);
  const visual = main.stageBRules({ browser: true, secondBrowser: true, screen: true, pictures: true });
  assert.match(visual, /call see_page/);
  assert.match(visual, /add "browser": "2"/);
});

test('CLI and browser instructions retain explicit method and evidence requirements', () => {
  const rules = readFileSync(new URL('../tools/local-agent/rules.md', import.meta.url), 'utf8');
  assert.match(rules, /openldr_search[\s\S]*arguments and options/);
  assert.match(rules, /CLI first/);
  assert.match(rules, /step names a page or method/i);
  const brief = readFileSync(new URL('../checklists/openldr-ce/brief.md', import.meta.url), 'utf8');
  assert.match(brief, /browser_fill_form[\s\S]*independent fields[\s\S]*submit separately/);
  assert.match(brief, /reuse.*snapshot/i);
  assert.match(brief, /<row>-start\.md/);
  assert.match(brief, /required screenshots/);
  assert.match(brief, /verify[\s\S]*file upload/i);
  assert.doesNotMatch(main.partText(brief, '5. How you act'), /browser_fill_form/);
});

test('the local settings pin explicit appearance rows for each section', () => {
  const dir = fileURLToPath(new URL('../checklists/openldr-ce', import.meta.url));
  const { settings } = loadChecklistFolder(dir);
  const run = localSettings({ a: { ...settings.run.agents.local, pictures: false }, dir, values: {}, todo: ['T1', 'T2'] });
  assert.equal(run.pictures, false);
  assert.ok(run.requiresPicture.includes('T1'));
  assert.ok(run.requiresPicture.includes('T2'));
  assert.ok(!run.requiresPicture.includes('A1'));
});

test('picture-disabled rows are blocked without a model call and dependencies retain their cause', async () => {
  const dir = tmp();
  const file = (name) => join(dir, name);
  const checklist = readFileSync(new URL('../checklists/smoke/checklist.md', import.meta.url), 'utf8');
  writeFileSync(file('checklist.md'), checklist);
  writeFileSync(file('settings.json'), '{}');
  writeFileSync(file('results.md'), buildResults(parseChecklist(checklist)));
  writeFileSync(file('run.json'), JSON.stringify({ state: 'running', agent: 'local', open: { attempt: 'A-1', section: 'A', rows: ['A1', 'A2', 'A3'] } }));
  writeFileSync(file('local-A.json'), JSON.stringify({
    url: 'fixture-without-a-model', model: 'fixture', stage: 'b', pictures: false, requiresPicture: ['A1', 'A2', 'A3'],
    rows: ['A1', 'A2', 'A3'], folders: [dir], retryMs: 0, dockerBin: file('missing-docker'),
  }));
  const warnings = [];
  const code = await main.main({ env: { TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: file('local-A.json') }, write() {}, warn: (warning) => warnings.push(warning) });
  assert.equal(code, 0, warnings.join('\n'));
  const md = readFileSync(file('results.md'), 'utf8');
  const scores = readScores(md);
  assert.equal(scores.get('A1').score, 'BLOCKED by vision (requires review)');
  assert.match(scores.get('A1').note, /requires a picture/i);
  assert.equal(scores.get('A3').score, scores.get('A1').score);
  assert.match(scores.get('A3').note, /a row it needs did not pass/);
  assert.equal(whereRunIs(md)['Last row done'], 'A3');
  assert.match(readFileSync(file('progress.log'), 'utf8'), /START A1[\s\S]*END A1 BLOCKED by vision/);
});
