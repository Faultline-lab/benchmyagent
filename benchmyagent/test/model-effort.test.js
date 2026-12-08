'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { cli } = require('./helpers');
const { AGENTS, BUILTIN, parseCustomAgent, modelParsers } = require('../src/agents');
const { runAttempt, runBenchmark } = require('../src/runner');
const { parseArgs, resolveEfforts, mostCommonModel } = require('../src/cli');

const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-model-effort-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const scenario = { id: 'me-fix', title: 'ME Fixture', task: 'Make ok() return true.', dir: path.join(tmp, 'scenario') };
fs.mkdirSync(path.join(scenario.dir, 'repo'), { recursive: true });
fs.mkdirSync(path.join(scenario.dir, 'hidden'), { recursive: true });
fs.writeFileSync(path.join(scenario.dir, 'repo', 'index.js'), 'exports.ok = () => false;\n');
fs.writeFileSync(
  path.join(scenario.dir, 'hidden', 'a.test.js'),
  "require('node:test')('ok', () => require('node:assert')(require('../index.js').ok()));\n"
);

function fakeAgent(code, extra = {}) {
  return {
    id: 'fake',
    name: 'Fake',
    bin: ['node'],
    exe: process.execPath,
    effortFlag: false,
    args: () => ['-e', code],
    parseUsage: () => ({}),
    parseModel: modelParsers.parseGenericModel,
    ...extra,
  };
}

// ---------- (1) CLI --effort option & HELP ----------
test('HELP documents --effort and valid levels', () => {
  const r = cli(['--help']);
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /--effort/);
  for (const lvl of ['low', 'medium', 'high', 'xhigh', 'max']) {
    assert.match(r.stdout, new RegExp(`\\b${lvl}\\b`));
  }
});

test('parseArgs accepts repeatable --effort in bare and agent=level forms', () => {
  const opts = parseArgs(['run', '--effort', 'medium', '--effort=claude=high', '--effort', 'codex=xhigh']);
  assert.deepStrictEqual(opts.effort, ['medium', 'claude=high', 'codex=xhigh']);
});

test('resolveEfforts handles bare level, per-agent override, and validation errors', () => {
  const agents = [{ id: 'claude' }, { id: 'codex' }, { id: 'gemini' }];
  assert.deepStrictEqual(resolveEfforts(['medium', 'claude=xhigh'], agents), {
    claude: 'xhigh',
    codex: 'medium',
    gemini: 'medium',
  });
  assert.throws(() => resolveEfforts(['ultra'], agents), /low, medium, high, xhigh, max/);
  assert.throws(() => resolveEfforts(['claude=ultra'], agents), /low, medium, high, xhigh, max/);
  assert.throws(() => resolveEfforts(['=high'], agents), /--effort/);
  assert.throws(() => resolveEfforts(['claude='], agents), /--effort/);
});

test('CLI rejects invalid --effort level with non-zero exit and clear error', () => {
  for (const args of [['--effort', 'bogus'], ['--effort', 'claude=bogus'], ['--effort=claude=']]) {
    const r = cli(['run', ...args, '--agents', 'oracle']);
    assert.strictEqual(r.status, 1, args.join(' '));
    assert.match(r.stderr, /Valid levels: low, medium, high, xhigh, max|--effort must look like/);
  }
});

// ---------- (2) Adapter effortFlag & args ----------
test('adapters declare effortFlag true|false accurately', () => {
  const supported = new Set(['claude', 'agy', 'codex', 'opencode']);
  for (const a of AGENTS) {
    assert.strictEqual(typeof a.effortFlag, 'boolean', a.id);
    assert.strictEqual(a.effortFlag, supported.has(a.id), a.id);
  }
  for (const b of BUILTIN) assert.strictEqual(b.effortFlag, false, b.id);
  assert.strictEqual(parseCustomAgent('mycli=echo {prompt}').effortFlag, false);
});

test('adapters pass verified effort flags only when supported', () => {
  const byId = Object.fromEntries(AGENTS.map((a) => [a.id, a]));

  const claudeArgs = byId.claude.args('hi', { effort: 'high' });
  assert.strictEqual(claudeArgs[claudeArgs.indexOf('--effort') + 1], 'high');
  assert.ok(!byId.claude.args('hi', {}).includes('--effort'));

  const agyArgs = byId.agy.args('hi', { effort: 'xhigh', workspace: '/w', timeoutSec: 60 });
  assert.strictEqual(agyArgs[agyArgs.indexOf('--effort') + 1], 'xhigh');

  const codexArgs = byId.codex.args('hi', { effort: 'max' });
  const cIdx = codexArgs.indexOf('-c');
  assert.ok(cIdx !== -1);
  assert.strictEqual(codexArgs[cIdx + 1], 'model_reasoning_effort=max');

  const ocWithModel = byId.opencode.args('hi', { model: 'anthropic/claude-opus-4-6', effort: 'high' });
  assert.strictEqual(ocWithModel[ocWithModel.indexOf('-m') + 1], 'anthropic/claude-opus-4-6#high');

  const ocNoModel = byId.opencode.args('hi', { effort: 'high' });
  assert.ok(!ocNoModel.includes('-m'));
  assert.ok(!ocNoModel.some((x) => String(x).includes('#high')));

  for (const id of ['gemini', 'qwen', 'cursor', 'copilot', 'amp', 'aider', 'goose']) {
    const args = byId[id].args('hi', { effort: 'high', model: 'm' });
    assert.ok(!args.includes('--effort') && !args.includes('model_reasoning_effort=high'), id);
  }
});

// ---------- (3) Per-adapter model detection parsers ----------
test('parseClaudeModel extracts modelUsage or model field, else null', () => {
  const { parseClaudeModel } = modelParsers;
  assert.strictEqual(
    parseClaudeModel(JSON.stringify({ type: 'result', modelUsage: { 'claude-opus-4-6': { inputTokens: 10 } } })),
    'claude-opus-4-6'
  );
  assert.strictEqual(
    parseClaudeModel(JSON.stringify({
      type: 'result',
      modelUsage: {
        'claude-haiku-4-5': { inputTokens: 5, outputTokens: 2 },
        'claude-opus-4-6': { inputTokens: 500, outputTokens: 100 },
      },
    })),
    'claude-opus-4-6'
  );
  assert.strictEqual(parseClaudeModel('{"type":"result","model":"claude-sonnet-4-6"}'), 'claude-sonnet-4-6');
  assert.strictEqual(parseClaudeModel('{"type":"result","usage":{"input_tokens":1}}'), null);
  assert.strictEqual(parseClaudeModel('plain text'), null);
});

test('parseCodexModel extracts model from session/turn context JSONL, else null', () => {
  const { parseCodexModel } = modelParsers;
  assert.strictEqual(
    parseCodexModel([
      '{"type":"turn_context","payload":{"model":"gpt-5.4-codex"}}',
      '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}',
    ].join('\n')),
    'gpt-5.4-codex'
  );
  assert.strictEqual(
    parseCodexModel('{"type":"session_meta","payload":{"model":"o3"}}'),
    'o3'
  );
  assert.strictEqual(
    parseCodexModel('{"type":"thread.started","model":"gpt-5.3"}'),
    'gpt-5.3'
  );
  assert.strictEqual(
    parseCodexModel('{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}'),
    null
  );
  assert.strictEqual(parseCodexModel('plain text'), null);
});

test('parseOpenCodeModel extracts providerID/modelID from JSONL, else null', () => {
  const { parseOpenCodeModel } = modelParsers;
  assert.strictEqual(
    parseOpenCodeModel('{"type":"step_finish","part":{"providerID":"anthropic","modelID":"claude-opus-4-6","tokens":{"input":1,"output":1}}}'),
    'anthropic/claude-opus-4-6'
  );
  assert.strictEqual(
    parseOpenCodeModel('{"type":"step_start","modelID":"gpt-5"}'),
    'gpt-5'
  );
  assert.strictEqual(
    parseOpenCodeModel('{"type":"step_finish","part":{"tokens":{"input":1,"output":1}}}'),
    null
  );
  assert.strictEqual(parseOpenCodeModel('plain text'), null);
});

test('parseAgyModel extracts model from JSON/JSONL, else null', () => {
  const { parseAgyModel } = modelParsers;
  assert.strictEqual(
    parseAgyModel(JSON.stringify({ conversation_id: 'c1', model: 'gemini-3-pro', status: 'SUCCESS' })),
    'gemini-3-pro'
  );
  assert.strictEqual(
    parseAgyModel('{"conversation_id":"c1","usage":{"input_tokens":1}}'),
    null
  );
  assert.strictEqual(parseAgyModel('plain text'), null);
});

test('parseGeminiModel and parseGenericModel return model or null', () => {
  const { parseGeminiModel, parseGenericModel } = modelParsers;
  assert.strictEqual(
    parseGeminiModel(JSON.stringify({ stats: { models: { 'gemini-2.5-pro': { tokens: { input: 5 } } } } })),
    'gemini-2.5-pro'
  );
  assert.strictEqual(parseGeminiModel('{"stats":{}}'), null);
  assert.strictEqual(parseGenericModel('{"model":"custom-1"}'), 'custom-1');
  assert.strictEqual(parseGenericModel('plain text'), null);
});

// ---------- (4) runAttempt model, modelSource, effort ----------
test('runAttempt sets model, modelSource=flag when --model given, else output or null', async () => {
  const out = path.join(tmp, 'out-flag');
  const flagAgent = fakeAgent(`console.log(JSON.stringify({ type: 'result', model: 'detected-model' }))`, {
    effortFlag: true,
    parseModel: modelParsers.parseClaudeModel,
    args: (p, o) => ['-e', `console.log(JSON.stringify({ type: 'result', model: 'detected-model', seenEffort: ${JSON.stringify(o.effort || null)} }))`],
  });

  const rFlag = await runAttempt({
    agent: flagAgent,
    scenario,
    rep: 1,
    workRoot: path.join(tmp, 'w-flag'),
    outDir: out,
    timeoutSec: 60,
    model: 'explicit-model',
    effort: 'high',
  });
  assert.strictEqual(rFlag.model, 'explicit-model');
  assert.strictEqual(rFlag.modelSource, 'flag');
  assert.strictEqual(rFlag.effort, 'high');

  const rOut = await runAttempt({
    agent: flagAgent,
    scenario,
    rep: 2,
    workRoot: path.join(tmp, 'w-out'),
    outDir: out,
    timeoutSec: 60,
  });
  assert.strictEqual(rOut.model, 'detected-model');
  assert.strictEqual(rOut.modelSource, 'output');
  assert.strictEqual(rOut.effort, null);

  const silentAgent = fakeAgent(`console.log('no json here')`, { effortFlag: false });
  const rNull = await runAttempt({
    agent: silentAgent,
    scenario,
    rep: 3,
    workRoot: path.join(tmp, 'w-null'),
    outDir: out,
    timeoutSec: 60,
    effort: 'high',
  });
  assert.strictEqual(rNull.model, null);
  assert.strictEqual(rNull.modelSource, null);
  assert.strictEqual(rNull.effort, null);
});

test('runAttempt enforces opencode effort=null when no model is given', async () => {
  const ocTemplate = AGENTS.find((a) => a.id === 'opencode');
  let seenArgsNoModel;
  let seenArgsWithModel;
  const ocNoModel = fakeAgent(`console.log('{"type":"step_start","providerID":"openai","modelID":"gpt-5"}')`, {
    id: 'opencode',
    effortFlag: ocTemplate.effortFlag,
    parseModel: ocTemplate.parseModel,
    args: (p, o) => ((seenArgsNoModel = ocTemplate.args(p, o)), ['-e', `console.log('{"type":"step_start","providerID":"openai","modelID":"gpt-5"}')`]),
  });
  const rNoModel = await runAttempt({
    agent: ocNoModel,
    scenario,
    rep: 1,
    workRoot: path.join(tmp, 'w-oc1'),
    outDir: path.join(tmp, 'o-oc1'),
    timeoutSec: 60,
    effort: 'high',
  });
  assert.strictEqual(rNoModel.effort, null);
  assert.ok(!seenArgsNoModel.includes('-m'));
  assert.strictEqual(rNoModel.model, 'openai/gpt-5');
  assert.strictEqual(rNoModel.modelSource, 'output');

  const ocWithModel = fakeAgent(`console.log('')`, {
    id: 'opencode',
    effortFlag: ocTemplate.effortFlag,
    parseModel: ocTemplate.parseModel,
    args: (p, o) => ((seenArgsWithModel = ocTemplate.args(p, o)), ['-e', '']),
  });
  const rWithModel = await runAttempt({
    agent: ocWithModel,
    scenario,
    rep: 2,
    workRoot: path.join(tmp, 'w-oc2'),
    outDir: path.join(tmp, 'o-oc2'),
    timeoutSec: 60,
    model: 'anthropic/claude-opus-4-6',
    effort: 'max',
  });
  assert.strictEqual(rWithModel.effort, 'max');
  assert.strictEqual(rWithModel.model, 'anthropic/claude-opus-4-6');
  assert.strictEqual(rWithModel.modelSource, 'flag');
  assert.strictEqual(seenArgsWithModel[seenArgsWithModel.indexOf('-m') + 1], 'anthropic/claude-opus-4-6#max');
});

// ---------- (5) report.agents[] model & effort + unsupported notice ----------
test('mostCommonModel picks the most frequent non-null model across attempts', () => {
  assert.strictEqual(mostCommonModel([{ model: null }, { model: 'b' }, { model: 'a' }, { model: 'b' }]), 'b');
  assert.strictEqual(mostCommonModel([{ model: null }]), null);
});

test('CLI prints one-line notice for unsupported --effort and populates report.agents[]', () => {
  const out = path.join(tmp, 'cli-out');
  const work = path.join(tmp, 'cli-work');
  const r = cli([
    'run',
    '--agent-cmd',
    'mycli=node -e console.log(JSON.stringify({model:"detected-cli-model"}))',
    '--agents',
    'mycli',
    '--effort',
    'high',
    '--scenarios',
    'pagination-off-by-one',
    '-y',
    '--no-open',
    '--out',
    out,
    '--workdir',
    work,
  ]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /does not support --effort/i);
  const report = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.strictEqual(report.agents[0].model, 'detected-cli-model');
  assert.strictEqual(report.agents[0].effort, null);
  assert.strictEqual(report.attempts[0].model, 'detected-cli-model');
  assert.strictEqual(report.attempts[0].modelSource, 'output');
  assert.strictEqual(report.attempts[0].effort, null);
});

test('default model and effort come from each CLI config when the output does not name them', () => {
  const { configDefaults } = require('../src/agents');
  const home = fs.mkdtempSync(path.join(__dirname, '.tmp-home-'));
  try {
    assert.deepStrictEqual(configDefaults('codex', home), { model: null, effort: null });
    fs.mkdirSync(path.join(home, '.codex'));
    fs.writeFileSync(
      path.join(home, '.codex', 'config.toml'),
      'model = "gpt-test"\nmodel_reasoning_effort = "high"\n\n[profiles.other]\nmodel = "not-this-one"\n'
    );
    assert.deepStrictEqual(configDefaults('codex', home), { model: 'gpt-test', effort: 'high' });
    fs.mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ defaultModel: 'gemini-test-high' }));
    assert.deepStrictEqual(configDefaults('agy', home), { model: 'gemini-test-high', effort: null });
    assert.deepStrictEqual(configDefaults('opencode', home), { model: null, effort: null });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('--effort for an agent that is not selected is reported, not silently dropped', () => {
  const { spawnSync } = require('node:child_process');
  const out = fs.mkdtempSync(path.join(__dirname, '.tmp-effort-'));
  try {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'benchmyagent.js'), 'run', '--agents', 'oracle', '--scenarios', 'pagination-off-by-one', '--effort', 'codex=high', '-y', '--no-open', '--out', out], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /--effort codex=high names an agent that is not selected/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
