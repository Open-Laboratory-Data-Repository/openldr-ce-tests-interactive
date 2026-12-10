import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { cpSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync, mkdirSync, appendFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { resolveEvidence } from '../src/evidence.mjs';
import { createServer, startupLine } from '../src/server.mjs';
import { originAllowed, sameTailnetOwner } from '../src/access.mjs';
import { fixtureFolder, fixtureRunFolder, tmp, writeEvidence } from './helpers.mjs';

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

// A name for this computer, such as its MagicDNS name, is refused too; the answer says which address to open.
test('a MagicDNS name is refused with a line naming the address to open', async () => {
  const srv = await start({ kitDir: fixture });
  const res = await request(srv, 'GET', '/', { headers: { host: `mybox.tail1234.ts.net:${srv.port}` } });
  assert.equal(res.status, 403);
  assert.match(res.headers['content-type'], /^text\/plain/);
  assert.ok(res.text.includes(`http://127.0.0.1:${srv.port}`), res.text);
  assert.match(res.text, /MagicDNS/);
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
  assert.deepEqual(Object.keys(run).sort(), ['agent', 'id', 'scored', 'startedAt', 'state', 'title', 'total', 'unattended']);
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
  cpSync(fixture, d, { recursive: true, preserveTimestamps: true });
  writeEvidence(join(d, 'evidence', 'A1-host.txt'), 'token: abc123secret\n');
  const srv = await start({ kitDir: d, evidenceMode: 'open' });
  const ref = (await request(srv, 'GET', '/api/runs/kit')).json().rows.find((r) => r.id === 'A1').evidence[0].ref;
  const res = await request(srv, 'GET', `/api/runs/kit/evidence/${ref}`);
  srv.server.close();
  assert.equal(res.status, 200);
  assert.doesNotMatch(res.text, /abc123secret/);
});

// A file that grows while the server reads it is still being written: 409, not served.
test('a file that grows while it is read answers 409 still being written', async () => {
  const d = join(tmp(), 'run');
  cpSync(fixture, d, { recursive: true, preserveTimestamps: true });
  writeEvidence(join(d, 'evidence', 'A1-host.txt'), 'some text\n');
  const srv = await start({ kitDir: d, evidenceMode: 'open', resolve: (root, name) => ({ growing: true, name }) });
  const ref = (await request(srv, 'GET', '/api/runs/kit')).json().rows.find((r) => r.id === 'A1').evidence[0].ref;
  const res = await request(srv, 'GET', `/api/runs/kit/evidence/${ref}`);
  srv.server.close();
  assert.equal(res.status, 409);
  assert.equal(res.json().error, 'still being written');
});

test('a run without an identity cannot be released', async () => {
  const d = join(tmp(), 'run');
  cpSync(fixture, d, { recursive: true, preserveTimestamps: true });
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
  // The release route keeps its 4 KB cap; only the control route takes a long note.
  assert.equal((await post(`/api/runs/kit/evidence/${ref}/release`, 'x'.repeat(5000), { origin: main.origin })).status, 413);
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
  cpSync(fixture, d, { recursive: true, preserveTimestamps: true });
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
  cpSync(fixture, d, { recursive: true, preserveTimestamps: true });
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
  cpSync(fixture, d, { recursive: true, preserveTimestamps: true });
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

// A server with run folders: two runs of the Mini checklist, the newer with a tool event.
async function withFolders({ evidenceMode } = {}) {
  const root = tmp();
  const runsRoot = join(root, 'runs');
  const operatorRoot = join(root, 'operator');
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const older = await fixtureRunFolder({ runsRoot, operatorRoot, now: new Date('2026-12-08T09:00:00'), evidence: { 'A1-shot.png': png }, record: { state: 'finished' } });
  const newer = await fixtureRunFolder({
    runsRoot, operatorRoot, agent: 'codex', now: new Date('2026-12-08T11:00:00'), evidence: { 'A1-shot.png': png },
    lines: [{ t: '2026-12-08T11:00:01.000Z', section: 'A', row: 'A1', attempt: 'A-1', kind: 'tool', server: null, tool: 'Bash', label: 'Ran a command', id: 'call_1', args: { command: 'echo password=hunter2x' }, more: [] }],
  });
  const srv = await start({ kitDir: fixture, runsRoot, operatorRoot, evidenceMode, runAlive: () => false });
  return { srv, runsRoot, older, newer, get: (path) => request(srv, 'GET', path), post: (path, body) => request(srv, 'POST', path, { body, headers: { 'content-type': 'application/json', origin: srv.origin } }) };
}

// A run whose operator folder is gone cannot keep a verdict: the view offers none, and says why.
test('a run with no operator folder offers no verdicts and says why', async () => {
  const w = await withFolders();
  assert.equal((await w.get(`/api/runs/${w.newer.id}`)).json().reviewRun, `run:${w.newer.id}`);
  rmSync(w.newer.operatorDir, { recursive: true });
  const v = (await w.get(`/api/runs/${w.newer.id}`)).json();
  assert.equal(v.reviewRun, null);
  assert.match(v.reviewOff, /no operator folder/);
  assert.equal((await w.get(`/api/runs/${w.older.id}`)).json().reviewOff, undefined);
});

// A setup stopped right after its preparing record: only checklist.md, settings.json and run.json, no operator
// folder. It is listed and opens as failed, with no controls and no verdicts.
test('a run whose setup stopped early is listed and opens as failed, with no controls or verdicts', async () => {
  const w = await withFolders();
  const id = '2026-12-08-1200-mini-claude';
  const dir = join(w.runsRoot, id);
  mkdirSync(dir);
  writeFileSync(join(dir, 'checklist.md'), readFileSync(join(w.newer.dir, 'checklist.md')));
  writeFileSync(join(dir, 'settings.json'), readFileSync(join(w.newer.dir, 'settings.json')));
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ state: 'preparing', resumable: false, owner: { pid: 1, bootId: 'b', start: 1 }, agent: 'claude', startedAt: '2026-12-08T12:00:00.000Z' }));
  const row = (await w.get('/api/runs')).json().find((r) => r.id === id);
  assert.equal(row.state, 'failed');
  const res = await w.get(`/api/runs/${id}`);
  assert.equal(res.status, 200);
  const v = res.json();
  assert.equal(v.state, 'failed');
  assert.equal(v.banner, 'The run failed: its setup stopped before it finished.');
  assert.equal(v.controls.canControl, false);
  assert.equal(v.reviewRun, null);
  const sent = await w.post(`/api/runs/${id}/control`, { kind: 'note', attempt: 'A-1', row: 'A1', text: 'use the CLI' });
  assert.equal(sent.status, 409);
});

// A setup stopped during its clone already has its operator folder. It still takes no verdict, alive or not.
test('a run whose setup never finished takes no verdict, even with its operator folder', async () => {
  const w = await withFolders();
  const id = '2026-12-08-1300-mini-claude';
  const dir = join(w.runsRoot, id);
  mkdirSync(dir);
  writeFileSync(join(dir, 'checklist.md'), readFileSync(join(w.newer.dir, 'checklist.md')));
  writeFileSync(join(dir, 'settings.json'), readFileSync(join(w.newer.dir, 'settings.json')));
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ state: 'preparing', resumable: false, owner: { pid: 1, bootId: 'b', start: 1 }, agent: 'claude' }));
  const op = join(dirname(w.newer.operatorDir), id);
  mkdirSync(op);
  writeFileSync(join(op, 'checklist.md'), readFileSync(join(w.newer.operatorDir, 'checklist.md')));
  const v = (await w.get(`/api/runs/${id}`)).json();
  assert.equal(v.state, 'failed');
  assert.equal(v.reviewRun, null);
  const saved = await w.post(`/api/runs/${id}/review`, { run: `run:${id}`, row: 'A1', verdict: 'FAIL', remark: 'blank', pictures: [] });
  assert.deepEqual([saved.status, saved.json()], [409, { error: 'this run cannot take verdicts yet' }]);
  assert.deepEqual(readdirSync(op), ['checklist.md']);
});

test('the runs list has the kit run and the folders', async () => {
  const w = await withFolders();
  const list = (await w.get('/api/runs')).json();
  assert.deepEqual(list.map((r) => r.id), ['kit', w.newer.id, w.older.id]);
  assert.equal(list[1].agent, 'codex');
  assert.equal(list[1].title, 'Mini');
  assert.equal(list[1].total, 2);
  assert.equal(list[2].state, 'finished');
});

test('a run folder is served without its path, with the agent feed', async () => {
  const w = await withFolders();
  const res = await w.get(`/api/runs/${w.newer.id}`);
  assert.equal(res.status, 200);
  const v = res.json();
  assert.equal(v.dir, undefined);
  assert.equal(res.text.includes(w.runsRoot), false);
  assert.equal(v.feed.find((e) => e.kind === 'tool').label, 'Ran a command');
  assert.equal(res.text.includes('hunter2x'), false);
});

test('a bad or escaping run id gives 404', async () => {
  const w = await withFolders();
  const outside = tmp();
  symlinkSync(outside, join(w.runsRoot, '2026-12-08-1200-mini-link'));
  mkdirSync(join(w.runsRoot, 'not-a-run'));
  for (const id of ['..', '..%2F..%2Fetc', '2026-12-08-1200-nothing-here', '2026-12-08-1200-mini-link', 'not-a-run', '2026-12-08-1200-Mini', `${w.newer.id}%00`]) {
    assert.equal((await w.get(`/api/runs/${id}`)).status, 404, id);
    assert.equal((await w.get(`/api/runs/${id}/tools/0`)).status, 404, id);
  }
});

test('the tool detail route gives the cleaned call, and the kit has none', async () => {
  const w = await withFolders();
  const v = (await w.get(`/api/runs/${w.newer.id}`)).json();
  const id = v.feed.find((e) => e.kind === 'tool').eventId;
  const res = await w.get(`/api/runs/${w.newer.id}/tools/${id}`);
  assert.equal(res.status, 200);
  const d = res.json();
  assert.equal(d.tool, 'Bash');
  assert.equal(res.text.includes('hunter2x'), false);
  assert.equal(d.result, null);
  assert.equal((await w.get(`/api/runs/${w.newer.id}/tools/7`)).status, 404);
  assert.equal((await w.get('/api/runs/kit/tools/0')).status, 404);
});

test('a release for one run folder does not release the same file name in another', async () => {
  const w = await withFolders({ evidenceMode: 'strict' });
  const refOfRun = async (id) => (await w.get(`/api/runs/${id}`)).json().rows.find((r) => r.id === 'A1').evidence[0].ref;
  const a = await refOfRun(w.older.id);
  const b = await refOfRun(w.newer.id);
  const card = (await w.get(`/api/runs/${w.older.id}/evidence/${a}`)).json();
  assert.equal(card.decision, 'approval');
  assert.equal((await w.post(`/api/runs/${w.older.id}/evidence/${a}/release`, { version: card.version, run: card.run })).status, 204);
  assert.equal((await w.get(`/api/runs/${w.older.id}/evidence/${a}`)).status, 200);
  assert.equal((await w.get(`/api/runs/${w.newer.id}/evidence/${b}`)).status, 423);
  assert.equal((await w.post(`/api/runs/${w.newer.id}/evidence/${b}/release`, { version: card.version, run: card.run })).status, 409);
});

test('a run folder streams its view', async () => {
  const w = await withFolders();
  const text = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: w.srv.port, path: `/api/runs/${w.newer.id}/stream`, headers: { host: `127.0.0.1:${w.srv.port}` } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (buf.includes('\n\n')) { req.destroy(); resolve(buf); } });
      res.on('end', () => resolve(buf));
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    req.end();
  });
  assert.match(text, /^event: run\ndata: /);
  assert.equal(JSON.parse(text.split('data: ')[1]).id, w.newer.id);
});

test('a run folder whose evidence folder is a link serves no evidence from it', async () => {
  const w = await withFolders();
  const ref = (await w.get(`/api/runs/${w.older.id}`)).json().rows.find((r) => r.id === 'A1').evidence[0].ref;
  const sibling = tmp();
  writeFileSync(join(sibling, 'A1-shot.png'), 'zz-sibling');
  const { rmSync } = await import('node:fs');
  rmSync(join(w.older.dir, 'evidence'), { recursive: true, preserveTimestamps: true });
  symlinkSync(sibling, join(w.older.dir, 'evidence'));
  assert.equal((await w.get(`/api/runs/${w.older.id}/evidence/${ref}`)).status, 404);
  assert.deepEqual((await w.get(`/api/runs/${w.older.id}`)).json().rows.find((r) => r.id === 'A1').evidence, []);
});

test('the runs list still lists a run whose event log cannot be read', async () => {
  const w = await withFolders();
  const { rmSync } = await import('node:fs');
  rmSync(join(w.newer.dir, 'events.jsonl'));
  mkdirSync(join(w.newer.dir, 'events.jsonl'));
  const list = (await w.get('/api/runs')).json();
  assert.equal(list.find((r) => r.id === w.newer.id).agent, 'codex');
});

test('an open stream never follows a run folder swapped for a link', async () => {
  const w = await withFolders();
  const { renameSync, cpSync: copy } = await import('node:fs');
  const sibling = join(tmp(), 'swap');
  copy(w.newer.dir, sibling, { recursive: true, preserveTimestamps: true });
  const runFile = join(sibling, 'run.json');
  writeFileSync(runFile, JSON.stringify({ ...JSON.parse(readFileSync(runFile, 'utf8')), state: 'paused', stoppedReason: 'zz-swapped-in' }));
  const text = await new Promise((resolve, reject) => {
    let buf = '';
    let swapped = false;
    const req = http.request({ host: '127.0.0.1', port: w.srv.port, path: `/api/runs/${w.newer.id}/stream`, headers: { host: `127.0.0.1:${w.srv.port}` } }, (res) => {
      res.on('data', (c) => {
        buf += c;
        if (!swapped && buf.includes('\n\n')) {
          swapped = true;
          renameSync(w.newer.dir, `${w.newer.dir}-away`);
          symlinkSync(sibling, w.newer.dir);
          setTimeout(() => { req.destroy(); resolve(buf); }, 400);
        }
      });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    req.end();
  });
  assert.equal(text.includes('zz-swapped-in'), false);
  assert.equal((await w.get(`/api/runs/${w.newer.id}`)).status, 404);
});

test('only the HTML document permits the pinned Select viewport stylesheet', async () => {
  const page = await get('/');
  const css = page.headers['content-security-policy'];
  assert.match(css, /style-src-elem 'self' 'sha256-[A-Za-z0-9+/]+=*'/);
  assert.doesNotMatch(css, /unsafe-inline|unsafe-eval/);
  assert.match(css, /frame-ancestors 'none'/);
  assert.doesNotMatch((await get('/api/runs')).headers['content-security-policy'], /style-src/);
});

// ---- Controls from the page (stage 2b) ----
async function controlWorld({ alive = true, record = {} } = {}) {
  const root = tmp();
  const runsRoot = join(root, 'runs');
  const operatorRoot = join(root, 'operator');
  const made = await fixtureRunFolder({ runsRoot, operatorRoot, record: { open: { attempt: 'A-1', section: 'A', rows: ['A1', 'A2'] }, ...record } });
  writeFileSync(join(made.dir, 'progress.log'), '2026-12-08T10:00:01 START A1\n');
  const srv = await start({ kitDir: fixture, runsRoot, operatorRoot, runAlive: () => alive });
  const send = (body, headers = {}) => request(srv, 'POST', `/api/runs/${made.id}/control`, { body, headers: { 'content-type': 'application/json', origin: srv.origin, ...headers } });
  const lines = () => (existsSync(join(made.dir, 'control', 'requests.jsonl')) ? readFileSync(join(made.dir, 'control', 'requests.jsonl'), 'utf8').trim().split('\n').filter(Boolean) : []);
  return { srv, made, send, lines, view: async () => (await request(srv, 'GET', `/api/runs/${made.id}`)).json() };
}
const NOTE = { kind: 'note', attempt: 'A-1', row: 'A1', text: 'use the CLI' };

test('a control from another origin is refused with 403 and writes nothing', async () => {
  const w = await controlWorld();
  assert.equal((await w.send(NOTE, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await request(w.srv, 'POST', `/api/runs/${w.made.id}/control`, { body: NOTE, headers: { 'content-type': 'application/json' } })).status, 403);
  assert.deepEqual(w.lines(), []);
});

test('an over-long note, bad JSON or an unknown kind gives 400 and writes nothing', async () => {
  const w = await controlWorld();
  assert.equal((await w.send({ ...NOTE, text: 'x'.repeat(5000) })).status, 400);
  assert.equal((await w.send('{not json')).status, 400);
  assert.equal((await w.send({ ...NOTE, kind: 'jump' })).status, 400);
  assert.equal((await w.send({ ...NOTE, text: 'x'.repeat(2001) })).status, 400);
  assert.deepEqual(w.lines(), []);
});

test('a control for a run whose runner is gone gives 409', async () => {
  const w = await controlWorld({ alive: false });
  const res = await w.send(NOTE);
  assert.equal(res.status, 409);
  assert.match(res.json().error, /runner/);
  assert.deepEqual(w.lines(), []);
});

test('resume needs a paused run', async () => {
  const w = await controlWorld();
  assert.equal((await w.send({ kind: 'resume', attempt: 'A-1', row: 'A1' })).status, 409);
  assert.deepEqual(w.lines(), []);
});

test('the kit run refuses controls', async () => {
  const res = await post('/api/runs/kit/control', NOTE, { origin: main.origin });
  assert.equal(res.status, 409);
  assert.match(res.json().error, /kit run/);
});

test('a control for a run that does not exist gives 404', async () => {
  const w = await controlWorld();
  const res = await request(w.srv, 'POST', '/api/runs/2026-12-08-0000-none/control', { body: NOTE, headers: { 'content-type': 'application/json', origin: w.srv.origin } });
  assert.equal(res.status, 404);
});

test('a valid note gives 202 and one line in requests.jsonl', async () => {
  const w = await controlWorld();
  const res = await w.send({ ...NOTE, who: 'someone else' });
  assert.equal(res.status, 202);
  const { id } = res.json();
  const lines = w.lines().map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].id, id);
  assert.equal(lines[0].who, 'local');
  assert.equal(lines[0].text, 'use the CLI');
});

test('the view shows a request as requested, then with its outcome', async () => {
  const w = await controlWorld();
  let v = await w.view();
  assert.deepEqual(v.controls.target, { attempt: 'A-1', row: 'A1', paused: false });
  assert.equal(v.controls.canControl, true);
  const { id } = (await w.send(NOTE)).json();
  v = await w.view();
  assert.deepEqual(v.controls.requests.map((r) => [r.id, r.kind, r.row, r.text, r.status]), [[id, 'note', 'A1', 'use the CLI', 'requested']]);
  appendFileSync(join(w.made.dir, 'control', 'applied.jsonl'), `${JSON.stringify({ id, outcome: 'refused', reason: 'the row is not open', at: 't' })}\n`);
  v = await w.view();
  assert.equal(v.controls.requests[0].status, 'refused');
  assert.equal(v.controls.requests[0].reason, 'the row is not open');
  assert.deepEqual(v.marks, []);
});

test('a paused run targets its paused attempt', async () => {
  const w = await controlWorld({ record: { state: 'paused', open: null, paused: { attempt: 'A-1', section: 'A', row: 'A1', session: null } } });
  const v = await w.view();
  assert.deepEqual(v.controls.target, { attempt: 'A-1', row: 'A1', paused: true });
  assert.equal((await w.send({ kind: 'resume', attempt: 'A-1', row: 'A1' })).status, 202);
});

test('the target leaves out a row that is not in the open attempt', async () => {
  // A-2 holds only A2, and START A1 is left over from A-1 with no END.
  const w = await controlWorld({ record: { open: { attempt: 'A-2', section: 'A', rows: ['A2'] } } });
  assert.equal((await w.view()).controls.target, null);
});

test('the target leaves out a skipped row before the next START', async () => {
  const w = await controlWorld();
  mkdirSync(join(w.made.dir, 'control'), { recursive: true, mode: 0o700 });
  appendFileSync(join(w.made.dir, 'control', 'marks.jsonl'), `${JSON.stringify({ row: 'A1', attempt: 'A-1', kind: 'skip', requestId: 'r1', at: 't' })}\n`);
  assert.equal((await w.view()).controls.target, null);
});

test('a paused record counts only while the run is paused', async () => {
  const w = await controlWorld({ record: { state: 'running', paused: { attempt: 'A-0', section: 'A', row: 'A1', session: null } } });
  assert.deepEqual((await w.view()).controls.target, { attempt: 'A-1', row: 'A1', paused: false });
});

test('a retry of the same row has no target until this attempt starts it', async () => {
  // A-1 started A1 and ended without END; A-2 retries A1 and has not started it yet.
  const from = Buffer.byteLength('2026-12-08T10:00:01 START A1\n');
  const w = await controlWorld({ record: { open: { attempt: 'A-2', section: 'A', rows: ['A1', 'A2'], progressFrom: from } } });
  assert.equal((await w.view()).controls.target, null);
  appendFileSync(join(w.made.dir, 'progress.log'), '2026-12-08T10:05:00 START A1\n');
  assert.deepEqual((await w.view()).controls.target, { attempt: 'A-2', row: 'A1', paused: false });
});

test('Stop has an aim before the first START, when no row is targeted', async () => {
  const w = await controlWorld({ record: { open: { attempt: 'A-2', section: 'A', rows: ['A1', 'A2'], progressFrom: Buffer.byteLength('2026-12-08T10:00:01 START A1\n') } } });
  const v = await w.view();
  assert.equal(v.controls.target, null);
  assert.deepEqual(v.controls.stop, { attempt: 'A-2', row: 'A1' });
  assert.equal((await w.send({ kind: 'stop', ...v.controls.stop })).status, 202);
});

test('Stop aims at the target row while one is open, and at the paused row while paused', async () => {
  let w = await controlWorld();
  assert.deepEqual((await w.view()).controls.stop, { attempt: 'A-1', row: 'A1' });
  w = await controlWorld({ record: { state: 'paused', open: null, paused: { attempt: 'A-1', section: 'A', row: 'A2', session: null } } });
  assert.deepEqual((await w.view()).controls.stop, { attempt: 'A-1', row: 'A2' });
});

test('the row events route refuses a bad row id with 400', async () => {
  const w = await controlWorld();
  assert.equal((await request(w.srv, 'GET', `/api/runs/${w.made.id}/rows/a1/events`)).status, 400);
  assert.equal((await request(w.srv, 'GET', `/api/runs/${w.made.id}/rows/A1/events?from=-1`)).status, 400);
  assert.equal((await request(w.srv, 'GET', `/api/runs/${w.made.id}/rows/A1/events?from=x`)).status, 400);
  const ok = await request(w.srv, 'GET', `/api/runs/${w.made.id}/rows/A1/events?from=0`);
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.json().events));
  assert.equal((await request(w.srv, 'GET', '/api/runs/kit/rows/A1/events')).status, 404);
});

test('compare refuses an unknown run id with 404', async () => {
  const w = await controlWorld();
  assert.equal((await request(w.srv, 'GET', '/api/compare?a=2026-12-08-0000-none&b=baseline')).status, 404);
  assert.equal((await request(w.srv, 'GET', `/api/compare?a=${w.made.id}&b=2026-12-08-0000-none`)).status, 404);
  assert.equal((await request(w.srv, 'GET', `/api/compare?a=${w.made.id}`)).status, 400);
  const ok = await request(w.srv, 'GET', `/api/compare?a=${w.made.id}&b=baseline`);
  assert.equal(ok.status, 200);
  assert.equal(ok.json().b.id, 'baseline');
  assert.equal(ok.json().total, 2);
  const self = await request(w.srv, 'GET', `/api/compare?a=${w.made.id}&b=${w.made.id}`);
  assert.deepEqual(self.json().rows, []);
});

// A run folder for compare: results for A1 and A2, optional marks, and optionally A2 worded differently in
// the run's own checklist copy, which takes A2 out of the baseline comparison.
async function compareWorld({ marks = [], reword = false, second = false } = {}) {
  const root = tmp();
  const runsRoot = join(root, 'runs');
  const operatorRoot = join(root, 'operator');
  const made = async (agent) => {
    const m = await fixtureRunFolder({ runsRoot, operatorRoot, agent, record: { state: 'finished', resumable: false, owner: null } });
    const results = join(m.dir, 'results.md');
    writeFileSync(results, readFileSync(results, 'utf8')
      .replace(/^\| A1 \|.*$/m, '| A1 | | PASS | CLI | ok |')
      .replace(/^\| A2 \|.*$/m, '| A2 | | PASS | CLI | ok |'));
    return m;
  };
  const a = await made('claude');
  if (reword) {
    const md = join(a.dir, 'checklist.md');
    writeFileSync(md, readFileSync(md, 'utf8').replace('| A2 | Do b. |', '| A2 | Do b twice. |'));
  }
  if (marks.length) {
    mkdirSync(join(a.dir, 'control'), { recursive: true, mode: 0o700 });
    writeFileSync(join(a.dir, 'control', 'marks.jsonl'), marks.map((m, i) => JSON.stringify({ attempt: 'A-1', requestId: `r${i}`, at: 't', ...m })).join('\n') + '\n');
  }
  const b = second ? await made('codex') : null;
  const srv = await start({ kitDir: fixture, runsRoot, operatorRoot, runAlive: () => false });
  const compare = async (other) => (await request(srv, 'GET', `/api/compare?a=${a.id}&b=${other}`)).json();
  return { a, b, compare };
}

test('the baseline pair counts only the rows with matching wording, on both sides', async () => {
  const w = await compareWorld({ reword: true });
  const c = await w.compare('baseline');
  assert.deepEqual(c.pair, { unattended: 1, baseline: 1, covers: 1, total: 2, cutoff: null });
  assert.equal(c.covers, 1);
  assert.equal(c.total, 2);
  assert.equal(c.a.scores.unattended, 2, 'the whole-run score stays apart');
});

test('against the baseline a skipped row with a late PASS keeps its penalty and is listed', async () => {
  const w = await compareWorld({ marks: [{ row: 'A2', kind: 'skip' }] });
  const c = await w.compare('baseline');
  assert.deepEqual(c.pair, { unattended: 0, baseline: 2, covers: 2, total: 2, cutoff: null });
  assert.deepEqual(c.rows.map((r) => r.id), ['A2']);
  assert.deepEqual(c.rows[0].a, { score: 'PASS', via: 'CLI', skipped: true, helped: false, counts: 'fail' });
});

test('between two runs a skipped row is a difference and outside the scored coverage', async () => {
  const w = await compareWorld({ marks: [{ row: 'A2', kind: 'skip' }], second: true });
  const c = await w.compare(w.b.id);
  assert.equal(c.pair, null);
  assert.equal(c.covers, 1);
  assert.deepEqual(c.rows.map((r) => r.id), ['A2']);
  assert.deepEqual(c.rows[0].a, { score: 'PASS', via: 'CLI', skipped: true, helped: false, counts: null });
  assert.deepEqual(c.rows[0].b, { score: 'PASS', via: 'CLI', skipped: false, helped: false, counts: null });
});

test('a note at the 2000-character limit is accepted in any script, and a body past the cap is refused', async () => {
  const w = await controlWorld();
  // 2000 CJK characters are 6000 bytes of UTF-8; 1000 emoji are 2000 UTF-16 units and 4000 bytes.
  assert.equal((await w.send({ ...NOTE, text: '字'.repeat(2000) })).status, 202);
  assert.equal((await w.send({ ...NOTE, text: '🙂'.repeat(1000) })).status, 202);
  assert.equal(w.lines().length, 2);
  const huge = await w.send({ ...NOTE, text: 'ok', pad: 'x'.repeat(20000) });
  assert.equal(huge.status, 400);
  assert.equal(huge.json().error, 'body too large');
  assert.equal(w.lines().length, 2);
});

// Stage 3: the operator's verdicts and pictures.
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32, 7)]);
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(32, 7)]);

// A POST with raw bytes, as the page sends a picture.
function rawPost(srv, path, bytes, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: srv.port, method: 'POST', path, headers: { host: `127.0.0.1:${srv.port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, bytes: buf, json: () => JSON.parse(buf.toString()) });
      });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? resolve({ status: 413, reset: true }) : reject(e)));
    req.end(bytes);
  });
}

// Every file under a folder, with its bytes' hash, so a test can say nothing changed.
function hashes(dir) {
  const out = {};
  const walk = (d, rel) => {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, n.name);
      if (n.isDirectory()) walk(p, `${rel}${n.name}/`);
      else out[`${rel}${n.name}`] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir, '');
  return out;
}

async function reviewWorld({ alive = false } = {}) {
  const root = tmp();
  const runsRoot = join(root, 'runs');
  const operatorRoot = join(root, 'operator');
  const kitDir = join(root, 'kit');
  cpSync(fixture, kitDir, { recursive: true, preserveTimestamps: true });
  const made = await fixtureRunFolder({ runsRoot, operatorRoot, record: { open: { attempt: 'A-1', section: 'A', rows: ['A1', 'A2'] } } });
  const stateDir = join(root, 'state');
  const srv = await start({ kitDir, runsRoot, operatorRoot, stateDir, runAlive: () => alive });
  const json = { 'content-type': 'application/json', origin: srv.origin };
  const view = async (id) => (await request(srv, 'GET', `/api/runs/${id}`)).json();
  // The page repeats the run identity it was shown; by default the one the view gives now.
  const runOf = async (id) => (await view(id)).reviewRun ?? 'none';
  const picture = async (id, row, bytes = PNG, type = 'image/png', origin = srv.origin, run) => rawPost(srv, `/api/runs/${id}/review/pictures?row=${row}&run=${encodeURIComponent(run ?? await runOf(id))}`, bytes, { 'content-type': type, ...(origin ? { origin } : {}) });
  const save = async (id, body, headers = json) => request(srv, 'POST', `/api/runs/${id}/review`, { body: typeof body === 'object' && body && !('run' in body) ? { ...body, run: await runOf(id) } : body, headers });
  return { srv, made, kitDir, stateDir, operatorRoot, picture, save, view, get: (p) => request(srv, 'GET', p) };
}

test('a verdict with a picture is saved for a run folder, shown in the view, and its picture served', async () => {
  const w = await reviewWorld();
  const up = await w.picture(w.made.id, 'A1');
  assert.equal(up.status, 201);
  const { name } = up.json();
  // Not served until a verdict names it.
  assert.equal((await w.get(`/api/runs/${w.made.id}/review/pictures/${name}`)).status, 404);
  const res = await w.save(w.made.id, { row: 'A1', verdict: 'FAIL', remark: 'the page was blank', pictures: [name], who: 'forged' });
  assert.equal(res.status, 201);
  assert.equal(res.json().who, 'local');
  const v = await w.view(w.made.id);
  assert.equal(v.rows.find((r) => r.id === 'A1').review.verdict, 'FAIL');
  assert.equal(v.forLater[0].remark, 'the page was blank');
  const pic = await w.get(`/api/runs/${w.made.id}/review/pictures/${name}`);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers['content-type'], 'image/png');
  assert.ok(existsSync(join(w.operatorRoot, w.made.id, 'review.jsonl')));
  assert.deepEqual(readdirSync(w.made.dir).filter((n) => n.startsWith('review')), []);
});

test('the kit run takes verdicts in the state folder and the kit folder stays byte-identical', async () => {
  const w = await reviewWorld();
  const before = hashes(w.kitDir);
  const { name } = (await w.picture('kit', 'A1')).json();
  assert.equal((await w.save('kit', { row: 'A1', verdict: 'BUG', remark: 'odd output', pictures: [name] })).status, 201);
  assert.equal((await w.view('kit')).rows.find((r) => r.id === 'A1').review.verdict, 'BUG');
  assert.deepEqual(hashes(w.kitDir), before);
  const folders = readdirSync(join(w.stateDir, 'reviews'));
  assert.equal(folders.length, 1);
  assert.match(folders[0], /^kit-[0-9a-f]{16}$/);
  assert.equal((await w.get(`/api/runs/kit/review/pictures/${name}`)).status, 200);
});

test('a new kit run does not show the reviews of the last one', async () => {
  const w = await reviewWorld();
  assert.equal((await w.save('kit', { row: 'A1', verdict: 'FAIL', remark: 'old run', pictures: [] })).status, 201);
  writeFileSync(join(w.kitDir, 'results.md'), readFileSync(join(w.kitDir, 'results.md'), 'utf8').replace('2026-12-08 12:16 EAT', '2026-12-09 09:00 EAT'));
  const v = await w.view('kit');
  assert.equal(v.rows.find((r) => r.id === 'A1').review, null);
  assert.deepEqual(v.forLater, []);
});

test('a kit run with no identity refuses verdicts with 409', async () => {
  const w = await reviewWorld();
  writeFileSync(join(w.kitDir, 'results.md'), readFileSync(join(w.kitDir, 'results.md'), 'utf8').replace('| Model (exact ID) | claude-sonnet-5-5 |', '| Model (exact ID) | |'));
  assert.equal((await w.save('kit', { row: 'A1', verdict: 'FAIL', remark: 'x', pictures: [] })).status, 409);
  assert.equal((await w.picture('kit', 'A1')).status, 409);
  assert.equal(existsSync(join(w.stateDir, 'reviews')), false);
});

test('a picture with the wrong origin, a wrong signature, an unknown row or over 10 MB is refused and nothing is written', async () => {
  const w = await reviewWorld();
  const id = w.made.id;
  assert.equal((await w.picture(id, 'A1', PNG, 'image/png', 'http://evil.example')).status, 403);
  assert.equal((await w.picture(id, 'A1', PNG, 'image/png', null)).status, 403);
  assert.equal((await w.picture(id, 'A1', JPEG, 'image/png')).status, 415);
  assert.equal((await w.picture(id, 'A1', PNG, 'image/gif')).status, 415);
  assert.equal((await w.picture(id, 'Z9', PNG)).status, 400);
  assert.equal((await w.picture(id, '..%2FA1', PNG)).status, 400);
  const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]);
  assert.equal((await w.picture(id, 'A1', big)).status, 413);
  assert.equal((await w.picture('2026-12-08-0000-none', 'A1', PNG)).status, 404);
  assert.equal(existsSync(join(w.operatorRoot, id, 'review')), false);
});

test('a bad verdict is refused with 400, the wrong origin with 403, and nothing is written', async () => {
  const w = await reviewWorld();
  const id = w.made.id;
  const ok = { row: 'A1', verdict: 'FAIL', remark: 'x', pictures: [] };
  assert.equal((await w.save(id, ok, { 'content-type': 'application/json', origin: 'http://evil.example' })).status, 403);
  assert.equal((await w.save(id, ok, { 'content-type': 'text/plain', origin: w.srv.origin })).status, 415);
  assert.equal((await w.save(id, '{not json')).status, 400);
  assert.equal((await w.save(id, { ...ok, verdict: 'MAYBE' })).status, 400);
  assert.equal((await w.save(id, { ...ok, remark: '' })).status, 400);
  assert.equal((await w.save(id, { ...ok, row: 'Z9' })).status, 400);
  assert.equal((await w.save(id, { ...ok, pictures: ['A1-0123456789abcdef.png'] })).status, 400);
  assert.equal(existsSync(join(w.operatorRoot, id, 'review.jsonl')), false);
});

// A wrong type is refused from the headers: the server does not wait for, or read, the upload.
test('a picture upload with a wrong type is refused before its body is read', async () => {
  const w = await reviewWorld();
  const run = encodeURIComponent((await w.view(w.made.id)).reviewRun);
  const status = await new Promise((resolve, reject) => {
    let timer = null;
    const req = http.request({
      host: '127.0.0.1', port: w.srv.port, method: 'POST', path: `/api/runs/${w.made.id}/review/pictures?row=A1&run=${run}`,
      headers: { host: `127.0.0.1:${w.srv.port}`, origin: w.srv.origin, 'content-type': 'text/plain', 'content-length': '5000000' },
    }, (res) => { clearTimeout(timer); res.resume(); resolve(res.statusCode); req.destroy(); });
    // The server closes the connection after its answer; only an error before the answer fails the test.
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    // Only the first bytes are sent; the rest never comes.
    req.write('x'.repeat(1000));
    timer = setTimeout(() => { req.destroy(); reject(new Error('no answer before the body ended')); }, 3000);
  });
  assert.equal(status, 415);
});

test('a 2000-character CJK remark with three pictures is accepted', async () => {
  const w = await reviewWorld();
  const id = w.made.id;
  const names = [];
  for (let i = 0; i < 3; i += 1) names.push((await w.picture(id, 'A2')).json().name);
  const res = await w.save(id, { row: 'A2', verdict: 'BUG', remark: '界'.repeat(2000), pictures: names });
  assert.equal(res.status, 201);
  const emoji = await w.save(id, { row: 'A2', verdict: 'BUG', remark: '😀'.repeat(1000), pictures: names });
  assert.equal(emoji.status, 201);
});

test('a picture name that escapes, or that no verdict names, gives 404', async () => {
  const w = await reviewWorld();
  const id = w.made.id;
  const { name } = (await w.picture(id, 'A1')).json();
  await w.save(id, { row: 'A1', verdict: 'FAIL', remark: 'x', pictures: [name] });
  const unnamed = (await w.picture(id, 'A1')).json().name;
  for (const bad of [unnamed, '..%2Freview.jsonl', `${name}%2F..`, 'review.jsonl', '%2E%2E']) {
    assert.equal((await w.get(`/api/runs/${id}/review/pictures/${bad}`)).status, 404, bad);
  }
});

test('a verdict while the runner runs leaves the run folder byte-identical', async () => {
  const w = await reviewWorld({ alive: true });
  const before = hashes(w.made.dir);
  const { name } = (await w.picture(w.made.id, 'A1')).json();
  assert.equal((await w.save(w.made.id, { row: 'A1', verdict: 'FAIL', remark: 'x', pictures: [name] })).status, 201);
  assert.deepEqual(hashes(w.made.dir), before);
});

test('an open stream sends the view again after a verdict', { timeout: 5000 }, async () => {
  const w = await reviewWorld();
  const events = [];
  let req;
  const second = new Promise((resolve, reject) => {
    req = http.request({ host: '127.0.0.1', port: w.srv.port, path: `/api/runs/${w.made.id}/stream`, headers: { host: `127.0.0.1:${w.srv.port}` } }, (res) => {
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (chunk.startsWith('event: run')) events.push(JSON.parse(chunk.split('data: ')[1]));
          if (events.length === 1 && events.length && !events.saved) {
            events.saved = true;
            w.save(w.made.id, { row: 'A1', verdict: 'FAIL', remark: 'seen live', pictures: [] });
          }
          if (events.length === 2) { req.destroy(); resolve(); }
        }
      });
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    req.end();
  });
  await second;
  assert.equal(events[0].forLater.length, 0);
  assert.equal(events[1].forLater[0].remark, 'seen live');
});

test('a verdict drafted on the old kit run is refused on the new one, and the new run keeps no review', async () => {
  const w = await reviewWorld();
  const old = (await w.view('kit')).reviewRun;
  assert.match(old, /^kit:[0-9a-f]{16}$/);
  writeFileSync(join(w.kitDir, 'results.md'), readFileSync(join(w.kitDir, 'results.md'), 'utf8').replace('2026-12-08 12:16 EAT', '2026-12-09 09:00 EAT'));
  const fresh = (await w.view('kit')).reviewRun;
  assert.notEqual(fresh, old);
  assert.equal((await w.save('kit', { row: 'A1', verdict: 'FAIL', remark: 'old draft', pictures: [], run: old })).status, 409);
  assert.equal((await w.picture('kit', 'A1', PNG, 'image/png', w.srv.origin, old)).status, 409);
  assert.equal(existsSync(join(w.stateDir, 'reviews', `kit-${fresh.slice(4)}`)), false);
  assert.deepEqual((await w.view('kit')).forLater, []);
  assert.equal((await w.save('kit', { row: 'A1', verdict: 'FAIL', remark: 'no run', pictures: [], run: undefined })).status, 409);
});

test('a run folder verdict must name its run', async () => {
  const w = await reviewWorld();
  assert.equal((await w.view(w.made.id)).reviewRun, `run:${w.made.id}`);
  assert.equal((await w.save(w.made.id, { row: 'A1', verdict: 'FAIL', remark: 'x', pictures: [], run: 'run:other' })).status, 409);
});

test('the start routes: the checklists list, and each POST only from the page origin with who asked', async () => {
  const calls = [];
  const starter = {
    list: () => [{ id: 'mini', name: 'Mini', agents: { claude: { model: 'm' } }, sections: [] }],
    preview: async (b) => { calls.push(['preview', b]); return { status: 200, body: { chosen: ['C1'], setup: [], blockers: [], removal: null } }; },
    remove: async (b) => { calls.push(['remove', b]); return { status: 409, body: { error: 'A run is starting.' } }; },
    start: async (b, by) => { calls.push(['start', b, by]); return { status: 201, body: { id: '2026-12-09-1000-claude' } }; },
  };
  const srv = await start({ kitDir: fixture, starter });
  const json = { 'content-type': 'application/json' };
  const send = (path, body, origin) => request(srv, 'POST', path, { body, headers: { ...json, ...(origin ? { origin } : {}) } });
  const list = await request(srv, 'GET', '/api/checklists');
  assert.deepEqual([list.status, list.json()], [200, starter.list()]);
  for (const path of ['/api/start/preview', '/api/start/remove', '/api/start']) {
    assert.equal((await send(path, {}, 'http://evil.example')).status, 403);
    assert.equal((await send(path, {})).status, 403);
  }
  assert.deepEqual(calls, []);
  const p = await send('/api/start/preview', { checklist: 'mini', rows: 'C1', install: 'clean' }, srv.origin);
  assert.deepEqual([p.status, p.json().chosen], [200, ['C1']]);
  const r = await send('/api/start/remove', { checklist: 'mini', token: 't' }, srv.origin);
  assert.deepEqual([r.status, r.json()], [409, { error: 'A run is starting.' }]);
  const s = await send('/api/start', { checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, srv.origin);
  assert.deepEqual([s.status, s.json()], [201, { id: '2026-12-09-1000-claude' }]);
  assert.deepEqual(calls.at(-1), ['start', { checklist: 'mini', agent: 'claude', rows: null, install: 'clean' }, 'local']);
  assert.equal((await send('/api/start', 'not json', srv.origin)).status, 400);
  assert.equal((await request(srv, 'POST', '/api/start', { body: '{}', headers: { origin: srv.origin, 'content-type': 'text/plain' } })).status, 415);
  const none = await start({ kitDir: fixture });
  assert.deepEqual((await request(none, 'GET', '/api/checklists')).json(), []);
  assert.equal((await request(none, 'POST', '/api/start', { body: {}, headers: { ...json, origin: none.origin } })).status, 404);
});
