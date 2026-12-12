// The section loop, with a scripted fake agent. Ports the kit's run-all tests (openldr_ce cc5160760,
// docs/testing/cli-run/runner.test.mjs) and adds the checks the kit could not make while a try runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, appendFileSync, mkdirSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { createRunFolder, readRun, writeRun } from '../src/run-folder.mjs';
import { setStoppedAt, stoppedAt } from '../src/results.mjs';
import { runChecklist } from '../src/runner.mjs';
import { tmp } from './helpers.mjs';
import { appendRequest, readControl, writeApplied, writeMark } from '../src/control.mjs';
import { admit } from '../src/admit.mjs';
import { startTime } from '../src/owner.mjs';

const CHECKLIST = `# Mini

## A. Root

| ID | Step | Pass when | Needs | Claude |
|----|------|-----------|-------|--------|
| A1 | **root** Do a. | a | | PASS |
| A2 | Do b. | b | A1 | PASS |

## B. Next

| ID | Step | Pass when | Needs | Claude |
|----|------|-----------|-------|--------|
| B1 | Do c. | c | A1 | PASS |
| B2 | Do d. | d | B1 | PASS |
`;

function makeRun({ environment, agent = 'claude' } = {}) {
  const src = tmp();
  writeFileSync(join(src, 'checklist.md'), CHECKLIST);
  const run = {
    agents: { claude: { model: 'claude-sonnet-5-5' }, codex: { model: 'gpt-6.2-sol', bin: 'codex' }, local: { model: 'x', url: 'http://127.0.0.1:1/v1/chat/completions', guides: ['{{CHECKOUT}}/docs'] } },
    addDirs: [], allowedTools: ['Bash', 'Read'], mcpServers: {},
    notes: { start: { A: 'Start note for A.' }, resume: 'Resume note: begin at {{FIRST}}.', resumeExtra: {} },
    secretCommands: ['auth setup-code'],
  };
  if (environment) run.environment = environment;
  writeFileSync(join(src, 'settings.json'), JSON.stringify({
    name: 'Mini', timeLimits: { default: 15, B2: 30 }, evidence: 'open', heldRows: [], baseline: { column: 'Claude', label: 'x' }, run,
  }));
  writeFileSync(join(src, 'brief.md'), 'Brief for {{RUN}}: ask {{ADMIT}} first.\n');
  writeFileSync(join(src, 'section-prompt.md'), 'Model {{MODEL}}. Results {{RESULTS}}.\nSection {{SECTION}}. Rows: {{ROWS_TO_DO}}.\n\n{{SECTION_NOTE}}\n\n{{ROWS}}\n');
  const root = tmp();
  const { dir } = createRunFolder({ folder: loadChecklistFolder(src), agent, model: { codex: 'gpt-6.2-sol', local: 'x' }[agent] ?? 'claude-sonnet-5-5', runsRoot: join(root, 'runs'), operatorRoot: join(root, 'operator') });
  return dir;
}

const stamp = '2026-12-08T10:00:00';
function helpers(dir, attempt) {
  const results = join(dir, 'results.md');
  const edit = (f) => writeFileSync(results, f(readFileSync(results, 'utf8')));
  return {
    score: (id, s) => edit((md) => md.replace(new RegExp(`^\\| ${id} \\|.*$`, 'm'), `| ${id} | | ${s} | CLI | note |`)),
    breakRow: (id) => edit((md) => md.replace(new RegExp(`^\\| ${id} \\|.*\\n`, 'm'), '')),
    unfinish: (id) => edit((md) => md.replace(new RegExp(`^(\\| ${id} \\|.*?) \\|$`, 'm'), '$1')),
    stoppedAt: (text) => edit((md) => setStoppedAt(md, text)),
    log: (line) => appendFileSync(join(dir, 'progress.log'), `${stamp} ${line}\n`),
    refuse: (row, reason) => {
      mkdirSync(join(dir, 'admits'), { recursive: true });
      appendFileSync(join(dir, 'admits', `${attempt}.jsonl`), `${JSON.stringify({ row, ok: false, reason, t: stamp })}\n`);
    },
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

// scripts[i] runs as the i-th try. It may hang on ctx.stopped, which the runner's stop releases.
function fakeAgent(scripts = []) {
  const calls = [];
  const sent = [];
  const start = (opts) => {
    const i = calls.length;
    calls.push(opts);
    sent.push([]);
    let stopReason = null;
    let release;
    let inputOpen = Boolean(opts.keepInput);
    const stopped = new Promise((r) => { release = r; });
    const dir = opts.env.TI_RUN;
    const attempt = opts.env.TI_ATTEMPT;
    const ctx = {
      opts, attempt, stopped, sent: sent[i], ...helpers(dir, attempt),
      session: (id) => opts.onJson(opts.args.includes('--json') ? { type: 'thread.started', thread_id: id } : { type: 'system', subtype: 'init', session_id: id }),
      result: () => opts.onJson({ type: 'result', subtype: 'success', result: 'done' }),
      request: (kind, row, text, at = attempt) => appendRequest(dir, { kind, attempt: at, row, ...(text ? { text } : {}) }, { who: 'test' }),
      admit: (row) => admit({ runDir: dir, attempt, row, kitBusy: () => null }),
      until: async (ok, ms = 5000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } },
      inputOpen: () => inputOpen,
    };
    const done = (async () => {
      const out = await (scripts[i] ?? (async () => {}))(ctx);
      if (stopReason) return { code: null, signal: 'SIGTERM', timedOut: false, stopped: stopReason, survivors: out?.survivors ?? [] };
      return { code: 0, signal: null, timedOut: false, stopped: null, survivors: [], ...out };
    })();
    return {
      pid: 99999, pgid: 99999, done, stop: (r) => { if (!stopReason) { stopReason = r; release(); } },
      send: async (t) => { if (!inputOpen) return 'failed'; sent[i].push(t); return 'written'; },
      endInput: () => { inputOpen = false; },
    };
  };
  return { start, calls, sent };
}

const go = (dir, agent, extra = {}) => runChecklist({ dir, agent: 'claude', home: '/agent-home', startAgent: agent.start, pollMs: 10, base: { PATH: '/usr/bin' }, ...extra });
const runnerText = (dir) => readFileSync(join(dir, 'runner.txt'), 'utf8');
const events = (dir) => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const passAll = (ids) => async (c) => { for (const id of ids) { c.log(`START ${id}`); c.score(id, 'PASS'); c.log(`END ${id} PASS`); } };

test('a run that scores every row finishes with code 0', async () => {
  const dir = makeRun();
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 2);
  const run = readRun(dir);
  assert.equal(run.state, 'finished');
  assert.equal(run.sections.A.tries, 1);
  assert.deepEqual(run.sections.A.complete, ['A1', 'A2']);
  assert.match(runnerText(dir), /section A try 1 start: A1, A2\n/);
  assert.match(runnerText(dir), /section A try 1 end, exit 0\n/);
  assert.match(runnerText(dir), /run finished\n/);
  const first = a.calls[0];
  assert.equal(first.env.TI_RUN, dir);
  assert.equal(first.env.TI_ATTEMPT, 'A-1');
  assert.equal(first.env.CLAUDE_CONFIG_DIR, '/agent-home');
  assert.ok(first.args.includes('--mcp-config'));
  assert.equal(readFileSync(join(dir, 'attempts', 'A'), 'utf8').trim().split('\n').length, 1);
  assert.ok(events(dir).some((e) => e.kind === 'verdict' && e.row === 'A1' && e.score === 'PASS'));
  assert.ok(events(dir).some((e) => e.kind === 'log' && e.line.endsWith('START A1')));
});

test('the limit is the sum of the open rows\' limits', async () => {
  const dir = makeRun();
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  await go(dir, a);
  assert.equal(a.calls[0].limitMs, 30 * 60000);
  assert.equal(a.calls[1].limitMs, 45 * 60000);
});

test('the prompt is built from the run folder\'s pinned copy, with the start note on the first try', async () => {
  const dir = makeRun();
  writeFileSync(join(dir, 'section-prompt.md'), `PINNED ${readFileSync(join(dir, 'section-prompt.md'), 'utf8')}`);
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  await go(dir, a);
  const input = JSON.parse(a.calls[0].input).message.content[0].text;
  assert.match(input, /^PINNED Model claude-sonnet-5-5\./);
  assert.match(input, /Rows: A1, A2\./);
  assert.match(input, /Start note for A\./);
  assert.doesNotMatch(input, /Claude \|/);
});

test('a try that ends mid-row gets the resume note, and the attempt count goes up by one', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => { c.log('START A1'); },
    passAll(['A1', 'A2']),
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls[1].env.TI_ATTEMPT, 'A-2');
  const second = JSON.parse(a.calls[1].input).message.content[0].text;
  assert.match(second, /Resume note: begin at A1\./);
  assert.doesNotMatch(second, /Start note/);
  assert.equal(readRun(dir).sections.A.tries, 2);
  assert.equal(readFileSync(join(dir, 'attempts', 'A'), 'utf8').trim().split('\n').length, 2);
});

test('an END line without a score leaves the row to do', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.log('START A1'); c.log('END A1 PASS'); }, passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  await go(dir, a);
  assert.match(JSON.parse(a.calls[1].input).message.content[0].text, /Rows: A1, A2\./);
});

test('a score then an END line, and an END line then a score, both complete the row', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); c.score('A1', 'PASS'); await c.wait(40); c.log('END A1 PASS');
      c.log('START A2'); c.log('END A2 PASS'); await c.wait(40); c.score('A2', 'PASS');
    },
    passAll(['B1', 'B2']),
  ]);
  await go(dir, a);
  assert.deepEqual(readRun(dir).sections.A.complete, ['A1', 'A2']);
});

test('a score with no END at the end of a try is kept, with a system event', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.log('START A1'); c.score('A1', 'PASS'); c.log('START A2'); c.score('A2', 'PASS'); c.log('END A2 PASS'); }, passAll(['B1', 'B2'])]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 2);
  assert.ok(events(dir).some((e) => e.kind === 'system' && e.text === 'A1 scored without an END line'));
  assert.deepEqual(readRun(dir).sections.A.complete, ['A2']);
});

test('a root FAIL while the agent keeps running stops it at once with code 3', async () => {
  const dir = makeRun();
  let stoppedAt = null;
  const a = fakeAgent([async (c) => { c.log('START A1'); c.score('A1', 'FAIL: no install'); await c.stopped; stoppedAt = Date.now(); }]);
  const r = await go(dir, a);
  assert.equal(r.code, 3);
  assert.ok(stoppedAt);
  assert.match(r.reason, /root row A1/);
  assert.match(runnerText(dir), /stopped: root row A1/);
  const run = readRun(dir);
  assert.equal(run.state, 'stopped');
  assert.equal(run.resumable, false);
});

test('a root BUG stops it the same way, and no later section runs', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.score('A1', 'BUG: crash'); await c.stopped; }]);
  const r = await go(dir, a);
  assert.equal(r.code, 3);
  assert.equal(a.calls.length, 1);
});

test('a run stops before any section when a root row already failed', async () => {
  const dir = makeRun();
  helpers(dir).score('A1', 'FAIL: x');
  const a = fakeAgent();
  const r = await go(dir, a);
  assert.equal(r.code, 3);
  assert.equal(a.calls.length, 0);
});

test('Stopped at stops with code 4, and its text stays out of the runner lines', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.stoppedAt('preflight: no v0.1.22'); await c.stopped; }]);
  const r = await go(dir, a);
  assert.equal(r.code, 4);
  assert.match(runnerText(dir), /stopped: the tester wrote "Stopped at" in .*results\.md; read the reason there/);
  assert.doesNotMatch(runnerText(dir), /no v0\.1\.22/);
  assert.doesNotMatch(readFileSync(join(dir, 'events.jsonl'), 'utf8'), /no v0\.1\.22/);
});

test('a results line removed outside the try\'s rows is put back from the last good copy, and the run goes on', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => { c.breakRow('B1'); await c.wait(80); await passAll(['A1', 'A2'])(c); },
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.match(runnerText(dir), /results\.md had lost the lines of B1; they were put back from the last good copy/);
  assert.ok(readdirSync(dir).some((f) => /^results\.broken-\d+\.md$/.test(f)));
});

test('every line replaced by one bad edit, as the 2026-12-11 sed did, loses no score and the run goes on', async () => {
  const dir = makeRun();
  const results = join(dir, 'results.md');
  const a = fakeAgent([
    passAll(['A1', 'A2']),
    async (c) => {
      writeFileSync(results, readFileSync(results, 'utf8').split('\n').map(() => '| Last row done | B1 |').join('\n'));
      await c.wait(80);
      await passAll(['B1', 'B2'])(c);
    },
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  const md = readFileSync(results, 'utf8');
  for (const id of ['A1', 'A2', 'B1', 'B2']) assert.match(md, new RegExp(`^\\| ${id} \\| \\| PASS \\|`, 'm'));
});

test('a broken line in the try\'s own rows does not stop the run while the agent fixes it', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); c.score('A1', 'PASS'); c.unfinish('A1'); c.log('END A1 PASS');
      await c.wait(60);
      c.refuse('A2', 'the results are broken: A1: line not finished');
      await c.wait(60);
      c.score('A1', 'PASS');
      await passAll(['A2'])(c);
    },
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 2);
  assert.equal(readRun(dir).sections.A.tries, 1);
});

test('a third broken-results refusal in one try ends that try, not the run', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => { for (let i = 0; i < 3; i += 1) c.refuse('A2', 'the results are broken: A1: line not finished'); await c.stopped; },
    passAll(['A1', 'A2']),
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 3);
  assert.equal(readRun(dir).sections.A.tries, 2);
});

test('a broken line in the try\'s own rows left at the end of the try gets a repair try in the same session', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => { c.session(SESS); await passAll(['A1', 'A2'])(c); c.unfinish('A2'); },
    async (c) => { c.score('A2', 'PASS'); },
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 3);
  const second = a.calls[1];
  assert.deepEqual(second.args.slice(second.args.indexOf('--resume'), second.args.indexOf('--resume') + 2), ['--resume', SESS]);
  const text = JSON.parse(second.input).message.content[0].text;
  assert.match(text, /Rows: none; only fix the results lines named below\./);
  assert.match(text, /Then stop: there are no rows to score/);
  assert.match(text, /The results file has problems in rows you scored: A2: line not finished\./);
  assert.equal(readRun(dir).sections.A.tries, 2);
  assert.match(runnerText(dir), /section A try 2 start: A2\n/);
});

test('a broken row in the last section that the operator skipped gets no repair try and stops with code 1', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    passAll(['A1', 'A2']),
    async (c) => {
      c.session(SESS); await passAll(['B1', 'B2'])(c); c.unfinish('B2');
      writeMark(dir, { row: 'B2', attempt: c.attempt, kind: 'skip', requestId: 'r-skip', at: stamp });
    },
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 1);
  assert.equal(a.calls.length, 2);
  assert.match(runnerText(dir), /stopped: results file problems: B2: line not finished/);
});

test('a repair try that leaves the line broken stops with code 1 and names the problem', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => { c.session(SESS); await passAll(['A1', 'A2'])(c); c.unfinish('A2'); },
    async () => {},
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 1);
  assert.equal(a.calls.length, 2);
  assert.match(runnerText(dir), /stopped: results file problems: A2: line not finished/);
});

test('a line removed outside the try\'s rows at the end of a try is put back, and the next section runs', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { await passAll(['A1', 'A2'])(c); c.breakRow('B1'); }, passAll(['B1', 'B2'])]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 2);
});

test('a line outside the try\'s rows left unfinished still stops at once: only lost lines are put back', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { await passAll(['A1', 'A2'])(c); c.score('B1', 'PASS'); c.unfinish('B1'); }]);
  const r = await go(dir, a);
  assert.equal(r.code, 1);
  assert.equal(a.calls.length, 1);
  assert.match(runnerText(dir), /stopped: results file problems: B1: line not finished/);
});

test('a bad score is reported by row and kind, not by its text', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.score('A1', 's3cretValue99'); }]);
  const r = await go(dir, a);
  assert.equal(r.code, 1);
  assert.match(runnerText(dir), /A1: unknown score/);
  assert.doesNotMatch(runnerText(dir) + readFileSync(join(dir, 'events.jsonl'), 'utf8'), /s3cretValue99/);
});

test('two unfinished tries stop with code 1', async () => {
  const dir = makeRun();
  const a = fakeAgent([async () => ({ code: 1 }), async () => ({ code: 1 })]);
  const r = await go(dir, a);
  assert.equal(r.code, 1);
  assert.equal(a.calls.length, 2);
  assert.match(runnerText(dir), /stopped: section A unfinished after 2 tries/);
  assert.equal(readRun(dir).resumable, false);
});

test('an admit refusal for the kit stops the agent and returns code 5', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.refuse('A1', 'the kit run is going: its log moved 2 minutes ago'); await c.stopped; }]);
  const r = await go(dir, a);
  assert.equal(r.code, 5);
  const run = readRun(dir);
  assert.equal(run.state, 'paused');
  assert.equal(run.resumable, true);
  assert.equal(run.sections.A.tries, 0);
  assert.equal(run.sections.A.interrupted, 1);
});

test('an admit refusal for row order does not end the try', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => { c.refuse('A2', 'A2 is not the next row: A1 is'); c.refuse('A2', 'A1 has no END yet'); await c.wait(50); await passAll(['A1', 'A2'])(c); },
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 2);
  assert.equal(readRun(dir).sections.A.tries, 1);
  assert.match(runnerText(dir), /section A try 1 end, exit 0\n/);
});

test('a third row-order refusal in one try ends that try', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => { for (let i = 0; i < 3; i += 1) c.refuse('A2', 'A2 is not the next row: A1 is'); await c.stopped; },
    passAll(['A1', 'A2']),
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 3);
  assert.equal(readRun(dir).sections.A.tries, 2);
});

test('an admit refusal for a root verdict returns code 3', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.refuse('A2', 'root row A1 scored FAIL or BUG'); await c.stopped; }]);
  assert.equal((await go(dir, a)).code, 3);
});

test('the kit starting mid-row stops the agent within one poll and returns code 5', async () => {
  const dir = makeRun({ environment: { lock: { folders: [tmp()], ports: [] } } });
  let busy = null;
  let stoppedAfter = null;
  const a = fakeAgent([async (c) => { c.log('START A1'); await c.wait(30); busy = 'a kit runner is alive'; const t = Date.now(); await c.stopped; stoppedAfter = Date.now() - t; }]);
  const r = await go(dir, a, { kitBusy: () => busy });
  assert.equal(r.code, 5);
  assert.ok(stoppedAfter < 200, `stopped after ${stoppedAfter} ms`);
  assert.equal(readRun(dir).state, 'paused');
});

test('a busy kit before a try starts no agent', async () => {
  const dir = makeRun({ environment: { lock: { folders: [tmp()], ports: [] } } });
  const a = fakeAgent();
  const r = await go(dir, a, { kitBusy: () => 'a kit runner is alive' });
  assert.equal(r.code, 5);
  assert.equal(a.calls.length, 0);
});

test('a survivor stops the run with code 6', async () => {
  const dir = makeRun();
  const a = fakeAgent([async () => ({ survivors: [{ pid: process.pid, start: startTime(process.pid) }] })]);
  const r = await go(dir, a);
  assert.equal(r.code, 6);
  assert.match(runnerText(dir), /stopped: a process outlived the agent/);
  const run = readRun(dir);
  assert.equal(run.resumable, true);
  assert.equal(run.survivors.length, 1);
  assert.equal(run.survivors[0].pid, process.pid);
  assert.ok(run.survivors[0].bootId);
  assert.ok(Number.isInteger(run.survivors[0].start));
  assert.equal(run.state, 'stopped');
  assert.equal(run.open, null);
});

test('a survivor PID that is gone, or now names another process, does not stop the run', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { await passAll(['A1', 'A2'])(c); return { survivors: [{ pid: 2 ** 22 + 1, start: 5 }, { pid: process.pid, start: 1 }] }; }, passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
});

test('the try count survives a resume: a section tried once gets one more try', async () => {
  const dir = makeRun();
  writeRun(dir, { sections: { A: { tries: 1, interrupted: 0, sessions: [], exits: [0], complete: [] } } });
  const a = fakeAgent([async () => ({ code: 1 })]);
  const r = await go(dir, a);
  assert.equal(r.code, 1);
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0].env.TI_ATTEMPT, 'A-2');
  assert.match(JSON.parse(a.calls[0].input).message.content[0].text, /Resume note: begin at A1\./);
});

test('a kit conflict during the second try is an interrupted try: the run is resumable and the resume gets that second try', async () => {
  const dir = makeRun({ environment: { lock: { folders: [tmp()], ports: [] } } });
  writeRun(dir, { sections: { A: { tries: 1, interrupted: 0, sessions: [], exits: [0], complete: [] } } });
  let busy = null;
  const first = fakeAgent([async (c) => { busy = 'kit log moved'; await c.stopped; }]);
  assert.equal((await go(dir, first, { kitBusy: () => busy })).code, 5);
  assert.equal(readRun(dir).sections.A.tries, 1);
  assert.equal(readRun(dir).resumable, true);
  busy = null;
  const again = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  const r = await go(dir, again, { kitBusy: () => busy });
  assert.equal(r.code, 0);
  assert.equal(again.calls[0].env.TI_ATTEMPT, 'A-3');
  assert.match(JSON.parse(again.calls[0].input).message.content[0].text, /Resume note/);
  assert.equal(readRun(dir).sections.A.tries, 2);
});

test('an operator stop during the first try does not use it up', async () => {
  const dir = makeRun();
  const ctl = new AbortController();
  const a = fakeAgent([async (c) => { c.log('START A1'); setTimeout(() => ctl.abort(), 20); await c.stopped; }]);
  const r = await go(dir, a, { signal: ctl.signal });
  assert.equal(r.code, 2);
  const run = readRun(dir);
  assert.equal(run.state, 'stopped');
  assert.equal(run.stoppedReason, 'stopped by the operator');
  assert.equal(run.resumable, true);
  assert.equal(run.sections.A.tries, 0);
  assert.equal(run.sections.A.interrupted, 1);
  assert.equal(run.open, null);
});

test('the agent\'s stream becomes cleaned events, and its session ID is kept', async () => {
  const dir = makeRun();
  const a = fakeAgent([
    async (c) => {
      c.opts.onJson({ type: 'system', subtype: 'init', session_id: '00000000-0000-4000-8000-000000000009' });
      c.opts.onJson({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'the password is Hunter2!' }] } });
      c.opts.onStderr('warning: token=abc', 18);
      await passAll(['A1', 'A2'])(c);
    },
    passAll(['B1', 'B2']),
  ]);
  await go(dir, a);
  const text = readFileSync(join(dir, 'events.jsonl'), 'utf8');
  assert.doesNotMatch(text, /Hunter2|token=abc/);
  assert.deepEqual(readRun(dir).sections.A.sessions, ['00000000-0000-4000-8000-000000000009']);
  assert.ok(events(dir).some((e) => e.kind === 'say' && e.attempt === 'A-1' && e.section === 'A'));
});

test('a section with every row scored is skipped', async () => {
  const dir = makeRun();
  const h = helpers(dir);
  h.score('A1', 'PASS');
  h.score('A2', 'PASS');
  const a = fakeAgent([passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0].env.TI_ATTEMPT, 'B-1');
  assert.ok(!existsSync(join(dir, 'attempts', 'A')));
});

test('an agent that cannot start leaves the run failed and resumable, with no open attempt', async () => {
  const dir = makeRun();
  const start = () => {
    const e = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
    return { pid: undefined, pgid: undefined, done: Promise.reject(e), stop() {} };
  };
  await assert.rejects(runChecklist({ dir, agent: 'claude', home: '/h', startAgent: start, pollMs: 10, base: {} }), /ENOENT/);
  const run = readRun(dir);
  assert.equal(run.state, 'failed');
  assert.equal(run.failure, 'the agent could not start (ENOENT)');
  assert.equal(run.resumable, true);
  assert.equal(run.open, null);
  assert.equal(run.sections.A.interrupted, 1);
  assert.equal(run.sections.A.tries, 0);
});

test('a check error with a live survivor keeps the survivor and stops with code 6', async () => {
  const dir = makeRun({ environment: { lock: { folders: [tmp()], ports: [] } } });
  let calls = 0;
  const kitBusy = () => { calls += 1; if (calls > 1) throw Object.assign(new Error('boom'), { code: 'EIO' }); return null; };
  const a = fakeAgent([async (c) => { await c.stopped; return { survivors: [{ pid: process.pid, start: startTime(process.pid) }] }; }]);
  const r = await go(dir, a, { kitBusy });
  assert.equal(r.code, 6);
  const run = readRun(dir);
  assert.equal(run.state, 'stopped');
  assert.equal(run.resumable, true);
  assert.equal(run.survivors.length, 1);
  assert.equal(run.survivors[0].pid, process.pid);
  assert.equal(run.open, null);
  assert.equal(run.sections.A.interrupted, 1);
  assert.equal(run.sections.A.tries, 0);
  assert.match(runnerText(dir), /the runner could not check the run \(EIO\)/);
});

test('an attempt left open by a crashed runner counts as interrupted, and the next try gets a fresh ID', async () => {
  const dir = makeRun();
  writeRun(dir, { state: 'running', open: { attempt: 'A-1', section: 'A', rows: ['A1', 'A2'] } });
  helpers(dir, 'A-1').refuse('A1', 'the kit run is going: old refusal');
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls[0].env.TI_ATTEMPT, 'A-2');
  const run = readRun(dir);
  assert.equal(run.sections.A.tries, 1);
  assert.equal(run.sections.A.interrupted, 1);
  assert.match(runnerText(dir), /attempt A-1 was open when the runner stopped/);
});

test('each try reserves its attempt ID in run.json before the agent starts', async () => {
  const dir = makeRun();
  let seen = null;
  const a = fakeAgent([async (c) => { await c.wait(30); seen = readRun(c.opts.env.TI_RUN); await passAll(['A1', 'A2'])(c); }, passAll(['B1', 'B2'])]);
  await go(dir, a);
  assert.equal(seen.open.attempt, 'A-1');
  assert.equal(seen.sections.A.attempts, 1);
  assert.equal(seen.open.process.pid, 99999);
});

test('an error in a check while a try runs stops the agent and leaves the run failed', async () => {
  const dir = makeRun({ environment: { lock: { folders: [tmp()], ports: [] } } });
  let calls = 0;
  let stopped = false;
  const kitBusy = () => { calls += 1; if (calls > 1) throw Object.assign(new Error('boom'), { code: 'EIO' }); return null; };
  const a = fakeAgent([async (c) => { await c.stopped; stopped = true; }]);
  await assert.rejects(go(dir, a, { kitBusy }), /boom/);
  assert.equal(stopped, true);
  const run = readRun(dir);
  assert.equal(run.state, 'failed');
  assert.equal(run.failure, 'the runner could not check the run (EIO)');
  assert.equal(run.resumable, true);
  assert.equal(run.open, null);
  assert.equal(run.sections.A.tries, 0);
});

test('keepRaw gives the agent raw files named by the attempt, in a raw folder of mode 700', async () => {
  const dir = makeRun();
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  await go(dir, a, { keepRaw: true });
  assert.equal(a.calls[0].rawStdout, join(dir, 'raw', 'A-1.jsonl'));
  assert.equal(a.calls[0].rawStderr, join(dir, 'raw', 'A-1.stderr'));
  assert.equal(statSync(join(dir, 'raw')).mode & 0o777, 0o700);
  const b = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  const dir2 = makeRun();
  await go(dir2, b);
  assert.equal(b.calls[0].rawStdout, undefined);
  assert.equal(existsSync(join(dir2, 'raw')), false);
});

test('a raw output that cannot be written leaves the run failed with a fixed reason', async () => {
  const dir = makeRun();
  const a = fakeAgent([async () => ({ rawError: 'ENOSPC', stopped: 'raw output could not be written', code: null, signal: 'SIGTERM' })]);
  await assert.rejects(go(dir, a, { keepRaw: true }), /raw output/);
  const run = readRun(dir);
  assert.equal(run.state, 'failed');
  assert.equal(run.failure, 'the raw output could not be written (ENOSPC)');
  assert.equal(run.open, null);
  assert.equal(run.sections.A.interrupted, 1);
  assert.equal(run.sections.A.tries, 0);
});

test('a raw output failure with a live survivor stops with code 6 and keeps the survivor', async () => {
  const dir = makeRun();
  const a = fakeAgent([async () => ({ rawError: 'ENOSPC', survivors: [{ pid: process.pid, start: startTime(process.pid) }] })]);
  const r = await go(dir, a, { keepRaw: true });
  assert.equal(r.code, 6);
  const run = readRun(dir);
  assert.equal(run.survivors[0].pid, process.pid);
  assert.equal(run.sections.A.interrupted, 1);
});

test('a stream line the mapping cannot handle becomes one unreadable event, and the try goes on', async () => {
  const dir = makeRun();
  let deep = [];
  for (let i = 0; i < 200000; i += 1) deep = [deep];
  const a = fakeAgent([
    async (c) => { c.opts.onJson({ type: 'assistant', message: { content: [] }, newField: deep }, 1234); await passAll(['A1', 'A2'])(c); },
    passAll(['B1', 'B2']),
  ]);
  assert.equal((await go(dir, a)).code, 0);
  assert.ok(events(dir).some((e) => e.kind === 'system' && /1234 bytes/.test(e.text)));
});

test('an event log that cannot be written stops the try and leaves the run failed and resumable', async () => {
  const dir = makeRun();
  const a = fakeAgent([async () => ({ code: null, signal: 'SIGTERM', stopped: 'the events could not be written', sinkError: 'ENOSPC' })]);
  await assert.rejects(go(dir, a), /events could not be written/);
  const run = readRun(dir);
  assert.equal(run.state, 'failed');
  assert.equal(run.failure, 'the events could not be written (ENOSPC)');
  assert.equal(run.resumable, true);
  assert.equal(run.open, null);
  assert.equal(run.sections.A.interrupted, 1);
});

test('a run record that cannot be saved after the spawn stops the agent before the runner gives up', async () => {
  const { chmodSync } = await import('node:fs');
  const dir = makeRun();
  let sawStop = false;
  const a = fakeAgent([async (c) => { await c.stopped; sawStop = true; chmodSync(dir, 0o700); }]);
  const start = (opts) => { const p = a.start(opts); chmodSync(dir, 0o500); return p; };
  try {
    await assert.rejects(go(dir, { start }), /run record could not be written/);
  } finally { chmodSync(dir, 0o700); }
  assert.equal(sawStop, true);
  const run = readRun(dir);
  assert.equal(run.state, 'failed');
  assert.match(run.failure, /^the run record could not be written \(E[A-Z]+\)$/);
  assert.equal(run.resumable, true);
});

// ---- Controls from the page (stage 2b) ----
const results = (dir) => readFileSync(join(dir, 'results.md'), 'utf8');
const outcome = (dir, id) => readControl(dir).applied.get(id)?.outcome;
const waitFor = async (ok, ms = 5000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };
const pageRequest = (dir, kind, attempt, row, text) => appendRequest(dir, { kind, attempt, row, ...(text ? { text } : {}) }, { who: 'test' });
const SESS = '11111111-2222-3333-4444-555555555555';

test('a page stop ends the run with Stopped at, code 4, not resumable', async () => {
  const dir = makeRun();
  let id;
  const a = fakeAgent([async (c) => { c.log('START A1'); id = c.request('stop', 'A1'); await c.stopped; }]);
  const r = await go(dir, a);
  assert.equal(r.code, 4);
  const run = readRun(dir);
  assert.equal(run.state, 'stopped');
  assert.equal(run.resumable, false);
  assert.equal(run.finalStop.row, 'A1');
  assert.equal(stoppedAt(results(dir)).trim(), 'A1, stopped by the operator');
  assert.equal(outcome(dir, id), 'applied');
  assert.equal(run.control, null);
});

test('pause waits for the END line and the score, then pauses and keeps the runner', async () => {
  const dir = makeRun();
  let pid;
  const a = fakeAgent([
    async (c) => {
      c.session(SESS); c.log('START A1'); pid = c.request('pause', 'A1');
      await c.until(() => outcome(dir, pid) === 'waiting');
      assert.equal(readRun(dir).state, 'running');
      c.score('A1', 'PASS'); c.log('END A1 PASS');
      await c.stopped;
    },
    passAll(['A2']), passAll(['B1', 'B2']),
  ]);
  let settled = false;
  const p = go(dir, a).then((x) => { settled = true; return x; });
  await waitFor(() => readRun(dir).state === 'paused');
  const run = readRun(dir);
  assert.deepEqual(run.paused, { attempt: 'A-1', section: 'A', row: 'A1', session: SESS });
  assert.equal(run.stoppedReason, 'paused by the operator');
  assert.equal(run.resumable, true);
  assert.equal(outcome(dir, pid), 'applied');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(settled, false);
  assert.equal(a.calls.length, 1);
  const rid = pageRequest(dir, 'resume', 'A-1', 'A1');
  const r = await p;
  assert.equal(r.code, 0);
  assert.equal(outcome(dir, rid), 'applied');
  // resume after pause starts a new attempt with --resume and the session id
  const second = a.calls[1];
  assert.equal(second.env.TI_ATTEMPT, 'A-2');
  assert.deepEqual(second.args.slice(second.args.indexOf('--resume'), second.args.indexOf('--resume') + 2), ['--resume', SESS]);
  assert.equal(readRun(dir).sections.A.tries, 1);
  assert.equal(readRun(dir).paused, null);
});

test('skip of the open row marks SKIPPED, stops the agent and resumes without reopening the row', async () => {
  const dir = makeRun();
  let sid;
  const a = fakeAgent([
    async (c) => { c.session(SESS); c.log('START A1'); sid = c.request('skip', 'A1'); await c.stopped; },
    passAll(['A2']), passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  const marks = readControl(dir).marks;
  assert.deepEqual(marks.map((m) => [m.row, m.kind, m.requestId]), [['A1', 'skip', sid]]);
  assert.equal(outcome(dir, sid), 'applied');
  const second = a.calls[1];
  assert.equal(second.env.TI_ATTEMPT, 'A-2');
  assert.ok(second.args.includes(SESS));
  assert.match(second.input, /The operator skipped A1\. Leave it and go on with the next row\./);
  assert.match(second.input, /Rows: A2\./);
  assert.equal(readRun(dir).sections.A.tries, 1);
});

test('skip aimed at a row that is no longer open is refused and marks nothing', async () => {
  const dir = makeRun();
  let sid;
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); c.score('A1', 'PASS'); c.log('END A1 PASS'); c.log('START A2');
      sid = c.request('skip', 'A1');
      await c.until(() => outcome(dir, sid) !== undefined);
      c.score('A2', 'PASS'); c.log('END A2 PASS');
    },
    passAll(['B1', 'B2']),
  ]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(outcome(dir, sid), 'refused');
  assert.equal(readControl(dir).applied.get(sid).reason, 'the row is no longer open');
  assert.deepEqual(readControl(dir).marks, []);
});

test('a request id already applied does nothing on the next poll', async () => {
  const dir = makeRun();
  const id = pageRequest(dir, 'stop', 'A-1', 'A1');
  writeApplied(dir, { id, outcome: 'refused', reason: 'old', at: stamp });
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(outcome(dir, id), 'refused');
});

test('a Claude note write is accepted by the agent\'s input and marks the target row helped', async () => {
  const dir = makeRun();
  let nid;
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); nid = c.request('note', 'A1', 'use the CLI');
      await c.until(() => outcome(dir, nid) === 'delivered');
      c.score('A1', 'PASS'); c.log('END A1 PASS');
      passAll(['A2'])(c); c.result();
    },
    passAll(['B1', 'B2']),
  ]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(a.calls[0].keepInput, true);
  assert.equal(a.sent[0].length, 1);
  assert.deepEqual(JSON.parse(a.sent[0][0]).message.content[0].text, 'A note from the operator: use the CLI');
  assert.deepEqual(readControl(dir).marks.map((m) => [m.row, m.kind]), [['A1', 'helped']]);
});

test('the Claude input closes after a result event', async () => {
  const dir = makeRun();
  let open = null;
  const a = fakeAgent([async (c) => { passAll(['A1', 'A2'])(c); c.result(); await new Promise((r) => setTimeout(r, 30)); open = c.inputOpen(); }, passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(open, false);
});

test('a Claude agent that finished but does not exit is stopped, and the run goes on', async () => {
  const dir = makeRun();
  let reason = null;
  const a = fakeAgent([async (c) => { await passAll(['A1', 'A2'])(c); c.result(); await c.stopped; reason = 'stopped'; }, passAll(['B1', 'B2'])]);
  const r = await go(dir, a, { exitWaitMs: 30 });
  assert.equal(r.code, 0);
  assert.equal(reason, 'stopped');
  assert.equal(readRun(dir).sections.A.tries, 1);
  assert.ok(events(dir).some((e) => e.kind === 'system' && /finished but did not exit/.test(e.text)));
});

test('a failed write of the exit-wait event still stops the agent and fails the run', async () => {
  const { rmSync } = await import('node:fs');
  const dir = makeRun();
  let sawStop = false;
  const a = fakeAgent([async (c) => {
    await passAll(['A1', 'A2'])(c);
    c.result();
    await c.wait(60);
    rmSync(join(dir, 'events.jsonl'));
    mkdirSync(join(dir, 'events.jsonl'));
    await c.stopped;
    sawStop = true;
  }]);
  await assert.rejects(go(dir, a, { exitWaitMs: 120 }), /events could not be written/);
  assert.equal(sawStop, true);
  const run = readRun(dir);
  assert.equal(run.state, 'failed');
  assert.equal(run.failure, 'the events could not be written (EISDIR)');
  assert.equal(run.open, null);
});

test('a failed write of the exit-wait event with a survivor still saves the survivor and stops with code 6', async () => {
  const { rmSync } = await import('node:fs');
  const dir = makeRun();
  const a = fakeAgent([async (c) => {
    await passAll(['A1', 'A2'])(c);
    c.result();
    await c.wait(60);
    rmSync(join(dir, 'events.jsonl'));
    mkdirSync(join(dir, 'events.jsonl'));
    await c.stopped;
    return { survivors: [{ pid: process.pid, start: startTime(process.pid) }] };
  }]);
  const r = await go(dir, a, { exitWaitMs: 120 });
  assert.equal(r.code, 6);
  const run = readRun(dir);
  assert.equal(run.survivors.length, 1);
  assert.equal(run.survivors[0].pid, process.pid);
  assert.match(runnerText(dir), /stopped: a process outlived the agent\n/);
});

test('a Claude agent that exits after its result is not stopped', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { await passAll(['A1', 'A2'])(c); c.result(); }, passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a, { exitWaitMs: 30 })).code, 0);
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(!events(dir).some((e) => e.kind === 'system' && /finished but did not exit/.test(e.text)));
});

test('a Codex note waits for the row to close and marks the next row that starts', async () => {
  const dir = makeRun({ agent: 'codex' });
  let nid;
  let refusal;
  let admitted;
  const a = fakeAgent([
    async (c) => {
      c.session(SESS); c.log('START A1'); nid = c.request('note', 'A1', 'NOTE-OK');
      await c.until(() => outcome(dir, nid) === 'waiting');
      c.score('A1', 'PASS'); c.log('END A1 PASS');
      refusal = c.admit('A2');
      await c.stopped;
    },
    async (c) => { admitted = c.admit('A2'); await c.until(() => outcome(dir, nid) === 'delivered'); c.score('A2', 'PASS'); c.log('END A2 PASS'); },
    passAll(['B1', 'B2']),
  ]);
  const r = await runChecklist({ dir, agent: 'codex', home: '/agent-home', startAgent: a.start, pollMs: 10, base: { PATH: '/usr/bin' } });
  assert.equal(r.code, 0);
  assert.deepEqual(refusal, { ok: false, reason: 'a note from the operator is waiting' });
  assert.deepEqual(admitted, { ok: true });
  const second = a.calls[1];
  assert.deepEqual(second.args.slice(-3), ['resume', SESS, '-']);
  assert.match(second.input, /A note from the operator: NOTE-OK/);
  assert.deepEqual(readControl(dir).marks.map((m) => [m.row, m.kind, m.requestId]), [['A2', 'helped', nid]]);
  assert.equal(readRun(dir).sections.A.tries, 1);
});

test('a Codex note with no row left to open is not delivered and marks nothing', async () => {
  const dir = makeRun({ agent: 'codex' });
  let nid;
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); c.score('A1', 'PASS'); c.log('END A1 PASS'); c.log('START A2');
      nid = c.request('note', 'A2', 'late');
      await c.until(() => outcome(dir, nid) === 'waiting');
      c.score('A2', 'PASS'); c.log('END A2 PASS');
    },
    passAll(['B1', 'B2']),
  ]);
  const r = await runChecklist({ dir, agent: 'codex', home: '/agent-home', startAgent: a.start, pollMs: 10, base: { PATH: '/usr/bin' } });
  assert.equal(r.code, 0);
  assert.equal(outcome(dir, nid), 'not delivered');
  assert.deepEqual(readControl(dir).marks, []);
});

test('a pause is honoured when the agent asks admit for the next row before the poll sees the score', async () => {
  const dir = makeRun();
  let refusal;
  const a = fakeAgent([
    async (c) => {
      c.admit('A1');
      c.request('pause', 'A1'); c.score('A1', 'PASS'); c.log('END A1 PASS');
      refusal = c.admit('A2');
      await c.stopped;
    },
  ]);
  const p = go(dir, a, { pollMs: 1000 });
  await waitFor(() => readRun(dir).state === 'paused');
  assert.deepEqual(refusal, { ok: false, reason: 'the operator paused the run' });
  assert.equal(/START A2/.test(readFileSync(join(dir, 'progress.log'), 'utf8')), false);
  pageRequest(dir, 'stop', 'A-1', 'A1');
  assert.equal((await p).code, 4);
});

test('a note aimed at another row is refused', async () => {
  const dir = makeRun();
  let nid;
  const a = fakeAgent([
    async (c) => { c.log('START A1'); nid = c.request('note', 'A2', 'x'); await c.until(() => outcome(dir, nid) !== undefined); passAll(['A1', 'A2'])(c); },
    passAll(['B1', 'B2']),
  ]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(outcome(dir, nid), 'refused');
  assert.equal(readControl(dir).applied.get(nid).reason, 'the row is not open');
  assert.deepEqual(a.sent[0], []);
});

test('a page stop with a survivor keeps the locks and waits to write Stopped at', async () => {
  const dir = makeRun();
  let id;
  const a = fakeAgent([async (c) => { c.log('START A1'); id = c.request('stop', 'A1'); await c.stopped; return { survivors: [{ pid: process.pid, start: startTime(process.pid) }] }; }]);
  const r = await go(dir, a);
  assert.equal(r.code, 6);
  const run = readRun(dir);
  assert.equal(run.resumable, false);
  assert.equal(run.finalStop.row, 'A1');
  assert.equal(run.finalStop.requestId, id);
  assert.equal(outcome(dir, id), 'taking');
  assert.equal(run.survivors.length, 1);
  assert.equal(stoppedAt(results(dir)).trim(), '');
});

test('ti stop still leaves the run resumable', async () => {
  const dir = makeRun();
  const ctl = new AbortController();
  const a = fakeAgent([async (c) => { c.log('START A1'); setTimeout(() => ctl.abort(), 20); await c.stopped; }]);
  const r = await go(dir, a, { signal: ctl.signal });
  assert.equal(r.code, 2);
  assert.equal(readRun(dir).resumable, true);
  assert.equal(stoppedAt(results(dir)).trim(), '');
});

test('recovering a final stop writes Stopped at under the run\'s lock before freeing it, and never starts an agent', async () => {
  const dir = makeRun();
  const id = pageRequest(dir, 'stop', 'A-1', 'A1');
  writeApplied(dir, { id, outcome: 'taking', at: stamp });
  writeRun(dir, { control: { id, kind: 'stop', row: 'A1', attempt: 'A-1' } });
  const a = fakeAgent([]);
  const r = await go(dir, a);
  assert.equal(r.code, 4);
  assert.equal(a.calls.length, 0);
  assert.equal(stoppedAt(results(dir)).trim(), 'A1, stopped by the operator');
  assert.equal(outcome(dir, id), 'applied');
  assert.equal(readRun(dir).control, null);
});

test('stop while paused refuses the waiting requests and ends the run', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.log('START A1'); c.request('pause', 'A1'); c.score('A1', 'PASS'); c.log('END A1 PASS'); await c.stopped; }]);
  const p = go(dir, a);
  await waitFor(() => readRun(dir).state === 'paused');
  const nid = pageRequest(dir, 'note', 'A-1', 'A1', 'too late');
  await waitFor(() => outcome(dir, nid) !== undefined);
  assert.equal(outcome(dir, nid), 'refused');
  assert.equal(readControl(dir).applied.get(nid).reason, 'the run is paused');
  const sid = pageRequest(dir, 'stop', 'A-1', 'A1');
  const r = await p;
  assert.equal(r.code, 4);
  assert.equal(outcome(dir, sid), 'applied');
  assert.equal(stoppedAt(results(dir)).trim(), 'A1, stopped by the operator');
  assert.equal(a.calls.length, 1);
});

test('a reserved skip with no mark yet is finished with exactly one mark', async () => {
  const dir = makeRun();
  const id = pageRequest(dir, 'skip', 'A-1', 'A1');
  writeApplied(dir, { id, outcome: 'taking', at: stamp });
  writeRun(dir, { control: { id, kind: 'skip', row: 'A1', attempt: 'A-1', session: SESS } });
  const a = fakeAgent([passAll(['A2']), passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
  assert.deepEqual(readControl(dir).marks.map((m) => [m.row, m.kind, m.requestId]), [['A1', 'skip', id]]);
  assert.equal(outcome(dir, id), 'applied');
  assert.ok(a.calls[0].args.includes(SESS));
  assert.match(a.calls[0].input, /The operator skipped A1/);
});

test('a skip whose mark exists but has no terminal status is finished without a second mark', async () => {
  const dir = makeRun();
  const id = pageRequest(dir, 'skip', 'A-1', 'A1');
  writeMark(dir, { row: 'A1', attempt: 'A-1', kind: 'skip', requestId: id, at: stamp });
  writeRun(dir, { control: { id, kind: 'skip', row: 'A1', attempt: 'A-1', session: SESS } });
  const a = fakeAgent([passAll(['A2']), passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(readControl(dir).marks.length, 1);
  assert.equal(outcome(dir, id), 'applied');
});

test('a note pending at a crash becomes uncertain and is not sent again', async () => {
  const dir = makeRun({ agent: 'codex' });
  const id = pageRequest(dir, 'note', 'A-1', 'A1', 'NOTE-AGAIN');
  writeApplied(dir, { id, outcome: 'taking', at: stamp });
  writeRun(dir, { control: { id, kind: 'note', row: 'A1', attempt: 'A-1', text: 'NOTE-AGAIN', session: SESS } });
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  const r = await runChecklist({ dir, agent: 'codex', home: '/agent-home', startAgent: a.start, pollMs: 10, base: { PATH: '/usr/bin' } });
  assert.equal(r.code, 0);
  assert.equal(outcome(dir, id), 'uncertain');
  assert.equal(a.calls.some((c) => c.input.includes('NOTE-AGAIN')), false);
  assert.deepEqual(readControl(dir).marks, []);
});

test('recovery keeps a note that already has a final status', async () => {
  for (const final of ['delivered', 'not delivered']) {
    const dir = makeRun({ agent: 'codex' });
    const id = pageRequest(dir, 'note', 'A-1', 'A1', 'x');
    writeApplied(dir, { id, outcome: final, at: stamp });
    writeRun(dir, { control: { id, kind: 'note', row: 'A1', attempt: 'A-1', text: 'x', session: SESS } });
    const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
    assert.equal((await runChecklist({ dir, agent: 'codex', home: '/agent-home', startAgent: a.start, pollMs: 10, base: { PATH: '/usr/bin' } })).code, 0);
    assert.equal(outcome(dir, id), final);
    assert.equal(readRun(dir).control, null);
  }
});

test('two notes in one attempt go one at a time, in file order', async () => {
  const dir = makeRun();
  let n1;
  let n2;
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); n1 = c.request('note', 'A1', 'first'); n2 = c.request('note', 'A1', 'second');
      await c.until(() => outcome(dir, n2) === 'delivered');
      passAll(['A1', 'A2'])(c);
    },
    passAll(['B1', 'B2']),
  ]);
  assert.equal((await go(dir, a)).code, 0);
  assert.deepEqual(a.sent[0].map((t) => JSON.parse(t).message.content[0].text), ['A note from the operator: first', 'A note from the operator: second']);
  assert.equal(outcome(dir, n1), 'delivered');
  assert.equal(readControl(dir).marks.length, 2);
});

test('a second pause waits behind the first, and a Stop goes before both', async () => {
  const dir = makeRun();
  let p1;
  let p2;
  let st;
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); p1 = c.request('pause', 'A1'); p2 = c.request('pause', 'A1');
      await c.until(() => outcome(dir, p1) === 'waiting');
      assert.equal(outcome(dir, p2), undefined);
      st = c.request('stop', 'A1');
      await c.stopped;
    },
  ]);
  assert.equal((await go(dir, a)).code, 4);
  assert.equal(outcome(dir, st), 'applied');
  assert.deepEqual([outcome(dir, p1), outcome(dir, p2)], ['refused', 'refused']);
  assert.equal(readControl(dir).applied.get(p1).reason, 'the run was stopped');
});

test('a clean page stop is recorded as written', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.log('START A1'); c.request('stop', 'A1'); await c.stopped; }]);
  assert.equal((await go(dir, a)).code, 4);
  assert.equal(readRun(dir).finalStop.written, true);
});

const goCodex = (dir, a) => runChecklist({ dir, agent: 'codex', home: '/agent-home', startAgent: a.start, pollMs: 10, base: { PATH: '/usr/bin' } });

test('a Codex note queued as its row ends still holds the next row and is delivered', async () => {
  const dir = makeRun({ agent: 'codex' });
  let nid;
  let refusal;
  let admitted;
  const a = fakeAgent([
    async (c) => { c.session(SESS); c.admit('A1'); nid = c.request('note', 'A1', 'fast'); c.score('A1', 'PASS'); c.log('END A1 PASS'); refusal = c.admit('A2'); await c.stopped; },
    async (c) => { admitted = c.admit('A2'); await c.until(() => outcome(dir, nid) === 'delivered'); c.score('A2', 'PASS'); c.log('END A2 PASS'); },
    passAll(['B1', 'B2']),
  ]);
  assert.equal((await goCodex(dir, a)).code, 0);
  assert.deepEqual(refusal, { ok: false, reason: 'a note from the operator is waiting' });
  assert.deepEqual(admitted, { ok: true });
  assert.equal(outcome(dir, nid), 'delivered');
});

test('a Codex note then a pause: the note holds the boundary, and the pause ends with the attempt', async () => {
  const dir = makeRun({ agent: 'codex' });
  let nid;
  let pid;
  let refusal;
  const a = fakeAgent([
    async (c) => { c.session(SESS); c.admit('A1'); nid = c.request('note', 'A1', 'n'); pid = c.request('pause', 'A1'); c.score('A1', 'PASS'); c.log('END A1 PASS'); refusal = c.admit('A2'); await c.stopped; },
    async (c) => { c.admit('A2'); await c.until(() => outcome(dir, nid) === 'delivered'); c.score('A2', 'PASS'); c.log('END A2 PASS'); },
    passAll(['B1', 'B2']),
  ]);
  assert.equal((await goCodex(dir, a)).code, 0);
  assert.equal(refusal.reason, 'a note from the operator is waiting');
  assert.equal(outcome(dir, nid), 'delivered');
  assert.equal(outcome(dir, pid), 'refused');
});

test('a pause then a Codex note: the pause holds the boundary, and Stop refuses the note', async () => {
  const dir = makeRun({ agent: 'codex' });
  let nid;
  let refusal;
  const a = fakeAgent([
    async (c) => { c.admit('A1'); c.request('pause', 'A1'); nid = c.request('note', 'A1', 'n'); c.score('A1', 'PASS'); c.log('END A1 PASS'); refusal = c.admit('A2'); await c.stopped; },
  ]);
  const p = goCodex(dir, a);
  await waitFor(() => readRun(dir).state === 'paused');
  assert.equal(refusal.reason, 'the operator paused the run');
  pageRequest(dir, 'stop', 'A-1', 'A1');
  assert.equal((await p).code, 4);
  assert.equal(outcome(dir, nid), 'refused');
});

test('Stop refuses a waiting Codex note', async () => {
  const dir = makeRun({ agent: 'codex' });
  let nid;
  const a = fakeAgent([async (c) => { c.log('START A1'); nid = c.request('note', 'A1', 'n'); await c.until(() => outcome(dir, nid) === 'waiting'); c.request('stop', 'A1'); await c.stopped; }]);
  assert.equal((await goCodex(dir, a)).code, 4);
  assert.equal(outcome(dir, nid), 'refused');
  assert.equal(readControl(dir).applied.get(nid).reason, 'the run was stopped');
});

test('while paused, a queued Stop goes before a queued Resume', async () => {
  const dir = makeRun();
  const a = fakeAgent([async (c) => { c.log('START A1'); c.request('pause', 'A1'); c.score('A1', 'PASS'); c.log('END A1 PASS'); await c.stopped; }]);
  const p = go(dir, a, { pollMs: 200 });
  await waitFor(() => readRun(dir).state === 'paused');
  const rid = pageRequest(dir, 'resume', 'A-1', 'A1');
  pageRequest(dir, 'stop', 'A-1', 'A1');
  assert.equal((await p).code, 4);
  assert.equal(outcome(dir, rid), 'refused');
  assert.equal(a.calls.length, 1);
});

test('a run that ends settles every request still queued', async () => {
  const dir = makeRun({ agent: 'codex' });
  let n1;
  let n2;
  const a = fakeAgent([
    passAll(['A1', 'A2']),
    async (c) => {
      passAll(['B1'])(c); c.log('START B2');
      n1 = c.request('note', 'B2', 'one'); n2 = c.request('note', 'B2', 'two');
      await c.until(() => outcome(dir, n1) === 'waiting');
      c.score('B2', 'PASS'); c.log('END B2 PASS');
    },
  ]);
  assert.equal((await goCodex(dir, a)).code, 0);
  assert.equal(outcome(dir, n1), 'not delivered');
  assert.equal(outcome(dir, n2), 'refused');
  assert.equal(readControl(dir).applied.get(n2).reason, 'the run has finished');
});

test('a reserved pause stays reserved until paused is saved', async () => {
  const dir = makeRun();
  const id = pageRequest(dir, 'pause', 'A-1', 'A1');
  writeRun(dir, { control: { id, kind: 'pause', paused: { attempt: 'A-1', section: 'A', row: 'A1', session: SESS } } });
  // applied.jsonl cannot be written: the runner fails at its first control write, as a crash would.
  mkdirSync(join(dir, 'control', 'applied.jsonl'));
  await assert.rejects(go(dir, fakeAgent([])));
  assert.equal(readRun(dir).control?.kind, 'pause');
});

test('the open record keeps where this attempt starts in progress.log', async () => {
  const dir = makeRun();
  appendFileSync(join(dir, 'progress.log'), '2026-12-08T09:00:00 START A1\n');
  const size = statSync(join(dir, 'progress.log')).size;
  let seen = null;
  const a = fakeAgent([async (c) => { await c.wait(30); seen = readRun(c.opts.env.TI_RUN); await passAll(['A1', 'A2'])(c); }, passAll(['B1', 'B2'])]);
  await go(dir, a);
  assert.equal(seen.open.progressFrom, size);
});

test('a carried Codex note is not refused by the next attempt before its row starts', async () => {
  const dir = makeRun({ agent: 'codex' });
  let nid;
  const a = fakeAgent([
    async (c) => {
      c.session(SESS); c.log('START A1'); nid = c.request('note', 'A1', 'NOTE-OK');
      await c.until(() => outcome(dir, nid) === 'waiting');
      c.score('A1', 'PASS'); c.log('END A1 PASS');
      c.admit('A2');
      await c.stopped;
    },
    async (c) => {
      // The runner polls several times before this attempt starts its first row.
      await new Promise((r) => setTimeout(r, 80));
      c.admit('A2'); await c.until(() => outcome(dir, nid) === 'delivered'); c.score('A2', 'PASS'); c.log('END A2 PASS');
    },
    passAll(['B1', 'B2']),
  ]);
  const r = await runChecklist({ dir, agent: 'codex', home: '/agent-home', startAgent: a.start, pollMs: 10, base: { PATH: '/usr/bin' } });
  assert.equal(r.code, 0);
  const history = readFileSync(join(dir, 'control', 'applied.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.id === nid).map((e) => e.outcome);
  assert.deepEqual(history, ['waiting', 'taking', 'delivered']);
});

test('a Stop while a skip is being applied keeps the skip applied, as its mark says', async () => {
  const dir = makeRun();
  let sid;
  let tid;
  const a = fakeAgent([async (c) => {
    c.log('START A1');
    sid = c.request('skip', 'A1');
    await c.until(() => outcome(dir, sid) === 'taking');
    await c.stopped;
    // The agent is still stopping when the operator presses Stop.
    tid = c.request('stop', 'A1');
    await c.until(() => outcome(dir, tid) === 'taking');
  }]);
  assert.equal((await go(dir, a)).code, 4);
  assert.deepEqual(readControl(dir).marks.map((m) => [m.row, m.kind, m.requestId]), [['A1', 'skip', sid]]);
  assert.equal(outcome(dir, sid), 'applied');
  assert.equal(outcome(dir, tid), 'applied');
});

// Scope on the mini checklist: B2 chosen needs B1 needs A1 (root). A2 is outside the scope.
const SCOPE = { chosen: ['B2'], setup: ['A1', 'B1'], install: 'clean' };

test('a scoped run never starts an out-of-scope row', async () => {
  const dir = makeRun();
  writeRun(dir, { scope: SCOPE });
  const a = fakeAgent([passAll(['A1']), passAll(['B1', 'B2'])]);
  const r = await go(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 2);
  assert.match(runnerText(dir), /section A try 1 start: A1\n/);
  assert.match(runnerText(dir), /section B try 1 start: B1, B2\n/);
  assert.doesNotMatch(runnerText(dir), /start: .*A2/);
  const run = readRun(dir);
  assert.equal(run.state, 'finished');
  assert.match(readFileSync(join(dir, 'results.md'), 'utf8'), /^\| A2 \| *\|/m);
  const text = JSON.parse(a.calls[0].input).message.content[0].text;
  assert.match(text, /Rows: A1\./);
});

test('a section with no scoped rows left is not started', async () => {
  const dir = makeRun();
  writeRun(dir, { scope: { chosen: ['A2'], setup: ['A1'], install: 'clean' } });
  const a = fakeAgent([passAll(['A1', 'A2'])]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(a.calls.length, 1);
  assert.ok(!existsSync(join(dir, 'attempts', 'B')));
});

test('a resumed scoped run keeps its scope and never starts an out-of-scope row', async () => {
  const dir = makeRun();
  writeRun(dir, { scope: SCOPE, state: 'stopped', sections: { A: { tries: 1, interrupted: 0, sessions: [], exits: [0], complete: ['A1'] } } });
  helpers(dir).score('A1', 'PASS');
  const a = fakeAgent([passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
  assert.equal(a.calls.length, 1);
  assert.equal(a.calls[0].env.TI_ATTEMPT, 'B-1');
  assert.deepEqual(readRun(dir).scope, SCOPE);
  assert.doesNotMatch(runnerText(dir), /start: .*A2/);
});

test('a reuse run gives its first section the reuse note in place of the start note', async () => {
  const dir = makeRun();
  writeRun(dir, { scope: { ...SCOPE, install: 'reuse' } });
  const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  s.run.notes.reuse = 'Reuse note.';
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(s));
  const a = fakeAgent([passAll(['A1']), passAll(['B1', 'B2'])]);
  assert.equal((await go(dir, a)).code, 0);
  const text = JSON.parse(a.calls[0].input).message.content[0].text;
  assert.match(text, /Reuse note\./);
  assert.doesNotMatch(text, /Start note for A\./);
});

test('a root setup row that fails stops a partial run, as in a whole run', async () => {
  const dir = makeRun();
  writeRun(dir, { scope: SCOPE });
  const a = fakeAgent([async (c) => { c.log('START A1'); c.score('A1', 'FAIL: could not'); c.log('END A1 FAIL'); }]);
  const r = await go(dir, a);
  assert.notEqual(r.code, 0);
  assert.equal(a.calls.length, 1);
  assert.doesNotMatch(runnerText(dir), /section B/);
});

test('the runner fills {{TESTS}} with this repo, where the browser launcher lives', async () => {
  const { TESTS_HOME } = await import('../src/runner.mjs');
  assert.equal(TESTS_HOME, fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, ''));
});

// The local tester: a program of this repo, started with a settings file in place of a prompt it reads.
const goLocal = (dir, agent) => runChecklist({ dir, agent: 'local', home: '/agent-home/local', startAgent: agent.start, pollMs: 10, base: { PATH: '/usr/bin' } });

test('a local tester run starts the program with its settings file', async () => {
  const dir = makeRun({ agent: 'local' });
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  const r = await goLocal(dir, a);
  assert.equal(r.code, 0);
  const first = a.calls[0];
  assert.match(first.args[0], /tools\/local-agent\/main\.mjs$/);
  assert.equal(first.env.TI_LOCAL, join(dir, 'local-A.json'));
  assert.equal(first.env.TI_RUN, dir);
  assert.equal('CLAUDE_CONFIG_DIR' in first.env, false);
  assert.equal('CODEX_HOME' in first.env, false);
  assert.equal(first.keepInput, false);
  assert.match(first.input, /Section A\. Root/);
  const cfg = JSON.parse(readFileSync(join(dir, 'local-A.json'), 'utf8'));
  assert.deepEqual(cfg.rows, ['A1', 'A2']);
  assert.deepEqual(cfg.rootIds, ['A1']);
  assert.equal(cfg.model, 'x');
  assert.equal(cfg.url, 'http://127.0.0.1:1/v1/chat/completions');
  assert.equal(cfg.rowMinutes, 60);
  assert.equal(cfg.maxSteps, 80);
  assert.equal(cfg.thinkTokens, 600);
  assert.deepEqual(cfg.help, { noEarlyGiveUp: true, repeatStop: true, proof: true });
  assert.ok(cfg.folders.includes(join(dir, 'evidence')));
  assert.equal(cfg.folders.includes(dir), false, 'the run folder holds the scores: the model may not change it');
  assert.deepEqual(cfg.guides, [join(dir, 'checkout', 'docs')]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'local-B.json'), 'utf8')).rows, ['B1', 'B2']);
});

test('a local tester section gets at least an hour a row', async () => {
  const dir = makeRun({ agent: 'local' });
  const a = fakeAgent([passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  await goLocal(dir, a);
  assert.equal(a.calls[0].limitMs, 120 * 60000);
  assert.equal(a.calls[1].limitMs, 120 * 60000);
});

test('a local tester that exits 3 leaves the section for a second try', async () => {
  const dir = makeRun({ agent: 'local' });
  const a = fakeAgent([async () => ({ code: 3 }), passAll(['A1', 'A2']), passAll(['B1', 'B2'])]);
  const r = await goLocal(dir, a);
  assert.equal(r.code, 0);
  assert.equal(a.calls.length, 3);
  assert.match(runnerText(dir), /section A try 1 end, exit 3: the model stopped answering\n/);
  assert.equal(a.calls[1].env.TI_ATTEMPT, 'A-2');
});

test('a note from the operator reaches the local tester in its settings file, at the next row', async () => {
  const dir = makeRun({ agent: 'local' });
  let nid;
  const a = fakeAgent([
    async (c) => {
      c.log('START A1'); nid = c.request('note', 'A1', 'the port is 9000');
      await c.until(() => outcome(dir, nid) === 'waiting');
      c.score('A1', 'PASS'); c.log('END A1 PASS');
      c.admit('A2');
      await c.stopped;
    },
    async (c) => { c.admit('A2'); await c.until(() => outcome(dir, nid) === 'delivered'); c.score('A2', 'PASS'); c.log('END A2 PASS'); },
    passAll(['B1', 'B2']),
  ]);
  const r = await goLocal(dir, a);
  assert.equal(r.code, 0);
  const cfg = JSON.parse(readFileSync(join(dir, 'local-A.json'), 'utf8'));
  assert.equal(cfg.sectionNote, 'A note from the operator: the port is 9000');
  assert.deepEqual(cfg.rows, ['A2']);
});
