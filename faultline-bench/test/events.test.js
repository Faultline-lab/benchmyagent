'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { cli } = require('./helpers');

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
  assert.match(r.stdout, /faultline app \[options\].*recommended/);
  assert.match(r.stdout, /--port <n>/);
  assert.match(r.stdout, /--dir <dir>/);
  assert.doesNotMatch(r.stdout, /--events/);
});
