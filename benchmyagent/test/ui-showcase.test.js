'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const LIB_PATH = path.join(__dirname, '..', 'src', 'app', 'public', 'lib.js');
const CSS_PATH = path.join(__dirname, '..', 'src', 'app', 'public', 'app.css');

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

test('builtinsDisabled greys oracle/no-op only when no selected task has a solution', async () => {
  const lib = await loadLib();
  const scenarios = [
    { id: 'fun-hexagon', suites: ['fun'], hasSolution: false },
    { id: 'fun-moba', suites: ['fun'], hasSolution: false },
    { id: 'csv-parser', suites: ['quick'], hasSolution: true },
    { id: 'legacy', suites: ['quick'] },
  ];
  assert.equal(lib.scenarioHasSolution(scenarios[0]), false);
  assert.equal(lib.scenarioHasSolution(scenarios[2]), true);
  assert.equal(lib.scenarioHasSolution(scenarios[3]), true, 'a missing hasSolution must not grey built-ins');
  assert.equal(lib.builtinsDisabled(scenarios, new Set(['fun-hexagon'])), true);
  assert.equal(lib.builtinsDisabled(scenarios, ['fun-hexagon', 'fun-moba']), true);
  assert.equal(
    lib.builtinsDisabled(scenarios, new Set(['fun-hexagon', 'csv-parser'])),
    false,
    'a mixed selection still has tasks a built-in can run, so it stays enabled'
  );
  assert.equal(lib.builtinsDisabled(scenarios, new Set(['csv-parser', 'legacy'])), false);
  assert.equal(lib.builtinsDisabled(scenarios, []), false);
});

test('startableAgentIds never sends a disabled built-in in the run payload', async () => {
  const lib = await loadLib();
  const agents = [
    { id: 'claude', builtin: false },
    { id: 'oracle', builtin: true },
    { id: 'noop', builtin: true },
  ];
  assert.deepEqual(lib.startableAgentIds(agents, new Set(['claude', 'oracle']), true), ['claude']);
  assert.deepEqual(lib.startableAgentIds(agents, ['oracle', 'noop'], true), []);
  assert.deepEqual(lib.startableAgentIds(agents, new Set(['claude', 'oracle', 'noop']), false), ['claude', 'oracle', 'noop']);
  assert.deepEqual(lib.startableAgentIds(agents, [], true), []);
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

test('fmtDuration picks ms, s or min so short chart ticks never collapse to 0s', async () => {
  const lib = await loadLib();
  assert.equal(lib.fmtDuration(0), '0ms');
  assert.equal(lib.fmtDuration(250), '250ms');
  assert.equal(lib.fmtDuration(999), '999ms');
  assert.equal(lib.fmtDuration(1000), '1.0s');
  assert.equal(lib.fmtDuration(6000), '6.0s');
  assert.equal(lib.fmtDuration(60000), '1m 00s');
  assert.equal(lib.fmtDuration(90500), '1m 30s');
  assert.equal(lib.fmtDuration(null), '—');
  assert.equal(lib.fmtDuration(-1), '—');
});

test('chartEmptyText tells "nothing finished" apart from "value not reported"', async () => {
  const lib = await loadLib();
  assert.equal(lib.chartEmptyText([], 'Cost not reported by these agents.'), 'No completed attempts yet.');
  assert.equal(lib.chartEmptyText(null, 'Cost not reported by these agents.'), 'No completed attempts yet.');
  assert.equal(lib.chartEmptyText([{ completedCount: 0, total: 0 }], 'Cost not reported by these agents.'), 'No completed attempts yet.');
  assert.equal(lib.chartEmptyText([{ completedCount: 2, total: 2 }], 'Cost not reported by these agents.'), 'Cost not reported by these agents.');
});

test('notePayload sends exactly the notes API shape', async () => {
  const lib = await loadLib();
  assert.deepEqual(lib.notePayload('claude', 'fun-hexagon', 1, 4), {
    agent: 'claude',
    scenario: 'fun-hexagon',
    rep: 1,
    rating: 4,
    comment: '',
  });
  // Legacy attempts may omit rep; the API rejects an undefined or zero rep.
  assert.equal(lib.notePayload('claude', 'fun-hexagon', undefined, 4).rep, 1);
  assert.equal(lib.notePayload('claude', 'fun-hexagon', '2', 4).rep, 2);
  assert.equal(lib.notePayload('claude', 'fun-hexagon', 0, 4).rep, 1);
  // Clearing is null, which the API accepts; only whole stars 1-5 count.
  assert.equal(lib.notePayload('claude', 'fun-hexagon', 1, null).rating, null);
  assert.equal(lib.notePayload('claude', 'fun-hexagon', 1, '5').rating, 5);
  assert.equal(lib.notePayload('claude', 'fun-hexagon', 1, 6).rating, null);
  assert.equal(lib.notePayload('claude', 'fun-hexagon', 1, 4, null).comment, '');
  assert.deepEqual(Object.keys(lib.notePayload('claude', 'fun-hexagon', 1, 4)).sort(), [
    'agent',
    'comment',
    'rating',
    'rep',
    'scenario',
  ]);
});

test('CSS: page scrolls only inside tables, charts shrink, and the sticky bar has a scroll offset', () => {
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  // Absolute .sr-only text inside an unpositioned scroll wrapper widened the page to 421px at 390px.
  assert.match(css, /\.table-scroll\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.table-scroll\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.matrix-wrap\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.charts-strip\s*>\s*\*[\s\S]*?min-width:\s*0/);
  // Disabled built-in rows are visibly greyed, and the runs filter grows before it wraps.
  assert.match(css, /\.agent-row-disabled\s*\{[^}]*opacity:\s*0\.\d+/);
  assert.match(css, /\.runs-filter\s*\{[^}]*flex:\s*1 1 220px/);
  // Sticky top bar: the real (possibly wrapped) height is measured into --topbar-h.
  assert.match(css, /scroll-padding-top:\s*var\(--topbar-h\)/);
  assert.match(css, /scroll-margin-top:\s*var\(--topbar-h\)/);
  assert.match(css, /\.showcase-grid\s*\{[^}]*minmax\(min\(100%,\s*420px\)/);
});

