// Builds a RunView from the folder of a run made by the openldr_ce kit (~/cli-run). Read only.
import { readFileSync, readdirSync, existsSync, realpathSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { parseChecklist } from './checklist.mjs';
import { readScores, problems as resultProblems, whereRunIs, scoreKind } from './results.mjs';
import { parseProgress } from './progress.mjs';
import { cleanText } from './clean.mjs';

const QUIET_MS = 30 * 60000;
const FEED_MAX = 300;
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\s+(.*)$/;
const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const POINTS = { pass: 1, fail: -1 };
const TEXT_MAX = 4000;
const LABEL_MAX = 60;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// Bounded text for the page: cleaned, and cut with a note when long.
function bounded(text, max = TEXT_MAX) {
  const t = cleanText(text);
  return t.length <= max ? t : `${t.slice(0, max)} (cut, ${t.length - max} more characters)`;
}

// Evidence names are agent-written and may hold short secrets, so the page never sees them. It gets an
// opaque reference, keyed by a secret of this process so a short name cannot be guessed back from it, and
// a generic label. A reference names one file: a new or removed file never moves it to another.
// The server turns a reference back into a name with evidenceName. Names with other characters are not listed.
const REF_KEY = randomBytes(32);
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const TEXT = new Set(['.txt', '.log', '.md']);
const refOf = (id, name) => `${id}-${createHmac('sha256', REF_KEY).update(name).digest('hex').slice(0, 16)}`;

function labelled(id, names) {
  const n = { Screenshot: 0, 'Text evidence': 0, File: 0 };
  return names.map((name) => {
    const ext = extname(name).toLowerCase();
    const kind = IMAGE.has(ext) ? 'Screenshot' : TEXT.has(ext) ? 'Text evidence' : 'File';
    n[kind] += 1;
    return { ref: refOf(id, name), label: `${kind} ${n[kind]}` };
  });
}

function evidenceByRow(dir, ids) {
  let names = [];
  try { names = readdirSync(join(dir, 'evidence')).filter((n) => SAFE_NAME.test(n)).sort(); } catch { /* none yet */ }
  const out = new Map();
  for (const id of ids) out.set(id, names.filter((f) => f.startsWith(`${id}-`) || f.startsWith(`${id}.`)));
  return out;
}

export function evidenceName(dir, ref, ids) {
  const m = /^([A-Z][0-9]+)-[0-9a-f]{16}$/.exec(String(ref));
  if (!m || !ids.includes(m[1])) return null;
  return evidenceByRow(dir, [m[1]]).get(m[1]).find((name) => refOf(m[1], name) === ref) ?? null;
}

// The run's identity, from the full Model and Started lines of results.md (not the cut display values).
// A release is tied to it, so a new run in the same folder never inherits an approval. Null when either
// line is empty or the file cannot be read.
export function kitRunIdentity(dir) {
  let md;
  try { md = readFileSync(join(dir, 'results.md'), 'utf8'); } catch { return null; }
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

// Reads a file of the run. A missing file is empty; any other failure is a problem.
function reader(dir, problems) {
  return (name) => {
    try { return readFileSync(join(dir, name), 'utf8'); } catch (e) {
      if (e.code !== 'ENOENT') problems.push(`${name}: could not be read (${e.code})`);
      return '';
    }
  };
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

function baselineScore(ids, rows, column) {
  let score = 0;
  let covers = 0;
  for (const id of ids) {
    const kind = scoreKind(rows.get(id)?.baseline[column] ?? '');
    if (!SCORED.includes(kind)) continue;
    covers += 1;
    score += POINTS[kind] ?? 0;
  }
  return { score, covers };
}

export function loadKitRun({ dir, folder, now = new Date(), alive = kitAlive({ dir }) }) {
  const { checklist, settings } = folder;
  const problems = [];
  const present = existsSync(join(dir, 'results.md'));
  const read = reader(dir, problems);
  const resultsMd = present ? read('results.md') : '';
  const progress = parseProgress(present ? read('claude-cli.log') : '');
  const runner = stamped(present ? read('runner.txt') : '');
  const meta = whereRunIs(resultsMd);
  const scores = readScores(resultsMd);

  // The run's own checklist copy is what the agent read, so its words win. A row it words differently,
  // or cannot vouch for (no copy, or the row is not in it), leaves the baseline comparison and shows the
  // imported words.
  const theirs = parseChecklist(present ? read('checklist.md') : '');
  const unverified = new Set();
  if (present) {
    problems.push(...resultProblems(resultsMd, checklist.ids));
    for (const id of progress.noEnd) problems.push(`${id}: no END line`);
    for (const id of theirs.ids) if (!checklist.rows.has(id)) problems.push(`${id}: in the run's checklist but not in this one`);
    if (theirs.ids.length === 0) problems.push("checklist.md: the run's own checklist is missing");
    for (const id of checklist.ids) {
      const a = checklist.rows.get(id);
      const b = theirs.rows.get(id);
      if (!b) {
        unverified.add(id);
        if (theirs.ids.length > 0) problems.push(`${id}: not in the run's checklist`);
      } else if (a.step !== b.step || a.passWhen !== b.passWhen || a.needs.join() !== b.needs.join()) {
        unverified.add(id);
        problems.push(`${id}: the run's checklist words it differently`);
      }
    }
  }
  const wording = (id) => theirs.rows.get(id) ?? checklist.rows.get(id);

  const evidence = evidenceByRow(dir, checklist.ids);

  const lastRunner = runner.at(-1)?.rest ?? '';
  const lastLog = progress.lines.filter((l) => l.t).at(-1)?.t;
  const stoppedAt = (meta['Stopped at (if stopped)'] ?? '').trim();
  let state = 'idle';
  if (!present) state = 'missing';
  else if (/^run finished$/.test(lastRunner) || progress.runEnd !== null) state = 'finished';
  else if (/^stopped: /.test(lastRunner) || stoppedAt !== '') state = 'stopped';
  else if (alive || (lastLog && now - new Date(lastLog) < QUIET_MS)) state = 'running';
  const ended = state === 'finished' || state === 'stopped';

  const openRaw = progress.open && checklist.rows.has(progress.open.id) ? progress.open : null;
  const open = ended ? null : openRaw;
  const kindOf = (id) => (scores.has(id) ? scoreKind(scores.get(id).score) : 'empty');
  const stateOf = (id) => {
    if (open?.id === id) return 'open';
    if (ended && openRaw?.id === id && kindOf(id) === 'empty') return 'interrupted';
    const kind = kindOf(id);
    if (kind !== 'empty') return kind;
    // The log says the row ended, but its score is not in the results file yet.
    return progress.rows.get(id)?.endedAt ? 'ended' : 'todo';
  };

  const rows = checklist.ids.map((id) => {
    const row = wording(id);
    const s = scores.get(id) ?? { score: '', via: '', note: '' };
    const p = progress.rows.get(id);
    return {
      id,
      section: checklist.rows.get(id).section,
      step: bounded(row.step),
      passWhen: bounded(row.passWhen),
      root: checklist.rows.get(id).root,
      state: stateOf(id),
      score: bounded(s.score),
      via: bounded(s.via, LABEL_MAX),
      note: bounded(s.note),
      startedAt: p?.startedAt ?? null,
      endedAt: p?.endedAt ?? null,
      noEnd: progress.noEnd.includes(id),
      evidence: labelled(id, evidence.get(id)),
    };
  });

  const counts = { pass: 0, fail: 0, bug: 0, blocked: 0, given: 0 };
  const scoredIds = [];
  let cliOnly = 0;
  for (const id of checklist.ids) {
    const kind = kindOf(id);
    if (!SCORED.includes(kind)) continue;
    counts[kind] += 1;
    scoredIds.push(id);
    const via = scores.get(id).via.split('+').map((v) => v.trim()).filter(Boolean);
    if (via.length > 0 && via.every((v) => v === 'MCP' || v === 'CLI')) cliOnly += 1;
  }
  const agent = counts.pass - counts.fail;
  const base = baselineScore(scoredIds.filter((id) => !unverified.has(id)), checklist.rows, settings.baseline.column);

  let current = null;
  if (open) {
    const row = wording(open.id);
    const limitMs = (settings.timeLimits[open.id] ?? settings.timeLimits.default) * 60000;
    const elapsedMs = Math.max(0, now - new Date(open.startedAt));
    current = {
      id: open.id,
      section: checklist.rows.get(open.id).section,
      sectionTitle: checklist.sections.find((s) => s.letter === checklist.rows.get(open.id).section).title,
      step: bounded(row.step),
      passWhen: bounded(row.passWhen),
      needs: row.needs.map((id) => ({ id, state: stateOf(id) })),
      startedAt: open.startedAt,
      elapsedMs,
      limitMs,
      overLimit: elapsedMs > limitMs,
    };
  }

  const feed = [
    ...progress.lines.filter((l) => l.t).map((l) => ({
      t: l.t, kind: 'log', row: l.row, text: bounded([l.type, l.row, l.text].filter(Boolean).join(' ')),
    })),
    ...runner.map((l) => ({ t: l.t, kind: 'system', row: null, text: bounded(l.rest) })),
  ];
  if (present) for (const s of checklist.sections) feed.push(...sectionSays(read(`section-${s.letter}.out`), s.letter));
  feed.sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : 0));

  return {
    id: 'kit',
    kind: 'kit',
    dir,
    title: settings.name,
    state,
    model: bounded(meta['Model (exact ID)'] ?? '', LABEL_MAX),
    startedAt: bounded(meta['Started (date, time)'] ?? '', LABEL_MAX),
    stoppedAt: bounded(stoppedAt),
    current,
    sections: checklist.sections.map((s) => ({ letter: s.letter, title: s.title, ids: s.ids })),
    rows,
    scores: {
      agent,
      unattended: agent,
      reviewed: agent,
      scored: scoredIds.length,
      total: checklist.ids.length,
      counts,
      cliOnly,
      baseline: { label: settings.baseline.label, score: base.score, covers: base.covers, total: checklist.ids.length },
    },
    feed: feed.slice(0, FEED_MAX),
    problems,
    controls: false,
  };
}
