'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const LIB_PATH = path.join(__dirname, '..', 'src', 'app', 'public', 'lib.js');

async function loadLib() {
  try {
    return await import(pathToFileURL(LIB_PATH).href);
  } catch (err) {
    if (err && (err.code === 'ERR_UNKNOWN_FILE_EXTENSION' || err instanceof SyntaxError)) {
      const code = fs.readFileSync(LIB_PATH, 'utf8').replace(/^export\s+(?=(?:async\s+)?function|const|let|var)/gm, '');
      const names = [...code.matchAll(/^(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]);
      const consts = [...code.matchAll(/^const\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]);
      const mod = { exports: {} };
      vm.runInNewContext(`${code}\nmodule.exports = { ${[...new Set([...names, ...consts])].join(', ')} };`, {
        module: mod,
        exports: mod.exports,
        URLSearchParams,
        RegExp,
        Map,
        Set,
        Math,
        Date,
        JSON,
        Number,
        String,
        Array,
        Object,
        Error,
      });
      return mod.exports;
    }
    throw err;
  }
}

test('previewUrl encodes every path segment and keeps the preview origin', async () => {
  const lib = await loadLib();
  assert.equal(
    lib.previewUrl('http://127.0.0.1:5999', 'run-1', 'attempts/fun hexagon/site/index.html'),
    'http://127.0.0.1:5999/run-1/attempts/fun%20hexagon/site/index.html'
  );
  assert.equal(
    lib.previewUrl('http://127.0.0.1:5999/', 'run/one', 'attempts/a#1/site/index.html'),
    'http://127.0.0.1:5999/run%2Fone/attempts/a%231/site/index.html'
  );
  // Backslashes and traversal segments must never reach the preview server.
  assert.equal(lib.previewUrl('http://127.0.0.1:5999', 'run-1', 'attempts\\..\\site\\index.html'), 'http://127.0.0.1:5999/run-1/attempts/site/index.html');
  assert.equal(lib.previewUrl('', 'run-1', 'index.html'), null);
  assert.equal(lib.previewUrl('http://127.0.0.1:5999', '', 'index.html'), null);
  assert.equal(lib.previewUrl('http://127.0.0.1:5999', 'run-1', ''), null);
});

test('validRating accepts only whole stars 1-5', async () => {
  const lib = await loadLib();
  assert.equal(lib.validRating(1), 1);
  assert.equal(lib.validRating(5), 5);
  assert.equal(lib.validRating('3'), 3);
  assert.equal(lib.validRating(' 4 '), 4);
  assert.equal(lib.validRating(0), null);
  assert.equal(lib.validRating(6), null);
  assert.equal(lib.validRating(4.5), null);
  assert.equal(lib.validRating('up'), null);
  assert.equal(lib.validRating(null), null);
  assert.equal(lib.validRating(undefined), null);
});

test('defaultSuite preselects fun whenever the suite exists', async () => {
  const lib = await loadLib();
  assert.equal(lib.defaultSuite([{ id: 'a', suites: ['quick', 'fun'] }]), 'fun');
  assert.equal(lib.defaultSuite([{ id: 'a', suites: ['quick'] }, { id: 'b', suites: ['full'] }]), 'quick');
  assert.equal(lib.defaultSuite([{ id: 'a', suites: ['visual'] }]), 'visual');
  assert.equal(lib.defaultSuite([]), 'all');
});

test('builtinsDisabled greys oracle/no-op only for selected tasks without a solution', async () => {
  const lib = await loadLib();
  const scenarios = [
    { id: 'fun-hexagon', suites: ['fun'], hasSolution: false },
    { id: 'csv-parser', suites: ['quick'], hasSolution: true },
    { id: 'legacy', suites: ['quick'] },
  ];
  assert.equal(lib.scenarioHasSolution(scenarios[0]), false);
  assert.equal(lib.scenarioHasSolution(scenarios[1]), true);
  assert.equal(lib.scenarioHasSolution(scenarios[2]), true, 'a missing hasSolution must not grey built-ins');
  assert.equal(lib.builtinsDisabled(scenarios, new Set(['fun-hexagon'])), true);
  assert.equal(lib.builtinsDisabled(scenarios, ['fun-hexagon', 'csv-parser']), true);
  assert.equal(lib.builtinsDisabled(scenarios, new Set(['csv-parser', 'legacy'])), false);
  assert.equal(lib.builtinsDisabled(scenarios, []), false);
});

test('parseHash routes showcase pages and keeps the run id', async () => {
  const lib = await loadLib();
  assert.equal(lib.parseHash('#/showcase').route, 'showcase');
  assert.equal(lib.parseHash('#/showcase').runId, null);
  const perRun = lib.parseHash('#/runs/run-1/showcase');
  assert.equal(perRun.route, 'showcase');
  assert.equal(perRun.runId, 'run-1');
  assert.equal(lib.parseHash('#/runs/run-1').route, 'run');
});
