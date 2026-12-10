// Evidence files of a run: which names may be served, and whether this request may see one.
import { realpathSync, openSync, fstatSync, readSync, closeSync, constants } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash } from 'node:crypto';

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TYPES = {
  '.png': ['image', 'image/png'],
  '.jpg': ['image', 'image/jpeg'],
  '.jpeg': ['image', 'image/jpeg'],
  '.webp': ['image', 'image/webp'],
  '.txt': ['text', 'text/plain; charset=utf-8'],
  '.log': ['text', 'text/plain; charset=utf-8'],
  '.md': ['text', 'text/plain; charset=utf-8'],
};

const MAX_BYTES = 20 * 1024 * 1024;

// A regular file directly in root, not a link, with a known extension and at most maxBytes long.
// It is opened once without following links; the type check, the hash and the bytes all come from that
// one descriptor, so a file swapped after the check is never served under an older release.
// O_NONBLOCK keeps a named pipe from stalling the open. Anything else is null.
// anchored: root is already a held-open folder (/proc/self/fd/N) and is used as it is, not resolved.
// A file that grows while it is read answers { growing: true, name }: it is still being written.
export function resolveEvidence(root, name, { maxBytes = MAX_BYTES, anchored = false, fstat = fstatSync } = {}) {
  if (typeof name !== 'string' || !SAFE_NAME.test(name)) return null;
  const known = TYPES[extname(name).toLowerCase()];
  if (!known) return null;
  let fd = null;
  try {
    const path = join(anchored ? root : realpathSync(root), name);
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstat(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    // One byte past the stated size shows the file grew while being read: it is still being written.
    const cap = st.size + 1;
    const buf = Buffer.alloc(cap);
    let n = 0;
    for (let got; n < cap && (got = readSync(fd, buf, n, cap - n, null)) > 0;) n += got;
    if (n > st.size) return { growing: true, name };
    const bytes = buf.subarray(0, n);
    const version = createHash('sha256').update(bytes).digest('hex');
    return { path, name, size: n, mtimeMs: st.mtimeMs, type: known[0], contentType: known[1], version, bytes };
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

export function rowOf(name) {
  return /^[A-Z][0-9]+/.exec(String(name))?.[0] ?? null;
}

// open serves; held serves unless the row is held and this file at this version has no release;
// strict serves only a released file at this version. An unknown mode asks for approval.
export function evidenceDecision({ mode, heldRows, row, name, version, releases }) {
  const released = releases.some((r) => r.name === name && r.version === version);
  if (mode === 'open') return 'serve';
  if (mode === 'held') return heldRows.includes(row) && !released ? 'held' : 'serve';
  if (mode === 'strict') return released ? 'serve' : 'approval';
  return 'approval';
}
