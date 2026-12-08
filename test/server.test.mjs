import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { cpSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { resolveEvidence } from '../src/evidence.mjs';
import { createServer, startupLine } from '../src/server.mjs';
import { originAllowed, sameTailnetOwner } from '../src/access.mjs';
import { fixtureFolder, tmp } from './helpers.mjs';

const fixture = fileURLToPath(new URL('./fixtures/kit-run', import.meta.url));
const folder = loadChecklistFolder(fixtureFolder({}));
const evidenceRoot = join(fixture, 'evidence');

let deny = false;
const denyNext = () => { deny = true; };
const identify = async () => { if (deny) { deny = false; return null; } return 'local'; };

const started = [];
// Starts a server on a free loopback port; its own address is its only allowed origin. All are closed after.
async function start(opts) {
  const allowedOrigins = [];
  const server = createServer({ folder, stateDir: tmp(), identify, allowedOrigins, alive: false, pollMs: 50, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  allowedOrigins.push(origin);
  started.push(server);
  return { server, origin, port: server.address().port };
}

function request(srv, method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: srv.port, method, path, headers: { host: `127.0.0.1:${srv.port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, text: buf.toString(), json: () => JSON.parse(buf.toString()) });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

let main;
let missing;
const get = (path, opts) => request(main, 'GET', path, opts);
const post = (path, body, headers) => request(main, 'POST', path, { body, headers: { 'content-type': 'application/json', ...headers } });
const refOf = async (id) => (await get('/api/runs/kit')).json().rows.find((r) => r.id === id).evidence[0].ref;

before(async () => {
  main = await start({ kitDir: fixture, evidenceMode: 'held' });
  missing = await start({ kitDir: '/nonexistent-kit' });
});
after(() => { for (const s of started) { s.close(); s.closeAllConnections(); } });

test('no identity, no answer', async () => {
  denyNext();
  assert.equal((await get('/api/runs/kit')).status, 403);
});

test('a request for another host is refused', async () => {
  assert.equal((await get('/api/runs/kit', { headers: { host: 'attacker.example:80' } })).status, 403);
});

test('the run view is served with its evidence mode and safe headers', async () => {
  const res = await get('/api/runs/kit');
  assert.equal(res.status, 200);
  const v = res.json();
  assert.equal(v.current.id, 'B1');
  assert.equal(v.evidenceMode, 'held');
  assert.equal(v.dir, undefined);
  assert.match(res.headers['content-security-policy'], /default-src 'self'/);
  // Evidence images are shown from the bytes already checked, through a short-lived blob URL.
  assert.match(res.headers['content-security-policy'], /img-src 'self' blob:/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('the run list carries the kit run', async () => {
  const [run] = (await get('/api/runs')).json();
  assert.deepEqual(Object.keys(run).sort(), ['id', 'scored', 'state', 'title', 'total', 'unattended']);
  assert.equal(run.id, 'kit');
});

test('a write without the page origin is refused', async () => {
  const ref = await refOf('A2');
  assert.equal((await post(`/api/runs/kit/evidence/${ref}/release`, { version: 'x' }, {})).status, 403);
  assert.equal((await post(`/api/runs/kit/evidence/${ref}/release`, { version: 'x' }, { origin: 'http://evil.example' })).status, 403);
});

test('held evidence answers 423 until released for its version', async () => {
  const ref = await refOf('A2');
  const held = await get(`/api/runs/kit/evidence/${ref}`);
  assert.equal(held.status, 423);
  const body = held.json();
  assert.equal(body.decision, 'held');
  assert.equal(body.row, 'A2');
  assert.equal(body.name, undefined);
  const { version } = resolveEvidence(evidenceRoot, 'A2-shot.png');
  assert.equal(body.version, version);
  assert.match(body.run, /^kit:[0-9a-f]{16}$/);
  const stale = await post(`/api/runs/kit/evidence/${ref}/release`, { version: 'stale', run: body.run }, { origin: main.origin });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.json(), { error: 'conflict' });
  assert.equal((await post(`/api/runs/kit/evidence/${ref}/release`, { version }, { origin: main.origin })).status, 400);
  assert.equal((await post(`/api/runs/kit/evidence/${ref}/release`, { version, run: 'kit:0000000000000000' }, { origin: main.origin })).status, 409);
  assert.equal((await post(`/api/runs/kit/evidence/${ref}/release`, { version, run: body.run }, { origin: main.origin })).status, 204);
  const ok = await get(`/api/runs/kit/evidence/${ref}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['content-type'], 'image/png');
  assert.equal(ok.headers['cache-control'], 'no-store');
});

test('text evidence is served cleaned', async () => {
  const d = join(tmp(), 'run');
  cpSync(fixture, d, { recursive: true });
  writeFileSync(join(d, 'evidence', 'A1-host.txt'), 'token: abc123secret\n');
  const srv = await start({ kitDir: d, evidenceMode: 'open' });
  const ref = (await request(srv, 'GET', '/api/runs/kit')).json().rows.find((r) => r.id === 'A1').evidence[0].ref;
  const res = await request(srv, 'GET', `/api/runs/kit/evidence/${ref}`);
  srv.server.close();
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.text, /abc123secret/);
});

test('a run without an identity cannot be released', async () => {
  const d = join(tmp(), 'run');
  cpSync(fixture, d, { recursive: true });
  const md = readFileSync(join(d, 'results.md'), 'utf8').replace('| Model (exact ID) | claude-sonnet-5-5 |', '| Model (exact ID) | |');
  writeFileSync(join(d, 'results.md'), md);
  const srv = await start({ kitDir: d, evidenceMode: 'held' });
  const ref = (await request(srv, 'GET', '/api/runs/kit')).json().rows.find((r) => r.id === 'A2').evidence[0].ref;
  const { version } = resolveEvidence(evidenceRoot, 'A2-shot.png');
  const res = await request(srv, 'POST', `/api/runs/kit/evidence/${ref}/release`, { body: { version, run: 'kit:0000000000000000' }, headers: { origin: srv.origin, 'content-type': 'application/json' } });
  srv.server.close();
  assert.equal(res.status, 409);
});

test('escaping names and old index refs give 404', async () => {
  for (const p of ['..%2fresults.md', 'A2-shot.png', 'A2-0', '%2e%2e', 'A2-0123456789abcdef'])
    assert.equal((await get(`/api/runs/kit/evidence/${p}`)).status, 404, p);
});

test('a large release body is refused', async () => {
  const ref = await refOf('A2');
  assert.equal((await post(`/api/runs/kit/evidence/${ref}/release`, 'x'.repeat(20000), { origin: main.origin })).status, 413);
});

test('the stream sends the view first', async () => {
  const text = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: main.port, path: '/api/runs/kit/stream', headers: { host: `127.0.0.1:${main.port}` } }, (res) => {
      assert.equal(res.headers['content-type'], 'text/event-stream');
      res.once('data', (c) => { resolve(c.toString()); req.destroy(); });
    });
    req.on('error', reject);
  });
  assert.match(text, /^event: run\ndata: \{/);
});

// An open row's clock moves on every poll. Only a real change in the run sends a new view; the page
// runs the clock itself.
test('the stream sends nothing new while only the clock moves', async () => {
  const text = await new Promise((resolve, reject) => {
    let got = '';
    const req = http.get({ host: '127.0.0.1', port: main.port, path: '/api/runs/kit/stream', headers: { host: `127.0.0.1:${main.port}` } }, (res) => {
      res.on('data', (c) => { got += c.toString(); });
      setTimeout(() => { req.destroy(); resolve(got); }, 400);
    });
    req.on('error', reject);
  });
  assert.equal(text.match(/^event: run$/gm).length, 1);
});

test('a missing kit folder lists as missing', async () => {
  const list = (await request(missing, 'GET', '/api/runs')).json();
  assert.equal(list[0].state, 'missing');
});

test('unknown paths give 404', async () => {
  assert.equal((await get('/api/nope')).status, 404);
});

test('originAllowed matches whole origins only', () => {
  assert.equal(originAllowed('http://127.0.0.1:7090', ['http://127.0.0.1:7090']), true);
  assert.equal(originAllowed(undefined, ['http://127.0.0.1:7090']), false);
  assert.equal(originAllowed('null', ['http://127.0.0.1:7090']), false);
  assert.equal(originAllowed('http://127.0.0.1:7090.evil', ['http://127.0.0.1:7090']), false);
});

test('sameTailnetOwner needs both ends to be the same person', async () => {
  const socket = { localAddress: '100.1.1.1', remoteAddress: '100.2.2.2', remotePort: 5 };
  assert.equal(await sameTailnetOwner(socket, async () => 7), true);
  assert.equal(await sameTailnetOwner(socket, async (a) => (a.startsWith('100.1') ? 7 : 8)), false);
  assert.equal(await sameTailnetOwner(socket, async () => null), false);
  assert.equal(await sameTailnetOwner(socket, async () => { throw new Error('down'); }), false);
});

test('an approval for one run does not carry to the next run with the same file', async () => {
  const d = join(tmp(), 'run');
  cpSync(fixture, d, { recursive: true });
  const srv = await start({ kitDir: d, evidenceMode: 'held' });
  const ref = (await request(srv, 'GET', '/api/runs/kit')).json().rows.find((r) => r.id === 'A2').evidence[0].ref;
  const card = (await request(srv, 'GET', `/api/runs/kit/evidence/${ref}`)).json();
  // A new run starts in the same folder: same file, same bytes, a new Started line.
  writeFileSync(join(d, 'results.md'), readFileSync(join(d, 'results.md'), 'utf8').replace('2026-12-08 12:16 EAT', '2026-12-09 09:00 EAT'));
  const res = await request(srv, 'POST', `/api/runs/kit/evidence/${ref}/release`, { body: { version: card.version, run: card.run }, headers: { origin: srv.origin, 'content-type': 'application/json' } });
  assert.equal(res.status, 409);
  assert.equal((await request(srv, 'GET', `/api/runs/kit/evidence/${ref}`)).status, 423);
  srv.server.close();
});

test('the run identity uses the full Model line, not the cut display value', async () => {
  const d = join(tmp(), 'run');
  cpSync(fixture, d, { recursive: true });
  const long = 'm'.repeat(70);
  const set = (tail) => writeFileSync(join(d, 'results.md'), readFileSync(join(fixture, 'results.md'), 'utf8').replace('| Model (exact ID) | claude-sonnet-5-5 |', `| Model (exact ID) | ${long}${tail} |`));
  const srv = await start({ kitDir: d, evidenceMode: 'held' });
  const ref = (await request(srv, 'GET', '/api/runs/kit')).json().rows.find((r) => r.id === 'A2').evidence[0].ref;
  set('a');
  const a = (await request(srv, 'GET', `/api/runs/kit/evidence/${ref}`)).json().run;
  set('b');
  const b = (await request(srv, 'GET', `/api/runs/kit/evidence/${ref}`)).json().run;
  srv.server.close();
  assert.notEqual(a, b);
});

test('a state folder inside the kit folder is refused before anything is made', () => {
  const d = tmp();
  cpSync(fixture, d, { recursive: true });
  const before = readdirSync(d).sort();
  assert.throws(() => createServer({ kitDir: d, folder, stateDir: join(d, 'state'), identify, allowedOrigins: [] }), /--state/);
  assert.throws(() => createServer({ kitDir: d, folder, stateDir: d, identify, allowedOrigins: [] }), /--state/);
  assert.equal(existsSync(join(d, 'state')), false);
  assert.deepEqual(readdirSync(d).sort(), before);
});

test('the startup line names the kit folder, and says when it is not there', () => {
  assert.equal(startupLine(7090, fixture), `ti: on this computer at http://127.0.0.1:7090, reading ${fixture}`);
  assert.equal(startupLine(7090, '/nonexistent-kit'), 'ti: on this computer at http://127.0.0.1:7090, reading /nonexistent-kit (not there yet)');
});
