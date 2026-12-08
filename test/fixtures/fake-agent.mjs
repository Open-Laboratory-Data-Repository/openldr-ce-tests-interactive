#!/usr/bin/env node
// A stand-in agent for the process tests. argv[2] is a JSON spec:
//   lines:         [{ text, delayMs }] written to stdout as given (add "\n" yourself)
//   stderr:        [text] written to stderr
//   longLineBytes: n, then a stdout line of n bytes with no newline until the end, then "\n"
//   child:         true to start a sleeping child in this process group, printing {"child":pid};
//                  "stubborn" for a child that ignores SIGTERM
//   hang:          true to keep running until killed (ignores SIGTERM when hang is "stubborn")
//   exitCode:      the code to exit with (default 0)
import { spawn } from 'node:child_process';

const spec = JSON.parse(process.argv[2] ?? '{}');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const write = (s) => new Promise((r) => (process.stdout.write(s) ? r() : process.stdout.once('drain', r)));

process.stdin.resume();
process.stdin.on('data', () => {});
if (spec.hang === 'stubborn') process.on('SIGTERM', () => {});

for (const t of spec.stderr ?? []) process.stderr.write(t);
if (spec.child) {
  const code = spec.child === 'stubborn' ? 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 60000)' : 'setTimeout(() => {}, 60000)';
  const c = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
  c.unref();
  await write(`${JSON.stringify({ child: c.pid })}\n`);
}
for (const l of spec.lines ?? []) {
  if (l.delayMs) await sleep(l.delayMs);
  await write(l.text);
}
if (spec.longLineBytes) {
  const chunk = 'x'.repeat(64 * 1024);
  let left = spec.longLineBytes;
  while (left > 0) { const n = Math.min(left, chunk.length); await write(chunk.slice(0, n)); left -= n; }
  await write('\n');
  for (const l of spec.after ?? []) await write(l);
}
if (spec.hang) await new Promise(() => setInterval(() => {}, 1000));
process.exit(spec.exitCode ?? 0);
