'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { expectedTests } = require('../src/runner');

const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-parse-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

function names(source, file = 'a.test.js') {
  fs.writeFileSync(path.join(tmp, file), source);
  return expectedTests(tmp, [file]).map((t) => t.name);
}

test('commented-out tests are not required', () => {
  const found = names(
    [
      "const test = require('node:test');",
      "// test('line comment', () => {});",
      "/* test('block comment', () => {});",
      "   it('second block line', () => {}); */",
      "test('real', () => {});",
      "// don't let an apostrophe start a fake string: test('nope', () => {});",
    ].join('\n')
  );
  assert.deepStrictEqual(found, ['real']);
});

test('comment markers inside strings stay part of the name', () => {
  assert.deepStrictEqual(names("test('a /* b */ c // d', () => {});\n"), ['a /* b */ c // d']);
  assert.deepStrictEqual(names("require('node:test')('http://example.com/a//b', () => {});\n"), [
    'http://example.com/a//b',
  ]);
});

test('escaped names unquote in one pass', () => {
  // Fixture source has a double backslash: at runtime the name holds a literal backslash + n.
  const found = names("test('line one\\\\nline two', () => {});\n");
  assert.deepStrictEqual(found, ['line one\\nline two']);
  // A single escape still becomes its character.
  assert.deepStrictEqual(names("test('a\\nb', () => {});\n"), ['a\nb']);
});

test('describe/it, modifiers and the require one-liner are counted', () => {
  const found = names(
    [
      "const { describe, it, test } = require('node:test');",
      "describe('suite', () => {",
      "  it('nested name', () => {});",
      '});',
      "test.todo('later name');",
      "test.skip('skipped name');",
      "require('node:test')('one liner', () => {});",
    ].join('\n')
  );
  assert.deepStrictEqual(found, ['nested name', 'later name', 'skipped name', 'one liner']);
});
