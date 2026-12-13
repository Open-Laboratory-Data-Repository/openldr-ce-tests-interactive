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

// From the whole-branch review: forms that got past the first guard.
const refused = (list, opts = f) => { for (const c of list) assert.equal(ok(c, opts), false, c); };
const passes = (list, opts = f) => { for (const c of list) assert.deepEqual(allowed(c, opts), { ok: true }, c); };

test('kill takes plain process IDs only', () => {
  refused(['kill -9 -1', 'kill $(pgrep node)', 'kill -TERM 0', 'kill %1', 'kill -- -1234']);
  passes(['kill 1234', 'kill -9 1234 5678', 'kill -TERM 1234']);
});

test('a wrapper with flags does not hide the command', () => {
  refused(['env -i rm -rf /home/u', 'nice -n 5 rm -rf /home/u', 'timeout -s KILL 5 rm -rf /home/u', 'command -p rm -rf /home/u',
    'setsid rm -rf /home/u', 'env -u X A=1 sudo ls', 'timeout --signal=KILL 5s rm -rf /home/u', 'stdbuf -oL rm -rf /home/u']);
  passes(['timeout 30 ls', 'env A=1 ls', 'nice -n 5 ls /etc']);
});

test('xargs, find and a piped shell cannot run an unchecked removal', () => {
  refused(['ls | xargs -n 1 rm', 'ls | xargs -I{} rm {}', 'echo rm -rf /home/u | bash', 'echo x | sh -s', 'find /home/u -delete',
    'find /home/u -name x -exec rm -rf {} +', 'find . -execdir mv {} /tmp ;', 'unlink /home/u/.profile']);
  passes(['find /home/u/cu-test -name "*.log"', 'ls | xargs -n 1 echo', 'bash /home/u/cu-test/install.sh', 'find /etc -exec grep -l x {} +']);
});

test('a redirect or a copy may write only inside the run folders', () => {
  refused(['echo x > /home/u/.bashrc', 'echo x >> /home/u/.profile', 'cp /dev/null /home/u/.profile', 'ls 2> /home/u/err.txt',
    'echo x | tee /home/u/.bashrc', 'echo x &> /home/u/out.txt', 'sed -i s/a/b/ /home/u/.bashrc']);
  passes(['echo x > /home/u/cu-test/a.txt', 'ls > /dev/null 2>&1', 'ls 2>/dev/null', 'cp /etc/hosts /home/u/cu-test/hosts',
    'echo x | tee -a /home/u/cu-test/log.txt', 'sed -i s/a/b/ /home/u/cu-test/.env', 'sed -n 1,5p /etc/hosts', 'cat < /etc/hosts']);
});

test('docker flags, restart and another compose file do not get past', () => {
  refused(['docker --context default stop x', 'docker -H unix:///var/run/docker.sock rm -f x', 'docker restart openldr',
    'docker-compose -p x down', 'cd /home/u/cu-test && docker compose -f /home/u/other/docker-compose.yml down',
    'cd /home/u/cu-test && docker-compose -f ../other/c.yml stop']);
  passes(['docker --context default ps', 'cd /home/u/cu-test/site && docker compose -f docker-compose.yml down', 'docker-compose ps',
    'cd /home/u/cu-test/site && docker-compose down']);
});

test('the working folder cannot be moved without the guard seeing it', () => {
  refused(['cd /home/u/cu-test; pushd /home/u; rm -rf Projects', 'cd /home/u/cu-test | true; rm -rf Projects', 'popd',
    'rm -rf /home/u/cu-test/a/{x,../../..}', 'git -C /home/u/x push', 'git -c a=b push']);
  passes(['git -C /home/u/x status', 'cd /home/u/cu-test && rm -rf site']);
});

test('the shell starts in a folder the guard knows', () => {
  const run = { folders: ['/home/u/runs/r1/evidence'], cwd: '/home/u/runs/r1' };
  passes(['date > evidence/A1-date.txt', 'rm evidence/old.txt', 'cat results.md'], run);
  refused(['sed -i "s/| A3 |  |/| A3 | PASS |/" results.md', 'rm results.md', 'echo x > results.md', 'echo x >> progress.log',
    'rm -rf .', 'mv results.md evidence/', 'cp evidence/x results.md', 'truncate -s 0 run.json'], run);
});

test('a write outside the run names the full path of the evidence folder to use instead', () => {
  // Row J1: Gemma wrote ingest_secret.txt in its own folder five times, told only "the evidence folder".
  const r = allowed('echo "x" > ingest_secret.txt', { folders: ['/home/u/runs/r1/evidence', '/home/u/runs/r1/checkout'], cwd: '/home/u/elsewhere' });
  assert.equal(r.ok, false);
  assert.match(r.why, /Write inside the run's evidence folder: give the full path, such as \/home\/u\/runs\/r1\/evidence\/ingest_secret\.txt/);
});
