import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { buildResults, readScores, whereRunIs, stoppedAt, setRowScore } from '../src/results.mjs';
import { parseChecklist } from '../src/checklist.mjs';
import { parseProgress } from '../src/progress.mjs';
import { mapLine } from '../src/events.mjs';
import { fakeModel } from './fixtures/fake-model.mjs';
import { tmp } from './helpers.mjs';

const mainPath = fileURLToPath(new URL('../tools/local-agent/main.mjs', import.meta.url));
const fakeMcp = fileURLToPath(new URL('./fixtures/fake-mcp.mjs', import.meta.url));
const smoke = readFileSync(new URL('../checklists/smoke/checklist.md', import.meta.url), 'utf8');
const withPreflight = `${smoke}\n## Before each run (preflight, not scored)\n\nCheck that the shell answers.\n`;
const sh = (command) => ({ call: { name: 'shell', args: { command } } });
const fin = (score, note = 'seen') => ({ call: { name: 'finish', args: { score, note } } });
const helpOff = { noEarlyGiveUp: false, repeatStop: false, proof: false };

function runFolder({ rows = ['A1', 'A2', 'A3'], checklist = smoke, scored = {} } = {}) {
  const dir = tmp();
  let md = buildResults(parseChecklist(checklist));
  for (const [id, score] of Object.entries(scored)) md = setRowScore(md, id, { score, via: 'shell', note: 'earlier' });
  writeFileSync(join(dir, 'checklist.md'), checklist);
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ timeLimits: { default: 3 }, run: {} }));
  writeFileSync(join(dir, 'results.md'), md);
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ state: 'running', agent: 'local', open: { attempt: 'A-1', section: 'A', rows } }));
  mkdirSync(join(dir, 'evidence'));
  return dir;
}

async function section(t, script, { rows = ['A1', 'A2', 'A3'], settings = {}, folder = {} } = {}) {
  const m = await fakeModel(script);
  t.after(() => m.close());
  const dir = runFolder({ rows, ...folder });
  const local = {
    url: m.url, keyFile: null, model: 'x', stage: 'a', thinkTokens: 0, rowMinutes: 60, maxSteps: 80, help: helpOff,
    mcpServers: {}, folders: [dir], guides: [], rootIds: ['A1'], rows, sectionNote: '', preflight: false, retryMs: 0, ...settings,
  };
  writeFileSync(join(dir, 'local-A.json'), JSON.stringify(local));
  const child = spawn(process.execPath, [mainPath], { env: { ...process.env, TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: join(dir, 'local-A.json') } });
  let out = '';
  let err = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  child.stdin.end('the section prompt');
  const code = await new Promise((done) => child.on('close', done));
  const md = readFileSync(join(dir, 'results.md'), 'utf8');
  const logText = existsSync(join(dir, 'progress.log')) ? readFileSync(join(dir, 'progress.log'), 'utf8') : '';
  return { code, out, err, dir, m, md, scores: readScores(md), log: parseProgress(logText), logText };
}

test('a section of three rows is scored, logged and has its evidence', async (t) => {
  const r = await section(t, [sh('date +%Y-%m-%d > evidence/A1-date.txt'), fin('PASS', 'the file holds the date'), sh('node --version'), fin('PASS', 'it printed a version'), fin('PASS', 'the file is there')]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(['A1', 'A2', 'A3'].map((id) => r.scores.get(id).score), ['PASS', 'PASS', 'PASS']);
  assert.equal(r.scores.get('A1').via, 'shell');
  assert.equal(r.scores.get('A1').note, 'the file holds the date');
  for (const id of ['A1', 'A2', 'A3']) {
    assert.ok(r.log.rows.get(id).startedAt && r.log.rows.get(id).endedAt, id);
    assert.ok(existsSync(join(r.dir, 'evidence', `${id}-steps.md`)), id);
  }
  assert.match(readFileSync(join(r.dir, 'evidence', 'A2-steps.md'), 'utf8'), /node --version[\s\S]*v\d+\./);
  assert.equal(whereRunIs(r.md)['Last row done'], 'A3');
  assert.equal(existsSync(join(r.dir, 'evidence', 'A1-date.txt')), true);
});

test('the printed lines are ones the page reads, and the first names the session', async (t) => {
  const r = await section(t, [sh('echo hi'), fin('PASS')], { rows: ['A1'] });
  const lines = r.out.trim().split('\n');
  assert.match(JSON.parse(lines[0]).thread_id, /^local-A-1-[a-z0-9]+$/);
  assert.deepEqual(lines.flatMap((l) => mapLine('codex', l)).filter((e) => e.kind === 'unknown'), []);
  assert.equal(JSON.parse(lines.at(-1)).type, 'turn.completed');
});

test('a whole checklist scored writes the total and RUN-END', async (t) => {
  // A2 fails, so A3 (which needs A2) is blocked: one PASS, one FAIL, one BLOCKED.
  const r = await section(t, [fin('PASS'), fin('FAIL', 'no version')]);
  assert.equal(r.log.runEnd, '0');
  assert.equal(whereRunIs(r.md)['Total score'], '0');
  assert.equal(whereRunIs(r.md)['PASS / FAIL / BUG / BLOCKED counts'], '1 / 1 / 0 / 1');
});

test('a section that leaves rows of the checklist unscored writes no RUN-END', async (t) => {
  const r = await section(t, [fin('PASS')], { rows: ['A1'] });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.log.runEnd, null);
});

test('a second start skips the rows that have a score', async (t) => {
  const r = await section(t, [fin('PASS', 'only A3')], { folder: { scored: { A1: 'PASS', A2: 'PASS' } } });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.m.requests.length, 1);
  assert.match(r.m.requests[0].messages[1].content, /Row A3/);
  assert.equal(r.scores.get('A1').note, 'earlier');
});

test('a row whose needed row did not pass is BLOCKED with no model call', async (t) => {
  const r = await section(t, [fin('PASS'), fin('FAIL', 'node is missing')]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.scores.get('A3').score, 'BLOCKED by A2 (node is missing)');
  assert.equal(r.m.requests.length, 2);
  assert.ok(r.log.rows.get('A3').endedAt);
});

test('a row blocked by a blocked row names the first cause', async (t) => {
  const r = await section(t, [fin('PASS')], { rows: ['A3'], folder: { scored: { A1: 'PASS', A2: 'BLOCKED by A9 (no docker)' } } });
  assert.equal(r.scores.get('A3').score, 'BLOCKED by A9 (no docker)');
});

test('NEEDS-STAGE-B is written as BLOCKED by stage A', async (t) => {
  const r = await section(t, [fin('PASS'), fin('NEEDS-STAGE-B', 'a picture of the screen')], { rows: ['A1', 'A2'] });
  assert.equal(r.scores.get('A2').score, 'BLOCKED by stage A (a picture of the screen)');
});

test('a root FAIL fills Stopped at and stops before the next row', async (t) => {
  const r = await section(t, [fin('FAIL', 'no shell')]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.scores.get('A1').score, 'FAIL: no shell');
  assert.match(stoppedAt(r.md), /^A1 FAIL: no shell/);
  assert.equal(r.scores.get('A2').score, '');
  assert.equal(r.m.requests.length, 1);
});

test('a model address that stops answering gives exit 3 and no score for the open row', async (t) => {
  const r = await section(t, [fin('PASS'), sh('echo hi'), { status: 503 }, { status: 503 }, { status: 503 }]);
  assert.equal(r.code, 3);
  assert.equal(r.scores.get('A1').score, 'PASS');
  assert.equal(r.scores.get('A2').score, '');
  assert.equal(r.log.rows.get('A2').endedAt, null);
  assert.match(r.err, /did not answer|answered 503/);
});

test('the preflight runs first, unscored, and its note lands in Where a run is', async (t) => {
  const r = await section(t, [sh('echo ok'), fin('PASS', 'the shell answers'), fin('PASS')], { rows: ['A1'], settings: { preflight: true }, folder: { checklist: withPreflight } });
  assert.equal(r.code, 0, r.err);
  assert.equal(whereRunIs(r.md).Preflight, 'the shell answers');
  assert.match(r.m.requests[0].messages[1].content, /Check that the shell answers\./);
  assert.match(r.m.requests[2].messages[1].content, /Row A1/);
  assert.equal(r.log.rows.has('A1'), true);
  assert.equal(r.logText.includes('preflight'), false);
});

test('a preflight that fails stops the run before any row', async (t) => {
  const r = await section(t, [fin('FAIL', 'the release is not published')], { rows: ['A1'], settings: { preflight: true }, folder: { checklist: withPreflight } });
  assert.equal(r.code, 0, r.err);
  assert.match(stoppedAt(r.md), /^preflight: the release is not published/);
  assert.equal(r.scores.get('A1').score, '');
});

test('a checklist with no preflight part skips the preflight', async (t) => {
  const m = await section(t, [fin('PASS')], { rows: ['A1'], settings: { preflight: true }, folder: { checklist: smoke } });
  assert.equal(m.m.requests.length, 1);
  assert.match(m.m.requests[0].messages[1].content, /Row A1/);
});

test('an MCP server that cannot start is left out and named', async (t) => {
  const r = await section(t, [fin('PASS')], { rows: ['A1'], settings: { mcpServers: { 'openldr-site': { command: '/nonexistent/openldr', args: ['mcp'] }, 'cu-browser': { command: process.execPath, args: [fakeMcp] } } } });
  assert.equal(r.code, 0, r.err);
  const names = r.m.requests[0].tools.map((d) => d.function.name);
  assert.ok(names.includes('open_page'));
  assert.equal(names.includes('openldr_run'), false);
  assert.match(r.out, /openldr-site did not start/);
});

test('a refusal to admit the row ends the section without a score', async (t) => {
  const m = await fakeModel([fin('PASS')]);
  t.after(() => m.close());
  const dir = runFolder({ rows: ['A1'] });
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ state: 'paused', agent: 'local', open: { attempt: 'A-1', section: 'A', rows: ['A1'] } }));
  writeFileSync(join(dir, 'local-A.json'), JSON.stringify({ url: m.url, model: 'x', help: helpOff, mcpServers: {}, folders: [dir], guides: [], rootIds: ['A1'], rows: ['A1'] }));
  const child = spawn(process.execPath, [mainPath], { env: { ...process.env, TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: join(dir, 'local-A.json') } });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stdin.end('');
  const code = await new Promise((done) => child.on('close', done));
  assert.equal(code, 0);
  assert.equal(m.requests.length, 0);
  assert.match(out, /run is paused/);
});

// From the first real run: Gemma installed OpenLDR on ports 80 and 443 in the run folder, because a row
// gives it only the row, and nothing checked what the row left behind.
test('the parts of the checklist that hold for every row go to the model with each row', async (t) => {
  const checklist = `${smoke}\n## How a run works\n\n- Every install uses --dir ~/cu-test/site and port 8081.\n\n## Something else\n\nNot for the model.\n`;
  const r = await section(t, [fin('PASS')], { rows: ['A1'], settings: { context: ['How a run works'] }, folder: { checklist } });
  assert.equal(r.code, 0, r.err);
  const system = r.m.requests[0].messages[0].content;
  assert.match(system, /What the checklist says about every run/);
  assert.match(system, /--dir ~\/cu-test\/site and port 8081/);
  assert.doesNotMatch(system, /Not for the model/);
});

function fakeDocker(dir, lists) {
  // Prints one list per call: "project<TAB>working dir" lines.
  const bin = join(dir, 'fake-docker.mjs');
  writeFileSync(join(dir, 'docker-calls.json'), JSON.stringify({ n: 0, lists }));
  writeFileSync(bin, `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const f = ${JSON.stringify(join(dir, 'docker-calls.json'))};
const s = JSON.parse(readFileSync(f, 'utf8'));
process.stdout.write((s.lists[Math.min(s.n, s.lists.length - 1)] ?? []).join('\\n') + '\\n');
s.n += 1; writeFileSync(f, JSON.stringify(s));
`, { mode: 0o755 });
  return bin;
}

test('a row that starts containers outside the run folders is a FAIL and stops the run', async (t) => {
  const d = tmp();
  const bin = fakeDocker(d, [['dev\t/home/u/dev'], ['dev\t/home/u/dev', 'openldr-1\t/home/u/elsewhere/openldr']]);
  const r = await section(t, [sh('echo installed'), fin('PASS', 'the installer finished')], { rows: ['A2', 'A3'], settings: { dockerBin: bin, rootIds: [] }, folder: { scored: { A1: 'PASS' } } });
  assert.equal(r.code, 0, r.err);
  assert.match(r.scores.get('A2').score, /^FAIL: the row started containers outside the folders of this run \(openldr-1 in \/home\/u\/elsewhere\/openldr\)/);
  assert.ok(!r.scores.get('A3')?.score, 'A3 was not tried');
  assert.match(stoppedAt(r.md), /A2 .*outside the folders of this run/);
  assert.match(readFileSync(join(r.dir, 'evidence', 'A2-steps.md'), 'utf8'), /the installer finished/);
});

test('containers inside the run folders, or there before the run, are fine', async (t) => {
  const d = tmp();
  const dirOf = (r) => r;
  const m = await fakeModel([sh('echo ok'), fin('PASS')]);
  t.after(() => m.close());
  const dir = runFolder({ rows: ['A2'], scored: { A1: 'PASS' } });
  const bin = fakeDocker(d, [['dev\t/home/u/dev'], ['dev\t/home/u/dev', `site-1\t${join(dir, 'evidence', 'site')}`]]);
  writeFileSync(join(dir, 'local-A.json'), JSON.stringify({ url: m.url, keyFile: null, model: 'x', help: helpOff, mcpServers: {}, folders: [join(dir, 'evidence')], guides: [], rootIds: [], rows: ['A2'], retryMs: 0, dockerBin: bin }));
  const child = spawn(process.execPath, [mainPath], { env: { ...process.env, TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: join(dir, 'local-A.json') } });
  child.stdin.end('x');
  const code = await new Promise((done) => child.on('close', done));
  assert.equal(code, 0);
  assert.equal(readScores(readFileSync(join(dir, 'results.md'), 'utf8')).get('A2').score, 'PASS');
  void dirOf;
});

test('a part named in context may come from the brief, which a row alone does not show', async (t) => {
  const m = await fakeModel([fin('PASS')]);
  t.after(() => m.close());
  const dir = runFolder({ rows: ['A1'] });
  writeFileSync(join(dir, 'brief.md'), '# Brief\n\n## 4. Tools\n\nFor the site, use ~/cu-test/site/openldr.\n\n## 5. Other\n\nNot named.\n');
  writeFileSync(join(dir, 'local-A.json'), JSON.stringify({ url: m.url, keyFile: null, model: 'x', help: helpOff, mcpServers: {}, folders: [join(dir, 'evidence')], guides: [], rootIds: [], rows: ['A1'], retryMs: 0, context: ['4. Tools'] }));
  const child = spawn(process.execPath, [mainPath], { env: { ...process.env, TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: join(dir, 'local-A.json') } });
  child.stdin.end('x');
  await new Promise((done) => child.on('close', done));
  const system = m.requests[0].messages[0].content;
  assert.match(system, /use ~\/cu-test\/site\/openldr/);
  assert.doesNotMatch(system, /Not named/);
  assert.match(system, /search_commands is your openldr_search/);
});

test('stage b tells the model about pictures and takes NEEDS-STAGE-B out of the rules', async (t) => {
  const systems = {};
  for (const stage of ['a', 'b']) {
    const m = await fakeModel([fin('PASS')]);
    t.after(() => m.close());
    const dir = runFolder({ rows: ['A1'] });
    writeFileSync(join(dir, 'local-A.json'), JSON.stringify({ url: m.url, keyFile: null, model: 'x', help: helpOff, mcpServers: {}, folders: [join(dir, 'evidence')], guides: [], rootIds: [], rows: ['A1'], retryMs: 0, stage }));
    const child = spawn(process.execPath, [mainPath], { env: { ...process.env, TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: join(dir, 'local-A.json') } });
    child.stdin.end('x');
    await new Promise((done) => child.on('close', done));
    systems[stage] = m.requests[0].messages[0].content;
    const finish = m.requests[0].tools.find((d) => d.function.name === 'finish').function;
    assert.equal(finish.parameters.properties.score.enum.includes('NEEDS-STAGE-B'), stage === 'a', stage);
  }
  assert.match(systems.a, /NEEDS-STAGE-B/);
  assert.doesNotMatch(systems.a, /see_page/);
  assert.doesNotMatch(systems.b, /NEEDS-STAGE-B/);
  assert.match(systems.b, /see_page/);
});

test("a row's own lines of the fixtures list go to the model with the row", async (t) => {
  const m = await fakeModel([fin('PASS')]);
  t.after(() => m.close());
  const dir = runFolder({ rows: ['A1'] });
  const checkout = join(dir, 'checkout');
  mkdirSync(join(checkout, 'docs', 'testing', 'fixtures'), { recursive: true });
  writeFileSync(join(checkout, 'docs', 'testing', 'fixtures', 'README.md'), [
    '# Fixtures', '', '| Row | File | What |', '| --- | --- | --- |',
    '| A1 | `examples/a.csv` | Three rows for A1. |',
    '| A2 | `examples/b.csv` | Not this row. |',
    '| A10 | `examples/c.csv` | Not this row either. |', '',
  ].join('\n'));
  writeFileSync(join(dir, 'local-A.json'), JSON.stringify({ url: m.url, keyFile: null, model: 'x', help: helpOff, mcpServers: {}, folders: [join(dir, 'evidence')], guides: [], rootIds: [], rows: ['A1'], checkout }));
  const child = spawn(process.execPath, [mainPath], { env: { ...process.env, TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: join(dir, 'local-A.json') } });
  child.stdin.end('x');
  await new Promise((done) => child.on('close', done));
  const first = m.requests[0].messages[1].content;
  assert.match(first, /Files for this row, from docs\/testing\/fixtures\/README\.md \(paths are inside the checkout, /);
  assert.match(first, /\| A1 \| `examples\/a\.csv` \| Three rows for A1\. \|/);
  assert.doesNotMatch(first, /Not this row/);
});

test('facts from the settings go to the model with the rules', async (t) => {
  const m = await fakeModel([fin('PASS')]);
  t.after(() => m.close());
  const dir = runFolder({ rows: ['A1'] });
  writeFileSync(join(dir, 'local-A.json'), JSON.stringify({ url: m.url, keyFile: null, model: 'x', help: helpOff, mcpServers: {}, folders: [join(dir, 'evidence')], guides: [], rootIds: [], rows: ['A1'], facts: ['Studio is at https://localhost:8444/studio/.'] }));
  const child = spawn(process.execPath, [mainPath], { env: { ...process.env, TI_RUN: dir, TI_ATTEMPT: 'A-1', TI_LOCAL: join(dir, 'local-A.json') } });
  child.stdin.end('x');
  await new Promise((done) => child.on('close', done));
  assert.match(m.requests[0].messages[0].content, /Facts about this computer:\n- Studio is at https:\/\/localhost:8444\/studio\/\./);
});

test('a steps file says the row\'s model calls, tokens and time', async () => {
  const { stepsFile } = await import('../tools/local-agent/main.mjs');
  const text = stepsFile('A1', { score: 'PASS', note: 'n', steps: [], counts: { steps: 4, tokensIn: 12000, tokensOut: 900, modelMs: 61000, rowMs: 75000 } });
  assert.match(text, /^Model: 4 calls, 12000 tokens in, 900 tokens out, 61 s in the model, 75 s for the row\.$/m);
});
