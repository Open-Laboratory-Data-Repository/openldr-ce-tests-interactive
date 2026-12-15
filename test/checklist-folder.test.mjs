import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { fixtureFolder } from './helpers.mjs';

const openldr = fileURLToPath(new URL('../checklists/openldr-ce', import.meta.url));

test('the OpenLDR checklist has 197 rows and roots A1 to A5', () => {
  const { checklist, settings } = loadChecklistFolder(openldr);
  assert.equal(checklist.ids.length, 197);
  assert.equal(new Set(checklist.ids).size, 197);
  assert.deepEqual(checklist.roots, ['A1', 'A2', 'A3', 'A4', 'A5']);
  assert.equal(checklist.sections.at(-1).letter, 'U');
  assert.equal(settings.timeLimits.E9, 90);
  assert.equal(settings.evidence, 'open');
  assert.equal(checklist.rows.get('A1').baseline.Claude, 'PASS');
});

test('every held row and time limit names a real row', () => {
  const { checklist, settings } = loadChecklistFolder(openldr);
  for (const id of settings.heldRows) assert.ok(checklist.rows.has(id), id);
  for (const id of Object.keys(settings.timeLimits).filter((k) => k !== 'default')) assert.ok(checklist.rows.has(id), id);
});

test('the OpenLDR settings name expected buttons for click proof', () => {
  const { settings } = loadChecklistFolder(openldr);
  assert.deepEqual(settings.clicks.K7, ['Save as dataset']);
});

test('loadChecklistFolder refuses an unknown evidence mode', () => {
  assert.throws(() => loadChecklistFolder(fixtureFolder({ evidence: 'shown' })), /settings\.json.*evidence/);
});

test('loadChecklistFolder refuses a missing key', () => {
  assert.throws(() => loadChecklistFolder(fixtureFolder({ baseline: undefined })), /settings\.json.*baseline/);
});

const bad = [
  ['heldRows is not a list', { heldRows: 'A2' }, /heldRows/],
  ['heldRows names no row', { heldRows: ['A2', 'Q7'] }, /heldRows.*Q7/],
  ['the default time limit is not a positive number', { timeLimits: { default: 0 } }, /timeLimits.*default/],
  ['a time limit names no row', { timeLimits: { default: 15, E9: 90 } }, /timeLimits.*E9/],
  ['a time limit is not a number', { timeLimits: { default: 15, A1: '90' } }, /timeLimits.*A1/],
  ['the name is empty', { name: '' }, /name/],
  ['the baseline column is not in the checklist', { baseline: { column: 'Gemini', label: 'x' } }, /baseline.*Gemini/],
  ['the baseline label is empty', { baseline: { column: 'Claude', label: '' } }, /baseline.*label/],
  ['clicks is not an object', { clicks: [] }, /clicks/],
  ['clicks names no row', { clicks: { Q7: ['Save'] } }, /clicks.*Q7/],
  ['clicks needs names', { clicks: { A2: [] } }, /clicks.*A2/],
  ['clicks holds an empty name', { clicks: { A2: [' '] } }, /clicks.*A2/],
];
for (const [what, overrides, message] of bad) {
  test(`loadChecklistFolder refuses settings where ${what}`, () => {
    assert.throws(() => loadChecklistFolder(fixtureFolder(overrides)), message);
  });
}

// Stage 2a, Task 2: checklist folders that can run.
import { readFileSync as readText } from 'node:fs';
import { runFolderFixture } from './helpers.mjs';
import { stripChecklist } from '../src/results.mjs';

const smoke = fileURLToPath(new URL('../checklists/smoke', import.meta.url));
const fill = (text, v) => text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in v ? v[k] : m));

test('a folder without a run block loads as watch only', () => {
  const f = loadChecklistFolder(fixtureFolder());
  assert.equal(f.settings.run, undefined);
  assert.equal(f.brief, null);
  assert.equal(f.promptTemplate, null);
});

test('the OpenLDR folder loads with its run block', () => {
  const f = loadChecklistFolder(openldr);
  assert.equal(f.settings.run.agents.claude.model, 'claude-sonnet-5-5');
  assert.equal(f.settings.run.agents.codex.model, 'gpt-6.2-sol');
  assert.equal(f.settings.run.agents.codex.bin, '/usr/lib/chatgpt/resources/codex');
  assert.equal(f.settings.run.agents.claude.permissionMode, 'bypassPermissions');
  assert.ok(f.settings.run.environment.lock.ports.includes(3100));
  assert.ok(f.settings.run.environment.lock.ports.includes(3443));
  assert.match(f.brief, /\{\{ADMIT\}\}/);
  assert.match(f.promptTemplate, /\{\{ROWS\}\}/);
});

test('the smoke folder loads with its run block', () => {
  const f = loadChecklistFolder(smoke);
  assert.deepEqual(f.checklist.ids, ['A1', 'A2', 'A3']);
  assert.deepEqual(f.checklist.roots, ['A1']);
  assert.deepEqual(f.checklist.rows.get('A3').needs, ['A1', 'A2']);
  assert.equal(f.settings.run.environment, undefined);
  assert.equal(f.settings.run.checkout, undefined);
  assert.deepEqual(f.settings.run.mcpServers, {});
  assert.equal(f.settings.evidence, 'open');
});

const badRun = [
  ['an agent has no model', { agents: { claude: {} } }, /agents.*claude.*model/],
  ['an agent bin is not a path', { agents: { codex: { model: 'm', bin: 3 } } }, /agents codex bin must be a command or a path/],
  ['no agent is named', { agents: {} }, /agents/],
  ['a permission mode Claude does not know', { agents: { claude: { model: 'm', permissionMode: 'yolo' } } }, /agents claude permissionMode/],
  ['a permission mode on codex', { agents: { codex: { model: 'm', permissionMode: 'bypassPermissions' } } }, /agents codex permissionMode/],
  ['a port is out of range', { environment: { lock: { folders: [], ports: [70000] } } }, /port.*70000/],
  ['a port is not a whole number', { environment: { lock: { folders: [], ports: ['8081'] } } }, /port.*8081/],
  ['an MCP server has no command', { mcpServers: { x: { args: [] } } }, /mcpServers.*x.*command/],
  ['a placeholder is unknown', { addDirs: ['{{HOME}}'] }, /placeholder.*HOME/],
  ['one locked folder is inside another', { environment: { lock: { folders: ['~/a', '~/a/b'], ports: [] } } }, /~\/a\/b.*inside.*~\/a/],
];
for (const [what, run, message] of badRun) {
  test(`a run block is refused where ${what}`, () => {
    assert.throws(() => loadChecklistFolder(runFolderFixture({ run })), message);
  });
}

test('an unknown placeholder in the brief is refused', () => {
  assert.throws(() => loadChecklistFolder(runFolderFixture({ brief: 'see {{SECRET}}' })), /brief\.md.*placeholder.*SECRET/);
});

test('a run block without its brief or section prompt is refused', () => {
  assert.throws(() => loadChecklistFolder(runFolderFixture({ brief: null })), /brief\.md/);
  assert.throws(() => loadChecklistFolder(runFolderFixture({ prompt: null })), /section-prompt\.md/);
});

const table = (rows) => `## A. One\n\n| ID | Step | Pass when | Needs | Claude |\n|--|--|--|--|--|\n${rows}\n`;
const needsCases = [
  ['names no row', '| A1 | x | y | | PASS |\n| A2 | x | y | Q9 | PASS |', /A2.*Q9.*not a row/],
  ['names a later row', '| A1 | x | y | A2 | PASS |\n| A2 | x | y | | PASS |', /A1.*A2.*later/],
  ['names itself', '| A1 | x | y | A1 | PASS |', /A1.*itself/],
];
for (const [what, rows, message] of needsCases) {
  test(`a Needs entry that ${what} refuses the folder`, () => {
    assert.throws(() => loadChecklistFolder(runFolderFixture({ checklist: table(rows), settings: { heldRows: [] } })), message);
  });
}

test('the OpenLDR brief names no fixed kit path', () => {
  const { brief } = loadChecklistFolder(openldr);
  // The do-not-open list may name ~/cli-run/; no file of this run may live there.
  assert.doesNotMatch(brief, /~\/cli-run\/(results|checklist|evidence|claude-cli)|claude-cli\.log|cu-runs\/(claude|codex)/);
  assert.match(brief, /Do not open[^]*~\/cli-run\//);
});

// The prompt as Task 9 fills it, with a fake run folder.
function filledPrompt(letter) {
  const f = loadChecklistFolder(openldr);
  const run = '/runs/2026-12-08-1200-openldr-claude';
  const section = f.checklist.sections.find((s) => s.letter === letter);
  const stripped = stripChecklist(readText(new URL('../checklists/openldr-ce/checklist.md', import.meta.url), 'utf8'), f.stripColumns);
  const rows = stripped.split('\n').filter((l) => section.ids.some((id) => l.startsWith(`| ${id} |`))).join('\n');
  const values = {
    RUN: run, LOG: `${run}/progress.log`, CHECKOUT: `${run}/checkout`, MODEL: 'claude-sonnet-5-5',
    ADMIT: 'ti admit', FINISH: 'ti finish', RESULTS: `${run}/results.md`, CHECKLIST: `${run}/checklist.md`,
    SECTION: `${section.letter}. ${section.title}`, ROWS_TO_DO: section.ids.join(', '), SECTION_NOTE: '', ROWS: rows,
  };
  return { f, text: fill(f.promptTemplate, values) + '\n' + fill(f.brief, values), run, section };
}

test('the filled OpenLDR prompt for section C names this run\'s results, log and evidence, and never ~/cli-run', () => {
  const { text, run } = filledPrompt('C');
  assert.ok(text.includes(`${run}/results.md`));
  assert.ok(text.includes(`${run}/progress.log`));
  assert.ok(text.includes(`${run}/evidence/`));
  assert.ok(text.includes(`${run}/checklist.md`));
  assert.ok(text.includes(`${run}/brief.md`));
  assert.doesNotMatch(text, /~\/cli-run\/(results|checklist|evidence|claude-cli)|\{\{[A-Z_]+\}\}/);
});

test('the filled prompt holds the kit\'s row rules word for word', () => {
  const { text } = filledPrompt('C');
  for (const rule of [
    'Do not ask for help: anything that needs the operator scores FAIL.',
    'Nobody helps during the run. A row that needs the operator scores FAIL.',
    '`PASS`, `FAIL: ...`, `BUG: ...`, `BLOCKED by <id> (<cause>)`',
    '`<time> END <row> <PASS|FAIL|BUG|BLOCKED>` when you score it;',
    'Never wait without a limit.',
    'Write a `|` inside a cell as `\\|`.',
    'If a root row (A1 to A5) scores FAIL\nor BUG, stop there and write the reason in "Stopped at".',
  ]) assert.ok(text.includes(rule), rule);
});

test('the filled prompt holds no baseline column and no earlier run\'s note', () => {
  const { f, text, section } = filledPrompt('C');
  for (const id of section.ids) {
    for (const note of Object.values(f.checklist.rows.get(id).baseline)) {
      if (note.length > 12) assert.ok(!text.includes(note), `${id} baseline note leaked`);
    }
  }
  assert.doesNotMatch(text, /\| Claude \||\| Codex \|/);
});

test('section A\'s start note is the preflight, and its resume note is a separate text', () => {
  const { notes } = loadChecklistFolder(openldr).settings.run;
  assert.match(notes.start.A, /^Before A1, do the preflight/);
  assert.doesNotMatch(notes.resume, /preflight/);
  assert.match(notes.resume, /^An earlier session stopped inside this section\. Before you score \{\{FIRST\}\}/);
  assert.match(notes.resumeExtra.A, /^ If "Where a run is" shows no preflight result/);
});

test('every baseline column of the checklist is stripped, whatever the settings name', () => {
  const custom = '## A. One\n\n| ID | Step | Pass when | Needs | Gemini | Mine |\n|--|--|--|--|--|--|\n| A1 | x | y | | PASS (note g) | FAIL (note m) |\n';
  const f = loadChecklistFolder(runFolderFixture({ checklist: custom, settings: { heldRows: [], baseline: { column: 'Gemini', label: 'G' } } }));
  assert.deepEqual(f.stripColumns, ['Gemini', 'Mine']);
  assert.doesNotMatch(stripChecklist(custom, f.stripColumns), /note g|note m/);
});

test('baseline columns from every table header count, not only the first', () => {
  const two = '## A. One\n\n| ID | Step | Pass when | Needs | Claude |\n|--|--|--|--|--|\n| A1 | x | y | | PASS |\n\n## B. Two\n\n| ID | Goal | Pass when | Needs | Claude | Codex |\n|--|--|--|--|--|--|\n| B1 | x | y | | PASS | FAIL (old) |\n';
  const f = loadChecklistFolder(runFolderFixture({ checklist: two, settings: { heldRows: [] } }));
  assert.deepEqual(f.stripColumns, ['Claude', 'Codex']);
});

test('the OpenLDR and smoke folders strip their own baseline columns', () => {
  assert.deepEqual(loadChecklistFolder(openldr).stripColumns, ['Claude', 'Codex']);
  assert.deepEqual(loadChecklistFolder(smoke).stripColumns, ['Example']);
});

test('a Needs cell with a token that is not a row ID refuses the folder', () => {
  const rows = '| A1 | x | y | | PASS |\n| A2 | x | y | A1 and more | PASS |';
  assert.throws(() => loadChecklistFolder(runFolderFixture({ checklist: table(rows), settings: { heldRows: [] } })), /A2.*Needs.*and/);
});

test('a row ID written twice refuses the folder', () => {
  const rows = '| A1 | x | y | | PASS |\n| A1 | again | y | | PASS |';
  assert.throws(() => loadChecklistFolder(runFolderFixture({ checklist: table(rows), settings: { heldRows: [] } })), /A1.*twice/);
});

const badEnv = [
  ['environment is not an object', 'x', /environment/],
  ['the lock block is missing', { absent: { paths: [] } }, /environment lock/],
  ['lock folders is not a list', { lock: { folders: '~/a', ports: [] } }, /lock folders/],
  ['lock ports is missing', { lock: { folders: [] } }, /lock ports/],
  ['absent is not an object', { lock: { folders: [], ports: [] }, absent: ['~/a'] }, /absent/],
  ['absent paths is not a list', { lock: { folders: [], ports: [] }, absent: { paths: '~/a' } }, /absent paths/],
];
for (const [what, environment, message] of badEnv) {
  test(`a run block is refused where ${what}`, () => {
    assert.throws(() => loadChecklistFolder(runFolderFixture({ run: { environment } })), message);
  });
}

test('a reuse note that is not a text is refused', () => {
  const notes = (reuse) => ({ notes: { start: {}, resume: 'r {{FIRST}}', resumeExtra: {}, reuse } });
  assert.throws(() => loadChecklistFolder(runFolderFixture({ run: notes(5) })), /run notes reuse must be a text/);
  assert.doesNotThrow(() => loadChecklistFolder(runFolderFixture({ run: notes('Reuse it.') })));
});

test('both shipped checklists carry a reuse note', () => {
  assert.match(loadChecklistFolder(openldr).settings.run.notes.reuse, /^This run reuses the install in ~\/cu-test\. .*Do not do the preflight in "Before each run"\.$/);
  const smoke = fileURLToPath(new URL('../checklists/smoke', import.meta.url));
  assert.equal(loadChecklistFolder(smoke).settings.run.notes.reuse, 'This run reuses what an earlier run left.');
});

test('an environment manual list that is not a list of paths is refused', () => {
  const environment = (manual) => ({ lock: { folders: [], ports: [] }, manual });
  assert.throws(() => loadChecklistFolder(runFolderFixture({ run: { environment: environment('~/app') } })), /run environment manual must be a list of paths/);
  assert.throws(() => loadChecklistFolder(runFolderFixture({ run: { environment: environment([3]) } })), /run environment manual must be a list of paths/);
  assert.doesNotThrow(() => loadChecklistFolder(runFolderFixture({ run: { environment: environment(['~/app']) } })));
});

test('the OpenLDR checklist names the desktop app as manual', () => {
  assert.deepEqual(loadChecklistFolder(openldr).settings.run.environment.manual, ['~/.local/share/openldr-desktop', '~/.local/bin/openldr-standalone']);
});
