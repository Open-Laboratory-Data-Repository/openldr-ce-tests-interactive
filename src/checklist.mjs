// Reads a checklist file: "## <letter>. <title>" sections holding "| ID | Step | Pass when | Needs | ... |" tables.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cells, unescapeCell } from './table.mjs';

const ROW = /^\|\s*([A-Z][0-9]+)\s*\|/;
const SECTION = /^## ([A-Z])\. (.+)$/;
const ID = /^[A-Z][0-9]+$/;

export function parseChecklist(md) {
  const sections = [];
  const rows = new Map();
  let current = null;
  let header = null;
  let baselineNames = null;
  for (const line of md.split('\n')) {
    const h = line.match(SECTION);
    if (h) {
      current = { letter: h[1], title: h[2].trim(), ids: [] };
      sections.push(current);
      header = null;
      continue;
    }
    if (line.startsWith('## ')) { current = null; continue; }
    if (!current || !line.startsWith('|')) continue;
    const c = cells(line);
    if (c[0] === 'ID') {
      header = c;
      if (!baselineNames && c.includes('Needs')) baselineNames = c.slice(c.indexOf('Needs') + 1);
      continue;
    }
    const m = line.match(ROW);
    if (!m || !header) continue;
    const at = (name) => unescapeCell(c[header.indexOf(name)] ?? '');
    const baseline = {};
    if (header.includes('Needs')) for (const name of header.slice(header.indexOf('Needs') + 1)) baseline[name] = at(name);
    // Section Y names its step column "Goal".
    const step = header.includes('Step') ? at('Step') : at('Goal');
    rows.set(m[1], {
      id: m[1],
      section: current.letter,
      step,
      passWhen: at('Pass when'),
      needs: at('Needs').split(/[\s,]+/).filter((x) => ID.test(x)),
      root: step.includes('**root**'),
      baseline,
    });
    current.ids.push(m[1]);
  }
  const kept = sections.filter((s) => s.ids.length > 0);
  const ids = kept.flatMap((s) => s.ids);
  return {
    sections: kept,
    rows,
    ids,
    roots: ids.filter((id) => rows.get(id).root),
    baselineNames: baselineNames ?? [],
  };
}

const SETTINGS_KEYS = ['name', 'timeLimits', 'evidence', 'heldRows', 'baseline'];
const EVIDENCE_MODES = ['open', 'held', 'strict'];

// A checklist folder: checklist.md and settings.json.
export function loadChecklistFolder(dir) {
  const checklist = parseChecklist(readFileSync(join(dir, 'checklist.md'), 'utf8'));
  const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  for (const key of SETTINGS_KEYS) {
    if (settings[key] === undefined) throw new Error(`${join(dir, 'settings.json')}: missing key ${key}`);
  }
  const fail = (text) => { throw new Error(`${join(dir, 'settings.json')}: ${text}`); };
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  const minutes = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (!EVIDENCE_MODES.includes(settings.evidence)) {
    fail(`evidence must be ${EVIDENCE_MODES.join(', ')}, not ${settings.evidence}`);
  }
  if (!text(settings.name)) fail('name must be a nonempty string');
  if (!Array.isArray(settings.heldRows)) fail('heldRows must be a list of row IDs');
  for (const id of settings.heldRows) if (!checklist.rows.has(id)) fail(`heldRows names ${id}, which is not a checklist row`);
  if (!minutes(settings.timeLimits.default)) fail('timeLimits default must be a positive number of minutes');
  for (const [id, v] of Object.entries(settings.timeLimits)) {
    if (id === 'default') continue;
    if (!checklist.rows.has(id)) fail(`timeLimits names ${id}, which is not a checklist row`);
    if (!minutes(v)) fail(`timeLimits ${id} must be a positive number of minutes`);
  }
  if (!text(settings.baseline.column) || !checklist.baselineNames.includes(settings.baseline.column)) {
    fail(`baseline column ${settings.baseline.column} is not a column of the checklist`);
  }
  if (!text(settings.baseline.label)) fail('baseline label must be a nonempty string');
  return { dir, checklist, settings };
}
