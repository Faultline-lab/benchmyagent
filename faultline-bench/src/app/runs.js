'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { killTree, timestampId } = require('../util');
const { AGENTS, BUILTIN } = require('../agents');

// ponytail: mirrors cli.js EFFORT_LEVELS; update both if a new level ships.
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const KNOWN_AGENTS = new Map([...AGENTS, ...BUILTIN].map((a) => [a.id, a]));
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

function rowFromReport(id, report) {
  const attempts = Array.isArray(report.attempts) ? report.attempts : [];
  let cost = null;
  for (const a of attempts) {
    const c = a && typeof a.costUsd === 'number' ? a.costUsd : a && a.usage && typeof a.usage.costUsd === 'number' ? a.usage.costUsd : null;
    if (c != null) cost = (cost || 0) + c;
  }
  return {
    id,
    status: 'done',
    startedAt: report.startedAt || null,
    finishedAt: report.finishedAt || null,
    name: null,
    agents: (Array.isArray(report.agents) ? report.agents : []).map((a) =>
      typeof a === 'string'
        ? { id: a, name: a, model: null, effort: null }
        : { id: a.id, name: a.name || a.id, model: a.model || null, effort: a.effort || null }
    ),
    scenarios: (Array.isArray(report.scenarios) ? report.scenarios : []).map((s) => (typeof s === 'string' ? s : s && s.id)).filter(Boolean),
    repeat: (report.config && report.config.repeat) || 1,
    passed: attempts.filter((a) => a && a.passed).length,
    attempts: attempts.length,
    finished: attempts.length,
    total: attempts.length,
    costUsd: cost,
  };
}

function normalizeRun(id, raw) {
  const run = raw && typeof raw === 'object' ? raw : {};
  return {
    id,
    status: ['running', 'done', 'stopped', 'failed'].includes(run.status) ? run.status : 'stopped',
    startedAt: run.startedAt || null,
    finishedAt: run.finishedAt || null,
    name: typeof run.name === 'string' ? run.name : null,
    agents: (Array.isArray(run.agents) ? run.agents : []).map((a) =>
      typeof a === 'string'
        ? { id: a, name: a, model: null, effort: null }
        : { id: a.id, name: a.name || a.id, model: a.model || null, effort: a.effort || null }
    ),
    scenarios: (Array.isArray(run.scenarios) ? run.scenarios : []).map((s) => (typeof s === 'string' ? s : s && s.id)).filter(Boolean),
    repeat: numberOr(run.repeat, 1),
    passed: numberOr(run.passed, 0),
    attempts: numberOr(run.attempts, 0),
    finished: numberOr(run.finished, 0),
    total: numberOr(run.total, 0),
    costUsd: typeof run.costUsd === 'number' && Number.isFinite(run.costUsd) ? run.costUsd : null,
    error: typeof run.error === 'string' ? run.error : undefined,
  };
}

function deriveRow(id, runDir) {
  const run = readJson(path.join(runDir, 'run.json'));
  if (run) return normalizeRun(id, run);
  const report = readJson(path.join(runDir, 'results.json'));
  if (report) return rowFromReport(id, report);
  return null;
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
    run.finished = Number.isFinite(event.finished) ? event.finished : run.attempts;
    if (Number.isFinite(event.total) && event.total >= 0) run.total = event.total;
    if (typeof event.costUsd === 'number' && Number.isFinite(event.costUsd)) run.costUsd = Math.round(((run.costUsd || 0) + event.costUsd) * 1e6) / 1e6;
  } else if (event.type === 'run-end') {
    if (run.status === 'running') {
      run.status = 'done';
      run.finishedAt = nowIso();
    }
  } else if (event.type === 'run-error') {
    run.status = 'failed';
    run.finishedAt = nowIso();
    run.error = String(event.message || 'run failed').slice(0, 500);
  }
}

function createStore({ dir, cliPath }) {
  const runs = new Map();
  fs.mkdirSync(dir, { recursive: true });

  // Anything still marked running belongs to a server process that is gone.
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !validRunId(entry.name)) continue;
    const runDir = path.join(dir, entry.name);
    const row = deriveRow(entry.name, runDir);
    if (!row) continue;
    if (row.status === 'running') {
      row.status = 'stopped';
      row.finishedAt = row.finishedAt || nowIso();
      writeJson(path.join(runDir, 'run.json'), row);
    }
    runs.set(entry.name, row);
  }

  let active = null;

  const runDirOf = (id) => path.join(dir, id);
  const runFileOf = (id) => path.join(runDirOf(id), 'run.json');
  const eventsFileOf = (id) => path.join(runDirOf(id), 'events.ndjson');

  function persist(id) {
    const run = runs.get(id);
    if (run) writeJson(runFileOf(id), run);
  }

  function tail(state) {
    let text;
    try {
      text = fs.readFileSync(state.eventsFile, 'utf8');
    } catch {
      return;
    }
    const parsed = parseEventLines(text, state.offset);
    if (!parsed.events.length) {
      state.offset = parsed.next;
      return;
    }
    for (const event of parsed.events) applyEvent(state.run, event);
    state.offset = parsed.next;
    persist(state.id);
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
      // A finished/stopped child can still be in its last milliseconds; detach it rather than refuse a new run.
      if (active.run.status === 'running') {
        const err = new Error('A run is already active');
        err.code = 'ACTIVE';
        throw err;
      }
      clearInterval(active.timer);
      active.settled = true;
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
      costUsd: 0,
    };
    runs.set(id, run);
    persist(id);

    const cli = cliPath || path.join(__dirname, '..', '..', 'bin', 'faultline.js');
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

    const state = { id, run, eventsFile, offset: 0, timer: null, stopping: false, settled: false, log: null };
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
      // Synchronous on Windows so the POST response is not sent while the tree is still alive.
      killTree(active.child, true);
    } else if (run.status === 'running') {
      run.status = 'stopped';
      run.finishedAt = run.finishedAt || nowIso();
      persist(id);
    }
    return true;
  }

  function close() {
    if (!active || active.settled) return;
    const state = active;
    state.stopping = true;
    clearInterval(state.timer);
    tail(state);
    killTree(state.child, true);
    state.run.status = 'stopped';
    state.run.finishedAt = state.run.finishedAt || nowIso();
    persist(state.id);
    if (state.log) state.log.end();
    state.settled = true;
    active = null;
  }

  function list() {
    syncActive();
    return [...runs.values()].sort((a, b) => {
      const at = String(a.startedAt || '');
      const bt = String(b.startedAt || '');
      return at === bt ? String(b.id).localeCompare(String(a.id)) : bt.localeCompare(at);
    });
  }

  function get(id) {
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
    has: (id) => runs.has(id),
    start,
    stop,
    close,
    setName,
    setNote,
    isActive: () => {
      syncActive();
      return !!(active && active.run.status === 'running');
    },
    runDir: runDirOf,
    eventsFile: eventsFileOf,
  };
}

module.exports = { createStore, validRunId, EFFORT_LEVELS };
