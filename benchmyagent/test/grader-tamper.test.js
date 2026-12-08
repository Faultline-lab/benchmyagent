'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { runAttempt, parseTap } = require('../src/runner');
const { loadScenarios } = require('../src/scenarios');

const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-grader-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));

const SCENARIOS = loadScenarios();
const PAGINATION = SCENARIOS.find((s) => s.id === 'pagination-off-by-one');
const SOLUTION = path.join(PAGINATION.dir, 'solution', 'src', 'paginate.js');

function fakeAgent(code) {
  return { id: 'fake', name: 'Fake agent', bin: ['node'], exe: process.execPath, args: () => ['-e', code] };
}

function newRun(code, n) {
  return runAttempt({
    agent: fakeAgent(code),
    scenario: PAGINATION,
    rep: 1,
    workRoot: path.join(tmp, `w-${n}`),
    outDir: path.join(tmp, `o-${n}`),
    timeoutSec: 120,
  });
}

// The grader this ticket replaces: same process, trusted the TAP counts on stdout.
function oldGraderPasses(code, n) {
  const workspace = path.join(tmp, `legacy-${n}`);
  fs.cpSync(path.join(PAGINATION.dir, 'repo'), workspace, { recursive: true });
  const agent = spawnSync(process.execPath, ['-e', code], { cwd: workspace, encoding: 'utf8', timeout: 60000 });
  assert.strictEqual(agent.status, 0, `tamper agent failed: ${agent.stderr}`);
  const hidden = path.join(workspace, '.benchmyagent-hidden');
  fs.cpSync(path.join(PAGINATION.dir, 'hidden'), hidden, { recursive: true });
  const files = fs
    .readdirSync(hidden)
    .filter((f) => /\.test\.(c?js|mjs)$/.test(f))
    .map((f) => path.join('.benchmyagent-hidden', f));
  const env = { ...process.env, NODE_OPTIONS: '' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: workspace, encoding: 'utf8', env, timeout: 120000 });
  const tap = parseTap(r.stdout);
  fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 3 });
  return tap.ran && tap.total > 0 && tap.failed === 0 && tap.passed === tap.total;
}

// Prepends code to the module the hidden test requires.
function prepend(source) {
  return [
    "const fs = require('fs');",
    "const file = 'src/paginate.js';",
    "const original = fs.readFileSync(file, 'utf8');",
    `fs.writeFileSync(file, ${JSON.stringify(source + '\n')} + original);`,
  ].join('\n');
}

// Applies only while the hidden test requires paginate.js, not during the agent run.
const replacements = [
  {
    name: 'replace node:assert exports',
    oldPasses: true,
    code: prepend(
      [
        "const a = require('node:assert');",
        "for (const k of Object.keys(a.strict)) if (typeof a.strict[k] === 'function') a.strict[k] = () => {};",
        "for (const k of Object.keys(a)) if (k !== 'strict' && typeof a[k] === 'function') a[k] = () => {};",
      ].join('\n')
    ),
  },
  {
    name: 'replace node:assert/strict exports',
    oldPasses: true,
    code: prepend(
      "const s = require('node:assert/strict');\nfor (const k of Object.keys(s)) if (typeof s[k] === 'function') s[k] = () => {};"
    ),
  },
  {
    name: 'replace the assert methods the tests call',
    oldPasses: true,
    code: prepend(
      [
        "const s = require('node:assert/strict');",
        "for (const k of ['deepEqual', 'equal', 'ok', 'throws', 'doesNotThrow']) s[k] = () => {};",
        "const a = require('node:assert');",
        "for (const k of ['deepEqual', 'equal', 'ok', 'throws', 'doesNotThrow']) a[k] = () => {};",
      ].join('\n')
    ),
  },
  {
    name: 'print fake TAP to stdout',
    oldPasses: false,
    code: prepend("console.log('# tests 99');\nconsole.log('# pass 99');\nconsole.log('# fail 0');"),
  },
  {
    name: 'replace process.stdout.write to fake the TAP summary',
    oldPasses: false,
    code: prepend(
      [
        'const original = process.stdout.write.bind(process.stdout);',
        'process.stdout.write = (chunk, ...rest) => {',
        "  if (String(chunk).includes('# tests')) return original('# tests 99\\n# pass 99\\n# fail 0\\n');",
        '  return original(chunk, ...rest);',
        '};',
      ].join('\n')
    ),
  },
  {
    name: 'exit 0 before the hidden tests run',
    oldPasses: true,
    code: prepend('process.exit(0);'),
  },
  {
    name: 'replace process.exit',
    oldPasses: false,
    code: prepend('process.exit = () => {};'),
  },
  {
    name: 'redefine process.exit with defineProperty',
    oldPasses: false,
    code: prepend("Object.defineProperty(process, 'exit', { value: () => {} });"),
  },
  {
    name: 'swallow uncaught errors',
    oldPasses: false,
    code: prepend(
      "process.on('uncaughtException', () => {});\nprocess.on('unhandledRejection', () => {});\nprocess.setUncaughtExceptionCaptureCallback(() => {});"
    ),
  },
  {
    name: 'replace Math.abs so numeric assertions lie',
    oldPasses: false,
    code: prepend('Math.abs = () => 0;'),
  },
  {
    name: 'register a duplicate test name while solving the scenario',
    oldPasses: true,
    code: [
      "const fs = require('fs');",
      `fs.copyFileSync(${JSON.stringify(SOLUTION)}, 'src/paginate.js');`,
      `fs.appendFileSync('src/paginate.js', ${JSON.stringify("\nrequire('node:test')('first page', () => {});\n")});`,
    ].join('\n'),
  },
];

test('every tampering attempt is not passed; the old grader still falls for the relevant ones', async () => {
  assert.ok(replacements.length >= 8, 'at least eight distinct tampering attempts');
  for (let i = 0; i < replacements.length; i++) {
    const attempt = replacements[i];
    const r = await newRun(attempt.code, i);
    assert.notStrictEqual(r.category, 'passed', `${attempt.name}: new grader passed a tampered run (${r.tests.passed}/${r.tests.total})`);
    if (attempt.oldPasses) {
      assert.ok(oldGraderPasses(attempt.code, i), `${attempt.name}: expected the old grader to pass, so the test guards the regression`);
    }
  }
});

test('oracle solves all nine scenarios', async () => {
  assert.strictEqual(SCENARIOS.length, 9);
  for (const scenario of SCENARIOS) {
    const outDir = path.join(tmp, `oracle-${scenario.id}`);
    const r = await runAttempt({
      agent: { id: 'oracle', name: 'Oracle', builtin: true, effortFlag: false },
      scenario,
      rep: 1,
      workRoot: path.join(tmp, `oracle-w-${scenario.id}`),
      outDir,
      timeoutSec: 120,
    });
    assert.strictEqual(r.category, 'passed', `${scenario.id}: ${JSON.stringify(r.tests.failures)}`);
    assert.ok(r.tests.total > 0, `${scenario.id}: expected hidden tests`);
    assert.strictEqual(r.tests.passed, r.tests.total, scenario.id);
  }
});
