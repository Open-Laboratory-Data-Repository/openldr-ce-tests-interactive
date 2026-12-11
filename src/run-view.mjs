// The run view the page shows, built the same way for the kit's own run (kit-run.mjs) and for a run folder
// made by ti run (loadRunFolder here). Read only.
import { readdirSync, openSync, fstatSync, lstatSync, readSync, closeSync, constants } from 'node:fs';
import { join, extname, basename } from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { parseChecklist } from './checklist.mjs';
import { readScores, problems as resultProblems, whereRunIs, scoreKind } from './results.mjs';
import { parseProgress } from './progress.mjs';
import { cleanText } from './clean.mjs';
import { computeScores } from './scores.mjs';
import { scopeOf } from './scope.mjs';
import { readControl, requestStatus, KINDS } from './control.mjs';
import { cleanEvent } from './events.mjs';
import { ownerAlive } from './owner.mjs';
import { readReviews, currentReviews } from './reviews.mjs';
import { rowClicks } from './click-log.mjs';

const FEED_MAX = 300;
const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const CONTROL_SHOWN = 50; // the page shows the latest requests only
const TEXT_MAX = 4000;
const LABEL_MAX = 60;
const TOOL_LABEL_MAX = 200;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const EVENTS_SHOWN = 200;
const EVENT_LINE_MAX = 1024 * 1024;
const RESULT_SCAN_MAX = 8 * 1024 * 1024;
// The most bytes read from the end of events.jsonl for the feed, and from any other run file.
const TAIL_BYTES = 4 * 1024 * 1024;
const FILE_MAX = 64 * 1024 * 1024;
const STAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/;
const stampOf = (t) => (typeof t === 'string' && STAMP.test(t) ? t : '');
const ROW = /^[A-Z][0-9]+$/;
const rowOfEvent = (r) => (typeof r === 'string' && ROW.test(r) ? r : null);

// Opens a file directly in its folder for reading: never through a link, and never anything but a
// regular file (a pipe or a folder fails with ENOTREG). O_NONBLOCK keeps a named pipe from stalling.
function openRegular(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const st = fstatSync(fd);
  if (!st.isFile()) { closeSync(fd); throw Object.assign(new Error('not a regular file'), { code: 'ENOTREG' }); }
  return { fd, size: st.size };
}

// A whole regular file as text, at most max bytes (EFBIG past that).
export function readRegular(path, max = FILE_MAX) {
  const { fd, size } = openRegular(path);
  try {
    if (size > max) throw Object.assign(new Error('too large'), { code: 'EFBIG' });
    const buf = Buffer.alloc(size);
    let n = 0;
    for (let got; n < size && (got = readSync(fd, buf, n, size - n, n)) > 0;) n += got;
    return buf.subarray(0, n).toString('utf8');
  } finally { closeSync(fd); }
}

// Opens a folder without following a link and calls fn with a path that reaches it through the open
// descriptor (/proc/self/fd/N), so every read fn makes stays in that folder even if its name is swapped
// later. Throws when the folder is missing, a link or not a folder.
export function withDir(path, fn) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { return fn(`/proc/self/fd/${fd}`); } finally { closeSync(fd); }
}

// fn with the run's evidence folder held open, or null when it is missing, a link or not a folder.
export function withEvidence(dir, fn) {
  let opened = false;
  try {
    return withDir(join(dir, 'evidence'), (p) => { opened = true; return fn(p); });
  } catch (e) {
    if (opened) throw e;
    return null;
  }
}

// Bounded text for the page: cleaned, and cut with a note when long.
export function bounded(text, max = TEXT_MAX) {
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

// The agent may pause while it writes a file, so a file is listed, and served, only once it has not changed
// for this long (the operator's choice). A writer that pauses longer can still show a partial file. A write
// sets the file's time to now, so a file dated at least this far ahead of the clock is taken as not being
// written, and listed, so a copied time does not hide it. A guess: a clock change mid-write can fool it.
export const EVIDENCE_QUIET_MS = 2000;

function evidenceByRow(dir, ids, now = Date.now()) {
  let names = [];
  // Plain files only: a link is never served, so it is not listed.
  const quiet = (p, name) => { try { return Math.abs(now - lstatSync(join(p, name)).mtimeMs) >= EVIDENCE_QUIET_MS; } catch { return false; } };
  try { names = withEvidence(dir, (p) => readdirSync(p, { withFileTypes: true }).filter((d) => d.isFile() && SAFE_NAME.test(d.name) && quiet(p, d.name)).map((d) => d.name).sort()) ?? []; } catch { /* none yet */ }
  const out = new Map();
  for (const id of ids) out.set(id, names.filter((f) => f.startsWith(`${id}-`) || f.startsWith(`${id}.`)));
  return out;
}

export function evidenceName(dir, ref, ids) {
  const m = /^([A-Z][0-9]+)-[0-9a-f]{16}$/.exec(String(ref));
  if (!m || !ids.includes(m[1])) return null;
  return evidenceByRow(dir, [m[1]]).get(m[1]).find((name) => refOf(m[1], name) === ref) ?? null;
}

// Reads a file of the run. A missing file is empty; any other failure is a problem.
export function reader(dir, problems) {
  return (name) => {
    try { return readRegular(join(dir, name)); } catch (e) {
      if (e.code !== 'ENOENT') problems.push(`${name}: could not be read (${e.code})`);
      return '';
    }
  };
}

// The operator's marks of a run folder, or none with a problem when control/ cannot be read.
function marksOf(dir, problems) {
  try { return readControl(dir).marks; } catch (e) {
    problems.push(`control: could not be read${e.code ? ` (${e.code})` : ''}`);
    return [];
  }
}

// The operator's verdicts kept in a review folder, or none with a problem when they cannot be read.
export function reviewsOf(dir, problems) {
  if (!dir) return [];
  try { return readReviews(dir); } catch (e) {
    problems.push(`review: could not be read${e.code ? ` (${e.code})` : ''}`);
    return [];
  }
}

// One review entry as the page sees it: cleaned and bounded.
const shownReview = (e) => ({
  id: e.id, row: e.row, verdict: e.verdict, remark: bounded(e.remark), pictures: e.pictures,
  who: bounded(e.who, LABEL_MAX), t: stampOf(e.t),
});

// The view from what a run's files say. checklist: the operator's full checklist; theirs: the copy the
// agent read; state and ended: the caller's reading of the run; feed: its events, each source in written order,
// one source after another.
// scope: the run record's scope field; a partial run's rows are chosen, setup or out, and only chosen rows count.
export function buildView({ id, kind, dir, checklist, settings, present, resultsMd, progress, theirs, state, ended, feed, problems, now, model, startedAt, marks = [], reviews = [], scope = null }) {
  const part = scopeOf({ scope });
  const scopeOfRow = (rid) => (!part ? null : part.chosen.has(rid) ? 'chosen' : part.setup.has(rid) ? 'setup' : 'out');
  const meta = whereRunIs(resultsMd);
  const scores = readScores(resultsMd);

  // The run's own checklist copy is what the agent read, so its words win. A row it words differently,
  // or cannot vouch for (no copy, or the row is not in it), leaves the baseline comparison and shows the
  // imported words.
  const unverified = new Set();
  if (present) {
    problems.push(...resultProblems(resultsMd, checklist.ids));
    // A skipped row has no END by design: the agent left it when the operator skipped it.
    const skippedByMark = new Set(marks.filter((m) => m?.kind === 'skip').map((m) => m.row));
    for (const rid of progress.noEnd) if (!skippedByMark.has(rid)) problems.push(`${rid}: no END line`);
    for (const rid of theirs.ids) if (!checklist.rows.has(rid)) problems.push(`${rid}: in the run's checklist but not in this one`);
    if (theirs.ids.length === 0) problems.push("checklist.md: the run's own checklist is missing");
    for (const rid of checklist.ids) {
      const a = checklist.rows.get(rid);
      const b = theirs.rows.get(rid);
      if (!b) {
        unverified.add(rid);
        if (theirs.ids.length > 0) problems.push(`${rid}: not in the run's checklist`);
      } else if (a.step !== b.step || a.passWhen !== b.passWhen || a.needs.join() !== b.needs.join()) {
        unverified.add(rid);
        problems.push(`${rid}: the run's checklist words it differently`);
      }
    }
  }
  const wording = (rid) => theirs.rows.get(rid) ?? checklist.rows.get(rid);
  const evidence = evidenceByRow(dir, checklist.ids);
  // Click proof: the browser tool's own log, by row. null on every row when the run has no log.
  const clickLog = rowClicks(dir, checklist.ids, settings.clicks ?? {});
  problems.push(...clickLog.problems);
  const clicksOf = (rid) => (clickLog.hasLog ? clickLog.rows.get(rid) ?? { calls: [], clicked: false, notClicked: [] } : null);
  const stoppedAt = (meta['Stopped at (if stopped)'] ?? '').trim();

  const openRaw = progress.open && checklist.rows.has(progress.open.id) ? progress.open : null;
  const open = ended ? null : openRaw;
  const kindOf = (rid) => (scores.has(rid) ? scoreKind(scores.get(rid).score) : 'empty');
  const stateOf = (rid) => {
    if (open?.id === rid) return 'open';
    if (ended && openRaw?.id === rid && kindOf(rid) === 'empty') return 'interrupted';
    const k = kindOf(rid);
    if (k !== 'empty') return k;
    if (scopeOfRow(rid) === 'out') return 'out';
    // The log says the row ended, but its score is not in the results file yet.
    return progress.rows.get(rid)?.endedAt ? 'ended' : 'todo';
  };

  // The baseline verdict of a row, or none when the run's wording of it cannot be vouched for.
  const baselineOf = (rid) => (unverified.has(rid) ? '' : checklist.rows.get(rid)?.baseline?.[settings.baseline.column] ?? '');
  const rows = checklist.ids.map((rid) => {
    const row = wording(rid);
    const s = scores.get(rid) ?? { score: '', via: '', note: '' };
    const p = progress.rows.get(rid);
    return {
      id: rid,
      section: checklist.rows.get(rid).section,
      step: bounded(row.step),
      passWhen: bounded(row.passWhen),
      root: checklist.rows.get(rid).root,
      state: stateOf(rid),
      score: bounded(s.score),
      via: bounded(s.via, LABEL_MAX),
      note: bounded(s.note),
      startedAt: p?.startedAt ?? null,
      endedAt: p?.endedAt ?? null,
      noEnd: progress.noEnd.includes(rid),
      evidence: labelled(rid, evidence.get(rid)),
      baseline: bounded(baselineOf(rid), LABEL_MAX),
      scope: scopeOfRow(rid),
      clicks: clicksOf(rid),
    };
  });

  const reviewNow = currentReviews(reviews);
  const sc = computeScores({
    ids: checklist.ids, rows: checklist.rows, scores, marks,
    baseline: baselineOf,
    reviews: new Map([...reviewNow].map(([rid, e]) => [rid, e.verdict.toLowerCase()])),
    counted: part ? part.chosen : null,
  });
  // Each row's verdict as the unattended score counts it: '' when it adds nothing (unscored, or past the cutoff).
  // compared: the row is in the baseline comparison set, the rows both baseline numbers count.
  const inBaseline = new Set(sc.compared);
  const blockedByReview = new Set(sc.blockedReviewed);
  const newestFirst = [...reviews].reverse();
  for (const r of rows) {
    r.unattended = sc.unattendedOf[r.id] ?? '';
    r.compared = inBaseline.has(r.id);
    const own = reviewNow.get(r.id) ?? null;
    r.review = own && shownReview(own);
    r.reviewHistory = newestFirst.filter((e) => e.row === r.id && e !== own).map(shownReview);
    r.reviewed = sc.reviewedOf[r.id] ?? '';
    r.blockedByReview = blockedByReview.has(r.id);
  }
  const skipped = new Set(sc.skipped);
  let cliOnly = 0;
  // A partial run's counts cover its chosen rows only; the rows keep their own marks and reviews.
  const counted = (rid) => !part || part.chosen.has(rid);
  for (const rid of checklist.ids) {
    if (!counted(rid) || skipped.has(rid) || !SCORED.includes(kindOf(rid))) continue;
    const via = scores.get(rid).via.split('+').map((v) => v.trim()).filter(Boolean);
    if (via.length > 0 && via.every((v) => v === 'MCP' || v === 'CLI')) cliOnly += 1;
  }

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
      needs: row.needs.map((n) => ({ id: n, state: stateOf(n) })),
      startedAt: open.startedAt,
      elapsedMs,
      limitMs,
      overLimit: elapsedMs > limitMs,
    };
  }

  // Newest first. Within one source, events in the same second keep their written order: the one written later
  // is on top. Across sources (the kit's progress log, runner log and section outputs) the logs carry no finer
  // time than the second, so same-second events follow the order the sources are read in, not the order they
  // were written in: a source read later is placed above one read earlier.
  const placed = feed.map((e, i) => ({ e, i }));
  placed.sort((a, b) => (a.e.t < b.e.t ? 1 : a.e.t > b.e.t ? -1 : b.i - a.i));

  return {
    id,
    kind,
    dir,
    title: settings.name,
    clickLog: clickLog.hasLog,
    state,
    model: bounded(model ?? meta['Model (exact ID)'] ?? '', LABEL_MAX),
    startedAt: bounded(startedAt ?? meta['Started (date, time)'] ?? '', LABEL_MAX),
    stoppedAt: bounded(stoppedAt),
    current,
    scope: part ? { chosen: checklist.ids.filter((r) => part.chosen.has(r)).length, setup: checklist.ids.filter((r) => part.setup.has(r)).length, install: part.install } : null,
    sections: checklist.sections.map((s) => ({ letter: s.letter, title: s.title, ids: s.ids })),
    rows,
    scores: {
      agent: sc.agent,
      unattended: sc.unattended,
      reviewed: sc.reviewed,
      reviewedScored: sc.reviewedScored,
      reviewedRows: [...reviewNow.keys()].filter((rid) => checklist.rows.has(rid) && counted(rid)).length,
      blockedReviewed: sc.blockedReviewed,
      scored: sc.scored,
      total: sc.total,
      counts: sc.counts,
      cliOnly,
      skipped: sc.skipped,
      helped: sc.helped,
      blockedUnattended: sc.blockedUnattended,
      cutoff: sc.cutoff,
      baseline: { label: settings.baseline.label, score: sc.comparedBaseline, unattended: sc.comparedUnattended, covers: sc.compared.length, total: checklist.ids.length },
    },
    feed: placed.slice(0, FEED_MAX).map(({ e }) => e),
    // Every remark, also of a row the checklist no longer has: known says whether the row can be opened.
    forLater: newestFirst.map((e) => ({ ...shownReview(e), known: checklist.rows.has(e.row) })),
    problems,
    controls: false,
  };
}

// The last lines of a file, each with the byte offset it starts at, read backwards in chunks. At most
// TAIL_BYTES are read, so a huge or unfinished file stays cheap. A line cut by the read's start, an
// unfinished last line and a line over EVENT_LINE_MAX are left out; skipped counts the last two kinds.
function tailLines(file, count) {
  let fd;
  let size;
  try { ({ fd, size } = openRegular(file)); } catch (e) { return { lines: [], skipped: 0, error: e.code === 'ENOENT' ? null : e.code ?? 'EIO' }; }
  try {
    let pos = size;
    const chunks = [];
    let newlines = 0;
    while (pos > 0 && newlines <= count && size - pos < TAIL_BYTES) {
      const n = Math.min(64 * 1024, pos, TAIL_BYTES - (size - pos));
      pos -= n;
      const chunk = Buffer.alloc(n);
      readSync(fd, chunk, 0, n, pos);
      chunks.push(chunk);
      for (const b of chunk) if (b === 10) newlines += 1;
    }
    const buf = Buffer.concat(chunks.reverse());
    const lines = [];
    let skipped = 0;
    // Unless the read reached the file's start, the first piece may be the end of an earlier line.
    let start = pos > 0 ? buf.indexOf(10) + 1 : 0;
    if (pos > 0 && start === 0) return { lines: [], skipped: 1, error: null };
    while (start < buf.length) {
      const end = buf.indexOf(10, start);
      // A last line with no newline is still being written, or was cut: it is not read.
      if (end < 0) { skipped += 1; break; }
      if (end - start > EVENT_LINE_MAX) skipped += 1;
      else {
        const line = buf.subarray(start, end).toString('utf8');
        if (line.trim()) lines.push({ offset: pos + start, line });
      }
      start = end + 1;
    }
    return { lines: lines.slice(-count), skipped, error: null };
  } finally { closeSync(fd); }
}

// One feed item per event. The stored event is cleaned again by the writer's own rules (cleanEvent),
// then only its kind's fields are kept. A tool gives its label and the offset its detail is read from; a
// result gives no text. The time and row come from the stored event only when they have their plain form.
function feedItem(stored, offset, secretCommands = []) {
  let e;
  try { e = cleanEvent(stored, { secretCommands, shown: new Set() }); } catch { e = { kind: 'system', text: 'An event could not be cleaned.' }; }
  const base = { t: stampOf(stored.t), row: rowOfEvent(stored.row) };
  switch (e.kind) {
    case 'say': return { ...base, kind: 'say', text: bounded(e.text) };
    case 'tool': {
      const label = bounded(e.label, TOOL_LABEL_MAX);
      return { ...base, kind: 'tool', label, text: label, eventId: String(offset) };
    }
    case 'result': return { ...base, kind: 'result', text: '', error: e.error === true };
    case 'system': return { ...base, kind: 'system', text: bounded(e.text) };
    case 'log': return { ...base, kind: 'log', text: bounded(e.line) };
    case 'verdict': return { ...base, kind: 'verdict', text: bounded(`${e.row ?? ''} ${e.score ?? ''}`.trim(), LABEL_MAX) };
    case 'unknown': return { ...base, kind: 'system', text: 'The agent sent something this page does not show.' };
    default: return { ...base, kind: 'system', text: 'An event of an unknown kind was left out.' };
  }
}

// A runner state of running with no runner alive is shown as stopped, and says so.
function folderState(record, runnerAlive) {
  const s = typeof record.state === 'string' && /^[a-z]{1,20}$/.test(record.state) ? record.state : 'unknown';
  if ((s === 'running' || s === 'starting') && !runnerAlive) return { state: 'stopped', banner: 'The runner is gone. Use ti resume to go on.' };
  // Its setup is made before the run is: a setup whose process is gone never finished.
  if (s === 'preparing' && !runnerAlive) return { state: 'failed', banner: 'The run failed: its setup stopped before it finished.' };
  const reason = (v) => (typeof v === 'string' && v.trim() ? bounded(v) : 'no reason given');
  if (s === 'paused') return { state: s, banner: `The run is paused: ${reason(record.stoppedReason)}${runnerAlive ? '' : '. The runner is gone. Use ti resume to go on.'}` };
  if (s === 'failed') return { state: s, banner: `The run failed: ${reason(record.failure)}` };
  return { state: s, banner: null };
}

// The row this attempt has started and not ended: only progress lines after the attempt's own start offset
// count (a log that shrank is read whole, as the runner does), so a START left by an older attempt is not it.
function startedHere(text, from) {
  const bytes = Buffer.from(text);
  const at = Number.isInteger(from) && from >= 0 && from <= bytes.length ? from : 0;
  return parseProgress(bytes.subarray(at).toString()).open?.id ?? null;
}

// The run's pinned secret commands: the same list the writer cleaned with.
const secretCommandsOf = (settings) => (Array.isArray(settings?.run?.secretCommands) ? settings.run.secretCommands.filter((c) => typeof c === 'string' && c !== '') : []);

const agentOf = (record) => (record.agent === 'claude' || record.agent === 'codex' ? record.agent : 'unknown');

function readRecord(dir, problems) {
  try {
    const r = JSON.parse(readRegular(join(dir, 'run.json')));
    if (r !== null && typeof r === 'object' && !Array.isArray(r)) return r;
  } catch (e) {
    problems.push(`run.json: could not be read${e.code ? ` (${e.code})` : ''}`);
    return {};
  }
  problems.push('run.json: could not be read');
  return {};
}

// What the runs list shows for a run folder, from run.json, settings.json, its checklist copy and
// results.md only: the event log is never read for the list.
export function runSummary({ dir, id = basename(dir), alive = (o) => ownerAlive(o) }) {
  const problems = [];
  const record = readRecord(dir, problems);
  const settings = JSON.parse(readRegular(join(dir, 'settings.json')));
  const read = reader(dir, problems);
  const checklist = parseChecklist(read('checklist.md'));
  const ids = checklist.ids;
  const part = scopeOf(record);
  const { scored, unattended, total } = computeScores({ ids, rows: checklist.rows, scores: readScores(read('results.md')), marks: marksOf(dir, problems), counted: part ? part.chosen : null });
  const { state } = folderState(record, Boolean(record.owner) && alive(record.owner));
  return {
    id, title: settings.name, agent: agentOf(record), state, scored, total, unattended,
    startedAt: bounded(typeof record.startedAt === 'string' ? record.startedAt : '', LABEL_MAX),
  };
}

// The view of a run folder made by ti run. operatorDir holds the full checklist, with the baseline; the
// run's own copy has none. alive(owner) says whether the runner recorded in run.json still lives.
export function loadRunFolder({ dir, id = basename(dir), operatorDir, now = new Date(), alive = (o) => ownerAlive(o) }) {
  const problems = [];
  const read = reader(dir, problems);
  const record = readRecord(dir, problems);
  const settings = JSON.parse(readRegular(join(dir, 'settings.json')));
  const runMd = read('checklist.md');
  let fullMd = runMd;
  // The operator's copy is used only from a real folder, not a link.
  try { fullMd = withDir(operatorDir, (p) => readRegular(join(p, 'checklist.md'))); } catch { fullMd = runMd; }
  const checklist = parseChecklist(fullMd);
  // The expected clicks come only from the operator's folder: the agent works in the run folder and could
  // change its copy of the settings there.
  let clicks = {};
  try { clicks = JSON.parse(withDir(operatorDir, (p) => readRegular(join(p, 'clicks.json')))); } catch { clicks = {}; }
  settings.clicks = clicks && typeof clicks === 'object' && !Array.isArray(clicks) ? clicks : {};
  const theirs = parseChecklist(runMd);
  const resultsMd = read('results.md');
  const progressText = read('progress.log');
  const progress = parseProgress(progressText);

  const feed = [];
  let broken = 0;
  const secrets = secretCommandsOf(settings);
  const tail = tailLines(join(dir, 'events.jsonl'), EVENTS_SHOWN);
  if (tail.error) problems.push(`events.jsonl: could not be read (${tail.error})`);
  for (const { offset, line } of tail.lines) {
    let e;
    try { e = JSON.parse(line); } catch { broken += 1; continue; }
    if (e === null || typeof e !== 'object' || Array.isArray(e)) { broken += 1; continue; }
    feed.push(feedItem(e, offset, secrets));
  }
  if (tail.skipped) problems.push(`events.jsonl: ${tail.skipped} long or unfinished line${tail.skipped === 1 ? ' was' : 's were'} left out`);
  if (broken) problems.push(`events.jsonl: ${broken} line${broken === 1 ? '' : 's'} could not be read`);

  const runnerAlive = Boolean(record.owner) && alive(record.owner);
  const { state, banner } = folderState(record, runnerAlive);
  let control = { requests: [], applied: new Map(), marks: [] };
  try { control = readControl(dir); } catch (e) { problems.push(`control: could not be read${e.code ? ` (${e.code})` : ''}`); }
  const view = buildView({
    id, kind: 'folder', dir, checklist, settings, present: true, resultsMd, progress, theirs,
    state, ended: state !== 'running', feed, problems, now,
    model: typeof record.model === 'string' ? record.model : '',
    startedAt: typeof record.startedAt === 'string' ? record.startedAt : '',
    marks: control.marks,
    reviews: reviewsOf(operatorDir, problems),
    scope: record.scope ?? null,
  });
  // What the page's controls aim at: the paused attempt while paused, else the open row of the open attempt.
  // A row counts only when the open attempt holds it and the operator has not skipped it, so a START left
  // over from an older attempt, or the gap after a Skip and before the next START, aims at nothing.
  const paused = state === 'paused' && record.paused && typeof record.paused.attempt === 'string' ? record.paused : null;
  const skippedRows = new Set(control.marks.filter((m) => m.kind === 'skip').map((m) => m.row));
  const openRows = Array.isArray(record.open?.rows) ? record.open.rows : [];
  let target = null;
  if (paused) target = { attempt: paused.attempt, row: String(paused.row ?? ''), paused: true };
  else if (state === 'running' && typeof record.open?.attempt === 'string' && view.current
    && openRows.includes(view.current.id) && !skippedRows.has(view.current.id)
    && startedHere(progressText, record.open.progressFrom) === view.current.id) target = { attempt: record.open.attempt, row: view.current.id, paused: false };
  // Stop belongs to the run, not a row: it needs only the live attempt. Its row is where the run stands,
  // which the runner writes as Stopped at when no row is open: the target, the paused row, or the
  // attempt's first row with no verdict yet.
  let stopAim = null;
  if (target) stopAim = { attempt: target.attempt, row: target.row };
  else if (state === 'running' && typeof record.open?.attempt === 'string' && openRows.length) {
    const next = openRows.find((r) => !view.rows.some((x) => x.id === r && x.score)) ?? openRows[0];
    stopAim = { attempt: record.open.attempt, row: next };
  }
  // A request no runner answered before the run ended can never be taken: the runner settles every open
  // request on its way out, so one with no outcome at all came after that. A taking or waiting request is
  // left as it is: ti resume finishes it from its reservation.
  const ended = !runnerAlive && state !== 'running' && state !== 'paused';
  const neverTaken = (r) => ended && !control.applied.has(r.id);
  const requests = control.requests
    .filter((r) => KINDS.includes(r.kind) && /^[A-Z][0-9]+$/.test(r.row ?? '') && /^[0-9a-f-]{36}$/.test(r.id))
    .slice(-CONTROL_SHOWN)
    .map((r) => {
      const a = control.applied.get(r.id);
      return {
        id: r.id, kind: r.kind, row: r.row, attempt: bounded(String(r.attempt ?? ''), LABEL_MAX),
        ...(r.kind === 'note' ? { text: bounded(String(r.text ?? '')) } : {}),
        status: neverTaken(r) ? 'not taken' : requestStatus(r, control.applied),
        ...(typeof a?.reason === 'string' ? { reason: bounded(a.reason, LABEL_MAX) } : {}),
        at: bounded(String(r.at ?? ''), LABEL_MAX),
      };
    });
  const marks = control.marks
    .filter((m) => (m.kind === 'skip' || m.kind === 'helped') && checklist.rows.has(m.row))
    .map((m) => ({ row: m.row, kind: m.kind, attempt: bounded(String(m.attempt ?? ''), LABEL_MAX), at: bounded(String(m.at ?? ''), LABEL_MAX) }));
  return {
    ...view,
    agent: agentOf(record),
    banner,
    stopReason: state === 'stopped' && typeof record.stoppedReason === 'string' ? bounded(record.stoppedReason) : '',
    runnerAlive,
    controls: { target, stop: stopAim, requests, canControl: runnerAlive && (state === 'running' || state === 'paused') },
    marks,
    // The run a verdict form belongs to: a run folder's id never names another run. A run whose setup has not
    // finished, alive or not, takes no verdict.
    reviewRun: record.state === 'preparing' ? null : `run:${id}`,
  };
}

const safeField = (f) => ({
  name: /^[A-Za-z0-9_./-]{1,80}$/.test(f?.name) ? f.name : '[odd]',
  size: Number.isFinite(f?.size) ? f.size : 0,
  kind: /^[a-z]{1,10}$/.test(f?.kind) ? f.kind : '[odd]',
});

// Reads the one line that starts at offset, or null when offset is not the start of a whole line.
function lineAt(fd, offset, size) {
  if (offset > 0) {
    const before = Buffer.alloc(1);
    readSync(fd, before, 0, 1, offset - 1);
    if (before[0] !== 10) return null;
  }
  const cap = Math.min(EVENT_LINE_MAX + 1, size - offset);
  const buf = Buffer.alloc(cap);
  const n = readSync(fd, buf, 0, cap, offset);
  const end = buf.subarray(0, n).indexOf(10);
  if (end < 0) return null;
  return { text: buf.subarray(0, end).toString('utf8'), next: offset + end + 1 };
}

// Calls each(line, start) for the whole lines from pos on, reading the file once in order and at most budget
// bytes in all; start is the line's byte offset. A line over EVENT_LINE_MAX is skipped without being kept.
// Stops when each returns true. Returns { next, partial }: where to go on (just after the line each stopped
// at, else where the budget or the file ran out, never inside a line kept whole), and whether the bytes
// past next are an unfinished line at the end of the file.
function scanLines(fd, pos, size, budget, each) {
  const end = Math.min(size, pos + budget);
  const chunk = Buffer.alloc(64 * 1024);
  let parts = [];
  let held = 0;
  let skipping = false;
  let lineStart = pos;
  while (pos < end) {
    const base = pos;
    const n = readSync(fd, chunk, 0, Math.min(chunk.length, end - pos), pos);
    if (n <= 0) break;
    pos += n;
    let from = 0;
    for (let i = chunk.indexOf(10, 0); i >= 0 && i < n; i = chunk.indexOf(10, from)) {
      // The whole line's length counts, with the part held from earlier chunks.
      if (!skipping && held + (i - from) <= EVENT_LINE_MAX) {
        parts.push(chunk.subarray(from, i));
        if (each(Buffer.concat(parts).toString('utf8'), lineStart)) return { next: base + i + 1, partial: false };
      }
      parts = [];
      held = 0;
      skipping = false;
      from = i + 1;
      lineStart = base + i + 1;
    }
    if (from < n && !skipping) {
      held += n - from;
      if (held > EVENT_LINE_MAX) { skipping = true; parts = []; } else parts.push(Buffer.from(chunk.subarray(from, n)));
    }
  }
  // A line being skipped goes on from where reading stopped; the next call finds the line's end first.
  if (skipping || lineStart === pos) return { next: pos, partial: false };
  return { next: lineStart, partial: pos >= size };
}

const ROW_EVENTS_MAX = 500;

// The events of one row, for replay: from byte offset from in events.jsonl, in file order, cleaned again with
// the run's pinned secret commands, as the feed is. One call reads at most RESULT_SCAN_MAX bytes and keeps at
// most limit events. next is the offset to go on from, or null at the end of the file. An offset inside a
// line (where a skipped long line was cut) goes on from that line's end.
export function rowEvents(dir, row, { from = 0, limit = ROW_EVENTS_MAX } = {}) {
  if (!ROW.test(String(row)) || !Number.isInteger(from) || from < 0) return null;
  const keep = Math.max(1, Math.min(ROW_EVENTS_MAX, Number.isInteger(limit) ? limit : ROW_EVENTS_MAX));
  let secretCommands = [];
  try { secretCommands = secretCommandsOf(JSON.parse(readRegular(join(dir, 'settings.json')))); } catch { return null; }
  let fd;
  let size;
  try { ({ fd, size } = openRegular(join(dir, 'events.jsonl'))); } catch (e) {
    return e.code === 'ENOENT' ? { events: [], next: null } : null;
  }
  try {
    if (from >= size) return { events: [], next: null };
    let midLine = false;
    if (from > 0) {
      const before = Buffer.alloc(1);
      readSync(fd, before, 0, 1, from - 1);
      midLine = before[0] !== 10;
    }
    const events = [];
    const r = scanLines(fd, from, size, RESULT_SCAN_MAX, (text, start) => {
      if (midLine && start === from) return false;
      let e;
      try { e = JSON.parse(text); } catch { return false; }
      if (e === null || typeof e !== 'object' || Array.isArray(e) || e.row !== row) return false;
      events.push(feedItem(e, start, secretCommands));
      return events.length >= keep;
    });
    const done = r.partial || r.next >= size;
    return { events, next: done ? null : r.next };
  } finally { closeSync(fd); }
}

// The call of the tool event that starts at eventId (a byte offset in events.jsonl), and its result from
// the same attempt, when one follows within RESULT_SCAN_MAX bytes. Both are cleaned again by the writer's
// own rules, with the run's pinned secret commands: an argument it would not show stays metadata, and a
// result it would hide stays hidden. A call the writer already kept fields back from (a stored more, or
// arguments it replaced with "[hidden]") keeps its result hidden.
export function toolDetail(dir, eventId) {
  if (!/^[0-9]{1,15}$/.test(String(eventId))) return null;
  const offset = Number(eventId);
  let secretCommands = [];
  try { secretCommands = secretCommandsOf(JSON.parse(readRegular(join(dir, 'settings.json')))); } catch { return null; }
  let fd;
  let size;
  try { ({ fd, size } = openRegular(join(dir, 'events.jsonl'))); } catch { return null; }
  try {
    if (offset >= size) return null;
    const first = lineAt(fd, offset, size);
    if (!first) return null;
    let e;
    try { e = JSON.parse(first.text); } catch { return null; }
    if (e?.kind !== 'tool') return null;
    const shown = new Set();
    let call;
    try { call = cleanEvent(e, { secretCommands, shown }); } catch { return null; }
    const withheld = e.args === '[hidden]' || call.args === '[hidden]' || (Array.isArray(e.more) && e.more.length > 0);
    const args = e.args === '[hidden]' ? '[hidden]' : call.args;
    const stored = Array.isArray(e.more) ? e.more.map(safeField) : [];
    const more = [...stored, ...(Array.isArray(call.more) ? call.more.map(safeField) : [])];
    let result = null;
    scanLines(fd, first.next, size, RESULT_SCAN_MAX, (text) => {
      let r;
      try { r = JSON.parse(text); } catch { return false; }
      if (r?.kind !== 'result' || r.id !== e.id || r.attempt !== e.attempt) return false;
      let shownText = '[hidden]';
      if (!withheld) { try { shownText = cleanEvent(r, { secretCommands, shown }).text; } catch { shownText = '[hidden]'; } }
      result = { text: bounded(shownText), error: r.error === true };
      return true;
    });
    return {
      server: call.server,
      tool: call.tool,
      label: bounded(call.label, TOOL_LABEL_MAX),
      row: rowOfEvent(e.row),
      t: stampOf(e.t),
      args,
      more,
      result,
    };
  } finally { closeSync(fd); }
}
