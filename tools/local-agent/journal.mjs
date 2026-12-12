// The notes the tester keeps between rows: one fact per line, in a file in the run folder.
import { appendFileSync, readFileSync, existsSync } from 'node:fs';

export function createJournal(file) {
  return {
    add(line) {
      const flat = String(line ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
      if (flat) appendFileSync(file, `${flat}\n`);
    },
    // The newest lines, oldest first.
    text(max = 40) {
      const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
      return lines.length ? lines.slice(-max).join('\n') : '(none yet)';
    },
  };
}
