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
    // Fallback for Node 18.19 CJS packages if import() rejects ESM syntax in .js without "type":"module".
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

test('public assets exist, have token meta, no innerHTML, no external URLs, no inline script/style', () => {
  const required = ['index.html', 'app.css', 'app.js', 'lib.js'];
  for (const name of required) {
    assert.ok(fs.existsSync(path.join(PUBLIC_DIR, name)), `Missing required file src/app/public/${name}`);
  }

  const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.match(indexHtml, /<meta\s+name="faultline-token"\s+content="__TOKEN__"\s*\/?>/i, 'index.html must contain faultline-token meta with __TOKEN__');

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
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(PUBLIC_DIR, file);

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

  const appJs = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  assert.match(appJs, /X-Faultline-Token/, 'app.js must send X-Faultline-Token header on POST');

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

test('fixture server serves public UI, replaces __TOKEN__, and streams SSE events', async (t) => {
  const TEST_TOKEN = 'test-faultline-token-123';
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
    if (req.method === 'GET' && url.pathname === '/api/runs') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([{ id: 'r1', name: savedName || 'Fixture Run', status: 'running', startedAt: '2026-11-30T10:00:00Z', finishedAt: null, agents: [{ id: 'claude', name: 'Claude Code', model: null, effort: null }], scenarios: ['csv-parser'], repeat: 1, passed: 0, attempts: 1, finished: 0, total: 1, costUsd: null }]));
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
      if (req.headers['x-faultline-token'] !== TEST_TOKEN) {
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
    let body = fs.readFileSync(filePath, 'utf8');
    if (relPath === 'index.html') body = body.replace('__TOKEN__', TEST_TOKEN);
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
  assert.match(html, new RegExp(`<meta\\s+name="faultline-token"\\s+content="${TEST_TOKEN}"`, 'i'));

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
    headers: { 'Content-Type': 'application/json', 'X-Faultline-Token': TEST_TOKEN },
    body: JSON.stringify({ agent: 'claude', scenario: 'csv-parser', rep: 1, rating: 'up', comment: 'clean fix' }),
  });
  assert.equal(noteRes.status, 200);
  assert.equal(savedNote.rating, 'up');

  const nameRes = await fetch(`${base}/api/runs/r1/name`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Faultline-Token': TEST_TOKEN },
    body: JSON.stringify({ name: 'Renamed Run' }),
  });
  assert.equal(nameRes.status, 200);
  assert.equal(savedName, 'Renamed Run');

  const stopRes = await fetch(`${base}/api/runs/r1/stop`, {
    method: 'POST',
    headers: { 'X-Faultline-Token': TEST_TOKEN },
  });
  assert.equal(stopRes.status, 200);
  assert.equal(stopped, true);
});
