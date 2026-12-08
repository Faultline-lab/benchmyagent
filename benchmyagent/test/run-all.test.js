'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Proves test/index.js propagates a child test failure as a non-zero exit. The
// scratch folder override keeps index.js from running this file again.
test('test/index.js exits non-zero when a child test file fails', () => {
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-run-all-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'failing.test.js'),
      "const test = require('node:test');\ntest('deliberate failure', () => { require('node:assert').fail('boom'); });\n"
    );
    const env = { ...process.env, BENCHMYAGENT_TEST_DIR: dir };
    // npm test runs this file under node --test; without this the child test runner
    // thinks it is nested and refuses to run the scratch file.
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, [path.join(__dirname, 'index.js')], {
      encoding: 'utf8',
      env,
      timeout: 120000,
    });
    assert.notEqual(r.status, 0, `${r.stdout}\n${r.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});
