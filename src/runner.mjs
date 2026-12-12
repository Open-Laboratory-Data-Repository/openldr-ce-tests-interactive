// Runs a checklist's sections the way the kit's run-all.sh and run-section.sh do (openldr_ce cc5160760,
// docs/testing/cli-run), one agent try at a time, and checks the results while each try runs.
//   0 finished                         1 results problems, or a section unfinished after 2 tries
//   2 stopped by the operator          3 a root row scored FAIL or BUG
//   4 the tester wrote "Stopped at"    5 the kit run started: paused, can resume
//   6 a process outlived the agent
// The operator's controls from the page (control/requests.jsonl) are applied between polls: pause after a
// row, resume, a final stop, skip of the open row, and a note. run.json `control` reserves a transition
// before its effect, so a restarted runner finishes it from that record exactly once.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, openSync, readSync, closeSync, chmodSync, renameSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { constants } from 'node:os';
import { parseChecklist } from './checklist.mjs';
import { readScores, scoreKind, problems, rootStop, stoppedAt, unscoredIds, writeStoppedAt, restoreLostRows } from './results.mjs';
import { readControl, writeApplied, writeMark, TERMINAL } from './control.mjs';
import { parseProgress } from './progress.mjs';
import { orderRefusal, brokenRows } from './admit.mjs';
import { readRun, writeRun, fill } from './run-folder.mjs';
import { sectionPrompt, sectionMinutes, mcpConfig } from './section.mjs';
import { scopeOf } from './scope.mjs';
import { createEventLog, mapClaude, mapCodex, sessionIdOf } from './events.mjs';
import { agentEnv } from './agent-home.mjs';
import { startAgent as realStartAgent } from './agent-process.mjs';
import { localStamp } from './preflight.mjs';
import { bootId, startTime, ownerAlive } from './owner.mjs';
import { expandHome } from './paths.mjs';
import * as claudeStream from './streams/claude.mjs';
import * as codexStream from './streams/codex.mjs';
import * as localStream from './streams/local.mjs';

const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const STATES = {
  0: { state: 'finished', resumable: false },
  1: { state: 'stopped', resumable: false },
  2: { state: 'stopped', resumable: true },
  3: { state: 'stopped', resumable: false },
  4: { state: 'stopped', resumable: false },
  5: { state: 'paused', resumable: true },
  6: { state: 'stopped', resumable: true },
};
const OPERATOR = 'stopped by the operator';
const PAGE_STOP = 'stopped from the page';
const PAUSED = 'paused by the operator';

// This repo's own folder: {{TESTS}} in the settings, where tools/cu-browser lives.
export const TESTS_HOME = dirname(dirname(fileURLToPath(import.meta.url)));

// The operator's screen, for a watched run: only the variables a browser needs to open a window.
export const SCREEN_VARS = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR'];
export const screenOf = (env) => Object.fromEntries(SCREEN_VARS.filter((k) => typeof env[k] === 'string' && env[k] !== '').map((k) => [k, env[k]]));

const readOrEmpty = (p) => { try { return readFileSync(p, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return ''; throw e; } };

// Bytes of a file from an offset; a file that shrank is read again from the start.
function readFrom(path, offset) {
  let size;
  try { size = statSync(path).size; } catch { return { text: '', next: offset }; }
  const from = size < offset ? 0 : offset;
  if (size === from) return { text: '', next: from };
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(size - from);
    readSync(fd, buf, 0, buf.length, from);
    // Only whole lines: a line still being written waits for the next poll.
    const end = buf.lastIndexOf(10) + 1;
    return { text: buf.subarray(0, end).toString('utf8'), next: from + end };
  } finally { closeSync(fd); }
}

function exitOf(done) {
  if (done.timedOut) return 124;
  if (Number.isInteger(done.code)) return done.code;
  return done.signal ? 128 + (constants.signals[done.signal] ?? 0) : 1;
}

// The row a results problem names.
const rowOf = (problem) => problem.split(':')[0];

// Row-order refusals one try may have before it ends.
const ORDER_REFUSALS = 3;
// Refusals for broken lines in the try's own rows one try may have before it ends.
const FIX_REFUSALS = 3;
// How long a Claude agent may stay up after its result before the runner stops it.
const EXIT_WAIT_MS = 5 * 60000;

// What an admit refusal means for the run: its exit code, or null when only this try ends.
function refusalCode(reason) {
  if (/^the kit run is going/.test(reason)) return 5;
  if (/^root row /.test(reason)) return 3;
  if (/^Stopped at is filled/.test(reason)) return 4;
  return null;
}

export async function runChecklist({
  dir, agent, home, startAgent = realStartAgent, kitBusy = () => null, signal, pollMs = 2000, exitWaitMs = EXIT_WAIT_MS,
  now = () => new Date(), base = process.env, keepRaw = false, watch = false,
}) {
  const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  const run = settings.run;
  const checklistMd = readFileSync(join(dir, 'checklist.md'), 'utf8');
  const checklist = parseChecklist(checklistMd);
  const template = readFileSync(join(dir, 'section-prompt.md'), 'utf8');
  const resultsPath = join(dir, 'results.md');
  const logPath = join(dir, 'progress.log');
  const eventsPath = join(dir, 'events.jsonl');
  const values = { RUN: dir, CHECKOUT: join(dir, 'checkout'), TESTS: TESTS_HOME };
  const record = readRun(dir);
  const model = record.model ?? run.agents[agent].model;
  const sections = { ...(record.sections ?? {}) };
  const secretCommands = run.secretCommands ?? [];
  const kitMatters = Boolean(run.environment);
  const busyNow = () => (kitMatters ? kitBusy() : null);

  const runLog = createEventLog(eventsPath, { section: null, now, secretCommands });
  const say = (text, log = runLog) => {
    appendFileSync(join(dir, 'runner.txt'), `${localStamp(now())} ${text}\n`);
    log.add({ kind: 'system', text });
  };
  const save = (patch = {}) => writeRun(dir, { sections, ...patch });

  // The last results file with no problems at all. A bad edit can remove or double row lines, as an
  // agent's sed did on 2026-12-11 to every line; those rows are put back from this copy (heal).
  const goodPath = join(dir, 'results.good.md');
  const writeWhole = (path, text) => { const tmp = `${path}.tmp`; writeFileSync(tmp, text); renameSync(tmp, path); };
  const saveGood = (md) => { if (md && problems(md, checklist.ids).length === 0) writeWhole(goodPath, md); };
  const heal = (md, log = runLog) => {
    const good = readOrEmpty(goodPath);
    const r = good ? restoreLostRows(md, good, checklist.ids) : null;
    if (!r) return md;
    let n = 1;
    while (existsSync(join(dir, `results.broken-${n}.md`))) n += 1;
    const kept = `results.broken-${n}.md`;
    copyFileSync(resultsPath, join(dir, kept));
    writeWhole(resultsPath, r.md);
    say(`results.md had lost the lines of ${r.restored.join(', ')}; they were put back from the last good copy, and the damaged file was kept as ${kept}`, log);
    return r.md;
  };
  const lostRows = (md) => checklist.ids.filter((id) => (md.match(new RegExp(`^\\|\\s*${id}\\s*\\|`, 'gm')) ?? []).length !== 1).join(',');

  // The kit's checks, in its order: problems, root stop, Stopped at.
  // own: the rows the open try is working on. While it runs, admit answers for those, so the agent can fix them.
  const check = (md, own = []) => {
    const p = problems(md, checklist.ids).filter((x) => !own.includes(rowOf(x)));
    if (p.length) return { code: 1, reason: `results file problems: ${p.join('; ')} (fix those lines in ${resultsPath}, then run again)` };
    const root = rootStop(md, checklist.roots);
    if (root) return { code: 3, reason: `root row ${root}` };
    // The reason itself stays in results.md; it is not copied into runner.txt or the events.
    if (stoppedAt(md).trim() !== '') return { code: 4, reason: `the tester wrote "Stopped at" in ${resultsPath}; read the reason there` };
    return null;
  };
  const finish = (code, reason, log = runLog, extra = {}) => {
    // runner.txt gets the line first; the event copy may fail when the event log is what broke, and the
    // run record must still be saved.
    try { say(code === 0 ? 'run finished' : `stopped: ${reason}`, log); } catch { /* run.json below still says why */ }
    save({ ...STATES[code], stoppedReason: code === 0 ? null : reason, open: null, ...extra });
    // No request can run once this runner ends: each one still open gets its final outcome, except a page
    // Stop that ti resume will finish once a surviving process is gone.
    settle(code === 0 ? 'the run has finished' : 'the run has stopped', extra.finalStop?.written === false ? extra.finalStop.requestId : null);
    return { code, reason: code === 0 ? 'finished' : reason };
  };

  // ---- The operator's controls ----
  const at = () => now().toISOString();
  const status = (id, outcome, extra = {}) => writeApplied(dir, { id, outcome, ...extra, at: at() });
  const openRequests = () => {
    const c = readControl(dir);
    return c.requests.filter((r) => !TERMINAL.includes(c.applied.get(r.id)?.outcome))
      .map((r) => ({ ...r, outcome: c.applied.get(r.id)?.outcome }));
  };
  const skippedRows = () => readControl(dir).marks.filter((m) => m.kind === 'skip').map((m) => m.row);
  // A request whose mark is already written took effect, even if a Stop or the run's end came before its
  // final status: it is applied (a skip) or delivered (a note), so the list agrees with the scores.
  const markedIds = () => new Set(readControl(dir).marks.map((m) => m.requestId));
  const closeMarked = (r, marked) => {
    if (!marked.has(r.id)) return false;
    status(r.id, r.kind === 'note' ? 'delivered' : 'applied');
    return true;
  };
  function settle(reason, keep) {
    const marked = markedIds();
    for (const r of openRequests()) {
      if (r.id === keep || closeMarked(r, marked)) continue;
      if (r.kind === 'note' && r.outcome === 'waiting') status(r.id, 'not delivered');
      else if (r.kind === 'note' && r.outcome === 'taking') status(r.id, 'uncertain');
      else status(r.id, 'refused', { reason });
    }
  }
  const outcomeOf = (id) => readControl(dir).applied.get(id)?.outcome;
  // Clears run.json control only while it is still this request's: a later Stop may have replaced it.
  const clearControl = (id) => { if (readRun(dir).control?.id === id) save({ control: null }); };
  // A final stop. Stopped at is written only once no process of the run can still write results.md; with a
  // survivor the stop is kept in run.json and ti resume writes it once nothing is alive.
  const finalStop = (id, row, log = runLog, survivors = []) => {
    const fs = { row, at: at(), requestId: id };
    const marked = markedIds();
    for (const r of openRequests()) if (r.id !== id && !closeMarked(r, marked)) status(r.id, 'refused', { reason: 'the run was stopped' });
    if (survivors.length) return finish(6, 'a process outlived the agent', log, { survivors, finalStop: { ...fs, written: false }, resumable: false, control: null, paused: null });
    writeStoppedAt(resultsPath, `${row}, stopped by the operator`);
    status(id, 'applied');
    return finish(4, PAGE_STOP, log, { finalStop: { ...fs, written: true }, control: null, paused: null });
  };
  const sleep = (ms) => new Promise((resolve) => {
    const done = () => { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); };
    const t = setTimeout(done, ms);
    signal?.addEventListener('abort', done);
  });
  // Paused: the runner and its locks stay; only Resume (aimed at the paused attempt), Stop, or ti stop end it.
  const waitPaused = async (paused) => {
    for (;;) {
      if (signal?.aborted) return { kind: 'abort' };
      const reqs = openRequests();
      // A queued Stop goes before anything else; finalStop then refuses the rest.
      const stop = reqs.find((r) => r.kind === 'stop');
      if (stop) {
        save({ control: { id: stop.id, kind: 'stop', row: paused.row, attempt: stop.attempt } });
        status(stop.id, 'taking');
        return { kind: 'stop', id: stop.id };
      }
      for (const r of reqs) {
        if (r.kind === 'resume' && r.attempt === paused.attempt) { status(r.id, 'applied'); return { kind: 'resume' }; }
        status(r.id, 'refused', { reason: r.kind === 'resume' ? 'this attempt has ended' : 'the run is paused' });
      }
      await sleep(pollMs);
    }
  };
  const pauseNow = async (paused, id, log = runLog) => {
    status(id, 'applied');
    save({ state: 'paused', stoppedReason: PAUSED, resumable: true, paused, control: null });
    say(`paused by the operator after ${paused.row}`, log);
    const w = await waitPaused(paused);
    if (w.kind === 'abort') return { end: finish(2, OPERATOR, log, { paused }) };
    if (w.kind === 'stop') return { end: finalStop(w.id, paused.row, log) };
    save({ state: 'running', stoppedReason: null, paused: null });
    say('resumed by the operator', log);
    return { carry: { section: paused.section, resume: paused.session } };
  };

  const fresh = () => ({ tries: 0, interrupted: 0, attempts: 0, sessions: [], exits: [], complete: [] });
  save({ state: 'running', stoppedReason: null, resumable: true });
  // An attempt still open here was cut off when an earlier runner stopped: it counts as interrupted, and
  // its ID is never used again.
  if (record.open?.section) {
    const o = record.open;
    const st0 = sections[o.section] ?? fresh();
    sections[o.section] = st0;
    st0.interrupted += 1;
    st0.attempts = Math.max(st0.attempts ?? 0, Number(String(o.attempt).split('-')[1]) || 0, st0.tries + st0.interrupted - 1);
    say(`attempt ${o.attempt} was open when the runner stopped; it counts as interrupted`);
    save({ open: null });
  }
  // A transition reserved by an earlier runner is finished from its record, never replayed: a stop writes
  // Stopped at without starting an agent, a skip gets its one mark, a note that may have reached the agent
  // is uncertain and not sent again, and a pause pauses.
  let carry = null;
  const rc = record.control;
  if (rc?.id) {
    if (rc.kind === 'stop') return finalStop(rc.id, rc.row);
    if (rc.kind === 'skip') {
      writeMark(dir, { row: rc.row, attempt: rc.attempt, kind: 'skip', requestId: rc.id, at: at() });
      status(rc.id, 'applied');
      carry = { section: String(rc.attempt).split('-')[0], resume: rc.session ?? null, skipped: rc.row };
    }
    // A note whose outcome was written before the crash keeps it.
    if (rc.kind === 'note' && !TERMINAL.includes(outcomeOf(rc.id))) status(rc.id, 'uncertain');
    // A pause keeps its reservation until pauseNow saves paused in the same run.json update.
    if (rc.kind === 'pause') {
      const p = await pauseNow(rc.paused, rc.id);
      if (p.end) return p.end;
      carry = p.carry;
    } else save({ control: null });
  } else if (record.paused) {
    carry = { section: record.paused.section, resume: record.paused.session };
    save({ paused: null });
  }
  for (const r of openRequests()) if (r.kind === 'note' && r.outcome === 'taking') status(r.id, 'uncertain');
  // A partial run starts only its chosen and setup rows; the scope lives in run.json, so a resume keeps it.
  const sc = scopeOf(record);
  const inScope = (id) => !sc || sc.chosen.has(id) || sc.setup.has(id);
  for (const section of checklist.sections) {
    const L = section.letter;
    for (;;) {
      if (signal?.aborted) return finish(2, OPERATOR);
      const md = heal(readOrEmpty(resultsPath));
      saveGood(md);
      const skipped = skippedRows();
      // A repair try: the rows the last try scored but left with results problems, while they still have them.
      // A row skipped or out of scope since is not repaired: its problem stops the run as before.
      const repair = carry?.section === L && carry.repair
        ? problems(md, checklist.ids).filter((p) => carry.repair.includes(rowOf(p)) && !skipped.includes(rowOf(p)) && inScope(rowOf(p))) : [];
      const repairRows = repair.map(rowOf);
      const c = check(md, repairRows);
      if (c) return finish(c.code, c.reason);
      const unscored = unscoredIds(md, section.ids);
      const todo = section.ids.filter((id) => (unscored.includes(id) || repairRows.includes(id)) && !skipped.includes(id) && inScope(id));
      if (carry && (carry.section !== L || todo.length === 0)) {
        if (carry.note) { status(carry.note.id, 'not delivered'); clearControl(carry.note.id); }
        carry = null;
      }
      if (todo.length === 0) break;
      const st = sections[L] ?? fresh();
      sections[L] = st;
      if (st.tries >= 2) return finish(1, repair.length ? check(md).reason : `section ${L} unfinished after 2 tries`);
      const busy = busyNow();
      if (busy) return finish(5, `the kit run is going: ${busy}`);

      // Note the attempt before it starts, so a retry after a crash in the first row gets the resume note.
      const attemptsFile = join(dir, 'attempts', L);
      const tried = existsSync(attemptsFile) || st.tries + st.interrupted > 0;
      mkdirSync(join(dir, 'attempts'), { recursive: true });
      appendFileSync(attemptsFile, `${localStamp(now())}\n`);
      // A fresh attempt ID, reserved in run.json before the agent starts.
      st.attempts = Math.max(st.attempts ?? 0, st.tries + st.interrupted) + 1;
      const attempt = `${L}-${st.attempts}`;
      const prompt = sectionPrompt({
        dir, template, checklistMd, notes: run.notes, letter: L, resultsMd: md, tried,
        skippedRows: skipped, skipped: carry?.skipped, note: carry?.note?.text,
        scope: sc ? record.scope : null, reuseNote: run.notes.reuse ?? '', repair,
      });
      const resume = carry?.resume ?? null;
      // A Codex note given in this prompt marks the first row this attempt starts.
      let deliverNote = carry?.note ?? null;
      carry = null;
      // The local tester is slow by design: every row gets at least its own floor, and the preflight one more.
      const localAgent = agent === 'local' ? run.agents.local : null;
      const rowFloor = localAgent ? (localAgent.rowMinutes ?? localStream.DEFAULTS.rowMinutes) : null;
      const minutes = sectionMinutes(settings.timeLimits, todo, rowFloor)
        + (localAgent?.preflight === true && L === checklist.sections[0].letter ? rowFloor : 0);
      // Where this attempt's own progress lines begin: the page counts a START only after it.
      const progressFrom = statSync(logPath, { throwIfNoEntry: false })?.size ?? 0;
      save({ state: 'running', open: { attempt, section: L, rows: todo, progressFrom } });

      let openRow = null;
      const log = createEventLog(eventsPath, { section: L, rowOf: () => openRow, attemptOf: () => attempt, now, secretCommands });
      say(`section ${L} try ${st.tries + 1} start: ${todo.join(', ')}`, log);

      // The command, as the kit builds it: the MCP config of this moment, and only folders that exist.
      const cfg = mcpConfig(run, values, existsSync, watch ? screenOf(base) : null);
      const addDirs = (run.addDirs ?? []).map((d) => expandHome(fill(d, values))).filter((d) => existsSync(d));
      const a = run.agents[agent];
      let cmd;
      if (agent === 'claude') {
        const mcpFile = join(dir, `mcp-${L}.json`);
        writeFileSync(mcpFile, `${JSON.stringify(cfg, null, 2)}\n`);
        const c2 = claudeStream.command({ bin: a.bin ?? 'claude', model, mcpConfig: mcpFile, addDirs, allowedTools: run.allowedTools ?? [], permissionMode: a.permissionMode, cwd: dir, resume });
        cmd = { bin: c2.bin, args: c2.args, input: claudeStream.input(prompt) };
      } else if (agent === 'local') {
        // The program reads its rows and settings from this file. It keeps no session: a try that ended
        // mid-row starts that row again. The operator's note reaches it here, since it does not read the prompt.
        const localFile = join(dir, `local-${L}.json`);
        writeFileSync(localFile, `${JSON.stringify(localStream.localSettings({
          a, model, dir, values, mcpServers: cfg.mcpServers, todo, roots: checklist.roots,
          lockFolders: run.environment?.lock?.folders ?? [],
          sectionNote: deliverNote?.text ? `A note from the operator: ${deliverNote.text}` : '',
        }), null, 2)}\n`);
        const c2 = localStream.command();
        cmd = { bin: c2.bin, args: c2.args, input: prompt, localFile };
      } else {
        const c2 = codexStream.command({ bin: a.bin ?? 'codex', model, mcpServers: cfg.mcpServers, cwd: dir, resume });
        cmd = { bin: c2.bin, args: c2.args, input: prompt };
      }
      const env = agentEnv(agent, { home, base, extra: { TI_RUN: dir, TI_ATTEMPT: attempt, ...(cmd.localFile ? { TI_LOCAL: cmd.localFile } : {}) } });
      const map = agent === 'claude' ? mapClaude : mapCodex;
      const sessions = [];

      let stopInfo = null;
      let proc;
      const stopWith = (code, reason) => {
        if (stopInfo) return;
        stopInfo = { code, reason };
        proc?.stop(reason);
      };

      // One poll: new log lines, changed scores, the verdict check, admit refusals and the kit.
      let logOffset = progressFrom;
      let lastScores = readScores(md);
      let pendingProblem = null;
      let pendingLost = '';
      let admitSeen = 0;
      // Row-order refusals in this try. The agent finishes the row it was told and asks again; the third ends the try.
      let orderRefusals = 0;
      // Broken-line refusals in this try. The agent fixes its own line and asks again; the third ends the try.
      let fixRefusals = 0;
      const admitsFile = join(dir, 'admits', `${attempt}.jsonl`);

      // The operator's requests for this attempt. fired: the transition reserved in run.json.
      let pendingPause = null;
      let pendingNote = null;
      let fired = null;
      let sending = 0;
      let endAfterStart = false;
      // A note carried into this attempt is its own to deliver: it is not answered again as a stale request.
      const handled = new Set(deliverNote ? [deliverNote.id] : []);
      const reserve = (c) => { fired = c; save({ control: c }); };
      const rowEnded = (row) => SCORED.includes(scoreKind(readScores(readOrEmpty(resultsPath)).get(row)?.score ?? ''))
        && Boolean(parseProgress(readOrEmpty(logPath)).rows.get(row)?.endedAt);
      const session = () => sessions[0] ?? null;
      const pausedAt = (row) => ({ attempt, section: L, row, session: session() });
      const firePause = () => {
        if (!pendingPause || fired || stopInfo) return;
        reserve({ id: pendingPause.id, kind: 'pause', paused: pausedAt(pendingPause.row) });
        stopWith('control', PAUSED);
      };
      const fireNote = () => {
        if (!pendingNote || fired || stopInfo) return;
        status(pendingNote.id, 'taking');
        reserve({ id: pendingNote.id, kind: 'note', row: pendingNote.row, attempt, text: pendingNote.text, session: session() });
        pendingNote = null;
        stopWith('control', 'a note from the operator');
      };
      // Why a skip or note cannot take its row now: it ended, or the agent is on another row.
      const notOpen = (row) => (rowEnded(row) || section.ids.indexOf(row) < section.ids.indexOf(openRow) ? 'the row is no longer open' : 'the row is not open');
      const sentNote = (r) => (res) => {
        sending -= 1;
        if (res === 'written') {
          writeMark(dir, { row: r.row, attempt, kind: 'helped', requestId: r.id, at: at() });
          status(r.id, 'delivered');
        } else { pendingNote = r; status(r.id, 'waiting'); }
      };
      // One control is in progress at a time, in file order; a Stop goes before any of them.
      const inProgress = () => Boolean(fired || pendingPause || pendingNote || sending > 0);
      const handleRequests = () => {
        if (stopInfo && stopInfo.code !== 'control') return;
        const reqs = openRequests().filter((r) => !handled.has(r.id));
        const stop = reqs.find((r) => r.kind === 'stop');
        if (stop && fired?.kind !== 'stop') {
          handled.add(stop.id);
          status(stop.id, 'taking');
          reserve({ id: stop.id, kind: 'stop', row: openRow ?? stop.row, attempt });
          stopInfo = null;
          stopWith('control', PAGE_STOP);
        }
        for (const r of reqs) {
          if (r.kind === 'stop' || handled.has(r.id)) continue;
          if (fired?.kind === 'stop') return;
          // Requests that would change nothing are answered at once; the rest wait their turn.
          const answerable = r.kind === 'resume' || r.attempt !== attempt;
          if (!answerable && inProgress()) return;
          handled.add(r.id);
          if (r.kind === 'resume') { status(r.id, 'refused', { reason: 'the run is not paused' }); continue; }
          if (r.attempt !== attempt) { status(r.id, 'refused', { reason: 'this attempt has ended' }); continue; }
          if (r.kind === 'pause') {
            if (r.row !== openRow) { status(r.id, 'refused', { reason: 'the row is no longer open' }); continue; }
            pendingPause = r;
            status(r.id, 'waiting');
            continue;
          }
          // A note may still take the row that just ended: it then helps the next row, at admit's boundary.
          const open = r.row === openRow && (r.kind === 'note' || !rowEnded(r.row));
          if (!open || fired) { status(r.id, 'refused', { reason: open ? 'the run is changing' : notOpen(r.row) }); continue; }
          if (r.kind === 'skip') {
            status(r.id, 'taking');
            reserve({ id: r.id, kind: 'skip', row: r.row, attempt, session: session() });
            writeMark(dir, { row: r.row, attempt, kind: 'skip', requestId: r.id, at: at() });
            stopWith('control', `the operator skipped ${r.row}`);
          } else if (agent === 'claude' && typeof proc?.send === 'function' && !rowEnded(r.row)) {
            status(r.id, 'taking');
            sending += 1;
            proc.send(claudeStream.input(`A note from the operator: ${r.text}`)).then(sentNote(r)).catch((e) => {
              if (!pollError) { pollError = e; stopWith('error', 'the runner could not check the run'); }
            });
          } else {
            pendingNote = r;
            status(r.id, 'waiting');
          }
        }
      };

      const poll = () => {
        const fresh = readFrom(logPath, logOffset);
        logOffset = fresh.next;
        for (const line of fresh.text.split('\n')) {
          if (line.trim() === '') continue;
          const start = line.match(/^\S+\s+START\s+([A-Z][0-9]+)\s*$/);
          if (start) {
            openRow = start[1];
            if (deliverNote) {
              writeMark(dir, { row: openRow, attempt, kind: 'helped', requestId: deliverNote.id, at: at() });
              status(deliverNote.id, 'delivered');
              clearControl(deliverNote.id);
              deliverNote = null;
            }
          }
          log.add({ kind: 'log', line });
        }
        let now2 = readOrEmpty(resultsPath);
        // Lost or doubled lines are put back only when two polls running see the same ones: the agent
        // may be mid-write.
        const lost = lostRows(now2);
        if (lost && lost === pendingLost) { now2 = heal(now2, log); pendingLost = ''; } else pendingLost = lost;
        saveGood(now2);
        const scores = readScores(now2);
        for (const id of section.ids) {
          const was = lastScores.get(id);
          const is = scores.get(id);
          if (is && (!was || was.score !== is.score || was.via !== is.via || was.note !== is.note)) {
            log.add({ kind: 'verdict', row: id, score: is.score, via: is.via, note: is.note });
          }
        }
        lastScores = scores;
        const v = check(now2, todo);
        // A results problem must hold on two polls running: the agent may be mid-write.
        if (v?.code === 1) {
          if (pendingProblem === v.reason) stopWith(v.code, v.reason);
          pendingProblem = v.reason;
        } else {
          pendingProblem = null;
          if (v) stopWith(v.code, v.reason);
        }
        handleRequests();
        const records = readOrEmpty(admitsFile).split('\n').filter(Boolean);
        for (const l of records.slice(admitSeen)) {
          let r;
          try { r = JSON.parse(l); } catch { continue; }
          if (r?.ok === false && typeof r.reason === 'string') {
            // The operator's own barrier: the runner applies the control; a skipped row is not a refusal.
            // Admit and the runner take the same first request in file order; only one is ever pending.
            if (r.reason === 'the operator paused the run' || r.reason === 'a note from the operator is waiting') { firePause(); fireNote(); continue; }
            if (r.reason.startsWith('the operator skipped ')) continue;
            if (orderRefusal(r.reason)) {
              orderRefusals += 1;
              if (orderRefusals < ORDER_REFUSALS) continue;
              stopWith('refused', `admit refused the row order ${ORDER_REFUSALS} times: ${r.reason}`);
              continue;
            }
            if (brokenRows(r.reason)) {
              fixRefusals += 1;
              if (fixRefusals < FIX_REFUSALS) continue;
              stopWith('refused', `admit refused broken results lines ${FIX_REFUSALS} times: ${r.reason}`);
              continue;
            }
            const code = refusalCode(r.reason);
            stopWith(code ?? 'refused', code === 4 ? `the tester wrote "Stopped at" in ${resultsPath}; read the reason there` : r.reason);
          }
        }
        admitSeen = records.length;
        if (pendingPause && rowEnded(pendingPause.row)) firePause();
        const busy2 = busyNow();
        if (busy2) stopWith(5, `the kit run is going: ${busy2}`);
      };

      // --keep-raw: the agent's own bytes, for the operator only. Nothing serves or exports raw/.
      const raw = {};
      if (keepRaw) {
        mkdirSync(join(dir, 'raw'), { recursive: true, mode: 0o700 });
        chmodSync(join(dir, 'raw'), 0o700);
        raw.rawStdout = join(dir, 'raw', `${attempt}.jsonl`);
        raw.rawStderr = join(dir, 'raw', `${attempt}.stderr`);
      }
      // A finished Claude agent whose process stays up (a background shell it left running) is stopped
      // after exitWaitMs, so the run goes on. The try ends as usual and its rows are read as written.
      let exitTimer = null;
      const closeInput = () => {
        proc.endInput?.();
        exitTimer ??= setTimeout(() => {
          proc.stop('the agent finished but did not exit');
          // A failed write ends the run like any other event log failure, once the agent is gone.
          try {
            log.add({ kind: 'system', text: `The agent finished but did not exit after ${Math.round(exitWaitMs / 1000)} seconds; the runner stopped it.` });
          } catch (e) {
            if (!pollError) {
              failure = 'the events could not be written';
              pollError = Object.assign(new Error(failure), { code: e?.code });
              stopWith('error', failure);
            }
          }
        }, exitWaitMs);
      };
      proc = startAgent({
        bin: cmd.bin, args: cmd.args, env, cwd: dir, input: cmd.input, keepInput: agent === 'claude', limitMs: minutes * 60000, ...raw,
        onJson: (o, size) => {
          // A line the mapping cannot handle (too deep, an odd shape) is one unreadable line, not a crash.
          let evs;
          try {
            const id = sessionIdOf(agent, o);
            if (id && !sessions.includes(id)) sessions.push(id);
            evs = [...map(o)];
          } catch { log.unreadable(size ?? 0); return; }
          for (const ev of evs) log.add(ev);
          // Claude keeps its input open for notes; after a result with no note being written, it is closed
          // so the agent can end.
          if (agent === 'claude' && o?.type === 'result' && sending === 0) {
            if (proc) closeInput(); else endAfterStart = true;
          }
        },
        onUnreadable: (size) => log.unreadable(size),
        onStderr: (line, size) => log.stderr(line, size),
      });
      if (endAfterStart) closeInput();
      // The leader's identity, for a later runner to check while this attempt is open.
      // A check that throws stops the agent; the run is then left failed, not running.
      let pollError = null;
      let failure = 'the runner could not check the run';
      if (Number.isInteger(proc.pid)) {
        let boot0 = null;
        try { boot0 = bootId(); } catch { /* none */ }
        // A record that cannot be saved stops the agent first, through the normal stop and wait below.
        try {
          save({ open: { attempt, section: L, rows: todo, progressFrom, process: { pid: proc.pid, bootId: boot0, start: startTime(proc.pid) } } });
        } catch (e) {
          failure = 'the run record could not be written';
          pollError = Object.assign(new Error(failure), { code: e?.code });
          stopWith('error', failure);
        }
      }
      const safePoll = () => {
        try { poll(); } catch (e) {
          if (!pollError) { pollError = e; stopWith('error', 'the runner could not check the run'); }
        }
      };
      const onAbort = () => stopWith(2, OPERATOR);
      signal?.addEventListener('abort', onAbort);
      if (signal?.aborted) onAbort();
      const timer = setInterval(safePoll, pollMs);
      let done;
      try {
        done = await proc.done;
      } catch (e) {
        // The agent never ran: the try does not count, and the run can be resumed once it can start.
        st.interrupted += 1;
        const why = /^[A-Z0-9_]+$/.test(e?.code ?? '') ? e.code : 'error';
        say(`stopped: the agent could not start (${why})`, log);
        save({ state: 'failed', failure: `the agent could not start (${why})`, resumable: true, open: null });
        throw e;
      } finally {
        clearInterval(timer);
        clearTimeout(exitTimer);
        signal?.removeEventListener('abort', onAbort);
      }
      safePoll();
      // A raw copy or an event log that failed stopped the agent; it ends the run like a failed check,
      // with its own reason.
      if (!pollError && done.rawError) {
        failure = 'the raw output could not be written';
        pollError = Object.assign(new Error(failure), { code: done.rawError });
      }
      if (!pollError && done.sinkError) {
        failure = 'the events could not be written';
        pollError = Object.assign(new Error(failure), { code: done.sinkError });
      }

      // A process left in the agent's group, still the same process (PID and start time from the agent's
      // own snapshot, checked again now). It is found before any other exit, so no path drops it: the run
      // then stops with code 6 and the survivors, in one run.json update, and the caller keeps the locks.
      let boot = null;
      try { boot = bootId(); } catch { /* no boot ID: nothing can be shown alive */ }
      const alive = (done.survivors ?? [])
        .filter((m) => Number.isInteger(m?.pid) && Number.isInteger(m?.start))
        .map((m) => ({ pid: m.pid, bootId: boot, start: m.start }))
        .filter((o) => ownerAlive(o));

      if (pollError) {
        st.interrupted += 1;
        const why = /^[A-Z0-9_]+$/.test(pollError?.code ?? '') ? pollError.code : 'error';
        // runner.txt gets the line first; the event copy may fail when the event log is what broke.
        try { say(`stopped: ${failure} (${why})`, log); } catch { /* the run record below still says why */ }
        if (alive.length) return finish(6, 'a process outlived the agent', log, { survivors: alive });
        save({ state: 'failed', failure: `${failure} (${why})`, resumable: true, open: null });
        throw pollError;
      }

      // A pause aimed at a row that ended before the agent did still pauses; any other request this attempt
      // held is over with it.
      // A Stop leaves these to finalStop, which refuses them.
      if (pendingPause && !fired) {
        if (rowEnded(pendingPause.row)) { fired = { id: pendingPause.id, kind: 'pause', paused: pausedAt(pendingPause.row) }; save({ control: fired }); }
        else status(pendingPause.id, 'refused', { reason: 'this attempt has ended' });
      }
      if (fired?.kind !== 'stop') {
        if (pendingNote) status(pendingNote.id, 'not delivered');
        if (deliverNote) { status(deliverNote.id, 'not delivered'); clearControl(deliverNote.id); }
      }

      // A try the runner interrupted (the kit, the operator, or a control from the page) does not count.
      const interrupted = stopInfo?.code === 5 || stopInfo?.code === 2 || stopInfo?.code === 'control';
      if (interrupted) st.interrupted += 1; else st.tries += 1;
      const exit = exitOf(done);
      st.exits.push(exit);
      st.sessions.push(...sessions.filter((id) => !st.sessions.includes(id)));
      // The local tester exits 3 when the model's address stops answering: a fault of the setup, not a score.
      say(`section ${L} try ${interrupted ? st.tries + 1 : st.tries} end, exit ${exit}${agent === 'local' && exit === 3 ? ': the model stopped answering' : ''}`, log);

      // A row is complete when both its END line and a valid score are there, in either order.
      const after = heal(readOrEmpty(resultsPath), log);
      saveGood(after);
      const scores = readScores(after);
      const ends = parseProgress(readOrEmpty(logPath)).rows;
      const valid = (id) => SCORED.includes(scoreKind(scores.get(id)?.score ?? ''));
      st.complete = section.ids.filter((id) => valid(id) && ends.get(id)?.endedAt);
      for (const id of todo) if (valid(id) && !ends.get(id)?.endedAt) log.add({ kind: 'system', text: `${id} scored without an END line` });

      if (alive.length && fired?.kind === 'stop') return finalStop(fired.id, fired.row, log, alive);
      if (alive.length) return finish(6, 'a process outlived the agent', log, { survivors: alive });
      save({ open: null });
      if (fired?.kind === 'stop') return finalStop(fired.id, fired.row, log);
      if (fired?.kind === 'pause') {
        const p = await pauseNow(fired.paused, fired.id, log);
        if (p.end) return p.end;
        carry = p.carry;
        continue;
      }
      if (fired?.kind === 'skip') {
        status(fired.id, 'applied');
        save({ control: null });
        carry = { section: L, resume: fired.session, skipped: fired.row };
      }
      if (fired?.kind === 'note') carry = { section: L, resume: fired.session, note: { id: fired.id, text: fired.text } };
      if (stopInfo && stopInfo.code !== 'refused' && stopInfo.code !== 'control') return finish(stopInfo.code, stopInfo.reason, log);
      // Problems in this try's own rows get one repair try, in the same session, within the section's 2 tries.
      const v = check(after, todo);
      if (v) return finish(v.code, v.reason, log);
      const own = [...new Set(problems(after, checklist.ids).map(rowOf).filter((id) => todo.includes(id)))];
      if (own.length) carry = { ...(carry ?? { section: L, resume: sessions[0] ?? null }), repair: own };
    }
  }
  if (carry?.note) { status(carry.note.id, 'not delivered'); clearControl(carry.note.id); }
  return finish(0, null);
}
