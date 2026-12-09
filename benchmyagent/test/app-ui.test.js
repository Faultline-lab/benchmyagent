'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const PUBLIC_DIR = path.join(__dirname, '..', 'src', 'app', 'public');

async function loadLib() {
  const libPath = path.join(PUBLIC_DIR, 'lib.js');
  try {
    return await import(pathToFileURL(libPath).href);
  } catch (err) {
    // Fallback for Node versions where import() rejects ESM syntax in a .js file without "type":"module".
    if (err && (err.code === 'ERR_UNKNOWN_FILE_EXTENSION' || err instanceof SyntaxError)) {
      const code = fs.readFileSync(libPath, 'utf8').replace(/^export\s+(?=(?:async\s+)?function|const|let|var)/gm, '');
      const names = [...code.matchAll(/^(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]);
      const consts = [...code.matchAll(/^const\s+([A-Za-z0-9_$]+)/gm)].map((m) => m[1]);
      const exportsList = [...new Set([...names, ...consts])];
      const wrapped = `${code}\nmodule.exports = { ${exportsList.join(', ')} };`;
      const mod = { exports: {} };
      vm.runInNewContext(wrapped, { module: mod, exports: mod.exports, URLSearchParams, RegExp, Map, Set, Math, Date, JSON, Number, String, Array, Object, Error });
      return mod.exports;
    }
    throw err;
  }
}

function listPublicFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listPublicFiles(p));
    else out.push(p);
  }
  return out;
}

// ---------- Static & Security / CSP checks ----------

test('public assets exist, have no token meta, no innerHTML, no external URLs, no inline script/style', () => {
  const required = ['index.html', 'app.css', 'app.js', 'lib.js'];
  for (const name of required) {
    assert.ok(fs.existsSync(path.join(PUBLIC_DIR, name)), `Missing required file src/app/public/${name}`);
  }

  const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.equal(/benchmyagent-token/i.test(indexHtml), false, 'index.html must not contain the access token');
  assert.equal(indexHtml.includes('__TOKEN__'), false, 'index.html must not contain a token placeholder');

  // No inline <script> (only external src= scripts with empty inner content) and no inline <style>
  const scriptTags = [...indexHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptTags.length >= 1, 'index.html must reference app.js');
  for (const [, attrs, body] of scriptTags) {
    assert.match(attrs, /\bsrc=["'][^"']+["']/i, 'script tag must use src attribute');
    assert.equal(body.trim(), '', 'inline script content is forbidden under CSP');
  }
  assert.equal(/<style\b/i.test(indexHtml), false, 'inline <style> tag is forbidden under CSP');
  assert.equal(/\sstyle\s*=/i.test(indexHtml), false, 'inline style= attribute is forbidden under CSP');
  assert.equal(/\son[a-z]+\s*=/i.test(indexHtml), false, 'inline event handlers are forbidden under CSP');

  const files = listPublicFiles(PUBLIC_DIR);
  for (const file of files) {
    const rel = path.relative(PUBLIC_DIR, file);
    // Third-party vendor code is audited by licence, not by our source rules.
    if (rel.split(path.sep)[0] === 'vendor') continue;
    const content = fs.readFileSync(file, 'utf8');

    // No external URLs (http://, https://, or protocol-relative // in quotes); W3C SVG XML namespace is not a network URL
    const withoutSvgNs = content.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '');
    assert.equal(/https?:\/\//i.test(withoutSvgNs), false, `${rel} must not contain external http(s) URLs`);
    assert.equal(/["'`]\/\/[a-z0-9.-]+/i.test(withoutSvgNs), false, `${rel} must not contain protocol-relative external URLs`);

    if (file.endsWith('.js')) {
      assert.equal(/\binnerHTML\b/.test(content), false, `${rel} must never use innerHTML`);
      assert.equal(/\bouterHTML\b/.test(content), false, `${rel} must never use outerHTML`);
      assert.equal(/\binsertAdjacentHTML\b/.test(content), false, `${rel} must never use insertAdjacentHTML`);
      assert.equal(/document\.write\b/.test(content), false, `${rel} must never use document.write`);
      assert.equal(/\.setAttribute\(\s*['"]style['"]/i.test(content), false, `${rel} must not set inline style attributes`);
      assert.equal(/\sstyle\s*=/.test(content), false, `${rel} must not embed style= attributes`);
    }
  }

  // ECharts is vendored with its licence, and loaded as a plain script before the app module.
  const echartsDir = path.join(PUBLIC_DIR, 'vendor', 'echarts');
  for (const name of ['echarts.min.js', 'LICENSE', 'NOTICE']) {
    assert.ok(fs.existsSync(path.join(echartsDir, name)), `Missing vendored asset vendor/echarts/${name}`);
  }
  const echartsJs = fs.readFileSync(path.join(echartsDir, 'echarts.min.js'), 'utf8');
  assert.ok(echartsJs.length > 500000, 'echarts.min.js must be the real distribution bundle');
  assert.match(fs.readFileSync(path.join(echartsDir, 'LICENSE'), 'utf8'), /Apache License/i);
  const echartsTag = indexHtml.indexOf('vendor/echarts/echarts.min.js');
  const appTag = indexHtml.indexOf('app.js');
  assert.ok(echartsTag !== -1, 'index.html must load vendor/echarts/echarts.min.js');
  assert.ok(appTag !== -1 && echartsTag < appTag, 'ECharts must load before app.js');
  const chartsJs = fs.readFileSync(path.join(PUBLIC_DIR, 'charts.js'), 'utf8');
  assert.match(chartsJs, /echarts/i, 'charts.js must render with ECharts');

  const appJs = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  assert.match(appJs, /X-Benchmyagent-Token/, 'app.js must send X-Benchmyagent-Token header on POST');

  const appCss = fs.readFileSync(path.join(PUBLIC_DIR, 'app.css'), 'utf8');
  assert.equal(/transition\s*:\s*all\b/i.test(appCss), false, 'app.css must not use transition: all');
  assert.match(appCss, /prefers-reduced-motion/i, 'app.css must honor prefers-reduced-motion');
  assert.match(appCss, /overscroll-behavior\s*:\s*contain/i, 'app.css modals must set overscroll-behavior: contain');
});

// ---------- Pure lib.js logic tests ----------

test('lib: wilsonCI and formatting edge cases', async () => {
  const lib = await loadLib();
  assert.equal(lib.wilsonCI(0, 0), null);
  const half = lib.wilsonCI(5, 10);
  assert.ok(Array.isArray(half) && half.length === 2);
  assert.ok(half[0] > 0.2 && half[0] < 0.3);
  assert.ok(half[1] > 0.7 && half[1] < 0.8);

  const perfect = lib.wilsonCI(10, 10);
  assert.equal(perfect[1], 1);
  assert.ok(perfect[0] > 0.7);

  assert.equal(lib.fmtDuration(null), '—');
  assert.equal(lib.fmtDuration(1500), '1.5s');
  assert.equal(lib.fmtDuration(125000), '2m 05s');
  assert.equal(lib.fmtTokens(null), '—');
  assert.equal(lib.fmtTokens(1250), '1.3k');
  assert.equal(lib.fmtCost(null), 'not reported');
  assert.equal(lib.fmtCost(0.125), '$0.13');
  assert.equal(lib.fmtPct(null), '—');
  assert.equal(lib.fmtPct(0.75), '75%');
  assert.match(lib.fmtDate('2024-01-02T03:04:00Z'), /2024/, 'dates must include the year');
});

test('lib: URL hash parsing and state round-trip', async () => {
  const lib = await loadLib();

  assert.deepEqual(lib.parseHash('').route, 'runs');
  assert.deepEqual(lib.parseHash('#/').route, 'runs');
  assert.deepEqual(lib.parseHash('#/new').route, 'new');
  assert.deepEqual(lib.parseHash('#/leaderboard').route, 'leaderboard');

  const cmpParsed = lib.parseHash('#/compare?ids=run-a,run-b');
  assert.equal(cmpParsed.route, 'compare');
  assert.deepEqual(cmpParsed.ids, ['run-a', 'run-b']);

  const state = {
    mode: 'different',
    q: 'timeout.*err',
    regex: true,
    maxCost: 0.75,
    maxTime: 45,
    density: 'compact',
    charts: true,
    pictures: true,
    cmp: 'run-prev',
    hide: ['codex::gpt-5::high'],
    sort: 'claude::sonnet::',
    dir: 'desc',
    colA: 'claude::sonnet::',
    colB: 'codex::gpt-5::high',
  };
  const hash = lib.buildRunHash('run-42', state);
  const parsed = lib.parseHash(hash);
  assert.equal(parsed.route, 'run');
  assert.equal(parsed.runId, 'run-42');
  const roundTripped = lib.parseRunParams(parsed.params);
  assert.deepEqual(roundTripped, state);
});

test('lib: SSE event reducer handles live lifecycle and is idempotent on replay', async () => {
  const lib = await loadLib();
  let state = lib.createLiveRunState({ id: 'run-live', name: 'Live Test' });

  state = lib.reduceRunEvent(state, {
    t: '2026-11-30T10:00:00Z',
    type: 'run-start',
    runId: 'run-live',
    agents: [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex CLI' }],
    scenarios: [{ id: 'csv-parser', title: 'CSV parser' }],
    repeat: 2,
    total: 4,
  }, '0');

  assert.equal(state.status, 'running');
  assert.equal(state.total, 4);
  assert.equal(state.finished, 0);

  state = lib.reduceRunEvent(state, {
    t: '2026-11-30T10:00:01Z',
    type: 'attempt-start',
    agent: 'claude',
    scenario: 'csv-parser',
    rep: 1,
  }, '1');
  assert.equal(state.attempts.get('claude::csv-parser::1').state, 'running');

  state = lib.reduceRunEvent(state, {
    t: '2026-11-30T10:00:02Z',
    type: 'output',
    agent: 'claude',
    scenario: 'csv-parser',
    rep: 1,
    line: 'Editing src/csv.js',
  }, '2');
  // Replay same event id '2' must not duplicate the log line
  state = lib.reduceRunEvent(state, {
    t: '2026-11-30T10:00:02Z',
    type: 'output',
    agent: 'claude',
    scenario: 'csv-parser',
    rep: 1,
    line: 'Editing src/csv.js',
  }, '2');
  assert.deepEqual(state.logs.get('claude::csv-parser::1'), ['Editing src/csv.js']);

  state = lib.reduceRunEvent(state, {
    t: '2026-11-30T10:00:05Z',
    type: 'attempt-end',
    agent: 'claude',
    scenario: 'csv-parser',
    rep: 1,
    passed: true,
    category: 'passed',
    reason: null,
    durationMs: 4000,
    tests: { passed: 5, total: 5 },
    costUsd: 0.05,
    model: 'claude-sonnet',
    effort: 'medium',
    finished: 1,
    total: 4,
  }, '3');
  assert.equal(state.finished, 1);
  const doneAttempt = state.attempts.get('claude::csv-parser::1');
  assert.equal(doneAttempt.state, 'done');
  assert.equal(doneAttempt.passed, true);
  assert.equal(doneAttempt.model, 'claude-sonnet');
  assert.equal(doneAttempt.costUsd, 0.05);

  state = lib.reduceRunEvent(state, {
    t: '2026-11-30T10:00:10Z',
    type: 'run-end',
    runId: 'run-live',
  }, '4');
  assert.equal(state.status, 'done');

  // run-error sets failed status
  let errState = lib.createLiveRunState({ id: 'run-err' });
  errState = lib.reduceRunEvent(errState, { t: '2026-11-30T10:00:00Z', type: 'run-error', message: 'git missing' }, '0');
  assert.equal(errState.status, 'failed');
  assert.equal(errState.error, 'git missing');
});

test('lib: matrix aggregation, missing model, zero-attempt case, and sorting', async () => {
  const lib = await loadLib();

  // Zero-attempt case
  const emptyMatrix = lib.buildMatrix({
    id: 'empty-run',
    status: 'done',
    agents: [{ id: 'claude', name: 'Claude Code' }],
    scenarios: [{ id: 'csv-parser', title: 'CSV parser', category: 'parsing' }],
    attempts: [],
    references: {},
  }, []);
  assert.equal(emptyMatrix.columns.length, 1);
  assert.equal(emptyMatrix.columns[0].modelLabel, 'not reported');
  assert.equal(emptyMatrix.columns[0].passRate, null);
  assert.equal(emptyMatrix.columns[0].ci, null);
  assert.equal(emptyMatrix.columns[0].avgDurationMs, null);
  assert.equal(emptyMatrix.columns[0].totalCost, null);
  assert.equal(emptyMatrix.columns[0].totalTokens, null);

  // Full matrix with missing model & multiple reps
  const runModel = {
    id: 'run-1',
    status: 'done',
    agents: [
      { id: 'claude', name: 'Claude Code', model: 'claude-sonnet', effort: 'high' },
      { id: 'codex', name: 'Codex CLI', model: null, effort: null },
    ],
    scenarios: [
      { id: 't1', title: 'Alpha task', category: 'bugs' },
      { id: 't2', title: 'Beta task', category: 'features' },
      { id: 't3', title: 'Gamma task', category: 'perf' },
    ],
    attempts: [
      { agent: 'claude', scenario: 't1', rep: 1, state: 'done', passed: true, category: 'passed', durationMs: 2000, tests: { passed: 4, total: 4, failures: [] }, usage: { inputTokens: 100, outputTokens: 50, costUsd: 0.02 }, model: 'claude-sonnet', effort: 'high' },
      { agent: 'claude', scenario: 't2', rep: 1, state: 'done', passed: false, category: 'tests_failed', durationMs: 6000, tests: { passed: 1, total: 4, failures: ['handles empty input'] }, usage: { inputTokens: 200, outputTokens: 100, costUsd: 0.04 }, model: 'claude-sonnet', effort: 'high' },
      { agent: 'claude', scenario: 't3', rep: 1, state: 'done', passed: true, category: 'passed', durationMs: 4000, tests: { passed: 3, total: 3, failures: [] }, usage: { inputTokens: 150, outputTokens: 50, costUsd: 0.03 }, model: 'claude-sonnet', effort: 'high' },
      { agent: 'codex', scenario: 't1', rep: 1, state: 'done', passed: true, category: 'passed', durationMs: 3000, tests: { passed: 4, total: 4, failures: [] }, usage: { inputTokens: null, outputTokens: null, costUsd: null } },
      { agent: 'codex', scenario: 't2', rep: 1, state: 'done', passed: true, category: 'passed', durationMs: 5000, tests: { passed: 4, total: 4, failures: [] }, usage: { inputTokens: null, outputTokens: null, costUsd: null } },
      { agent: 'codex', scenario: 't3', rep: 1, state: 'done', passed: false, category: 'timeout', reason: 'timed out', durationMs: 120000, tests: { passed: 0, total: 3, failures: ['timed out'] }, usage: { inputTokens: null, outputTokens: null, costUsd: null } },
    ],
    references: {},
  };
  const notes = [{ agent: 'claude', scenario: 't2', rep: 1, rating: 'down', comment: 'missed edge case' }];
  const matrix = lib.buildMatrix(runModel, notes);

  const claudeCol = matrix.columns.find((c) => c.agentId === 'claude');
  const codexCol = matrix.columns.find((c) => c.agentId === 'codex');
  assert.equal(claudeCol.modelLabel, 'claude-sonnet');
  assert.equal(codexCol.modelLabel, 'not reported');
  assert.equal(claudeCol.passed, 2);
  assert.equal(claudeCol.total, 3);
  assert.ok(Math.abs(claudeCol.passRate - 2 / 3) < 1e-9);
  assert.equal(claudeCol.totalTokens, 650);
  assert.ok(Math.abs(claudeCol.totalCost - 0.09) < 1e-9);
  assert.equal(codexCol.totalCost, null);

  // Sorting by claude column ascending puts failed t2 first
  const sortedAsc = lib.sortMatrixRows(matrix.rows, claudeCol.key, 'asc');
  assert.equal(sortedAsc[0].scenario.id, 't2');
  const sortedDesc = lib.sortMatrixRows(matrix.rows, 'task', 'desc');
  assert.equal(sortedDesc[0].scenario.id, 't3');
});

test('lib: every filter mode, invalid regex, Different, maxCost/maxTime, and header total invariance', async () => {
  const lib = await loadLib();
  const runModel = {
    id: 'run-f',
    status: 'done',
    agents: [
      { id: 'claude', name: 'Claude Code', model: 'sonnet', effort: 'high' },
      { id: 'codex', name: 'Codex CLI', model: 'gpt-5', effort: 'medium' },
    ],
    scenarios: [
      { id: 't1', title: 'Both Pass', category: 'bugs' },
      { id: 't2', title: 'Disagree Task', category: 'features' },
      { id: 't3', title: 'Error Task', category: 'perf' },
    ],
    attempts: [
      { agent: 'claude', scenario: 't1', rep: 1, state: 'done', passed: true, category: 'passed', durationMs: 2000, tests: { passed: 2, total: 2, failures: [] }, usage: { costUsd: 0.01 } },
      { agent: 'codex', scenario: 't1', rep: 1, state: 'done', passed: true, category: 'passed', durationMs: 3000, tests: { passed: 2, total: 2, failures: [] }, usage: { costUsd: 0.02 } },

      { agent: 'claude', scenario: 't2', rep: 1, state: 'done', passed: true, category: 'passed', durationMs: 10000, tests: { passed: 3, total: 3, failures: [] }, usage: { costUsd: 0.10 } },
      { agent: 'codex', scenario: 't2', rep: 1, state: 'done', passed: false, category: 'tests_failed', durationMs: 40000, tests: { passed: 1, total: 3, failures: ['null byte crash'] }, usage: { costUsd: 0.80 } },

      { agent: 'claude', scenario: 't3', rep: 1, state: 'done', passed: false, category: 'agent_error', reason: 'CLI exited 1', durationMs: 5000, tests: { passed: 0, total: 2, failures: [] }, usage: { costUsd: 0.05 } },
      { agent: 'codex', scenario: 't3', rep: 1, state: 'done', passed: false, category: 'tests_failed', durationMs: 60000, tests: { passed: 0, total: 2, failures: ['bad output'] }, usage: { costUsd: 0.90 } },
    ],
  };
  const notes = [{ agent: 'codex', scenario: 't2', rep: 1, rating: 'down', comment: 'crashed' }];
  const matrix = lib.buildMatrix(runModel, notes);
  const headerSnapshot = JSON.stringify(matrix.columns);

  const fAll = lib.filterMatrix(matrix, lib.parseRunParams({ mode: 'all' }));
  assert.equal(fAll.matchedRowCount, 3);
  assert.equal(fAll.totalRowCount, 3);

  const fFail = lib.filterMatrix(matrix, lib.parseRunParams({ mode: 'failures' }));
  assert.deepEqual(fFail.rows.map((r) => r.scenario.id), ['t2', 't3']);

  const fPass = lib.filterMatrix(matrix, lib.parseRunParams({ mode: 'passes' }));
  assert.deepEqual(fPass.rows.map((r) => r.scenario.id), ['t1', 't2']);

  const fErr = lib.filterMatrix(matrix, lib.parseRunParams({ mode: 'errors' }));
  assert.deepEqual(fErr.rows.map((r) => r.scenario.id), ['t3']);

  const fDiff = lib.filterMatrix(matrix, lib.parseRunParams({ mode: 'different' }));
  assert.deepEqual(fDiff.rows.map((r) => r.scenario.id), ['t2']);

  const fRated = lib.filterMatrix(matrix, lib.parseRunParams({ mode: 'rated' }));
  assert.deepEqual(fRated.rows.map((r) => r.scenario.id), ['t2']);

  // Search matches failure text
  const fSearch = lib.filterMatrix(matrix, lib.parseRunParams({ q: 'null byte' }));
  assert.deepEqual(fSearch.rows.map((r) => r.scenario.id), ['t2']);
  assert.equal(fSearch.searchError, null);

  // Regex search & invalid regex handling
  const fRegexOk = lib.filterMatrix(matrix, lib.parseRunParams({ q: 'exited\\s+1', regex: '1' }));
  assert.deepEqual(fRegexOk.rows.map((r) => r.scenario.id), ['t3']);
  assert.equal(fRegexOk.searchError, null);

  const fRegexBad = lib.filterMatrix(matrix, lib.parseRunParams({ q: '[unclosed(', regex: '1' }));
  assert.ok(fRegexBad.searchError && fRegexBad.searchError.length > 0, 'invalid regex must produce a clear error message');
  assert.equal(fRegexBad.matchedRowCount, 3, 'invalid regex must not crash or hide all rows');

  // maxCost and maxTime (seconds)
  const fCost = lib.filterMatrix(matrix, lib.parseRunParams({ maxCost: '0.03' }));
  assert.deepEqual(fCost.rows.map((r) => r.scenario.id), ['t1']);
  const fTime = lib.filterMatrix(matrix, lib.parseRunParams({ maxTime: '4' }));
  assert.deepEqual(fTime.rows.map((r) => r.scenario.id), ['t1']);

  // Header totals must remain untouched after all filters
  assert.equal(JSON.stringify(matrix.columns), headerSnapshot);
});

test('lib: compareColumns badges (gained/lost/same) and leaderboard low-sample rules', async () => {
  const lib = await loadLib();

  const base = lib.buildMatrix({
    id: 'run-new',
    agents: [{ id: 'claude', name: 'Claude', model: 'sonnet', effort: 'high' }],
    scenarios: [
      { id: 's1', title: 'S1' },
      { id: 's2', title: 'S2' },
      { id: 's3', title: 'S3' },
    ],
    attempts: [
      { agent: 'claude', scenario: 's1', rep: 1, state: 'done', passed: true },
      { agent: 'claude', scenario: 's2', rep: 1, state: 'done', passed: false },
      { agent: 'claude', scenario: 's3', rep: 1, state: 'done', passed: true },
    ],
  });
  const other = lib.buildMatrix({
    id: 'run-old',
    agents: [{ id: 'claude', name: 'Claude', model: 'sonnet', effort: 'high' }],
    scenarios: [
      { id: 's1', title: 'S1' },
      { id: 's2', title: 'S2' },
      { id: 's3', title: 'S3' },
    ],
    attempts: [
      { agent: 'claude', scenario: 's1', rep: 1, state: 'done', passed: false },
      { agent: 'claude', scenario: 's2', rep: 1, state: 'done', passed: true },
      { agent: 'claude', scenario: 's3', rep: 1, state: 'done', passed: true },
    ],
  });
  const cmp = lib.compareColumns(base, other);
  assert.equal(cmp.get('s1::claude::sonnet::high').status, 'gained');
  assert.equal(cmp.get('s2::claude::sonnet::high').status, 'lost');
  assert.equal(cmp.get('s3::claude::sonnet::high').status, 'same');

  // Leaderboard: excludes builtin and non-done runs; flags low sample < 5 tasks x 3 repeats
  const fiveTasks = ['t1', 't2', 't3', 't4', 't5'];
  const fullAttempts = [];
  for (const s of fiveTasks) {
    for (let rep = 1; rep <= 3; rep++) {
      fullAttempts.push({ agent: 'claude', scenario: s, rep, passed: true, durationMs: 1000, usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.01 }, model: 'sonnet', effort: 'high' });
    }
  }
  const lb = lib.buildLeaderboard([
    {
      id: 'done-full',
      status: 'done',
      agents: [
        { id: 'claude', name: 'Claude Code', builtin: false, model: 'sonnet', effort: 'high' },
        { id: 'oracle', name: 'Oracle', builtin: true },
      ],
      attempts: [
        ...fullAttempts,
        { agent: 'oracle', scenario: 't1', rep: 1, passed: true, durationMs: 10, usage: {} },
      ],
    },
    {
      id: 'done-small',
      status: 'done',
      agents: [{ id: 'codex', name: 'Codex CLI', builtin: false }],
      attempts: [
        { agent: 'codex', scenario: 't1', rep: 1, passed: false, durationMs: 2000, usage: {} },
      ],
    },
    {
      id: 'still-running',
      status: 'running',
      agents: [{ id: 'codex', name: 'Codex CLI', builtin: false }],
      attempts: [
        { agent: 'codex', scenario: 't1', rep: 1, passed: true, durationMs: 500, usage: {} },
      ],
    },
  ]);

  assert.equal(lb.some((e) => e.agentId === 'oracle'), false, 'built-in agents must be excluded');
  const claudeLb = lb.find((e) => e.agentId === 'claude');
  const codexLb = lb.find((e) => e.agentId === 'codex');
  assert.equal(claudeLb.attempts, 15);
  assert.equal(claudeLb.uniqueTasks, 5);
  assert.equal(claudeLb.lowSample, false);
  assert.equal(codexLb.attempts, 1);
  assert.equal(codexLb.lowSample, true);
  assert.equal(codexLb.modelLabel, 'not reported');
});

test('lib: CSV cell neutralisation (= + - @) and export', async () => {
  const lib = await loadLib();
  assert.equal(lib.neutralizeCsvCell('=CMD()'), "'=CMD()");
  assert.equal(lib.neutralizeCsvCell('+1+1'), "'+1+1");
  assert.equal(lib.neutralizeCsvCell('-1+1'), "'-1+1");
  assert.equal(lib.neutralizeCsvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(lib.neutralizeCsvCell('normal, value'), '"normal, value"');

  const matrix = lib.buildMatrix({
    id: 'csv-run',
    agents: [{ id: 'claude', name: '=EvilAgent', model: 'sonnet', effort: '' }],
    scenarios: [{ id: 's1', title: '@task-1', category: '+cat' }],
    attempts: [
      { agent: 'claude', scenario: 's1', rep: 1, state: 'done', passed: false, category: 'tests_failed', durationMs: 1000, tests: { passed: 0, total: 1, failures: ['-bad test'] } },
    ],
  });
  const csv = lib.exportMatrixCsv(matrix, matrix.columns, 'csv-run');
  assert.match(csv, /'=EvilAgent/);
  assert.match(csv, /'@task-1/);
  assert.match(csv, /'\+cat/);
  assert.match(csv, /'-bad test/);
});

// ---------- Fixture server + SSE + static serving test ----------

test('fixture server serves public UI, never injects a token, and streams SSE events', async (t) => {
  const TEST_TOKEN = 'test-benchmyagent-token-123';
  let savedNote = null;
  let savedName = null;
  let stopped = false;

  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/api/agents') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([
        { id: 'claude', name: 'Claude Code', version: null, builtin: false, supportsEffort: true, installed: true },
        { id: 'oracle', name: 'Oracle (reference solution)', version: null, builtin: true, supportsEffort: false, installed: true },
      ]));
    }
    if (req.method === 'GET' && url.pathname === '/api/runs') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 'r1', name: savedName || 'Fixture Run', status: 'running', startedAt: '2026-11-30T10:00:00Z', finishedAt: null, agents: [{ id: 'claude', name: 'Claude Code', model: null, effort: null }], scenarios: ['csv-parser'], repeat: 1, passed: 0, errors: 0, attempts: 1, finished: 0, total: 1, costUsd: null }]));
    }
    if (req.method === 'GET' && url.pathname === '/api/runs/r1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'running', name: savedName || 'Fixture Run', events: [], report: null, notes: savedNote ? [savedNote] : [] }));
    }
    if (req.method === 'GET' && url.pathname === '/api/runs/r1/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const events = [
        { t: '2026-11-30T10:00:00Z', type: 'run-start', runId: 'r1', agents: [{ id: 'claude', name: 'Claude Code' }], scenarios: [{ id: 'csv-parser', title: 'CSV Parser' }], repeat: 1, total: 1 },
        { t: '2026-11-30T10:00:01Z', type: 'attempt-start', agent: 'claude', scenario: 'csv-parser', rep: 1 },
        { t: '2026-11-30T10:00:02Z', type: 'output', agent: 'claude', scenario: 'csv-parser', rep: 1, line: 'Working...' },
        { t: '2026-11-30T10:00:03Z', type: 'attempt-end', agent: 'claude', scenario: 'csv-parser', rep: 1, passed: true, category: 'passed', reason: null, durationMs: 2000, tests: { passed: 3, total: 3 }, costUsd: 0.01, model: 'sonnet', effort: null, finished: 1, total: 1 },
        { t: '2026-11-30T10:00:04Z', type: 'run-end', runId: 'r1' },
      ];
      events.forEach((ev, idx) => {
        res.write(`id: ${idx}\ndata: ${JSON.stringify(ev)}\n\n`);
      });
      res.end();
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/runs/r1/')) {
      if (req.headers['x-benchmyagent-token'] !== TEST_TOKEN) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'bad token' }));
      }
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const data = JSON.parse(body || '{}');
        if (url.pathname.endsWith('/notes')) savedNote = data;
        if (url.pathname.endsWith('/name')) savedName = data.name;
        if (url.pathname.endsWith('/stop')) stopped = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
      return;
    }

    const relPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const filePath = path.join(PUBLIC_DIR, relPath);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      return res.end('not found');
    }
    const ext = path.extname(filePath);
    const body = fs.readFileSync(filePath, 'utf8');
    res.writeHead(200, {
      'Content-Type': mime[ext] || 'application/octet-stream',
      'Content-Security-Policy': "default-src 'self'",
    });
    res.end(body);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const htmlRes = await fetch(`${base}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.equal(html.includes(TEST_TOKEN), false, 'served HTML must not contain the token');
  assert.equal(html.includes('__TOKEN__'), false, 'served HTML must not contain a token placeholder');

  for (const asset of ['/app.css', '/app.js', '/lib.js']) {
    const r = await fetch(`${base}${asset}`);
    assert.equal(r.status, 200, `asset ${asset} must be served`);
  }

  // Feed SSE stream from fixture server into lib.js reducer
  const lib = await loadLib();
  const sseText = await (await fetch(`${base}/api/runs/r1/events`)).text();
  let state = lib.createLiveRunState({ id: 'r1', name: 'Fixture Run' });
  for (const chunk of sseText.split('\n\n').filter(Boolean)) {
    const idLine = chunk.split('\n').find((l) => l.startsWith('id:'));
    const dataLine = chunk.split('\n').find((l) => l.startsWith('data:'));
    if (dataLine) {
      const ev = JSON.parse(dataLine.slice(5).trim());
      state = lib.reduceRunEvent(state, ev, idLine ? idLine.slice(3).trim() : null);
    }
  }
  assert.equal(state.status, 'done');
  assert.equal(state.finished, 1);
  assert.equal(state.attempts.get('claude::csv-parser::1').passed, true);

  // Verify token-authenticated POST endpoints
  const noteRes = await fetch(`${base}/api/runs/r1/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Benchmyagent-Token': TEST_TOKEN },
    body: JSON.stringify({ agent: 'claude', scenario: 'csv-parser', rep: 1, rating: 'up', comment: 'clean fix' }),
  });
  assert.equal(noteRes.status, 200);
  assert.equal(savedNote.rating, 'up');

  const nameRes = await fetch(`${base}/api/runs/r1/name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Benchmyagent-Token': TEST_TOKEN },
    body: JSON.stringify({ name: 'Renamed Run' }),
  });
  assert.equal(nameRes.status, 200);
  assert.equal(savedName, 'Renamed Run');

  const stopRes = await fetch(`${base}/api/runs/r1/stop`, {
    method: 'POST',
    headers: { 'X-Benchmyagent-Token': TEST_TOKEN },
  });
  assert.equal(stopRes.status, 200);
  assert.equal(stopped, true);
});

// ---------- Minimal Mock DOM Harness for app.js tests ----------

function createMockDom(initialHash = '#/runs', { platform = 'Win32', token = 'tok-1' } = {}) {
  class MockNode {
    constructor(nodeType, text = '') {
      this.nodeType = nodeType;
      this.textContent = text;
      this.parentNode = null;
    }
  }
  class MockElement extends MockNode {
    constructor(tagName) {
      super(1);
      this.tagName = tagName.toUpperCase();
      this.attributes = new Map();
      this.childrenList = [];
      this.listeners = new Map();
      this._text = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.open = false;
      this.selected = false;
    }
    get id() { return this.attributes.get('id') || ''; }
    set id(v) { this.attributes.set('id', String(v)); }
    get className() { return this.attributes.get('class') || ''; }
    set className(v) { this.attributes.set('class', String(v)); }
    get childNodes() { return this.childrenList; }
    get children() { return this.childrenList.filter((c) => c.nodeType === 1); }
    get textContent() {
      if (!this.childrenList.length) return this._text;
      return this.childrenList.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.childrenList = [];
      this._text = v == null ? '' : String(v);
    }
    setAttribute(k, v) {
      this.attributes.set(String(k), String(v));
      if (String(k) === 'id' && typeof byId !== 'undefined') byId.set(String(v), this);
    }
    getAttribute(k) { return this.attributes.has(String(k)) ? this.attributes.get(String(k)) : null; }
    hasAttribute(k) { return this.attributes.has(String(k)); }
    removeAttribute(k) { this.attributes.delete(String(k)); }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    }
    removeEventListener(ev, fn) {
      const list = this.listeners.get(ev);
      if (list) this.listeners.set(ev, list.filter((x) => x !== fn));
    }
    dispatchEvent(ev) {
      ev.target = ev.target || this;
      ev.defaultPrevented = false;
      if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
      for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
      return !ev.defaultPrevented;
    }
    click() {
      if (this.tagName === 'INPUT' && this.getAttribute('type') === 'checkbox') {
        this.checked = !this.checked;
        this.dispatchEvent({ type: 'change', target: this });
      } else {
        this.dispatchEvent({ type: 'click', target: this });
      }
    }
    focus() { document.activeElement = this; }
    blur() { if (document.activeElement === this) document.activeElement = null; }
    setSelectionRange() {}
    showModal() { this.open = true; }
    close() { this.open = false; this.dispatchEvent({ type: 'close' }); }
    remove() {
      if (this.parentNode) {
        this.parentNode.childrenList = this.parentNode.childrenList.filter((c) => c !== this);
        this.parentNode = null;
      }
    }
    append(...nodes) {
      for (const n of nodes) {
        if (n instanceof MockNode) {
          n.parentNode = this;
          this.childrenList.push(n);
        } else {
          // Real DOM converts null/undefined/primitives via String(n)
          const tn = new MockNode(3, String(n));
          tn.parentNode = this;
          this.childrenList.push(tn);
        }
      }
    }
    replaceChildren(...nodes) {
      this.childrenList = [];
      this._text = '';
      this.append(...nodes);
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      const parts = sel.trim().split(/\s+/);
      const matchPart = (el, part) => {
        if (part.startsWith('#')) return el.id === part.slice(1);
        if (part.startsWith('.')) return el.className.split(/\s+/).includes(part.slice(1));
        const m = part.match(/^([a-z0-9]+)?(?:\.([a-z0-9_-]+))?(?:\[([^\]]+)\])?$/i);
        if (!m) return false;
        if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
        if (m[2] && !el.className.split(/\s+/).includes(m[2])) return false;
        if (m[3]) {
          const [ak, av] = m[3].split('=');
          if (av !== undefined) return el.getAttribute(ak) === av.replace(/^["']|["']$/g, '');
          return el.hasAttribute(ak);
        }
        return true;
      };
      const findMatching = (root, part) => {
        const out = [];
        const walk = (el) => {
          for (const c of el.children) {
            if (matchPart(c, part)) out.push(c);
            walk(c);
          }
        };
        walk(root);
        return out;
      };
      let current = [this];
      for (const p of parts) {
        const next = [];
        for (const node of current) next.push(...findMatching(node, p));
        current = next;
      }
      return [...new Set(current)];
    }
  }

  const byId = new Map();
  const makeEl = (tag, id, attrs = {}) => {
    const el = new MockElement(tag);
    if (id) {
      el.id = id;
      byId.set(id, el);
    }
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };

  const docEl = makeEl('html');
  const body = makeEl('body');
  const themeMeta = makeEl('meta', null, { name: 'theme-color', content: '#f7f7f8' });
  const topnav = makeEl('nav', null, { class: 'topnav' });
  for (const nav of ['runs', 'new', 'leaderboard', 'compare']) {
    topnav.append(makeEl('a', null, { href: `#/${nav}`, 'data-nav': nav }));
  }
  const pickerBtn = makeEl('button', 'run-picker-btn');
  const pickerKbd = makeEl('kbd', 'picker-kbd', { class: 'kbd' });
  pickerKbd.textContent = '⌘K';
  pickerBtn.append(pickerKbd);
  const mainEl = makeEl('main', 'main');
  const liveStatus = makeEl('div', 'live-status');
  const connBanner = makeEl('div', 'conn-banner');
  const connBannerText = makeEl('span', 'conn-banner-text');
  const connRetryBtn = makeEl('button', 'conn-retry-btn');
  const themeSelect = makeEl('select', 'theme-select');
  const cellDialog = makeEl('dialog', 'cell-dialog');
  const cellDialogTitle = makeEl('h2', 'cell-dialog-title');
  const cellDialogSub = makeEl('p', 'cell-dialog-sub');
  const cellDialogTabs = makeEl('div', 'cell-dialog-tabs', { role: 'tablist' });
  const cellDialogBody = makeEl('div', 'cell-dialog-body', { role: 'tabpanel', tabindex: '0' });
  const cellDialogClose = makeEl('button', 'cell-dialog-close');
  const repPrevBtn = makeEl('button', 'rep-prev-btn');
  const repNextBtn = makeEl('button', 'rep-next-btn');
  const repLabel = makeEl('span', 'rep-label');
  const noteForm = makeEl('form', 'cell-note-form');
  const noteUpBtn = makeEl('button', 'note-up-btn');
  const noteDownBtn = makeEl('button', 'note-down-btn');
  const noteComment = makeEl('input', 'note-comment');
  const noteSaveBtn = makeEl('button', 'note-save-btn');
  const noteStatus = makeEl('span', 'note-status');
  const pickerDialog = makeEl('dialog', 'picker-dialog');
  const pickerCloseBtn = makeEl('button', 'picker-close-btn');
  const pickerSearch = makeEl('input', 'picker-search');
  const pickerList = makeEl('ul', 'picker-list', { role: 'listbox' });
  const confirmDialog = makeEl('dialog', 'confirm-dialog');
  const confirmTitle = makeEl('h2', 'confirm-dialog-title');
  const confirmBody = makeEl('p', 'confirm-dialog-body');
  const confirmCancelBtn = makeEl('button', 'confirm-cancel-btn');
  const confirmOkBtn = makeEl('button', 'confirm-ok-btn');
  const skipLink = makeEl('a', null, { class: 'skip-link', href: '#main' });
  skipLink.textContent = 'Skip to main content';

  body.append(skipLink, topnav, pickerBtn, mainEl, liveStatus, connBanner, connBannerText, connRetryBtn, themeSelect, cellDialog, pickerDialog, confirmDialog);

  let activeElement = null;
  const document = {
    title: 'benchmyagent',
    documentElement: docEl,
    body,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement(tag) { return new MockElement(tag); },
    createElementNS(_ns, tag) { return new MockElement(tag); },
    createTextNode(txt) { return new MockNode(3, String(txt)); },
    getElementById(id) {
      if (byId.has(id)) return byId.get(id);
      const walk = (el) => {
        for (const c of el.children) {
          if (c.id === id) return c;
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(body);
    },
    querySelector(sel) {
      if (sel.includes('theme-color')) return themeMeta;
      return body.querySelector(sel);
    },
    querySelectorAll(sel) { return body.querySelectorAll(sel); },
  };

  const windowListeners = new Map();
  const locationObj = {
    pathname: '/',
    search: token ? `?token=${encodeURIComponent(token)}` : '',
    hash: initialHash,
  };
  const windowObj = {
    location: locationObj,
    innerWidth: 1280,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(ev, fn) {
      if (!windowListeners.has(ev)) windowListeners.set(ev, []);
      windowListeners.get(ev).push(fn);
    },
    dispatchEvent(ev) {
      ev.target = ev.target || windowObj;
      ev.defaultPrevented = false;
      if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
      for (const fn of [...(windowListeners.get(ev.type) || [])]) fn(ev);
      return !ev.defaultPrevented;
    },
  };
  const historyObj = {
    replaceState(_s, _t, url) {
      const resolved = new URL(String(url || ''), 'http://127.0.0.1/');
      locationObj.pathname = resolved.pathname;
      locationObj.search = resolved.search;
      locationObj.hash = resolved.hash;
    },
  };
  const sessionData = new Map();
  const sessionStorageObj = {
    getItem: (k) => (sessionData.has(String(k)) ? sessionData.get(String(k)) : null),
    setItem: (k, v) => sessionData.set(String(k), String(v)),
    removeItem: (k) => sessionData.delete(String(k)),
  };
  const navigatorObj = { platform, userAgent: platform };
  const setHash = (next) => {
    windowObj.location.hash = next;
    windowObj.dispatchEvent({ type: 'hashchange' });
  };
  return {
    document,
    window: windowObj,
    history: historyObj,
    navigator: navigatorObj,
    sessionStorage: sessionStorageObj,
    mainEl,
    body,
    pickerKbd,
    skipLink,
    setHash,
  };
}

async function mountApp({ hash = '#/runs', routes = {}, platform = 'Win32', token = 'tok-1' } = {}) {
  const lib = await loadLib();
  const dom = createMockDom(hash, { platform, token });
  const chartsCode = fs.readFileSync(path.join(PUBLIC_DIR, 'charts.js'), 'utf8')
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?function)/gm, '');
  const chartsMod = { exports: {} };
  vm.runInNewContext(`${chartsCode}\nmodule.exports = { renderSolveRateChart, renderCostChart, renderTimeChart, renderSolveVsCostChart, renderSolveVsTimeChart, refreshChartTheme };`, {
    module: chartsMod,
    exports: chartsMod.exports,
    document: dom.document,
    ...lib,
    Math,
    Number,
    String,
    Array,
    Object,
  });

  const appCode = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8')
    .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*/gm, '');

  const fetchCalls = [];
  const fetchMock = async (url, options = {}) => {
    const key = String(url);
    fetchCalls.push({ url: key, options });
    if (routes[key] === undefined) {
      return { ok: false, status: 404, json: async () => ({ error: 'not found' }), text: async () => 'not found' };
    }
    const val = typeof routes[key] === 'function' ? await routes[key](key, options) : routes[key];
    if (val && val.__httpError) {
      return {
        ok: false,
        status: val.status || 500,
        json: async () => ({ error: val.error || `Request failed (${val.status || 500})` }),
        text: async () => '',
      };
    }
    return { ok: true, status: 200, json: async () => val, text: async () => (typeof val === 'string' ? val : String(val)) };
  };

  const eventSources = [];
  class MockEventSource {
    constructor(url) {
      this.url = String(url);
      this.closed = false;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      eventSources.push(this);
    }
    close() { this.closed = true; }
    emit(ev, id = '') {
      if (this.closed) return;
      if (this.onmessage) this.onmessage({ data: JSON.stringify(ev), lastEventId: id == null ? '' : String(id) });
    }
    open() {
      if (!this.closed && this.onopen) this.onopen({});
    }
    error() {
      if (!this.closed && this.onerror) this.onerror({});
    }
  }

  let clockNow = 0;
  let nextTimerId = 1;
  const timers = new Map();
  const schedule = (fn, ms, repeat) => {
    const id = nextTimerId++;
    const delay = Math.max(1, Number(ms) || 0);
    timers.set(id, { fn, at: clockNow + delay, interval: repeat ? delay : null });
    return id;
  };
  const clearTimer = (id) => { timers.delete(id); };
  const clock = {
    setTimeout: (fn, ms) => schedule(fn, ms, false),
    setInterval: (fn, ms) => schedule(fn, ms, true),
    clearTimeout: clearTimer,
    clearInterval: clearTimer,
    pending: () => timers.size,
    now: () => clockNow,
    advance: async (ms) => {
      const end = clockNow + Math.max(0, Number(ms) || 0);
      for (;;) {
        let dueId = null;
        let due = null;
        for (const [id, t] of timers) {
          if (t.at <= end && (!due || t.at < due.at)) {
            dueId = id;
            due = t;
          }
        }
        if (!due) break;
        clockNow = due.at;
        if (due.interval) due.at += due.interval;
        else timers.delete(dueId);
        due.fn();
        for (let i = 0; i < 10; i++) await Promise.resolve();
      }
      clockNow = end;
    },
  };

  const flush = async (n = 80) => {
    for (let i = 0; i < n; i++) await Promise.resolve();
  };

  const ctx = {
    ...lib,
    ...chartsMod.exports,
    document: dom.document,
    window: dom.window,
    history: dom.history,
    navigator: dom.navigator,
    sessionStorage: dom.sessionStorage,
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: fetchMock,
    EventSource: MockEventSource,
    URL,
    URLSearchParams,
    Blob: class {},
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Error,
    Promise,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
  };
  vm.runInNewContext(appCode, ctx);
  await flush();
  return { ...dom, ctx, clock, fetchCalls, eventSources, flush };
}

function collectTextNodes(node, out = []) {
  if (node.nodeType === 3) out.push(node.textContent);
  for (const c of node.childrenList || []) collectTextNodes(c, out);
  return out;
}

// ---------- Tests for UI Defects 1-14 ----------

test('UI (1): run page renders no literal "null" text nodes when progressStrip and chartsStrip are null', async () => {
  const { mainEl } = await mountApp({
    hash: '#/runs/run-1?charts=0',
    routes: {
      '/api/runs': [{ id: 'run-1', name: 'Null Check Run', status: 'done', agents: [{ id: 'claude', name: 'Claude Code' }], scenarios: ['s1'], repeat: 1, passed: 1, errors: 0, attempts: 1, finished: 1, total: 1, costUsd: null }],
      '/api/runs/run-1': {
        id: 'run-1',
        name: 'Null Check Run',
        status: 'done',
        report: {
          runId: 'run-1',
          startedAt: '2026-11-30T10:00:00Z',
          finishedAt: '2026-11-30T10:01:00Z',
          config: { repeat: 1 },
          agents: [{ id: 'claude', name: 'Claude Code', model: 'sonnet' }],
          scenarios: [{ id: 's1', title: 'Task One', category: 'bugs' }],
          attempts: [{ agent: 'claude', scenario: 's1', rep: 1, passed: true, category: 'passed', durationMs: 1000, tests: { passed: 1, total: 1, failures: [] }, usage: { costUsd: null } }],
          references: {},
        },
        notes: [],
      },
    },
  });
  const textNodes = collectTextNodes(mainEl);
  assert.equal(textNodes.includes('null'), false, `Found literal "null" text node in run page: ${JSON.stringify(textNodes)}`);
});

test('UI (2): #/new selects none by default, hides non-installed in closed details, separates built-ins, shows formula', async () => {
  const { mainEl } = await mountApp({
    hash: '#/new',
    routes: {
      '/api/agents': [
        { id: 'claude', name: 'Claude Code', version: '2.1.0', builtin: false, supportsEffort: true, installed: true },
        { id: 'codex', name: 'Codex CLI', version: null, builtin: false, supportsEffort: true, installed: false },
        { id: 'oracle', name: 'Oracle', version: null, builtin: true, supportsEffort: false, installed: true },
      ],
      '/api/scenarios': [
        { id: 's1', title: 'S1', category: 'bugs', difficulty: 'easy', suites: ['quick'] },
        { id: 's2', title: 'S2', category: 'perf', difficulty: 'medium', suites: ['quick'] },
      ],
    },
  });

  const agentCbs = mainEl.querySelectorAll('input[type="checkbox"]').filter((el) => el.id.startsWith('ag-cb-'));
  assert.ok(agentCbs.length >= 2);
  assert.equal(agentCbs.some((cb) => cb.checked), false, 'no agent should be preselected by default');

  const closedDetails = mainEl.querySelectorAll('details').find((d) => !d.open && d.textContent.includes('Codex CLI'));
  assert.ok(closedDetails, 'not-installed agents must live in a closed <details> list');

  const builtinGroup = mainEl.querySelector('.agent-group-builtin');
  assert.ok(builtinGroup && builtinGroup.textContent.includes('Oracle'), 'built-ins must be in their own group');

  const formula = mainEl.querySelector('#new-total-attempts');
  assert.ok(formula, 'attempts formula must be rendered');
  assert.match(formula.textContent, /0 agents × 2 tasks × 1 repeats = 0/);

  const claudeCb = mainEl.querySelector('#ag-cb-claude');
  claudeCb.click();
  assert.match(mainEl.querySelector('#new-total-attempts').textContent, /1 agents × 2 tasks × 1 repeats = 2/);
});

test('UI (3): leaderboard excludes error attempts from solve rate, handles zero valid runs, low-sample unranked, ties share rank, links runs', async () => {
  const lib = await loadLib();
  const mkAttempts = (agent, count, passedCount, errCount = 0) => {
    const list = [];
    for (let i = 0; i < count; i++) {
      list.push({
        agent,
        scenario: `t${(i % 5) + 1}`,
        rep: Math.floor(i / 5) + 1,
        passed: i < passedCount,
        category: i < passedCount ? 'passed' : 'tests_failed',
        durationMs: 1000,
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.01 },
        model: 'm1',
      });
    }
    for (let j = 0; j < errCount; j++) {
      list.push({
        agent,
        scenario: `t${(j % 5) + 1}`,
        rep: 99 + j,
        passed: false,
        category: j % 2 === 0 ? 'agent_error' : 'timeout',
        durationMs: 500,
        usage: { costUsd: null },
        model: 'm1',
      });
    }
    return list;
  };

  const lb = lib.buildLeaderboard([
    {
      id: 'run-alpha',
      status: 'done',
      agents: [
        { id: 'claude', name: 'Claude Code', builtin: false, model: 'm1' },
        { id: 'gemini', name: 'Gemini CLI', builtin: false, model: 'm1' },
        { id: 'codex', name: 'Codex CLI', builtin: false, model: 'm1' },
        { id: 'qwen', name: 'Qwen Code', builtin: false, model: 'm1' },
        { id: 'aider', name: 'Aider', builtin: false, model: 'm1' },
      ],
      attempts: [
        ...mkAttempts('claude', 15, 12, 5), // 12/15 = 80%, 5 errors
        ...mkAttempts('gemini', 15, 12, 0), // 12/15 = 80%, tie rank 1
        ...mkAttempts('codex', 15, 9, 0),   // 9/15 = 60%, rank 3
        ...mkAttempts('qwen', 3, 3, 2),     // low sample -> rank null
        ...mkAttempts('aider', 0, 0, 4),    // 0 valid attempts -> no valid runs, unranked
      ],
    },
  ]);

  const byId = new Map(lb.map((e) => [e.agentId, e]));
  assert.equal(byId.get('claude').attempts, 15);
  assert.equal(byId.get('claude').errors, 5);
  assert.ok(Math.abs(byId.get('claude').solveRate - 0.8) < 1e-9);
  assert.equal(byId.get('claude').rank, 1);
  assert.equal(byId.get('gemini').rank, 1, 'tied agents must share rank');
  assert.equal(byId.get('codex').rank, 3, 'next rank after 2-way tie for 1st must be 3');
  assert.equal(byId.get('qwen').lowSample, true);
  assert.equal(byId.get('qwen').rank, null, 'low-sample rows must not get a rank number');
  assert.equal(byId.get('aider').attempts, 0);
  assert.equal(byId.get('aider').errors, 4);
  assert.equal(byId.get('aider').solveRate, null);
  assert.equal(byId.get('aider').rank, null);
  assert.deepEqual(byId.get('claude').runIds, ['run-alpha']);
  assert.equal(lb[lb.length - 1].agentId, 'aider', 'zero-valid-attempts row sits unranked at bottom');

  const { mainEl } = await mountApp({
    hash: '#/leaderboard',
    routes: {
      '/api/runs': [{ id: 'run-alpha', name: 'Alpha', status: 'done' }],
      '/api/runs/run-alpha': {
        id: 'run-alpha',
        status: 'done',
        report: {
          runId: 'run-alpha',
          config: { repeat: 3 },
          agents: [
            { id: 'claude', name: 'Claude Code', builtin: false, model: 'm1' },
            { id: 'aider', name: 'Aider', builtin: false, model: 'm1' },
          ],
          scenarios: ['t1', 't2', 't3', 't4', 't5'].map((id) => ({ id, title: id })),
          attempts: [...mkAttempts('claude', 15, 12, 2), ...mkAttempts('aider', 0, 0, 3)],
        },
        notes: [],
      },
    },
  });

  const headers = mainEl.querySelectorAll('thead th').map((th) => th.textContent);
  assert.ok(headers.some((h) => h.includes('Errors')), 'Leaderboard must have Errors column');
  assert.ok(mainEl.textContent.includes('no valid runs'), 'Zero valid attempts row must say no valid runs');
  const runLinks = mainEl.querySelectorAll('tbody a').map((a) => a.getAttribute('href'));
  assert.ok(runLinks.some((href) => href === '#/runs/run-alpha'), 'Leaderboard rows must link to runs');
});

test('UI (4) & (10): null cost/tokens show em dash + sr-only "not reported" (never $0.00), built-ins show "no AI"', async () => {
  const lib = await loadLib();
  const matrix = lib.buildMatrix({
    id: 'm-builtin',
    agents: [
      { id: 'oracle', name: 'Oracle', builtin: true },
      { id: 'codex', name: 'Codex CLI', builtin: false },
    ],
    scenarios: [{ id: 's1', title: 'S1' }],
    attempts: [
      { agent: 'oracle', scenario: 's1', rep: 1, state: 'done', passed: true, durationMs: 10, usage: { inputTokens: null, outputTokens: null, costUsd: null } },
      { agent: 'codex', scenario: 's1', rep: 1, state: 'done', passed: true, durationMs: 1000, usage: { inputTokens: null, outputTokens: null, costUsd: null } },
    ],
  });
  assert.equal(matrix.columns.find((c) => c.agentId === 'oracle').modelLabel, 'no AI');
  assert.equal(matrix.columns.find((c) => c.agentId === 'codex').modelLabel, 'not reported');

  const { mainEl } = await mountApp({
    hash: '#/runs',
    routes: {
      '/api/runs': [{
        id: 'r-null',
        name: 'Null Cost Run',
        status: 'done',
        startedAt: '2026-11-30T10:00:00Z',
        finishedAt: '2026-11-30T10:01:00Z',
        agents: [{ id: 'codex', name: 'Codex CLI' }],
        scenarios: ['s1'],
        repeat: 1,
        passed: 1,
        errors: 0,
        attempts: 1,
        finished: 1,
        total: 1,
        costUsd: null,
      }],
    },
  });
  assert.equal(mainEl.textContent.includes('$0.00'), false, 'null cost must never render as $0.00');
  const srOnlyNodes = mainEl.querySelectorAll('.sr-only').map((el) => el.textContent);
  assert.ok(srOnlyNodes.includes('not reported'), 'null cost must include sr-only "not reported" label');
  assert.ok(mainEl.textContent.includes('—'), 'null cost must display em dash');
});

test('UI (5): stopped partial run shows X/Y of N planned and "partial" label instead of 100%', async () => {
  const { mainEl } = await mountApp({
    hash: '#/runs',
    routes: {
      '/api/runs': [{
        id: 'r-stop',
        name: 'Stopped Run',
        status: 'stopped',
        startedAt: '2026-11-30T10:00:00Z',
        finishedAt: '2026-11-30T10:01:00Z',
        agents: [{ id: 'claude', name: 'Claude Code' }],
        scenarios: ['s1', 's2', 's3', 's4', 's5'],
        repeat: 3,
        passed: 1,
        errors: 0,
        attempts: 1,
        finished: 1,
        total: 15,
        costUsd: 0.02,
      }],
    },
  });
  assert.ok(mainEl.textContent.includes('1/1 of 15 planned'), `Expected "1/1 of 15 planned", got: ${mainEl.textContent}`);
  assert.ok(mainEl.textContent.includes('partial'), 'Expected partial label');
  assert.equal(mainEl.textContent.includes('100%'), false, 'Stopped partial run must not show 100%');
});

test('UI (7) & (8): run page sets document.title to run name or id, and charts open by default for finished runs', async () => {
  const { document, mainEl } = await mountApp({
    hash: '#/runs/run-named',
    routes: {
      '/api/runs': [{ id: 'run-named', name: 'My Named Benchmark', status: 'done' }],
      '/api/runs/run-named': {
        id: 'run-named',
        name: 'My Named Benchmark',
        status: 'done',
        report: {
          runId: 'run-named',
          config: { repeat: 1 },
          agents: [{ id: 'claude', name: 'Claude Code', model: 'sonnet' }],
          scenarios: [{ id: 's1', title: 'S1' }],
          attempts: [{ agent: 'claude', scenario: 's1', rep: 1, passed: true, category: 'passed', durationMs: 1000, usage: { costUsd: 0.01 } }],
          references: {},
        },
        notes: [],
      },
    },
  });
  assert.ok(document.title.includes('My Named Benchmark'), `Expected document.title to include run name, got: ${document.title}`);
  assert.ok(mainEl.querySelector('.charts-strip'), 'Charts strip should be open by default for finished runs');

  const unnamed = await mountApp({
    hash: '#/runs/2026-11-30-folder-id',
    routes: {
      '/api/runs': [{ id: '2026-11-30-folder-id', name: null, status: 'done' }],
      '/api/runs/2026-11-30-folder-id': {
        id: '2026-11-30-folder-id',
        name: null,
        status: 'done',
        report: {
          runId: '2026-11-30-folder-id',
          config: { repeat: 1 },
          agents: [{ id: 'claude', name: 'Claude Code', model: 'sonnet' }],
          scenarios: [{ id: 's1', title: 'S1' }],
          attempts: [{ agent: 'claude', scenario: 's1', rep: 1, passed: true, category: 'passed', durationMs: 1000, usage: {} }],
          references: {},
        },
        notes: [],
      },
    },
  });
  assert.ok(unnamed.document.title.includes('2026-11-30-folder-id'));
});

test('UI (9) & (11): compare keeps URL order as baseline, runs header says Select, shortcut hint uses Ctrl K on Win/Linux', async () => {
  const lib = await loadLib();
  assert.deepEqual(lib.selectCompareIds(['run-b', 'run-a'], [{ id: 'run-a' }, { id: 'run-b' }]), ['run-b', 'run-a']);
  assert.equal(lib.shortcutHint('Win32'), 'Ctrl K');
  assert.equal(lib.shortcutHint('Linux x86_64'), 'Ctrl K');
  assert.equal(lib.shortcutHint('MacIntel'), '⌘K');

  const runsPage = await mountApp({
    hash: '#/runs',
    platform: 'Win32',
    routes: {
      '/api/runs': [{ id: 'r1', name: 'Run 1', status: 'done', agents: [], scenarios: ['s1'], repeat: 1, passed: 1, errors: 0, attempts: 1, finished: 1, total: 1, costUsd: null }],
    },
  });
  assert.equal(runsPage.pickerKbd.textContent, 'Ctrl K');
  const firstTh = runsPage.mainEl.querySelector('thead th');
  assert.equal(firstTh.textContent, 'Select');

  const cmpPage = await mountApp({
    hash: '#/compare?ids=run-b,run-a',
    routes: {
      '/api/runs': [
        { id: 'run-a', name: 'Run A', status: 'done' },
        { id: 'run-b', name: 'Run B', status: 'done' },
      ],
      '/api/runs/run-a': {
        id: 'run-a',
        name: 'Run A',
        status: 'done',
        report: { runId: 'run-a', config: { repeat: 1 }, agents: [{ id: 'claude', name: 'Claude' }], scenarios: [{ id: 's1', title: 'Task 1' }], attempts: [{ agent: 'claude', scenario: 's1', rep: 1, passed: false, durationMs: 100, usage: {} }] },
        notes: [],
      },
      '/api/runs/run-b': {
        id: 'run-b',
        name: 'Run B',
        status: 'done',
        report: { runId: 'run-b', config: { repeat: 1 }, agents: [{ id: 'claude', name: 'Claude' }], scenarios: [{ id: 's1', title: 'Task 1' }], attempts: [{ agent: 'claude', scenario: 's1', rep: 1, passed: true, durationMs: 100, usage: {} }] },
        notes: [],
      },
    },
  });
  const cmpHeaders = cmpPage.mainEl.querySelectorAll('thead th');
  assert.ok(cmpHeaders[0].className.includes('task-col'), 'Compare task column must use sticky task-col class');
  assert.ok(cmpHeaders[1].textContent.includes('Run B'), 'First compare column must be URL baseline Run B');
  assert.ok(cmpHeaders[2].textContent.includes('Run A'), 'Second compare column must be Run A');
});

test('UI (6): cell thumbnails >= 200px in comfortable density and Pictures gallery shows reference first with >= 320px keyboard cards', async () => {
  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'app.css'), 'utf8');
  const thumbRule = css.match(/\.cell-thumb\s*\{([^}]*)\}/);
  assert.ok(thumbRule, '.cell-thumb CSS rule must exist');
  const widthMatch = thumbRule[1].match(/width\s*:\s*(\d+)px/);
  assert.ok(widthMatch && Number(widthMatch[1]) >= 200, `.cell-thumb width must be >= 200px, got: ${thumbRule[1]}`);
  assert.match(css, /\.pic-gallery-grid[\s\S]*?320px/, '.pic-gallery-grid must size cards at >= 320px');

  const { mainEl } = await mountApp({
    hash: '#/runs/run-pic',
    routes: {
      '/api/runs': [{ id: 'run-pic', name: 'Visual Run', status: 'done' }],
      '/api/runs/run-pic': {
        id: 'run-pic',
        name: 'Visual Run',
        status: 'done',
        report: {
          runId: 'run-pic',
          config: { repeat: 1 },
          agents: [
            { id: 'claude', name: 'Claude Code', model: 'sonnet' },
            { id: 'codex', name: 'Codex CLI', model: 'gpt-5' },
          ],
          scenarios: [{ id: 'hex', title: 'Spinning Hexagon', category: 'visual', render: 'svg' }],
          attempts: [
            { agent: 'claude', scenario: 'hex', rep: 1, passed: true, category: 'passed', durationMs: 1000, usage: {}, files: { render: 'attempts/claude.svg' } },
            { agent: 'codex', scenario: 'hex', rep: 1, passed: false, category: 'tests_failed', durationMs: 1200, usage: {}, files: { render: 'attempts/codex.svg' } },
          ],
          references: { hex: 'reference/hex.render.svg' },
        },
        notes: [],
      },
    },
  });

  const picBtn = mainEl.querySelectorAll('button').find((b) => b.textContent === 'Pictures');
  assert.ok(picBtn, 'Run toolbar must have Pictures toggle button');
  assert.equal(picBtn.getAttribute('aria-pressed'), 'false');
  picBtn.click();
  const picBtnAfter = mainEl.querySelectorAll('button').find((b) => b.textContent === 'Pictures');
  assert.equal(picBtnAfter.getAttribute('aria-pressed'), 'true');

  const gallery = mainEl.querySelector('.pic-gallery');
  assert.ok(gallery, 'Toggling Pictures must render .pic-gallery');
  const grid = gallery.querySelector('.pic-gallery-grid');
  assert.ok(grid && grid.children.length >= 3, 'Gallery grid must contain reference + agent cards');
  assert.ok(grid.children[0].textContent.includes('Reference'), 'First card in gallery must be Reference');
  const agentButtons = grid.querySelectorAll('button.pic-card-btn');
  assert.equal(agentButtons.length, 2, 'Each agent in gallery must be a keyboard-focusable <button>');
});

test('UI (12), (13), (14) / M14: contrast >= 4.5:1 from CSS tokens in both themes, no body overflow-x hidden, single dark token source', () => {  const css = fs.readFileSync(path.join(PUBLIC_DIR, 'app.css'), 'utf8');

  // (13) No overflow-x: hidden on html, body
  const htmlBodyBlock = css.match(/html\s*,\s*body\s*\{([^}]*)\}/i);
  assert.ok(htmlBodyBlock, 'html, body block must exist');
  assert.equal(/overflow-x\s*:\s*hidden/i.test(htmlBodyBlock[1]), false, 'html, body must not have overflow-x: hidden');

  // (14) Single dark token source (no duplicate @media (prefers-color-scheme: dark) token block)
  const darkBlocks = css.match(/--bg\s*:/g) || [];
  assert.equal(darkBlocks.length, 2, 'app.css must have exactly 2 --bg declarations (one light :root, one dark :root[data-theme="dark"])');

  // (12) Contrast >= 4.5:1 computed directly from CSS tokens
  const parseVars = (block) => {
    const vars = {};
    for (const m of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      vars[m[1]] = m[2].trim();
    }
    return vars;
  };
  const lightMatch = css.match(/:root\s*\{([^}]*)\}/);
  const darkMatch = css.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/);
  assert.ok(lightMatch && darkMatch, 'both :root and :root[data-theme="dark"] token blocks must exist');

  const light = parseVars(lightMatch[1]);
  const dark = { ...light, ...parseVars(darkMatch[1]) };

  const parseColor = (val, backdropRgb = null) => {
    if (val.startsWith('#')) {
      const hex = val.length === 4
        ? `#${val[1]}${val[1]}${val[2]}${val[2]}${val[3]}${val[3]}`
        : val;
      const n = parseInt(hex.slice(1), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const rgba = val.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    assert.ok(rgba, `Unsupported color token value: ${val}`);
    const rgb = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
    const a = rgba[4] !== undefined ? Number(rgba[4]) : 1;
    if (a < 1 && backdropRgb) {
      return rgb.map((c, i) => c * a + backdropRgb[i] * (1 - a));
    }
    return rgb;
  };
  const luminance = ([r, g, b]) => {
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const contrast = (fg, bg) => {
    const l1 = luminance(fg);
    const l2 = luminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  for (const [name, t] of [['light', light], ['dark', dark]]) {
    const primaryBg = parseColor(t['--primary-bg'] || t['--accent']);
    const primaryInk = parseColor(t['--primary-ink'] || '#ffffff');
    assert.ok(contrast(primaryInk, primaryBg) >= 4.5, `${name} primary contrast < 4.5:1`);

    const dangerBg = parseColor(t['--danger-bg'] || t['--bad']);
    const dangerInk = parseColor(t['--danger-ink'] || '#ffffff');
    assert.ok(contrast(dangerInk, dangerBg) >= 4.5, `${name} danger contrast < 4.5:1`);

    const skipBg = parseColor(t['--primary-bg'] || t['--accent']);
    const skipInk = parseColor(t['--primary-ink'] || '#ffffff');
    assert.ok(contrast(skipInk, skipBg) >= 4.5, `${name} skip-link contrast < 4.5:1`);

    const surface = parseColor(t['--surface']);
    const navBg = parseColor(t['--accent-soft'], surface);
    const navInk = parseColor(t['--accent']);
    assert.ok(contrast(navInk, navBg) >= 4.5, `${name} current nav contrast < 4.5:1`);
  }

  // M14/L1: soft status pills and hover rows keep >= 4.5:1; control borders >= 3:1.
  for (const [name, t] of [['light', light], ['dark', dark]]) {
    for (const status of ['ok', 'bad', 'warn']) {
      const fg = parseColor(t[`--${status}`]);
      for (const bgName of ['--surface', '--surface-2', '--surface-hover']) {
        const bg = parseColor(t[bgName]);
        const soft = parseColor(t[`--${status}-soft`], bg);
        assert.ok(contrast(fg, soft) >= 4.5, `${name} ${status} pill on ${bgName} is ${contrast(fg, soft).toFixed(2)}:1`);
      }
    }
    const surface = parseColor(t['--surface']);
    const lineStrong = parseColor(t['--line-strong']);
    assert.ok(contrast(lineStrong, surface) >= 3, `${name} control border contrast < 3:1`);
  }

  // L6: small screens get 16px inputs and horizontally scrollable charts.
  assert.match(css, /\.chart-scroll\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*?font-size:\s*16px/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*?\.chart-host\s*\{\s*min-width:\s*440px/);
});

// ---------- RC review findings (H1, M1-M16, L3, L7, L9, L10) ----------

test('H1: output events append logs without cloning state or redrawing the matrix', async () => {
  const lib = await loadLib();
  let state = lib.createLiveRunState({ id: 'run-h1' });
  state = lib.reduceRunEvent(state, {
    type: 'run-start',
    runId: 'run-h1',
    agents: [{ id: 'a', name: 'A' }],
    scenarios: [{ id: 's', title: 'S' }],
    repeat: 1,
    total: 1,
  }, '1');
  const attemptsRef = state.attempts;
  const seenRef = state.seenEventIds;
  state = lib.reduceRunEvent(state, { type: 'output', agent: 'a', scenario: 's', rep: 1, line: 'hello' }, '2');
  assert.equal(state.attempts, attemptsRef, 'output must not clone attempts');
  assert.equal(state.seenEventIds, seenRef, 'output must not clone seenEventIds');
  assert.deepEqual(state.logs.get('a::s::1'), ['hello']);

  const mounted = await mountApp({
    hash: '#/runs/run-h1',
    routes: {
      '/api/runs': [{ id: 'run-h1', name: 'Chatty', status: 'running' }],
      '/api/runs/run-h1': {
        status: 'running',
        name: 'Chatty',
        agents: [{ id: 'a', name: 'A' }],
        scenarios: [{ id: 's', title: 'S' }],
        repeat: 1,
        total: 1,
        finished: 0,
        events: [],
        notes: [],
      },
    },
  });
  const es = mounted.eventSources[0];
  assert.ok(es, 'running run must open an EventSource');
  let redraws = 0;
  const original = mounted.mainEl.replaceChildren.bind(mounted.mainEl);
  mounted.mainEl.replaceChildren = (...args) => {
    redraws++;
    return original(...args);
  };
  es.emit({ type: 'output', agent: 'a', scenario: 's', rep: 1, line: 'one' }, '2');
  es.emit({ type: 'output', agent: 'a', scenario: 's', rep: 1, line: 'two' }, '3');
  await mounted.flush();
  assert.equal(redraws, 0, 'output events must not call draw()');
});

test('M1: a route change during a pending fetch wins, and run-end clears the live timer', async () => {
  let resolveDetail;
  const detail = new Promise((resolve) => { resolveDetail = resolve; });
  const mounted = await mountApp({
    hash: '#/runs/run-m1',
    routes: {
      '/api/runs': [{ id: 'run-m1', name: 'Slow', status: 'done' }],
      '/api/runs/run-m1': () => detail,
    },
  });
  mounted.setHash('#/leaderboard');
  await mounted.flush();
  resolveDetail({
    status: 'done',
    name: 'Slow',
    report: { runId: 'run-m1', config: { repeat: 1 }, agents: [], scenarios: [], attempts: [], references: {} },
    notes: [],
  });
  await mounted.flush(300);
  const h1 = mounted.mainEl.querySelector('h1');
  assert.equal(h1.textContent, 'Leaderboard', 'late run-detail fetch must not overwrite the new route');
  assert.equal(mounted.eventSources.length, 0, 'stale run route must not open an EventSource');

  const running = await mountApp({
    hash: '#/runs/run-timer',
    routes: {
      '/api/runs': [{ id: 'run-timer', name: 'Timer', status: 'running' }],
      '/api/runs/run-timer': {
        status: 'running',
        name: 'Timer',
        agents: [{ id: 'a', name: 'A' }],
        scenarios: [{ id: 's', title: 'S' }],
        repeat: 1,
        total: 1,
        finished: 0,
        events: [],
        notes: [],
      },
      '/api/runs/run-timer/events': '',
    },
  });
  assert.ok(running.clock.pending() > 0, 'running run must start an elapsed timer');
  const es = running.eventSources[0];
  es.emit({ type: 'run-end', runId: 'run-timer' }, '9');
  await running.flush(300);
  assert.equal(running.clock.pending(), 0, 'run-end must clear the elapsed timer');
  assert.equal(es.closed, true);
});

test('M2: hydrateRun keeps server error and finishedAt for failed runs', async () => {
  const lib = await loadLib();
  const run = lib.hydrateRun('run-failed', {
    status: 'failed',
    error: 'spawn ENOENT',
    finishedAt: '2026-11-30T10:05:00Z',
    events: [],
    report: null,
    notes: [],
  });
  assert.equal(run.status, 'failed');
  assert.equal(run.error, 'spawn ENOENT');
  assert.equal(run.finishedAt, '2026-11-30T10:05:00Z');
});

test('M3: replayed run-start keeps selected model and effort', async () => {
  const lib = await loadLib();
  let state = lib.createLiveRunState({
    id: 'run-m3',
    agents: [{ id: 'claude', name: 'Claude', model: 'sonnet', effort: 'high' }],
    scenarios: [{ id: 's', title: 'S', category: 'bugs' }],
    repeat: 1,
  });
  state = lib.reduceRunEvent(state, {
    type: 'run-start',
    runId: 'run-m3',
    agents: [{ id: 'claude', name: 'Claude' }],
    scenarios: ['s'],
    repeat: 1,
    total: 1,
  }, '1');
  assert.equal(state.agents[0].model, 'sonnet');
  assert.equal(state.agents[0].effort, 'high');
  assert.equal(state.scenarios[0].category, 'bugs');
});

test('M5: live attempt-end exposes nested tokens and files (log/diff/render)', async () => {
  const lib = await loadLib();
  let state = lib.createLiveRunState({ id: 'run-m5' });
  state = lib.reduceRunEvent(state, {
    type: 'run-start',
    runId: 'run-m5',
    agents: [{ id: 'a', name: 'A' }],
    scenarios: [{ id: 's', title: 'S' }],
    repeat: 1,
    total: 1,
  }, '1');
  state = lib.reduceRunEvent(state, {
    type: 'attempt-end',
    agent: 'a',
    scenario: 's',
    rep: 1,
    passed: true,
    category: 'passed',
    tokens: { input: 120, output: 30 },
    files: { log: 'attempts/a.log', diff: 'attempts/a.diff', render: 'attempts/a.png' },
    finished: 1,
    total: 1,
  }, '2');
  const attempt = state.attempts.get('a::s::1');
  assert.equal(attempt.inputTokens, 120);
  assert.equal(attempt.outputTokens, 30);
  assert.equal(attempt.files.log, 'attempts/a.log');
  assert.equal(attempt.files.diff, 'attempts/a.diff');
  assert.equal(attempt.files.render, 'attempts/a.png');

  // Report-shaped attempts using the same nested tokens shape must normalize too.
  const mounted = await mountApp({
    hash: '#/runs/run-m5',
    routes: {
      '/api/runs': [{ id: 'run-m5', name: 'Tokens', status: 'done' }],
      '/api/runs/run-m5': {
        status: 'done',
        name: 'Tokens',
        report: {
          runId: 'run-m5',
          config: { repeat: 1 },
          agents: [{ id: 'a', name: 'A', model: 'm' }],
          scenarios: [{ id: 's', title: 'S' }],
          attempts: [{
            agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', durationMs: 1000,
            tokens: { input: 120, output: 30 },
            files: { log: 'attempts/a.log', diff: 'attempts/a.diff', render: null },
          }],
          references: {},
        },
        notes: [],
      },
    },
  });
  mounted.mainEl.querySelector('.cell-btn').click();
  mounted.document.getElementById('tab-details').click();
  const body = mounted.document.getElementById('cell-dialog-body').textContent;
  assert.ok(body.includes('120 in / 30 out'), `details must show nested tokens, got: ${body}`);
});

test('M6: reconnect re-reads run status and closes a stopped stream', async () => {
  let status = 'running';
  const mounted = await mountApp({
    hash: '#/runs/run-m6',
    routes: {
      '/api/runs': [{ id: 'run-m6', name: 'Reconnect', status: 'running' }],
      '/api/runs/run-m6': () => ({
        status,
        name: 'Reconnect',
        agents: [{ id: 'a', name: 'A' }],
        scenarios: [{ id: 's', title: 'S' }],
        repeat: 1,
        total: 1,
        finished: status === 'running' ? 0 : 1,
        events: [],
        notes: [],
      }),
    },
  });
  const es = mounted.eventSources[0];
  assert.ok(es);
  status = 'stopped';
  es.open();
  await mounted.flush(200);
  assert.equal(es.closed, true, 'stream must close when the run is no longer running');
  assert.equal(mounted.clock.pending(), 0, 'elapsed timer must stop');
  assert.ok(mounted.mainEl.textContent.includes('stopped'));
});

test('M7: unsaved note draft and rating survive tab switches', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-m7',
    routes: {
      '/api/runs': [{ id: 'run-m7', name: 'Notes', status: 'done' }],
      '/api/runs/run-m7': {
        status: 'done',
        name: 'Notes',
        report: {
          runId: 'run-m7',
          config: { repeat: 1 },
          agents: [{ id: 'a', name: 'A' }],
          scenarios: [{ id: 's', title: 'S' }],
          attempts: [{ agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', durationMs: 1000, tests: { passed: 1, total: 1 } }],
          references: {},
        },
        notes: [],
      },
    },
  });
  mounted.mainEl.querySelector('.cell-btn').click();
  const note = mounted.document.getElementById('note-comment');
  note.value = 'draft comment';
  note.dispatchEvent({ type: 'input' });
  mounted.document.getElementById('note-up-btn').click();
  mounted.document.getElementById('tab-diff').click();
  mounted.document.getElementById('tab-tests').click();
  assert.equal(note.value, 'draft comment');
  assert.equal(mounted.document.getElementById('note-up-btn').getAttribute('aria-pressed'), 'true');
});

test('M8: Escape closes the confirm dialog exactly once; reopening sends one stop request', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-m8',
    routes: {
      '/api/runs': [{ id: 'run-m8', name: 'Stop', status: 'running' }],
      '/api/runs/run-m8': {
        status: 'running',
        name: 'Stop',
        agents: [{ id: 'a', name: 'A' }],
        scenarios: [{ id: 's', title: 'S' }],
        repeat: 1,
        total: 1,
        finished: 0,
        events: [],
        notes: [],
      },
      '/api/runs/run-m8/stop': { ok: true },
    },
  });
  const stopBtn = () => mounted.mainEl.querySelectorAll('button').find((b) => b.textContent === 'Stop Run');
  stopBtn().click();
  const confirm = mounted.document.getElementById('confirm-dialog');
  assert.equal(confirm.open, true);
  confirm.close(); // Escape
  stopBtn().click();
  mounted.document.getElementById('confirm-ok-btn').click();
  await mounted.flush(200);
  const stops = mounted.fetchCalls.filter((c) => c.url.endsWith('/stop'));
  assert.equal(stops.length, 1, 'only the visible confirm handler may fire');
});

test('the token travels from the launch link to sessionStorage and every API header', async () => {
  const mounted = await mountApp({ hash: '#/runs', token: 'tok-link' });
  assert.equal(mounted.window.location.search, '', 'the token must be removed from the address bar');
  assert.equal(mounted.sessionStorage.getItem('benchmyagent-token'), 'tok-link');
  const calls = mounted.fetchCalls.filter((c) => c.url.startsWith('/api/'));
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.equal(call.options.headers['X-Benchmyagent-Token'], 'tok-link', `${call.url} did not send the token`);
  }
});

test('without a token the app explains how to open it and makes no API calls', async () => {
  const mounted = await mountApp({ hash: '#/runs', token: '', routes: { '/api/runs': [] } });
  assert.ok(mounted.mainEl.textContent.includes('Open the link printed in your terminal'));
  assert.equal(mounted.fetchCalls.length, 0);
});

test('M8b: a failed stop shows the server error in the connection banner', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-m8b',
    routes: {
      '/api/runs': [{ id: 'run-m8b', name: 'Stop', status: 'running' }],
      '/api/runs/run-m8b': {
        status: 'running',
        name: 'Stop',
        agents: [{ id: 'a', name: 'A' }],
        scenarios: [{ id: 's', title: 'S' }],
        repeat: 1,
        total: 1,
        finished: 0,
        events: [],
        notes: [],
      },
      '/api/runs/run-m8b/stop': { __httpError: true, status: 500, error: 'stop failed' },
    },
  });
  mounted.mainEl
    .querySelectorAll('button')
    .find((b) => b.textContent === 'Stop Run')
    .click();
  mounted.document.getElementById('confirm-ok-btn').click();
  await mounted.flush(200);
  const banner = mounted.document.getElementById('conn-banner');
  assert.equal(banner.hidden, false, 'the failed stop must not fail silently');
  assert.match(mounted.document.getElementById('conn-banner-text').textContent, /stop failed/);
});

test('M4: stopped partial cells are partial (not running) and dialog says not run', async () => {
  const lib = await loadLib();
  const matrix = lib.buildMatrix({
    id: 'run-m4',
    status: 'stopped',
    agents: [{ id: 'a', name: 'A' }],
    scenarios: [{ id: 's', title: 'S' }],
    repeat: 2,
    attempts: [
      { agent: 'a', scenario: 's', rep: 1, state: 'done', passed: true, category: 'passed' },
      { agent: 'a', scenario: 's', rep: 2, state: 'waiting' },
    ],
  });
  const cell = matrix.rows[0].cells[matrix.columns[0].key];
  assert.equal(cell.state, 'partial');
  assert.equal(cell.startedAtMs, null);

  const mounted = await mountApp({
    hash: '#/runs/run-m4',
    routes: {
      '/api/runs': [{ id: 'run-m4', name: 'Stopped', status: 'stopped' }],
      '/api/runs/run-m4': {
        status: 'stopped',
        name: 'Stopped',
        agents: [{ id: 'a', name: 'A' }],
        scenarios: [{ id: 's', title: 'S' }],
        repeat: 2,
        total: 2,
        finished: 1,
        events: [
          { type: 'run-start', runId: 'run-m4', agents: [{ id: 'a', name: 'A' }], scenarios: [{ id: 's', title: 'S' }], repeat: 2, total: 2 },
          { type: 'attempt-end', agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', finished: 1, total: 2 },
        ],
        notes: [],
      },
    },
  });
  mounted.mainEl.querySelector('.cell-btn').click();
  mounted.document.getElementById('rep-next-btn').click();
  assert.ok(mounted.document.getElementById('cell-dialog-body').textContent.includes('Not run (run stopped).'));
});

test('M9: navigation closes open dialogs and Ctrl+K is ignored while a modal is open', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-m9',
    routes: {
      '/api/runs': [{ id: 'run-m9', name: 'Modal', status: 'done' }],
      '/api/runs/run-m9': {
        status: 'done',
        name: 'Modal',
        report: {
          runId: 'run-m9',
          config: { repeat: 1 },
          agents: [{ id: 'a', name: 'A' }],
          scenarios: [{ id: 's', title: 'S' }],
          attempts: [{ agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', durationMs: 1000 }],
          references: {},
        },
        notes: [],
      },
    },
  });
  mounted.mainEl.querySelector('.cell-btn').click();
  const cellDialog = mounted.document.getElementById('cell-dialog');
  assert.equal(cellDialog.open, true);
  mounted.window.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true });
  assert.equal(mounted.document.getElementById('picker-dialog').open, false, 'Ctrl+K must not stack on a cell dialog');
  mounted.setHash('#/runs');
  await mounted.flush(200);
  assert.equal(cellDialog.open, false, 'route change must close the cell dialog');
});

test('M10: skip link focuses main and never changes the route hash', async () => {
  const mounted = await mountApp({
    hash: '#/runs',
    routes: { '/api/runs': [{ id: 'r1', name: 'Run', status: 'done' }] },
  });
  mounted.document.activeElement = mounted.body;
  const hashBefore = mounted.window.location.hash;
  mounted.skipLink.dispatchEvent({ type: 'click' });
  assert.equal(mounted.window.location.hash, hashBefore);
  assert.equal(mounted.document.activeElement, mounted.mainEl);
});

test('M11: redraw keeps focus on the same control; route changes focus and announce content', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-m11',
    routes: {
      '/api/runs': [{ id: 'run-m11', name: 'Focus', status: 'done' }],
      '/api/runs/run-m11': {
        status: 'done',
        name: 'Focus',
        report: {
          runId: 'run-m11',
          config: { repeat: 1 },
          agents: [{ id: 'a', name: 'A' }],
          scenarios: [{ id: 's', title: 'S' }],
          attempts: [{ agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', durationMs: 1000 }],
          references: {},
        },
        notes: [],
      },
    },
  });
  const failuresBtn = () => mounted.mainEl.querySelectorAll('button').find((b) => b.textContent === 'Failures');
  failuresBtn().focus();
  failuresBtn().click();
  const focused = mounted.document.activeElement;
  assert.equal(focused.getAttribute('data-focus-key'), 'mode:failures');
  assert.equal(focused.getAttribute('aria-pressed'), 'true');

  mounted.setHash('#/leaderboard');
  await mounted.flush(300);
  assert.equal(mounted.document.activeElement, mounted.mainEl);
  assert.ok(mounted.document.getElementById('live-status').textContent.includes('Leaderboard'));
});

test('M12: attempt tabs are a keyboard tab pattern and arrow keys do not switch repeats', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-m12',
    routes: {
      '/api/runs': [{ id: 'run-m12', name: 'Tabs', status: 'done' }],
      '/api/runs/run-m12': {
        status: 'done',
        name: 'Tabs',
        report: {
          runId: 'run-m12',
          config: { repeat: 2 },
          agents: [{ id: 'a', name: 'A' }],
          scenarios: [{ id: 's', title: 'S' }],
          attempts: [
            { agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', durationMs: 1000, tests: { passed: 1, total: 1 } },
            { agent: 'a', scenario: 's', rep: 2, passed: false, category: 'tests_failed', durationMs: 1000, tests: { passed: 0, total: 1 } },
          ],
          references: {},
        },
        notes: [],
      },
    },
  });
  mounted.mainEl.querySelector('.cell-btn').click();
  const tabs = mounted.document.getElementById('cell-dialog-tabs');
  const tabTests = mounted.document.getElementById('tab-tests');
  const tabDiff = mounted.document.getElementById('tab-diff');
  assert.equal(tabTests.getAttribute('role'), 'tab');
  assert.equal(tabTests.getAttribute('aria-controls'), 'cell-dialog-body');
  assert.equal(mounted.document.getElementById('cell-dialog-body').getAttribute('role'), 'tabpanel');
  tabTests.focus();
  tabs.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(tabDiff.getAttribute('aria-selected'), 'true');
  assert.equal(tabTests.getAttribute('aria-selected'), 'false');
  assert.equal(mounted.document.getElementById('rep-label').textContent, '1 / 2', 'arrow keys on tabs must not change repeats');
  mounted.window.dispatchEvent({ type: 'keydown', key: 'ArrowRight' });
  assert.equal(mounted.document.getElementById('rep-label').textContent, '1 / 2');
});

test('M13: chart cards carry values, direction labels and accessible summaries', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-m13',
    routes: {
      '/api/runs': [{ id: 'run-m13', name: 'Charts', status: 'done' }],
      '/api/runs/run-m13': {
        status: 'done',
        name: 'Charts',
        report: {
          runId: 'run-m13',
          config: { repeat: 1 },
          agents: [
            { id: 'a', name: 'Alpha', model: 'm1' },
            { id: 'b', name: 'Beta', model: 'm2' },
          ],
          scenarios: [{ id: 's', title: 'S' }],
          attempts: [
            { agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', durationMs: 1000, usage: { costUsd: 0.01 } },
            { agent: 'b', scenario: 's', rep: 1, passed: false, category: 'tests_failed', durationMs: 2000, usage: { costUsd: 0.02 } },
          ],
          references: {},
        },
        notes: [],
      },
    },
  });
  const cards = mounted.mainEl.querySelectorAll('.chart-card');
  assert.equal(cards.length, 5, 'three bar charts and two scatters must render');
  const hosts = mounted.mainEl.querySelectorAll('.chart-host');
  const labels = hosts.map((h) => h.getAttribute('aria-label'));
  assert.ok(labels.some((l) => l.includes('Solve Rate') && l.includes('100%')), labels.join('\n'));
  assert.ok(labels.some((l) => l.includes('Solve Rate vs Cost') && l.includes('Alpha')), labels.join('\n'));
  const text = mounted.mainEl.textContent;
  assert.ok(text.includes('Higher is better'), 'charts must state direction');
  assert.ok(text.includes('Lower is better'), 'charts must state direction');
  assert.ok(text.includes('Best Overall'), 'winner card must render');
});

test('M13b: showcase embeds sandboxed previews and saves 1-5 star ratings', async () => {
  const mounted = await mountApp({
    hash: '#/runs/run-show/showcase',
    routes: {
      '/api/runs': [{ id: 'run-show', name: 'Fun Run', status: 'done' }],
      '/api/info': { version: '0.2.1', previewOrigin: 'http://127.0.0.1:5999' },
      '/api/scenarios': [
        {
          id: 'fun-hexagon',
          title: 'Balls in a hexagon',
          category: 'physics',
          suites: ['fun'],
          preview: 'index.html',
          hasSolution: false,
          watchFor: ['Does it bounce?'],
          source: { repo: 'haohuazheng3/glancehall_public', path: 'tasks/03-hexagon-physics/prompt.txt', license: 'MIT', commit: 'dcc4c446' },
        },
      ],
      '/api/runs/run-show': {
        status: 'done',
        name: 'Fun Run',
        report: {
          runId: 'run-show',
          config: { repeat: 1 },
          agents: [{ id: 'claude', name: 'Claude Code', model: 'sonnet' }],
          scenarios: [{ id: 'fun-hexagon', title: 'Balls in a hexagon' }],
          attempts: [
            {
              agent: 'claude',
              scenario: 'fun-hexagon',
              rep: 1,
              passed: true,
              category: 'passed',
              durationMs: 20000,
              usage: { costUsd: 0.5 },
              files: { site: 'attempts/fun-hexagon/site/index.html' },
            },
          ],
          references: {},
        },
        notes: [],
      },
      '/api/runs/run-show/notes': { ok: true },
    },
  });
  await mounted.flush(200);
  const frame = mounted.mainEl.querySelector('iframe');
  assert.ok(frame, 'showcase must embed a preview iframe');
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-pointer-lock');
  assert.equal(frame.getAttribute('src'), 'http://127.0.0.1:5999/run-show/attempts/fun-hexagon/site/index.html');
  assert.ok(mounted.mainEl.textContent.includes('What to look for: Does it bounce?'));
  assert.ok(mounted.mainEl.textContent.includes('MIT'), 'prompt source credit must render');

  const four = mounted.mainEl.querySelectorAll('button').find((b) => b.getAttribute('aria-label') === 'Rate 4 stars');
  assert.ok(four, 'five star buttons must render');
  four.click();
  await mounted.flush(200);
  const posts = mounted.fetchCalls.filter((c) => c.url === '/api/runs/run-show/notes' && c.options.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(JSON.parse(posts[0].options.body).rating, 4);
});

test('M13c: #/showcase lists finished runs and links into a run', async () => {
  const mounted = await mountApp({
    hash: '#/showcase',
    routes: { '/api/runs': [{ id: 'r1', name: 'Run One', status: 'done', startedAt: '2026-12-01T10:00:00Z', agents: [{ id: 'claude', name: 'Claude' }] }] },
  });
  await mounted.flush(200);
  const link = mounted.mainEl.querySelectorAll('a').find((a) => a.getAttribute('href') === '#/runs/r1/showcase');
  assert.ok(link, 'showcase index must link each finished run');
});

test('M15: Enter never starts a run; Start needs a click and a confirm naming agents, attempts and quota', async () => {
  const mounted = await mountApp({
    hash: '#/new',
    routes: {
      '/api/agents': [
        { id: 'claude', name: 'Claude Code', builtin: false, supportsEffort: true, installed: true },
      ],
      '/api/scenarios': [
        { id: 's1', title: 'S1', category: 'bugs', suites: ['quick'] },
        { id: 's2', title: 'S2', category: 'perf', suites: ['quick'] },
      ],
      '/api/runs': (_url, options) => (options.method === 'POST' ? { id: 'new-run' } : []),
    },
  });
  mounted.mainEl.querySelector('#ag-cb-claude').click();
  await mounted.flush();
  const model = mounted.mainEl.querySelector('#ag-model-claude');
  assert.ok(model, 'selected agent must show model input');
  model.value = 'sonnet';
  model.dispatchEvent({ type: 'input' });
  mounted.mainEl.querySelector('form').dispatchEvent({ type: 'submit' });
  await mounted.flush();
  assert.equal(mounted.fetchCalls.filter((c) => c.options.method === 'POST').length, 0, 'Enter/submit must not start a run');

  const start = mounted.mainEl.querySelectorAll('button').find((b) => b.textContent === 'Start Benchmark');
  assert.equal(start.getAttribute('type'), 'button');
  start.click();
  const confirm = mounted.document.getElementById('confirm-dialog');
  assert.equal(confirm.open, true);
  const message = mounted.document.getElementById('confirm-dialog-body').textContent;
  assert.ok(message.includes('Claude Code'), message);
  assert.ok(message.includes('2 attempts'), message);
  assert.ok(message.toLowerCase().includes('quota'), message);
  mounted.document.getElementById('confirm-ok-btn').click();
  await mounted.flush(200);
  const posts = mounted.fetchCalls.filter((c) => c.url === '/api/runs' && c.options.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].options.body).agents, ['claude']);
});

test('M16: CSV neutralisation covers leading tab and CR', async () => {
  const lib = await loadLib();
  assert.equal(lib.neutralizeCsvCell('\t=1+1'), "'\t=1+1");
  assert.ok(lib.neutralizeCsvCell('\r=1+1').startsWith("\"'\r"));
});

test('L3: malformed percent-encoding routes to a not-found state', async () => {
  const lib = await loadLib();
  assert.equal(lib.parseHash('#/runs/%').route, 'not-found');
  const mounted = await mountApp({ hash: '#/runs/%', routes: { '/api/runs': [] } });
  assert.ok(mounted.mainEl.textContent.includes('Page not found'));
  assert.equal(mounted.mainEl.textContent.includes('Benchmark Runs'), false);
});

test('L7: missing costs/rates always sort last regardless of direction', async () => {
  const lib = await loadLib();
  const runs = [{ id: 'known', costUsd: 0.01 }, { id: 'missing', costUsd: null }];
  assert.deepEqual(lib.sortRuns(runs, 'costUsd', 'desc').map((r) => r.id), ['known', 'missing']);
  assert.deepEqual(lib.sortRuns(runs, 'costUsd', 'asc').map((r) => r.id), ['known', 'missing']);

  const matrix = lib.buildMatrix({
    agents: [{ id: 'a', name: 'A' }],
    scenarios: [{ id: 's1', title: 'S1' }, { id: 's2', title: 'S2' }],
    attempts: [
      { agent: 'a', scenario: 's1', rep: 1, state: 'done', passed: true },
      { agent: 'a', scenario: 's2', rep: 1, state: 'waiting' },
    ],
  });
  const key = matrix.columns[0].key;
  assert.deepEqual(lib.sortMatrixRows(matrix.rows, key, 'asc').map((r) => r.scenario.id), ['s1', 's2']);
  assert.deepEqual(lib.sortMatrixRows(matrix.rows, key, 'desc').map((r) => r.scenario.id), ['s1', 's2']);

  const entries = [
    { agentName: 'A', attempts: 1, solveRate: 1, medianDurationMs: 10, costPerSolve: 0.01 },
    { agentName: 'B', attempts: 1, solveRate: 1, medianDurationMs: null, costPerSolve: null },
  ];
  assert.deepEqual(lib.sortLeaderboard(entries, 'medianDurationMs', 'desc').map((e) => e.agentName), ['A', 'B']);
  assert.deepEqual(lib.sortLeaderboard(entries, 'costPerSolve', 'desc').map((e) => e.agentName), ['A', 'B']);
});

test('L9: environment errors are excluded from every solve rate and always shown as an Errors count', async () => {
  const lib = await loadLib();
  const attempts = [];
  for (let rep = 1; rep <= 15; rep++) {
    attempts.push({
      agent: 'a', scenario: 's', rep,
      state: 'done',
      passed: rep <= 12,
      category: rep <= 12 ? 'passed' : 'timeout',
      reason: rep <= 12 ? null : 'timed out',
      durationMs: 1000,
      tests: { passed: rep <= 12 ? 1 : 0, total: 1, failures: [] },
    });
  }
  const matrix = lib.buildMatrix({
    id: 'run-l9', status: 'done', repeat: 15,
    agents: [{ id: 'a', name: 'A', model: 'm' }],
    scenarios: [{ id: 's', title: 'S' }],
    attempts,
  });
  const col = matrix.columns[0];
  assert.equal(col.passed, 12);
  assert.equal(col.total, 12);
  assert.equal(col.errors, 3);
  assert.equal(col.passRate, 1);
  const cell = matrix.rows[0].cells[col.key];
  assert.equal(cell.validCount, 12);
  assert.equal(cell.attemptCount, 15);
  assert.equal(cell.envErrorCount, 3);
  assert.equal(cell.passRate, 1);

  const runsPage = await mountApp({
    hash: '#/runs',
    routes: {
      '/api/runs': [{
        id: 'run-l9', name: 'Errors', status: 'done',
        attempts: 15, passed: 12, errors: 3,
        agents: [{ id: 'a', name: 'A' }], scenarios: ['s'], repeat: 15, total: 15, finished: 15, costUsd: null,
      }],
    },
  });
  assert.ok(runsPage.mainEl.textContent.includes('12/12 (100%)'), runsPage.mainEl.textContent);
  const headers = runsPage.mainEl.querySelectorAll('thead th').map((th) => th.textContent);
  assert.ok(headers.includes('Errors'), 'runs list must have a separate Errors column');
  const rowCells = runsPage.mainEl.querySelectorAll('tbody td').map((td) => td.textContent);
  assert.ok(rowCells.includes('3'), `errors count must render, got ${JSON.stringify(rowCells)}`);

  const runPage = await mountApp({
    hash: '#/runs/run-l9',
    routes: {
      '/api/runs': [{ id: 'run-l9', name: 'Errors', status: 'done' }],
      '/api/runs/run-l9': {
        status: 'done',
        name: 'Errors',
        report: {
          runId: 'run-l9',
          config: { repeat: 15 },
          agents: [{ id: 'a', name: 'A', model: 'm' }],
          scenarios: [{ id: 's', title: 'S' }],
          attempts,
          references: {},
        },
        notes: [],
      },
    },
  });
  assert.ok(runPage.mainEl.textContent.includes('100% (12/12)'));
  assert.ok(runPage.mainEl.textContent.includes('3 err'), 'matrix header must show the error count');
  const regexBtn = runPage.mainEl.querySelectorAll('button').find((b) => b.textContent === '.*');
  assert.equal(regexBtn.getAttribute('aria-label'), 'Use regular expression search');
});

test('L10: stale diff/log responses cannot render under the wrong repeat', async () => {
  let resolveRep1Diff;
  let resolveRep2Log;
  const rep1Diff = new Promise((resolve) => { resolveRep1Diff = resolve; });
  const rep2Log = new Promise((resolve) => { resolveRep2Log = resolve; });
  const mounted = await mountApp({
    hash: '#/runs/run-l10',
    routes: {
      '/api/runs': [{ id: 'run-l10', name: 'Race', status: 'done' }],
      '/api/runs/run-l10': {
        status: 'done',
        name: 'Race',
        report: {
          runId: 'run-l10',
          config: { repeat: 2 },
          agents: [{ id: 'a', name: 'A' }],
          scenarios: [{ id: 's', title: 'S' }],
          attempts: [
            { agent: 'a', scenario: 's', rep: 1, passed: true, category: 'passed', durationMs: 1000, files: { diff: 'attempts/rep1.diff', log: 'attempts/rep1.log' } },
            { agent: 'a', scenario: 's', rep: 2, passed: false, category: 'tests_failed', durationMs: 1000, files: { diff: 'attempts/rep2.diff', log: 'attempts/rep2.log' } },
          ],
          references: {},
        },
        notes: [],
      },
      '/api/runs/run-l10/files/attempts/rep1.diff?token=tok-1': () => rep1Diff,
      '/api/runs/run-l10/files/attempts/rep2.diff?token=tok-1': () => new Promise(() => {}),
      '/api/runs/run-l10/files/attempts/rep1.log?token=tok-1': () => new Promise(() => {}),
      '/api/runs/run-l10/files/attempts/rep2.log?token=tok-1': () => rep2Log,
    },
  });
  mounted.mainEl.querySelector('.cell-btn').click();
  mounted.document.getElementById('tab-diff').click();
  mounted.document.getElementById('rep-next-btn').click();
  resolveRep1Diff('+REP1DIFF');
  await mounted.flush(200);
  assert.equal(mounted.document.getElementById('cell-dialog-body').textContent.includes('REP1DIFF'), false);

  mounted.document.getElementById('tab-log').click();
  mounted.document.getElementById('rep-prev-btn').click();
  resolveRep2Log('REP2LOG');
  await mounted.flush(200);
  assert.equal(mounted.document.getElementById('cell-dialog-body').textContent.includes('REP2LOG'), false);
});

test('server finding 7: form names, tabpanel wiring, checkbox hit target and picker options', async () => {
  const mounted = await mountApp({
    hash: '#/new',
    routes: {
      '/api/agents': [{ id: 'claude', name: 'Claude Code', builtin: false, supportsEffort: true, installed: true }],
      '/api/scenarios': [{ id: 's1', title: 'S1', suites: ['quick'] }],
      '/api/runs': [{ id: 'r1', name: 'Run 1', status: 'done' }],
    },
  });
  const model = mounted.mainEl.querySelector('#ag-model-claude');
  assert.equal(model.getAttribute('name'), 'model');
  assert.equal(model.getAttribute('autocomplete'), 'off');
  const repeat = mounted.mainEl.querySelector('#new-repeat');
  assert.equal(repeat.getAttribute('name'), 'repeat');
  assert.equal(repeat.getAttribute('autocomplete'), 'off');
  assert.equal(repeat.getAttribute('inputmode'), 'numeric');
  assert.equal(mounted.document.getElementById('tab-tests').getAttribute('aria-controls'), 'cell-dialog-body');
  assert.equal(mounted.document.getElementById('cell-dialog-body').getAttribute('role'), 'tabpanel');

  const runs = await mountApp({
    hash: '#/runs',
    routes: { '/api/runs': [{ id: 'r1', name: 'Run 1', status: 'done' }] },
  });
  const checkbox = runs.mainEl.querySelector('tbody input[type="checkbox"]');
  assert.equal(checkbox.getAttribute('name'), 'compare');
  assert.equal(checkbox.parentNode.tagName, 'LABEL');
  assert.ok(checkbox.parentNode.className.includes('check-hit'));
  runs.document.getElementById('run-picker-btn').click();
  await runs.flush(200);
  const list = runs.document.getElementById('picker-list');
  assert.equal(list.getAttribute('role'), 'listbox');
  const options = list.querySelectorAll('button[role="option"]');
  assert.ok(options.length >= 1, 'picker items must expose role=option');
});
