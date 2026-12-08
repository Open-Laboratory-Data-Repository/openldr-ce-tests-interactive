import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanText } from '../src/clean.mjs';

test('a labelled value is hidden, the label kept', () => {
  assert.equal(cleanText('the password is Xk9#pq2!'), 'the password is [hidden]');
  assert.equal(cleanText('token: abc123!x and more'), 'token: [hidden] and more');
});
test('a long mixed run is hidden', () =>
  assert.equal(cleanText('key a1b2c3d4e5f6g7h8i9 end'), 'key [hidden] end'));
test('a prefixed key is hidden', () =>
  assert.equal(cleanText('key sk-ant-abc_def-ghijklmnop1 used'), 'key [hidden] used'));
test('every match on a line is hidden', () =>
  assert.equal(cleanText('a1b2c3d4e5f6g7h8i9 and z9y8x7w6v5u4t3s2'), '[hidden] and [hidden]'));
test('a commit ID stays', () => {
  assert.equal(cleanText('at cc5160760'), 'at cc5160760');
  assert.equal(cleanText('commit 0a1090bb7d91832ad8e72cd36ffab5663f2ffcdc'), 'commit 0a1090bb7d91832ad8e72cd36ffab5663f2ffcdc');
});
test('plain text is unchanged', () => {
  assert.equal(cleanText('Only lab pages show.'), 'Only lab pages show.');
  assert.equal(cleanText('the temporary password was shown once'), 'the temporary password was shown once');
  assert.equal(cleanText('model claude-sonnet-5-5'), 'model claude-sonnet-5-5');
});
test('nothing in, empty out', () => {
  assert.equal(cleanText(null), '');
  assert.equal(cleanText(undefined), '');
});

test('after cleaning, the kit\'s own check flags nothing', async () => {
  const { secretPatterns } = await import('../src/results.mjs');
  const lines = [
    'temporary password was bP5mJZQf4UqZvkeS', 'the password is Hunter2!pass', 'key sk-ant-abc_def-ghijklmnop1 used',
    'Client secret = s3cr3t!value', 'api-key: 9f8e7d6c5b4a', 'passwd=abc1', 'PASSWORD WAS x9!',
  ];
  for (const line of lines) {
    assert.ok(secretPatterns.some((p) => p.test(line)), `flagged before: ${line}`);
    const cleaned = cleanText(line);
    assert.ok(!secretPatterns.some((p) => { const m = cleaned.match(p); return m && !/^[0-9a-f]{7,40}$/.test(m[0]); }), `still flagged: ${cleaned}`);
  }
});

const explicit = [
  ['password: exampleonly', 'password: [hidden]'],
  ['{"password": "two words here", "user": "tech1"}', '{"password": "[hidden]", "user": "tech1"}'],
  ['Authorization: Bearer demo-value', 'Authorization: [hidden]'],
  ['curl -H "Authorization: Bearer abc.def" https://x', 'curl -H "Authorization: [hidden]" https://x'],
  ["password: 'has spaces in it' then", "password: '[hidden]' then"],
  ['token: deadbeef1234567', 'token: [hidden]'],
  ['client_secret=plainwords', 'client_secret=[hidden]'],
  ['setup code: 482913', 'setup code: [hidden]'],
  ['password: "never closed and more', 'password: [hidden]'],
  ['sent Bearer abc123 to the API', 'sent Bearer [hidden] to the API'],
];
for (const [input, output] of explicit) {
  test(`an explicit credential is hidden: ${input}`, () => assert.equal(cleanText(input), output));
}

test('prose about credentials stays', () => {
  for (const line of ['the temporary password was shown once', 'the token was refused', 'set the webhook secret in Studio'])
    assert.equal(cleanText(line), line);
});

test('a markdown bold label is prose, not a field', () => {
  assert.equal(cleanText('- **Admin password:** I did not keep it.'), '- **Admin password:** I did not keep it.');
});

test('an escaped quote inside a JSON value does not end it', () => {
  assert.equal(cleanText('{"password": "demo\\" remaining sample words", "user": "tech1"}'),
    '{"password": "[hidden]", "user": "tech1"}');
  assert.equal(cleanText('{"token": "ends in a backslash \\\\", "user": "tech1"}'),
    '{"token": "[hidden]", "user": "tech1"}');
});
