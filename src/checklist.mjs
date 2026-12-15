// Reads a checklist file: "## <letter>. <title>" sections holding "| ID | Step | Pass when | Needs | ... |" tables.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { expandHome, isInside } from './paths.mjs';
import { cells, unescapeCell } from './table.mjs';

// The modes `claude --permission-mode` takes (claude 2.1.337 --help).
const CLAUDE_PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];

const ROW = /^\|\s*([A-Z][0-9]+)\s*\|/;
const SECTION = /^## ([A-Z])\. (.+)$/;
const ID = /^[A-Z][0-9]+$/;

export function parseChecklist(md) {
  const sections = [];
  const rows = new Map();
  let current = null;
  let header = null;
  const baselineNames = [];
  const problems = [];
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
      if (c.includes('Needs')) for (const n of c.slice(c.indexOf('Needs') + 1)) if (!baselineNames.includes(n)) baselineNames.push(n);
      continue;
    }
    const m = line.match(ROW);
    if (!m || !header) continue;
    const at = (name) => unescapeCell(c[header.indexOf(name)] ?? '');
    const baseline = {};
    if (header.includes('Needs')) for (const name of header.slice(header.indexOf('Needs') + 1)) baseline[name] = at(name);
    // Section Y names its step column "Goal".
    const step = header.includes('Step') ? at('Step') : at('Goal');
    const tokens = at('Needs').split(/[\s,]+/).filter(Boolean);
    for (const t of tokens) if (!ID.test(t)) problems.push(`${m[1]}: Needs holds "${t}", which is not a row ID`);
    if (rows.has(m[1])) problems.push(`${m[1]} is written twice`);
    rows.set(m[1], {
      id: m[1],
      section: current.letter,
      step,
      passWhen: at('Pass when'),
      needs: tokens.filter((x) => ID.test(x)),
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
    baselineNames,
    problems,
  };
}

const SETTINGS_KEYS = ['name', 'timeLimits', 'evidence', 'heldRows', 'baseline'];
const EVIDENCE_MODES = ['open', 'held', 'strict'];

// A checklist folder: checklist.md and settings.json.
export function loadChecklistFolder(dir) {
  // Each file is read once. The texts travel with the folder, so a run is made from exactly what was checked.
  const checklistText = readFileSync(join(dir, 'checklist.md'), 'utf8');
  const settingsText = readFileSync(join(dir, 'settings.json'), 'utf8');
  let sourceText = null;
  try { sourceText = readFileSync(join(dir, 'SOURCE.md'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const texts = { checklistText, settingsText, sourceText };
  const checklist = parseChecklist(checklistText);
  const settings = JSON.parse(settingsText);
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
  // clicks (optional): the buttons a row is expected to click, row -> names. Only the page reads it (click proof).
  if (settings.clicks !== undefined) {
    if (settings.clicks === null || typeof settings.clicks !== 'object' || Array.isArray(settings.clicks)) fail('clicks must be an object of row IDs to button names');
    for (const [id, names] of Object.entries(settings.clicks)) {
      if (!checklist.rows.has(id)) fail(`clicks names ${id}, which is not a checklist row`);
      if (!Array.isArray(names) || names.length === 0 || !names.every(text)) fail(`clicks ${id} must be a list of button names`);
    }
  }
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
  const failChecklist = (t) => { throw new Error(`${join(dir, 'checklist.md')}: ${t}`); };
  if (checklist.problems.length) failChecklist(checklist.problems[0]);
  checkNeeds(checklist, failChecklist);
  // Every column after Needs holds an earlier run's verdicts, so all of them are stripped before an
  // agent sees the checklist. The baseline column above is only the one the page compares with.
  const stripColumns = checklist.baselineNames;
  if (settings.run === undefined) return { dir, checklist, settings, stripColumns, brief: null, promptTemplate: null, ...texts };
  checkRun(settings.run, fail, checklist.ids);
  const brief = readPart(dir, 'brief.md');
  const promptTemplate = readPart(dir, 'section-prompt.md');
  return { dir, checklist, settings, stripColumns, brief, promptTemplate, ...texts };
}

// The placeholders a brief, a section prompt or the run settings may hold.
export const PLACEHOLDERS = ['CHECKOUT', 'RUN', 'TESTS', 'RESULTS', 'CHECKLIST', 'SECTION', 'ROWS_TO_DO', 'SECTION_NOTE',
  'ROWS', 'LOG', 'MODEL', 'ADMIT', 'FINISH', 'FIRST'];

const ENGINE_PLACEHOLDERS = ['MODEL_FILE', 'MMPROJ_FILE', 'KEY_FILE', 'STATE'];

function unknownPlaceholders(text) {
  return [...text.matchAll(/\{\{([^}]*)\}\}/g)].map((m) => m[1]).filter((k) => !PLACEHOLDERS.includes(k));
}

function readPart(dir, name) {
  const file = join(dir, name);
  if (!existsSync(file)) throw new Error(`${file}: missing; a checklist folder with a run block needs it`);
  const body = readFileSync(file, 'utf8');
  const bad = unknownPlaceholders(body);
  if (bad.length) throw new Error(`${file}: unknown placeholder {{${bad[0]}}}`);
  return body;
}

// Each Needs entry names an earlier row of the checklist, so no row can wait on itself or on a loop.
function checkNeeds(checklist, fail) {
  const at = new Map(checklist.ids.map((id, i) => [id, i]));
  for (const id of checklist.ids) {
    for (const need of checklist.rows.get(id).needs) {
      if (need === id) fail(`${id} needs itself`);
      if (!at.has(need)) fail(`${id} needs ${need}, which is not a row of the checklist`);
      if (at.get(need) > at.get(id)) fail(`${id} needs ${need}, which comes later in the checklist`);
    }
  }
}


function checkRun(run, fail, rowIds) {
  const text = (v) => typeof v === 'string' && v.trim() !== '';
  const checkPictureRows = (rows, at) => {
    if (rows !== undefined && (!Array.isArray(rows) || rows.some((id) => !rowIds.includes(id))
      || new Set(rows).size !== rows.length)) fail(`${at} requiresPicture must be a list of distinct checklist row IDs`);
  };
  if (run === null || typeof run !== 'object') fail('run must be an object');
  const agents = Object.entries(run.agents ?? {});
  if (agents.length === 0) fail('run agents must name at least one agent');
  for (const [name, a] of agents) {
    if (!text(a?.model)) fail(`run agents ${name} needs a model`);
    if (a.bin !== undefined && !text(a.bin)) fail(`run agents ${name} bin must be a command or a path`);
    if (name === 'local') {
      let ok = false;
      try { ok = /^https?:$/.test(new URL(a.url).protocol); } catch { /* not an address */ }
      if (!ok) fail('run agents local needs a url: the address of the model, such as http://127.0.0.1:18431/v1/chat/completions');
      if (a.stage !== undefined && a.stage !== 'a' && a.stage !== 'b') fail('run agents local stage must be "a" or "b"');
      if (a.start !== undefined && !(Array.isArray(a.start) && a.start.length > 0 && a.start.every(text))) fail('run agents local start must be a list of words: the command that starts the model engine');
      if (a.pictures !== undefined && typeof a.pictures !== 'boolean') fail('run agents local pictures must be true or false');
      checkPictureRows(a.requiresPicture, 'run agents local');
      // profiles: another engine and model for the same checklist, chosen with --model <name>.
      if (a.profiles !== undefined && (a.profiles === null || typeof a.profiles !== 'object' || Array.isArray(a.profiles))) fail('run agents local profiles must be an object of named profiles');
      for (const [pn, p] of Object.entries(a.profiles ?? {})) {
        const at = `run agents local profiles ${pn}`;
        let pok = false;
        try { pok = /^https?:$/.test(new URL(p?.url).protocol); } catch { /* not an address */ }
        if (!pok) fail(`${at} needs a url: the address of the model`);
        if (p.stage !== undefined && p.stage !== 'a' && p.stage !== 'b') fail(`${at} stage must be "a" or "b"`);
        if (p.start !== undefined && !(Array.isArray(p.start) && p.start.length > 0 && p.start.every(text))) fail(`${at} start must be a list of words: the command that starts the model engine`);
        if (p.pictures !== undefined && typeof p.pictures !== 'boolean') fail(`${at} pictures must be true or false`);
        checkPictureRows(p.requiresPicture, at);
      }
    }
    if (a.permissionMode !== undefined && (name !== 'claude' || !CLAUDE_PERMISSION_MODES.includes(a.permissionMode))) {
      fail(`run agents ${name} permissionMode must be one of ${CLAUDE_PERMISSION_MODES.join(', ')}, and only for claude`);
    }
  }
  const env = run.environment;
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (env !== undefined) {
    if (!isObject(env)) fail('run environment must be an object with lock and absent');
    if (!isObject(env.lock)) fail('run environment lock must be an object with folders and ports');
    const { folders, ports } = env.lock;
    if (!Array.isArray(folders) || !folders.every(text)) fail('run environment lock folders must be a list of paths');
    if (!Array.isArray(ports)) fail('run environment lock ports must be a list');
    for (const port of ports) {
      if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`run environment port ${JSON.stringify(port)} must be a whole number from 1 to 65535`);
    }
    const full = folders.map(expandHome);
    full.forEach((a, i) => full.forEach((b, j) => {
      if (i !== j && isInside(a, b)) fail(`run environment lock folder ${folders[i]} is inside ${folders[j]}; lock one of them`);
    }));
    if (env.absent !== undefined && !isObject(env.absent)) fail('run environment absent must be an object');
    const absent = env.absent ?? {};
    for (const key of ['paths', 'containersFrom']) {
      if (absent[key] !== undefined && (!Array.isArray(absent[key]) || !absent[key].every(text))) fail(`run environment absent ${key} must be a list of paths`);
    }
    // manual: what blocks a clean start but is never removed by this tool (the desktop app).
    if (env.manual !== undefined && (!Array.isArray(env.manual) || !env.manual.every(text))) fail('run environment manual must be a list of paths');
  }
  for (const [name, server] of Object.entries(run.mcpServers ?? {})) {
    if (!text(server?.command)) fail(`run mcpServers ${name} needs a command`);
  }
  if (run.notes === undefined || typeof run.notes.resume !== 'string') fail('run notes needs a resume text');
  if (run.notes.reuse !== undefined && typeof run.notes.reuse !== 'string') fail('run notes reuse must be a text');
  // The engine's start command has its own three placeholders, filled when the engine starts.
  const start = run.agents?.local?.start;
  const profiles = Object.entries(run.agents?.local?.profiles ?? {});
  const starts = [start ?? [], ...profiles.map(([, p]) => p?.start ?? [])];
  const rest = run.agents?.local === undefined ? run : { ...run, agents: { ...run.agents, local: {
    ...run.agents.local, start: undefined,
    profiles: Object.fromEntries(profiles.map(([n, p]) => [n, { ...p, start: undefined }])),
  } } };
  const bad = [
    ...unknownPlaceholders(JSON.stringify(rest)),
    ...starts.flatMap((st) => unknownPlaceholders(JSON.stringify(st)).filter((k) => !ENGINE_PLACEHOLDERS.includes(k))),
  ];
  if (bad.length) fail(`run holds an unknown placeholder {{${bad[0]}}}`);
}

// The run settings with a local profile merged in, when the model names one: the profile's engine, address and
// options replace the local agent's own, and the model is the profile's name. Otherwise the settings as they are.
export function withProfile(run, agent, model) {
  const a = run?.agents?.[agent];
  const p = agent === 'local' && model ? a?.profiles?.[model] : undefined;
  if (!p) return run;
  const { profiles, ...own } = a;
  return { ...run, agents: { ...run.agents, [agent]: { ...own, ...p, model } } };
}
