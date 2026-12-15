// The run folder: everything one run of a checklist reads and writes, pinned when the run starts.
// The agent sees the checklist without its earlier verdicts; the full one goes to the operator folder,
// which the agent is never pointed at.
import { mkdirSync, writeFileSync, readFileSync, renameSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildResults, stripChecklist } from './results.mjs';
import { expandHome, realPath, isInside } from './paths.mjs';
import { withProfile } from './checklist.mjs';

// Fills {{NAME}} placeholders that values names, and leaves the others for a later fill.
export function fill(text, values) {
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
}

const pad = (n) => String(n).padStart(2, '0');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'checklist';
const shellWord = (s) => (/^[A-Za-z0-9_/.,:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

// Pin the ti commands in the brief so the agent needs no PATH entry.
const tiCommand = (name) => `${shellWord(process.execPath)} ${shellWord(fileURLToPath(new URL('../bin/ti.mjs', import.meta.url)))} ${name}`;
export const admitCommand = () => tiCommand('admit');

// A pinned clone of the checkout at one commit. Returns the commit it holds.
export function gitClone(repo, commit, target) {
  execFileSync('git', ['clone', '--quiet', '--no-checkout', repo, target], { stdio: ['ignore', 'ignore', 'pipe'] });
  execFileSync('git', ['-C', target, 'checkout', '--quiet', '--detach', commit], { stdio: ['ignore', 'ignore', 'pipe'] });
  return execFileSync('git', ['-C', target, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

// The commit SOURCE.md says the checklist was copied at, or null for a checklist of this repo's own.
const sourceCommit = (text) => text?.match(/\bcommit\s+`([0-9a-f]{7,40})`/)?.[1] ?? null;

function writeJson(path, value) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

export function readRun(dir) {
  return JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
}

// The runner is the only writer of run.json. A crash mid-write leaves the old file whole.
export function writeRun(dir, patch) {
  const next = { ...readRun(dir), ...patch };
  writeJson(join(dir, 'run.json'), next);
  return next;
}

// Makes the run folder from the folder as loadChecklistFolder read it: its texts, never the files again.
// run.json says starting only once everything is in place; a startup that fails leaves it failed, with why.
// scope is null for a whole run, or { chosen, setup, install } from resolveScope; by is "local" or the Tailscale name.
// Until then run.json says preparing, with owner (the process making it), so a setup killed halfway, such as
// during a long clone, shows as failed and is never offered for resume.
export function createRunFolder({ folder, agent, model, runsRoot, operatorRoot, now = new Date(), clone = gitClone, admitCommand: admit = admitCommand(), scope = null, by = 'local', owner = null }) {
  const run = folder.settings.run;
  if (!run) throw new Error('this checklist has no run block, so it cannot be run');
  if (!Object.hasOwn(run.agents, agent)) throw new Error(`${agent} is not an agent of this checklist`);
  const runsReal = realPath(runsRoot);
  const operatorReal = realPath(operatorRoot);
  if (isInside(operatorReal, runsReal) || isInside(runsReal, operatorReal)) {
    throw new Error(`the operator folder may not overlap the runs folder: ${operatorRoot}, ${runsRoot}`);
  }
  mkdirSync(runsRoot, { recursive: true });
  mkdirSync(operatorRoot, { recursive: true, mode: 0o700 });
  const base = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}-${slug(folder.settings.name)}-${slug(agent)}`;
  let id;
  let dir;
  for (let n = 1; ; n += 1) {
    id = n === 1 ? base : `${base}-${n}`;
    dir = join(runsRoot, id);
    if (existsSync(join(operatorRoot, id))) continue;
    try { mkdirSync(dir); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  const operatorDir = join(operatorRoot, id);
  const record = {
    checklist: folder.settings.name,
    checklistSource: sourceCommit(folder.sourceText),
    agent,
    model,
    scope: scope ?? 'all',
    state: 'starting',
    startedAt: now.toISOString(),
    startedBy: by,
    checkoutCommit: null,
    preflight: null,
    sections: {},
    open: null,
  };
  try {
    // The page lists a run folder only once its checklist and settings are there, so they come first, then
    // the preparing record, before anything slow.
    writeFileSync(join(dir, 'checklist.md'), stripChecklist(folder.checklistText, folder.stripColumns));
    // The expected clicks stay out of the agent's copy: they go to the operator's folder below.
    const { clicks, ...agentSettings } = JSON.parse(folder.settingsText);
    // A local model that names a profile runs with that profile's engine: the copy holds it merged, so the
    // engine start, the tester and ti resume all read the same settings.
    const merged = withProfile(agentSettings.run, agent, model);
    const changed = merged !== agentSettings.run;
    if (changed) agentSettings.run = merged;
    writeFileSync(join(dir, 'settings.json'), clicks === undefined && !changed ? folder.settingsText : `${JSON.stringify(agentSettings, null, 2)}\n`);
    writeJson(join(dir, 'run.json'), { ...record, state: 'preparing', resumable: false, owner });
    mkdirSync(operatorDir, { mode: 0o700 });
    chmodSync(operatorDir, 0o700);
    writeFileSync(join(operatorDir, 'checklist.md'), folder.checklistText, { mode: 0o600 });
    if (clicks !== undefined) writeFileSync(join(operatorDir, 'clicks.json'), `${JSON.stringify(clicks, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(join(dir, 'results.md'), buildResults(folder.checklist));
    mkdirSync(join(dir, 'evidence'));
    const values = { RUN: dir, LOG: join(dir, 'progress.log'), MODEL: model, ADMIT: admit, FINISH: tiCommand('finish') };
    if (run.checkout) {
      const target = join(dir, 'checkout');
      record.checkoutCommit = clone(expandHome(run.checkout.repo), run.checkout.commit, target);
      values.CHECKOUT = target;
    }
    writeFileSync(join(dir, 'brief.md'), fill(folder.brief, values));
    // The section prompt is pinned too, with the run's own values, so every try and resume uses this one.
    writeFileSync(join(dir, 'section-prompt.md'), fill(folder.promptTemplate, values));
  } catch (e) {
    const why = String(e.message ?? e).split('\n')[0].slice(0, 300);
    try { writeJson(join(dir, 'run.json'), { ...record, state: 'failed', failure: `startup failed: ${why}` }); } catch { /* the original error says more */ }
    throw e;
  }
  writeJson(join(dir, 'run.json'), record);
  return { id, dir, operatorDir };
}
