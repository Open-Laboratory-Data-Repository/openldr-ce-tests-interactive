#!/usr/bin/env node
// node scripts/clean-stream.mjs <raw stream.jsonl> <fixture.jsonl>
// The recording step only (it reads the operator's real sign-in files): cleans a recorded agent stream for
// a test fixture, then refuses to keep it if any sign-in value is still in it. Prints no value it compares.
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const [, , from, to] = process.argv;
if (!from || !to) { console.error('usage: node scripts/clean-stream.mjs <raw stream.jsonl> <fixture.jsonl>'); process.exit(2); }

const ids = new Map();
const fake = (v) => { if (!ids.has(v)) ids.set(v, `00000000-0000-4000-8000-${String(ids.size + 1).padStart(12, '0')}`); return ids.get(v); };
let text = readFileSync(from, 'utf8');
text = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, fake);
text = text.split(homedir()).join('/home/user');
text = text.replace(/\/tmp\/[A-Za-z0-9._/-]*?(tmp\.[A-Za-z0-9]+)/g, '/tmp/work');
text = text.replace(/-tmp-tmp-[A-Za-z0-9]+/g, '-tmp-work');
text = text.replace(/\b(req|msg|toolu|call|item|resp|rs|fc)_[A-Za-z0-9]{8,}/g, (m, p) => `${p}_FAKE${fake(m).slice(-4)}`);
text = text.replace(/[A-Za-z0-9+/_-]{40,}={0,2}/g, 'FAKE');

const values = [];
for (const p of [join(homedir(), '.claude', '.credentials.json'), join(homedir(), '.codex', 'auth.json')]) {
  if (!existsSync(p)) continue;
  const walk = (v) => { if (typeof v === 'string' && v.length >= 16) values.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  try { walk(JSON.parse(readFileSync(p, 'utf8'))); } catch { /* unreadable: nothing to compare */ }
}
// A refusal leaves the last good fixture as it was. A pass replaces it whole, through a temp file.
if (values.some((v) => text.includes(v))) {
  console.error('refused: a sign-in value is still in the cleaned stream; the fixture was not changed');
  process.exit(1);
}
const tmp = `${to}.${process.pid}.tmp`;
writeFileSync(tmp, text, { flag: 'wx' });
renameSync(tmp, to);
console.log(`cleaned ${to}; no sign-in value found`);
