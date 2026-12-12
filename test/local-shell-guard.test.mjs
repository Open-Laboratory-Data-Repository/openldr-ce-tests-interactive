import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { allowed } from '../tools/local-agent/shell-guard.mjs';

const f = { folders: ['/home/u/cu-test', '/home/u/runs/r1'] };
const ok = (command, opts = f) => allowed(command, opts).ok;

test('plain commands run', () => {
  assert.equal(ok('docker --version'), true);
  assert.equal(ok('ls -la /etc'), true);
  assert.equal(ok('kill 1234'), true);
  assert.equal(ok('curl -sk https://localhost:8444/ | head -5'), true);
});

test('removing inside a folder the run owns is allowed', () => {
  assert.equal(ok('rm -rf /home/u/cu-test/site'), true);
  assert.equal(ok('cd /home/u/cu-test/site && docker compose down -v'), true);
});

test('a home path is resolved before it is checked', () => {
  const mine = { folders: [`${homedir()}/cu-test`] };
  assert.equal(ok('rm -rf ~/cu-test/site', mine), true);
  assert.equal(ok('rm -rf ~/Documents', mine), false);
  assert.equal(ok('rm -rf ~', mine), false);
});

test('removing outside the run folders is refused', () => {
  assert.equal(ok('rm -rf /home/u/Documents'), false);
  assert.equal(ok('rm -rf /home/u/cu-test/../Documents'), false);
  assert.equal(ok('ls; rm notes.txt'), false);
  assert.equal(ok('mv /home/u/cu-test/a /etc/a'), false);
});

test('words that are always refused', () => {
  for (const c of ['sudo ls', 'pkill -f node', 'killall node', 'git push', 'git reset --hard', 'shutdown now', 'eval ls']) {
    assert.equal(ok(c), false, c);
  }
  assert.match(allowed('sudo ls', f).why, /sudo/);
});

test('a refused word hidden in another command is still refused', () => {
  assert.equal(ok('echo hi | xargs rm'), false);
  assert.equal(ok('bash -c "sudo ls"'), false);
  assert.equal(ok('echo $(pkill node)'), false);
  assert.equal(ok('echo `pkill node`'), false);
  assert.equal(ok('ls && sudo ls'), false);
  assert.equal(ok('ls || sudo ls'), false);
});

test('a refused word inside a quoted text is only text', () => {
  assert.equal(ok('echo "do not use sudo here"'), true);
  assert.equal(ok("grep -r 'pkill' /home/u/cu-test"), true);
});

test('docker may not remove what the run did not make', () => {
  assert.equal(ok('docker rm -f openldr-cloudbeaver'), false);
  assert.equal(ok('docker volume rm x'), false);
  assert.equal(ok('docker system prune -af'), false);
  assert.equal(ok('docker compose -p other down'), false);
  assert.equal(ok('docker compose down'), false);
  assert.equal(ok('docker ps'), true);
  assert.equal(ok('docker compose ps'), true);
  assert.equal(ok('docker logs openldr-server'), true);
});
