'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { cli } = require('./helpers');
const { main } = require('../src/cli');

const BIN = path.join(__dirname, '..', 'bin', 'benchmyagent.js');

const tmpDirs = [];

function scratch() {
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-events-'));
  tmpDirs.push(dir);
  return dir;
}

function readEvents(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function runWithEvents(tmp, agents) {
  const eventsFile = path.join(tmp, 'events.jsonl');
  const out = path.join(tmp, 'out');
  const r = cli([
    'run',
    '--agents',
    agents,
    '--scenarios',
    'pagination-off-by-one',
    '--events',
    eventsFile,
    '--out',
    out,
    '--workdir',
    tmp,
    '--no-open',
  ]);
  return { r, eventsFile, out };
}

test.after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

test('events: ordered run-start, attempts for passing and failing built-ins, run-end', () => {
  const tmp = scratch();
  const { r, eventsFile } = runWithEvents(tmp, 'oracle,noop');
  assert.strictEqual(r.status, 0, r.stderr);

  const events = readEvents(eventsFile);
  assert.strictEqual(events[0].type, 'run-start');
  assert.strictEqual(events[events.length - 1].type, 'run-end');
  for (const e of events) assert.strictEqual(new Date(e.t).toISOString(), e.t, `bad timestamp on ${e.type}`);

  const start = events[0];
  assert.strictEqual(typeof start.runId, 'string');
  assert.deepStrictEqual(start.agents.map((a) => a.id), ['oracle', 'noop']);
  assert.deepStrictEqual(start.scenarios, [{ id: 'pagination-off-by-one', title: 'Fix a buggy pagination helper' }]);
  assert.strictEqual(start.repeat, 1);
  assert.strictEqual(start.total, 2);
  assert.strictEqual(events[events.length - 1].runId, start.runId);

  const attempts = events.filter((e) => e.type === 'attempt-start');
  const ends = events.filter((e) => e.type === 'attempt-end');
  assert.strictEqual(attempts.length, 2);
  assert.strictEqual(ends.length, 2);

  const byKey = new Map();
  for (const e of events) {
    const key = `${e.agent}|${e.scenario}|${e.rep}`;
    if (e.type === 'attempt-start') byKey.set(key, { start: e });
    if (e.type === 'attempt-end') {
      const entry = byKey.get(key);
      assert.ok(entry && entry.start, `attempt-end without attempt-start: ${key}`);
      assert.strictEqual(entry.start.scenario, 'pagination-off-by-one');
      entry.end = e;
    }
  }

  const oracle = byKey.get('oracle|pagination-off-by-one|1').end;
  const noop = byKey.get('noop|pagination-off-by-one|1').end;
  assert.strictEqual(oracle.passed, true);
  assert.strictEqual(oracle.category, 'passed');
  assert.strictEqual(noop.passed, false);
  assert.strictEqual(noop.category, 'no_changes');

  assert.deepStrictEqual(ends.map((e) => e.finished).sort(), [1, 2]);
  for (const e of ends) {
    assert.strictEqual(e.total, 2);
    assert.strictEqual(typeof e.durationMs, 'number');
    assert.deepStrictEqual(Object.keys(e.tests).sort(), ['passed', 'total']);
    assert.strictEqual(typeof e.tests.passed, 'number');
    assert.strictEqual(typeof e.tests.total, 'number');
    assert.ok(Object.hasOwn(e, 'reason'));
    assert.ok(Object.hasOwn(e, 'costUsd'));
    assert.ok(Object.hasOwn(e, 'model'));
    assert.ok(Object.hasOwn(e, 'effort'));
  }
});

test('events: attempt-end carries tokens and run-folder-relative files', () => {
  const tmp = scratch();
  const eventsFile = path.join(tmp, 'events.jsonl');
  const out = path.join(tmp, 'out');
  const code = 'console.log(JSON.stringify({tokens:{input:12,output:34}}))';
  const r = cli([
    'run',
    '--agents',
    'oracle,usage',
    '--agent-cmd',
    `usage=node -e ${code}`,
    '--scenarios',
    'pagination-off-by-one',
    '--events',
    eventsFile,
    '--out',
    out,
    '--workdir',
    tmp,
    '--yes',
    '--no-open',
  ]);
  assert.strictEqual(r.status, 0, r.stderr);

  const ends = readEvents(eventsFile).filter((e) => e.type === 'attempt-end');
  assert.strictEqual(ends.length, 2);
  for (const e of ends) {
    assert.deepStrictEqual(Object.keys(e.tokens).sort(), ['input', 'output']);
    assert.deepStrictEqual(Object.keys(e.files).sort(), ['diff', 'log', 'render']);
    for (const kind of ['log', 'diff']) {
      assert.strictEqual(typeof e.files[kind], 'string', `${kind} path for ${e.agent}`);
      assert.ok(!path.isAbsolute(e.files[kind]), `${kind} path must be relative to the run folder`);
      assert.ok(!e.files[kind].includes('\\'), `${kind} path must use forward slashes`);
      assert.ok(fs.existsSync(path.join(out, e.files[kind])), `${kind} file missing for ${e.agent}`);
    }
    assert.strictEqual(e.files.render, null);
    assert.ok(e.tokens.input === null || typeof e.tokens.input === 'number');
    assert.ok(e.tokens.output === null || typeof e.tokens.output === 'number');
  }
  const oracle = ends.find((e) => e.agent === 'oracle');
  assert.deepStrictEqual(oracle.tokens, { input: null, output: null });

  // The usage adapter prints a token block; the event must mirror what the attempt recorded.
  const usage = ends.find((e) => e.agent === 'usage');
  const report = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  const attempt = report.attempts.find((a) => a.agent === 'usage');
  assert.equal(typeof usage.tokens.input, 'number');
  assert.equal(typeof usage.tokens.output, 'number');
  assert.deepStrictEqual(usage.tokens, { input: attempt.usage.inputTokens, output: attempt.usage.outputTokens });
});

test('events: an unwritable events path never fails the run', () => {
  const tmp = scratch();
  const eventsFile = path.join(tmp, 'events-dir');
  fs.mkdirSync(eventsFile);
  const out = path.join(tmp, 'out');
  const r = cli([
    'run',
    '--agents',
    'oracle',
    '--scenarios',
    'pagination-off-by-one',
    '--events',
    eventsFile,
    '--out',
    out,
    '--workdir',
    tmp,
    '--no-open',
  ]);
  assert.strictEqual(r.status, 0, r.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.strictEqual(report.summary[0].attempts, 1);
  assert.strictEqual(report.summary[0].passed, 1);
});

test('run without --events is unchanged', () => {
  const tmp = scratch();
  const out = path.join(tmp, 'out');
  const r = cli([
    'run',
    '--agents',
    'oracle',
    '--scenarios',
    'pagination-off-by-one',
    '--out',
    out,
    '--workdir',
    tmp,
    '--no-open',
  ]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Report/);
  const report = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.strictEqual(report.attempts.length, 1);
  assert.strictEqual(report.attempts[0].passed, true);
  assert.ok(fs.existsSync(path.join(out, 'report.html')));
});

test('events: output carries agent, scenario, rep and caps lines at 500 chars', () => {
  const tmp = scratch();
  const eventsFile = path.join(tmp, 'events.jsonl');
  const out = path.join(tmp, 'out');
  // No spaces in the -e token: --agent-cmd splits on whitespace and takes no quoting.
  const code = "console.log('first-output-line');console.log('x'.repeat(700))";
  const r = cli([
    'run',
    '--agents',
    'echo',
    '--agent-cmd',
    `echo=node -e ${code}`,
    '--scenarios',
    'pagination-off-by-one',
    '--repeat',
    '2',
    '--events',
    eventsFile,
    '--out',
    out,
    '--workdir',
    tmp,
    '--yes',
    '--no-open',
  ]);
  assert.strictEqual(r.status, 0, r.stderr);
  const outputs = readEvents(eventsFile).filter((e) => e.type === 'output');
  assert.deepStrictEqual(
    outputs.map((e) => [e.rep, e.line]),
    [
      [1, 'first-output-line'],
      [1, 'x'.repeat(500)],
      [2, 'first-output-line'],
      [2, 'x'.repeat(500)],
    ]
  );
  for (const e of outputs) {
    assert.strictEqual(e.agent, 'echo');
    assert.strictEqual(e.scenario, 'pagination-off-by-one');
  }
});

test('app: passes port, dir and open to start, prints the url, closes on shutdown', async () => {
  const tmp = scratch();
  const cliFile = require.resolve('../src/cli');
  const serverFile = path.join(path.dirname(cliFile), 'app', 'server.js');
  let startArgs = null;
  let closed = 0;
  const server = {
    start(opts) {
      startArgs = opts;
      return { url: 'http://127.0.0.1:4321', openUrl: 'http://127.0.0.1:4321/?token=abc', close: async () => closed++ };
    },
  };
  const origResolve = Module._resolveFilename;
  const origLog = console.log;
  const logs = [];
  const sigint = process.listenerCount('SIGINT');
  const sigterm = process.listenerCount('SIGTERM');
  Module._resolveFilename = function (request, parent, ...rest) {
    if (request === './app/server' && parent && parent.filename === cliFile) return serverFile;
    return origResolve.call(this, request, parent, ...rest);
  };
  // src/app/server.js does not exist yet, so the cached stub is the only module the require can find.
  require.cache[serverFile] = { id: serverFile, filename: serverFile, loaded: true, exports: server };
  console.log = (...args) => logs.push(args.join(' '));
  let pending = null;
  try {
    const dir = path.join(tmp, 'results');
    pending = main(['app', '--port', '4321', '--dir', dir, '--no-open']);
    await new Promise((resolve) => setImmediate(resolve)); // let cmdApp register its signal listeners
    assert.deepStrictEqual(startArgs, { port: 4321, dir: path.resolve(dir), open: false });
    assert.ok(logs.some((line) => line.includes('http://127.0.0.1:4321/?token=abc')), 'tokenized url was not printed');
    process.emit('SIGINT'); // Windows cannot send SIGINT to a child, so emit it in-process
    assert.strictEqual(await pending, 0);
    assert.strictEqual(closed, 1);
    assert.strictEqual(process.listenerCount('SIGINT'), sigint);
    assert.strictEqual(process.listenerCount('SIGTERM'), sigterm);
  } finally {
    process.emit('SIGINT');
    process.emit('SIGTERM');
    if (pending) await pending.catch(() => {});
    console.log = origLog;
    Module._resolveFilename = origResolve;
    delete require.cache[serverFile];
  }
});

test('events: run-error is written when the run stops without throwing or a scenario is invalid', () => {
  const tmp = scratch();
  // No PATH means no agent CLIs are found, so cmdRun returns 1 instead of throwing.
  const stoppedFile = path.join(tmp, 'stopped.jsonl');
  const stopped = spawnSync(process.execPath, [BIN, 'run', '--events', stoppedFile, '--no-open'], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    env: { ...process.env, PATH: '', Path: '', NO_COLOR: '1' },
    timeout: 120000,
  });
  assert.strictEqual(stopped.status, 1, stopped.stderr);
  const stoppedEvents = readEvents(stoppedFile);
  assert.deepStrictEqual(stoppedEvents.map((e) => e.type), ['run-error']);
  assert.match(stoppedEvents[0].message, /exited with code 1/);

  const invalidFile = path.join(tmp, 'invalid.jsonl');
  const invalid = cli(['run', '--agents', 'oracle', '--scenarios', 'not-a-scenario', '--events', invalidFile, '--no-open']);
  assert.notStrictEqual(invalid.status, 0);
  const invalidEvents = readEvents(invalidFile);
  assert.deepStrictEqual(invalidEvents.map((e) => e.type), ['run-error']);
  assert.match(invalidEvents[0].message, /Unknown scenario/);
});

test('events: run-error is written when the run fails to start', () => {
  const tmp = scratch();
  const eventsFile = path.join(tmp, 'events.jsonl');
  const r = cli(['run', '--agents', 'definitely-not-an-agent', '--events', eventsFile, '--no-open']);
  assert.notStrictEqual(r.status, 0);
  const events = readEvents(eventsFile);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, 'run-error');
  assert.match(events[0].message, /Unknown agent/);
});

test('help documents app as the main way, and keeps --events hidden', () => {
  const r = cli(['--help']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /benchmyagent \[options\].*recommended/);
  assert.match(r.stdout, /--port <n>/);
  assert.match(r.stdout, /--dir <dir>/);
  assert.doesNotMatch(r.stdout, /--events/);
});
