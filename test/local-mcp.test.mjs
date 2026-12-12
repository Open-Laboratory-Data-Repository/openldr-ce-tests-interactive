import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startMcp } from '../tools/local-agent/mcp.mjs';
import { decodePng } from '../tools/local-agent/picture.mjs';
import { tmp } from './helpers.mjs';

const fakeMcp = fileURLToPath(new URL('./fixtures/fake-mcp.mjs', import.meta.url));
const start = (env = {}) => startMcp({ command: process.execPath, args: [fakeMcp], env });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('the tools are listed', async (t) => {
  const m = await start();
  t.after(() => m.close());
  const tools = await m.tools();
  assert.ok(tools.some((x) => x.name === 'echo'));
  assert.equal(typeof tools[0].inputSchema, 'object');
});

test('a call returns the text', async (t) => {
  const m = await start();
  t.after(() => m.close());
  assert.deepEqual(await m.call('echo', { text: 'hi' }), { text: 'hi', error: false, images: [] });
});

test('a tool that reports an error comes back with error true', async (t) => {
  const m = await start();
  t.after(() => m.close());
  const r = await m.call('run_command', { path: 'boom' });
  assert.equal(r.error, true);
  assert.match(r.text, /no such command/);
});

test('after the server dies the next call still answers', async (t) => {
  const m = await start();
  t.after(() => m.close());
  const dead = await m.call('die', {});
  assert.equal(dead.error, true);
  assert.match(dead.text, /server stopped/);
  assert.deepEqual(await m.call('echo', { text: 'again' }), { text: 'again', error: false, images: [] });
});

test('a server that cannot come back gives an error text and no throw', async (t) => {
  const m = await start({ FAKE_MCP_FLAG: join(tmp(), 'flag') });
  t.after(() => m.close());
  await m.call('die', { forever: true });
  const r = await m.call('echo', { text: 'x' });
  assert.equal(r.error, true);
  assert.match(r.text, /server stopped/);
});

test('a call with no answer in time gives an error text', async (t) => {
  const m = await start();
  t.after(() => m.close());
  const r = await m.call('slow', {}, { timeoutMs: 60 });
  assert.equal(r.error, true);
  assert.match(r.text, /no answer/);
});

test('a command that does not exist fails to start', async () => {
  await assert.rejects(startMcp({ command: '/nonexistent/mcp-server' }), /could not start/);
});

test('close ends the child', async () => {
  const m = await start();
  const { pid } = m;
  assert.equal(alive(pid), true);
  await m.close();
  assert.equal(alive(pid), false);
});

test('the given env reaches the server and the parent env is kept', async (t) => {
  const m = await start({ FAKE_MCP_FLAG: join(tmp(), 'never') });
  t.after(() => m.close());
  assert.equal((await m.call('echo', { text: 'ok' })).text, 'ok');
});

test('a call the server died in is not sent again', async (t) => {
  const m = await start();
  t.after(() => m.close());
  const file = join(tmp(), 'calls.txt');
  const r = await m.call('mark_die', { file });
  assert.equal(r.error, true);
  assert.match(r.text, /server stopped during this call/);
  assert.match(r.text, /Check what it did before you repeat it/);
  assert.equal(readFileSync(file, 'utf8'), 'called\n');
  assert.deepEqual(await m.call('echo', { text: 'again' }), { text: 'again', error: false, images: [] });
});

test('a picture in a tool result comes back beside the text', async (t) => {
  const m = await start();
  t.after(() => m.close());
  const r = await m.call('browser_take_screenshot', {});
  assert.equal(r.error, false);
  assert.match(r.text, /Took the screenshot/);
  assert.equal(r.images.length, 1);
  assert.equal(r.images[0].mimeType, 'image/png');
  const p = decodePng(Buffer.from(r.images[0].data, 'base64'));
  assert.deepEqual([p.width, p.height, ...p.rgb.subarray(0, 3)], [2, 2, 200, 30, 30]);
});
