'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { loadScenarios, SCENARIO_ROOT } = require('../src/scenarios');
const { runAttempt, runBenchmark } = require('../src/runner');

// Fake scenarios live inside the project (never the system temp folder) and are removed after the file runs.
const tmpRoot = path.join(__dirname, '.tmp');
fs.mkdirSync(tmpRoot, { recursive: true });
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'fun-engine-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

function write(root, file, body) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), body);
}

function scenarioJson(root, name, meta) {
  write(root, path.join(name, 'scenario.json'), JSON.stringify({ id: name, title: name, task: 'Do the task.', ...meta }));
}

function fakeAgent(id, code) {
  const script = path.join(tmp, `${id}.js`);
  fs.writeFileSync(script, code);
  return { id, name: id, bin: ['node'], exe: process.execPath, args: () => [script], effortFlag: false };
}

const builtin = (id) => ({ id, name: id, builtin: true, effortFlag: false });

function getJson(base, pathname, token) {
  return new Promise((resolve, reject) => {
    const url = new URL(base + pathname);
    const req = http.get(
      { hostname: url.hostname, port: url.port, path: url.pathname, headers: { 'X-Benchmyagent-Token': token }, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
      }
    );
    req.on('error', reject);
  });
}

test('loadScenarios keeps the fun fields and marks scenarios without a solution', () => {
  const root = path.join(tmp, 'fields');
  scenarioJson(root, 'fun-fake', {
    suites: ['fun'],
    preview: 'index.html',
    watchFor: ['balls bounce', 'walls spin'],
    source: { repo: 'haohuazheng3/glancehall_public', path: 'tasks/03-hexagon-physics/prompt.txt', license: 'MIT', commit: 'dcc4c446' },
    assets: ['_shared/three'],
  });
  write(root, '_shared/three/three.module.js', 'export const REVISION = "186";\n');

  const [scenario] = loadScenarios(root);
  assert.equal(scenario.preview, 'index.html');
  assert.deepEqual(scenario.watchFor, ['balls bounce', 'walls spin']);
  assert.equal(scenario.source.license, 'MIT');
  assert.deepEqual(scenario.assets, ['_shared/three']);
  assert.equal(scenario.hasSolution, false);

  write(root, 'fun-solved/solution/answer.txt', 'right\n');
  scenarioJson(root, 'fun-solved', { suites: ['fun'] });
  assert.equal(loadScenarios(root).find((s) => s.id === 'fun-solved').hasSolution, true);
});

test('shared assets are copied into the workspace and never count as the agent\'s changes', async () => {
  const root = path.join(tmp, 'assets');
  scenarioJson(root, 'fun-fake', { suites: ['fun'], preview: 'index.html', assets: ['_shared/three'] });
  write(root, '_shared/three/three.module.js', 'export const REVISION = "186";\n');
  write(root, '_shared/three/THREE-LICENSE.txt', 'MIT\n');
  write(root, 'fun-fake/repo/README.md', 'starting point\n');
  write(
    root,
    'fun-fake/hidden/site.test.js',
    [
      "const test = require('node:test');",
      "test('page and given three.js are in place', () => {",
      "  const fs = require('node:fs');",
      "  if (!fs.existsSync('index.html')) throw new Error('index.html missing');",
      "  if (!fs.existsSync('three.module.js')) throw new Error('three.module.js missing');",
      '});',
      '',
    ].join('\n')
  );

  const [scenario] = loadScenarios(root);
  const out = path.join(tmp, 'assets-out');
  const agent = fakeAgent('builder', "require('fs').writeFileSync('index.html', '<!doctype html><title>built</title>');\n");
  const r = await runAttempt({ agent, scenario, rep: 1, workRoot: path.join(tmp, 'assets-ws'), outDir: out, timeoutSec: 60 });

  assert.equal(r.category, 'passed', `${r.category}: ${JSON.stringify(r.tests)}`);
  assert.deepEqual(r.changes.files, ['index.html']);
  const diff = fs.readFileSync(path.join(out, r.files.diff), 'utf8');
  assert.ok(!diff.includes('three.module.js'), 'given asset leaked into the diff');
  assert.ok(!diff.includes('THREE-LICENSE.txt'), 'given asset leaked into the diff');
  // The capture comes from the workspace, so it proves the asset was really copied in before the agent ran.
  assert.equal(r.files.site, 'attempts/builder__fun-fake__r1/site/index.html');
  assert.ok(fs.existsSync(path.join(out, 'attempts', 'builder__fun-fake__r1', 'site', 'three.module.js')));
});

test('loadScenarios rejects absolute and parent-relative asset paths', () => {
  const dotdot = path.join(tmp, 'bad-dotdot');
  scenarioJson(dotdot, 'escape', { assets: ['../outside'] });
  assert.throws(() => loadScenarios(dotdot), /must not contain "\.\."/);

  const absolute = path.join(tmp, 'bad-absolute');
  scenarioJson(absolute, 'escape', { assets: [path.join(tmp, 'three')] });
  assert.throws(() => loadScenarios(absolute), /absolute/i);
});

test('oracle and no-op skip scenarios without a solution and the totals match', async () => {
  const root = path.join(tmp, 'skip');
  const hidden = [
    "const test = require('node:test');",
    "const assert = require('node:assert');",
    "test('answer is right', () => assert.strictEqual(require('node:fs').readFileSync('answer.txt', 'utf8').trim(), 'right'));",
    '',
  ].join('\n');
  for (const name of ['with-solution', 'without-solution']) {
    scenarioJson(root, name, { suites: ['fun'] });
    write(root, `${name}/repo/answer.txt`, 'wrong\n');
    write(root, `${name}/hidden/answer.test.js`, hidden);
  }
  write(root, 'with-solution/solution/answer.txt', 'right\n');

  const scenarios = loadScenarios(root);
  assert.deepEqual(
    scenarios.map((s) => [s.id, s.hasSolution]),
    [
      ['with-solution', true],
      ['without-solution', false],
    ]
  );

  const out = path.join(tmp, 'skip-out');
  const progress = [];
  const { results } = await runBenchmark({
    agents: [builtin('oracle'), builtin('noop')],
    scenarios,
    repeat: 1,
    outDir: out,
    workRoot: path.join(tmp, 'skip-ws'),
    onProgress: (ev) => progress.push(ev),
  });

  assert.deepEqual(results.map((r) => `${r.agent}@${r.scenario}`).sort(), ['noop@with-solution', 'oracle@with-solution']);
  assert.equal(results.find((r) => r.agent === 'oracle').category, 'passed');
  assert.equal(results.find((r) => r.agent === 'noop').category, 'no_changes');
  assert.ok(!fs.existsSync(path.join(out, 'attempts', 'oracle__without-solution__r1.log')), 'a skipped job recorded an attempt');

  assert.deepEqual([...new Set(progress.map((ev) => ev.total))], [2]);
  assert.deepEqual(progress.filter((ev) => ev.type === 'done').map((ev) => ev.finished).sort(), [1, 2]);
});

test('a selection that leaves the built-in agents no jobs fails with a clear message', async () => {
  const root = path.join(tmp, 'empty');
  scenarioJson(root, 'without-solution', { suites: ['fun'] });
  write(root, 'without-solution/repo/answer.txt', 'wrong\n');
  write(root, 'without-solution/hidden/answer.test.js', "require('node:test')('x', () => {});\n");

  await assert.rejects(
    runBenchmark({
      agents: [builtin('oracle')],
      scenarios: loadScenarios(root),
      repeat: 1,
      outDir: path.join(tmp, 'empty-out'),
      workRoot: path.join(tmp, 'empty-ws'),
    }),
    /solution/
  );
});

test('/api/scenarios exposes preview, watchFor, source and hasSolution', async () => {
  const { start } = require('../src/app/server');
  const server = await start({ port: 0, dir: path.join(tmp, 'runs'), open: false });
  try {
    const res = await getJson(server.url, '/api/scenarios', server.token);
    assert.equal(res.status, 200);
    assert.ok(res.json.length > 0);
    for (const s of res.json) {
      assert.ok(s.preview === null || typeof s.preview === 'string', `${s.id}: preview`);
      assert.ok(Array.isArray(s.watchFor), `${s.id}: watchFor must be an array`);
      assert.ok(s.source === null || typeof s.source === 'object', `${s.id}: source`);
      assert.equal(typeof s.hasSolution, 'boolean', `${s.id}: hasSolution must be a boolean`);
      assert.equal(s.hasSolution, fs.existsSync(path.join(SCENARIO_ROOT, s.id, 'solution')), `${s.id}: hasSolution must match solution/`);
    }
  } finally {
    await server.close();
  }
});
