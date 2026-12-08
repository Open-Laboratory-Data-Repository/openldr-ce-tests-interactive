import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { kitBusy, environmentInTheWay, localStamp, portTaken, parsePorts } from '../src/preflight.mjs';
import { tmp, fakeProc } from './helpers.mjs';

const now = new Date(2026, 11, 8, 14, 0, 0);
const idleProc = () => fakeProc(['bash\0-l']);
const head = '## Where a run is\n\n| | Value |\n|---|---|\n| Stopped at (if stopped) | STOP |\n\n## A. X\n\n| ID | Dec 4 Claude | CLI run | Via | Note |\n|--|--|--|--|--|\n';

const kitChecklist = '## A. X\n\n| ID | Step | Pass when | Needs | Dec 4 Claude |\n|--|--|--|--|--|\n| A1 | s | p | | PASS |\n| A2 | s | p | | PASS |\n';

function kitWith({ log, logAge = 0, results, stopped = '', checklist = kitChecklist } = {}) {
  const dir = tmp();
  if (checklist !== null) writeFileSync(join(dir, 'checklist.md'), checklist);
  if (log !== undefined) {
    writeFileSync(join(dir, 'claude-cli.log'), log);
    const old = new Date(now.getTime() - logAge);
    utimesSync(join(dir, 'claude-cli.log'), old, old);
  }
  if (results !== undefined) writeFileSync(join(dir, 'results.md'), head.replace('STOP', stopped || ' ') + results);
  return dir;
}

test('a kit runner process makes the kit busy', () => {
  const proc = fakeProc(['bash\0/x/docs/testing/cli-run/run-all.sh']);
  assert.match(kitBusy({ kitDir: kitWith(), procRoot: proc, now }), /kit runner process is alive/);
});

test('a progress log line in the last 30 minutes makes the kit busy', () => {
  const dir = kitWith({ log: `${localStamp(new Date(now.getTime() - 10 * 60000))} START C4\n`, logAge: 40 * 60000 });
  assert.match(kitBusy({ kitDir: dir, procRoot: idleProc(), now }), /progress log moved in the last 30 minutes/);
});

test('a progress log written to in the last 30 minutes makes the kit busy, whatever its lines say', () => {
  const dir = kitWith({ log: '2026-12-01T10:00:00 START C4\n', logAge: 5 * 60000 });
  assert.match(kitBusy({ kitDir: dir, procRoot: idleProc(), now }), /progress log moved/);
});

test('unscored rows and no Stopped at make the kit busy', () => {
  const dir = kitWith({ results: '| A1 | | PASS | CLI | x |\n| A2 | | | | |\n' });
  assert.match(kitBusy({ kitDir: dir, procRoot: idleProc(), now }), /unscored rows and no Stopped at/);
});

test('an empty kit folder is idle', () => {
  assert.equal(kitBusy({ kitDir: kitWith(), procRoot: idleProc(), now }), null);
  assert.equal(kitBusy({ kitDir: join(tmp(), 'none'), procRoot: idleProc(), now }), null);
});

test('a finished kit run is idle', () => {
  const old = `${localStamp(new Date(now.getTime() - 120 * 60000))} END A2 PASS\n`;
  const stopped = kitWith({ log: old, logAge: 120 * 60000, results: '| A1 | | PASS | CLI | x |\n| A2 | | | | |\n', stopped: 'preflight: x' });
  assert.equal(kitBusy({ kitDir: stopped, procRoot: idleProc(), now }), null);
  const done = kitWith({ log: old, logAge: 120 * 60000, results: '| A1 | | PASS | CLI | x |\n| A2 | | FAIL: y | CLI | z |\n' });
  assert.equal(kitBusy({ kitDir: done, procRoot: idleProc(), now }), null);
});

const env = {
  lock: { folders: ['~/cu-test', '~/cu-runs'], ports: [8081, 3100] },
  absent: { paths: ['~/cu-test', '~/.config/autostart/openldr-desktop.desktop'], containersFrom: ['~/cu-test'] },
};
const deps = (over = {}) => ({ exists: () => false, portTaken: async () => false, containersUnder: async () => [], ...over });

test('each obstacle gets one line', async () => {
  const lines = await environmentInTheWay(env, deps({
    exists: (p) => p.endsWith('cu-test'),
    portTaken: async (p) => p === 8081,
    containersUnder: async () => ['site-db-1'],
  }));
  assert.deepEqual(lines, ['~/cu-test exists', 'port 8081 is taken', 'container site-db-1 belongs to an install under ~/cu-test']);
});

test('an existing ~/cu-runs with old evidence and an existing autostart folder do not block a clean start', async () => {
  const lines = await environmentInTheWay(env, deps({ exists: (p) => p.endsWith('cu-runs') || p.endsWith('autostart') }));
  assert.deepEqual(lines, []);
});

test('the app\'s autostart file left in that folder does block it', async () => {
  const lines = await environmentInTheWay(env, deps({ exists: (p) => p.endsWith('openldr-desktop.desktop') }));
  assert.deepEqual(lines, ['~/.config/autostart/openldr-desktop.desktop exists']);
});

test('containers that cannot be listed are an obstacle, not a pass', async () => {
  const lines = await environmentInTheWay(env, deps({ containersUnder: async () => { throw new Error('docker: not found'); } }));
  assert.deepEqual(lines, ['containers could not be listed: docker: not found']);
});

test('the smoke environment has none', async () => {
  assert.deepEqual(await environmentInTheWay(undefined, deps({ exists: () => true, portTaken: async () => true })), []);
});

test('localStamp writes local time the way date +%Y-%m-%dT%H:%M:%S does', () => {
  assert.equal(localStamp(new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02T03:04:05');
});

test('portTaken sees a listener and not a closed port', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const { port } = server.address();
  assert.equal(await portTaken(port), true);
  await new Promise((r) => server.close(r));
  assert.equal(await portTaken(port), false);
});

test('results with no Stopped at and no readable checklist snapshot make the kit busy', () => {
  const dir = kitWith({ results: '| A1 | | PASS | CLI | x |\n| A2 | | PASS | CLI | x |\n', checklist: null });
  assert.match(kitBusy({ kitDir: dir, procRoot: idleProc(), now }), /checklist/);
});

test('truncated or malformed results with no Stopped at make the kit busy', () => {
  const cut = kitWith({ results: '| A1 | | PASS | CLI | x |\n' });
  assert.match(kitBusy({ kitDir: cut, procRoot: idleProc(), now }), /results are not whole: A2: no line/);
  const odd = kitWith({ results: '| A1 | | PASS | CLI | x |\n| A2 | | MAYBE | CLI | x |\n' });
  assert.match(kitBusy({ kitDir: odd, procRoot: idleProc(), now }), /A2: unknown score/);
});

const tcp = (host, port) => ({ host, port, proto: 'tcp' });
const reuse = (over = {}) => deps({ exists: () => true, dockerTarget: async () => 'unix:///run/docker.sock', publishedPortsUnder: async () => [tcp('0.0.0.0', 8081), tcp('::', 8081)], ...over });
// A fake port probe that records which loopback hosts it was asked about.
const probe = (busy, asked = []) => async (p, o = {}) => { asked.push([p, o.hosts ?? ['127.0.0.1', '::1']]); return busy.includes(p); };

test('reuse: the install and its own published ports are not obstacles', async () => {
  const asked = [];
  const lines = await environmentInTheWay(env, { install: 'reuse', ...reuse({ portTaken: probe([8081], asked), containersUnder: async () => ['site-db-1'] }) });
  assert.deepEqual(lines, []);
  assert.deepEqual(asked, [[3100, ['127.0.0.1', '::1']]]);
});

test('reuse: a lock port that answers and no container of the install publishes is taken', async () => {
  const lines = await environmentInTheWay(env, { install: 'reuse', ...reuse({ portTaken: probe([3100]) }) });
  assert.deepEqual(lines, ['port 3100 is taken']);
});

test('reuse: a UDP or non-loopback mapping does not cover the port', async () => {
  for (const m of [{ host: '0.0.0.0', port: 8081, proto: 'udp' }, tcp('192.0.2.3', 8081)]) {
    const lines = await environmentInTheWay(env, { install: 'reuse', ...reuse({ publishedPortsUnder: async () => [m], portTaken: probe([8081]) }) });
    assert.deepEqual(lines, ['port 8081 is taken']);
  }
});

test('reuse: a mapping on IPv4 only still probes IPv6, and the reverse', async () => {
  const asked = [];
  await environmentInTheWay(env, { install: 'reuse', ...reuse({ publishedPortsUnder: async () => [tcp('127.0.0.1', 8081)], portTaken: probe([], asked) }) });
  assert.deepEqual(asked[0], [8081, ['::1']]);
  const asked6 = [];
  await environmentInTheWay(env, { install: 'reuse', ...reuse({ publishedPortsUnder: async () => [tcp('::1', 8081)], portTaken: probe([], asked6) }) });
  assert.deepEqual(asked6[0], [8081, ['127.0.0.1']]);
});

// The desktop app is never removed by the tool, so under clean it stands in the way until the operator removes it.
test('clean: a manual path that exists is in the way, named once, with what to do', async () => {
  const withApp = { ...env, absent: { ...env.absent, paths: [...env.absent.paths, '~/.local/share/openldr-desktop'] }, manual: ['~/.local/share/openldr-desktop', '~/.local/bin/openldr-standalone'] };
  const lines = await environmentInTheWay(withApp, deps({ exists: (p) => p.endsWith('/share/openldr-desktop') || p.endsWith('/bin/openldr-standalone') }));
  assert.deepEqual(lines, [
    '~/.local/share/openldr-desktop is the desktop app: remove it yourself, then check again',
    '~/.local/bin/openldr-standalone is the desktop app: remove it yourself, then check again',
  ]);
  assert.deepEqual(await environmentInTheWay(withApp, { install: 'reuse', ...reuse({ portTaken: probe([]) }) }), []);
});

// A mapping only says the install owns a local port when docker itself is on this computer.
test('reuse: a remote docker connection, or one not found, exempts no port', async () => {
  for (const dockerTarget of [async () => 'tcp://10.0.0.5:2376', async () => { throw new Error('context "x" does not exist'); }]) {
    const listed = [];
    const lines = await environmentInTheWay(env, { install: 'reuse', ...reuse({ dockerTarget, portTaken: probe([8081]), publishedPortsUnder: async (d) => { listed.push(d); return [tcp('0.0.0.0', 8081), tcp('::', 8081)]; } }) });
    assert.deepEqual(lines, ['port 8081 is taken']);
    assert.deepEqual(listed, []);
  }
});

test('reuse: the port listing runs on the pinned local connection only', async () => {
  const envs = [];
  const old = process.env.DOCKER_CONTEXT;
  process.env.DOCKER_CONTEXT = 'elsewhere';
  try {
    await environmentInTheWay(env, { install: 'reuse', ...reuse({ portTaken: probe([]), publishedPortsUnder: async (d, e) => { envs.push(e); return []; } }) });
  } finally { if (old === undefined) delete process.env.DOCKER_CONTEXT; else process.env.DOCKER_CONTEXT = old; }
  assert.equal(envs.length, 1);
  assert.equal(envs[0].DOCKER_HOST, 'unix:///run/docker.sock');
  assert.equal('DOCKER_CONTEXT' in envs[0], false);
});

test('reuse: with no install there is nothing to reuse', async () => {
  const lines = await environmentInTheWay(env, { install: 'reuse', ...reuse({ exists: () => false }) });
  assert.deepEqual(lines, ['nothing to reuse: ~/cu-test does not exist']);
});

test('reuse: ports that cannot be listed are an obstacle', async () => {
  const lines = await environmentInTheWay(env, { install: 'reuse', ...reuse({ portTaken: probe([8081]), publishedPortsUnder: async () => { throw new Error('docker: not found'); } }) });
  assert.deepEqual(lines, ['containers could not be listed: docker: not found', 'port 8081 is taken']);
});

test('parsePorts reads the published mappings of a docker ps Ports column', () => {
  assert.deepEqual(parsePorts('0.0.0.0:8082->80/tcp, [::]:8082->80/tcp, :::8083->80/tcp, 5432/tcp, 127.0.0.1:3100-3101->3100-3101/udp'), [
    tcp('0.0.0.0', 8082), tcp('::', 8082), tcp('::', 8083),
    { host: '127.0.0.1', port: 3100, proto: 'udp' }, { host: '127.0.0.1', port: 3101, proto: 'udp' },
  ]);
  assert.deepEqual(parsePorts(''), []);
});
