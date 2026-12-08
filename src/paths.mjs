// Paths as settings write them, and as the filesystem really has them.
import { realpathSync } from 'node:fs';
import { join, resolve, dirname, basename, relative, isAbsolute, sep } from 'node:path';
import { homedir } from 'node:os';

// A path as written in settings, with ~ for the home folder, made absolute without following links.
export function expandHome(p) {
  return resolve(p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
}

// The real path of a folder that may not exist yet: the nearest existing parent, links followed,
// with the missing part added back.
export function realPath(p) {
  let head = resolve(p);
  const rest = [];
  for (;;) {
    try { return join(realpathSync(head), ...rest); } catch (e) {
      if (e.code !== 'ENOENT' || dirname(head) === head) throw e;
      rest.unshift(basename(head));
      head = dirname(head);
    }
  }
}

// True when child is parent or inside it. Both are absolute paths.
export function isInside(child, parent) {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}
