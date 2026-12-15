#!/usr/bin/env node
// ti serve [--port 7090] [--kit ~/cli-run] [--checklist checklists/openldr-ce] [--checklists checklists] [--state ~/tests-interactive/state]
//          [--evidence open|held|strict]
//          [--runs ~/tests-interactive/runs] [--operator ~/tests-interactive/operator]
// ti run <checklist folder> --agent claude|codex [--model <id>] [--rows <scope>] [--reuse|--clean] [--keep-raw] [--watch]
//        [--runs <dir>] [--operator <dir>] [--kit <dir>]   (the page server passes its own)
// ti resume <run folder> [--keep-raw] [--watch]
// ti stop <run folder>
// ti status
// ti unlock <key> | --stale
// ti probe claude|codex [--model <id>] [--checklist checklists/openldr-ce]
// ti admit <row>          (for the agent, inside a run)
// ti finish <row> <score> <via> <note> (for Claude or Codex, inside a run)
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const home = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? resolve(homedir(), p.slice(2)) : resolve(p));
const USAGE = `usage:
  ti serve [--port 7090] [--kit ~/cli-run] [--checklist checklists/openldr-ce] [--checklists checklists] [--state ~/tests-interactive/state] [--evidence open|held|strict] [--runs ~/tests-interactive/runs] [--operator ~/tests-interactive/operator]
  ti run <checklist folder> --agent claude|codex [--model <id>] [--rows <scope>] [--reuse|--clean] [--keep-raw] [--watch] [--runs <dir>] [--operator <dir>] [--kit <dir>]
  ti resume <run folder> [--keep-raw] [--watch]
  ti stop <run folder>
  ti status
  ti unlock <key> | --stale
  ti probe claude|codex [--model <id>] [--checklist checklists/openldr-ce]
  ti admit <row>
  ti finish <row> <score> <via> <note>`;

function fail(text) {
  console.error(text ?? USAGE);
  process.exit(2);
}

// Splits arguments into words and --options. flags are options that take no value.
function parse(rest, { options = [], flags = [] } = {}) {
  const words = [];
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith('--')) { words.push(a); continue; }
    const k = a.slice(2);
    if (flags.includes(k)) { opts[k] = true; continue; }
    if (!options.includes(k) || rest[i + 1] === undefined) fail();
    opts[k] = rest[i + 1];
    i += 1;
  }
  return { words, opts };
}

const [command, ...rest] = process.argv.slice(2);

if (command === 'serve') {
  const { serve } = await import('../src/server.mjs');
  const { words, opts: given } = parse(rest, { options: ['port', 'kit', 'checklist', 'checklists', 'state', 'evidence', 'runs', 'operator'] });
  if (words.length) fail();
  const opts = { port: '7090', kit: '~/cli-run', checklist: resolve(repo, 'checklists/openldr-ce'), checklists: resolve(repo, 'checklists'), state: '~/tests-interactive/state', evidence: undefined, runs: '~/tests-interactive/runs', operator: '~/tests-interactive/operator', ...given };
  const port = Number(opts.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('--port must be a number from 1 to 65535');
  try {
    await serve({ port, kitDir: home(opts.kit), checklistDir: home(opts.checklist), checklistsDir: home(opts.checklists), stateDir: home(opts.state), evidenceMode: opts.evidence, runsRoot: home(opts.runs), operatorRoot: home(opts.operator) });
  } catch (e) {
    console.error(`ti: ${e.message}`);
    process.exit(1);
  }
} else {
  const c = await import('../src/commands.mjs');
  let deps = c.realDeps();
  let roots = c.expandRoots();
  let code;
  try {
    if (command === 'run') {
      const { words, opts } = parse(rest, { options: ['agent', 'model', 'rows', 'by', 'runs', 'operator', 'kit'], flags: ['keep-raw', 'reuse', 'clean', 'watch'] });
      if (words.length !== 1 || !['claude', 'codex', 'local'].includes(opts.agent)) fail();
      const install = opts.reuse && opts.clean ? 'both' : opts.reuse ? 'reuse' : 'clean';
      roots = c.expandRoots({ runs: opts.runs && home(opts.runs), operator: opts.operator && home(opts.operator) });
      if (opts.kit) deps = c.realDeps({ kitDir: home(opts.kit) });
      code = await c.cmdRun({ checklistDir: home(words[0]), agent: opts.agent, model: opts.model, rows: opts.rows ?? null, install, by: opts.by ?? 'local', keepRaw: Boolean(opts['keep-raw']), watch: Boolean(opts.watch), roots, deps });
    } else if (command === 'resume') {
      const { words, opts } = parse(rest, { flags: ['keep-raw', 'watch'] });
      if (words.length !== 1) fail();
      code = await c.cmdResume({ runDir: home(words[0]), keepRaw: Boolean(opts['keep-raw']), watch: Boolean(opts.watch), roots, deps });
    } else if (command === 'stop') {
      const { words } = parse(rest);
      if (words.length !== 1) fail();
      code = await c.cmdStop({ runDir: home(words[0]), roots, deps });
    } else if (command === 'status') {
      if (rest.length) fail();
      await c.cmdStatus({ roots, deps });
      code = 0;
    } else if (command === 'unlock') {
      const { words, opts } = parse(rest, { flags: ['stale'] });
      if (opts.stale ? words.length !== 0 : words.length !== 1) fail();
      code = await c.cmdUnlock({ key: words[0], stale: Boolean(opts.stale), roots, deps });
    } else if (command === 'probe') {
      const { words, opts } = parse(rest, { options: ['checklist', 'model'] });
      if (words.length !== 1 || !['claude', 'codex', 'local'].includes(words[0])) fail();
      code = await c.cmdProbe({ agent: words[0], model: opts.model, checklistDir: home(opts.checklist ?? resolve(repo, 'checklists/openldr-ce')), roots, deps });
    } else if (command === 'admit') {
      const { words } = parse(rest);
      if (words.length !== 1) fail();
      code = await c.cmdAdmit({ row: words[0], deps });
    } else if (command === 'finish') {
      if (rest.length !== 4) fail();
      const [row, score, via, note] = rest;
      code = await c.cmdFinish({ row, score, via, note, deps });
    } else {
      fail();
    }
  } catch (e) {
    console.error(`ti: ${String(e.message ?? e).split('\n')[0]}`);
    code = 1;
  }
  // A refusal exits 1, as it always has; only the page's own launch keeps REFUSED, to answer 409.
  if (code === c.REFUSED && process.env.TI_KEEP_REFUSED !== '1') code = 1;
  process.exit(code);
}
