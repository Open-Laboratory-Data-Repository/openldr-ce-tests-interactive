// ti admit <row>: the agent asks before each row. Yes writes START to the progress log; no says why.
// admits/<attempt>.jsonl is the record of every answer, and the authority on what was admitted: a yes is
// written there first, with where the progress log ended, and its START is written after. A retry finds
// a START lost between the two and writes it once. run.json is the runner's alone and is only read here.
import { readFileSync, appendFileSync, mkdirSync, writeFileSync, renameSync, rmSync, openSync, closeSync, fstatSync, constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseChecklist } from './checklist.mjs';
import { blockedBy, readScores, scoreKind, rootStop, stoppedAt, problems, setRowScore, setWhere } from './results.mjs';
import { parseProgress } from './progress.mjs';
import { localStamp } from './preflight.mjs';
import { withMutex } from './locks.mjs';
import { readControl, TERMINAL } from './control.mjs';
import { readRegular, withDir } from './run-view.mjs';

const ROW_ID = /^[A-Z][0-9]+$/;
const ATTEMPT = /^[A-Z]-[0-9]+$/;
const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const FRONTIER = ['claude', 'codex'];
const VIA = ['MCP', 'CLI', 'browser', 'shell', 'vscreen'];
const FINISH_SCORE = /^(?:PASS|(?:FAIL|BUG): \S.*|BLOCKED by [A-Z][0-9]+ \(\S.*\))$/;
const BLOCKER = /^BLOCKED by ([A-Z][0-9]+) \(/i;
const CONTROL_TEXT = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
const no = (reason) => ({ ok: false, reason });

function readOrEmpty(path) {
  try { return readFileSync(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}

function readRecords(text) {
  return text.split('\n').flatMap((l) => {
    try { const r = JSON.parse(l); return r && typeof r.row === 'string' ? [r] : []; } catch { return []; }
  });
}

function activeSection(run, attempt, checklist) {
  const open = run?.open;
  if (!open) return no('no attempt is open');
  if (open.attempt !== attempt) return no(`attempt ${attempt} is not the open one`);
  if (run.state !== 'running') return no(`run is ${run.state}`);
  const section = checklist.sections.find((s) => s.letter === open.section);
  if (!section || attempt[0] !== open.section || !Array.isArray(open.rows) || open.rows.length === 0
    || open.rows.some((id) => !section.ids.includes(id))) return no('the open attempt does not match the checklist');
  return { ok: true, open, section };
}

// The reason the row may not start now, or null. Files that cannot be read refuse it.
function refusal({ runDir, attempt, row, kitBusy, records, logText }) {
  const read = (name) => readFileSync(join(runDir, name), 'utf8');
  let run;
  let settings;
  let checklist;
  let md;
  try {
    run = JSON.parse(read('run.json'));
    settings = JSON.parse(read('settings.json'));
    checklist = parseChecklist(read('checklist.md'));
    md = read('results.md');
  } catch (e) {
    return `the run's files cannot be read (${e.code ?? e.message})`;
  }
  const { ok, reason, open, section } = activeSection(run, attempt, checklist);
  if (!ok) return reason;
  const broken = problems(md, checklist.ids).filter((p) => open.rows.includes(p.split(':')[0]));
  if (broken.length) return `the results are broken: ${broken.join('; ')}`;
  const root = rootStop(md, checklist.roots);
  if (root) return `root row ${root} scored FAIL or BUG`;
  if (stoppedAt(md).trim() !== '') return 'Stopped at is filled';
  let control;
  try { control = readControl(runDir); } catch (e) { return `the run's control files cannot be read (${e.code ?? e.message})`; }
  const skipped = new Set(control.marks.filter((m) => m.kind === 'skip').map((m) => m.row));
  if (skipped.has(row)) return `the operator skipped ${row}`;
  const scores = readScores(md);
  const next = open.rows.find((id) => !skipped.has(id) && !SCORED.includes(scoreKind(scores.get(id)?.score ?? ''))) ?? null;
  if (row !== next) return `${row} is not the next row: ${next ?? 'none'} is`;
  // While this attempt runs, the row it admitted before must be ended in the log, not only scored. A score
  // with no END counts only from an attempt that is over.
  const before = records.filter((r) => r.ok === true && r.row !== row).at(-1);
  if (before && !parseProgress(logText).rows.get(before.row)?.endedAt) return `${before.row} has no END yet`;
  if (settings?.run?.environment) {
    const busy = kitBusy();
    if (busy) return `the kit run is going: ${busy}`;
  }
  // The operator's barrier: a pause or a Codex note aimed at the row before this one holds this row back,
  // even before the runner has seen the request. The row before is the one this attempt admitted last, or
  // the one before in the section when nothing was admitted through here.
  const prev = before?.row ?? section.ids[section.ids.indexOf(row) - 1] ?? null;
  // A reservation holds back only its own attempt: a resumed attempt carries the note and must start.
  if (run.control?.kind === 'pause' && run.control.paused?.attempt === attempt) return 'the operator paused the run';
  if (run.control?.kind === 'note' && run.control.attempt === attempt) return 'a note from the operator is waiting';
  const live = control.requests.filter((r) => r.attempt === attempt && r.row === prev && prev !== null
    && !TERMINAL.includes(control.applied.get(r.id)?.outcome));
  // The first such request in file order holds the boundary, the same one the runner takes first.
  const waits = (r) => r.kind === 'note' && (control.applied.get(r.id)?.outcome === 'waiting'
    || (control.applied.get(r.id) === undefined && run.agent === 'codex'));
  const holder = live.find((r) => r.kind === 'pause' || waits(r));
  if (holder?.kind === 'pause') return 'the operator paused the run';
  if (holder) return 'a note from the operator is waiting';
  return null;
}

// A refusal about row order: the agent asked before the row before was scored and ended. It can finish that
// row and ask again, so the try goes on. The row it must finish first, or null for any other refusal.
export function orderRefusal(reason) {
  const m = /^\S+ is not the next row: (\S+) is$/.exec(reason) ?? /^(\S+) has no END yet$/.exec(reason);
  return m && m[1] !== 'none' ? m[1] : null;
}

// A refusal for broken lines in the open attempt's own rows: the agent wrote them, so it can fix them and ask
// again. The rows to fix, or null for any other refusal.
export function brokenRows(reason) {
  const m = /^the results are broken: (.+)$/.exec(reason);
  return m ? [...new Set(m[1].split('; ').map((p) => p.split(':')[0]))] : null;
}

export function admit({ runDir, attempt, row, kitBusy, now = new Date() }) {
  if (typeof row !== 'string' || !ROW_ID.test(row)) return { ok: false, reason: `${JSON.stringify(row)} is not a row ID` };
  if (typeof attempt !== 'string' || !ATTEMPT.test(attempt)) return { ok: false, reason: `${JSON.stringify(attempt)} is not an attempt` };
  const dir = join(runDir, 'admits');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const recordsPath = join(dir, `${attempt}.jsonl`);
  const logPath = join(runDir, 'progress.log');
  const t = now.toISOString();
  const record = (r) => appendFileSync(recordsPath, `${JSON.stringify(r)}\n`, { mode: 0o600 });
  return withMutex(dir, () => {
    const records = readRecords(readOrEmpty(recordsPath));
    const logText = readOrEmpty(logPath);
    const reason = refusal({ runDir, attempt, row, kitBusy, records, logText });
    if (reason) {
      record({ row, ok: false, reason, t });
      // For a row-order refusal, the row to deal with first and whether this attempt admitted it already.
      // A bad line and an unknown score need different repairs: lines to reshape, scores to rewrite.
      if (brokenRows(reason)) {
        const found = reason.replace(/^the results are broken: /, '').split('; ').map((p) => p.split(': '));
        const rows = (bad) => [...new Set(found.filter(([, what]) => (what === 'unknown score') === bad).map(([id]) => id))];
        return { ok: false, reason, fix: { lines: rows(false), scores: rows(true) } };
      }
      const first = orderRefusal(reason);
      if (!first) return { ok: false, reason };
      return { ok: false, reason, next: { row: first, admitted: records.some((r) => r.ok === true && r.row === first) } };
    }
    const logBytes = Buffer.from(logText);
    const first = records.find((r) => r.row === row && r.ok === true);
    record({ row, ok: true, t, logAt: logBytes.length });
    const since = first ? logBytes.subarray(Number.isInteger(first.logAt) ? first.logAt : 0).toString() : '';
    const started = new RegExp(`^\\S+\\s+START\\s+${row}\\s*$`, 'm').test(since);
    if (!started) appendFileSync(logPath, `${localStamp(now)} START ${row}\n`);
    return { ok: true };
  }, { name: `${attempt}.lock` });
}

function finishAdmitted({ run, admits, attempt, row, score, via, note, now }) {
  const read = (name) => readRegular(join(run, name));
  const record = JSON.parse(read('run.json'));
  const checklist = parseChecklist(read('checklist.md'));
  const active = activeSection(record, attempt, checklist);
  if (!active.ok) return active;
  if (!FRONTIER.includes(record.agent)) return no('ti finish is available for Claude or Codex runs');
  const { open } = active;
  if (!open.rows.includes(row)) return no(`${row} is outside the open attempt's section or rows`);

  const md = read('results.md');
  if (stoppedAt(md).trim()) return no('Stopped at is filled');
  const root = rootStop(md, checklist.roots);
  const control = readControl(run);
  const stopping = record.control?.kind === 'stop' || control.requests.some((r) =>
    r.attempt === attempt && r.kind === 'stop' && !TERMINAL.includes(control.applied.get(r.id)?.outcome));
  if (stopping) return no('the operator asked to stop this run');
  const skipped = new Set(control.marks.filter((m) => m.kind === 'skip').map((m) => m.row));
  if (skipped.has(row)) return no(`the operator skipped ${row}`);
  const broken = problems(md, checklist.ids).filter((p) => open.rows.includes(p.split(':')[0]));
  if (broken.length) return no(`the results need repair: ${broken.join('; ')}`);
  const scores = readScores(md);
  if (scoreKind(scores.get(row)?.score ?? '') !== 'empty') return no(`${row} is already scored. If its END is missing, add it by hand.`);
  if (root) return no(`root row ${root} scored FAIL or BUG`);
  const next = open.rows.find((id) => !skipped.has(id) && scoreKind(scores.get(id)?.score ?? '') === 'empty');
  if (row !== next) return no(`${row} is not the next row: ${next ?? 'none'} is`);
  const dependency = blockedBy(checklist.rows.get(row), scores);
  const proposedBlocker = BLOCKER.exec(score)?.[1];
  const actualBlocker = BLOCKER.exec(dependency ?? '')?.[1]?.toUpperCase();
  if (!dependency && proposedBlocker) return no(`${row} has no failed prerequisite to score as BLOCKED`);
  if (dependency && !checklist.rows.has(actualBlocker)) {
    return no(`${row}'s prerequisite score does not name a checklist row. Check the dependency chain before scoring by hand`);
  }
  if (dependency && proposedBlocker !== actualBlocker) return no(`${row} must be scored BLOCKED by ${actualBlocker}`);

  let records;
  try {
    records = readRecords(readRegular(join(admits, `${attempt}.jsonl`)));
  } catch (e) {
    if (e.code === 'ENOENT') return no(`admit ${row} before finishing it`);
    throw e;
  }
  const yes = records.find((r) => r.row === row && r.ok === true);
  if (!yes) return no(`admit ${row} before finishing it`);
  let fd;
  try {
    fd = openSync(join(run, 'progress.log'), constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === 'ENOENT') return no(`${row} has no START in this attempt`);
    throw e;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) return no('progress.log must be a regular file within the run');
    const bytes = readFileSync(fd);
    const end = bytes.lastIndexOf(0x0a) + 1;
    const progress = parseProgress(bytes.subarray(0, end).toString('utf8'));
    const sinceAdmit = Number.isInteger(yes.logAt) && yes.logAt >= 0 && yes.logAt < end
      ? parseProgress(bytes.subarray(yes.logAt, end).toString('utf8')).rows.get(row)
      : null;
    if (sinceAdmit?.endedAt) return no(`${row} already ended`);
    if (!sinceAdmit?.startedAt) return no(`${row} has no START in this attempt`);
    if (progress.open?.id !== row) return no(`${row} is not the row currently open in the progress log`);
    const before = records.filter((r) => r.ok === true && r.row !== row).at(-1);
    if (before && !progress.rows.get(before.row)?.endedAt) return no(`${before.row} has no END yet`);

    const mdPath = join(run, 'results.md');
    const tmp = join(run, `.results-finish-${randomUUID()}.tmp`);
    const updated = setWhere(setRowScore(md, row, { score, via, note }), 'Last row done', row);
    try {
      writeFileSync(tmp, updated, { flag: 'wx' });
      renameSync(tmp, mdPath);
    } finally {
      rmSync(tmp, { force: true });
    }
    try {
      appendFileSync(fd, `${end < bytes.length ? '\n' : ''}${localStamp(now)} END ${row} ${scoreKind(score).toUpperCase()}\n`);
    } catch (e) {
      return no(`${row}'s score was saved but its END could not be written (${e.code ?? 'write failed'}). Check the log and add the missing END by hand.`);
    }
    return { ok: true };
  } finally {
    closeSync(fd);
  }
}

// The same attempt mutex used by admit guards both the results rename and END append.
export function finish({ runDir, attempt, row, score, via, note, now = new Date() }) {
  if (typeof row !== 'string' || !ROW_ID.test(row)) return no('finish needs a valid row ID');
  if (typeof attempt !== 'string' || !ATTEMPT.test(attempt)) return no('finish needs a valid attempt');
  if (typeof score !== 'string' || CONTROL_TEXT.test(score) || !FINISH_SCORE.test(score.trim())) {
    return no('score must be PASS, FAIL: <reason>, BUG: <reason>, or BLOCKED by <row> (<cause>)');
  }
  const methods = typeof via === 'string' ? via.split('+') : [];
  const blankVia = via === '' && scoreKind(score) === 'blocked';
  if (!blankVia && (!methods.length || methods.some((m) => !VIA.includes(m)) || new Set(methods).size !== methods.length)) {
    return no('Via must use MCP, CLI, browser, shell or vscreen, joined with + when needed');
  }
  if (typeof note !== 'string' || !note.trim() || CONTROL_TEXT.test(note)) return no('finish needs a nonempty, single-line note');
  return withDir(runDir, (run) => {
    let opened = false;
    try {
      return withDir(join(run, 'admits'), (admits) => {
        opened = true;
        return withMutex(admits, () => finishAdmitted({ run, admits, attempt, row, score: score.trim(), via, note: note.trim(), now }), { name: `${attempt}.lock` });
      });
    } catch (e) {
      if (!opened && e.code === 'ENOENT') return no(`admit ${row} before finishing it`);
      throw e;
    }
  });
}
