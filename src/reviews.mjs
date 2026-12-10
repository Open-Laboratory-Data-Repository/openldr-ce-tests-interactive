// The operator's own verdicts on rows, with a remark and up to three pictures. One JSON line per save or
// withdrawal in <dir>/review.jsonl, pictures in <dir>/review/. dir is the run's operator folder, or a state
// folder for the kit run: never a folder the agent works in. Every read and write holds the folder open
// and never follows a link, as the control files do.

import { openSync, writeSync, readSync, fstatSync, closeSync, mkdirSync, constants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { withDir, readRegular } from './run-view.mjs';

// The same limit as a note (control.mjs NOTE_MAX). Not imported: control.mjs loads run-view.mjs, which
// loads this file, so reading it here at load time would see it unset.
export const REMARK_MAX = 2000;
export const PICTURE_MAX = 10 * 1024 * 1024;
export const PICTURES_PER_ENTRY = 3;
// The longest valid remark in any script (6 bytes a UTF-16 unit in JSON), plus the other fields.
export const REVIEW_BODY_MAX = REMARK_MAX * 6 + 2048;
export const PICTURE_NAME = /^([A-Z][0-9]+)-[0-9a-f]{16}\.(png|jpg|webp)$/;
export const VERDICTS = ['PASS', 'FAIL', 'BUG'];

const FILE = 'review.jsonl';
const PICTURES = 'review';
const ROW = /^[A-Z][0-9]+$/;
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const no = (reason) => ({ ok: false, reason });
const startsWith = (bytes, sig, at = 0) => bytes.length >= at + sig.length && bytes.subarray(at, at + sig.length).equals(sig);

// The picture's kind from its declared type, only when its first bytes are that type.
// The declared type alone, so a wrong one is refused before the upload is read.
export const pictureTypeOf = (contentType) => String(contentType ?? '').split(';')[0].trim().toLowerCase();
export const pictureTypeAllowed = (contentType) => ['image/png', 'image/jpeg', 'image/webp'].includes(pictureTypeOf(contentType));

export function pictureKind(contentType, bytes) {
  const type = pictureTypeOf(contentType);
  if (type === 'image/png' && startsWith(bytes, PNG_SIG)) return 'png';
  if (type === 'image/jpeg' && startsWith(bytes, Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (type === 'image/webp' && startsWith(bytes, Buffer.from('RIFF')) && startsWith(bytes, Buffer.from('WEBP'), 8)) return 'webp';
  return null;
}

// A folder the caller already holds open (/proc/self/fd/N) is used as it is: reopening that name with
// O_NOFOLLOW would refuse it. Any other path is opened here, never through a link.
const PINNED = /^\/proc\/self\/fd\/[0-9]+$/;
const held = (dir, fn) => (PINNED.test(dir) ? fn(dir) : withDir(dir, fn));

// Makes the review folder (700) when missing, then calls fn with it held open. A link is refused.
function inReviewDir(dir, fn) {
  if (!PINNED.test(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return held(dir, fn);
}

function writeAll(fd, buf, what) {
  const n = writeSync(fd, buf);
  if (n !== buf.length) throw Object.assign(new Error(`${what}: short write`), { code: 'EIO' });
}

export function savePicture(dir, row, ext, bytes) {
  if (!ROW.test(row) || !TYPES[ext]) throw new Error('bad picture');
  const name = `${row}-${randomBytes(8).toString('hex')}.${ext}`;
  inReviewDir(dir, (d) => {
    try { mkdirSync(`${d}/${PICTURES}`, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    withDir(`${d}/${PICTURES}`, (p) => {
      const fd = openSync(`${p}/${name}`, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { writeAll(fd, bytes, name); } finally { closeSync(fd); }
    });
  });
  return name;
}

// True when the picture was saved in this review folder.
export function hasPicture(dir, name) {
  if (!PICTURE_NAME.test(name)) return false;
  try {
    return held(dir, (d) => withDir(`${d}/${PICTURES}`, (p) => {
      const fd = openSync(`${p}/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try { return fstatSync(fd).isFile(); } finally { closeSync(fd); }
    }));
  } catch { return false; }
}

// A save or withdrawal from the page, checked and reduced to the fields kept. A withdrawal has verdict null.
export function checkReview(body, { ids, hasPicture: has }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return no('the verdict is not an object');
  const { row, verdict, remark, pictures } = body;
  if (typeof row !== 'string' || !ROW.test(row) || !ids.includes(row)) return no('unknown row');
  if (verdict !== null && !VERDICTS.includes(verdict)) return no('the verdict is PASS, FAIL or BUG');
  if (typeof remark !== 'string' || !remark.trim()) return no('a verdict needs a remark');
  const text = remark.trim();
  if (text.length > REMARK_MAX) return no(`a remark is at most ${REMARK_MAX} characters`);
  if (!Array.isArray(pictures)) return no('pictures is a list');
  if (verdict === null && pictures.length) return no('a withdrawal has no pictures');
  if (pictures.length > PICTURES_PER_ENTRY) return no(`at most ${PICTURES_PER_ENTRY} pictures`);
  if (new Set(pictures).size !== pictures.length) return no('a picture is named twice');
  for (const p of pictures) {
    const m = typeof p === 'string' ? PICTURE_NAME.exec(p) : null;
    if (!m || m[1] !== row || !has(p)) return no('a picture was not uploaded for this row');
  }
  return { ok: true, review: { row, verdict, remark: text, pictures: [...pictures] } };
}

// Appends one entry, with the server's own id, who and time. A file whose last line was cut gets a newline
// first, so the new entry cannot join it.
export function appendReview(dir, review, { who, now = () => new Date() }) {
  const entry = {
    id: `r-${randomBytes(4).toString('hex')}`,
    row: review.row, verdict: review.verdict, remark: review.remark, pictures: review.pictures,
    who: String(who), t: now().toISOString(),
  };
  inReviewDir(dir, (d) => {
    const flags = constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const fd = openSync(`${d}/${FILE}`, flags, 0o600);
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) throw Object.assign(new Error(`${FILE} is not a regular file`), { code: 'ENOTREG' });
      let torn = false;
      if (st.size > 0) {
        const last = Buffer.alloc(1);
        torn = readSync(fd, last, 0, 1, st.size - 1) === 1 && last[0] !== 0x0a;
      }
      writeAll(fd, Buffer.from(`${torn ? '\n' : ''}${JSON.stringify(entry)}\n`), FILE);
    } finally { closeSync(fd); }
  });
  return entry;
}

const complete = (e) => e !== null && typeof e === 'object' && !Array.isArray(e)
  && typeof e.id === 'string' && typeof e.row === 'string' && ROW.test(e.row)
  && (e.verdict === null || VERDICTS.includes(e.verdict))
  && typeof e.remark === 'string' && Array.isArray(e.pictures) && e.pictures.every((p) => typeof p === 'string')
  && typeof e.who === 'string' && typeof e.t === 'string';

// Every entry, oldest first. A missing folder or file is none; a line that is not a whole entry is skipped.
export function readReviews(dir) {
  let text;
  try { text = held(dir, (d) => readRegular(`${d}/${FILE}`)); } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (complete(e)) out.push(e);
  }
  return out;
}

// Each row's newest entry, unless that entry withdrew the verdict.
export function currentReviews(entries) {
  const newest = new Map();
  for (const e of entries) newest.set(e.row, e);
  for (const [row, e] of newest) if (e.verdict === null) newest.delete(row);
  return newest;
}

// A picture's bytes, only for a name some entry gives. Anything else, or any failure, is null.
export function pictureFile(dir, name, entries) {
  const m = PICTURE_NAME.exec(String(name));
  if (!m || !entries.some((e) => e.pictures.includes(name))) return null;
  try {
    return held(dir, (d) => withDir(`${d}/${PICTURES}`, (p) => {
      const fd = openSync(`${p}/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.size > PICTURE_MAX) return null;
        const bytes = Buffer.alloc(st.size);
        let n = 0;
        for (let got; n < st.size && (got = readSync(fd, bytes, n, st.size - n, n)) > 0;) n += got;
        return { bytes: bytes.subarray(0, n), contentType: TYPES[m[2]] };
      } finally { closeSync(fd); }
    }));
  } catch { return null; }
}
