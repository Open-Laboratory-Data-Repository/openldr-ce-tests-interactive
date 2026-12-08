import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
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
export function fakeProc(cmdlines) {
  const dir = tmp();
  cmdlines.forEach((line, i) => {
    mkdirSync(join(dir, String(100 + i)));
    writeFileSync(join(dir, String(100 + i), 'cmdline'), line);
  });
  return dir;
}
