import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, readdirSync, statSync, utimesSync, chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { prepareHome, agentEnv } from '../src/agent-home.mjs';
import { tmp } from './helpers.mjs';

function operator() {
  const dir = tmp();
  writeFileSync(join(dir, '.credentials.json'), '{"fake":"sign-in"}');
  chmodSync(join(dir, '.credentials.json'), 0o644);
  writeFileSync(join(dir, 'CLAUDE.md'), 'operator rules\n');
  writeFileSync(join(dir, 'settings.json'), '{"hooks":{}}');
  return dir;
}

test('the home is 0700 and the sign-in copy 0600', () => {
  const src = operator();
  const root = join(tmp(), 'agent-home');
  const { dir, env } = prepareHome('claude', { root, source: join(src, '.credentials.json') });
  assert.equal(dir, join(root, 'claude'));
  assert.deepEqual(env, { CLAUDE_CONFIG_DIR: dir });
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, '.credentials.json')).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(dir, '.credentials.json'), 'utf8'), '{"fake":"sign-in"}');
});

test('nothing but the sign-in is copied', () => {
  const src = operator();
  const { dir } = prepareHome('claude', { root: tmp(), source: join(src, '.credentials.json') });
  assert.deepEqual(readdirSync(dir), ['.credentials.json']);
});

test('the codex home holds auth.json and sets CODEX_HOME', () => {
  const src = tmp();
  writeFileSync(join(src, 'auth.json'), '{"fake":"codex"}');
  const { dir, env } = prepareHome('codex', { root: tmp(), source: join(src, 'auth.json') });
  assert.deepEqual(readdirSync(dir), ['auth.json']);
  assert.deepEqual(env, { CODEX_HOME: dir });
});

test('the sign-in is copied again only when the source is newer', () => {
  const src = operator();
  const file = join(src, '.credentials.json');
  const root = tmp();
  const { dir } = prepareHome('claude', { root, source: file });
  const copy = join(dir, '.credentials.json');
  writeFileSync(copy, '{"refreshed":"by the agent"}');
  const old = new Date(Date.now() - 3600000);
  utimesSync(file, old, old);
  prepareHome('claude', { root, source: file });
  assert.equal(readFileSync(copy, 'utf8'), '{"refreshed":"by the agent"}');
  writeFileSync(file, '{"fake":"newer"}');
  const later = new Date(Date.now() + 60000);
  utimesSync(file, later, later);
  prepareHome('claude', { root, source: file });
  assert.equal(readFileSync(copy, 'utf8'), '{"fake":"newer"}');
  assert.equal(statSync(copy).mode & 0o777, 0o600);
});

test('a missing sign-in and an unknown agent are refused', () => {
  assert.throws(() => prepareHome('claude', { root: tmp(), source: join(tmp(), 'none.json') }), /sign-in .* is missing/);
  assert.throws(() => prepareHome('gemini', { root: tmp() }), /gemini is not an agent/);
});

test('an agent home that is the sign-in folder, or holds it, is refused', () => {
  const src = join(tmp(), 'claude');
  mkdirSync(src);
  writeFileSync(join(src, '.credentials.json'), '{"fake":"x"}');
  assert.throws(() => prepareHome('claude', { root: dirname(src), source: join(src, '.credentials.json') }), /may not overlap the sign-in folder/);
  assert.throws(() => prepareHome('claude', { root: join(src, 'inner'), source: join(src, '.credentials.json') }), /may not overlap the sign-in folder/);
});

test('a sign-in copy that is a link is refused', () => {
  const src = operator();
  const root = tmp();
  mkdirSync(join(root, 'claude'), { mode: 0o700 });
  symlinkSync(join(src, '.credentials.json'), join(root, 'claude', '.credentials.json'));
  assert.throws(() => prepareHome('claude', { root, source: join(src, '.credentials.json') }), /is a link/);
});

test('a copy that fails leaves no temp file', () => {
  const src = tmp();
  mkdirSync(join(src, '.credentials.json'));
  const root = tmp();
  assert.throws(() => prepareHome('claude', { root, source: join(src, '.credentials.json') }));
  assert.deepEqual(readdirSync(join(root, 'claude')), []);
});

test('agentEnv keeps only plain variables and sets the agent home and its loading controls', () => {
  const base = { PATH: '/bin', HOME: '/home/u', LANG: 'C', LC_ALL: 'C', ANTHROPIC_API_KEY: 'k', OPENAI_API_KEY: 'k', CLAUDE_FOO: '1', CODEX_HOME: '/x', NODE_OPTIONS: '--require x', DISPLAY: ':0' };
  assert.deepEqual(agentEnv('claude', { home: '/h/claude', base }), { PATH: '/bin', HOME: '/home/u', LANG: 'C', LC_ALL: 'C', CLAUDE_CONFIG_DIR: '/h/claude', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' });
  assert.deepEqual(agentEnv('codex', { home: '/h/codex', base }), { PATH: '/bin', HOME: '/home/u', LANG: 'C', LC_ALL: 'C', CODEX_HOME: '/h/codex' });
  assert.equal(agentEnv('claude', { home: '/h', base, extra: { DISPLAY: ':99', TI_RUN: '/r' } }).DISPLAY, ':99');
  assert.throws(() => agentEnv('claude', { home: '/h', base, extra: { OPENAI_API_KEY: 'x' } }), /OPENAI_API_KEY is not allowed/);
  assert.throws(() => agentEnv('claude', { home: '/h', base, extra: { CLAUDE_CODE_SIMPLE: '1' } }), /CLAUDE_CODE_SIMPLE is not allowed/);
});

test('the local tester gets a private folder and no sign-in', () => {
  const root = tmp();
  const { dir, env } = prepareHome('local', { root });
  assert.equal(dir, join(root, 'local'));
  assert.deepEqual(env, {});
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('the local tester environment holds the run variables and no config folder of another agent', () => {
  const env = agentEnv('local', { home: '/h/local', base: { PATH: '/usr/bin', SECRET_KEY: 'x' }, extra: { TI_RUN: '/r', TI_ATTEMPT: 'A-1', TI_LOCAL: '/r/local-A.json' } });
  assert.deepEqual(env, { PATH: '/usr/bin', TI_RUN: '/r', TI_ATTEMPT: 'A-1', TI_LOCAL: '/r/local-A.json' });
  assert.throws(() => agentEnv('gemini', { home: '/h' }), /not an agent/);
});
