import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync, mkdirSync, existsSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startMcp } from '../tools/local-agent/mcp.mjs';
import { createJournal } from '../tools/local-agent/journal.mjs';
import { toolDefs, runTool, trimPage } from '../tools/local-agent/tools.mjs';
import { tmp } from './helpers.mjs';

const fakeMcp = fileURLToPath(new URL('./fixtures/fake-mcp.mjs', import.meta.url));
const fake = (env = {}) => startMcp({ command: process.execPath, args: [fakeMcp], env });

function context(extra = {}) {
  const dir = tmp();
  return { servers: {}, folders: [dir], guides: [], journal: createJournal(join(dir, 'notes.txt')), cwd: dir, rowId: 'A1', state: {}, ...extra };
}
const names = (defs) => defs.map((d) => d.function.name);

test('the journal keeps facts between uses and returns the newest lines', () => {
  const file = join(tmp(), 'notes.txt');
  const j = createJournal(file);
  assert.equal(j.text(), '(none yet)');
  j.add('the admin password is\nhunter2');
  for (let i = 0; i < 5; i += 1) j.add(`fact ${i}`);
  assert.equal(createJournal(file).text(3), 'fact 2\nfact 3\nfact 4');
  assert.match(createJournal(file).text(), /^the admin password is hunter2\n/);
});

test('with no servers the model gets the shell, the guides, notes and finish', () => {
  assert.deepEqual(names(toolDefs({ stage: 'a', servers: {} })), ['shell', 'read_guide', 'remember', 'finish']);
});

test('the browser and OpenLDR tools appear only with their servers', () => {
  const all = names(toolDefs({ stage: 'a', servers: { 'cu-browser': {}, 'openldr-site': {} } }));
  for (const n of ['open_page', 'click', 'type_text', 'press_key', 'select', 'look', 'openldr_search', 'openldr_describe', 'openldr_run']) assert.ok(all.includes(n), n);
  const one = toolDefs({ stage: 'a', servers: { 'openldr-site': {} } });
  assert.equal(names(one).includes('open_page'), false);
  assert.equal('install' in one.find((d) => d.function.name === 'openldr_run').function.parameters.properties, false);
  const two = toolDefs({ stage: 'a', servers: { 'openldr-site': {}, 'openldr-central': {} } });
  assert.deepEqual(two.find((d) => d.function.name === 'openldr_run').function.parameters.properties.install.enum, ['openldr-site', 'openldr-central']);
});

test('finish offers the four scores', () => {
  const finish = toolDefs({ stage: 'a', servers: {} }).find((d) => d.function.name === 'finish');
  assert.deepEqual(finish.function.parameters.properties.score.enum, ['PASS', 'FAIL', 'BUG', 'NEEDS-STAGE-B']);
});

test('a shell command runs in the run folder and reports its exit code', async () => {
  const ctx = context();
  const r = await runTool({ name: 'shell', args: { command: 'pwd; exit 3' } }, ctx);
  assert.match(r.text, new RegExp(ctx.cwd));
  assert.match(r.text, /\[exit code 3\]/);
  assert.equal(r.exitCode, 3);
  assert.equal(r.error, true);
  assert.equal(r.via, 'shell');
  assert.equal(r.refused, false);
});

test('a refused shell command runs nothing', async () => {
  const ctx = context();
  const marker = join(ctx.cwd, 'made');
  const r = await runTool({ name: 'shell', args: { command: `sudo touch ${marker}` } }, ctx);
  assert.equal(r.refused, true);
  assert.match(r.text, /Not run/);
  assert.equal(existsSync(marker), false);
});

test('a long shell output is cut for the model and kept whole for the evidence', async () => {
  const r = await runTool({ name: 'shell', args: { command: 'head -c 100000 /dev/zero | tr "\\0" x; echo END' } }, context());
  assert.ok(r.text.length < 3600, String(r.text.length));
  assert.match(r.text, /characters cut/);
  assert.match(r.text, /END/);
  assert.ok(r.full.length > 100000);
});

test('a shell command that runs too long is stopped', async () => {
  const r = await runTool({ name: 'shell', args: { command: 'sleep 30' } }, context({ shellSecs: 0.2 }));
  assert.match(r.text, /stopped after/);
  assert.equal(r.error, true);
});

test('a command through the openldr launcher counts as CLI', async () => {
  const ctx = context();
  writeFileSync(join(ctx.cwd, 'openldr'), '#!/bin/sh\necho users\n', { mode: 0o755 });
  const r = await runTool({ name: 'shell', args: { command: './openldr users list' } }, ctx);
  assert.equal(r.via, 'CLI');
  assert.match(r.text, /users/);
});

test('a temporary password the CLI prints is kept in the notes', async (t) => {
  // Row C2: C1 made tech1 and the CLI printed its temporary password. The notes did not hold it, so
  // Gemma signed in as tech1 with root's password and the row failed.
  const site = await fake({ FAKE_MCP_TEMP_PW: '1' });
  t.after(() => site.close());
  const c = context({ servers: { 'openldr-site': site }, rowId: 'C1' });
  await runTool({ name: 'openldr_run', args: { path: 'user create', args: ['--username', 'tech1'] } }, c);
  assert.match(c.journal.text(), /row C1 made the account "tech1" with the temporary password "tmp-pass-1"/);
  const d = context({ rowId: 'C1' });
  await runTool({ name: 'shell', args: { command: "printf 'created tech9 (x)\\ntemporary password: tmp-9\\n'" } }, d);
  assert.match(d.journal.text(), /the account "tech9" with the temporary password "tmp-9"/);
});

test('an OpenLDR tool reaches the install server', async (t) => {
  const site = await fake();
  t.after(() => site.close());
  const r = await runTool({ name: 'openldr_run', args: { path: 'users list', args: ['--json'] } }, context({ servers: { 'openldr-site': site } }));
  assert.equal(r.text, 'ran users list ["--json"]');
  assert.equal(r.via, 'MCP');
  assert.equal(r.server, 'openldr-site');
  assert.equal(r.tool, 'run_command');
  assert.deepEqual(r.toolArgs, { path: 'users list', args: ['--json'] });
});

test('with two installs the model must say which one', async (t) => {
  const site = await fake();
  t.after(() => site.close());
  const servers = { 'openldr-site': site, 'openldr-central': site };
  const none = await runTool({ name: 'openldr_search', args: { query: 'users' } }, context({ servers }));
  assert.equal(none.error, true);
  assert.match(none.text, /openldr-site.*openldr-central/);
  const one = await runTool({ name: 'openldr_search', args: { query: 'users', install: 'openldr-central' } }, context({ servers }));
  assert.equal(one.server, 'openldr-central');
  assert.deepEqual(one.toolArgs, { query: 'users' });
});

test('a browser action returns the page after it, and marks the row for the click log', async (t) => {
  const browser = await fake();
  t.after(() => browser.close());
  const ctx = context({ servers: { 'cu-browser': browser } });
  const r = await runTool({ name: 'open_page', args: { url: 'https://localhost:8444/studio/' } }, ctx);
  assert.equal(r.via, 'browser');
  assert.equal(r.server, 'cu-browser');
  assert.equal(r.tool, 'browser_navigate');
  assert.match(r.text, /Page URL: https:\/\/localhost:8444\/studio\//);
  assert.match(r.text, /textbox "Username" \[ref=e2\]/);
  assert.match(r.text, /browser_snapshot \{"filename":"A1-start\.md"\}[\s\S]*browser_navigate/);
  assert.equal(ctx.state.startPage, r.text);
  const again = await runTool({ name: 'look', args: {} }, ctx);
  assert.equal((again.text.match(/A1-start\.md/g) ?? []).length, 1);
});

test('an ended OpenLDR sign-in: the tester reconnects, and if it is still ended says how to sign in', async (t) => {
  // Row C1: B1 changed the password, every openldr_run said "Restart your AI app", and Gemma could not.
  const dir = tmp();
  const ended = join(dir, 'ended');
  writeFileSync(ended, '');
  const site = await startMcp({ command: process.execPath, args: [fakeMcp], env: { FAKE_MCP_STALE_FILE: ended } });
  t.after(() => site.close());
  const c = context({ servers: { 'openldr-site': site }, openldrPaths: { 'openldr-site': '/x/site/openldr' } });
  const first = await runTool({ name: 'openldr_run', args: { path: 'user list' } }, c);
  assert.equal(first.error, true);
  assert.match(first.text, /The OpenLDR sign-in on this computer has ended, for example because a password changed\. Sign in again in the shell: printf '%s\\n' 'THE-PASSWORD' \| \/x\/site\/openldr login --username THE-ACCOUNT --password-stdin \. Then call openldr_run again\./);
  // The sign-in is made again (here, the file goes). The server still holds the old one; the tester
  // starts it again and sends the call once more.
  rmSync(ended);
  const again = await runTool({ name: 'openldr_run', args: { path: 'user list' } }, c);
  assert.equal(again.error, false);
  assert.match(again.text, /^The tester reconnected the OpenLDR tools to use the new sign-in\.\nran user list/);
});

test('after a row changed the password, a later row typing the one from before is not sent', async (t) => {
  // Rows D1 to D7: the notes held the old password many times and the kept new one once. Gemma typed
  // the old one, and the account locked.
  const browser = await fake({ FAKE_MCP_NEWPW: '1' });
  t.after(() => browser.close());
  const b1 = context({ servers: { 'cu-browser': browser }, rowId: 'B1' });
  await runTool({ name: 'look', args: {} }, b1);
  await runTool({ name: 'type_text', args: { ref: 'p0', text: 'pw-one' } }, b1);
  await runTool({ name: 'type_text', args: { ref: 'p1', text: 'pw-two' } }, b1);
  assert.match(b1.journal.text(), /its password from before \("pw-one"\) no longer works\./);
  // B1 itself checks that the old one is refused, so there it is sent.
  const own = await runTool({ name: 'type_text', args: { ref: 'e3', text: 'pw-one' } }, b1);
  assert.match(own.text, /^Done: typed into textbox "Password"/);
  const d1 = { ...b1, rowId: 'D1', state: {} };
  await runTool({ name: 'look', args: {} }, d1);
  const old = await runTool({ name: 'type_text', args: { ref: 'e3', text: 'pw-one' } }, d1);
  assert.match(old.text, /^Not typed: "pw-one" is the password from before row B1 changed it\. The account now uses "pw-two"\. Type that instead\./);
  assert.equal((old.text.match(/browser_type \{"target":"e3","text":"pw-one"\}/g) ?? []).length, 1);
  const ok = await runTool({ name: 'type_text', args: { ref: 'e3', text: 'pw-two' } }, d1);
  assert.match(ok.text, /^Done: typed into textbox "Password"/);
});

test('a password used only on another install is not typed where a row changed the password', async (t) => {
  // Rows T1, Y1 and U2: R0 signed in to Central on 8445. Later rows typed Central's password into the
  // Site's Studio on 8444, where B1 had changed root's password, and the account locked.
  const browser = await fake({ FAKE_MCP_NEWPW: '1' });
  t.after(() => browser.close());
  const b1 = context({ servers: { 'cu-browser': browser }, rowId: 'B1' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:8444/studio/' } }, b1);
  await runTool({ name: 'type_text', args: { ref: 'p0', text: 'pw-one' } }, b1);
  await runTool({ name: 'type_text', args: { ref: 'p1', text: 'pw-two' } }, b1);
  assert.match(b1.journal.text(), /typed the new password "pw-two" into textbox "New password" on https:\/\/localhost:8444\./);
  const r0 = { ...b1, rowId: 'R0', state: {} };
  await runTool({ name: 'open_page', args: { url: 'https://localhost:8445/' } }, r0);
  const central = await runTool({ name: 'type_text', args: { ref: 'e3', text: 'central-pw' } }, r0);
  assert.match(central.text, /^Done: typed into textbox "Password"/);
  for (let i = 0; i < 50; i += 1) b1.journal.add(`later fact ${i}`);
  const t1 = { ...b1, rowId: 'T1', state: {} };
  await runTool({ name: 'open_page', args: { url: 'https://localhost:8444/studio/' } }, t1);
  const wrong = await runTool({ name: 'type_text', args: { ref: 'e3', text: 'central-pw' } }, t1);
  assert.match(wrong.text, /^Not typed: "central-pw" is a password used on https:\/\/localhost:8445, a different install\. On https:\/\/localhost:8444 the account row B1 changed uses "pw-two"\./);
  assert.equal((wrong.text.match(/browser_type \{"target":"e3","text":"central-pw"\}/g) ?? []).length, 1);
  // A password no row used elsewhere, such as another account's, is sent.
  const other = await runTool({ name: 'type_text', args: { ref: 'e3', text: 'tech-pw' } }, t1);
  assert.match(other.text, /^Done: typed into textbox "Password"/);
  // On Central itself its own password is still sent.
  const back = { ...b1, rowId: 'X2', state: {} };
  await runTool({ name: 'open_page', args: { url: 'https://localhost:8445/' } }, back);
  const own = await runTool({ name: 'type_text', args: { ref: 'e3', text: 'central-pw' } }, back);
  assert.match(own.text, /^Done: typed into textbox "Password"/);
});

test('typing the text a box already holds is not sent, and the result names the next empty box', async (t) => {
  // Row A4 on 2026-12-14: Gemma typed "root" into Username 70 times, with Password empty below it.
  const browser = await fake({ FAKE_MCP_FILLS: '1' });
  t.after(() => browser.close());
  const ctx = context({ servers: { 'cu-browser': browser } });
  await runTool({ name: 'look', args: {} }, ctx);
  const first = await runTool({ name: 'type_text', args: { ref: 'e2', text: 'root' } }, ctx);
  assert.match(first.text, /^Done: typed into textbox "Username"/);
  const again = await runTool({ name: 'type_text', args: { ref: 'e2', text: 'root' } }, ctx);
  assert.match(again.text, /^Already done: textbox "Username" already holds "root"\. Do not type it again\. The next empty box is textbox "Password" \[ref=e3\]\./);
  assert.equal((again.text.match(/browser_type \{"target":"e2","text":"root"\}/g) ?? []).length, 1);
  // Different text into the same box is still sent.
  const other = await runTool({ name: 'type_text', args: { ref: 'e2', text: 'admin' } }, ctx);
  assert.match(other.text, /^Done: typed into textbox "Username"/);
});

test('a kept note stays in the notes after newer lines push the others out', () => {
  // Rows B5 and B6: the password changed in B1 had to be remembered for the rest of the run.
  const j = createJournal(join(tmp(), 'notes.txt'));
  j.add('old fact');
  j.add('the password changed', { keep: true });
  for (let i = 0; i < 5; i += 1) j.add(`fact ${i}`);
  assert.equal(j.text(3), 'Kept: the password changed\nfact 2\nfact 3\nfact 4');
});

test('typing a new password writes a kept note that the account now uses it', async (t) => {
  // Rows B5 and B6: B1 saved a new admin password, then Gemma signed in with the one given at the
  // start, failed, and locked the account.
  const browser = await fake({ FAKE_MCP_NEWPW: '1' });
  t.after(() => browser.close());
  const ctx = context({ servers: { 'cu-browser': browser }, rowId: 'B1' });
  await runTool({ name: 'look', args: {} }, ctx);
  await runTool({ name: 'type_text', args: { ref: 'p1', text: 'pw-two' } }, ctx);
  for (let i = 0; i < 50; i += 1) ctx.journal.add(`later fact ${i}`);
  assert.match(ctx.journal.text(), /^Kept: row B1 typed the new password "pw-two" into textbox "New password"\. Once it was saved, the account that was signed in uses "pw-two", and its password from before no longer works\./);
});

test('typing passes the ref as target and writes what was typed to the journal', async (t) => {
  const browser = await fake();
  t.after(() => browser.close());
  const ctx = context({ servers: { 'cu-browser': browser } });
  await runTool({ name: 'look', args: {} }, ctx);
  const r = await runTool({ name: 'type_text', args: { ref: 'e2', text: 'admin', submit: true } }, ctx);
  assert.match(r.text, /browser_type \{"target":"e2","text":"admin","submit":true\}/);
  assert.match(ctx.journal.text(), /typed "admin" into textbox "Username"/);
  const c = await runTool({ name: 'click', args: { ref: 'e4' } }, ctx);
  assert.match(c.text, /browser_click \{"target":"e4"\}/);
});

test('a tool whose server is not there says so', async () => {
  const r = await runTool({ name: 'open_page', args: { url: 'https://x' } }, context());
  assert.equal(r.error, true);
  assert.match(r.text, /no browser/i);
});

test('a guide placeholder is said to be a command the web page fills in, in read_guide and the shell', async () => {
  // Row A2 with Bonsai 27B: the raw guide held {{install:run}}, and the model spent 60 steps looking for
  // where it was defined instead of running the command the row gives.
  const ctx = context();
  const docs = join(ctx.cwd, 'docs');
  mkdirSync(docs, { recursive: true });
  writeFileSync(join(docs, 'install.md'), '# Install\n\n## Run the installer\n\n{{install:run}}\n');
  ctx.guides = [docs];
  const said = /\{\{install:run\}\} \(the web page puts a command here for the reader's system; the step you are doing gives the command, so use that\)/;
  const g = await runTool({ name: 'read_guide', args: { name: 'install.md' } }, ctx);
  assert.match(g.text, said);
  const s = await runTool({ name: 'shell', args: { command: `grep -n install: ${join(docs, 'install.md')}` } }, ctx);
  assert.match(s.text, said);
});

test('read_guide lists, reads and searches the guides', async () => {
  const ctx = context();
  const docs = join(ctx.cwd, 'docs');
  mkdirSync(join(docs, 'en'), { recursive: true });
  writeFileSync(join(docs, 'en', 'install.md'), '# Install\n\nRun the installer.\n\n## Ports\n\nThe site listens on a port you choose.\n\n## Other\n\nNothing here.\n');
  writeFileSync(join(docs, 'en', 'users.md'), '# Users\n\nAdd a user from the Users page.\n');
  ctx.guides = [docs];
  const list = await runTool({ name: 'read_guide', args: {} }, ctx);
  assert.match(list.text, /en\/install\.md/);
  assert.match(list.text, /en\/users\.md/);
  const whole = await runTool({ name: 'read_guide', args: { name: 'en/users.md' } }, ctx);
  assert.match(whole.text, /Add a user from the Users page/);
  const found = await runTool({ name: 'read_guide', args: { name: 'install.md', find: 'port' } }, ctx);
  assert.match(found.text, /## Ports\n\nThe site listens on a port you choose\./);
  assert.doesNotMatch(found.text, /Nothing here/);
  const across = await runTool({ name: 'read_guide', args: { find: 'user' } }, ctx);
  assert.match(across.text, /en\/users\.md/);
  assert.doesNotMatch(across.text, /Run the installer/);
  const missing = await runTool({ name: 'read_guide', args: { name: 'nope.md' } }, ctx);
  assert.equal(missing.error, true);
  assert.equal(list.via, '');
});

test('remember writes the journal', async () => {
  const ctx = context();
  const r = await runTool({ name: 'remember', args: { fact: 'the site is on port 8444' } }, ctx);
  assert.equal(r.error, false);
  assert.equal(ctx.journal.text(), 'the site is on port 8444');
  assert.equal(readFileSync(join(ctx.cwd, 'notes.txt'), 'utf8'), 'the site is on port 8444\n');
});

test('a result past the cap is cut, with the cut named', async (t) => {
  const site = await fake();
  t.after(() => site.close());
  const r = await runTool({ name: 'openldr_run', args: { path: 'x' } }, context({ servers: { 'openldr-site': site }, cap: 5 }));
  assert.ok(r.text.startsWith('ran x'));
  assert.match(r.text, /characters cut/);
  assert.equal(r.full, 'ran x []');
});

test('an unknown tool or a missing argument is an error text, not a throw', async () => {
  assert.equal((await runTool({ name: 'fly', args: {} }, context())).error, true);
  const r = await runTool({ name: 'shell', args: {} }, context());
  assert.equal(r.error, true);
  assert.match(r.text, /command/);
});

test('the shell cannot change the scores or the log of its own run', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'results.md'), '| A3 |  |\n');
  mkdirSync(join(dir, 'evidence'));
  const ctx = { servers: {}, folders: [join(dir, 'evidence')], guides: [], journal: createJournal(join(dir, 'notes.txt')), cwd: dir, rowId: 'A1', state: {} };
  const bad = await runTool({ name: 'shell', args: { command: "sed -i 's/| A3 |  |/| A3 | PASS |/' results.md" } }, ctx);
  assert.equal(bad.refused, true);
  assert.equal(readFileSync(join(dir, 'results.md'), 'utf8'), '| A3 |  |\n');
  const ok = await runTool({ name: 'shell', args: { command: 'echo hi > evidence/A1-x.txt && cat evidence/A1-x.txt' } }, ctx);
  assert.equal(ok.refused, false);
  assert.match(ok.text, /^hi\n/);
});

test('a bare program name that an install also has, but that would start another program, is refused', async () => {
  const c = context();
  const install = join(c.folders[0], 'site');
  mkdirSync(install);
  writeFileSync(join(install, 'mytool'), '#!/bin/sh\necho own "$@"\n', { mode: 0o755 });
  const other = tmp();
  writeFileSync(join(other, 'mytool'), '#!/bin/sh\necho other\n', { mode: 0o755 });
  c.path = `${other}:${process.env.PATH}`;

  for (const command of ['mytool go', 'echo secret | mytool go', 'cd /tmp && FOO=1 mytool go']) {
    const r = await runTool({ name: 'shell', args: { command } }, c);
    assert.equal(r.refused, true, command);
    assert.ok(r.text.includes(join(install, 'mytool')), r.text);
    assert.ok(r.text.includes(join(other, 'mytool')), r.text);
    assert.doesNotMatch(r.text, /other\n/);
  }
  const full = await runTool({ name: 'shell', args: { command: `${join(install, 'mytool')} go` } }, c);
  assert.match(full.text, /^own go/);
  // A name no install has is not this tool's business, and neither is a word that is not the program.
  const plain = await runTool({ name: 'shell', args: { command: 'echo mytool' } }, c);
  assert.match(plain.text, /^mytool/);
  // When the name on the path is the install's own, it runs.
  c.path = `${install}:${process.env.PATH}`;
  const own = await runTool({ name: 'shell', args: { command: 'mytool go' } }, c);
  assert.match(own.text, /^own go/);
});

const def = (defs, name) => defs.find((d) => d.function.name === name).function;

test('stage a keeps its tool list; stage b adds the picture and the second browser', () => {
  const servers = { 'cu-browser': {}, 'cu-browser-2': {} };
  const a = toolDefs({ servers });
  assert.deepEqual(names(a), ['shell', 'open_page', 'click', 'type_text', 'press_key', 'select', 'look', 'read_guide', 'remember', 'finish']);
  assert.equal(def(a, 'click').parameters.properties.browser, undefined);
  assert.deepEqual(def(a, 'finish').parameters.properties.score.enum, ['PASS', 'FAIL', 'BUG', 'NEEDS-STAGE-B']);

  const b = toolDefs({ servers, stage: 'b' });
  assert.ok(names(b).includes('see_page'));
  for (const name of ['open_page', 'click', 'type_text', 'press_key', 'select', 'look', 'see_page']) {
    assert.deepEqual(def(b, name).parameters.properties.browser.enum, ['1', '2'], name);
    assert.equal(def(b, name).parameters.required.includes('browser'), false, name);
  }
  assert.deepEqual(def(b, 'finish').parameters.properties.score.enum, ['PASS', 'FAIL', 'BUG']);
  assert.doesNotMatch(JSON.stringify(def(b, 'finish')), /STAGE-B/);

  const one = toolDefs({ servers: { 'cu-browser': {} }, stage: 'b' });
  assert.equal(def(one, 'click').parameters.properties.browser, undefined);
  assert.ok(names(one).includes('see_page'));
});

test('see_page returns a picture of the page, fitted for the engine, and keeps the file', async (t) => {
  const m = await fake();
  t.after(() => m.close());
  const c = context({ servers: { 'cu-browser': m }, stage: 'b' });
  c.evidenceDir = c.folders[0];
  const r = await runTool({ name: 'see_page', args: {} }, c);
  assert.equal(r.error, false);
  assert.equal(r.via, 'browser');
  assert.match(r.text, /^A picture of the page follows\./);
  assert.deepEqual([r.picture.width, r.picture.height], [48, 48]);
  const bytes = Buffer.from(r.picture.url.slice(r.picture.url.indexOf('base64,') + 7), 'base64');
  assert.deepEqual([bytes.length, bytes[0], bytes[1], bytes[2]], [48 * 48 * 3, 200, 30, 30]);
  assert.ok(existsSync(join(c.evidenceDir, 'A1-page-1.png')));
  assert.match(r.full, /A1-page-1\.png/);
  await runTool({ name: 'see_page', args: {} }, c);
  assert.ok(existsSync(join(c.evidenceDir, 'A1-page-2.png')));
});

test('see_page is not a tool in stage a', async (t) => {
  const m = await fake();
  t.after(() => m.close());
  const r = await runTool({ name: 'see_page', args: {} }, context({ servers: { 'cu-browser': m } }));
  assert.equal(r.error, true);
  assert.equal(r.picture, undefined);
});

test('a picture that cannot be read is an error text, not a throw', async (t) => {
  const m = await startMcp({ command: process.execPath, args: [fakeMcp], env: { FAKE_MCP_BAD_PICTURE: '1' } });
  t.after(() => m.close());
  const r = await runTool({ name: 'see_page', args: {} }, context({ servers: { 'cu-browser': m }, stage: 'b' }));
  assert.equal(r.error, true);
  assert.match(r.text, /The picture could not be read/);
  assert.match(r.text, /look/);
  assert.equal(r.picture, undefined);
});

test('the browser argument sends a page tool to the second browser, with its own start mark', async (t) => {
  const one = await fake();
  const two = await fake();
  t.after(() => Promise.all([one.close(), two.close()]));
  const c = context({ servers: { 'cu-browser': one, 'cu-browser-2': two }, stage: 'b' });
  const opened = await runTool({ name: 'open_page', args: { url: 'https://localhost:1/second', browser: '2' } }, c);
  assert.equal(opened.server, 'cu-browser-2');
  const first = await runTool({ name: 'look', args: {} }, c);
  const second = await runTool({ name: 'look', args: { browser: '2' } }, c);
  assert.match(first.text, /about:blank/);
  assert.match(second.text, /localhost:1\/second/);
  assert.match(first.text, /A1-start\.md/);
  // The same marker name in both: the click log reads only <row>-start.md, and each browser has its own folder.
  assert.match(second.text, /browser_snapshot \{"filename":"A1-start\.md"\}/);
  assert.doesNotMatch(second.text, /start-2/);
  const third = await runTool({ name: 'look', args: { browser: '3' } }, c);
  assert.equal(third.error, true);
  assert.match(third.text, /"1" or "2"/);
  // In stage a there is one browser.
  const a = await runTool({ name: 'look', args: { browser: '2' } }, context({ servers: { 'cu-browser': one, 'cu-browser-2': two } }));
  assert.equal(a.error, true);
});

test('upload gives the page files from the checkout or the evidence folder, and no others', async (t) => {
  const m = await fake();
  t.after(() => m.close());
  const c = context({ servers: { 'cu-browser': m }, stage: 'b' });
  c.checkout = join(c.folders[0], 'checkout');
  c.evidenceDir = join(c.folders[0], 'evidence');
  mkdirSync(join(c.checkout, 'fixtures'), { recursive: true });
  mkdirSync(c.evidenceDir);
  writeFileSync(join(c.checkout, 'fixtures', 'data.csv'), 'a,b\n');
  writeFileSync(join(c.evidenceDir, 'made.txt'), 'x');
  const outside = join(tmp(), 'secret.txt');
  writeFileSync(outside, 'secret');
  symlinkSync(outside, join(c.checkout, 'link.txt'));

  assert.ok(toolDefs({ servers: c.servers, stage: 'b' }).some((d) => d.function.name === 'upload'));
  assert.equal(toolDefs({ servers: c.servers }).some((d) => d.function.name === 'upload'), false);

  const rel = await runTool({ name: 'upload', args: { paths: ['fixtures/data.csv'] } }, c);
  assert.equal(rel.error, false, rel.text);
  assert.ok(rel.text.includes(`browser_file_upload {"paths":["${join(c.checkout, 'fixtures', 'data.csv')}"]}`), rel.text);
  const abs = await runTool({ name: 'upload', args: { paths: [join(c.evidenceDir, 'made.txt')] } }, c);
  assert.equal(abs.error, false, abs.text);

  for (const path of [outside, '/etc/passwd', '~/.ssh/id_rsa', join(c.checkout, '..', 'evidence', '..', '..', 'x'), 'fixtures/none.csv', 'link.txt']) {
    const r = await runTool({ name: 'upload', args: { paths: [path] } }, c);
    assert.equal(r.error, true, path);
    assert.match(r.text, /A file to upload must be in the checkout .* or in the evidence folder/, path);
  }
  const none = await runTool({ name: 'upload', args: { paths: [] } }, c);
  assert.match(none.text, /upload needs "paths"/);
  const page = await runTool({ name: 'look', args: {} }, c);
  assert.equal(page.text.split('browser_file_upload').length - 1, 2, 'only the two allowed uploads reached the browser');
});

const PAGE = (tree) => ['### Page', '- Page URL: https://localhost:8444/studio/x', '- Page Title: T', '### Snapshot', '```yaml', ...tree, '```', '### Events', '- none'].join('\n');

test('with a dialog open, only the dialog is shown to the model', () => {
  const page = PAGE([
    '- generic [ref=e1]:',
    '  - generic [aria-hidden]:',
    '    - navigation:',
    '      - link "Dashboard"',
    '  - dialog "Map facility" [ref=e40]:',
    '    - heading "Map facility" [level=2] [ref=e41]',
    '    - combobox "Facility" [ref=e42]',
    '    - button "Save" [ref=e43] [cursor=pointer]',
    '  - region "Notifications"',
  ]);
  const out = trimPage(page);
  assert.match(out, /- Page URL: https:\/\/localhost:8444\/studio\/x/);
  assert.match(out, /A dialog is open\. Only the dialog is shown:/);
  assert.match(out, /^- dialog "Map facility" \[ref=e40\]:\n  - heading "Map facility" \[level=2\] \[ref=e41\]\n  - combobox "Facility" \[ref=e42\]\n  - button "Save" \[ref=e43\] \[cursor=pointer\]$/m);
  assert.doesNotMatch(out, /Dashboard|Notifications/);
  assert.match(out, /### Events/);
});

test('with no dialog, the page is whole but for what is hidden from a reader', () => {
  const page = PAGE([
    '- generic [ref=e1]:',
    '  - generic [aria-hidden]:',
    '    - img',
    '    - generic: decoration',
    '  - button "Go" [ref=e2]',
    '- generic [aria-hidden]: one line',
    '- link "Home" [ref=e3]',
  ]);
  const out = trimPage(page);
  assert.equal(out, PAGE(['- generic [ref=e1]:', '  - button "Go" [ref=e2]', '- link "Home" [ref=e3]']));
  assert.equal(trimPage('no snapshot here'), 'no snapshot here');
  const plain = PAGE(['- button "Go" [ref=e2]']);
  assert.equal(trimPage(plain), plain);
});

test('an empty dialog does not hide the page', () => {
  const page = PAGE(['- button "Go" [ref=e2]', '- dialog [ref=e9]']);
  assert.equal(trimPage(page), page);
});

test('a browser tool shows the model the trimmed page and keeps the whole one for the evidence', async (t) => {
  const m = await startMcp({ command: process.execPath, args: [fakeMcp], env: { FAKE_MCP_DIALOG: '1' } });
  t.after(() => m.close());
  const c = context({ servers: { 'cu-browser': m } });
  const r = await runTool({ name: 'look', args: {} }, c);
  assert.match(r.text, /Only the dialog is shown/);
  assert.doesNotMatch(r.text, /Username/);
  assert.match(r.full, /Username/);
  assert.match(r.text, /\[ref=d2\]/);
});

function fakeScreen() {
  const calls = [];
  const ok = (name) => async (...args) => { calls.push([name, ...args]); return { text: `${name} done`, error: false }; };
  return {
    calls,
    look: async () => { calls.push(['look']); return { text: 'The screen is 96 x 48.', error: false, picture: { width: 48, height: 48, url: 'data:image/x-rgb;w=48;h=48;base64,AAAA' }, file: '/x/shot.png' }; },
    clickText: ok('clickText'), clickAt: ok('clickAt'), type: ok('type'), key: ok('key'), start: ok('start'), run: ok('run'), stop: ok('stop'),
  };
}
const SCREEN_TOOLS = ['screen_start', 'screen_run', 'screen_look', 'screen_click_text', 'screen_click_at', 'screen_type', 'screen_key', 'screen_stop'];

test('the screen tools are offered only in stage b, and only when the run has a screen', () => {
  const has = (defs) => SCREEN_TOOLS.filter((n) => names(defs).includes(n));
  assert.deepEqual(has(toolDefs({ servers: {}, stage: 'b', screen: true })), SCREEN_TOOLS);
  assert.deepEqual(has(toolDefs({ servers: {}, stage: 'b' })), []);
  assert.deepEqual(has(toolDefs({ servers: {}, stage: 'a', screen: true })), []);
});

test('each screen tool reaches the screen with its arguments', async () => {
  const screen = fakeScreen();
  const c = context({ stage: 'b', screen });
  const look = await runTool({ name: 'screen_look', args: {} }, c);
  assert.equal(look.via, 'vscreen');
  assert.equal(look.picture.width, 48);
  assert.match(look.full, /\/x\/shot\.png/);
  await runTool({ name: 'screen_click_text', args: { text: 'Sign in', button: 'right' } }, c);
  await runTool({ name: 'screen_click_at', args: { x: 5, y: 6 } }, c);
  await runTool({ name: 'screen_click_at', args: { x: '7', y: '8', button: 'double' } }, c);
  await runTool({ name: 'screen_type', args: { text: 'hello' } }, c);
  await runTool({ name: 'screen_key', args: { key: 'Return' } }, c);
  await runTool({ name: 'screen_run', args: { command: 'app --x' } }, c);
  await runTool({ name: 'screen_start', args: {} }, c);
  const stop = await runTool({ name: 'screen_stop', args: {} }, c);
  assert.equal(stop.text, 'stop done');
  assert.deepEqual(screen.calls, [['look'], ['clickText', 'Sign in', { button: 'right' }], ['clickAt', 5, 6, { button: undefined }], ['clickAt', 7, 8, { button: 'double' }],
    ['type', 'hello'], ['key', 'Return'], ['run', 'app --x'], ['start'], ['stop']]);
});

test('a screen tool without a screen, or in stage a, is an error text', async () => {
  const none = await runTool({ name: 'screen_look', args: {} }, context({ stage: 'b' }));
  assert.equal(none.error, true);
  assert.match(none.text, /no desktop screen in this run/);
  const a = await runTool({ name: 'screen_look', args: {} }, context({ stage: 'a', screen: fakeScreen() }));
  assert.equal(a.error, true);
});

test('upload also takes a file from a folder the settings name', async (t) => {
  const m = await fake();
  t.after(() => m.close());
  const extra = tmp();
  writeFileSync(join(extra, 'licensed.zip'), 'zip');
  const c = context({ servers: { 'cu-browser': m }, stage: 'b' });
  c.checkout = c.folders[0];
  const no = await runTool({ name: 'upload', args: { paths: [join(extra, 'licensed.zip')] } }, c);
  assert.equal(no.error, true);
  c.uploadFolders = [extra];
  const yes = await runTool({ name: 'upload', args: { paths: [join(extra, 'licensed.zip')] } }, c);
  assert.equal(yes.error, false, yes.text);
  assert.ok(yes.text.includes('licensed.zip'));
  const still = await runTool({ name: 'upload', args: { paths: ['/etc/passwd'] } }, c);
  assert.equal(still.error, true);
  assert.ok(still.text.includes(extra), 'the refusal names the folders that are allowed');
});

test('with a dialog open, a message beside it (a toast, an alert) is still shown', () => {
  const page = PAGE([
    '- generic [ref=e1]:',
    '  - button "Behind" [ref=e2]',
    '- region "Notifications alt+T":',
    '  - list:',
    '    - listitem [ref=e50]: Could not save the mapping',
    '- alert [ref=e60]: Session ends soon',
    '- region "Empty"',
    '- dialog "Map facility" [ref=e40]:',
    '  - button "Save" [ref=e43]',
  ]);
  const out = trimPage(page);
  assert.match(out, /Only the dialog is shown/);
  assert.match(out, /- dialog "Map facility" \[ref=e40\]:\n  - button "Save" \[ref=e43\]/);
  assert.match(out, /- region "Notifications alt\+T":\n  - list:\n    - listitem \[ref=e50\]: Could not save the mapping/);
  assert.match(out, /- alert \[ref=e60\]: Session ends soon/);
  assert.doesNotMatch(out, /Behind|Empty/);
});

test('screen_run goes through the same guard as the shell', async () => {
  const screen = fakeScreen();
  const c = context({ stage: 'b', screen });
  for (const command of ['pkill -f node', 'sudo reboot', 'rm -rf /home/someone/Projects', 'docker rm -f x']) {
    const r = await runTool({ name: 'screen_run', args: { command } }, c);
    assert.equal(r.refused, true, command);
    assert.match(r.text, /^Not run/);
  }
  assert.deepEqual(screen.calls, []);
  await runTool({ name: 'screen_run', args: { command: 'app --x' } }, c);
  assert.deepEqual(screen.calls, [['run', 'app --x']]);
});

test('no tool text of the screen names a key that a checklist row tests', () => {
  const text = JSON.stringify(toolDefs({ servers: {}, stage: 'b', screen: true })) + readFileSync(fileURLToPath(new URL('../tools/local-agent/screen.mjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(text, /ctrl\+shift\+l|alt\+F4/i);
});

test('a browser action says what was done, before the page after it', async (t) => {
  const m = await fake();
  t.after(() => m.close());
  const c = context({ servers: { 'cu-browser': m } });
  const opened = await runTool({ name: 'open_page', args: { url: 'https://localhost:1/x' } }, c);
  assert.match(opened.text, /^Done: opened https:\/\/localhost:1\/x\. Do not repeat it; go on from the page below\.\n\n/);
  const clicked = await runTool({ name: 'click', args: { ref: 'e4' } }, c);
  assert.match(clicked.text, /^Done: clicked button "Sign in"\. Do not repeat it; go on from the page below\.\n/);
  const typed = await runTool({ name: 'type_text', args: { ref: 'e2', text: 'someone' } }, c);
  assert.match(typed.text, /^Done: typed into textbox "Username"\. /);
  assert.doesNotMatch(typed.text.split('\n')[0], /someone/);
  const key = await runTool({ name: 'press_key', args: { key: 'Escape' } }, c);
  assert.match(key.text, /^Done: pressed Escape\. /);
  const chosen = await runTool({ name: 'select', args: { ref: 'e2', values: ['a'] } }, c);
  assert.match(chosen.text, /^Done: chose in textbox "Username"\. /);
  const looked = await runTool({ name: 'look', args: {} }, c);
  assert.doesNotMatch(looked.text, /^Done/);
  assert.match(clicked.full, /^Done: clicked/);
});

test('a browser with no page open says so, and how to open one', async (t) => {
  const m = await fake();
  t.after(() => m.close());
  const c = context({ servers: { 'cu-browser': m } });
  const blank = await runTool({ name: 'look', args: {} }, c);
  assert.match(blank.text, /^No page is open in this browser yet\. Open the site with open_page before anything else\.\n\n/);
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/x' } }, c);
  const open = await runTool({ name: 'look', args: {} }, c);
  assert.doesNotMatch(open.text, /No page is open/);
});

test('after an action the result lists what is new on the page, or says nothing changed', async (t) => {
  const m = await fake();
  t.after(() => m.close());
  const c = context({ servers: { 'cu-browser': m } });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/x' } }, c);
  const clicked = await runTool({ name: 'click', args: { ref: 'e4' } }, c);
  assert.match(clicked.text, /^Done: clicked button "Sign in"\. Do not repeat it; go on from the page below\.\nNew on the page \(1 line\):\n  - text: browser_click \{[^\n]*\n\n/);
  const looked = await runTool({ name: 'look', args: {} }, c);
  assert.doesNotMatch(looked.text, /New on the page|Nothing on the page changed/);
  const key = await runTool({ name: 'press_key', args: { key: 'F13' } }, c);
  assert.match(key.text, /^Done: pressed F13\. Nothing on the page changed\.\n\n/);
});

test('a click that opens a file chooser says to upload now, and an upload says it is done', async (t) => {
  const m = await startMcp({ command: process.execPath, args: [fakeMcp], env: { FAKE_MCP_CHOOSER: '1' } });
  t.after(() => m.close());
  const c = context({ stage: 'b', servers: { 'cu-browser': m } });
  c.checkout = join(c.folders[0], 'checkout');
  c.evidenceDir = join(c.folders[0], 'evidence');
  mkdirSync(c.evidenceDir);
  mkdirSync(join(c.checkout, 'fixtures'), { recursive: true });
  writeFileSync(join(c.checkout, 'fixtures', 'logo.png'), 'x');
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/x' } }, c);
  const opened = await runTool({ name: 'click', args: { ref: 'e5' } }, c);
  assert.equal(opened.error, false, opened.text);
  assert.match(opened.text, /^Done: clicked .*\. A file chooser is open\. Call upload with the file now; nothing else works until you do\./);
  const again = await runTool({ name: 'click', args: { ref: 'e5' } }, c);
  assert.match(again.text, /^Not done\. A file chooser is open\. Call upload with the file now/);
  const up = await runTool({ name: 'upload', args: { paths: ['fixtures/logo.png'] } }, c);
  assert.equal(up.error, false, up.text);
  assert.match(up.text, /^Done: uploaded logo\.png\. The file chooser is closed; do not upload again\./);
  const twice = await runTool({ name: 'upload', args: { paths: ['fixtures/logo.png'] } }, c);
  assert.match(twice.text, /^Not done\. No file chooser is open\. To upload, first click the button that chooses a file, then call upload\./);
});

test('an address that ends on another host or port says it is a different site', async (t) => {
  // Rows D9, E9 and I1: http://localhost:8081 was sent to https://localhost/, another program's site.
  const b = await fake({ FAKE_MCP_REDIRECT: 'https://localhost/' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  const r = await runTool({ name: 'open_page', args: { url: 'http://localhost:8081' } }, c);
  assert.match(r.text, /You opened http:\/\/localhost:8081 but the browser ended on https:\/\/localhost\/, a different host or port\. That is probably not the site you meant\. Open the address with the port the checklist gives for https\./);
  const same = await fake({ FAKE_MCP_REDIRECT: 'https://localhost:8444/studio/' });
  t.after(() => same.close());
  const r2 = await runTool({ name: 'open_page', args: { url: 'https://localhost:8444' } }, context({ servers: { 'cu-browser': same }, stage: 'b' }));
  assert.doesNotMatch(r2.text, /different host or port/);
});

test('a page that still says Signing in is read again before the model gets it', async (t) => {
  // Rows E3, G2 and G6: the first read after open_page said only "Signing in…", and Gemma scored
  // Studio stuck without looking again.
  const b = await fake({ FAKE_MCP_BUSY: '2' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b', busyWaitMs: 5 });
  const r = await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  assert.doesNotMatch(r.text, /Signing in…/);
  assert.match(r.text, /heading "Sign in"/);
});

test('a page that still says Signing in in another language is read again too', async (t) => {
  // Rows C11, C12, D5, D6 and D10: Studio was in Portuguese and showed only "A iniciar sessão…".
  // The English-only wait let it through, and Gemma scored the Studio as not signed in.
  const b = await fake({ FAKE_MCP_BUSY: '2', FAKE_MCP_BUSY_TEXT: 'A iniciar sessão…' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b', busyWaitMs: 5 });
  const r = await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  assert.doesNotMatch(r.text, /A iniciar sessão…/);
  assert.match(r.text, /heading "Sign in"/);
});

test('select on a list that is open clicks the shown option', async (t) => {
  // Row D6: Gemma opened Studio's list, then sent select to it. The browser said the ref was gone,
  // three times, while option "Baixo" sat on the page with its own ref.
  const b = await fake({ FAKE_MCP_LISTBOX: '1' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  const r = await runTool({ name: 'select', args: { ref: 'c1', values: ['Low'] } }, c);
  assert.equal(r.error, false);
  assert.match(r.text, /^Done: chose option "Low"/);
  assert.match(r.text, /browser_click \{"target":"o1"\}/);
});

test('select on a closed styled list opens it and clicks the option', async (t) => {
  // Rows F1 and I1: Studio's list is not a native one, so the browser said "not a <select> element"
  // until the repeat stop, and Gemma closed the sheet unsaved. 22 rows were blocked behind them.
  const b = await fake({ FAKE_MCP_LISTBOX_CLOSED: '1' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  const r = await runTool({ name: 'select', args: { ref: 'k1', values: ['Urine'] } }, c);
  assert.equal(r.error, false);
  assert.match(r.text, /^Done: chose option "Urine"/);
  assert.match(r.text, /browser_click \{"target":"k1"\}[\s\S]*browser_click \{"target":"k4"\}/);
});

test('a click on Sign in while a box is empty is not sent, and names the empty box', async (t) => {
  // Rows L1 and G1: Gemma clicked Sign in with both boxes empty, then looked at the same page until
  // the repeat stop.
  const b = await fake({ FAKE_MCP_FILLS: '1', FAKE_MCP_LOGIN_PAGE: '1' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  await runTool({ name: 'type_text', args: { ref: 'e2', text: 'root' } }, c);
  const r = await runTool({ name: 'click', args: { ref: 'e4' } }, c);
  assert.match(r.text, /^Not done\. textbox "Password" \[ref=e3\] is empty\. Type into it first, then click Sign in\./);
  assert.doesNotMatch(r.text, /browser_click/);
  await runTool({ name: 'type_text', args: { ref: 'e3', text: 'pw' } }, c);
  const ok = await runTool({ name: 'click', args: { ref: 'e4' } }, c);
  assert.match(ok.text, /^Done: clicked button "Sign in"/);
});

test('a model that reads text only gets no picture of the page', async (t) => {
  const b = await fake();
  t.after(() => b.close());
  const names = (o) => toolDefs(o).map((d) => d.function.name);
  assert.ok(names({ servers: { 'cu-browser': b }, stage: 'b' }).includes('see_page'));
  assert.ok(!names({ servers: { 'cu-browser': b }, stage: 'b', pictures: false }).includes('see_page'));
  assert.ok(names({ servers: { 'cu-browser': b }, stage: 'b', pictures: false }).includes('upload'));
  const c = context({ servers: { 'cu-browser': b }, stage: 'b', pictures: false });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  const r = await runTool({ name: 'see_page', args: {} }, c);
  assert.equal(r.picture, undefined);
  assert.match(r.text, /There is no tool named see_page/);
});

test('a click on a disabled button is not sent, and the result says it is disabled', async (t) => {
  // Row M5: "Mostrar dados" was [disabled]; the click timed out and Gemma scored it BUG.
  const b = await fake({ FAKE_MCP_DISABLED: '1' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  const r = await runTool({ name: 'click', args: { ref: 'e9' } }, c);
  assert.match(r.text, /^Not done\. The button "Show data" is disabled: the page needs something chosen or filled in first\. A disabled button is not a fault\./);
  const ok = await runTool({ name: 'click', args: { ref: 'e4' } }, c);
  assert.match(ok.text, /^Done: clicked/);
});

test('a click on a group that holds buttons is not sent, and the result names the buttons', async (t) => {
  // Row O1: Gemma clicked the list that holds the package cards, twice, and nothing opened.
  const b = await fake({ FAKE_MCP_GROUP: '1' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  const r = await runTool({ name: 'click', args: { ref: 'g1' } }, c);
  assert.match(r.text, /^Not done\. That is a group, not something to click\. Inside it: button "dhis2-sink plugin" \[ref=g2\], button "hl7v2 plugin" \[ref=g4\]\. Click one of those\./);
  const inner = await runTool({ name: 'click', args: { ref: 'g3' } }, c);
  assert.match(inner.text, /^Done: clicked/);
});

test('the same click twice, on an element the first click replaced, is not sent again', async (t) => {
  // Rows B3 and B4: Gemma clicked the theme button, then clicked it again. The page had drawn it anew,
  // the second click failed with "Ref not found", and Gemma scored a working switch FAIL.
  const b = await fake({ FAKE_MCP_REFS_CHANGE: '1' });
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  const once = await runTool({ name: 'click', args: { ref: 'e7' } }, c);
  assert.match(once.text, /^Done: clicked button "Switch to dark mode"/);
  const again = await runTool({ name: 'click', args: { ref: 'e7' } }, c);
  assert.match(again.text, /^Already done: your last step clicked button "Switch to dark mode"[^,]*, and it worked\. The page changed, so that element is gone\. Do not click it again; go on from the page below\./);
  assert.equal(again.error, false);
  assert.doesNotMatch(again.text, /Ref e7 not found/);
  assert.match(again.text, /Switch to light mode/);
});

test('a program that is not on the path but is in the checkout is named by its full path', async () => {
  // Row R0: "install.sh: command not found" three times; the installer is checkout/install/install.sh.
  const dir = tmp();
  const checkout = join(dir, 'checkout');
  mkdirSync(join(checkout, 'install'), { recursive: true });
  writeFileSync(join(checkout, 'install', 'install.sh'), '#!/bin/sh\n');
  mkdirSync(join(dir, 'evidence'));
  const ctx = { servers: {}, folders: [join(dir, 'evidence'), checkout], guides: [], journal: createJournal(join(dir, 'notes.txt')), cwd: dir, rowId: 'A1', state: {}, checkout };
  const r = await runTool({ name: 'shell', args: { command: 'install.sh --version 1 --dir x' } }, ctx);
  assert.equal(r.error, true);
  assert.match(r.text, new RegExp(`install\\.sh is not on the path\\. The checkout has ${join(checkout, 'install', 'install.sh').replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}: type that full path\\.`));
});

test('stage b can set the test browser to a phone size, and the page log shows the resize', async (t) => {
  // Row T2: Gemma found no way to check Studio at a phone width.
  assert.ok(names(toolDefs({ servers: { 'cu-browser': {} }, stage: 'b' })).includes('set_size'));
  assert.ok(!names(toolDefs({ servers: { 'cu-browser': {} } })).includes('set_size'));
  const b = await fake();
  t.after(() => b.close());
  const c = context({ servers: { 'cu-browser': b }, stage: 'b' });
  await runTool({ name: 'open_page', args: { url: 'https://localhost:1/' } }, c);
  const r = await runTool({ name: 'set_size', args: { width: 375, height: 812 } }, c);
  assert.match(r.text, /^Done: set the browser to 375 x 812\./);
  assert.match(r.text, /browser_resize \{"width":375,"height":812\}/);
});
