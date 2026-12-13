// The notes the tester keeps between rows: one fact per line, in a file in the run folder.
import { appendFileSync, readFileSync, existsSync } from 'node:fs';

const KEPT = 'Kept: ';

export function createJournal(file) {
  return {
    // A kept line is a fact that stays true for the rest of the run, such as a changed password.
    add(line, { keep = false } = {}) {
      const flat = String(line ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
      if (flat) appendFileSync(file, `${keep ? KEPT : ''}${flat}\n`);
    },
    // The kept lines alone, without their mark, oldest first.
    kept() {
      const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
      return lines.filter((l) => l.startsWith(KEPT)).map((l) => l.slice(KEPT.length));
    },
    // Every line, kept ones without their mark, oldest first.
    all() {
      const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
      return lines.map((l) => (l.startsWith(KEPT) ? l.slice(KEPT.length) : l));
    },
    // Every kept line, then the newest other lines, oldest first.
    text(max = 40) {
      const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
      const kept = lines.filter((l) => l.startsWith(KEPT));
      const rest = lines.filter((l) => !l.startsWith(KEPT)).slice(-max);
      return lines.length ? [...kept, ...rest].join('\n') : '(none yet)';
    },
  };
}
