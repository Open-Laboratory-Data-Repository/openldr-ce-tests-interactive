// The browser tool's own log (click proof): tools/cu-browser keeps it, and the brief asks for the row marker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const script = read('tools/cu-browser');
const execAt = script.indexOf('exec npx');

test('cu-browser saves its session log', () => {
  assert.ok(execAt > 0);
  assert.match(script.slice(execAt), /--save-session/);
});

test('cu-browser runs from its output folder', () => {
  const mk = script.indexOf('mkdir -p "$out"');
  const cd = script.indexOf('cd "$out"');
  assert.ok(mk > 0 && cd > mk && cd < execAt);
});

test('brief asks for the row marker in each browser', () => {
  const brief = read('checklists/openldr-ce/brief.md');
  assert.match(brief, /filename/);
  assert.match(brief, /<row>-start\.md/);
});
