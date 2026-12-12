// Ported from the kit's runner.test.mjs (openldr_ce cc5160760, docs/testing/cli-run): the prompt,
// MCP config and minutes tests, against the pinned openldr-ce checklist folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { buildResults, stripChecklist } from '../src/results.mjs';
import { fill } from '../src/run-folder.mjs';
import { sectionPrompt, sectionMinutes, mcpConfig, sectionRows } from '../src/section.mjs';

const folder = loadChecklistFolder(fileURLToPath(new URL('../checklists/openldr-ce', import.meta.url)));
const RUN = '/runs/r1';
const template = fill(folder.promptTemplate, { RUN, LOG: `${RUN}/progress.log`, MODEL: 'claude-sonnet-5-5', ADMIT: 'ti admit', CHECKOUT: `${RUN}/checkout` });
const checklistMd = stripChecklist(folder.checklistText, folder.stripColumns);
const fresh = buildResults(folder.checklist);
const notes = folder.settings.run.notes;

const prompt = (letter, { resultsMd = fresh, tried = false } = {}) => sectionPrompt({ dir: RUN, template, checklistMd, notes, letter, resultsMd, tried });
function scoreRows(md, scores) {
  let out = md;
  for (const [id, score] of Object.entries(scores)) out = out.replace(new RegExp(`^\\| ${id} \\|.*$`, 'm'), `| ${id} | | ${score} | MCP | |`);
  return out;
}

test('section A lists its rows in order, with the preflight note and no placeholder left', () => {
  const p = prompt('A');
  assert.match(p, /these rows, in order: A1, A2, A3, A4, A5, A6, A7, A9, A8\./);
  assert.match(p, /preflight/i);
  assert.doesNotMatch(p, /\{\{/);
  assert.match(p, new RegExp(`${RUN}/results\\.md`));
  assert.match(p, new RegExp(`${RUN}/checklist\\.md`));
});

test('the prompt leaves out the Dec 4 scores and notes', () => {
  const p = prompt('Y');
  assert.match(p, /\| ID \| Goal \| Pass when \| Needs \|\n/);
  assert.match(p, /Missing features are what these rows are for/);
  assert.doesNotMatch(p, /Claude|Codex|Query guide,/);
});

test('the section prompt has no pointer to the goal audit', () => {
  assert.doesNotMatch(prompt('Y'), /goal-audit/);
});

test('a half-done section resumes at its first unscored row, with the resume note and its extra', () => {
  const p = prompt('A', { resultsMd: scoreRows(fresh, { A1: 'PASS', A2: 'PASS' }) });
  assert.match(p, /these rows, in order: A3, A4, A5, A6, A7, A9, A8\./);
  assert.match(p, /Before you score A3, check what A3 may have changed/);
  assert.match(p, /If "Where a run is" shows no preflight result/);
});

const allB = { B1: 'PASS', B2: 'PASS', B3: 'PASS', B4: 'PASS', B5: 'PASS', B6: 'PASS' };
const breakB6 = (md) => md.replace('| B6 | | PASS | MCP | |', '| B6 | | PASS | MCP');

test('a repair-only try names the broken rows, scores none, and says to stop', () => {
  const md = breakB6(scoreRows(fresh, allB));
  const p = sectionPrompt({ dir: RUN, template, checklistMd, notes, letter: 'B', resultsMd: md, tried: true, repair: ['B6: line not finished'] });
  assert.match(p, /Score these rows, in order: none; only fix the results lines named below\./);
  assert.match(p, /The results file has problems in rows you scored: B6: line not finished\./);
  assert.match(p, /Fix each line: one line of five cells ending with " \|", keeping a valid score/);
  assert.match(p, /Do not redo a row's work to fix its line/);
  assert.match(p, /Then stop: there are no rows to score/);
  assert.doesNotMatch(p, /Before you score|Setup rows/);
});

test('a repair try with rows still to do keeps the repair rows out of the rows to score', () => {
  const md = breakB6(scoreRows(fresh, { B1: 'PASS', B2: 'PASS', B3: 'PASS', B4: 'PASS', B6: 'PASS' }));
  const p = sectionPrompt({ dir: RUN, template, checklistMd, notes, letter: 'B', resultsMd: md, tried: true, repair: ['B6: line not finished'] });
  assert.match(p, /Score these rows, in order: B5\./);
  assert.match(p, /Fix them before you score the rows listed above/);
});

test('a repair row that is a setup row gets no setup instruction', () => {
  const md = breakB6(scoreRows(fresh, allB));
  const scope = { chosen: ['B1', 'B2', 'B3', 'B4', 'B5'], setup: ['B6'], install: 'clean' };
  const p = sectionPrompt({ dir: RUN, template, checklistMd, notes, letter: 'B', resultsMd: md, tried: true, scope, repair: ['B6: line not finished'] });
  assert.doesNotMatch(p, /Setup rows/);
  assert.match(p, /problems in rows you scored: B6: line not finished/);
});

test('a resume lists only the unscored rows, not the scored ones after a gap', () => {
  const md = scoreRows(fresh, { B1: 'PASS', B3: 'PASS', B4: 'PASS', B5: 'PASS', B6: 'PASS' });
  assert.match(prompt('B', { resultsMd: md }), /these rows, in order: B2\./);
});

test('a retry after a crash with no row scored still gets the recovery note', () => {
  const p = prompt('A', { tried: true });
  assert.match(p, /may have changed/);
  assert.match(p, /preflight/);
});

test('a section with no start note and no try gets no note', () => {
  const p = prompt('B');
  assert.doesNotMatch(p, /may have changed|preflight/);
  assert.doesNotMatch(p, /\n{3,}/);
});

test('the rows keep only ID, step, pass when and needs', () => {
  const rows = sectionRows(folder.checklistText, 'A');
  assert.match(rows, /^\| ID \| Step \| Pass when \| Needs \|$/m);
  assert.doesNotMatch(rows, /Claude|Codex/);
});

test('the limit is the sum of the open rows\' limits', () => {
  const t = folder.settings.timeLimits;
  const e = folder.checklist.sections.find((s) => s.letter === 'E').ids;
  assert.equal(sectionMinutes(t, e), e.length * 15 + 150);
  assert.equal(sectionMinutes(t, ['B2']), 15);
  assert.equal(sectionMinutes(t, []), 0);
});

test('an openldr server whose binary is missing is left out of the MCP config', () => {
  const values = { CHECKOUT: `${RUN}/checkout`, RUN, TESTS: '/tests' };
  const none = mcpConfig(folder.settings.run, values, () => false);
  assert.deepEqual(Object.keys(none.mcpServers), ['cu-browser', 'cu-browser-2']);
  assert.deepEqual(none.mcpServers['cu-browser'], { command: '/tests/tools/cu-browser', args: [], env: { CU_BROWSER_OUT: `${RUN}/browser` } });
  assert.deepEqual(none.mcpServers['cu-browser-2'].args, ['2']);
});

test('section R gets an MCP server for the site and for central, and no standalone one', () => {
  const home = process.env.HOME;
  const cfg = mcpConfig(folder.settings.run, { CHECKOUT: `${RUN}/checkout`, RUN }, () => true);
  assert.deepEqual(cfg.mcpServers['openldr-site'], { command: join(home, 'cu-test', 'site', 'openldr'), args: ['mcp'] });
  assert.deepEqual(cfg.mcpServers['openldr-central'], { command: join(home, 'cu-test', 'central', 'openldr'), args: ['mcp'] });
  assert.ok(!('openldr-standalone' in cfg.mcpServers));
  assert.ok(!JSON.stringify(cfg).includes('ifExists'));
});

const scoped = (letter, scope, reuseNote = '') => sectionPrompt({ dir: RUN, template, checklistMd, notes, letter, resultsMd: fresh, tried: false, scope, reuseNote });

test('a scoped prompt lists only scoped rows and names the setup rows', () => {
  const p = scoped('B', { chosen: ['B2'], setup: ['A1', 'B1'], install: 'clean' });
  assert.match(p, /these rows, in order: B1, B2\./);
  assert.match(p, /Setup rows: B1\. They are not scored for this run's scope; do them as written\./);
});

test('reuse tells the agent to check Pass when first', () => {
  const p = scoped('B', { chosen: ['B2'], setup: ['A1', 'B1'], install: 'reuse' });
  assert.match(p, /Setup rows: B1\. For each, first check its "Pass when" without doing the step\. If it holds, write GIVEN with what you checked\. If not, do the row as written and score it\./);
});

test('reuse replaces the start note of the run\'s first section with the reuse note', () => {
  const scope = { chosen: ['B2'], setup: ['A1', 'A2', 'A3', 'A4', 'A5'], install: 'reuse' };
  const a = scoped('A', scope, 'REUSE-NOTE');
  assert.match(a, /REUSE-NOTE/);
  assert.equal(a.includes(notes.start.A), false);
  assert.doesNotMatch(scoped('B', scope, 'REUSE-NOTE'), /REUSE-NOTE/);
  // Clean keeps the start note.
  assert.equal(scoped('A', { ...scope, install: 'clean' }, 'REUSE-NOTE').includes(notes.start.A), true);
});

test('a scoped section with no scoped rows has nothing to do', () => {
  assert.match(scoped('C', { chosen: ['B2'], setup: ['A1'], install: 'clean' }), /these rows, in order: \./);
});

test('a resumed section under reuse gets no preflight extra', () => {
  const scope = { chosen: ['B2'], setup: ['A1', 'A2', 'A3', 'A4', 'A5'], install: 'reuse' };
  const p = sectionPrompt({ dir: RUN, template, checklistMd, notes, letter: 'A', resultsMd: fresh, tried: true, scope, reuseNote: 'REUSE-NOTE' });
  assert.equal(p.includes(notes.resumeExtra.A.trim()), false);
  assert.match(p, /REUSE-NOTE/);
});

test('a watched run gives the browsers the headed switch and this screen; other servers get nothing', () => {
  const screen = { DISPLAY: ':0', XAUTHORITY: '/run/user/1000/xauth' };
  const cfg = mcpConfig(folder.settings.run, { CHECKOUT: `${RUN}/checkout`, RUN }, () => true, screen);
  assert.deepEqual(cfg.mcpServers['cu-browser'].env, { CU_BROWSER_OUT: `${RUN}/browser`, CU_BROWSER_HEADED: '1', DISPLAY: ':0', XAUTHORITY: '/run/user/1000/xauth' });
  assert.equal(cfg.mcpServers['cu-browser-2'].env.CU_BROWSER_HEADED, '1');
  assert.ok(!('env' in cfg.mcpServers['openldr-site']));
  assert.ok(!JSON.stringify(cfg).includes('"watch"'));
});

// The browsers start from this repo's own launcher, not the checkout's: a run tests a release tag,
// and a tag older than the headed switch would make --watch show nothing (2026-12-11, section R).
test('both browsers start from the tests repo launcher, which has the headed switch', () => {
  const launcher = fileURLToPath(new URL('../tools/cu-browser', import.meta.url));
  for (const k of ['cu-browser', 'cu-browser-2']) assert.equal(folder.settings.run.mcpServers[k].command, '{{TESTS}}/tools/cu-browser');
  assert.ok(statSync(launcher).mode & 0o100, 'the launcher is executable');
  const text = readFileSync(launcher, 'utf8');
  assert.match(text, /CU_BROWSER_HEADED/);
  assert.match(text, /@playwright\/mcp@0\.0\.80/);
});

test('with a row floor, each row counts the larger of its own limit and the floor', () => {
  const limits = { default: 15, E9: 90 };
  assert.equal(sectionMinutes(limits, ['A1', 'E9'], 60), 150);
  assert.equal(sectionMinutes(limits, ['A1', 'E9']), 105);
  assert.equal(sectionMinutes(limits, ['A1'], null), 15);
});
