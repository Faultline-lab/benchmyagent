'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { c, fmtDuration, fmtCost, timestampId, openInBrowser } = require('./util');
const { detectAgents, parseCustomAgent, findBuiltin, knownAgentIds, AGENTS } = require('./agents');
const { loadScenarios, selectScenarios } = require('./scenarios');
const { runBenchmark, planJobs, renderReferences, CATEGORY_LABEL } = require('./runner');
const { summarize, printSummary, writeReports } = require('./report');

const VERSION = require('../package.json').version;

const HELP = `
${c.bold('benchmyagent')} ${VERSION} · find the best AI coding agent for your codebase

${c.bold('Usage')}
  benchmyagent [options]        Open the local app in your browser (recommended)
  npx benchmyagent              Run the app without installing it first

${c.bold('Scripting')}
  benchmyagent run [options]    Run the benchmark
  benchmyagent detect           List coding-agent CLIs installed on this machine
  benchmyagent list             List built-in scenarios

${c.bold('App options')}
  --port <n>             Port on 127.0.0.1
  --dir <dir>            Results folder to browse (default ./benchmyagent-results)
  --no-open              Do not open the browser

${c.bold('Run options')}
  --agents <ids>         Comma list, e.g. claude,codex  ("all" = every installed agent)
  --suite <name>         fun (4 build-something tasks), quick (3 tasks, default for run), full (6 tasks) or visual (3 simulations)
  --scenarios <ids>      Run specific scenarios instead of a suite
  --repeat <n>           Run each task n times to measure reliability (default 1)
  --timeout <sec>        Per-task time limit (default: per scenario, 7-9 min)
  --model <agent=model>  Pick a model, e.g. --model claude=sonnet (repeatable)
  --effort <level>       Reasoning effort: low, medium, high, xhigh, max (or agent=level; repeatable)
  --agent-cmd <spec>     Add any CLI: "name=mycli --yes -p {prompt}" (repeatable)
  --parallel <n>         Agents to run at the same time (default: all selected)
  --out <dir>            Where to write the report (default ./benchmyagent-results/<run>)
  --workdir <dir>        Where to put the temporary scenario copies (default: $BENCHMYAGENT_WORKDIR or system temp)
  -y, --yes              Skip confirmation prompts
  --no-open              Do not open the HTML report when done

${c.bold('Terminal mode')}
  benchmyagent --cli [run options]   Interactive: detect agents, pick, run, open report

${c.bold('Examples')}
  benchmyagent
  benchmyagent run --agents claude,codex --suite full --repeat 3
  benchmyagent run --agents oracle            (dry run: checks the harness, no AI used)

Agents run in a throwaway copy of each scenario with auto-approve enabled.
No account, no telemetry, nothing uploaded. Your own AI subscriptions/credits are used.
`;

// ---------- argument parsing ----------
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

function parseArgs(argv) {
  const opts = { _: [], model: [], effort: [], agentCmd: [], open: true, yes: false, cli: false };
  const takes = new Set(['agents', 'suite', 'scenarios', 'repeat', 'timeout', 'model', 'effort', 'agent-cmd', 'parallel', 'out', 'workdir', 'events', 'port', 'dir']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a === '-y' || a === '--yes') opts.yes = true;
    else if (a === '--no-open') opts.open = false;
    else if (a === '--cli') opts.cli = true;
    else if (a.startsWith('--')) {
      let [key, val] = a.slice(2).split(/=(.*)/s);
      if (!takes.has(key)) throw new Error(`Unknown option --${key}. Run "benchmyagent --help".`);
      if (val === undefined) {
        val = argv[++i];
        // A negative number is a value (validated later), not a flag.
        if (val === undefined || (val.startsWith('-') && !/^-\d/.test(val))) throw new Error(`--${key} needs a value`);
      }
      if (key === 'model') opts.model.push(val);
      else if (key === 'effort') opts.effort.push(val);
      else if (key === 'agent-cmd') opts.agentCmd.push(val);
      else opts[key] = val;
    } else if (a.startsWith('-') && a !== '-') throw new Error(`Unknown option ${a}. Run "benchmyagent --help".`);
    else opts._.push(a);
  }
  return opts;
}

// The bare command opens the app; run flags keep scripted use on the run path.
const RUN_FLAGS = ['agents', 'suite', 'scenarios', 'repeat', 'timeout', 'model', 'effort', 'agentCmd', 'parallel', 'out', 'workdir', 'events', 'yes'];

function pickCommand(opts) {
  if (opts.version) return 'version';
  if (opts.help) return 'help';
  const cmd = opts._[0];
  if (cmd) return cmd;
  if (opts.cli) return 'cli';
  if (RUN_FLAGS.some((key) => (Array.isArray(opts[key]) ? opts[key].length > 0 : opts[key] !== undefined && opts[key] !== false))) return 'run';
  return 'app';
}

// Side channel for the local app: JSON lines, written synchronously. A bad path must never fail the run.
function createEventLog(file) {
  if (!file) return () => {};
  let broken = false;
  return (event) => {
    if (broken) return;
    try {
      fs.appendFileSync(file, `${JSON.stringify({ t: new Date().toISOString(), ...event })}\n`);
    } catch {
      broken = true;
    }
  };
}

function resolveEfforts(specs, agents = []) {
  let shared = null;
  const byId = {};
  for (const spec of specs || []) {
    let id = null;
    let rawLevel = spec;
    if (spec.includes('=')) {
      const [rawId, val] = spec.split(/=(.*)/s);
      id = rawId.trim().toLowerCase();
      rawLevel = val;
      if (!id || !rawLevel.trim()) throw new Error(`--effort must look like <level> or <agent=level>, got "${spec}"`);
    }
    const level = rawLevel.trim().toLowerCase();
    if (!EFFORT_LEVELS.includes(level)) {
      throw new Error(`Invalid --effort level "${rawLevel.trim()}". Valid levels: ${EFFORT_LEVELS.join(', ')}`);
    }
    if (id) byId[id] = level;
    else shared = level;
  }
  const out = {};
  for (const a of agents) {
    const lvl = byId[a.id] || shared;
    if (lvl) out[a.id] = lvl;
  }
  return out;
}

function mostCommonModel(attempts) {
  const counts = new Map();
  for (const r of attempts) {
    if (!r.model) continue;
    counts.set(r.model, (counts.get(r.model) || 0) + 1);
  }
  let best = null;
  let bestCount = 0;
  for (const [model, n] of counts) {
    if (n > bestCount) {
      best = model;
      bestCount = n;
    }
  }
  return best;
}

function intOpt(v, name, min, max) {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
}

// ---------- prompts ----------
function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (ans) => (rl.close(), resolve(ans.trim()))));
}

const interactive = () => process.stdin.isTTY && process.stdout.isTTY;

// ---------- commands ----------
function banner() {
  console.log('');
  console.log(`  ${c.bold('benchmyagent')} ${c.dim(VERSION)}  ${c.dim('· find the best AI coding agent for your codebase')}`);
  console.log('');
}

function printDetected(detected) {
  for (const a of detected) {
    if (a.installed) console.log(`  ${c.green('✓')} ${a.name.padEnd(20)} ${c.dim(a.version || '')}${a.experimental ? c.dim('  (experimental)') : ''}`);
  }
  const missing = detected.filter((a) => !a.installed).map((a) => a.name);
  if (missing.length) console.log(c.dim(`  · not found: ${missing.join(', ')}`));
}

async function cmdDetect(opts) {
  banner();
  console.log(c.dim('  Looking for coding-agent CLIs on your PATH…\n'));
  const { agents, versionReady } = detectAgents(opts.agentCmd.map(parseCustomAgent));
  await versionReady;
  printDetected(agents);
  console.log('');
  return 0;
}

function cmdList() {
  banner();
  const all = loadScenarios();
  for (const s of all) {
    console.log(`  ${c.bold(s.id.padEnd(24))} ${s.title}`);
    console.log(c.dim(`  ${''.padEnd(24)} ${s.category} · ${s.difficulty} · suites: ${s.suites.join(', ')}`));
  }
  console.log('');
  return 0;
}

async function cmdApp(opts) {
  const port = intOpt(opts.port, 'port', 0, 65535);
  const dir = path.resolve(opts.dir || 'benchmyagent-results');
  banner();
  // The page needs the token from this link; a bare URL would only show "open the link printed in your terminal".
  const { openUrl, close } = await require('./app/server').start({ port, dir, open: opts.open });
  console.log(`  ${c.bold('App')}  ${openUrl}`);
  console.log(c.dim('  Keep this window open. Press Ctrl+C to stop.'));
  console.log('');
  await new Promise((resolve) => {
    const onSignal = () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      resolve();
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  });
  await close();
  return 0;
}

async function chooseAgents(detected, opts) {
  const installed = detected.filter((a) => a.installed);
  if (opts.agents) {
    const ids = opts.agents.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (ids.includes('all')) {
      if (!installed.length) throw new Error('No agent CLIs found. Run "benchmyagent detect".');
      return installed;
    }
    return ids.map((id) => {
      const builtin = findBuiltin(id);
      if (builtin) return { ...builtin, version: 'built-in' };
      const a = detected.find((x) => x.id === id);
      if (!a) throw new Error(`Unknown agent "${id}". Known: ${knownAgentIds().join(', ')} (or add one with --agent-cmd)`);
      if (!a.installed) throw new Error(`${a.name} ("${a.bin[0]}") is not installed or not on your PATH.`);
      return a;
    });
  }

  if (!installed.length) {
    console.log(c.yellow('  No coding-agent CLIs found on your PATH.'));
    console.log(`  Install one, e.g. ${c.bold('npm i -g @openai/codex')} or ${c.bold('npm i -g @google/gemini-cli')}, then run benchmyagent again.`);
    console.log(`  Or try the harness without AI: ${c.bold('benchmyagent run --agents oracle')}\n`);
    return null;
  }
  if (!interactive() || opts.yes) return installed;

  console.log('');
  installed.forEach((a, i) => console.log(`  ${c.bold(`[${i + 1}]`)} ${a.name} ${c.dim(a.version || '')}`));
  const ans = await ask(`\n  Which agents? ${c.dim('(e.g. 1,2 · Enter = all)')} `);
  if (!ans || ans.toLowerCase() === 'a' || ans.toLowerCase() === 'all') return installed;
  const picked = [];
  for (const part of ans.split(/[,\s]+/).filter(Boolean)) {
    const n = Number(part);
    const a = Number.isInteger(n) ? installed[n - 1] : installed.find((x) => x.id === part.toLowerCase());
    if (!a) throw new Error(`"${part}" is not in the list`);
    if (!picked.includes(a)) picked.push(a);
  }
  return picked;
}

async function chooseSuite(opts) {
  if (opts.suite || opts.scenarios || !interactive() || opts.yes) return opts.suite || 'quick';
  console.log('');
  console.log(`  ${c.bold('[1]')} fun    ${c.dim('4 build-something tasks · game, 3D scene, landing page, particles')}`);
  console.log(`  ${c.bold('[2]')} quick  ${c.dim('3 tasks · a few minutes per agent')}`);
  console.log(`  ${c.bold('[3]')} full   ${c.dim('6 tasks · bug fixes, features, multi-file, edge cases')}`);
  console.log(`  ${c.bold('[4]')} visual ${c.dim('3 simulations · see what each agent built as a picture')}`);
  const ans = await ask(`\n  Which suite? ${c.dim('(Enter = quick)')} `);
  if (ans === '1' || ans.toLowerCase() === 'fun') return 'fun';
  if (ans === '3' || ans.toLowerCase() === 'full') return 'full';
  if (ans === '4' || ans.toLowerCase() === 'visual') return 'visual';
  return 'quick';
}

async function cmdRun(opts, events = () => {}) {
  banner();
  const customs = opts.agentCmd.map(parseCustomAgent);
  const models = {};
  for (const m of opts.model) {
    const [id, model] = m.split(/=(.*)/s);
    if (!id || !model) throw new Error(`--model must look like agent=model, got "${m}"`);
    models[id.trim()] = model.trim();
  }
  resolveEfforts(opts.effort);
  const repeat = intOpt(opts.repeat, 'repeat', 1, 20) || 1;
  const timeoutSec = intOpt(opts.timeout, 'timeout', 10, 7200);
  const parallel = intOpt(opts.parallel, 'parallel', 1, 16);

  const { agents: detected, versionReady } = detectAgents(customs);
  printDetected(detected);

  const agents = await chooseAgents(detected, opts);
  if (!agents) return 1;
  if (!agents.length) throw new Error('No agents selected.');

  const requestedEfforts = resolveEfforts(opts.effort, agents);
  for (const spec of opts.effort) {
    const id = spec.includes('=') ? spec.split('=')[0].trim().toLowerCase() : null;
    if (id && !agents.some((a) => a.id === id)) console.log(c.dim(`  note: --effort ${spec} names an agent that is not selected; ignoring`));
  }
  const efforts = {};
  for (const a of agents) {
    const req = requestedEfforts[a.id];
    if (!req) continue;
    if (!a.effortFlag) {
      console.log(c.dim(`  note: ${a.name} does not support --effort; ignoring`));
    } else if (a.id === 'opencode' && !models[a.id]) {
      console.log(c.dim(`  note: ${a.name} requires --model to apply --effort; ignoring`));
    } else {
      efforts[a.id] = req;
    }
  }

  const suite = await chooseSuite(opts);
  const scenarios = selectScenarios(loadScenarios(), {
    suite,
    ids: opts.scenarios ? opts.scenarios.split(',').map((s) => s.trim()).filter(Boolean) : null,
  });

  const plan = planJobs(agents, scenarios, repeat);
  const runs = plan.reduce((n, p) => n + p.jobs.length, 0);
  if (!runs) {
    throw new Error(
      'Nothing to run: the built-in oracle and no-op agents only run on scenarios that have a solution folder. Pick a real agent or a scenario with a solution.'
    );
  }
  const realAgents = agents.filter((a) => !a.builtin);
  console.log('');
  console.log(`  ${c.bold('Plan')}  ${agents.map((a) => a.name).join(', ')}`);
  for (const { agent, jobs } of plan) {
    if (!jobs.length) console.log(c.dim(`        note: ${agent.name} skipped, none of the selected scenarios has a solution folder`));
  }
  // With skipped built-ins the scenario × repeat product no longer adds up, so show the real count alone.
  const planned = plan.some((p) => !p.jobs.length)
    ? `${runs} attempt${runs === 1 ? '' : 's'}`
    : `${scenarios.length} scenarios × ${repeat} run${repeat > 1 ? 's' : ''} = ${runs} attempts`;
  console.log(`        ${planned}${realAgents.length ? c.dim(`  (roughly ${scenarios.length * repeat}–${scenarios.length * repeat * 3} min; agents run in parallel)`) : ''}`);
  if (realAgents.length) {
    console.log('');
    console.log(c.yellow('  ⚠ Agents run with auto-approve (e.g. --dangerously-skip-permissions) inside a temporary'));
    console.log(c.yellow('    copy of each scenario. They can still run commands on this machine. This uses your'));
    console.log(c.yellow('    own AI subscription or API credits.'));
    if (!opts.yes) {
      if (!interactive()) throw new Error('Not running in a terminal, so agents cannot be confirmed before they start with auto-approve. Re-run with --yes to allow it.');
      const ans = await ask(`\n  Start? ${c.dim('(Y/n)')} `);
      if (ans && !/^y(es)?$/i.test(ans)) {
        console.log('  Cancelled.\n');
        return 1;
      }
    }
  }

  await versionReady; // usually finished while the user was answering prompts
  const runId = timestampId();
  const outDir = path.resolve(opts.out || path.join(process.cwd(), 'benchmyagent-results', runId));
  fs.mkdirSync(outDir, { recursive: true });
  const startedAt = new Date().toISOString();
  const nameOf = (id) => (agents.find((a) => a.id === id) || {}).name || id;
  const nameWidth = Math.max(...agents.map((a) => a.name.length));
  events({
    type: 'run-start',
    runId,
    agents: agents.map((a) => ({ id: a.id, name: a.name })),
    scenarios: scenarios.map((s) => ({ id: s.id, title: s.title })),
    repeat,
    total: runs,
  });

  console.log('');
  const inFlight = new Map();
  const heartbeat = setInterval(() => {
    if (!inFlight.size) return;
    const parts = [...inFlight.entries()].map(([k, t]) => `${k} ${fmtDuration(Date.now() - t)}`);
    console.log(c.dim(`  … still working: ${parts.join(' · ')}`));
  }, 60000);
  heartbeat.unref();

  const { results } = await runBenchmark({
    agents,
    scenarios,
    repeat,
    timeoutSec,
    models,
    efforts,
    outDir,
    workRoot: opts.workdir || process.env.BENCHMYAGENT_WORKDIR ? path.resolve(opts.workdir || process.env.BENCHMYAGENT_WORKDIR, `benchmyagent-${runId}`) : undefined,
    parallel,
    onLine: (line, ctx) => events({ type: 'output', agent: ctx.agent, scenario: ctx.scenario, rep: ctx.rep, line: line.slice(0, 500) }),
    onProgress: (ev) => {
      const key = `${ev.agent.name} · ${ev.scenario.id}${repeat > 1 ? ` #${ev.rep}` : ''}`;
      if (ev.type === 'start') {
        events({ type: 'attempt-start', agent: ev.agent.id, scenario: ev.scenario.id, rep: ev.rep });
        inFlight.set(key, Date.now());
        return;
      }
      inFlight.delete(key);
      const r = ev.result;
      events({
        type: 'attempt-end',
        agent: r.agent,
        scenario: r.scenario,
        rep: r.rep,
        passed: r.passed,
        category: r.category,
        reason: r.reason,
        durationMs: r.durationMs,
        tests: { passed: r.tests.passed, total: r.tests.total },
        costUsd: r.usage.costUsd,
        tokens: { input: r.usage.inputTokens ?? null, output: r.usage.outputTokens ?? null },
        files: { log: r.files.log ?? null, diff: r.files.diff ?? null, render: r.files.render ?? null },
        model: r.model,
        effort: r.effort,
        finished: ev.finished,
        total: ev.total,
      });
      const mark = r.passed ? c.green('✓') : c.red('✗');
      const why = r.passed ? '' : c.dim(`  ${CATEGORY_LABEL[r.category]}${r.reason ? ` (${r.reason})` : ''}`);
      const cost = r.usage.costUsd != null ? c.dim(`  ${fmtCost(r.usage.costUsd)}`) : '';
      console.log(
        `  ${mark} ${nameOf(r.agent).padEnd(nameWidth)}  ${(r.scenario + (repeat > 1 ? ` #${r.rep}` : '')).padEnd(26)} ${String(`${r.tests.passed}/${r.tests.total}`).padStart(5)} tests  ${fmtDuration(r.durationMs).padStart(6)}${cost}${why}  ${c.dim(`[${ev.finished}/${ev.total}]`)}`
      );
    },
  });
  clearInterval(heartbeat);

  const summary = summarize(results, agents, scenarios, repeat);
  const references = await renderReferences(scenarios, outDir);
  const report = {
    tool: 'benchmyagent',
    version: VERSION,
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    environment: { os: `${os.type()} ${os.release()} ${os.arch()}`, node: process.versions.node },
    config: { suite: opts.scenarios ? 'custom' : suite, repeat, timeoutSec: timeoutSec || null, models, efforts },
    // Built-in agents never touch the web; any other agent counts as unblocked unless its adapter proves otherwise.
    agents: agents.map((a) => ({
      id: a.id,
      name: a.name,
      version: a.version || null,
      model: models[a.id] || mostCommonModel(results.filter((r) => r.agent === a.id)),
      effort: efforts[a.id] || null,
      webBlocked: a.builtin ? true : a.webBlocked === true,
    })),
    scenarios: scenarios.map((s) => ({ id: s.id, title: s.title, category: s.category, difficulty: s.difficulty, render: s.render || null })),
    references,
    summary,
    attempts: results,
  };
  const { htmlPath, jsonPath } = writeReports(report, outDir);
  events({ type: 'run-end', runId });
  printSummary(report);
  console.log('');
  console.log(`  ${c.bold('Report')}  ${htmlPath}`);
  console.log(`  ${c.dim('Data')}    ${jsonPath}`);
  console.log('');
  if (opts.open && interactive()) openInBrowser(htmlPath);
  return 0;
}

async function main(argv) {
  const opts = parseArgs(argv);
  const command = pickCommand(opts);
  if (command === 'version') {
    console.log(VERSION);
    return 0;
  }
  if (command === 'help') {
    console.log(HELP);
    return 0;
  }
  if (command === 'run' || command === 'cli') {
    const events = createEventLog(opts.events);
    try {
      const code = await cmdRun(opts, events);
      if (code) events({ type: 'run-error', message: `run exited with code ${code}` });
      return code;
    } catch (err) {
      events({ type: 'run-error', message: err && err.message ? err.message : String(err) });
      throw err;
    }
  }
  if (command === 'app') return cmdApp(opts);
  if (command === 'detect') return cmdDetect(opts);
  if (command === 'list') return cmdList();
  throw new Error(`Unknown command "${command}". Run "benchmyagent --help".`);
}

module.exports = { main, parseArgs, pickCommand, resolveEfforts, mostCommonModel, AGENTS };
