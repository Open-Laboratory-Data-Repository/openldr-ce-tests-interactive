// The run's control files: what the page asked for, what the runner did about it, and the rows a request
// marked. All three live in <run>/control and are JSON lines. Every read and write goes through the pinned
// run folder and refuses links, so a swapped name cannot send a write elsewhere.

import { openSync, writeSync, readSync, fstatSync, closeSync, mkdirSync, constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { withDir, readRegular } from './run-view.mjs';

export const KINDS = ['pause', 'resume', 'stop', 'skip', 'note'];
export const NOTE_MAX = 2000;
// Outcomes after which a request is done. taking and waiting are not: the runner still holds the request.
export const TERMINAL = ['applied', 'refused', 'delivered', 'not delivered', 'uncertain'];

const ATTEMPT = /^[A-Z]{1,2}-[0-9]{1,4}$/;
const ROW = /^[A-Z][0-9]+$/; // the checklist's row ID pattern
const FILES = { requests: 'requests.jsonl', applied: 'applied.jsonl', marks: 'marks.jsonl' };

const no = (reason) => ({ ok: false, reason });

// A page request, checked and reduced to the fields the runner reads.
export function checkRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return no('the request is not an object');
  const { kind, attempt, row, text } = body;
  if (!KINDS.includes(kind)) return no('unknown kind');
  if (typeof attempt !== 'string' || !ATTEMPT.test(attempt)) return no('bad attempt');
  if (typeof row !== 'string' || !ROW.test(row)) return no('bad row');
  if (kind !== 'note') {
    if (text !== undefined) return no('only a note has text');
    return { ok: true, request: { kind, attempt, row } };
  }
  if (typeof text !== 'string' || !text.trim()) return no('a note needs text');
  const t = text.trim();
  if (t.length > NOTE_MAX) return no(`a note is at most ${NOTE_MAX} characters`);
  return { ok: true, request: { kind, attempt, row, text: t } };
}

// A run folder the caller already holds open (/proc/self/fd/N) is used as it is: reopening that name with
// O_NOFOLLOW would refuse it, since its last part is the descriptor's link. Any other path is pinned here.
const PINNED = /^\/proc\/self\/fd\/[0-9]+$/;
const withRun = (dir, fn) => (PINNED.test(dir) ? fn(dir) : withDir(dir, fn));

// Appends one whole line to a control file, making the control folder (700) and the file (600) if missing.
// The open never waits and never follows a link, and anything but a regular file is refused. A file whose
// last line was cut gets a newline first, so the new record cannot join it. A short write is an error.
// Calls are synchronous, so two page requests in one server never interleave their lines.
function append(dir, name, obj) {
  withRun(dir, (run) => {
    try { mkdirSync(`${run}/control`, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    withDir(`${run}/control`, (c) => {
      const flags = constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
      const fd = openSync(`${c}/${name}`, flags, 0o600);
      try {
        const st = fstatSync(fd);
        const { size } = st;
        if (!st.isFile()) throw Object.assign(new Error(`control/${name} is not a regular file`), { code: 'ENOTREG' });
        let torn = false;
        if (size > 0) {
          const last = Buffer.alloc(1);
          torn = readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
        }
        const line = Buffer.from(`${torn ? '\n' : ''}${JSON.stringify(obj)}\n`);
        const n = writeSync(fd, line);
        if (n !== line.length) throw Object.assign(new Error(`control/${name}: short write`), { code: 'EIO' });
      } finally { closeSync(fd); }
    });
  });
}

// The objects of one control file, skipping lines that are not JSON objects with the field `key`.
// A missing control folder or file reads as empty.
function lines(dir, name, key) {
  let text;
  try {
    text = withRun(dir, (run) => withDir(`${run}/control`, (c) => readRegular(`${c}/${name}`)));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try {
      const o = JSON.parse(l);
      if (o && typeof o === 'object' && !Array.isArray(o) && typeof o[key] === 'string') out.push(o);
    } catch { /* a broken line is skipped */ }
  }
  return out;
}

export function appendRequest(dir, request, { who, now = () => new Date() }) {
  const id = randomUUID();
  append(dir, FILES.requests, { id, ...request, who, at: now().toISOString() });
  return id;
}

export function readControl(dir) {
  const applied = new Map();
  for (const a of lines(dir, FILES.applied, 'id')) applied.set(a.id, a);
  return {
    requests: lines(dir, FILES.requests, 'id'),
    applied,
    marks: lines(dir, FILES.marks, 'requestId'),
  };
}

export function writeApplied(dir, entry) {
  append(dir, FILES.applied, entry);
}

// Writes a request's mark unless one with the same requestId is already there. The runner is the only
// writer, so the check and the append do not race.
export function writeMark(dir, mark) {
  if (lines(dir, FILES.marks, 'requestId').some((m) => m.requestId === mark.requestId)) return false;
  append(dir, FILES.marks, mark);
  return true;
}

export function requestStatus(request, applied) {
  return applied.get(request.id)?.outcome ?? 'requested';
}
