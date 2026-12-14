import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { writeFileSync, readFileSync, statSync, existsSync } from 'node:fs';
import { startEngine, stopEngine } from '../src/engine.mjs';
import { ownerAlive, ownerNow } from '../src/owner.mjs';
import { tmp } from './helpers.mjs';

const freePort = () => new Promise((done) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});

// A stand-in engine: answers /v1/models on the port given, and writes what it was started with.
const ENGINE = `
const http = require('node:http');
const fs = require('node:fs');
const [port, out, key] = process.argv.slice(1);
fs.writeFileSync(out, JSON.stringify({ env: Object.keys(process.env), key: fs.existsSync(key) ? fs.readFileSync(key, 'utf8') : null, pgid: process.pid }));
http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'application/json' }); s.end('{"data":[{"id":"x"}]}'); }).listen(Number(port), '127.0.0.1');
`;

async function agent(extra = {}) {
  const dir = tmp();
  const port = await freePort();
  return {
    dir,
    port,
    out: join(dir, 'started.json'),
    a: {
      model: 'x', url: `http://127.0.0.1:${port}/v1/chat/completions`, keyFile: join(dir, 'key'),
      start: [process.execPath, '-e', ENGINE, String(port), join(dir, 'started.json'), '{{KEY_FILE}}'],
      ...extra,
    },
  };
}
const opts = (dir) => ({ stateDir: dir, base: { PATH: process.env.PATH, HOME: process.env.HOME, TI_RUN: '/some/run', SECRET_TOKEN: 'x' }, pollMs: 50 });

test('the engine starts, answers, and is stopped by its own process ID', async () => {
  const { a, dir, out } = await agent();
  const handle = await startEngine(a, opts(dir));
  try {
    assert.equal(ownerAlive(handle.owner), true);
    assert.equal(handle.pid, handle.owner.pid);
    const res = await fetch(a.url.replace('/chat/completions', '/models'));
    assert.equal(res.status, 200);
    const started = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(started.env.includes('TI_RUN'), false);
    assert.equal(started.env.includes('SECRET_TOKEN'), false);
    assert.ok(started.env.includes('PATH'));
    assert.match(started.key, /^[0-9a-f]{48}\n$/);
    assert.equal(statSync(a.keyFile).mode & 0o777, 0o600);
  } finally {
    await stopEngine(handle);
  }
  assert.equal(ownerAlive(handle.owner), false);
});

// A stand-in that, like llama-server, answers /v1/models only with the key (Bonsai on 2026-12-14).
const KEYED = `
const http = require('node:http');
const fs = require('node:fs');
const [port, key] = process.argv.slice(1);
http.createServer((q, s) => {
  const ok = q.headers.authorization === 'Bearer ' + fs.readFileSync(key, 'utf8').trim();
  s.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
  s.end(ok ? '{"data":[{"id":"x"}]}' : '{"error":"Invalid API Key"}');
}).listen(Number(port), '127.0.0.1');
`;

test('the ready check sends the key, for an engine that wants it on /v1/models', async () => {
  const { a, dir, port } = await agent();
  a.start = [process.execPath, '-e', KEYED, String(port), '{{KEY_FILE}}'];
  const handle = await startEngine(a, { ...opts(dir), waitMs: 3000 });
  await stopEngine(handle);
});

test('a key file that is already there is kept', async () => {
  const { a, dir, out } = await agent();
  writeFileSync(a.keyFile, 'mine\n', { mode: 0o600 });
  const handle = await startEngine(a, opts(dir));
  await stopEngine(handle);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).key, 'mine\n');
});

test('a taken port refuses the start and starts nothing', async () => {
  const { a, dir, out } = await agent();
  await assert.rejects(startEngine(a, { ...opts(dir), portTaken: async () => true }), /port \d+ is in use/);
  assert.equal(existsSync(out), false);
});

test('too little free memory refuses the start', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'model.gguf'), 'x'.repeat(2048));
  const { a, out } = await agent({ modelFile: join(dir, 'model.gguf') });
  await assert.rejects(startEngine(a, { ...opts(dir), availableKb: () => 1024 * 1024 }), /not enough free memory/);
  assert.equal(existsSync(out), false);
  const ok = await startEngine(a, { ...opts(dir), availableKb: () => 7 * 1024 * 1024 });
  await stopEngine(ok);
});

test('an engine that exits at once is reported, with its last output', async () => {
  const { a, dir } = await agent({ start: [process.execPath, '-e', 'console.error("no such model"); process.exit(2)'] });
  await assert.rejects(startEngine(a, opts(dir)), /stopped before it answered[\s\S]*no such model/);
});

test('an engine that never answers is stopped and reported', async () => {
  const { a, dir } = await agent({ start: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] });
  await assert.rejects(startEngine(a, { ...opts(dir), waitMs: 300 }), /did not answer/);
});

test('with no start command nothing is started, and stopping nothing is fine', async () => {
  const { a, dir } = await agent({ start: undefined });
  assert.equal(await startEngine(a, opts(dir)), null);
  await stopEngine(null);
});

test('a process that is no longer the one started is not signalled', async () => {
  const sent = [];
  const mine = ownerNow();
  await stopEngine({ pid: mine.pid, owner: { ...mine, start: mine.start + 1 } }, { kill: (pid, sig) => sent.push([pid, sig]) });
  assert.deepEqual(sent, []);
});

test('the engine is reported as soon as it is spawned, before it answers', async () => {
  const { a, dir } = await agent({ start: [process.execPath, '-e', 'setInterval(() => {}, 1000)'] });
  let seen = null;
  await assert.rejects(startEngine(a, { ...opts(dir), waitMs: 300, onSpawn: (h) => { seen = { ...h, aliveThen: ownerAlive(h.owner) }; } }), /did not answer/);
  assert.equal(seen.aliveThen, true);
  assert.equal(Number.isInteger(seen.pid), true);
  assert.equal(ownerAlive(seen.owner), false);
});

test('stopping the engine signals its whole process group', async () => {
  const sent = [];
  let alive = true;
  const mine = ownerNow();
  await stopEngine({ pid: mine.pid, owner: mine }, { kill: (pid, sig) => { sent.push([pid, sig]); alive = false; }, alive: () => alive });
  assert.deepEqual(sent, [[-mine.pid, 'SIGTERM']]);
});

test('the picture model file is given to the start command, and must exist', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'mmproj.gguf'), 'x');
  // The stand-in engine reads its third word as the key file, so the picture model file goes there to be seen.
  const seen = await agent({ mmprojFile: join(dir, 'mmproj.gguf') });
  seen.a.start = [process.execPath, '-e', ENGINE, String(seen.port), seen.out, '{{MMPROJ_FILE}}'];
  const handle = await startEngine(seen.a, opts(dir));
  await stopEngine(handle);
  assert.equal(JSON.parse(readFileSync(seen.out, 'utf8')).key, 'x');

  const gone = await agent({ mmprojFile: join(dir, 'none.gguf') });
  await assert.rejects(startEngine(gone.a, opts(dir)), /the picture model file .*none\.gguf is missing/);
  assert.equal(existsSync(gone.out), false);
});

test('free memory is checked for the model and the picture model together', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'model.gguf'), 'x'.repeat(1024 * 1024));
  writeFileSync(join(dir, 'mmproj.gguf'), 'x'.repeat(1024 * 1024));
  const { a, out } = await agent({ modelFile: join(dir, 'model.gguf'), mmprojFile: join(dir, 'mmproj.gguf') });
  // 6 GB spare and 1 MB for the model fit in 6 GB + 1.5 MB; the second megabyte does not.
  await assert.rejects(startEngine(a, { ...opts(dir), availableKb: () => 6 * 1024 * 1024 + 1536 }), /not enough free memory/);
  assert.equal(existsSync(out), false);
});
