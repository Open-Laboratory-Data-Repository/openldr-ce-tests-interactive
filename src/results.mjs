// The kit's results rules (openldr_ce docs/testing/cli-run/results.mjs at cc5160760), ported.
// A results row is "| ID | baseline | score | Via | Note |".
import { cells, unescapeCell } from './table.mjs';

const ROW = /^\|\s*([A-Z][0-9]+)\s*\|/;
const KINDS = ['PASS', 'FAIL', 'BUG', 'BLOCKED', 'GIVEN'];

// A score as the tester may write it: in backticks, in bold, in any case.
export function scoreKind(score) {
  const s = score.replace(/[`*]/g, '').trim().toUpperCase();
  if (s === '') return 'empty';
  for (const k of KINDS) if (new RegExp(`^${k}\\b`).test(s)) return k.toLowerCase();
  return 'unknown';
}

// A line is finished when it ends with a pipe that is not escaped; one still being written may not.
const finished = (text) => /(?<!\\)\|\s*$/.test(text);

function rowLines(md) {
  const lines = new Map();
  for (const text of md.split('\n')) {
    const m = text.match(ROW);
    if (m) {
      if (!lines.has(m[1])) lines.set(m[1], []);
      lines.get(m[1]).push({ cells: cells(text), finished: finished(text) });
    }
  }
  return lines;
}

// What is wrong with one row's lines, or null when they make one usable score.
function shapeProblem(found) {
  if (found.length === 0) return 'no line';
  if (found.length > 1) return `${found.length} lines`;
  const { cells: c, finished: done } = found[0];
  if (!done) return 'line not finished';
  if (c.length !== 5) return `${c.length} cells, expected 5`;
  return null;
}

// Scores only from rows with one finished, five-cell line.
export function readScores(md) {
  const scores = new Map();
  for (const [id, found] of rowLines(md)) {
    if (shapeProblem(found)) continue;
    const c = found[0].cells;
    scores.set(id, { score: unescapeCell(c[2]), via: unescapeCell(c[3]), note: unescapeCell(c[4]) });
  }
  return scores;
}

// Everything wrong with the results tables, one line each, in checklist order. The text itself stays in
// the results file: it may hold anything.
export function problems(md, ids) {
  const lines = rowLines(md);
  const out = [];
  for (const id of ids) {
    const found = lines.get(id) ?? [];
    const shape = shapeProblem(found);
    if (shape) { out.push(`${id}: ${shape}`); continue; }
    if (scoreKind(found[0].cells[2]) === 'unknown') out.push(`${id}: unknown score`);
  }
  const known = new Set(ids);
  for (const id of lines.keys()) if (!known.has(id)) out.push(`${id}: not a checklist row`);
  return out;
}

// The "Where a run is" block: label to value.
export function whereRunIs(md) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## Where a run is');
  const out = {};
  if (start < 0) return out;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  const block = (end < 0 ? rest : rest.slice(0, end)).join('\n');
  for (const text of block.split('\n')) {
    if (!text.startsWith('|') || ROW.test(text)) continue;
    const c = cells(text);
    if (c.length < 2 || c[0] === '' || /^-+$/.test(c[0])) continue;
    out[unescapeCell(c[0])] = unescapeCell(c[1]);
  }
  return out;
}

// Lines that may hold a password, key or token. A heuristic, not a guarantee.
export const secretPatterns = [
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{16,}(?![A-Za-z0-9])/, // long mixed run
  /\b(sk|pk|ghp|gho|xox[bpa])[-_][A-Za-z0-9_-]{10,}/, // prefixed keys and tokens
  /\b(password|passwd|secret|token|api[ _-]?key|client secret)\b\s*(is|was|:|=)\s*\S*[0-9!@#$%^&*][^\s|]*/i,
];
