import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function tmp() {
  return mkdtempSync(join(tmpdir(), 'ti-test-'));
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
