#!/usr/bin/env node
// ti serve [--port 7090] [--kit ~/cli-run] [--checklist checklists/openldr-ce] [--state ~/tests-interactive/state]
//          [--evidence open|held|strict]
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../src/server.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const home = (p) => (p === '~' ? homedir() : p.startsWith('~/') ? resolve(homedir(), p.slice(2)) : resolve(p));
const usage = 'usage: ti serve [--port 7090] [--kit ~/cli-run] [--checklist checklists/openldr-ce] [--state ~/tests-interactive/state] [--evidence open|held|strict]';

const [command, ...rest] = process.argv.slice(2);
if (command !== 'serve') { console.error(usage); process.exit(2); }

const opts = { port: '7090', kit: '~/cli-run', checklist: resolve(repo, 'checklists/openldr-ce'), state: '~/tests-interactive/state', evidence: undefined };
for (let i = 0; i < rest.length; i += 2) {
  const key = rest[i]?.replace(/^--/, '');
  if (!rest[i]?.startsWith('--') || !(key in opts) || rest[i + 1] === undefined) { console.error(usage); process.exit(2); }
  opts[key] = rest[i + 1];
}
const port = Number(opts.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) { console.error('--port must be a number from 1 to 65535'); process.exit(2); }

try {
  await serve({ port, kitDir: home(opts.kit), checklistDir: home(opts.checklist), stateDir: home(opts.state), evidenceMode: opts.evidence });
} catch (e) {
  console.error(`ti: ${e.message}`);
  process.exit(1);
}
