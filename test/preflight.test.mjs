import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { kitBusy, environmentInTheWay, localStamp, portTaken } from '../src/preflight.mjs';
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
