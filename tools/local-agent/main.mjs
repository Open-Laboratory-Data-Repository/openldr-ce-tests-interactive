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
import { blockedBy, readScores, scoreKind, whereRunIs } from '../../src/results.mjs';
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
const helpAllOn = { noEarlyGiveUp: true, repeatStop: true, proof: true };

// Show only instructions for the tools the tester can actually use.
export function stageBRules({ browser, secondBrowser, screen, pictures }) {
  return [
    'Tool capabilities',
    '',
    !pictures
      ? '- This model is text-only. Element lists and screen text can verify words and controls. For appearance, such as colour, a chart, a logo or layout, score FAIL if you cannot verify what "Pass when" asks and say what could not be seen.'
      : browser
        ? '- For a browser appearance check, such as colour, a chart, a logo or layout, call see_page and inspect the returned picture. If it cannot show what "Pass when" asks, score FAIL and say what could not be seen.'
        : '- The browser screenshot tool (see_page) is unavailable. If you cannot verify an appearance check, score FAIL and say what could not be seen.',
    ...(browser ? ['- To give a page a file, click its upload or browse button first, then call upload with the file. Check on the page whether it took the file.'] : []),
    ...(secondBrowser ? ['- Where a step needs a second person or a second computer, use the second browser: add "browser": "2" to the page tool.'] : []),
    ...(screen ? [`- Use the screen tools for a desktop app. Call screen_look before every click and inspect the returned observations after each action. Use positions from the latest ${pictures ? 'picture or word list' : 'word list'}.`] : []),
  ].join('\n');
}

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

export { blockedBy };

function callStats(model) {
  const { ms, promptTokens, outTokens, timings = {} } = model;
  const measured = [
    ['cache_n', 'cached tokens'], ['prompt_n', 'prefill tokens'], ['prompt_ms', 'ms prefill'],
    ['predicted_n', 'decoded tokens'], ['predicted_ms', 'ms decode'],
    ['draft_n', 'drafted tokens'], ['draft_n_accepted', 'accepted draft tokens'],
  ].filter(([key]) => timings[key] !== undefined).map(([key, label]) => `${timings[key]} ${label}`);
  return `Model: ${[ms !== undefined && `${ms} ms elapsed`, `${promptTokens} tokens in`, `${outTokens} tokens out`, ...measured].filter(Boolean).join(', ')}.`;
}

export function stepsFile(id, out) {
  const c = out.counts ?? {};
  const secs = (ms) => Math.round((ms ?? 0) / 1000);
  const model = c.steps !== undefined ? [`Model: ${c.steps} calls, ${c.tokensIn ?? 0} tokens in, ${c.tokensOut ?? 0} tokens out, ${secs(c.modelMs)} s in the model, ${secs(c.rowMs)} s for the row.`] : [];
  const lines = [`# ${id}: the steps`, '', `Score: ${out.score}`, `Note: ${out.note}`, ...model, ''];
  if (out.evidence?.length) {
    lines.push('Accepted evidence', '');
    for (const { ref, observation } of out.evidence) lines.push(`- ${ref}: ${observation}`);
    lines.push('');
  }
  out.steps.forEach((s, i) => {
    lines.push(`## ${i + 1}. ${s.name}${s.notRun ? ' (not run)' : ''}${s.refused ? ' (refused)' : ''}`, '',
      ...(s.ref ? [`Evidence ref: ${s.ref}`, ''] : []), ...(s.sameAs ? [`Same result as step ${s.sameAs}.`, ''] : []),
      ...(s.model ? [callStats(s.model), ''] : []),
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
  const baseRules = readFileSync(existsSync(own) ? own : fileURLToPath(new URL('./rules.md', import.meta.url)), 'utf8')
    .replaceAll('{{GUIDES}}', guides.length ? guides.join(', ') : '(this run has no guides)')
    .replaceAll('{{CHECKOUT}}', cfg.checkout ?? '(this run has no checkout)')
    .replace(/^- NEEDS-STAGE-B:.*\n/m, stage === 'b' ? '' : '$&');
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
  ctx.requiresPicture = new Set(cfg.requiresPicture ?? []);
  // The desktop app's screen, through the checklist's own kit, when the run has one.
  const pictures = cfg.pictures !== false;
  if (stage === 'b' && cfg.kit && existsSync(expandHome(cfg.kit))) ctx.screen = createScreen({ kit: expandHome(cfg.kit), cwd: cfg.checkout ?? runDir, pictures, ...(cfg.tesseract ? { tesseract: cfg.tesseract } : {}) });
  const browser = Boolean(servers['cu-browser']);
  const secondBrowser = browser && Boolean(servers['cu-browser-2']);
  const canSee = stage === 'b' && pictures && (browser || Boolean(ctx.screen));
  const rules = baseRules
    + (stage === 'b' ? `\n${stageBRules({ browser, secondBrowser, screen: Boolean(ctx.screen), pictures })}\n` : '')
    + (context ? `\n\nWhat the checklist says about every run:\n\n${context}\n` : '')
    + ((cfg.facts ?? []).length ? `\n\nFacts about this computer:\n${cfg.facts.map((f) => `- ${f}`).join('\n')}\n` : '');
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

      const dependency = blockedBy(row, book.scored());
      const needsVision = ctx.requiresPicture.has(id) && !canSee;
      if (dependency || needsVision) {
        const score = dependency ?? 'BLOCKED by vision (requires review)';
        const note = dependency ? 'Not tried: a row it needs did not pass.' : 'This row requires a picture and this run has no picture tool.';
        book.end(id, score, { via: '', note });
        book.where('Last row done', id);
        emit.said(`${id}: ${score}`);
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
