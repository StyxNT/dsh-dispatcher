import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeText, sanitizeEntry } from '../skills/dsh-dispatcher/scripts/dialogue.mjs';

test('sanitizeText keeps normal lines and reports intact', () => {
  const report = 'TAP version 13\r\n# tests 2\r\nok 1 - parses request body\r\nok 2 - tokenizer handles input\r\nauthor: agent\r\n';
  assert.equal(sanitizeText(report), report);
  assert.equal(sanitizeText('OK token=[REDACTED]'), 'OK token=[REDACTED]');
});

test('sanitizeText redacts existing clean rules and PEM key blocks', () => {
  const input = [
    'first line',
    'token=fixture_value',
    'use sk-1234567890abcdef',
    'github=ghp_1234567890abcdef',
    'pat=github_pat_1234567890abcdef',
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEprivatekeybody',
    'moreprivatekeylines',
    '-----END RSA PRIVATE KEY-----',
    '-----BEGIN PGP PRIVATE KEY BLOCK-----',
    'pgpsecretbody',
    '-----END PGP PRIVATE KEY BLOCK-----',
    'last line'
  ].join('\n');
  const out = sanitizeText(input);
  for (const secret of ['fixture_value', '1234567890abcdef', 'MIIEprivatekeybody',
    'moreprivatekeylines', 'pgpsecretbody', 'BEGIN RSA', 'END RSA', 'BEGIN PGP'])
    assert(!out.includes(secret), secret);
  assert.match(out, /^first line\n/);
  assert.match(out, /\nlast line$/);
  assert.equal(out.split('\n').length, 8);
  assert.equal(sanitizeText(out), out);
});

test('sanitizeText redacts assignments, headers, URL logins and home directories', () => {
  const input = [
    'password=hunter2',
    'passwd: hunter3',
    'DB_PASSWORD="hunter 4"',
    'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMIsecret',
    '"api_key": "key with spaces"',
    'export GITHUB_TOKEN=ghp_abcdefghijklmnopqrst',
    "client_secret='sec ret'",
    'Authorization: Bearer SUPERSECRET',
    'Cookie: sid=abc; token=xyz',
    'X-Api-Key: KEY123',
    'Proxy-Authorization: Basic BASE64SECRET',
    'Content-Type: application/json',
    'https://alice:topsecret@example.com/path?x=1',
    'postgres://dbuser:dbpass@db.local:5432/name',
    'C:\\Users\\Alice\\project\\file.txt',
    'C:/Users/Bob/app',
    '/home/carol/work',
    '/Users/dave/Desktop',
    'report line'
  ].join('\n');
  const out = sanitizeText(input);
  for (const secret of ['hunter2', 'hunter3', 'hunter 4', 'wJalrXUtnFEMIsecret',
    'key with spaces', 'ghp_abcdefghijklmnopqrst', 'sec ret', 'SUPERSECRET',
    'sid=abc', 'xyz', 'KEY123', 'BASE64SECRET', 'alice', 'topsecret', 'dbuser',
    'dbpass', 'Alice', 'Bob', 'carol', 'dave'])
    assert(!out.includes(secret), secret);
  assert(out.includes('Content-Type: application/json'));
  assert(out.includes('https://[REDACTED]@example.com/path?x=1'));
  assert(out.includes('~/work'));
  assert(out.includes('report line'));
  assert.equal(out.split('\n').length, input.split('\n').length);
  assert.equal(sanitizeText(out), out);
});

test('sanitizeText caps entries at 32000 characters and flags truncation', () => {
  const long = 'line\n' + 'a'.repeat(33000);
  const entry = sanitizeEntry(long);
  assert.equal(entry.text.length, 32000);
  assert.equal(entry.truncated, true);
  assert.equal(sanitizeText(long).length, 32000);
  assert.deepEqual(sanitizeEntry('short\nline'), { text: 'short\nline', truncated: false });
});

test('local labels and inline authorization values are masked', () => {
  const text = '密码：fixture-value\nheader Cookie: session=demo-value\nBasic dGVzdGRlbW8=';
  const safe = sanitizeText(text);
  assert(!/fixture-value|demo-value|dGVzdGRlbW8/.test(safe));
  assert.equal(sanitizeText(safe), safe);
});
