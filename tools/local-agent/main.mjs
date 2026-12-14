#!/usr/bin/env node
// The local tester: one section of a checklist, row by row, with a model served at an OpenAI-style
// address. The runner starts it once per section, as it starts claude or codex.
//   env: TI_RUN (the run folder), TI_ATTEMPT, TI_LOCAL (a JSON settings file the runner wrote)
//   stdin: the section prompt (read and not used: the rows come from TI_LOCAL)
//   stdout: one JSON line per step, in the shape of Codex's stream
//   exit: 0 the section ended in order, 1 a fault of this program, 3 the model's address is down
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseChecklist } from '../../src/checklist.mjs';
import { readScores, scoreKind, whereRunIs } from '../../src/results.mjs';
import { admit } from '../../src/admit.mjs';
import { kitBusy } from '../../src/preflight.mjs';
import { expandHome } from '../../src/paths.mjs';
import { ModelDown } from './model.mjs';
import { startMcp } from './mcp.mjs';
import { createBook } from './book.mjs';
import { createJournal } from './journal.mjs';
import { emitter } from './emit.mjs';
import { createScreen } from './screen.mjs';
import { runRow } from './row.mjs';

const WAIT_MS = 5 * 60000;
const NOT_PASSED = ['fail', 'bug', 'blocked'];
const helpAllOn = { noEarlyGiveUp: true, repeatStop: true, proof: true };

// Added to the rules in stage b. It names no page, command or value of any row.
const STAGE_B_RULES = [
  'More tools:',
  '',
  '- When the list of elements cannot show what "Pass when" asks, such as a colour, a chart, a logo or how a page is laid out, call see_page and look at the picture. A picture takes room, so use it only then.',
  '- To give a page a file, click its upload or browse button first, then call upload with the file.',
  '- Where a step needs a second person or a second computer, use the second browser: add "browser": "2" to the page tool.',
  '- A desktop app runs on a screen of its own. Use the screen tools for it. Call screen_look before every click there: windows move.',
].join('\n');

// The text under one "## " heading of the checklist, or '' when it has none.
export function partText(md, heading) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.startsWith('## ') && l.slice(3).trim().startsWith(heading));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
}

// The text of the checklist's "Before each run" part, or '' when it has none.
export const preflightText = (md) => partText(md, 'Before each run');

/** The lines of the fixtures list that name this row. A small model does not open the list itself: in
 *  rows E6 and E9 it said the files did not exist, and both are listed there. */
export function fixtureLines(md, id) {
  return md.split('\n').filter((l) => {
    const first = l.startsWith('|') ? l.split('|')[1] ?? '' : '';
    return first.split(/,|\band\b|\bto\b/).some((c) => c.trim() === id);
  });
}

// The compose projects docker knows, each with the folder it was started from. Empty when docker cannot say.
export function composeProjects(bin = 'docker') {
  try {
    const out = execFileSync(bin, ['ps', '-a', '--format', '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}'], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    const seen = new Map();
    for (const line of out.split('\n')) {
      const [project, dir] = line.split('\t');
      if (project && dir) seen.set(project, dir);
    }
    return seen;
  } catch {
    return new Map();
  }
}

// Projects that are new since "before" and were started from outside every folder of the run.
export function strayProjects(before, after, folders) {
  const inside = (dir) => folders.some((f) => dir === f || dir.startsWith(`${f}/`));
  return [...after].filter(([project, dir]) => !before.has(project) && !inside(dir)).map(([project, dir]) => `${project} in ${dir}`);
}

// Why a row cannot run: the first row it needs that did not pass. A row blocked by another keeps that cause.
export function blockedBy(row, scores) {
  for (const need of row.needs) {
    const score = scores.get(need)?.score ?? '';
    const kind = scoreKind(score);
    if (!NOT_PASSED.includes(kind)) continue;
    const clean = score.replace(/[`*]/g, '').trim();
    if (kind === 'blocked' && /^BLOCKED by \S+ \(.*\)$/i.test(clean)) return clean;
    const why = clean.replace(/^(FAIL|BUG|BLOCKED)\b:?\s*/i, '') || kind.toUpperCase();
    return `BLOCKED by ${need} (${why})`;
  }
  return null;
}

export function stepsFile(id, out) {
  const c = out.counts ?? {};
  const secs = (ms) => Math.round((ms ?? 0) / 1000);
  const model = c.steps !== undefined ? [`Model: ${c.steps} calls, ${c.tokensIn ?? 0} tokens in, ${c.tokensOut ?? 0} tokens out, ${secs(c.modelMs)} s in the model, ${secs(c.rowMs)} s for the row.`] : [];
  const lines = [`# ${id}: the steps`, '', `Score: ${out.score}`, `Note: ${out.note}`, ...model, ''];
  out.steps.forEach((s, i) => {
    lines.push(`## ${i + 1}. ${s.name}${s.notRun ? ' (not run)' : ''}${s.refused ? ' (refused)' : ''}`, '',
      '```json', JSON.stringify(s.args ?? {}), '```', '', '```text', String(s.text ?? ''), '```', '');
  });
  return lines.join('\n');
}

function totals(ids, scores) {
  const n = { pass: 0, fail: 0, bug: 0, blocked: 0 };
  for (const id of ids) {
    const k = scoreKind(scores.get(id)?.score ?? '');
    if (k in n) n[k] += 1;
  }
  return { total: n.pass - n.fail, counts: `${n.pass} / ${n.fail} / ${n.bug} / ${n.blocked}` };
}

async function drain(stream) {
  for await (const chunk of stream) void chunk;
}

export async function main({ env = process.env, write = (s) => process.stdout.write(s), warn = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const runDir = env.TI_RUN;
  const attempt = env.TI_ATTEMPT;
  if (!runDir || !attempt || !env.TI_LOCAL) { warn('The local tester needs TI_RUN, TI_ATTEMPT and TI_LOCAL.'); return 1; }
  const cfg = JSON.parse(readFileSync(env.TI_LOCAL, 'utf8'));
  const checklistText = readFileSync(join(runDir, 'checklist.md'), 'utf8');
  const checklist = parseChecklist(checklistText);
  const settings = JSON.parse(readFileSync(join(runDir, 'settings.json'), 'utf8'));
  const book = createBook({ runDir });
  const journal = createJournal(join(runDir, 'notes.txt'));
  const emit = emitter(write);
  emit.started(`local-${attempt}-${randomBytes(4).toString('hex')}`);

  const keyPath = cfg.keyFile ? expandHome(cfg.keyFile) : null;
  const model = {
    url: cfg.url,
    key: keyPath && existsSync(keyPath) ? readFileSync(keyPath, 'utf8').trim() : '',
    model: cfg.model,
    thinkTokens: cfg.thinkTokens ?? 0,
    ...(cfg.retryMs !== undefined ? { retryMs: cfg.retryMs } : {}),
  };
  const help = { ...helpAllOn, ...cfg.help };
  const stage = cfg.stage === 'b' ? 'b' : 'a';
  const guides = (cfg.guides ?? []).map(expandHome);
  const own = join(runDir, 'local-rules.md');
  // The parts of the checklist that hold for every row (the install folder and ports, what a tester may do)
  // go with the rules: a row alone does not say them.
  const fixturesFile = cfg.checkout ? join(cfg.checkout, 'docs', 'testing', 'fixtures', 'README.md') : '';
  const fixturesText = fixturesFile && existsSync(fixturesFile) ? readFileSync(fixturesFile, 'utf8') : '';
  const briefFile = join(runDir, 'brief.md');
  const briefText = existsSync(briefFile) ? readFileSync(briefFile, 'utf8') : '';
  const context = (cfg.context ?? []).map((h) => partText(checklistText, h) || partText(briefText, h)).filter(Boolean).join('\n\n');
  const rules = readFileSync(existsSync(own) ? own : fileURLToPath(new URL('./rules.md', import.meta.url)), 'utf8')
    .replaceAll('{{GUIDES}}', guides.length ? guides.join(', ') : '(this run has no guides)')
    .replaceAll('{{CHECKOUT}}', cfg.checkout ?? '(this run has no checkout)')
    .replace(/^- NEEDS-STAGE-B:.*\n/m, stage === 'b' ? '' : '$&')
    + (stage === 'b' ? `\n${STAGE_B_RULES}\n` : '')
    + (context ? `\n\nWhat the checklist says about every run:\n\n${context}\n` : '')
    + ((cfg.facts ?? []).length ? `\n\nFacts about this computer:\n${cfg.facts.map((f) => `- ${f}`).join('\n')}\n` : '');

  const servers = {};
  for (const [name, s] of Object.entries(cfg.mcpServers ?? {})) {
    try {
      servers[name] = await startMcp({ command: s.command, args: s.args ?? [], env: s.env ?? {} });
    } catch (e) {
      emit.said(`The tool server ${name} did not start: ${e.message}`);
    }
  }
  const openldrPaths = Object.fromEntries(Object.entries(cfg.mcpServers ?? {}).filter(([n]) => n.startsWith('openldr-')).map(([n, s]) => [n, s.command]));
  const ctx = { servers, openldrPaths, folders: (cfg.folders ?? [join(runDir, 'evidence')]).map(expandHome), guides, journal, cwd: runDir, state: {}, stage, ...(cfg.pictures === false ? { pictures: false } : {}), checkout: cfg.checkout ?? null, evidenceDir: join(runDir, 'evidence'), uploadFolders: (cfg.uploadFolders ?? []).map(expandHome), ...(cfg.cap ? { cap: cfg.cap } : {}) };
  // The desktop app's screen, through the checklist's own kit, when the run has one.
  if (stage === 'b' && cfg.kit && existsSync(expandHome(cfg.kit))) ctx.screen = createScreen({ kit: expandHome(cfg.kit), cwd: cfg.checkout ?? runDir, ...(cfg.tesseract ? { tesseract: cfg.tesseract } : {}) });
  const limits = (id) => ({
    minutes: Math.max(cfg.rowMinutes ?? 60, settings.timeLimits?.[id] ?? settings.timeLimits?.default ?? 0),
    steps: cfg.maxSteps ?? 80,
  });
  const close = async () => { await Promise.all(Object.values(servers).map((s) => s.close().catch(() => {}))); };

  try {
    const pre = cfg.preflight ? preflightText(checklistText) : '';
    if (pre && !(whereRunIs(readFileSync(join(runDir, 'results.md'), 'utf8')).Preflight ?? '').trim()) {
      const out = await runRow({
        id: 'preflight', step: `Do these checks before the run, with the tools:\n\n${pre}`,
        passWhen: 'Each check is done and you say what you found.', rules, sectionNote: '', model, ctx,
        help: { noEarlyGiveUp: false, repeatStop: help.repeatStop, proof: false }, limits: limits('preflight'), emit,
      });
      book.evidence('preflight', 'steps.md', stepsFile('preflight', out));
      const kind = scoreKind(out.score);
      book.where('Preflight', out.note || out.score);
      if (kind !== 'pass') {
        book.stoppedAt(`preflight: ${out.note || out.score}`);
        emit.turn();
        return 0;
      }
    }

    for (const id of cfg.rows ?? []) {
      const row = checklist.rows.get(id);
      if (!row) { warn(`${id} is not a row of the checklist.`); return 1; }
      if (book.scored().has(id)) continue;
      const asked = admit({ runDir, attempt, row: id, kitBusy: () => kitBusy({ kitDir: expandHome('~/cli-run') }) });
      if (!asked.ok) {
        if (/^the operator skipped /.test(asked.reason)) continue;
        emit.said(`Row ${id} may not start: ${asked.reason}. The section stops here.`);
        emit.turn();
        return 0;
      }

      const blocked = blockedBy(row, book.scored());
      if (blocked) {
        book.end(id, blocked, { via: '', note: 'Not tried: a row it needs did not pass.' });
        book.where('Last row done', id);
        emit.said(`${id}: ${blocked}`);
        continue;
      }

      ctx.state.startPage = null;
      const projectsBefore = composeProjects(cfg.dockerBin);
      let waits = 0;
      const timer = setInterval(() => { waits += 1; book.wait(id, `the tester is still on this row (${waits * 5} minutes)`); }, WAIT_MS);
      let out;
      try {
        const fixtures = fixtureLines(fixturesText, id);
        const files = fixtures.length ? `Files for this row, from docs/testing/fixtures/README.md (paths are inside the checkout, ${cfg.checkout}, unless they start with /):\n${fixtures.join('\n')}` : '';
        out = await runRow({ id, step: row.step, passWhen: row.passWhen, rules, sectionNote: cfg.sectionNote ?? '', files, model, ctx, help, limits: limits(id), emit });
      } finally {
        clearInterval(timer);
      }
      book.evidence(id, 'steps.md', stepsFile(id, out));
      if (ctx.state.startPage) book.evidence(id, 'start.md', ctx.state.startPage);
      const stageB = /^NEEDS-STAGE-B:\s*(.*)$/.exec(out.score);
      // What the row left behind is checked before its score stands: containers started from outside the
      // folders of this run are the tester's mistake, whatever it scored itself, and the run stops there.
      const stray = strayProjects(projectsBefore, composeProjects(cfg.dockerBin), ctx.folders);
      const score = stray.length
        ? `FAIL: the row started containers outside the folders of this run (${stray.join(', ')}). They were left as they are`
        : stageB ? `BLOCKED by stage A (${stageB[1] || 'needs a tool stage A does not have'})` : out.score;
      book.end(id, score, { via: out.via, note: out.note });
      book.where('Last row done', id);
      journal.add(`Row ${id} ended ${score}${out.note ? `: ${out.note}` : ''}`);
      emit.said(`${id}: ${score}`);

      if (stray.length || ((cfg.rootIds ?? checklist.roots).includes(id) && ['fail', 'bug'].includes(scoreKind(score)))) {
        book.stoppedAt(`${id} ${score}`);
        emit.turn();
        return 0;
      }
    }

    const scores = book.scored();
    if (checklist.ids.every((id) => scores.has(id))) {
      const t = totals(checklist.ids, scores);
      book.where('Total score', String(t.total));
      book.where('PASS / FAIL / BUG / BLOCKED counts', t.counts);
      book.runEnd(t.total);
    }
    emit.turn();
    return 0;
  } catch (e) {
    if (e instanceof ModelDown) {
      warn(`The model stopped answering: ${e.message}. The open row is left without a score.`);
      return 3;
    }
    warn(`The local tester failed: ${e.stack ?? e.message}`);
    return 1;
  } finally {
    await close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Stdin is drained while the section runs, so the runner's write never blocks.
  drain(process.stdin).catch(() => {});
  main().then((code) => { process.exitCode = code; process.stdin.destroy(); }, (e) => { process.stderr.write(`${e.stack ?? e}\n`); process.exitCode = 1; process.stdin.destroy(); });
}
