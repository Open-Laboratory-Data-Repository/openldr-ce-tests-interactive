// Runs a checklist's sections the way the kit's run-all.sh and run-section.sh do (openldr_ce cc5160760,
// docs/testing/cli-run), one agent try at a time, and checks the results while each try runs.
//   0 finished                         1 results problems, or a section unfinished after 2 tries
//   2 stopped by the operator          3 a root row scored FAIL or BUG
//   4 the tester wrote "Stopped at"    5 the kit run started: paused, can resume
//   6 a process outlived the agent
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, openSync, readSync, closeSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { constants } from 'node:os';
import { parseChecklist } from './checklist.mjs';
import { readScores, scoreKind, problems, rootStop, stoppedAt, unscoredIds } from './results.mjs';
import { parseProgress } from './progress.mjs';
import { readRun, writeRun, fill } from './run-folder.mjs';
import { sectionPrompt, sectionMinutes, mcpConfig } from './section.mjs';
import { createEventLog, mapClaude, mapCodex, sessionIdOf } from './events.mjs';
import { agentEnv } from './agent-home.mjs';
import { startAgent as realStartAgent } from './agent-process.mjs';
import { localStamp } from './preflight.mjs';
import { bootId, startTime, ownerAlive } from './owner.mjs';
import { expandHome } from './paths.mjs';
import * as claudeStream from './streams/claude.mjs';
import * as codexStream from './streams/codex.mjs';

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

// What an admit refusal means for the run: its exit code, or null when only this try ends.
function refusalCode(reason) {
  if (/^the kit run is going/.test(reason)) return 5;
  if (/^root row /.test(reason)) return 3;
  if (/^Stopped at is filled/.test(reason)) return 4;
  if (/^the results are broken/.test(reason)) return 1;
  return null;
}

export async function runChecklist({
  dir, agent, home, startAgent = realStartAgent, kitBusy = () => null, signal, pollMs = 2000,
  now = () => new Date(), base = process.env, keepRaw = false,
}) {
  const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  const run = settings.run;
  const checklistMd = readFileSync(join(dir, 'checklist.md'), 'utf8');
  const checklist = parseChecklist(checklistMd);
  const template = readFileSync(join(dir, 'section-prompt.md'), 'utf8');
  const resultsPath = join(dir, 'results.md');
  const logPath = join(dir, 'progress.log');
  const eventsPath = join(dir, 'events.jsonl');
  const values = { RUN: dir, CHECKOUT: join(dir, 'checkout') };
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

  // The kit's checks, in its order: problems, root stop, Stopped at.
  const check = (md) => {
    const p = problems(md, checklist.ids);
    if (p.length) return { code: 1, reason: `results file problems: ${p.join('; ')} (fix those lines in ${resultsPath}, then run again)` };
    const root = rootStop(md, checklist.roots);
    if (root) return { code: 3, reason: `root row ${root}` };
    // The reason itself stays in results.md; it is not copied into runner.txt or the events.
    if (stoppedAt(md).trim() !== '') return { code: 4, reason: `the tester wrote "Stopped at" in ${resultsPath}; read the reason there` };
    return null;
  };
  const finish = (code, reason, log = runLog, extra = {}) => {
    say(code === 0 ? 'run finished' : `stopped: ${reason}`, log);
    save({ ...STATES[code], stoppedReason: code === 0 ? null : reason, open: null, ...extra });
    return { code, reason: code === 0 ? 'finished' : reason };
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
  for (const section of checklist.sections) {
    const L = section.letter;
    for (;;) {
      if (signal?.aborted) return finish(2, OPERATOR);
      const md = readOrEmpty(resultsPath);
      const c = check(md);
      if (c) return finish(c.code, c.reason);
      const todo = unscoredIds(md, section.ids);
      if (todo.length === 0) break;
      const st = sections[L] ?? fresh();
      sections[L] = st;
      if (st.tries >= 2) return finish(1, `section ${L} unfinished after 2 tries`);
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
      const prompt = sectionPrompt({ dir, template, checklistMd, notes: run.notes, letter: L, resultsMd: md, tried });
      const minutes = sectionMinutes(settings.timeLimits, todo);
      save({ state: 'running', open: { attempt, section: L, rows: todo } });

      let openRow = null;
      const log = createEventLog(eventsPath, { section: L, rowOf: () => openRow, attemptOf: () => attempt, now, secretCommands });
      say(`section ${L} try ${st.tries + 1} start: ${todo.join(', ')}`, log);

      // The command, as the kit builds it: the MCP config of this moment, and only folders that exist.
      const cfg = mcpConfig(run, values);
      const addDirs = (run.addDirs ?? []).map((d) => expandHome(fill(d, values))).filter((d) => existsSync(d));
      const a = run.agents[agent];
      let cmd;
      if (agent === 'claude') {
        const mcpFile = join(dir, `mcp-${L}.json`);
        writeFileSync(mcpFile, `${JSON.stringify(cfg, null, 2)}\n`);
        const c2 = claudeStream.command({ bin: a.bin ?? 'claude', model, mcpConfig: mcpFile, addDirs, allowedTools: run.allowedTools ?? [], cwd: dir });
        cmd = { bin: c2.bin, args: c2.args, input: claudeStream.input(prompt) };
      } else {
        const c2 = codexStream.command({ bin: a.bin ?? 'codex', model, mcpServers: cfg.mcpServers, cwd: dir });
        cmd = { bin: c2.bin, args: c2.args, input: prompt };
      }
      const env = agentEnv(agent, { home, base, extra: { TI_RUN: dir, TI_ATTEMPT: attempt } });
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
      let logOffset = statSync(logPath, { throwIfNoEntry: false })?.size ?? 0;
      let lastScores = readScores(md);
      let pendingProblem = null;
      let admitSeen = 0;
      const admitsFile = join(dir, 'admits', `${attempt}.jsonl`);
      const poll = () => {
        const fresh = readFrom(logPath, logOffset);
        logOffset = fresh.next;
        for (const line of fresh.text.split('\n')) {
          if (line.trim() === '') continue;
          const start = line.match(/^\S+\s+START\s+([A-Z][0-9]+)\s*$/);
          if (start) openRow = start[1];
          log.add({ kind: 'log', line });
        }
        const now2 = readOrEmpty(resultsPath);
        const scores = readScores(now2);
        for (const id of section.ids) {
          const was = lastScores.get(id);
          const is = scores.get(id);
          if (is && (!was || was.score !== is.score || was.via !== is.via || was.note !== is.note)) {
            log.add({ kind: 'verdict', row: id, score: is.score, via: is.via, note: is.note });
          }
        }
        lastScores = scores;
        const v = check(now2);
        // A results problem must hold on two polls running: the agent may be mid-write.
        if (v?.code === 1) {
          if (pendingProblem === v.reason) stopWith(v.code, v.reason);
          pendingProblem = v.reason;
        } else {
          pendingProblem = null;
          if (v) stopWith(v.code, v.reason);
        }
        const records = readOrEmpty(admitsFile).split('\n').filter(Boolean);
        for (const l of records.slice(admitSeen)) {
          let r;
          try { r = JSON.parse(l); } catch { continue; }
          if (r?.ok === false && typeof r.reason === 'string') {
            const code = refusalCode(r.reason);
            stopWith(code ?? 'refused', code === 4 ? `the tester wrote "Stopped at" in ${resultsPath}; read the reason there` : r.reason);
          }
        }
        admitSeen = records.length;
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
      proc = startAgent({
        bin: cmd.bin, args: cmd.args, env, cwd: dir, input: cmd.input, limitMs: minutes * 60000, ...raw,
        onJson: (o, size) => {
          // A line the mapping cannot handle (too deep, an odd shape) is one unreadable line, not a crash.
          let evs;
          try {
            const id = sessionIdOf(agent, o);
            if (id && !sessions.includes(id)) sessions.push(id);
            evs = [...map(o)];
          } catch { log.unreadable(size ?? 0); return; }
          for (const ev of evs) log.add(ev);
        },
        onUnreadable: (size) => log.unreadable(size),
        onStderr: (line, size) => log.stderr(line, size),
      });
      // The leader's identity, for a later runner to check while this attempt is open.
      // A check that throws stops the agent; the run is then left failed, not running.
      let pollError = null;
      let failure = 'the runner could not check the run';
      if (Number.isInteger(proc.pid)) {
        let boot0 = null;
        try { boot0 = bootId(); } catch { /* none */ }
        // A record that cannot be saved stops the agent first, through the normal stop and wait below.
        try {
          save({ open: { attempt, section: L, rows: todo, process: { pid: proc.pid, bootId: boot0, start: startTime(proc.pid) } } });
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
        say(`stopped: ${failure} (${why})`, log);
        if (alive.length) return finish(6, 'a process outlived the agent', log, { survivors: alive });
        save({ state: 'failed', failure: `${failure} (${why})`, resumable: true, open: null });
        throw pollError;
      }

      // A try the runner interrupted (the kit, or the operator) does not count.
      const interrupted = stopInfo?.code === 5 || stopInfo?.code === 2;
      if (interrupted) st.interrupted += 1; else st.tries += 1;
      const exit = exitOf(done);
      st.exits.push(exit);
      st.sessions.push(...sessions.filter((id) => !st.sessions.includes(id)));
      say(`section ${L} try ${interrupted ? st.tries + 1 : st.tries} end, exit ${exit}`, log);

      // A row is complete when both its END line and a valid score are there, in either order.
      const after = readOrEmpty(resultsPath);
      const scores = readScores(after);
      const ends = parseProgress(readOrEmpty(logPath)).rows;
      const valid = (id) => SCORED.includes(scoreKind(scores.get(id)?.score ?? ''));
      st.complete = section.ids.filter((id) => valid(id) && ends.get(id)?.endedAt);
      for (const id of todo) if (valid(id) && !ends.get(id)?.endedAt) log.add({ kind: 'system', text: `${id} scored without an END line` });

      if (alive.length) return finish(6, 'a process outlived the agent', log, { survivors: alive });
      save({ open: null });
      if (stopInfo && stopInfo.code !== 'refused') return finish(stopInfo.code, stopInfo.reason, log);
      const v = check(after);
      if (v) return finish(v.code, v.reason, log);
    }
  }
  return finish(0, null);
}
