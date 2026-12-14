import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdirSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRunFolder, readRun, writeRun, fill, gitClone } from '../src/run-folder.mjs';
import { loadChecklistFolder } from '../src/checklist.mjs';
import { tmp, runFolderFixture } from './helpers.mjs';

const now = new Date(2026, 11, 8, 14, 0, 0);
const brief = 'Run {{RUN}} log {{LOG}} checkout {{CHECKOUT}} model {{MODEL}} admit {{ADMIT}} section {{SECTION}}\n';

function make({ run = {}, clone = () => 'abc123', at = now, roots, extra = {} } = {}) {
  const src = runFolderFixture({ run, brief });
  writeFileSync(join(src, 'SOURCE.md'), 'A copy at\ncommit `cc5160760`, taken with git show.\n');
  const folder = loadChecklistFolder(src);
  const r = roots ?? { runsRoot: join(tmp(), 'runs'), operatorRoot: join(tmp(), 'operator') };
  const calls = [];
  const made = createRunFolder({ folder, agent: 'claude', model: 'm', ...r, now: at, admitCommand: 'ti-admit', clone: (...a) => { calls.push(a); return clone(...a); }, ...extra });
  return { src, folder, made, calls, roots: r };
}

test('the run folder holds the stripped checklist and the operator folder the full one', () => {
  const { src, made } = make();
  const stripped = readFileSync(join(made.dir, 'checklist.md'), 'utf8');
  assert.doesNotMatch(stripped.split('\n').find((l) => l.startsWith('| ID')), /Claude/);
  assert.equal(readFileSync(join(made.operatorDir, 'checklist.md'), 'utf8'), readFileSync(join(src, 'checklist.md'), 'utf8'));
  assert.ok(statSync(join(made.dir, 'evidence')).isDirectory());
  assert.ok(existsSync(join(made.dir, 'results.md')));
  assert.deepEqual(JSON.parse(readFileSync(join(made.dir, 'settings.json'), 'utf8')), JSON.parse(readFileSync(join(src, 'settings.json'), 'utf8')));
  assert.equal(statSync(made.operatorDir).mode & 0o777, 0o700);
});

test('the brief names the run folder and the log, never ~/cli-run', () => {
  const { made } = make({ run: { checkout: { repo: '/x/repo', commit: 'cc5160760' } } });
  const text = readFileSync(join(made.dir, 'brief.md'), 'utf8');
  assert.equal(text, `Run ${made.dir} log ${join(made.dir, 'progress.log')} checkout ${join(made.dir, 'checkout')} model m admit ti-admit section {{SECTION}}\n`);
  assert.doesNotMatch(text, /cli-run/);
});

test('run.json records the agent, model, checklist source and clone commit', () => {
  const { made, calls } = make({ run: { checkout: { repo: '/x/repo', commit: 'cc5160760' } } });
  assert.deepEqual(calls, [['/x/repo', 'cc5160760', join(made.dir, 'checkout')]]);
  const run = readRun(made.dir);
  assert.deepEqual(run, {
    checklist: 'Fixture', checklistSource: 'cc5160760', agent: 'claude', model: 'm', scope: 'all',
    state: 'starting', startedAt: now.toISOString(), startedBy: 'local', checkoutCommit: 'abc123', preflight: null, sections: {}, open: null,
  });
});

test('a partial run records its scope and who started it', () => {
  const scope = { chosen: ['B2'], setup: ['A1', 'B1'], install: 'reuse' };
  const { made } = make({ extra: { scope, by: 'tailscale:x' } });
  const run = readRun(made.dir);
  assert.deepEqual(run.scope, scope);
  assert.equal(run.startedBy, 'tailscale:x');
});

test('a checklist with no checkout makes no clone', () => {
  const { made, calls } = make();
  assert.deepEqual(calls, []);
  assert.equal(readRun(made.dir).checkoutCommit, null);
  assert.equal(existsSync(join(made.dir, 'checkout')), false);
});

test('a local run whose model names a profile gets that profile in its settings copy', () => {
  // Bonsai on 2026-12-14: the same checklist runs with another engine. The run folder's copy is what the
  // engine start, the tester and ti resume all read, so the chosen profile is merged there.
  const local = {
    model: 'gemma', url: 'http://127.0.0.1:18431/v1/chat/completions', start: ['kasi', '{{MODEL_FILE}}'], modelFile: '/g.gguf', mmprojFile: '/p.gguf', stage: 'b',
    profiles: { 'bonsai-9b': { url: 'http://127.0.0.1:18432/v1/chat/completions', start: ['serve', '--model', '9b'], modelFile: '/b.gguf', mmprojFile: null, pictures: false } },
  };
  const src = runFolderFixture({ run: { agents: { local } }, brief });
  const folder = loadChecklistFolder(src);
  const r = { runsRoot: join(tmp(), 'runs'), operatorRoot: join(tmp(), 'operator') };
  const made = createRunFolder({ folder, agent: 'local', model: 'bonsai-9b', ...r, now, admitCommand: 'ti-admit', clone: () => 'abc' });
  const got = JSON.parse(readFileSync(join(made.dir, 'settings.json'), 'utf8')).run.agents.local;
  assert.equal(got.url, 'http://127.0.0.1:18432/v1/chat/completions');
  assert.deepEqual(got.start, ['serve', '--model', '9b']);
  assert.equal(got.modelFile, '/b.gguf');
  assert.equal(got.mmprojFile, null);
  assert.equal(got.pictures, false);
  assert.equal(got.model, 'bonsai-9b');
  assert.equal(got.stage, 'b');
  assert.equal(got.profiles, undefined);
  const plain = createRunFolder({ folder, agent: 'local', model: 'gemma', ...r, now: new Date(2026, 11, 8, 15, 0, 0), admitCommand: 'ti-admit', clone: () => 'abc' });
  assert.equal(JSON.parse(readFileSync(join(plain.dir, 'settings.json'), 'utf8')).run.agents.local.url, 'http://127.0.0.1:18431/v1/chat/completions');
});

test('a clash gets -2', () => {
  const first = make();
  assert.equal(first.made.id, '2026-12-08-1400-fixture-claude');
  const second = make({ roots: first.roots });
  assert.equal(second.made.id, '2026-12-08-1400-fixture-claude-2');
  const third = make({ roots: first.roots });
  assert.equal(third.made.id, '2026-12-08-1400-fixture-claude-3');
  assert.equal(third.made.operatorDir, join(first.roots.operatorRoot, third.made.id));
});

test('an agent the settings do not name is refused', () => {
  const src = runFolderFixture({ brief });
  const folder = loadChecklistFolder(src);
  assert.throws(() => createRunFolder({ folder, agent: 'codex', model: 'm', runsRoot: tmp(), operatorRoot: tmp(), now, clone: () => 'x' }), /codex is not an agent of this checklist/);
});

test('writeRun survives a crash mid-write', () => {
  const { made } = make();
  const before = readFileSync(join(made.dir, 'run.json'), 'utf8');
  mkdirSync(join(made.dir, 'run.json.tmp'));
  assert.throws(() => writeRun(made.dir, { state: 'running' }));
  assert.equal(readFileSync(join(made.dir, 'run.json'), 'utf8'), before);
});

test('writeRun merges the patch and returns the new run', () => {
  const { made } = make();
  const after = writeRun(made.dir, { state: 'running', open: { attempt: 'A-1', section: 'A', rows: ['A1'] } });
  assert.equal(after.state, 'running');
  assert.deepEqual(readRun(made.dir), after);
  assert.equal(after.agent, 'claude');
});

test('fill fills known placeholders and leaves unknown ones', () => {
  assert.equal(fill('{{A}} and {{B}} and {{A}}', { A: 'x' }), 'x and {{B}} and x');
  assert.equal(fill('{{A}}', { A: '$1 $& ok' }), '$1 $& ok');
});

test('gitClone pins a detached clone at the commit and returns it', () => {
  const repo = tmp();
  const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  writeFileSync(join(repo, 'f'), 'one');
  git('add', 'f'); git('commit', '--quiet', '-m', 'one');
  const first = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'f'), 'two');
  git('commit', '--quiet', '-am', 'two');
  const target = join(tmp(), 'checkout');
  assert.equal(gitClone(repo, first.slice(0, 9), target), first);
  assert.equal(readFileSync(join(target, 'f'), 'utf8'), 'one');
});

test('the run is made from the folder as it was loaded, even if the source changes after', () => {
  const src = runFolderFixture({ brief, prompt: 'Do {{ROWS_TO_DO}} in {{RUN}} as {{MODEL}}.\n' });
  writeFileSync(join(src, 'SOURCE.md'), 'commit `cc5160760`\n');
  const folder = loadChecklistFolder(src);
  const checklistThen = readFileSync(join(src, 'checklist.md'), 'utf8');
  const settingsThen = readFileSync(join(src, 'settings.json'), 'utf8');
  writeFileSync(join(src, 'checklist.md'), checklistThen.replace(/\| Claude \|/g, '| Claude | Later |'));
  writeFileSync(join(src, 'settings.json'), settingsThen.replace('"Fixture"', '"Changed"'));
  writeFileSync(join(src, 'SOURCE.md'), 'commit `deadbeef0`\n');
  writeFileSync(join(src, 'section-prompt.md'), 'Changed.\n');
  const made = createRunFolder({ folder, agent: 'claude', model: 'm', runsRoot: join(tmp(), 'runs'), operatorRoot: join(tmp(), 'op'), now, admitCommand: 'a', clone: () => 'x' });
  assert.equal(readFileSync(join(made.operatorDir, 'checklist.md'), 'utf8'), checklistThen);
  assert.equal(readFileSync(join(made.dir, 'settings.json'), 'utf8'), settingsThen);
  assert.equal(readRun(made.dir).checklistSource, 'cc5160760');
  assert.equal(readFileSync(join(made.dir, 'section-prompt.md'), 'utf8'), `Do {{ROWS_TO_DO}} in ${made.dir} as m.\n`);
});

// The clone can take minutes. Until the folder is whole, run.json says preparing, with the process that makes
// it, so a setup killed halfway shows as failed rather than as a folder with no run.json.
test('run.json says preparing, with its owner and not resumable, while the checkout is cloned', () => {
  const owner = { pid: 4242, bootId: 'b', start: 7 };
  let seen = null;
  const { made } = make({
    run: { checkout: { repo: '/x/repo', commit: 'cc5160760' } },
    clone: (repo, commit, target) => { seen = readRun(dirname(target)); return 'abc123'; },
    extra: { owner },
  });
  assert.deepEqual([seen.state, seen.owner, seen.resumable], ['preparing', owner, false]);
  assert.equal(readRun(made.dir).state, 'starting');
});

test('an operator root inside the runs root, or around it, is refused before anything is made', () => {
  const root = join(tmp(), 'runs');
  const folder = loadChecklistFolder(runFolderFixture({ brief }));
  const go = (runsRoot, operatorRoot) => createRunFolder({ folder, agent: 'claude', model: 'm', runsRoot, operatorRoot, now, clone: () => 'x' });
  assert.throws(() => go(root, join(root, 'operator')), /operator folder may not overlap the runs folder/);
  assert.equal(existsSync(root), false);
  const outer = tmp();
  assert.throws(() => go(join(outer, 'runs'), outer), /operator folder may not overlap the runs folder/);
});

test('a clone that fails leaves run.json failed with the reason, not starting', () => {
  const runsRoot = join(tmp(), 'runs');
  const folder = loadChecklistFolder(runFolderFixture({ brief, run: { checkout: { repo: '/x/repo', commit: 'cc5160760' } } }));
  assert.throws(() => createRunFolder({ folder, agent: 'claude', model: 'm', runsRoot, operatorRoot: join(tmp(), 'op'), now, clone: () => { throw new Error('fatal: no such repo'); } }), /no such repo/);
  const [id] = readdirSync(runsRoot);
  const run = readRun(join(runsRoot, id));
  assert.equal(run.state, 'failed');
  assert.match(run.failure, /startup failed: fatal: no such repo/);
});

test('the expected clicks go to the operator folder, never to the agent\'s copy of the settings', () => {
  const src = runFolderFixture({ brief, settings: { clicks: { A1: ['Save as dataset'] } } });
  const folder = loadChecklistFolder(src);
  const made = createRunFolder({ folder, agent: 'claude', model: 'm', runsRoot: join(tmp(), 'runs'), operatorRoot: join(tmp(), 'operator'), now, admitCommand: 'ti-admit', clone: () => 'abc123' });
  const agentCopy = readFileSync(join(made.dir, 'settings.json'), 'utf8');
  assert.doesNotMatch(agentCopy, /Save as dataset|clicks/);
  assert.deepEqual(JSON.parse(readFileSync(join(made.operatorDir, 'clicks.json'), 'utf8')), { A1: ['Save as dataset'] });
});
