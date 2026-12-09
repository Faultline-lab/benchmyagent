// Pure logic for benchmyagent app UI. No DOM, no I/O, no external dependencies.

export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

// Okabe-Ito derived, colour-blind safe. One colour per agent, assigned by column index.
export const AGENT_COLORS = ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9', '#6D28D9', '#64748B'];

export function agentColor(index) {
  const i = Number.isInteger(index) && index >= 0 ? index : 0;
  return AGENT_COLORS[i % AGENT_COLORS.length];
}

export const CATEGORY_LABELS = {
  passed: 'Passed',
  timeout: 'Timed out',
  agent_error: 'Agent crashed or refused',
  no_changes: 'Made no changes',
  broken_code: 'Code does not load / tests crash',
  tests_failed: 'Wrong behavior (tests fail)',
};

const ERROR_CATEGORIES = new Set(['timeout', 'agent_error', 'no_changes', 'broken_code']);
const ENV_ERROR_CATEGORIES = new Set(['timeout', 'agent_error']);
const MAX_LOG_LINES = 2500;
const MAX_SEEN_EVENT_IDS = 5000;

export function isEnvError(attempt) {
  return !!(attempt && !attempt.passed && (ENV_ERROR_CATEGORIES.has(attempt.category) || attempt.agentReportedError === true));
}

export function shortcutHint(platform = '', userAgent = '') {
  const s = `${platform || ''} ${userAgent || ''}`;
  return /mac|iphone|ipad|ipod/i.test(s) ? '⌘K' : 'Ctrl K';
}

// ---------- Math & Formatting ----------

export function wilsonCI(passes, total, z = 1.96) {
  if (!total || total < 0) return null;
  const p = passes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

export function median(xs) {
  const nums = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function fmtDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function fmtTokens(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}

export function fmtCost(usd) {
  if (typeof usd !== 'number' || !Number.isFinite(usd)) return 'not reported';
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function fmtPct(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return '—';
  return `${Math.round(rate * 100)}%`;
}

/** Empty-chart copy: "nothing finished" and "finished but this value was not reported" are different states. */
export function chartEmptyText(columns, missingText) {
  const finished = (columns || []).some((c) => c && ((c.completedCount || 0) > 0 || (c.total || 0) > 0));
  return finished ? missingText : 'No completed attempts yet.';
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

// ---------- URL Hash & State ----------

export function parseHash(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const qIdx = raw.indexOf('?');
  const pathPart = (qIdx >= 0 ? raw.slice(0, qIdx) : raw) || '/runs';
  const queryPart = qIdx >= 0 ? raw.slice(qIdx + 1) : '';
  const params = new URLSearchParams(queryPart);
  const cleanPath = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  const segs = cleanPath.split('/').filter(Boolean);

  if (!segs.length || (segs.length === 1 && segs[0] === 'runs')) {
    return { route: 'runs', params };
  }
  if (segs[0] === 'new') {
    return { route: 'new', params };
  }
  if (segs[0] === 'leaderboard') {
    return { route: 'leaderboard', params };
  }
  if (segs[0] === 'showcase') {
    let runId = null;
    if (segs[1]) {
      try {
        runId = decodeURIComponent(segs[1]);
      } catch {
        return { route: 'not-found', params };
      }
    }
    return { route: 'showcase', runId, params };
  }
  if (segs[0] === 'compare') {
    const ids = (params.get('ids') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return { route: 'compare', ids, params };
  }
  if (segs[0] === 'runs' && segs[1] && segs[2] === 'showcase') {
    try {
      return { route: 'showcase', runId: decodeURIComponent(segs[1]), params };
    } catch {
      return { route: 'not-found', params };
    }
  }
  if (segs[0] === 'runs' && segs[1]) {
    try {
      return { route: 'run', runId: decodeURIComponent(segs[1]), params };
    } catch {
      return { route: 'not-found', params };
    }
  }
  return { route: 'runs', params };
}

export function parseRunParams(input) {
  const get = (k) => {
    if (!input) return null;
    if (typeof input.get === 'function') return input.get(k);
    return input[k] != null ? String(input[k]) : null;
  };
  const validModes = new Set(['all', 'failures', 'passes', 'errors', 'different', 'rated']);
  const rawMode = get('mode') || 'all';
  const mode = validModes.has(rawMode) ? rawMode : 'all';
  const q = get('q') || '';
  const regex = get('regex') === '1' || get('regex') === 'true';
  const rawCost = get('maxCost');
  const maxCost = rawCost !== null && rawCost !== '' && Number.isFinite(Number(rawCost)) ? Number(rawCost) : null;
  const rawTime = get('maxTime');
  const maxTime = rawTime !== null && rawTime !== '' && Number.isFinite(Number(rawTime)) ? Number(rawTime) : null;
  const density = get('density') === 'compact' ? 'compact' : 'comfortable';
  const charts = get('charts') === '1' || get('charts') === 'true';
  const pictures = get('pictures') === '1' || get('pictures') === 'true';
  const cmp = get('cmp') || '';
  const hideRaw = get('hide') || '';
  const hide = hideRaw ? hideRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const sort = get('sort') || 'task';
  const dir = get('dir') === 'desc' ? 'desc' : 'asc';
  const colA = get('colA') || '';
  const colB = get('colB') || '';
  return { mode, q, regex, maxCost, maxTime, density, charts, pictures, cmp, hide, sort, dir, colA, colB };
}

export function buildRunHash(runId, state) {
  const s = state || {};
  const p = new URLSearchParams();
  if (s.mode && s.mode !== 'all') p.set('mode', s.mode);
  if (s.q) p.set('q', s.q);
  if (s.regex) p.set('regex', '1');
  if (s.maxCost != null && Number.isFinite(s.maxCost)) p.set('maxCost', String(s.maxCost));
  if (s.maxTime != null && Number.isFinite(s.maxTime)) p.set('maxTime', String(s.maxTime));
  if (s.density === 'compact') p.set('density', 'compact');
  if (s.charts) p.set('charts', '1');
  if (s.pictures) p.set('pictures', '1');
  if (s.cmp) p.set('cmp', s.cmp);
  if (Array.isArray(s.hide) && s.hide.length) p.set('hide', s.hide.join(','));
  if (s.sort && s.sort !== 'task') p.set('sort', s.sort);
  if (s.dir === 'desc') p.set('dir', 'desc');
  if (s.colA) p.set('colA', s.colA);
  if (s.colB) p.set('colB', s.colB);
  const qs = p.toString();
  return `#/runs/${encodeURIComponent(runId)}${qs ? `?${qs}` : ''}`;
}

// ---------- Fun suite & Showcase helpers ----------

/** A scenario with hasSolution false has no reference answer: oracle/no-op cannot run it. */
export function scenarioHasSolution(scenario) {
  return !(scenario && scenario.hasSolution === false);
}

/** Built-ins are unusable only when no selected task has a reference solution. */
export function builtinsDisabled(scenarios, selectedIds) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  const chosen = (scenarios || []).filter((s) => selected.has(s.id));
  return chosen.length > 0 && chosen.every((s) => !scenarioHasSolution(s));
}

/** Checked agent ids safe to send: a disabled built-in never reaches the run payload. */
export function startableAgentIds(agents, selectedIds, builtinsBlocked) {
  const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
  return (agents || [])
    .filter((a) => selected.has(a.id) && !(builtinsBlocked && a.builtin))
    .map((a) => a.id);
}

export function defaultSuite(scenarios) {
  const suites = new Set();
  for (const s of scenarios || []) for (const name of s.suites || []) suites.add(name);
  if (suites.has('fun')) return 'fun';
  if (suites.has('quick')) return 'quick';
  if (suites.has('full')) return 'full';
  return [...suites][0] || 'all';
}

/** Sandboxed preview URL: origin + runId + encoded site path segments. */
export function previewUrl(previewOrigin, runId, sitePath) {
  if (!previewOrigin || !runId || !sitePath) return null;
  const segments = String(sitePath)
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .map((s) => encodeURIComponent(s));
  if (!segments.length) return null;
  return `${String(previewOrigin).replace(/\/+$/, '')}/${encodeURIComponent(String(runId))}/${segments.join('/')}`;
}

/** Star ratings arrive as numbers, JSON strings or stale up/down notes; only 1-5 is a rating. */
export function validRating(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

/** Notes API payload: agent id, scenario id, integer rep, 1-5 rating (null clears), comment always a string. */
export function notePayload(agent, scenario, rep, rating, comment = '') {
  const n = Number(rep);
  return {
    agent: String(agent),
    scenario: String(scenario),
    rep: Number.isInteger(n) && n >= 1 ? n : 1,
    rating: validRating(rating),
    comment: typeof comment === 'string' ? comment : '',
  };
}

// ---------- SSE Event Reducer & Run Hydration ----------

export function attemptKey(agent, scenario, rep) {
  return `${agent}::${scenario}::${rep}`;
}

export function createLiveRunState(meta = {}) {
  return {
    id: meta.id || meta.runId || '',
    name: meta.name || '',
    status: meta.status || 'running',
    startedAt: meta.startedAt || null,
    finishedAt: meta.finishedAt || null,
    agents: Array.isArray(meta.agents) ? [...meta.agents] : [],
    scenarios: Array.isArray(meta.scenarios) ? [...meta.scenarios] : [],
    repeat: meta.repeat || 1,
    total: meta.total || 0,
    finished: meta.finished || 0,
    references: meta.references || {},
    error: meta.error || null,
    attempts: new Map(),
    logs: new Map(),
    seenEventIds: new Set(),
  };
}

function recordSeenEventId(seen, idStr) {
  if (!idStr) return;
  if (seen.has(idStr)) return;
  if (seen.size >= MAX_SEEN_EVENT_IDS) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  seen.add(idStr);
}

export function reduceRunEvent(state, ev, eventId = null) {
  if (!ev || typeof ev !== 'object') return state;
  const idStr = eventId != null && eventId !== '' ? String(eventId) : null;
  if (idStr && state.seenEventIds.has(idStr)) {
    return state;
  }

  // Hot path for output events: append in place without cloning attempts or seenEventIds.
  if (ev.type === 'output') {
    recordSeenEventId(state.seenEventIds, idStr);
    const k = attemptKey(ev.agent, ev.scenario, ev.rep);
    let lines = state.logs.get(k);
    if (!lines) {
      lines = [];
      state.logs.set(k, lines);
    }
    if (lines.length >= MAX_LOG_LINES) lines.shift();
    lines.push(String(ev.line ?? ''));
    return state;
  }

  const seenEventIds = new Set(state.seenEventIds);
  recordSeenEventId(seenEventIds, idStr);
  const next = {
    ...state,
    attempts: new Map(state.attempts),
    logs: state.logs,
    seenEventIds,
  };

  if (ev.type === 'run-start') {
    next.id = ev.runId || next.id;
    next.status = next.status === 'stopped' ? 'stopped' : 'running';
    next.startedAt = next.startedAt || ev.t || null;
    if (Array.isArray(ev.agents)) {
      const existingById = new Map((state.agents || []).map((a) => [a.id, a]));
      next.agents = ev.agents.map((a) => {
        const prev = existingById.get(a.id) || {};
        return {
          ...prev,
          ...a,
          model: a.model ?? prev.model ?? null,
          effort: a.effort ?? prev.effort ?? null,
          builtin: a.builtin ?? prev.builtin,
        };
      });
    }
    if (Array.isArray(ev.scenarios)) {
      const existingSc = new Map(
        (state.scenarios || []).map((s) => (typeof s === 'string' ? [s, { id: s, title: s }] : [s.id, s]))
      );
      next.scenarios = ev.scenarios.map((s) => {
        const obj = typeof s === 'string' ? { id: s, title: s } : s;
        const prev = existingSc.get(obj.id) || {};
        return { ...prev, ...obj };
      });
    }
    if (ev.repeat) next.repeat = ev.repeat;
    if (typeof ev.total === 'number') next.total = ev.total;

    const reps = next.repeat || 1;
    for (const ag of next.agents) {
      for (const sc of next.scenarios) {
        for (let rep = 1; rep <= reps; rep++) {
          const k = attemptKey(ag.id, sc.id, rep);
          if (!next.attempts.has(k)) {
            next.attempts.set(k, {
              agent: ag.id,
              scenario: sc.id,
              rep,
              state: 'waiting',
              model: ag.model || null,
              effort: ag.effort || null,
              passed: null,
              category: null,
              reason: null,
              durationMs: null,
              tests: null,
              usage: { inputTokens: null, outputTokens: null, costUsd: null },
              files: { log: null, diff: null, render: null },
            });
          }
        }
      }
    }
    return next;
  }

  if (ev.type === 'attempt-start') {
    const k = attemptKey(ev.agent, ev.scenario, ev.rep);
    const prev = next.attempts.get(k) || { agent: ev.agent, scenario: ev.scenario, rep: ev.rep, usage: {}, files: {} };
    if (prev.state !== 'done') {
      next.attempts.set(k, {
        ...prev,
        state: 'running',
        startedAt: ev.t || prev.startedAt || null,
      });
    }
    return next;
  }

  if (ev.type === 'attempt-end') {
    const k = attemptKey(ev.agent, ev.scenario, ev.rep);
    const prev = next.attempts.get(k) || { agent: ev.agent, scenario: ev.scenario, rep: ev.rep, files: {} };
    const usage = ev.usage || {};
    const tokensObj = ev.tokens && typeof ev.tokens === 'object' ? ev.tokens : {};
    const costUsd = ev.costUsd ?? usage.costUsd ?? null;
    const inputTokens = ev.inputTokens ?? tokensObj.input ?? usage.inputTokens ?? null;
    const outputTokens = ev.outputTokens ?? tokensObj.output ?? usage.outputTokens ?? null;
    const prevFiles = prev.files || {};
    const evFiles = ev.files && typeof ev.files === 'object' ? ev.files : {};
    const evTests = ev.tests || {};
    next.attempts.set(k, {
      ...prev,
      state: 'done',
      passed: ev.passed === true,
      category: ev.category || (ev.passed ? 'passed' : 'tests_failed'),
      reason: ev.reason ?? null,
      durationMs: ev.durationMs ?? null,
      tests: {
        passed: evTests.passed ?? 0,
        total: evTests.total ?? 0,
        failed: evTests.failed ?? Math.max(0, (evTests.total ?? 0) - (evTests.passed ?? 0)),
        failures: Array.isArray(evTests.failures) ? evTests.failures : [],
      },
      costUsd,
      inputTokens,
      outputTokens,
      usage: { inputTokens, outputTokens, costUsd, turns: usage.turns ?? null },
      model: ev.model ?? prev.model ?? null,
      effort: ev.effort ?? prev.effort ?? null,
      files: {
        log: evFiles.log ?? prevFiles.log ?? null,
        diff: evFiles.diff ?? prevFiles.diff ?? null,
        render: evFiles.render ?? prevFiles.render ?? null,
      },
      renderError: ev.renderError ?? prev.renderError ?? null,
      agentReportedError: ev.agentReportedError ?? prev.agentReportedError ?? false,
      exitCode: ev.exitCode ?? prev.exitCode ?? null,
      changes: ev.changes ?? prev.changes ?? null,
      touchedTests: ev.touchedTests ?? prev.touchedTests ?? null,
      webLookup: ev.webLookup ?? prev.webLookup ?? null,
    });
    if (typeof ev.finished === 'number') next.finished = ev.finished;
    else {
      let doneCount = 0;
      for (const a of next.attempts.values()) if (a.state === 'done') doneCount++;
      next.finished = doneCount;
    }
    if (typeof ev.total === 'number') next.total = ev.total;
    return next;
  }

  if (ev.type === 'run-end') {
    next.status = next.status === 'stopped' ? 'stopped' : 'done';
    next.finishedAt = ev.t || next.finishedAt || null;
    return next;
  }

  if (ev.type === 'run-error') {
    next.status = 'failed';
    next.error = ev.message || 'Run failed';
    return next;
  }

  return next;
}

export function hydrateRun(runId, apiData) {
  const data = apiData || {};
  if (data.report) {
    const r = data.report;
    return {
      id: r.runId || runId,
      name: data.name || r.name || '',
      status: data.status || 'done',
      startedAt: r.startedAt || data.startedAt || null,
      finishedAt: r.finishedAt || data.finishedAt || null,
      config: r.config || {},
      agents: Array.isArray(r.agents) ? r.agents : [],
      scenarios: Array.isArray(r.scenarios) ? r.scenarios : [],
      repeat: r.config?.repeat || 1,
      total: (r.attempts || []).length,
      finished: (r.attempts || []).length,
      references: r.references || {},
      attempts: (r.attempts || []).map((a) => ({ ...a, state: 'done' })),
      logs: new Map(),
      error: data.error || null,
      notes: Array.isArray(data.notes) ? data.notes : [],
    };
  }

  let live = createLiveRunState({
    id: runId,
    name: data.name || '',
    status: data.status || 'running',
    startedAt: data.startedAt || null,
    finishedAt: data.finishedAt || null,
    error: data.error || null,
    agents: Array.isArray(data.agents) ? data.agents : [],
    scenarios: Array.isArray(data.scenarios) ? data.scenarios.map((s) => (typeof s === 'string' ? { id: s, title: s } : s)) : [],
    repeat: data.repeat || 1,
    total: data.total || 0,
    finished: data.finished || 0,
  });
  for (const ev of data.events || []) {
    live = reduceRunEvent(live, ev);
  }
  if (data.status) live.status = data.status;
  live.error = data.error || live.error || null;
  live.finishedAt = data.finishedAt || live.finishedAt || null;
  live.startedAt = data.startedAt || live.startedAt || null;
  if (typeof data.total === 'number' && data.total > live.total) live.total = data.total;
  if (typeof data.finished === 'number' && data.finished > live.finished) live.finished = data.finished;
  return {
    ...live,
    attempts: [...live.attempts.values()],
    notes: Array.isArray(data.notes) ? data.notes : [],
  };
}

// ---------- Matrix Construction & Aggregation ----------

export function columnKey(agentId, model, effort) {
  return `${agentId || ''}::${model || ''}::${effort || ''}`;
}

function mostCommonNonEmpty(values) {
  const counts = new Map();
  for (const v of values) {
    if (!v) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  let best = null;
  let bestN = 0;
  for (const [k, n] of counts) {
    if (n > bestN) {
      best = k;
      bestN = n;
    }
  }
  return best;
}

function normalizeAttempt(a) {
  const usage = a.usage || {};
  const tokObj = a.tokens && typeof a.tokens === 'object' ? a.tokens : null;
  const inputTokens = a.inputTokens ?? tokObj?.input ?? usage.inputTokens ?? null;
  const outputTokens = a.outputTokens ?? tokObj?.output ?? usage.outputTokens ?? null;
  const costUsd = a.costUsd ?? usage.costUsd ?? null;
  const tokens =
    typeof a.tokens === 'number' && Number.isFinite(a.tokens)
      ? a.tokens
      : typeof inputTokens === 'number' || typeof outputTokens === 'number'
        ? (inputTokens || 0) + (outputTokens || 0)
        : null;
  const tests = a.tests || { passed: 0, total: 0, failed: 0, failures: [] };
  return {
    ...a,
    state: a.state || (a.passed === null || a.passed === undefined ? 'waiting' : 'done'),
    tests: {
      passed: tests.passed ?? 0,
      total: tests.total ?? 0,
      failed: tests.failed ?? Math.max(0, (tests.total ?? 0) - (tests.passed ?? 0)),
      failures: Array.isArray(tests.failures) ? tests.failures : [],
    },
    inputTokens,
    outputTokens,
    tokens,
    costUsd: typeof costUsd === 'number' && Number.isFinite(costUsd) ? costUsd : null,
    durationMs: typeof a.durationMs === 'number' && Number.isFinite(a.durationMs) ? a.durationMs : null,
  };
}

export function buildMatrix(runModel, notesList = []) {
  const model = runModel || {};
  const attemptsRaw = Array.isArray(model.attempts)
    ? model.attempts
    : model.attempts instanceof Map
      ? [...model.attempts.values()]
      : [];
  const attempts = attemptsRaw.map(normalizeAttempt);
  const scenarios = Array.isArray(model.scenarios) ? model.scenarios : [];
  const declaredAgents = Array.isArray(model.agents) ? model.agents : [];
  const references = model.references || {};

  // Index notes by (agent, scenario, rep)
  const noteMap = new Map();
  for (const n of notesList || []) {
    if (!n) continue;
    noteMap.set(attemptKey(n.agent, n.scenario, n.rep), n);
  }

  // Group into columns by agent + model + effort
  const colMap = new Map();
  const agentMeta = new Map(declaredAgents.map((a) => [a.id, a]));

  // Seed columns from declared agents so zero-attempt runs still show columns
  for (const ag of declaredAgents) {
    const mine = attempts.filter((a) => a.agent === ag.id);
    if (!mine.length) {
      const m = ag.model || null;
      const e = ag.effort || null;
      const isBuiltin = !!ag.builtin || ag.id === 'oracle' || ag.id === 'noop';
      const key = columnKey(ag.id, m, e);
      colMap.set(key, {
        key,
        agentId: ag.id,
        agentName: ag.name || ag.id,
        builtin: isBuiltin,
        model: m,
        effort: e,
        modelLabel: m || (isBuiltin ? 'no AI' : 'not reported'),
        effortLabel: e || '',
      });
    }
  }

  for (const a of attempts) {
    const ag = agentMeta.get(a.agent) || {};
    const m = a.model || ag.model || null;
    const e = a.effort || ag.effort || null;
    const isBuiltin = !!ag.builtin || a.agent === 'oracle' || a.agent === 'noop';
    const key = columnKey(a.agent, m, e);
    if (!colMap.has(key)) {
      colMap.set(key, {
        key,
        agentId: a.agent,
        agentName: ag.name || a.agent,
        builtin: isBuiltin,
        model: m,
        effort: e,
        modelLabel: m || (isBuiltin ? 'no AI' : 'not reported'),
        effortLabel: e || '',
      });
    }
  }

  // Map each attempt to its column key (handling fallback when attempt didn't repeat model/effort)
  const colKeysByAgent = new Map();
  for (const col of colMap.values()) {
    if (!colKeysByAgent.has(col.agentId)) colKeysByAgent.set(col.agentId, []);
    colKeysByAgent.get(col.agentId).push(col.key);
  }

  const getColKeyForAttempt = (a) => {
    const ag = agentMeta.get(a.agent) || {};
    const k = columnKey(a.agent, a.model || ag.model || null, a.effort || ag.effort || null);
    if (colMap.has(k)) return k;
    return (colKeysByAgent.get(a.agent) || [])[0] || k;
  };

  // Compute full unfiltered column totals (environment errors excluded from solve rate)
  const repeatCount = Number(model.repeat || model.config?.repeat || 1) || 1;
  const runEnded = Boolean(model.status && model.status !== 'running');
  const columns = [...colMap.values()].map((col) => {
    const allForCol = attempts.filter((a) => getColKeyForAttempt(a) === col.key);
    const mine = allForCol.filter((a) => a.state === 'done');
    const errors = mine.filter(isEnvError).length;
    const valid = mine.filter((a) => !isEnvError(a));
    const passed = valid.filter((a) => a.passed).length;
    const total = valid.length;
    const completedCount = mine.length;
    const planned = Math.max(completedCount, allForCol.length, scenarios.length * repeatCount);
    const durations = mine.map((a) => a.durationMs).filter((d) => d != null);
    const costs = mine.map((a) => a.costUsd).filter((c) => c != null);
    const toks = mine.map((a) => a.tokens).filter((t) => t != null);
    const allTokens = mine.map((a) => a.tokens);
    return {
      ...col,
      passed,
      total,
      errors,
      completedCount,
      planned,
      passRate: total ? passed / total : null,
      ci: total ? wilsonCI(passed, total) : null,
      avgDurationMs: durations.length ? durations.reduce((x, y) => x + y, 0) / durations.length : null,
      medianDurationMs: median(durations),
      totalTokens: toks.length ? toks.reduce((x, y) => x + y, 0) : null,
      hasTokens: allTokens.some((t) => t != null),
      totalCost: costs.length ? costs.reduce((x, y) => x + y, 0) : null,
      hasCost: costs.length > 0,
      durations,
    };
  });

  // Scenario list (include any scenario mentioned only in attempts too)
  const scMap = new Map(scenarios.map((s) => [s.id, s]));
  for (const a of attempts) {
    if (!scMap.has(a.scenario)) scMap.set(a.scenario, { id: a.scenario, title: a.scenario, category: '' });
  }

  const rows = [...scMap.values()].map((sc) => {
    const cells = Object.create(null);
    for (const col of columns) {
      const cellAttempts = attempts
        .filter((a) => a.scenario === sc.id && getColKeyForAttempt(a) === col.key)
        .sort((x, y) => (x.rep || 1) - (y.rep || 1));

      const done = cellAttempts.filter((a) => a.state === 'done');
      const running = cellAttempts.filter((a) => a.state === 'running');
      const envErrorCount = done.filter(isEnvError).length;
      const validDone = done.filter((a) => !isEnvError(a));
      const passedCount = validDone.filter((a) => a.passed).length;
      const failedCount = validDone.filter((a) => !a.passed).length;
      const errorCount = done.filter(
        (a) => !a.passed && (ERROR_CATEGORIES.has(a.category) || a.agentReportedError || a.renderError)
      ).length;
      const testsPassed = done.reduce((sum, a) => sum + (a.tests?.passed || 0), 0);
      const testsTotal = done.reduce((sum, a) => sum + (a.tests?.total || 0), 0);
      const failedTests = [];
      for (const a of done) {
        for (const f of a.tests?.failures || []) {
          if (!failedTests.includes(f)) failedTests.push(f);
        }
      }
      const durations = done.map((a) => a.durationMs).filter((d) => d != null);
      const costs = done.map((a) => a.costUsd).filter((c) => c != null);
      const toks = done.map((a) => a.tokens).filter((t) => t != null);

      const cellNotes = cellAttempts
        .map((a) => noteMap.get(attemptKey(a.agent, a.scenario, a.rep)))
        .filter(Boolean);
      const hasNote = cellNotes.some((n) => n.rating || (n.comment && n.comment.trim()));
      const primaryRating = cellNotes.find((n) => n.rating)?.rating || null;

      const renderAttempt = cellAttempts.find((a) => a.files?.render);
      const renderErrorAttempt = cellAttempts.find((a) => a.renderError);
      const cellState = running.length && !runEnded
        ? 'running'
        : done.length && done.length === cellAttempts.length
          ? 'done'
          : done.length > 0
            ? 'partial'
            : cellAttempts.length
              ? (runEnded ? 'stopped' : 'waiting')
              : 'empty';

      cells[col.key] = {
        colKey: col.key,
        agentId: col.agentId,
        agentName: col.agentName,
        builtin: col.builtin,
        model: mostCommonNonEmpty(cellAttempts.map((a) => a.model)) || col.model,
        effort: mostCommonNonEmpty(cellAttempts.map((a) => a.effort)) || col.effort,
        attempts: cellAttempts,
        state: cellState,
        startedAtMs: !runEnded && running[0]?.startedAt ? Date.parse(running[0].startedAt) : null,
        attemptCount: done.length,
        validCount: validDone.length,
        totalReps: cellAttempts.length,
        passedCount,
        failedCount,
        errorCount,
        envErrorCount,
        passRate: validDone.length ? passedCount / validDone.length : null,
        testsPassed,
        testsTotal,
        failedTests,
        avgDurationMs: durations.length ? durations.reduce((x, y) => x + y, 0) / durations.length : null,
        totalTokens: toks.length ? toks.reduce((x, y) => x + y, 0) : null,
        totalCost: costs.length ? costs.reduce((x, y) => x + y, 0) : null,
        hasNote,
        rating: primaryRating,
        renderPath: renderAttempt?.files?.render || null,
        renderError: renderErrorAttempt?.renderError || null,
        referencePath: references[sc.id] || null,
        matched: true,
      };
    }
    return { scenario: sc, cells };
  });

  return { columns, rows, references };
}

// ---------- Search, Filtering, & Sorting ----------

function hasNestedQuantifier(pattern) {
  const stack = [{ hasQuant: false }];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuant: false });
      continue;
    }
    if (ch === ')') {
      const closed = stack.length > 1 ? stack.pop() : { hasQuant: false };
      let nextIdx = i + 1;
      let repeating = false;
      if (pattern[nextIdx] === '+' || pattern[nextIdx] === '*') {
        repeating = true;
      } else if (pattern[nextIdx] === '{') {
        const rest = pattern.slice(nextIdx);
        const m = rest.match(/^\{(\d+)(?:,(\d*))?\}/);
        if (m) {
          const min = Number(m[1]);
          const max = m[2] === '' ? Infinity : m[2] != null ? Number(m[2]) : min;
          if (max > 1) repeating = true;
        }
      }
      if (repeating && closed.hasQuant) return true;
      if (closed.hasQuant || repeating) stack[stack.length - 1].hasQuant = true;
      continue;
    }
    if (ch === '+' || ch === '*') {
      stack[stack.length - 1].hasQuant = true;
    } else if (ch === '{') {
      const m = pattern.slice(i).match(/^\{(\d+)(?:,(\d*))?\}/);
      if (m) {
        const min = Number(m[1]);
        const max = m[2] === '' ? Infinity : m[2] != null ? Number(m[2]) : min;
        if (max > 1) stack[stack.length - 1].hasQuant = true;
      }
    }
  }
  return false;
}

export function compileSearch(query, useRegex) {
  const q = String(query || '').trim();
  if (!q) return { ok: true, active: false, match: () => true };
  if (useRegex) {
    if (q.length > 200 || hasNestedQuantifier(q)) {
      return { ok: false, active: true, error: 'Regex pattern too complex (nested quantifiers are disallowed)', match: () => true };
    }
    try {
      const re = new RegExp(q, 'i');
      return {
        ok: true,
        active: true,
        match: (text) => {
          const s = String(text || '');
          return re.test(s.length > 4000 ? s.slice(0, 4000) : s);
        },
      };
    } catch (err) {
      return { ok: false, active: true, error: `Invalid regex: ${err.message}`, match: () => true };
    }
  }
  const needle = q.toLowerCase();
  return { ok: true, active: true, match: (text) => String(text || '').toLowerCase().includes(needle) };
}

export function isTaskDifferent(row, columns) {
  const rates = [];
  for (const col of columns) {
    const cell = row.cells[col.key];
    if (cell && cell.attemptCount > 0 && cell.passRate != null) {
      rates.push(Math.round(cell.passRate * 1000));
    }
  }
  if (rates.length < 2) return false;
  return new Set(rates).size > 1;
}

export function filterMatrix(matrix, state) {
  const s = state || parseRunParams({});
  const hiddenSet = new Set(s.hide || []);
  const visibleCols = matrix.columns.filter((c) => !hiddenSet.has(c.key));
  const colsForCheck = visibleCols.length ? visibleCols : matrix.columns;
  const search = compileSearch(s.q, s.regex);
  const searchError = search.ok ? null : search.error;

  const hasMode = s.mode && s.mode !== 'all';
  const hasCost = s.maxCost != null && Number.isFinite(s.maxCost);
  const hasTime = s.maxTime != null && Number.isFinite(s.maxTime);
  const hasSearch = search.active && search.ok;
  const anyFilter = hasMode || hasCost || hasTime || hasSearch;

  const filteredRows = [];
  for (const row of matrix.rows) {
    const sc = row.scenario;
    const taskText = `${sc.id} ${sc.title || ''} ${sc.category || ''} ${sc.difficulty || ''}`;
    const taskMatchesSearch = hasSearch && search.match(taskText);
    const diffOk = s.mode !== 'different' || isTaskDifferent(row, colsForCheck);

    if (s.mode === 'different' && !diffOk) continue;

    const nextCells = Object.create(null);
    let anyCellMatched = false;

    for (const col of matrix.columns) {
      const cell = row.cells[col.key];
      if (!cell) continue;

      if (!anyFilter) {
        nextCells[col.key] = { ...cell, matched: true };
        anyCellMatched = true;
        continue;
      }

      let ok = true;
      if (s.mode === 'failures') ok = cell.failedCount > 0;
      else if (s.mode === 'passes') ok = cell.passedCount > 0;
      else if (s.mode === 'errors') ok = cell.errorCount > 0;
      else if (s.mode === 'rated') ok = cell.hasNote;
      else if (s.mode === 'different') ok = cell.attemptCount > 0;

      if (ok && hasCost) {
        ok = cell.totalCost != null && cell.totalCost <= s.maxCost;
      }
      if (ok && hasTime) {
        ok = cell.avgDurationMs != null && cell.avgDurationMs <= s.maxTime * 1000;
      }
      if (ok && hasSearch && !taskMatchesSearch) {
        const cellText = [
          col.agentName,
          col.agentId,
          col.modelLabel,
          col.effortLabel,
          ...cell.failedTests,
          ...cell.attempts.map((a) => `${a.category || ''} ${a.reason || ''} ${a.renderError || ''}`),
        ].join(' ');
        ok = search.match(cellText);
      }

      if (ok && !hiddenSet.has(col.key)) anyCellMatched = true;
      nextCells[col.key] = { ...cell, matched: ok };
    }

    if (!anyFilter || anyCellMatched) {
      filteredRows.push({ scenario: sc, cells: nextCells });
    }
  }

  return {
    columns: matrix.columns, // Header totals NEVER mutated by row/cell filters
    visibleColumns: visibleCols,
    rows: filteredRows,
    matchedRowCount: filteredRows.length,
    totalRowCount: matrix.rows.length,
    searchError,
    isFiltered: anyFilter,
  };
}

function cmpNullableNum(a, b, mult) {
  const aOk = typeof a === 'number' && Number.isFinite(a);
  const bOk = typeof b === 'number' && Number.isFinite(b);
  if (!aOk && !bOk) return 0;
  if (!aOk) return 1;
  if (!bOk) return -1;
  return (a - b) * mult;
}

export function sortMatrixRows(rows, sortKey, dir = 'asc') {
  const mult = dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (!sortKey || sortKey === 'task') {
      const ta = a.scenario.title || a.scenario.id;
      const tb = b.scenario.title || b.scenario.id;
      return ta.localeCompare(tb) * mult;
    }
    if (sortKey === 'category') {
      const ca = a.scenario.category || '';
      const cb = b.scenario.category || '';
      return (ca.localeCompare(cb) || (a.scenario.title || '').localeCompare(b.scenario.title || '')) * mult;
    }
    const ca = a.cells[sortKey];
    const cb = b.cells[sortKey];
    const rateCmp = cmpNullableNum(ca?.passRate, cb?.passRate, mult);
    if (rateCmp !== 0) return rateCmp;
    const ta = ca && ca.testsTotal ? ca.testsPassed / ca.testsTotal : null;
    const tb = cb && cb.testsTotal ? cb.testsPassed / cb.testsTotal : null;
    const testCmp = cmpNullableNum(ta, tb, mult);
    if (testCmp !== 0) return testCmp;
    return cmpNullableNum(ca?.avgDurationMs, cb?.avgDurationMs, mult);
  });
}

export function sortRuns(runs, key = 'startedAt', dir = 'desc') {
  const mult = dir === 'desc' ? -1 : 1;
  return [...runs].sort((a, b) => {
    if (key === 'name') return String(a.name || a.id).localeCompare(String(b.name || b.id)) * mult;
    if (key === 'status') return String(a.status || '').localeCompare(String(b.status || '')) * mult;
    if (key === 'errors') return ((a.errors || 0) - (b.errors || 0)) * mult;
    if (key === 'solveRate') {
      const va = Math.max(0, (a.attempts || 0) - (a.envErrors ?? a.errors ?? 0));
      const vb = Math.max(0, (b.attempts || 0) - (b.envErrors ?? b.errors ?? 0));
      const ra = va ? a.passed / va : null;
      const rb = vb ? b.passed / vb : null;
      return cmpNullableNum(ra, rb, mult);
    }
    if (key === 'costUsd') {
      return cmpNullableNum(a.costUsd, b.costUsd, mult);
    }
    const ta = Date.parse(a.startedAt || 0) || 0;
    const tb = Date.parse(b.startedAt || 0) || 0;
    return (ta - tb) * mult;
  });
}

// ---------- Compare ----------

export function selectCompareIds(urlIds, availableRuns = []) {
  const validSet = availableRuns && availableRuns.length
    ? new Set(availableRuns.map((r) => r.id))
    : null;
  const seen = new Set();
  const out = [];
  for (const raw of urlIds || []) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) continue;
    if (validSet && !validSet.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  if (!out.length && availableRuns && availableRuns.length >= 2) {
    return [availableRuns[0].id, availableRuns[1].id];
  }
  return out;
}

export function compareColumns(baseMatrix, otherMatrix) {
  const badges = new Map();
  if (!baseMatrix || !otherMatrix) return badges;

  const otherRows = new Map(otherMatrix.rows.map((r) => [r.scenario.id, r]));
  const findOtherCol = (col) =>
    otherMatrix.columns.find((c) => c.key === col.key) ||
    otherMatrix.columns.find((c) => c.agentId === col.agentId && c.model === col.model) ||
    otherMatrix.columns.find((c) => c.agentId === col.agentId);

  for (const row of baseMatrix.rows) {
    const oRow = otherRows.get(row.scenario.id);
    for (const col of baseMatrix.columns) {
      const bCell = row.cells[col.key];
      const oCol = findOtherCol(col);
      const oCell = oRow && oCol ? oRow.cells[oCol.key] : null;
      const mapKey = `${row.scenario.id}::${col.key}`;

      const bValid = bCell ? (bCell.validCount ?? bCell.attemptCount) : 0;
      const oValid = oCell ? (oCell.validCount ?? oCell.attemptCount) : 0;

      if (!bCell || bValid === 0) {
        badges.set(mapKey, { status: 'missing', delta: null, otherCell: oCell });
        continue;
      }
      if (!oCell || oValid === 0) {
        badges.set(mapKey, { status: 'new', delta: null, otherCell: null });
        continue;
      }
      const delta = (bCell.passRate ?? 0) - (oCell.passRate ?? 0);
      const status = delta > 0.001 ? 'gained' : delta < -0.001 ? 'lost' : 'same';
      badges.set(mapKey, { status, delta, baseRate: bCell.passRate, otherRate: oCell.passRate, otherCell: oCell });
    }
  }
  return badges;
}

// ---------- Leaderboard ----------

export function buildLeaderboard(runDetailsList) {
  const groups = new Map();

  for (const run of runDetailsList || []) {
    if (!run || run.status !== 'done') continue;
    const agents = Array.isArray(run.agents) ? run.agents : [];
    const agentMap = new Map(agents.map((a) => [a.id, a]));
    const attempts = Array.isArray(run.attempts) ? run.attempts : [];

    for (const raw of attempts) {
      const a = normalizeAttempt(raw);
      if (a.state !== 'done' || a.passed === null) continue;
      const ag = agentMap.get(a.agent) || {};
      if (ag.builtin || a.agent === 'oracle' || a.agent === 'noop') continue;

      const model = a.model || ag.model || null;
      const effort = a.effort || ag.effort || null;
      const key = columnKey(a.agent, model, effort);

      if (!groups.has(key)) {
        groups.set(key, {
          key,
          agentId: a.agent,
          agentName: ag.name || a.agent,
          model,
          modelLabel: model || 'not reported',
          effort: effort || null,
          attempts: 0,
          passed: 0,
          errors: 0,
          tasks: new Set(),
          durations: [],
          tokensTotal: 0,
          hasTokens: false,
          costTotal: 0,
          hasCost: false,
          runs: new Set(),
        });
      }
      const g = groups.get(key);
      if (run.id || run.runId) g.runs.add(run.id || run.runId);
      if (a.tokens != null) {
        g.tokensTotal += a.tokens;
        g.hasTokens = true;
      }
      if (a.costUsd != null) {
        g.costTotal += a.costUsd;
        g.hasCost = true;
      }

      if (isEnvError(a)) {
        g.errors++;
        continue;
      }

      g.attempts++;
      if (a.passed) g.passed++;
      if (a.scenario) g.tasks.add(a.scenario);
      if (a.durationMs != null) g.durations.push(a.durationMs);
    }
  }

  const entries = [...groups.values()].map((g) => {
    const uniqueTasks = g.tasks.size;
    const solveRate = g.attempts ? g.passed / g.attempts : null;
    const ci = g.attempts ? wilsonCI(g.passed, g.attempts) : null;
    const lowSample = g.attempts > 0 && (uniqueTasks < 5 || g.attempts < 15);
    return {
      key: g.key,
      agentId: g.agentId,
      agentName: g.agentName,
      model: g.model,
      modelLabel: g.modelLabel,
      effort: g.effort,
      attempts: g.attempts,
      passed: g.passed,
      errors: g.errors,
      uniqueTasks,
      runIds: [...g.runs],
      runCount: g.runs.size,
      solveRate,
      noValidRuns: g.attempts === 0,
      ci,
      medianDurationMs: median(g.durations),
      totalTokens: g.hasTokens ? g.tokensTotal : null,
      totalCost: g.hasCost ? g.costTotal : null,
      costPerSolve: g.hasCost && g.passed > 0 ? g.costTotal / g.passed : null,
      // Under 5 tasks x 3 repeats (= 15 attempts across at least 5 distinct tasks)
      lowSample,
      rank: null,
    };
  });

  const tierOf = (e) => (e.attempts === 0 ? 2 : e.lowSample ? 1 : 0);
  entries.sort((a, b) => {
    const ta = tierOf(a);
    const tb = tierOf(b);
    if (ta !== tb) return ta - tb;
    if (ta === 2) return a.errors - b.errors || a.agentName.localeCompare(b.agentName);
    return (b.solveRate ?? -1) - (a.solveRate ?? -1) || b.attempts - a.attempts || a.agentName.localeCompare(b.agentName);
  });

  let rankedIdx = 0;
  let prevRate = null;
  let prevRank = null;
  for (const e of entries) {
    if (e.attempts === 0 || e.lowSample) {
      e.rank = null;
      continue;
    }
    rankedIdx++;
    if (prevRate !== null && Math.abs(e.solveRate - prevRate) < 1e-9) {
      e.rank = prevRank;
    } else {
      e.rank = rankedIdx;
      prevRate = e.solveRate;
      prevRank = rankedIdx;
    }
  }

  return entries;
}

export function sortLeaderboard(entries, key = 'solveRate', dir = 'desc') {
  const mult = dir === 'desc' ? -1 : 1;
  return [...entries].sort((a, b) => {
    if (a.attempts === 0 && b.attempts > 0) return 1;
    if (b.attempts === 0 && a.attempts > 0) return -1;
    if (key === 'name') return a.agentName.localeCompare(b.agentName) * mult;
    if (key === 'attempts') return (a.attempts - b.attempts) * mult;
    if (key === 'errors') return (a.errors - b.errors) * mult;
    if (key === 'medianDurationMs') {
      return cmpNullableNum(a.medianDurationMs, b.medianDurationMs, mult);
    }
    if (key === 'costPerSolve') {
      return cmpNullableNum(a.costPerSolve, b.costPerSolve, mult);
    }
    return cmpNullableNum(a.solveRate, b.solveRate, mult) || (a.attempts - b.attempts) * mult;
  });
}

// ---------- Export & Diff ----------

export function neutralizeCsvCell(val) {
  let s = val == null ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportMatrixCsv(matrix, visibleColumns, runName = '') {
  const cols = visibleColumns && visibleColumns.length ? visibleColumns : matrix.columns;
  const header = ['Run', 'Task ID', 'Task Title', 'Category'];
  for (const col of cols) {
    const label = `${col.agentName} (${col.modelLabel}${col.effortLabel ? ` · ${col.effortLabel}` : ''})`;
    header.push(`${label} Pass`, `${label} Errors`, `${label} Tests`, `${label} Avg Time`, `${label} Tokens`, `${label} Cost`, `${label} Failures`);
  }
  const lines = [header.map(neutralizeCsvCell).join(',')];

  for (const row of matrix.rows) {
    const sc = row.scenario;
    const record = [runName, sc.id, sc.title || sc.id, sc.category || ''];
    for (const col of cols) {
      const c = row.cells[col.key];
      if (!c || !c.attemptCount) {
        record.push('', '', '', '', '', '', '');
      } else {
        record.push(
          `${c.passedCount}/${c.validCount ?? c.attemptCount}`,
          String(c.envErrorCount ?? 0),
          `${c.testsPassed}/${c.testsTotal}`,
          c.avgDurationMs != null ? fmtDuration(c.avgDurationMs) : '',
          c.totalTokens != null ? String(c.totalTokens) : '',
          c.totalCost != null ? String(c.totalCost) : 'not reported',
          c.failedTests.join('; ')
        );
      }
    }
    lines.push(record.map(neutralizeCsvCell).join(','));
  }
  return lines.join('\n');
}

export function exportMatrixJson(runModel, filteredMatrix) {
  return JSON.stringify(
    {
      runId: runModel.id,
      name: runModel.name || null,
      status: runModel.status,
      columns: filteredMatrix.columns,
      rows: filteredMatrix.rows.map((r) => ({
        scenario: r.scenario,
        cells: r.cells,
      })),
    },
    null,
    2
  );
}

export function parseDiffLines(diffText) {
  if (!diffText || !String(diffText).trim()) return [];
  return String(diffText)
    .split(/\r?\n/)
    .map((line) => {
      let kind = 'ctx';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) kind = 'file';
      else if (line.startsWith('@@')) kind = 'hunk';
      else if (line.startsWith('+')) kind = 'add';
      else if (line.startsWith('-')) kind = 'del';
      return { kind, text: line };
    });
}
