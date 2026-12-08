// Releases of held evidence, one JSON line each, kept in the private state folder.
import { mkdirSync, chmodSync, appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIELDS = ['runId', 'name', 'version', 'who', 't'];
const complete = (r) => r !== null && typeof r === 'object' && FIELDS.every((k) => typeof r[k] === 'string');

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
