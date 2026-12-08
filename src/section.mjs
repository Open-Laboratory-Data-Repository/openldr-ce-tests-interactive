// What one try of a section needs: its prompt, its wall-clock limit and its MCP config. A port of the
// kit's section.mjs (openldr_ce cc5160760, docs/testing/cli-run), reading the run folder's pinned copies.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseChecklist } from './checklist.mjs';
import { unscoredIds } from './results.mjs';
import { fill } from './run-folder.mjs';
import { expandHome } from './paths.mjs';

// The section's text from the checklist, its tables cut to ID, Step (or Goal), Pass when and Needs.
export function sectionRows(md, letter) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## ${letter}. `));
  if (start < 0) return '';
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    if (!line.startsWith('|')) { out.push(line); continue; }
    const cells = line.trim().split(/(?<!\\)\|/).slice(1, 5);
    out.push(`|${cells.join('|')}|`);
  }
  return out.join('\n').trim();
}

// template: the run's pinned section-prompt.md. checklistMd: the run's checklist copy (no earlier scores).
// notes: the run settings' start, resume and resumeExtra notes. tried: an earlier try of this section began.
// skippedRows: rows the operator skipped, left out of the rows to do. skipped: the row skipped just now, and
// note: the operator's note for this try; each adds one line after the section note.
export function sectionPrompt({ dir, template, checklistMd, notes = {}, letter, resultsMd, tried, skippedRows = [], skipped, note: operatorNote }) {
  const section = parseChecklist(checklistMd).sections.find((s) => s.letter === letter);
  if (!section) throw new Error(`no section ${letter} in the checklist`);
  const todo = unscoredIds(resultsMd, section.ids).filter((id) => !skippedRows.includes(id));
  const resumed = todo.length > 0 && (todo.length < section.ids.length || tried);
  const extra = [
    ...(skipped ? [`The operator skipped ${skipped}. Leave it and go on with the next row.`] : []),
    ...(operatorNote ? [`A note from the operator: ${operatorNote}`] : []),
  ];
  const note = [resumed
    ? fill(notes.resume ?? '', { FIRST: todo[0] }) + (notes.resumeExtra?.[letter] ?? '')
    : (notes.start?.[letter] ?? ''), ...extra].filter(Boolean).join('\n\n');
  const values = {
    RUN: dir,
    RESULTS: join(dir, 'results.md'),
    CHECKLIST: join(dir, 'checklist.md'),
    SECTION: `${section.letter}. ${section.title}`,
    ROWS_TO_DO: todo.join(', '),
    SECTION_NOTE: note,
    ROWS: sectionRows(checklistMd, letter),
  };
  return fill(template, values).replace(/\n{3,}/g, '\n\n');
}

// The section's limit: each open row's own limit, or the default.
export function sectionMinutes(timeLimits, todo) {
  return todo.reduce((sum, id) => sum + (Object.hasOwn(timeLimits, id) ? timeLimits[id] : timeLimits.default), 0);
}

// The run's MCP servers, filled with the run's values. A server marked ifExists is left out while its
// command is missing (the kit added an openldr server only once that install existed).
export function mcpConfig(run, values, exists = existsSync) {
  const mcpServers = {};
  for (const [name, s] of Object.entries(run.mcpServers ?? {})) {
    const command = expandHome(fill(s.command, values));
    if (s.ifExists && !exists(command)) continue;
    const server = { command, args: (s.args ?? []).map((a) => fill(String(a), values)) };
    if (s.env) server.env = Object.fromEntries(Object.entries(s.env).map(([k, v]) => [k, fill(String(v), values)]));
    mcpServers[name] = server;
  }
  return { mcpServers };
}
