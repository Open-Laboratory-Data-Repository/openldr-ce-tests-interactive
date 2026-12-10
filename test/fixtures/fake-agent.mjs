#!/usr/bin/env node
// A stand-in agent for the process tests. argv[2] is a JSON spec:
//   lines:         [{ text, delayMs }] written to stdout as given (add "\n" yourself)
//   stderr:        [text] written to stderr
//   longLineBytes: n, then a stdout line of n bytes with no newline until the end, then "\n"
//   child:         true to start a sleeping child in this process group, printing {"child":pid};
//                  "stubborn" for a child that ignores SIGTERM; "lingering" for one that exits 400 ms after it
//   hang:          true to keep running until killed (ignores SIGTERM when hang is "stubborn"; when it is
//                  "cleanup", SIGTERM starts a cleanup process in the group that lives 500 ms, then exits)
//   exitCode:      the code to exit with (default 0)
//   echoInput:     true to print each stdin line back as {"type":"echo","text":line}, exiting when stdin closes
import { spawn } from 'node:child_process';

const spec = JSON.parse(process.argv[2] ?? '{}');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Resolves once the bytes are handed to the pipe: a write queued on a full pipe is lost if the process exits first.
const write = (s) => new Promise((r) => process.stdout.write(s, r));

process.stdin.resume();
if (spec.echoInput) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) { process.stdout.write(`${JSON.stringify({ type: 'echo', text: buf.slice(0, i) })}\n`); buf = buf.slice(i + 1); }
  });
  process.stdin.on('end', () => process.exit(spec.exitCode ?? 0));
} else process.stdin.on('data', () => {});
if (spec.hang === 'stubborn') process.on('SIGTERM', () => {});
if (spec.hang === 'cleanup') {
  process.on('SIGTERM', () => {
    const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 500)'], { stdio: 'ignore' });
    c.unref();
    process.stdout.write(`${JSON.stringify({ cleanup: c.pid })}\n`, () => process.exit(0));
  });
}

for (const t of spec.stderr ?? []) process.stderr.write(t);
if (spec.child) {
  const codes = {
    stubborn: 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 60000)',
    lingering: 'process.on("SIGTERM", () => setTimeout(() => process.exit(0), 400)); setTimeout(() => {}, 60000)',
  };
  const code = codes[spec.child] ?? 'setTimeout(() => {}, 60000)';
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
if (spec.echoInput) await new Promise(() => {});
if (spec.hang) await new Promise(() => setInterval(() => {}, 1000));
process.exit(spec.exitCode ?? 0);
