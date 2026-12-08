'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { killTree, timestampId } = require('../util');
const { AGENTS, BUILTIN } = require('../agents');

// ponytail: mirrors cli.js EFFORT_LEVELS; update both if a new level ships.
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const KNOWN_AGENTS = new Map([...AGENTS, ...BUILTIN].map((a) => [a.id, a]));
// Same set as the app UI's error filter: agent/environment failures, not wrong behavior.
const ERROR_CATEGORIES = new Set(['timeout', 'agent_error', 'no_changes', 'broken_code']);
const STOP_GRACE_MS = 3000;
const ID_RE = /^[A-Za-z0-9_.-]+$/;
const MAX_ID = 128;

function validRunId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_ID && ID_RE.test(id) && id !== '.' && !id.includes('..');
}

const nowIso = () => new Date().toISOString();

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Write-then-rename so a crash or a second reader never sees half a run.json.
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function numberOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function stringOr(value) {
  return typeof value === 'string' && value ? value : null;
}

// Attempts are the truth about the model and effort actually used; run/report
// agent entries are only the fallback when no attempt said anything.
function noteAttemptFact(facts, attempt) {
  if (!attempt || typeof attempt !== 'object' || typeof attempt.agent !== 'string') return;
  const prev = facts.get(attempt.agent) || { model: undefined, effort: undefined, modelSeen: false, effortSeen: false };
  const next = { ...prev };
  for (const key of ['model', 'effort']) {
    if (!Object.prototype.hasOwnProperty.call(attempt, key)) continue;
    const value = stringOr(attempt[key]);
    if (!prev[`${key}Seen`]) next[key] = value;
    else if (next[key] !== value) next[key] = null;
    next[`${key}Seen`] = true;
  }
  facts.set(attempt.agent, next);
}

function attemptFacts(attempts) {
  const facts = new Map();
  for (const attempt of attempts) noteAttemptFact(facts, attempt);
  return facts;
}

const liveFacts = new WeakMap();
function factsFor(run) {
  let facts = liveFacts.get(run);
  if (!facts) {
    facts = new Map();
    liveFacts.set(run, facts);
  }
  return facts;
}

function recordLiveAttempt(run, event) {
  if (typeof event.agent !== 'string') return;
  const facts = factsFor(run);
  noteAttemptFact(facts, event);
  const agent = run.agents.find((a) => a.id === event.agent);
  const fact = facts.get(event.agent);
  if (!agent || !fact) return;
  if (fact.modelSeen) agent.model = fact.model;
  if (fact.effortSeen) agent.effort = fact.effort;
}

// One mapper for run.json, results.json and malformed history alike.
function mapAgents(list, facts) {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    let id = null;
    let name = null;
    let model = null;
    let effort = null;
    if (typeof a === 'string') {
      id = a;
      name = a;
    } else if (a && typeof a === 'object' && typeof a.id === 'string') {
      id = a.id;
      name = typeof a.name === 'string' && a.name ? a.name : a.id;
      model = stringOr(a.model);
      effort = stringOr(a.effort);
    } else continue;
    const fact = facts && facts.get(id);
    if (fact && fact.modelSeen) model = fact.model;
    if (fact && fact.effortSeen) effort = fact.effort;
    out.push({ id, name, model, effort });
  }
  return out;
}

function rowFromReport(id, report) {
  const attempts = (Array.isArray(report.attempts) ? report.attempts : []).filter((a) => a && typeof a === 'object');
  let cost = null;
  for (const a of attempts) {
    const c = typeof a.costUsd === 'number' ? a.costUsd : a.usage && typeof a.usage.costUsd === 'number' ? a.usage.costUsd : null;
    if (c != null) cost = (cost || 0) + c;
  }
  const facts = attemptFacts(attempts);
  return {
    id,
    status: 'done',
    startedAt: report.startedAt || null,
    finishedAt: report.finishedAt || null,
    name: null,
    agents: mapAgents(report.agents, facts),
    scenarios: (Array.isArray(report.scenarios) ? report.scenarios : []).map((s) => (typeof s === 'string' ? s : s && s.id)).filter(Boolean),
    repeat: (report.config && report.config.repeat) || 1,
    passed: attempts.filter((a) => a.passed).length,
    attempts: attempts.length,
    finished: attempts.length,
    total: attempts.length,
    costUsd: cost,
    errors: attempts.filter((a) => ERROR_CATEGORIES.has(a.category)).length,
    pid: null,
    serverPid: null,
  };
}

function normalizeRun(id, raw) {
  const run = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    id,
    status: ['running', 'done', 'stopped', 'failed'].includes(run.status) ? run.status : 'stopped',
    startedAt: run.startedAt || null,
    finishedAt: run.finishedAt || null,
    name: typeof run.name === 'string' ? run.name : null,
    agents: mapAgents(run.agents),
    scenarios: (Array.isArray(run.scenarios) ? run.scenarios : []).map((s) => (typeof s === 'string' ? s : s && s.id)).filter(Boolean),
    repeat: numberOr(run.repeat, 1),
    passed: numberOr(run.passed, 0),
    attempts: numberOr(run.attempts, 0),
    finished: numberOr(run.finished, 0),
    total: numberOr(run.total, 0),
    costUsd: typeof run.costUsd === 'number' && Number.isFinite(run.costUsd) ? run.costUsd : null,
    errors: numberOr(run.errors, 0),
    pid: Number.isInteger(run.pid) && run.pid > 0 ? run.pid : null,
    serverPid: Number.isInteger(run.serverPid) && run.serverPid > 0 ? run.serverPid : null,
    error: typeof run.error === 'string' ? run.error : undefined,
  };
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// Kill one pid and its tree. Agents run in their own POSIX process groups, so the
// negative pid reaches them when their parent CLI is already gone.
function killPid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

// util.run() rewrites this file with the live agent pids of the run child, so a
// SIGKILLed CLI still leaves a record of what to clean up.
function killRecordedAgents(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) killPid(Number(line.trim()));
}

function waitExit(child, ms) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, ms);
    child.once('exit', onExit);
  });
}

function rowFromEvents(id, file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const events = parseEventLines(text, 0).events;
  const start = events.find((e) => e.type === 'run-start');
  if (!start) return null;
  const run = {
    id,
    status: 'running',
    startedAt: start.t || null,
    finishedAt: null,
    name: null,
    agents: mapAgents(start.agents),
    scenarios: [],
    repeat: 1,
    passed: 0,
    attempts: 0,
    finished: 0,
    total: 0,
    costUsd: null,
    errors: 0,
    pid: null,
    serverPid: null,
  };
  for (const event of events) applyEvent(run, event);
  return normalizeRun(id, run);
}

function deriveRow(id, runDir) {
  const run = readJson(path.join(runDir, 'run.json'));
  if (run && typeof run === 'object' && !Array.isArray(run)) return normalizeRun(id, run);
  const report = readJson(path.join(runDir, 'results.json'));
  if (report && typeof report === 'object' && !Array.isArray(report)) return rowFromReport(id, report);
  return rowFromEvents(id, path.join(runDir, 'events.ndjson'));
}

// Incremental reader: decode only whole lines and leave a torn last line for
// the next read, so a UTF-8 character split across writes never gets mangled.
function readCompleteLines(file, offset) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return { lines: [], offset };
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size <= offset) return { lines: [], offset };
    const buf = Buffer.allocUnsafe(size - offset);
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, offset + got);
      if (!n) break;
      got += n;
    }
    const chunk = buf.subarray(0, got);
    const end = chunk.lastIndexOf(0x0a);
    if (end < 0) return { lines: [], offset };
    const lines = chunk.subarray(0, end).toString('utf8').split('\n').map((line) => line.replace(/\r$/, ''));
    return { lines, offset: offset + end + 1 };
  } catch {
    return { lines: [], offset };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
  }
}

// Byte offset just past `count` newline-terminated lines, for Last-Event-ID resume.
function lineOffset(file, count) {
  if (!(count > 0)) return 0;
  let data;
  try {
    data = fs.readFileSync(file);
  } catch {
    return 0;
  }
  let seen = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 0x0a) continue;
    seen += 1;
    if (seen === count) return i + 1;
  }
  return data.length;
}

function parseEventLines(text, offset) {
  const events = [];
  const end = text.lastIndexOf('\n');
  if (end < 0) return { events, next: offset };
  const lines = text.slice(0, end).split('\n');
  for (let i = offset; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event && typeof event === 'object' && !Array.isArray(event)) events.push(event);
    } catch {
      /* a torn or hand-edited line must not stop the stream */
    }
  }
  return { events, next: lines.length };
}

function applyEvent(run, event) {
  if (event.type === 'run-start') {
    if (Number.isFinite(event.repeat) && event.repeat > 0) run.repeat = event.repeat;
    if (Number.isFinite(event.total) && event.total >= 0) run.total = event.total;
    if (Array.isArray(event.agents)) {
      for (const a of event.agents) {
        if (!a || typeof a !== 'object') continue;
        const mine = run.agents.find((x) => x.id === a.id);
        if (mine && a.name) mine.name = String(a.name);
      }
    }
    if (Array.isArray(event.scenarios) && event.scenarios.length) {
      run.scenarios = event.scenarios.map((s) => (typeof s === 'string' ? s : s && s.id)).filter(Boolean);
    }
  } else if (event.type === 'attempt-end') {
    run.attempts += 1;
    if (event.passed === true) run.passed += 1;
    if (ERROR_CATEGORIES.has(event.category)) run.errors = (run.errors || 0) + 1;
    recordLiveAttempt(run, event);
    run.finished = Number.isFinite(event.finished) ? event.finished : run.attempts;
    if (Number.isFinite(event.total) && event.total >= 0) run.total = event.total;
    if (typeof event.costUsd === 'number' && Number.isFinite(event.costUsd)) run.costUsd = Math.round(((run.costUsd || 0) + event.costUsd) * 1e6) / 1e6;
  } else if (event.type === 'run-end') {
    if (run.status === 'running') {
      run.status = 'done';
      run.finishedAt = nowIso();
    }
  } else if (event.type === 'run-error') {
    if (run.status === 'running') {
      run.status = 'failed';
      run.finishedAt = nowIso();
    }
    run.error = String(event.message || 'run failed').slice(0, 500);
  }
}

function createStore({ dir, cliPath }) {
  const runs = new Map();
  fs.mkdirSync(dir, { recursive: true });

  let active = null;

  const runDirOf = (id) => path.join(dir, id);
  const runFileOf = (id) => path.join(runDirOf(id), 'run.json');
  const eventsFileOf = (id) => path.join(runDirOf(id), 'events.ndjson');

  function persist(id) {
    const run = runs.get(id);
    if (run) writeJson(runFileOf(id), run);
  }

  // A run is only stale when the server process that started it is gone.
  function recover(row, runDir) {
    if (row.status !== 'running' || processAlive(row.serverPid)) return;
    row.status = 'stopped';
    row.finishedAt = row.finishedAt || nowIso();
    writeJson(path.join(runDir, 'run.json'), row);
  }

  // Pick up runs created by the CLI while this server was already running.
  function discover() {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !validRunId(entry.name)) continue;
      const runDir = path.join(dir, entry.name);
      const known = runs.get(entry.name);
      // Server-owned rows live in run.json; re-derive the rest so a live CLI run keeps moving.
      if (known && fs.existsSync(path.join(runDir, 'run.json'))) continue;
      const row = deriveRow(entry.name, runDir);
      if (row) runs.set(entry.name, row);
    }
  }

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validRunId(entry.name)) continue;
    const runDir = path.join(dir, entry.name);
    const row = deriveRow(entry.name, runDir);
    if (!row) continue;
    recover(row, runDir);
    runs.set(entry.name, row);
  }

  function tail(state) {
    const parsed = readCompleteLines(state.eventsFile, state.offset);
    if (parsed.offset === state.offset) return;
    let changed = false;
    for (const line of parsed.lines) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
        applyEvent(state.run, event);
        changed = true;
      } catch {
        /* a hand-edited line must not stop the stream */
      }
    }
    state.offset = parsed.offset;
    if (changed) persist(state.id);
  }

  // POSIX agents run in their own process group; SIGTERM lets the CLI clean up
  // its children, then the group and any recorded agents are hard-killed if it
  // is still there.
  function stopTree(state) {
    const child = state.child;
    if (!child || child.exitCode !== null) return;
    if (process.platform === 'win32') {
      killTree(child, true);
      return;
    }
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        /* already gone */
      }
    }
    const timer = setTimeout(() => {
      killTree(child);
      killRecordedAgents(state.pidsFile);
    }, STOP_GRACE_MS);
    if (timer.unref) timer.unref();
    child.once('close', () => clearTimeout(timer));
  }

  // API reads see events that landed a few milliseconds before the poller runs.
  function syncActive(id) {
    if (active && (!id || active.id === id)) tail(active);
  }

  function settle(state, code) {
    if (state.settled) return;
    state.settled = true;
    clearInterval(state.timer);
    tail(state);
    const run = state.run;
    if (run.status === 'running') {
      run.status = state.stopping ? 'stopped' : code === 0 ? 'done' : 'failed';
      if (!run.finishedAt) run.finishedAt = nowIso();
    }
    persist(state.id);
    if (state.log) state.log.end();
    if (active === state) active = null;
  }

  function start(config) {
    syncActive();
    if (active) {
      // A stopped run can be replaced once its child has actually exited; a child
      // still tearing down must finish first.
      if (active.run.status === 'running') {
        const err = new Error('A run is already active');
        err.code = 'ACTIVE';
        throw err;
      }
      const child = active.child;
      if (child && child.exitCode === null && child.signalCode === null) {
        const err = new Error('A run is still stopping');
        err.code = 'ACTIVE';
        throw err;
      }
      clearInterval(active.timer);
      if (active.log) active.log.end();
      active = null;
    }
    const id = `${timestampId()}-${crypto.randomBytes(3).toString('hex')}`;
    const runDir = runDirOf(id);
    fs.mkdirSync(runDir, { recursive: true });
    const eventsFile = eventsFileOf(id);
    const models = config.models || {};
    const efforts = config.efforts || {};
    const repeat = config.repeat || 1;
    const agents = config.agents.map((aid) => {
      const known = KNOWN_AGENTS.get(aid);
      return { id: aid, name: (known && known.name) || aid, model: models[aid] || null, effort: efforts[aid] || null };
    });
    const run = {
      id,
      status: 'running',
      startedAt: nowIso(),
      finishedAt: null,
      name: null,
      agents,
      scenarios: config.scenarios.slice(),
      repeat,
      passed: 0,
      attempts: 0,
      finished: 0,
      total: agents.length * config.scenarios.length * repeat,
      costUsd: null,
      errors: 0,
      pid: null,
      serverPid: process.pid,
    };
    runs.set(id, run);
    persist(id);

    const cli = cliPath || path.join(__dirname, '..', '..', 'bin', 'benchmyagent.js');
    const args = [
      cli,
      'run',
      '--yes',
      '--no-open',
      '--agents',
      config.agents.join(','),
      '--scenarios',
      config.scenarios.join(','),
      '--repeat',
      String(repeat),
      '--out',
      runDir,
      '--events',
      eventsFile,
    ];
    for (const [agent, model] of Object.entries(models)) args.push('--model', `${agent}=${model}`);
    for (const [agent, level] of Object.entries(efforts)) args.push('--effort', `${agent}=${level}`);
    if (config.timeoutSec) args.push('--timeout', String(config.timeoutSec));

    const state = { id, run, eventsFile, offset: 0, timer: null, stopping: false, settled: false, log: null, pidsFile: path.join(runDir, 'agents.pids') };
    const log = fs.createWriteStream(path.join(runDir, 'app.log'), { flags: 'a' });
    state.log = log;
    log.on('error', () => {});
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd: dir,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // Lets the run child record its agent pids and kill them on SIGTERM.
        env: { ...process.env, BENCHMYAGENT_PID_FILE: state.pidsFile },
      });
    } catch (err) {
      run.status = 'failed';
      run.finishedAt = nowIso();
      run.error = String(err && err.message ? err.message : err).slice(0, 500);
      persist(id);
      log.end();
      return id;
    }
    state.child = child;
    run.pid = child.pid || null;
    persist(id);
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    active = state;
    state.timer = setInterval(() => tail(state), 100);
    if (state.timer.unref) state.timer.unref();
    child.on('error', (err) => {
      run.error = String(err && err.message ? err.message : err).slice(0, 500);
      settle(state, -1);
    });
    child.on('close', (code) => {
      // The CLI flushes its event file just before exiting; read once more after it is gone.
      setTimeout(() => settle(state, code === null ? -1 : code), 100).unref();
    });
    return id;
  }

  function stop(id) {
    const run = runs.get(id);
    if (!run) return false;
    syncActive(id);
    if (active && active.id === id && !active.settled) {
      active.stopping = true;
      if (run.status === 'running') {
        run.status = 'stopped';
        run.finishedAt = run.finishedAt || nowIso();
        persist(id);
      }
      stopTree(active);
    } else {
      if (run.status === 'running') {
        run.status = 'stopped';
        run.finishedAt = run.finishedAt || nowIso();
        persist(id);
      }
      // The CLI is already gone; detached agents it recorded may still be running.
      killRecordedAgents(path.join(runDirOf(id), 'agents.pids'));
    }
    return true;
  }

  async function close() {
    if (!active || active.settled) return;
    const state = active;
    state.stopping = true;
    clearInterval(state.timer);
    tail(state);
    // Flip the row before the first await so callers that do not await close()
    // still see a stopped run.
    if (state.run.status === 'running') {
      state.run.status = 'stopped';
      state.run.finishedAt = state.run.finishedAt || nowIso();
    }
    persist(state.id);
    stopTree(state);
    // Wait for the CLI to exit, then SIGKILL whatever is left. Never return while
    // the old child still owns the run folder.
    if (!(await waitExit(state.child, 5000))) {
      killTree(state.child, true);
      await waitExit(state.child, 1000);
    }
    killRecordedAgents(state.pidsFile);
    try {
      fs.rmSync(state.pidsFile, { force: true });
    } catch {
      /* best effort */
    }
    settle(state, state.child && state.child.exitCode !== null ? state.child.exitCode : -1);
  }

  function list() {
    discover();
    syncActive();
    return [...runs.values()].sort((a, b) => {
      const at = String(a.startedAt || '');
      const bt = String(b.startedAt || '');
      return at === bt ? String(b.id).localeCompare(String(a.id)) : bt.localeCompare(at);
    });
  }

  function get(id) {
    discover();
    const run = runs.get(id);
    if (!run) return null;
    syncActive(id);
    let events = [];
    try {
      const text = fs.readFileSync(eventsFileOf(id), 'utf8');
      events = parseEventLines(text, 0).events.filter((e) => e.type !== 'output');
    } catch {
      /* a run with no events file (older folder) is still readable */
    }
    const report = readJson(path.join(runDirOf(id), 'results.json'));
    const rawNotes = readJson(path.join(runDirOf(id), 'notes.json'));
    const notes = Array.isArray(rawNotes) ? rawNotes : [];
    return { run, events, report, notes };
  }

  function setName(id, name) {
    const run = runs.get(id);
    if (!run) return false;
    run.name = name;
    persist(id);
    return true;
  }

  function setNote(id, note) {
    const run = runs.get(id);
    if (!run) return false;
    const file = path.join(runDirOf(id), 'notes.json');
    const current = readJson(file);
    const notes = Array.isArray(current) ? current : [];
    const entry = { agent: note.agent, scenario: note.scenario, rep: note.rep, rating: note.rating, comment: note.comment };
    const at = notes.findIndex((n) => n && n.agent === entry.agent && n.scenario === entry.scenario && n.rep === entry.rep);
    if (at >= 0) notes[at] = entry;
    else notes.push(entry);
    writeJson(file, notes);
    return true;
  }

  return {
    dir,
    list,
    get,
    has: (id) => {
      if (!runs.has(id)) discover();
      return runs.has(id);
    },
    start,
    stop,
    close,
    setName,
    setNote,
    isActive: () => {
      syncActive();
      return !!(active && active.run.status === 'running');
    },
    isRunning: (id) => {
      const run = runs.get(id);
      return !!run && run.status === 'running';
    },
    runDir: runDirOf,
    eventsFile: eventsFileOf,
  };
}

module.exports = { createStore, validRunId, EFFORT_LEVELS, readCompleteLines, lineOffset };
