import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, utimesSync } from 'node:fs';
import { probeLocal, probeLocalOk } from '../src/probe-local.mjs';
import { fakeModel } from './fixtures/fake-model.mjs';
import { tmp } from './helpers.mjs';

const add = (a, b) => ({ call: { name: 'add', args: { a, b } } });

async function setup(t, script, extra = {}) {
  const m = await fakeModel(script, { models: ['x'] });
  t.after(() => m.close());
  const dir = tmp();
  return { m, dir, a: { model: 'x', url: m.url, keyFile: null, ...extra } };
}

test('the probe passes when the model is listed and makes the right tool call', async (t) => {
  const { m, dir, a } = await setup(t, [add(25, 17)]);
  assert.match(probeLocalOk(a, dir), /Run ti probe local first/);
  const r = await probeLocal(a, { stateDir: dir, retryMs: 0 });
  assert.deepEqual(r.reasons, []);
  assert.equal(r.pass, true);
  assert.equal(m.requests[0].tools[0].function.name, 'add');
  assert.match(m.requests[0].messages.at(-1).content, /17 and 25/);
  assert.equal(probeLocalOk(a, dir), null);
});

test('a wrong tool call fails the probe', async (t) => {
  const { dir, a } = await setup(t, [add(17, 52)]);
  const r = await probeLocal(a, { stateDir: dir, retryMs: 0 });
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(' '), /17 and 25/);
  assert.notEqual(probeLocalOk(a, dir), null);
});

test('an answer in text fails the probe', async (t) => {
  const { dir, a } = await setup(t, [{ text: 'The answer is 42.' }]);
  const r = await probeLocal(a, { stateDir: dir, retryMs: 0 });
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(' '), /did not call the tool/);
});

test('a model the address does not list fails the probe', async (t) => {
  const { dir, a } = await setup(t, [add(17, 25)], { model: 'other' });
  const r = await probeLocal(a, { stateDir: dir, retryMs: 0 });
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(' '), /does not list "other"/);
});

test('a dead address fails the probe with a reason and no throw', async (t) => {
  const { m, dir, a } = await setup(t, []);
  await m.close();
  const r = await probeLocal(a, { stateDir: dir, retryMs: 0 });
  assert.equal(r.pass, false);
  assert.match(r.reasons.join(' '), /did not answer/);
});

test('a pass is for one setup: another model, address or model file needs a new probe', async (t) => {
  const dir0 = tmp();
  const file = join(dir0, 'model.gguf');
  writeFileSync(file, 'weights');
  const { dir, a } = await setup(t, [add(17, 25)], { modelFile: file });
  await probeLocal(a, { stateDir: dir, retryMs: 0 });
  assert.equal(probeLocalOk(a, dir), null);
  assert.notEqual(probeLocalOk({ ...a, model: 'y' }, dir), null);
  assert.notEqual(probeLocalOk({ ...a, url: 'http://127.0.0.1:9/v1/chat/completions' }, dir), null);
  utimesSync(file, new Date(2020, 0, 1), new Date(2020, 0, 1));
  assert.notEqual(probeLocalOk(a, dir), null);
});
