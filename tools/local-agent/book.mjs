// The run's bookkeeping, done by the program so the model never has to: the results table, the progress
// log, the "Where a run is" block and the evidence files.
import { readFileSync, writeFileSync, appendFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readScores, setRowScore, setWhere, scoreKind } from '../../src/results.mjs';
import { localStamp } from '../../src/preflight.mjs';

const flat = (text) => String(text ?? '').replace(/\s*[\r\n]+\s*/g, ' ').trim();

export function createBook({ runDir, now = () => new Date() }) {
  const resultsPath = join(runDir, 'results.md');
  const logPath = join(runDir, 'progress.log');
  const evidenceDir = join(runDir, 'evidence');

  const read = () => readFileSync(resultsPath, 'utf8');
  // Through a temporary file and a rename, so the runner never reads half a table.
  const write = (md) => {
    const part = `${resultsPath}.part`;
    writeFileSync(part, md);
    renameSync(part, resultsPath);
  };
  const log = (text) => appendFileSync(logPath, `${localStamp(now())} ${text}\n`);

  return {
    start(row) { log(`START ${row}`); },
    wait(row, what) { log(`WAIT ${row} ${flat(what)}`); },
    // The score goes to the results file first: an END line promises the score is there.
    end(row, score, { via, note } = {}) {
      write(setRowScore(read(), row, { score: flat(score), via, note }));
      log(`END ${row} ${flat(score)}`);
    },
    runEnd(total) { log(`RUN-END ${total}`); },
    where(key, value) { write(setWhere(read(), key, value)); },
    stoppedAt(text) { write(setWhere(read(), 'Stopped at (if stopped)', text)); },
    evidence(row, name, text) {
      mkdirSync(evidenceDir, { recursive: true });
      const file = `${row}-${name}`;
      writeFileSync(join(evidenceDir, file), text);
      return file;
    },
    scored() {
      const out = new Map();
      for (const [id, s] of readScores(read())) if (scoreKind(s.score) !== 'empty') out.set(id, s);
      return out;
    },
  };
}
