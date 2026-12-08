// Builds a RunView from the folder of a run made by the openldr_ce kit (~/cli-run). Read only.
// The view itself is built by run-view.mjs, shared with run folders.
import { readFileSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parseChecklist } from './checklist.mjs';
import { whereRunIs } from './results.mjs';
import { parseProgress } from './progress.mjs';
import { bounded, reader, buildView, reviewsOf } from './run-view.mjs';

export { evidenceName } from './run-view.mjs';

const QUIET_MS = 30 * 60000;
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\s+(.*)$/;

// The run's identity, from the full Model and Started lines of results.md (not the cut display values).
// A release is tied to it, so a new run in the same folder never inherits an approval. Null when either
// line is empty or the file cannot be read.
export function kitRunIdentity(dir) {
  let md;
  try { md = readFileSync(join(dir, 'results.md'), 'utf8'); } catch { return null; }
  return identityOf(md);
}

// The run identity a results file names: its exact model and start time. Null without both.
function identityOf(md) {
  const meta = whereRunIs(md);
  const model = (meta['Model (exact ID)'] ?? '').trim();
  const started = (meta['Started (date, time)'] ?? '').trim();
  if (!model || !started) return null;
  return 'kit:' + createHash('sha256').update(JSON.stringify([model, started])).digest('hex').slice(0, 16);
}

// True when a kit runner process is alive. With dir, only a runner whose working folder is that kit folder
// counts, so watching another folder never borrows a live run. Reads /proc only; never signals anything.
export function kitAlive({ procRoot = '/proc', dir } = {}) {
  let want = null;
  if (dir !== undefined) { try { want = realpathSync(dir); } catch { return false; } }
  let pids;
  try { pids = readdirSync(procRoot).filter((p) => /^\d+$/.test(p)); } catch { return false; }
  for (const pid of pids) {
    try {
      const cmd = readFileSync(join(procRoot, pid, 'cmdline'), 'utf8');
      if (!/(^|[\0/])run-(all|section)\.sh(\0|$)/.test(cmd)) continue;
      if (want === null || realpathSync(join(procRoot, pid, 'cwd')) === want) return true;
    } catch { /* the process ended while we looked, or its folder cannot be read */ }
  }
  return false;
}

function stamped(text) {
  return text.split('\n').map((l) => l.match(STAMP)).filter(Boolean).map(([, t, rest]) => ({ t, rest }));
}

// Each "<t> section X start ..." to "<t> section X end ..." block of a section output becomes one say event.
function sectionSays(text, letter) {
  const out = [];
  let body = null;
  for (const raw of text.split('\n')) {
    const m = raw.match(STAMP);
    if (m && new RegExp(`^section ${letter} start\\b`).test(m[2])) { body = []; continue; }
    if (m && new RegExp(`^section ${letter} end\\b`).test(m[2])) {
      const said = (body ?? []).join('\n').trim();
      if (said) out.push({ t: m[1], kind: 'say', row: null, text: bounded(said) });
      body = null;
      continue;
    }
    if (body) body.push(raw);
  }
  return out;
}

// reviewDirFor(run) names the review folder of a kit run identity. The identity comes from the same read of
// results.md as the view, so the view, its review folder and the reviewRun a form sends back all name one run.
export function loadKitRun({ dir, folder, now = new Date(), alive = kitAlive({ dir }), reviewDirFor = null }) {
  const { checklist, settings } = folder;
  const problems = [];
  const present = existsSync(join(dir, 'results.md'));
  const read = reader(dir, problems);
  const resultsMd = present ? read('results.md') : '';
  const progress = parseProgress(present ? read('claude-cli.log') : '');
  const runner = stamped(present ? read('runner.txt') : '');
  const meta = whereRunIs(resultsMd);
  const theirs = parseChecklist(present ? read('checklist.md') : '');

  const lastRunner = runner.at(-1)?.rest ?? '';
  const lastLog = progress.lines.filter((l) => l.t).at(-1)?.t;
  const stoppedAt = (meta['Stopped at (if stopped)'] ?? '').trim();
  let state = 'idle';
  if (!present) state = 'missing';
  else if (/^run finished$/.test(lastRunner) || progress.runEnd !== null) state = 'finished';
  else if (/^stopped: /.test(lastRunner) || stoppedAt !== '') state = 'stopped';
  else if (alive || (lastLog && now - new Date(lastLog) < QUIET_MS)) state = 'running';
  const ended = state === 'finished' || state === 'stopped';

  const feed = [
    ...progress.lines.filter((l) => l.t).map((l) => ({
      t: l.t, kind: 'log', row: l.row, text: bounded([l.type, l.row, l.text].filter(Boolean).join(' ')),
    })),
    ...runner.map((l) => ({ t: l.t, kind: 'system', row: null, text: bounded(l.rest) })),
  ];
  if (present) for (const s of checklist.sections) feed.push(...sectionSays(read(`section-${s.letter}.out`), s.letter));

  const reviewRun = present ? identityOf(resultsMd) : null;
  const reviewDir = reviewRun && reviewDirFor ? reviewDirFor(reviewRun) : null;
  return { ...buildView({ id: 'kit', kind: 'kit', dir, checklist, settings, present, resultsMd, progress, theirs, state, ended, feed, problems, now, reviews: reviewsOf(reviewDir, problems) }), reviewRun };
}
