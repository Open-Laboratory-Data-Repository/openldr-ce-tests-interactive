// Releases of held evidence, one JSON line each, kept in the private state folder.
import { mkdirSync, chmodSync, appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, dirname, basename, relative, isAbsolute, sep } from 'node:path';

const FIELDS = ['runId', 'name', 'version', 'who', 't'];
const complete = (r) => r !== null && typeof r === 'object' && FIELDS.every((k) => typeof r[k] === 'string');

// The real path of a folder that may not exist yet: the nearest existing parent, links followed,
// with the missing part added back.
function realPath(p) {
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

// True when the state folder is the kit folder or inside it, by any name. The kit folder is read only,
// so such a state folder is refused before it is made.
export function stateOverlapsKit(stateDir, kitDir) {
  const rel = relative(realPath(kitDir), realPath(stateDir));
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

export function createReleases(stateDir) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  chmodSync(stateDir, 0o700);
  const file = join(stateDir, 'releases.jsonl');

  const all = () => {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const out = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; /* a torn line is skipped */ }
      if (complete(r)) out.push(r);
    }
    return out;
  };

  return {
    list: (runId) => all().filter((r) => r.runId === runId),
    add({ runId, name, version, who }) {
      const release = { runId, name, version, who, t: new Date().toISOString() };
      appendFileSync(file, `${JSON.stringify(release)}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
      return release;
    },
  };
}
