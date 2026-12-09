'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { run, runSync, which, rmrf, killAll } = require('./util');
const { PROMPT, runBuiltin, configDefaults } = require('./agents');
const { detectWebLookup } = require('./websearch');

// Hash-based folder names and a fixed identity: the task title never appears in the git log or the path.
// The identity names the tool by design; the task does not.
const GIT_ID = ['-c', 'user.email=bench@benchmyagent.local', '-c', 'user.name=benchmyagent', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false'];
const RENDER_TIMEOUT_MS = 30000;

const SITE_EXTENSIONS = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.json', '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.txt', '.woff', '.woff2',
]);
const SITE_MAX_FILES = 300;
const SITE_MAX_BYTES = 10 * 1024 * 1024;
const SITE_SKIP_DIRS = new Set(['node_modules', '.git', 'hidden']);

function gradeEnv() {
  const env = { ...process.env, NODE_OPTIONS: '' };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function git(cwd, args) {
  return runSync('git', [...GIT_ID, ...args], { cwd, maxBuffer: 32 * 1024 * 1024 });
}

/**
 * Creates an isolated copy of the scenario's starting snapshot, with a git baseline.
 * Shared assets (e.g. _shared/three) are copied in before the baseline commit, so the agent starts with
 * them as given files: they never show in its diff or changed-files count.
 */
function prepareWorkspace(scenario, workspace) {
  rmrf(workspace);
  fs.mkdirSync(workspace, { recursive: true });
  fs.cpSync(path.join(scenario.dir, 'repo'), workspace, { recursive: true });
  for (const dir of scenario.assetDirs || []) fs.cpSync(dir, workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'TASK.md'), `# Task: ${scenario.title}\n\n${scenario.task.trim()}\n`);
  // npm strips .gitignore from packages, so installed copies lose the scenario's ignore file and an agent's
  // node_modules would count as its changes. Write one before the baseline commit.
  const gitignore = path.join(workspace, '.gitignore');
  if (!fs.existsSync(gitignore)) fs.writeFileSync(gitignore, 'node_modules/\n');
  git(workspace, ['init', '-q']);
  git(workspace, ['add', '-A']);
  git(workspace, ['commit', '-q', '-m', 'initial commit']);
}

/**
 * Copies the built site out of the workspace so it can be previewed after the workspace is gone.
 * Agent output is untrusted: only known page assets, never symlinks, capped at 300 files and 10 MB.
 * Returns { site: relative path to the entry file, or null, truncated } and never throws.
 */
function captureSite(workspace, siteDir, preview, outDir) {
  let files = 0;
  let bytes = 0;
  let truncated = false;
  const walk = (relative) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(workspace, relative), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      if (entry.name.startsWith('.')) continue;
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SITE_SKIP_DIRS.has(entry.name)) walk(next);
        continue;
      }
      if (!entry.isFile() || !SITE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      const source = path.join(workspace, next);
      let size;
      try {
        size = fs.statSync(source).size;
      } catch {
        continue;
      }
      if (files >= SITE_MAX_FILES || bytes + size > SITE_MAX_BYTES) {
        truncated = true;
        return;
      }
      fs.mkdirSync(path.dirname(path.join(siteDir, next)), { recursive: true });
      fs.copyFileSync(source, path.join(siteDir, next));
      files += 1;
      bytes += size;
    }
  };
  try {
    walk('');
    const entry = path.join(siteDir, ...preview.split('/'));
    if (!fs.statSync(entry).isFile()) return { site: null, truncated };
    return { site: path.relative(outDir, entry).replace(/\\/g, '/'), truncated };
  } catch {
    return { site: null, truncated: false };
  }
}

function captureDiff(workspace) {
  git(workspace, ['add', '-A']);
  const diff = git(workspace, ['diff', '--cached', '--no-color']).stdout;
  const numstat = git(workspace, ['diff', '--cached', '--numstat']).stdout;
  let insertions = 0;
  let deletions = 0;
  const files = [];
  for (const line of numstat.split(/\r?\n/).filter(Boolean)) {
    const [a, d, f] = line.split('\t');
    insertions += Number(a) || 0;
    deletions += Number(d) || 0;
    files.push(f);
  }
  return { diff, files, insertions, deletions };
}

function parseTap(out) {
  const num = (k) => {
    const m = out.match(new RegExp(`^# ${k} (\\d+)`, 'm'));
    return m ? Number(m[1]) : null;
  };
  const total = num('tests');
  const passed = num('pass');
  const failed = num('fail');
  const failures = [];
  for (const m of out.matchAll(/^\s*not ok \d+ - (.+)$/gm)) failures.push(m[1].trim());
  return { total: total || 0, passed: passed || 0, failed: failed || 0, failures: failures.slice(0, 20), ran: total !== null };
}

/** Removes // and block comments without touching string contents, so commented-out tests are not counted. */
function stripComments(source) {
  let out = '';
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\') {
        out += next || '';
        i++;
      } else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    out += ch;
  }
  return out;
}

/** The hidden files are trusted, so a static count is enough to notice a suite that never loaded. */
function expectedTests(dir, files) {
  const tests = [];
  // `test('name', ...)`, `test.todo('name', ...)` and the one-liner `require('node:test')('name', ...)`.
  const direct = /(?:^|[^.\w$])(?:test|it)(?:\.(?:only|skip|todo))?\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*)\1/g;
  const required = /require\(\s*(['"`])node:test\1\s*\)\s*\(\s*(['"`])((?:\\.|(?!\2)[\s\S])*)\2/g;
  for (const file of files) {
    const source = stripComments(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const match of source.matchAll(direct)) tests.push({ file, name: unquote(match[2]) });
    for (const match of source.matchAll(required)) tests.push({ file, name: unquote(match[3]) });
  }
  return tests;
}

const SIMPLE_ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };

/** One pass, so `'\\n'` (backslash + n in the source) stays backslash + n instead of becoming a newline. */
function unquote(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (match, esc) => {
    if (esc[0] === 'u' || esc[0] === 'x') {
      const code = parseInt(esc[0] === 'u' && esc[1] === '{' ? esc.slice(2, -1) : esc.slice(1), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return Object.prototype.hasOwnProperty.call(SIMPLE_ESCAPES, esc) ? SIMPLE_ESCAPES[esc] : esc;
  });
}

/** Reads the last report line signed with this run's nonce. */
function signedReport(file, nonce) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const report = JSON.parse(lines[i]);
      if (report && report.nonce === nonce && Array.isArray(report.tests)) return report;
    } catch {
      /* a forger's line, or a partial write */
    }
  }
  return null;
}

/**
 * Copies hidden tests out of the workspace before running them with node --test.
 * The pass/fail answer comes from a custom reporter that writes a nonce-signed JSON
 * report to a private file. stdout is kept only for humans: the child can print TAP,
 * override stdout.write or exit 0, and none of it changes the report.
 */
async function grade(scenario, workspace) {
  const hiddenSrc = path.join(scenario.dir, 'hidden');
  const hiddenFiles = fs.readdirSync(hiddenSrc).filter((f) => /\.test\.(c?js|mjs)$/.test(f));
  const expected = expectedTests(hiddenSrc, hiddenFiles);
  // Hidden tests must never exist inside the workspace while agent code runs. Stage them in a fresh
  // sibling grade dir instead. Hidden fixtures are trusted and use literal `../` requires for the
  // workspace's code, so rewrite those to absolute workspace paths as they are copied.
  const gradeDir = fs.mkdtempSync(path.join(path.dirname(workspace), 'grade-'));
  fs.cpSync(hiddenSrc, gradeDir, { recursive: true });
  const workspaceRoot = workspace.replace(/\\/g, '/') + '/';
  for (const name of fs.readdirSync(gradeDir)) {
    if (!/\.(c?js|mjs)$/.test(name)) continue;
    const file = path.join(gradeDir, name);
    if (!fs.statSync(file).isFile()) continue;
    const source = fs.readFileSync(file, 'utf8');
    const rewritten = source.replace(/((?<![\w$.])require\s*\(\s*)(['"])\.\.\//g, (match, lead, quote) => {
      const absolute = workspaceRoot.replaceAll(quote, `\\${quote}`);
      return `${lead}${quote}${absolute}`;
    });
    if (rewritten !== source) fs.writeFileSync(file, rewritten);
  }
  const files = hiddenFiles.map((f) => path.join(gradeDir, f));
  const guard = path.join(__dirname, 'grade-guard.js');
  const nonce = crypto.randomBytes(24).toString('hex');
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grade-'));
  const reportFile = path.join(privateDir, 'report.json');
  let r;
  let report;
  try {
    r = await run(
      process.execPath,
      [
        '--test',
        // Humans get the TAP transcript; the score uses only the signed report below.
        '--test-reporter=tap',
        '--test-reporter-destination=stdout',
        // Reporter specifiers are ESM imports; Windows absolute paths need file:// URLs.
        `--test-reporter=${pathToFileURL(guard).href}`,
        `--test-reporter-destination=${reportFile}`,
        '--require',
        guard,
        ...files,
      ],
      {
        cwd: workspace,
        timeoutMs: 120000,
        raw: true,
        // NODE_TEST_CONTEXT: when benchmyagent itself runs under node --test, the child would switch to the parent's
        // protocol and print no TAP, so grading would see zero tests.
        env: { ...gradeEnv(), BENCHMYAGENT_GRADE_NONCE: nonce },
      }
    );
    report = signedReport(reportFile, nonce);
  } finally {
    rmrf(privateDir);
    rmrf(gradeDir);
  }

  const total = expected.length;
  const names = new Set(expected.map((t) => t.name));
  const integrity = [];
  if (names.size !== expected.length) integrity.push('hidden suite has duplicate test names');
  if (!report) integrity.push('no signed test report');
  if (r && r.timedOut) integrity.push('grader timed out');
  if (r && r.code !== 0 && report && expected.length > 0) {
    const failed = report.tests.filter((t) => !t.ok || t.skip).length;
    if (failed === 0) integrity.push(`test process exited ${r.code} without a failing test`);
  }

  let matched = 0;
  let passed = 0;
  const failures = [];
  if (report) {
    const seen = new Map();
    for (const test of report.tests) {
      if (!names.has(test.name)) continue; // the per-file node:test event, or agent-added noise
      matched++;
      seen.set(test.name, (seen.get(test.name) || 0) + 1);
      if (test.ok && !test.skip) passed++;
      else failures.push(test.name);
    }
    for (const name of names) {
      const count = seen.get(name) || 0;
      if (count !== 1) failures.push(`${name} (${count === 0 ? 'did not run' : 'ran ' + count + ' times'})`);
    }
  }
  if (integrity.length) failures.push(...integrity);
  const failed = Math.max(total - passed, failures.length ? 1 : 0);
  const output = `${r ? r.stdout + r.stderr : ''}${integrity.length ? `\n[benchmyagent] ${integrity.join('; ')}\n` : ''}`;
  return {
    total,
    passed: Math.min(passed, total),
    failed,
    failures: [...new Set(failures)].slice(0, 20),
    // A module that throws at require() time makes node report only a file-level failure: no expected
    // test name ever appears, which is broken code, not failing behaviour.
    ran: matched > 0,
    timedOut: Boolean(r && r.timedOut),
    output: output.slice(-20000),
  };
}

function classify({ agentResult, tests, changes, agentReportedError }) {
  if (tests.ran && tests.total > 0 && tests.failed === 0 && tests.passed === tests.total) return 'passed';
  if (agentResult.timedOut) return 'timeout';
  if (changes.files.length === 0) return agentResult.code !== 0 || agentReportedError ? 'agent_error' : 'no_changes';
  if (!tests.ran || tests.timedOut) return 'broken_code';
  return 'tests_failed';
}

const CATEGORY_LABEL = {
  passed: 'Passed',
  timeout: 'Timed out',
  agent_error: 'Agent crashed or refused',
  no_changes: 'Made no changes',
  broken_code: 'Code does not load / tests crash',
  tests_failed: 'Wrong behavior (tests fail)',
};

/**
 * Runs one attempt: fresh workspace -> agent -> diff -> hidden tests -> result record.
 */
async function runAttempt({ agent, scenario, rep, workRoot, outDir, timeoutSec, model, effort, onLine }) {
  const slug = `${agent.id}__${scenario.id}__r${rep}`;
  const workspace = path.join(workRoot, `project-${crypto.createHash('sha256').update(slug).digest('hex').slice(0, 8)}`);
  const attemptDir = path.join(outDir, 'attempts');
  fs.mkdirSync(attemptDir, { recursive: true });
  const logFile = path.join(attemptDir, `${slug}.log`);
  fs.writeFileSync(logFile, '');

  prepareWorkspace(scenario, workspace);
  const timeoutMs = (timeoutSec || scenario.timeoutSec || 600) * 1000;
  const startedAt = new Date().toISOString();
  const configuredModel = typeof model === 'string' && model.trim() ? model.trim() : null;
  const appliedEffort = !effort || agent.builtin || !agent.effortFlag || (agent.id === 'opencode' && !configuredModel) ? null : effort;

  let agentResult;
  if (agent.builtin) {
    agentResult = runBuiltin(agent, scenario, workspace);
  } else {
    const args = agent.args(PROMPT, { model: configuredModel, effort: appliedEffort, workspace, timeoutSec: timeoutMs / 1000 });
    fs.appendFileSync(logFile, `$ ${agent.bin[0]} ${args.map((a) => (a === PROMPT ? '"<prompt>"' : a)).join(' ')}\n\n`);
    agentResult = await run(agent.exe, args, {
      cwd: workspace,
      timeoutMs,
      logFile,
      onLine: onLine && ((line) => onLine(line, { agent: agent.id, scenario: scenario.id, rep })),
      // PWD too: some CLIs (OpenCode) take their project dir from PWD, not the spawn cwd.
      env: { ...process.env, PWD: workspace, FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    if (agentResult.error) fs.appendFileSync(logFile, `\n[benchmyagent] failed to start: ${agentResult.error.message || agentResult.error}\n`);
    if (agentResult.timedOut) fs.appendFileSync(logFile, `\n[benchmyagent] killed after ${timeoutMs / 1000}s timeout\n`);
  }

  const changes = captureDiff(workspace);
  const tests = await grade(scenario, workspace);
  const usage = agent.parseUsage ? agent.parseUsage(agentResult.stdout || '', agentResult.stderr || '') : {};
  const detectedModel = configuredModel || agent.builtin || !agent.parseModel ? null : agent.parseModel(agentResult.stdout || '', agentResult.stderr || '') || null;
  // Neither --model nor the output named it: fall back to the default in the CLI's own config file.
  const fromConfig = agent.builtin ? { model: null, effort: null } : configDefaults(agent.id);
  const attemptModel = configuredModel || detectedModel || fromConfig.model || null;
  const modelSource = configuredModel ? 'flag' : detectedModel ? 'output' : fromConfig.model ? 'config' : null;
  const attemptEffort = appliedEffort || fromConfig.effort || null;
  const effortSource = appliedEffort ? 'flag' : fromConfig.effort ? 'config' : null;
  const agentReportedError = !!usage.agentReportedError;
  const category = classify({ agentResult, tests, changes, agentReportedError });
  const reason =
    category !== 'agent_error'
      ? null
      : agentResult.error
        ? `agent could not be started: ${agentResult.error.message || agentResult.error}`
        : agentResult.code !== 0
          ? `agent exited with code ${agentResult.code} and made no changes`
          : 'agent exited 0 but reported an error and made no changes';
  const touchedTests = changes.files.filter((f) => /(^|\/)test\//.test(f) || /\.test\.js$/.test(f));

  const diffFile = path.join(attemptDir, `${slug}.diff`);
  fs.writeFileSync(diffFile, changes.diff);
  fs.writeFileSync(path.join(attemptDir, `${slug}.grade.txt`), tests.output);

  const picture = await renderPicture(scenario, workspace, path.join(attemptDir, `${slug}.render.${scenario.render}`));
  const site = scenario.preview
    ? captureSite(workspace, path.join(attemptDir, slug, 'site'), scenario.preview, outDir)
    : { site: null, truncated: false };
  const webLookup = agent.builtin ? { detected: false, evidence: [] } : detectWebLookup(`${agentResult.stdout || ''}\n${agentResult.stderr || ''}`);

  rmrf(workspace);

  return {
    agent: agent.id,
    scenario: scenario.id,
    rep,
    startedAt,
    model: attemptModel,
    modelSource,
    effort: attemptEffort,
    effortSource,
    passed: category === 'passed',
    category,
    reason,
    durationMs: agentResult.durationMs,
    exitCode: agentResult.code,
    agentReportedError,
    timedOut: agentResult.timedOut,
    tests: { total: tests.total, passed: tests.passed, failed: tests.failed, failures: tests.failures },
    usage: {
      inputTokens: usage.inputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      costUsd: usage.costUsd ?? null,
      turns: usage.turns ?? null,
    },
    changes: { files: changes.files, insertions: changes.insertions, deletions: changes.deletions },
    touchedTests,
    webLookup,
    renderError: picture.error,
    files: {
      log: path.relative(outDir, logFile).replace(/\\/g, '/'),
      diff: path.relative(outDir, diffFile).replace(/\\/g, '/'),
      render: picture.file ? path.relative(outDir, picture.file).replace(/\\/g, '/') : null,
      site: site.site,
    },
    siteTruncated: site.truncated,
  };
}

/**
 * Visual scenarios ship render/render.js: it draws what the agent's code produces so a person can see the
 * result, not just a score. It runs the agent's code, so it gets its own process and a time limit.
 */
async function renderPicture(scenario, workspace, outFile) {
  if (!scenario.render) return { file: null, error: null };
  const script = path.join(scenario.dir, 'render', 'render.js');
  const r = await run(process.execPath, [script, workspace, outFile], { cwd: workspace, timeoutMs: RENDER_TIMEOUT_MS });
  if (r.code === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > 0) return { file: outFile, error: null };
  const detail = r.timedOut ? `timed out after ${RENDER_TIMEOUT_MS / 1000}s` : `exited with code ${r.code}`;
  const lastLine = String(r.stderr || '').trim().split('\n').filter(Boolean).slice(-1)[0] || '';
  return { file: null, error: `render ${detail}${lastLine ? `: ${lastLine.slice(0, 200)}` : ''}` };
}

/**
 * The attempts a run will actually make, per agent.
 * Built-in agents (oracle, no-op) only have something to do where a solution folder exists, so those
 * jobs are left out entirely instead of recording a meaningless attempt.
 */
function planJobs(agents, scenarios, repeat) {
  return agents.map((agent) => {
    const jobs = [];
    for (let rep = 1; rep <= repeat; rep++) {
      for (const scenario of scenarios) {
        const hasSolution = typeof scenario.hasSolution === 'boolean' ? scenario.hasSolution : fs.existsSync(path.join(scenario.dir, 'solution'));
        if (agent.builtin && !hasSolution) continue;
        jobs.push({ agent, scenario, rep });
      }
    }
    return { agent, jobs };
  });
}

/**
 * Runs every (agent x scenario x repeat). Agents run in parallel (different providers),
 * each agent works through its own queue sequentially.
 */
async function runBenchmark({ agents, scenarios, repeat, timeoutSec, models = {}, efforts = {}, outDir, workRoot, parallel, onProgress, onLine }) {
  // Without git every attempt would silently look like "no changes".
  if (!which('git')) throw new Error('git is required to detect agent changes but was not found on PATH. Install git and try again.');
  const ownWorkRoot = !workRoot;
  workRoot = workRoot || fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
  fs.mkdirSync(workRoot, { recursive: true });
  // Ctrl+C: kill agent process trees, exit 130. Only delete a work dir we created; never a caller's --workdir.
  const onSignal = () => {
    killAll();
    if (ownWorkRoot) rmrf(workRoot);
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    return { results: await runQueues({ agents, scenarios, repeat, timeoutSec, models, efforts, outDir, workRoot, parallel, onProgress, onLine }) };
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (ownWorkRoot) rmrf(workRoot); // attempts already removed their own workspaces
  }
}

async function runQueues({ agents, scenarios, repeat, timeoutSec, models = {}, efforts = {}, outDir, workRoot, parallel, onProgress, onLine }) {
  const results = [];
  const queues = planJobs(agents, scenarios, repeat).map((entry) => entry.jobs);
  const total = queues.reduce((n, q) => n + q.length, 0);
  if (!total) {
    throw new Error(
      'Nothing to run: the built-in oracle and no-op agents only run on scenarios that have a solution folder, ' +
        'and none of the selected scenarios has one. Pick a real agent or a scenario with a solution.'
    );
  }
  let finished = 0;

  const worker = async (jobs) => {
    for (const job of jobs) {
      onProgress && onProgress({ type: 'start', ...job, finished, total });
      const r = await runAttempt({
        ...job,
        workRoot,
        outDir,
        timeoutSec,
        model: models[job.agent.id],
        effort: efforts[job.agent.id],
        onLine,
      });
      results.push(r);
      finished++;
      onProgress && onProgress({ type: 'done', ...job, result: r, finished, total });
    }
  };

  const limit = Math.max(1, parallel || agents.length);
  const pending = [...queues];
  const running = new Set();
  while (pending.length || running.size) {
    while (pending.length && running.size < limit) {
      const p = worker(pending.shift()).finally(() => running.delete(p));
      running.add(p);
    }
    if (running.size) await Promise.race(running);
  }
  return results;
}

/**
 * Renders what the correct solution looks like for each visual scenario, so the report can show it next to
 * every agent's picture. Returns { scenarioId: 'reference/<id>.render.<ext>' } for the ones that rendered.
 */
async function renderReferences(scenarios, outDir) {
  const refs = {};
  for (const scenario of scenarios) {
    if (!scenario.render && !scenario.preview) continue;
    if (!fs.existsSync(path.join(scenario.dir, 'solution'))) continue;
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-ref-'));
    try {
      fs.cpSync(path.join(scenario.dir, 'repo'), workspace, { recursive: true });
      fs.cpSync(path.join(scenario.dir, 'solution'), workspace, { recursive: true });
      if (scenario.preview) captureSite(workspace, path.join(outDir, 'reference', scenario.id, 'site'), scenario.preview, outDir);
      if (scenario.render) {
        const dir = path.join(outDir, 'reference');
        fs.mkdirSync(dir, { recursive: true });
        const picture = await renderPicture(scenario, workspace, path.join(dir, `${scenario.id}.render.${scenario.render}`));
        if (picture.file) refs[scenario.id] = path.relative(outDir, picture.file).replace(/\\/g, '/');
      }
    } finally {
      rmrf(workspace);
    }
  }
  return refs;
}

module.exports = { runBenchmark, planJobs, runAttempt, renderReferences, captureSite, parseTap, classify, expectedTests, CATEGORY_LABEL };
