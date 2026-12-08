'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { which, run, resolveLaunch } = require('./util');

// Every agent gets the same short prompt. The real task lives in TASK.md inside
// the workspace, so nothing needs shell quoting and every agent sees identical text.
const PROMPT =
  'Read TASK.md in the current directory and complete the task by editing files in this directory. ' +
  'Work autonomously and do not ask questions. Do not search the web or fetch URLs; use only the files here. ' +
  'Stop when the task is done.';

/**
 * Agent adapters. `args(prompt, opts)` builds the non-interactive command line.
 * `parseUsage(stdout, stderr)` extracts whatever usage data the CLI reports.
 * `webBlocked` is true only when a flag verified against that CLI's --help disables web access.
 * Checked: claude 2.1.332 has --disallowedTools; codex 0.171.0, opencode 2.1.4 and agy 1.5.19
 * list no web-disable flag in their --help, so they stay false. Others are marked experimental.
 */
const AGENTS = [
  {
    id: 'claude',
    name: 'Claude Code',
    bin: ['claude'],
    effortFlag: true,
    args: (p, o) => ['-p', p, '--output-format', 'json', '--dangerously-skip-permissions', ...(o.model ? ['--model', o.model] : []), ...(o.effort ? ['--effort', o.effort] : []), '--disallowedTools', 'WebSearch', 'WebFetch'],
    webBlocked: true,
    parseUsage: parseClaude,
    parseModel: parseClaudeModel,
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    bin: ['codex'],
    effortFlag: true,
    args: (p, o) => ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'workspace-write', ...(o.model ? ['-m', o.model] : []), ...(o.effort ? ['-c', `model_reasoning_effort=${o.effort}`] : []), p],
    webBlocked: false,
    parseUsage: parseCodex,
    parseModel: parseCodexModel,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    bin: ['gemini'],
    effortFlag: false,
    args: (p, o) => ['-p', p, '--yolo', '--output-format', 'json', ...(o.model ? ['-m', o.model] : [])],
    webBlocked: false,
    parseUsage: parseGemini,
    parseModel: parseGeminiModel,
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    bin: ['opencode'],
    effortFlag: true,
    // --standalone: private server that exits with the run, instead of the shared background service.
    args: (p, o) => {
      const m = o.model ? (o.effort ? `${o.model.replace(/#.*$/, '')}#${o.effort}` : o.model) : null;
      return ['run', '--standalone', '--auto', '--format', 'json', ...(m ? ['-m', m] : []), p];
    },
    webBlocked: false,
    parseUsage: parseOpenCode,
    parseModel: parseOpenCodeModel,
  },
  {
    id: 'agy',
    name: 'Antigravity CLI',
    bin: ['agy', 'antigravity'],
    effortFlag: true,
    // agy ignores the process cwd unless the workspace is added explicitly.
    args: (p, o) => ['-p', p, '--output-format', 'json', '--add-dir', o.workspace, '--print-timeout', `${o.timeoutSec}s`, '--dangerously-skip-permissions', ...(o.model ? ['--model', o.model] : []), ...(o.effort ? ['--effort', o.effort] : [])],
    webBlocked: false,
    parseUsage: parseAgy,
    parseModel: parseAgyModel,
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    bin: ['qwen'],
    experimental: true,
    effortFlag: false,
    args: (p, o) => ['-p', p, '--yolo', ...(o.model ? ['-m', o.model] : [])],
    webBlocked: false,
    parseUsage: parseGeneric,
    parseModel: parseGenericModel,
  },
  {
    id: 'cursor',
    name: 'Cursor Agent',
    bin: ['cursor-agent'],
    experimental: true,
    effortFlag: false,
    args: (p, o) => ['-p', '--force', '--trust', '--output-format', 'json', ...(o.model ? ['--model', o.model] : []), p],
    webBlocked: false,
    parseUsage: parseGeneric,
    parseModel: parseGenericModel,
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    bin: ['copilot'],
    experimental: true,
    effortFlag: false,
    args: (p, o) => ['-p', p, '--allow-all-tools', ...(o.model ? ['--model', o.model] : [])],
    webBlocked: false,
    parseUsage: parseGeneric,
    parseModel: parseGenericModel,
  },
  {
    id: 'amp',
    name: 'Amp',
    bin: ['amp'],
    experimental: true,
    effortFlag: false,
    args: (p) => ['-x', p, '--dangerously-allow-all'],
    webBlocked: false,
    parseUsage: parseGeneric,
    parseModel: parseGenericModel,
  },
  {
    id: 'aider',
    name: 'Aider',
    bin: ['aider'],
    experimental: true,
    effortFlag: false,
    args: (p, o) => ['--yes-always', '--no-auto-commits', '--no-check-update', ...(o.model ? ['--model', o.model] : []), '--message', p],
    webBlocked: false,
    parseUsage: parseGeneric,
    parseModel: parseGenericModel,
  },
  {
    id: 'goose',
    name: 'Goose',
    bin: ['goose'],
    experimental: true,
    effortFlag: false,
    args: (p) => ['run', '-t', p],
    webBlocked: false,
    parseUsage: parseGeneric,
    parseModel: parseGenericModel,
  },
];

// Built-in pseudo agents for testing the harness itself (never auto-selected).
const BUILTIN = [
  { id: 'oracle', name: 'Oracle (reference solution)', builtin: true, effortFlag: false },
  { id: 'noop', name: 'No-op (changes nothing)', builtin: true, effortFlag: false },
];

// ---------- usage parsers ----------
function tryJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function jsonLines(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('{')) {
      const j = tryJson(t);
      if (j) out.push(j);
    }
  }
  return out;
}

function parseClaude(stdout) {
  const j = tryJson(stdout.trim()) || jsonLines(stdout).reverse().find((x) => x.type === 'result');
  if (!j) return parseGeneric(stdout);
  const u = j.usage || {};
  const input = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  return {
    inputTokens: input || null,
    outputTokens: u.output_tokens || null,
    costUsd: typeof j.total_cost_usd === 'number' ? j.total_cost_usd : null,
    turns: j.num_turns || null,
    agentReportedError: j.is_error === true,
  };
}

function parseCodex(stdout) {
  let input = 0;
  let output = 0;
  let turns = 0;
  for (const ev of jsonLines(stdout)) {
    const u = ev.usage || (ev.msg && ev.msg.info && ev.msg.info.last_token_usage);
    if (ev.type === 'turn.completed' && u) {
      turns++;
      input += u.input_tokens || 0;
      output += u.output_tokens || 0; // already includes reasoning tokens
    }
  }
  if (!turns) return parseGeneric(stdout);
  return { inputTokens: input || null, outputTokens: output || null, costUsd: null, turns };
}

function parseGemini(stdout) {
  const j = tryJson(stdout.trim());
  if (!j || !j.stats) return parseGeneric(stdout);
  let input = 0;
  let output = 0;
  for (const m of Object.values((j.stats && j.stats.models) || {})) {
    const t = m.tokens || {};
    input += t.prompt || t.input || 0;
    output += (t.candidates || t.output || 0) + (t.thoughts || 0);
  }
  return { inputTokens: input || null, outputTokens: output || null, costUsd: null, turns: null };
}

// opencode run --format json: usage lives in step_finish events, summed across steps.
function parseOpenCode(stdout) {
  let input = 0;
  let output = 0;
  let cost = 0;
  let steps = 0;
  let sawCost = false;
  for (const ev of jsonLines(stdout)) {
    if (ev.type !== 'step_finish' || !ev.part) continue;
    steps++;
    const t = ev.part.tokens || {};
    input += (t.input || 0) + ((t.cache && t.cache.read) || 0);
    output += t.output || 0;
    if (typeof ev.part.cost === 'number') {
      cost += ev.part.cost;
      sawCost = true;
    }
  }
  if (!steps) return parseGeneric(stdout);
  return { inputTokens: input || null, outputTokens: output || null, costUsd: sawCost ? cost : null, turns: steps };
}

// agy -p --output-format json prints one result object with a usage block.
function parseAgy(stdout) {
  const objs = jsonLines(stdout);
  const whole = tryJson(stdout.trim());
  if (whole) objs.push(whole);
  const r = objs.reverse().find((o) => o.usage || o.conversation_id);
  if (!r || !r.usage) return parseGeneric(stdout);
  const u = r.usage;
  return {
    inputTokens: (u.input_tokens || 0) + (u.cache_read_tokens || 0) || null,
    outputTokens: u.output_tokens || null,
    costUsd: null,
    turns: r.num_turns || null,
    agentReportedError: r.status && r.status !== 'SUCCESS',
  };
}

// Walks any JSON the CLI printed and sums token/cost fields it recognises.
function parseGeneric(stdout) {
  let input = 0;
  let output = 0;
  let cost = 0;
  let sawCost = false;
  const docs = jsonLines(stdout);
  const whole = tryJson(stdout.trim());
  if (whole) docs.push(whole);
  const visit = (o, depth) => {
    if (!o || typeof o !== 'object' || depth > 8) return;
    if (Array.isArray(o)) return o.forEach((x) => visit(x, depth + 1));
    const t = o.tokens && typeof o.tokens === 'object' ? o.tokens : null;
    if (t && (typeof t.input === 'number' || typeof t.output === 'number')) {
      input += (t.input || 0) + ((t.cache && t.cache.read) || 0);
      output += (t.output || 0) + (t.reasoning || 0);
    } else if (typeof o.input_tokens === 'number' || typeof o.output_tokens === 'number') {
      input += o.input_tokens || 0;
      output += o.output_tokens || 0;
    }
    for (const k of ['cost', 'total_cost_usd', 'cost_usd']) {
      if (typeof o[k] === 'number') {
        cost += o[k];
        sawCost = true;
      }
    }
    for (const [k, v] of Object.entries(o)) if (k !== 'tokens' && v && typeof v === 'object') visit(v, depth + 1);
  };
  docs.forEach((d) => visit(d, 0));
  return { inputTokens: input || null, outputTokens: output || null, costUsd: sawCost ? cost : null, turns: null };
}

// ---------- model parsers ----------
function nonEmptyStr(v) {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function topModelKey(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  let best = null;
  let bestScore = -1;
  for (const [k, v] of Object.entries(obj)) {
    const key = nonEmptyStr(k);
    if (!key) continue;
    const t = v && typeof v === 'object' ? (v.tokens && typeof v.tokens === 'object' ? v.tokens : v) : {};
    const score =
      (t.inputTokens || t.input_tokens || t.input || t.prompt || 0) +
      (t.outputTokens || t.output_tokens || t.output || t.candidates || 0) +
      (t.cacheReadInputTokens || t.cache_read_input_tokens || t.thoughts || 0) +
      (t.cacheCreationInputTokens || 0);
    if (best === null || score > bestScore) {
      best = key;
      bestScore = score;
    }
  }
  return best;
}

function parseClaudeModel(stdout) {
  const events = jsonLines(stdout);
  const j = tryJson(stdout.trim()) || [...events].reverse().find((x) => x.type === 'result');
  if (j) {
    const direct = nonEmptyStr(j.model) || topModelKey(j.modelUsage);
    if (direct) return direct;
  }
  for (const ev of [...events].reverse()) {
    const m = nonEmptyStr(ev.model) || nonEmptyStr(ev.message && ev.message.model);
    if (m) return m;
  }
  return null;
}

function parseCodexModel(stdout) {
  for (const ev of jsonLines(stdout).reverse()) {
    if (ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed') continue;
    const m =
      nonEmptyStr(ev.model) ||
      nonEmptyStr(ev.payload && ev.payload.model) ||
      nonEmptyStr(ev.msg && ev.msg.model) ||
      nonEmptyStr(ev.msg && ev.msg.payload && ev.msg.payload.model) ||
      nonEmptyStr(ev.msg && ev.msg.info && ev.msg.info.model) ||
      nonEmptyStr(ev.context && ev.context.model) ||
      nonEmptyStr(ev.session && ev.session.model);
    if (m) return m;
  }
  return null;
}

function parseOpenCodeModel(stdout) {
  for (const ev of jsonLines(stdout).reverse()) {
    for (const c of [ev, ev.part, ev.info, ev.message, ev.model]) {
      if (!c || typeof c !== 'object') continue;
      const id = nonEmptyStr(c.modelID);
      if (id) {
        const prov = nonEmptyStr(c.providerID);
        return prov && !id.startsWith(`${prov}/`) ? `${prov}/${id}` : id;
      }
    }
    const m = nonEmptyStr(ev.model);
    if (m) return m;
  }
  return null;
}

function parseAgyModel(stdout) {
  const objs = jsonLines(stdout);
  const whole = tryJson(stdout.trim());
  if (whole) objs.push(whole);
  for (const o of objs.reverse()) {
    const m = nonEmptyStr(o.model) || nonEmptyStr(o.usage && o.usage.model) || topModelKey(o.modelUsage);
    if (m) return m;
  }
  return null;
}

function parseGeminiModel(stdout) {
  const j = tryJson(stdout.trim());
  return nonEmptyStr(j && j.model) || topModelKey(j && j.stats && j.stats.models) || null;
}

function parseGenericModel(stdout) {
  const objs = jsonLines(stdout);
  const whole = tryJson(stdout.trim());
  if (whole) objs.push(whole);
  for (const o of objs.reverse()) {
    const m = nonEmptyStr(o.model);
    if (m) return m;
  }
  return null;
}

// ---------- custom agents ----------
// --agent-cmd "name=mycli -p {prompt} --yes"  (whitespace-separated; {prompt} is replaced)
function parseCustomAgent(spec) {
  const eq = spec.indexOf('=');
  if (eq < 1) throw new Error(`--agent-cmd must look like "name=command args {prompt}", got: ${spec}`);
  const id = spec.slice(0, eq).trim();
  const parts = spec.slice(eq + 1).trim().split(/\s+/);
  if (!parts[0]) throw new Error(`--agent-cmd "${spec}" has no command`);
  const [bin, ...rest] = parts;
  if (!rest.some((a) => a.includes('{prompt}'))) rest.push('{prompt}');
  return {
    id,
    name: `${id} (custom)`,
    bin: [bin],
    custom: true,
    effortFlag: false,
    args: (p) => rest.map((a) => a.split('{prompt}').join(p)),
    webBlocked: false,
    parseUsage: parseGeneric,
    parseModel: parseGenericModel,
  };
}

// ---------- detection ----------
// npm-installed CLIs: read the version from the package on disk instead of launching the CLI.
function versionFromPackage(exe) {
  const launch = resolveLaunch(exe, []);
  const target = launch.shell ? null : launch.args[0] && launch.command === process.execPath ? launch.args[0] : launch.command;
  if (!target || !/node_modules/.test(target)) return null;
  let dir = path.dirname(target);
  for (let i = 0; i < 6 && /node_modules/.test(dir); i++) {
    const pj = path.join(dir, 'package.json');
    if (fs.existsSync(pj)) {
      try {
        const v = JSON.parse(fs.readFileSync(pj, 'utf8')).version;
        if (v) return v;
      } catch {
        /* keep looking */
      }
    }
    dir = path.dirname(dir);
  }
  return null;
}

async function probeVersion(exe) {
  const fromPkg = versionFromPackage(exe);
  if (fromPkg) return fromPkg;
  // Some CLIs are slow to start or never answer --version; don't make the user wait for them.
  const r = await Promise.race([
    run(exe, ['--version'], { timeoutMs: 8000 }),
    new Promise((res) => setTimeout(() => res({ timedOut: true, code: null }), 6000).unref()),
  ]);
  if (r.timedOut || r.code !== 0) return null;
  const line = (r.stdout || r.stderr).split(/\r?\n/).find((l) => l.trim());
  if (!line) return null;
  const m = line.match(/\d+\.\d+(\.\d+)?([-.\w]*)?/);
  return m ? m[0] : line.trim().slice(0, 40);
}

/**
 * Finds agents on PATH instantly. Versions are probed in the background:
 * `versionReady` resolves once each agent's `version` field is filled in (or given up on).
 */
function detectAgents(customs = []) {
  const all = [...AGENTS, ...customs].map((a) => {
    let exe = null;
    for (const b of a.bin) {
      exe = which(b);
      if (exe) break;
    }
    return { ...a, exe, version: null, installed: !!exe };
  });
  const versionReady = Promise.all(
    all.filter((a) => a.installed).map((a) => probeVersion(a.exe).then((v) => (a.version = v), () => null))
  );
  return { agents: all, versionReady };
}

function knownAgentIds() {
  return [...AGENTS.map((a) => a.id), ...BUILTIN.map((a) => a.id)];
}

function findBuiltin(id) {
  return BUILTIN.find((a) => a.id === id) || null;
}

// Applies a built-in pseudo agent to a workspace.
function runBuiltin(agent, scenario, workspace) {
  const started = Date.now();
  if (agent.id === 'oracle') {
    const sol = path.join(scenario.dir, 'solution');
    if (fs.existsSync(sol)) fs.cpSync(sol, workspace, { recursive: true });
  }
  return { code: 0, stdout: '', stderr: '', timedOut: false, durationMs: Date.now() - started };
}


/**
 * Some CLIs (Codex, agy) never print the model they used. Their own config file holds the default the user
 * set, so read it (read-only) when no --model was given and the output names none. Unknown -> null, never a guess.
 */
function configDefaults(agentId, home = require('node:os').homedir()) {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (file) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  };
  if (agentId === 'codex') {
    const text = read(path.join(process.env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'));
    if (!text) return { model: null, effort: null };
    const top = text.split(/^\s*\[/m)[0]; // only top-level keys, not [profiles.*]
    const key = (k) => (top.match(new RegExp(`^\\s*${k}\\s*=\\s*"([^"]+)"`, 'm')) || [])[1] || null;
    return { model: key('model'), effort: key('model_reasoning_effort') };
  }
  if (agentId === 'agy') {
    const text = read(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'));
    try {
      const model = text ? JSON.parse(text).defaultModel : null;
      return { model: typeof model === 'string' && model ? model : null, effort: null };
    } catch {
      return { model: null, effort: null };
    }
  }
  return { model: null, effort: null };
}

module.exports = {
  PROMPT,
  configDefaults,
  AGENTS,
  BUILTIN,
  detectAgents,
  parseCustomAgent,
  knownAgentIds,
  findBuiltin,
  runBuiltin,
  parsers: { parseClaude, parseCodex, parseGemini, parseOpenCode, parseAgy, parseGeneric },
  modelParsers: { parseClaudeModel, parseCodexModel, parseGeminiModel, parseOpenCodeModel, parseAgyModel, parseGenericModel },
};
