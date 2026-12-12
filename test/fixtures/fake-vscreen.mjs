#!/usr/bin/env node
// A stand-in for the checklist's vscreen kit, for tests. It writes each call's words to the file in
// FAKE_VSCREEN_LOG, one JSON list per line. "shot" writes a 96 x 48 PNG and prints its path.
// With FAKE_VSCREEN_FAIL set, every call fails the way the kit does.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { makePng } from './png.mjs';

const args = process.argv.slice(2);
const log = process.env.FAKE_VSCREEN_LOG;
if (log) appendFileSync(log, `${JSON.stringify(args)}\n`);
if (process.env.FAKE_VSCREEN_FAIL) {
  process.stderr.write('vscreen: the screen is not running (vscreen start)\n');
  process.exit(1);
}
if (args[0] === 'shot') {
  const file = join(dirname(log), `shot-${Date.now()}-${Math.floor(Math.random() * 1e6)}.png`);
  writeFileSync(file, makePng({ width: 96, height: 48 }));
  process.stdout.write(`${file}\n`);
} else if (args[0] === 'start') {
  process.stdout.write('vscreen: started on :99\n');
}
