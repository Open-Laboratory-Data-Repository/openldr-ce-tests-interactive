import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// Every test process makes scratch folders; they must not outlive it, or /tmp fills up.
test('tmp folders are removed when the test process exits', () => {
  const helpers = new URL('./helpers.mjs', import.meta.url).href;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { tmp } from ${JSON.stringify(helpers)}; import { writeFileSync, mkdirSync } from 'node:fs';
     const d = tmp(); mkdirSync(d + '/inner'); writeFileSync(d + '/inner/f', 'x'); console.log(d);`], { encoding: 'utf8' });
  const dir = out.trim();
  assert.match(dir, /ti-test-/);
  assert.equal(existsSync(dir), false);
});
