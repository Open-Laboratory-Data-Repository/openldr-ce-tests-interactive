import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Scratch folders made by this test process; removed when it exits, so runs do not fill /tmp.
const made = [];
process.on('exit', () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

export function tmp() {
  const dir = mkdtempSync(join(tmpdir(), 'ti-test-'));
  made.push(dir);
  return dir;
}

const fixtureChecklist = new URL('./fixtures/checklist.md', import.meta.url);

// A checklist folder holding the fixture checklist and full settings, with overrides on top.
export function fixtureFolder(overrides = {}) {
  const dir = tmp();
  writeFileSync(join(dir, 'checklist.md'), readFileSync(fixtureChecklist, 'utf8'));
  const settings = {
    name: 'Fixture',
    timeLimits: { default: 15 },
    evidence: 'open',
    heldRows: ['A2'],
    baseline: { column: 'Claude', label: 'Dec 4 Claude' },
    ...overrides,
  };
  for (const [k, v] of Object.entries(settings)) if (v === undefined) delete settings[k];
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings, null, 2));
  return dir;
}

// A fake /proc with one numbered folder per command line.
// An entry is a command line, or { cmd, cwd } to give the process a working folder.
export function fakeProc(cmdlines) {
  const dir = tmp();
  cmdlines.forEach((entry, i) => {
    const { cmd, cwd } = typeof entry === 'string' ? { cmd: entry } : entry;
    mkdirSync(join(dir, String(100 + i)));
    writeFileSync(join(dir, String(100 + i), 'cmdline'), cmd);
    if (cwd) symlinkSync(cwd, join(dir, String(100 + i), 'cwd'));
  });
  return dir;
}

// A runnable checklist folder: the fixture folder plus a run block, a brief and a section prompt.
// run is merged over a minimal valid run block; brief and prompt replace the default texts.
export function runFolderFixture({ run = {}, brief = 'Brief for {{RUN}}.\n', prompt = 'Do {{ROWS_TO_DO}}.\n', checklist, settings = {} } = {}) {
  const dir = fixtureFolder(settings);
  if (checklist !== undefined) writeFileSync(join(dir, 'checklist.md'), checklist);
  const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  s.run = { agents: { claude: { model: 'm' } }, notes: { start: {}, resume: 'r {{FIRST}}', resumeExtra: {} }, ...run };
  for (const [k, v] of Object.entries(s.run)) if (v === undefined) delete s.run[k];
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(s, null, 2));
  if (brief !== null) writeFileSync(join(dir, 'brief.md'), brief);
  if (prompt !== null) writeFileSync(join(dir, 'section-prompt.md'), prompt);
  return dir;
}

const RUN_CHECKLIST = `# Mini

## A. Root

| ID | Step | Pass when | Needs | Claude |
|----|------|-----------|-------|--------|
| A1 | **root** Do a. | a | | PASS |
| A2 | Do b. | b | A1 | PASS |
`;

// A run folder as ti run makes it, under runsRoot, with its operator copy under operatorRoot.
// lines: raw events.jsonl lines (objects are written as JSON). record: run.json fields on top.
export async function fixtureRunFolder({ runsRoot, operatorRoot, agent = 'claude', lines = [], record = {}, evidence = {}, now = new Date('2026-12-08T10:00:00'), evidenceMode = 'open' } = {}) {
  const { loadChecklistFolder } = await import('../src/checklist.mjs');
  const { createRunFolder, writeRun } = await import('../src/run-folder.mjs');
  const src = tmp();
  writeFileSync(join(src, 'checklist.md'), RUN_CHECKLIST);
  writeFileSync(join(src, 'settings.json'), JSON.stringify({
    name: 'Mini', timeLimits: { default: 15 }, evidence: evidenceMode, heldRows: ['A1'], baseline: { column: 'Claude', label: 'Dec 4 Claude' },
    run: { agents: { claude: { model: 'claude-sonnet-5-5' }, codex: { model: 'gpt-6.2-sol' } }, addDirs: [], allowedTools: [], mcpServers: {}, notes: { start: {}, resume: 'x', resumeExtra: {} } },
  }));
  writeFileSync(join(src, 'brief.md'), 'Brief\n');
  writeFileSync(join(src, 'section-prompt.md'), 'Section\n');
  const model = agent === 'codex' ? 'gpt-6.2-sol' : 'claude-sonnet-5-5';
  const made = createRunFolder({ folder: loadChecklistFolder(src), agent, model, runsRoot, operatorRoot, now, clone: () => 'abc' });
  writeRun(made.dir, { state: 'running', resumable: true, owner: { pid: 111, bootId: 'boot', start: 1 }, ...record });
  if (lines.length) writeFileSync(join(made.dir, 'events.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
  // Dated 1 minute back, so the files are past the evidence quiet time.
  const past = new Date(Date.now() - 60000);
  for (const [name, bytes] of Object.entries(evidence)) {
    writeFileSync(join(made.dir, 'evidence', name), bytes);
    utimesSync(join(made.dir, 'evidence', name), past, past);
  }
  return made;
}

// Writes an evidence file dated 1 minute back, past the evidence quiet time.
export function writeEvidence(path, bytes) {
  writeFileSync(path, bytes);
  const past = new Date(Date.now() - 60000);
  utimesSync(path, past, past);
}
