import {
  CATEGORY_LABELS,
  EFFORT_LEVELS,
  agentColor,
  attemptKey,
  buildLeaderboard,
  buildMatrix,
  buildRunHash,
  builtinsDisabled,
  compareColumns,
  createLiveRunState,
  defaultSuite,
  exportMatrixCsv,
  exportMatrixJson,
  filterMatrix,
  fmtCost,
  fmtDate,
  fmtDuration,
  fmtPct,
  fmtTokens,
  hydrateRun,
  notePayload,
  parseDiffLines,
  parseHash,
  parseRunParams,
  previewUrl,
  reduceRunEvent,
  selectCompareIds,
  shortcutHint,
  sortLeaderboard,
  sortMatrixRows,
  sortRuns,
  startableAgentIds,
  validRating,
} from './lib.js';
import {
  refreshChartTheme,
  renderCostChart,
  renderSolveRateChart,
  renderSolveVsCostChart,
  renderSolveVsTimeChart,
  renderTimeChart,
} from './charts.js';

const mainEl = document.getElementById('main');
const liveStatusEl = document.getElementById('live-status');
const connBanner = document.getElementById('conn-banner');
const connBannerText = document.getElementById('conn-banner-text');
const connRetryBtn = document.getElementById('conn-retry-btn');
const themeSelect = document.getElementById('theme-select');
const runPickerBtn = document.getElementById('run-picker-btn');

const cellDialog = document.getElementById('cell-dialog');
const cellDialogTitle = document.getElementById('cell-dialog-title');
const cellDialogSub = document.getElementById('cell-dialog-sub');
const cellDialogTabs = document.getElementById('cell-dialog-tabs');
const cellDialogBody = document.getElementById('cell-dialog-body');
const cellDialogClose = document.getElementById('cell-dialog-close');
const repPrevBtn = document.getElementById('rep-prev-btn');
const repNextBtn = document.getElementById('rep-next-btn');
const repLabel = document.getElementById('rep-label');
const noteForm = document.getElementById('cell-note-form');
const noteUpBtn = document.getElementById('note-up-btn');
const noteDownBtn = document.getElementById('note-down-btn');
const noteCommentInput = document.getElementById('note-comment');
const noteSaveBtn = document.getElementById('note-save-btn');
const noteStatus = document.getElementById('note-status');

const pickerDialog = document.getElementById('picker-dialog');
const pickerCloseBtn = document.getElementById('picker-close-btn');
const pickerSearchInput = document.getElementById('picker-search');
const pickerListEl = document.getElementById('picker-list');

const confirmDialog = document.getElementById('confirm-dialog');
const confirmBody = document.getElementById('confirm-dialog-body');
const confirmCancelBtn = document.getElementById('confirm-cancel-btn');
const confirmOkBtn = document.getElementById('confirm-ok-btn');

let activeCleanup = null;
let dialogContext = null;
let routeToken = 0;
let routeQueue = Promise.resolve();
let confirmCleanup = null;

function initAuthToken() {
  let params = null;
  try {
    params = new URLSearchParams(window.location.search);
  } catch {
    params = null;
  }
  const fromUrl = (params && params.get('token')) || '';
  if (fromUrl) {
    try {
      sessionStorage.setItem('benchmyagent-token', fromUrl);
    } catch {
      /* storage may be blocked; the URL token still works for this load */
    }
    try {
      params.delete('token');
      const search = params.toString();
      history.replaceState(null, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`);
    } catch {
      /* leave the address bar alone when history is unavailable */
    }
  }
  if (fromUrl) return fromUrl;
  try {
    return sessionStorage.getItem('benchmyagent-token') || '';
  } catch {
    return '';
  }
}

const authToken = initAuthToken();

const TAB_KEYS = ['tests', 'diff', 'log', 'picture', 'details'];
const TAB_LABELS = { tests: 'Tests', diff: 'Diff', log: 'Log', picture: 'Picture', details: 'Details' };

function selectDialogTab(tab, focus) {
  if (!dialogContext) return;
  dialogContext.activeTab = tab;
  renderDialogBody(dialogContext);
  if (focus) document.getElementById(`tab-${tab}`)?.focus();
}

function initDialogTabs() {
  setChildren(
    cellDialogTabs,
    ...TAB_KEYS.map((t) =>
      h(
        'button',
        {
          id: `tab-${t}`,
          type: 'button',
          role: 'tab',
          className: 'tab-btn',
          'aria-controls': 'cell-dialog-body',
          'aria-selected': t === 'tests' ? 'true' : 'false',
          tabindex: t === 'tests' ? '0' : '-1',
          'data-focus-key': `tab:${t}`,
          onClick: () => selectDialogTab(t, true),
        },
        TAB_LABELS[t]
      )
    )
  );
  cellDialogTabs.addEventListener('keydown', (e) => {
    if (!dialogContext) return;
    const idx = TAB_KEYS.indexOf(dialogContext.activeTab);
    let nextIdx = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TAB_KEYS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TAB_KEYS.length) % TAB_KEYS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TAB_KEYS.length - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    selectDialogTab(TAB_KEYS[nextIdx], true);
  });
}

function closeAllDialogs() {
  if (cellDialog.open) cellDialog.close();
  if (pickerDialog.open) pickerDialog.close();
  if (confirmDialog.open) confirmDialog.close();
}

function isInside(parent, node) {
  let cur = node;
  while (cur) {
    if (cur === parent) return true;
    cur = cur.parentNode;
  }
  return false;
}

function findByFocusKey(container, key) {
  if (!key) return null;
  for (const el of container.querySelectorAll('[data-focus-key]')) {
    if (el.getAttribute('data-focus-key') === key) return el;
  }
  return null;
}

function preserveFocus(container, renderFn) {
  const active = document.activeElement;
  let focusKey = null;
  let focusId = null;
  let selStart = null;
  let selEnd = null;
  if (active && isInside(container, active)) {
    focusKey = active.getAttribute ? active.getAttribute('data-focus-key') : null;
    focusId = !focusKey && active.id ? active.id : null;
    if (typeof active.selectionStart === 'number') {
      selStart = active.selectionStart;
      selEnd = active.selectionEnd;
    }
  }
  const openDetailsKeys = [];
  for (const det of container.querySelectorAll('details')) {
    if (det.open) {
      const k = det.getAttribute('data-focus-key');
      if (k) openDetailsKeys.push(k);
    }
  }

  renderFn();

  for (const k of openDetailsKeys) {
    const det = findByFocusKey(container, k);
    if (det) det.open = true;
  }
  const target = focusKey
    ? findByFocusKey(container, focusKey)
    : focusId
      ? document.getElementById(focusId)
      : null;
  if (target && typeof target.focus === 'function') {
    target.focus();
    if (selStart != null && typeof target.setSelectionRange === 'function') {
      try {
        target.setSelectionRange(selStart, selEnd ?? selStart);
      } catch {
        /* ignore non-text inputs */
      }
    }
  }
}

// ---------- DOM & API Helpers ----------

function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      el.append(document.createTextNode(String(child)));
    } else {
      el.append(child);
    }
  }
}

function setChildren(el, ...children) {
  el.replaceChildren();
  appendChildren(el, children);
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'className') el.className = String(v);
      else if (k === 'textContent') el.textContent = String(v);
      else if (k === 'disabled' || k === 'checked' || k === 'selected' || k === 'hidden' || k === 'open') {
        if (v) el.setAttribute(k, '');
        el[k] = Boolean(v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        el.setAttribute(k, String(v));
      }
    }
  }
  appendChildren(el, children);
  return el;
}

function notReportedNode(label = 'not reported') {
  return h('span', {}, h('span', { 'aria-hidden': 'true' }, '—'), h('span', { className: 'sr-only' }, label));
}

function costNode(usd, isBuiltin = false) {
  if (typeof usd === 'number' && Number.isFinite(usd)) return fmtCost(usd);
  return isBuiltin ? 'no AI' : notReportedNode('not reported');
}

function tokensNode(tokens, isBuiltin = false) {
  if (typeof tokens === 'number' && Number.isFinite(tokens)) return fmtTokens(tokens);
  return isBuiltin ? 'no AI' : notReportedNode('not reported');
}

// Set the shared --agent-color without an inline style attribute (CSP-safe).
function colorize(el, color) {
  if (el && el.style && typeof el.style.setProperty === 'function' && color) {
    el.style.setProperty('--agent-color', color);
  }
  return el;
}

function columnCost(col) {
  return typeof col.totalCost === 'number' && Number.isFinite(col.totalCost) && col.completedCount
    ? col.totalCost / col.completedCount
    : null;
}

function columnTime(col) {
  return typeof col.avgDurationMs === 'number' && Number.isFinite(col.avgDurationMs) ? col.avgDurationMs : null;
}

/** Winner card + three headline metrics for the active run. */
function renderSummaryStrip(columns) {
  const usable = (columns || []).filter((c) => c.total > 0 && c.passRate != null);
  if (!usable.length) return null;

  const ranked = [...usable].sort((a, b) => {
    const rate = b.passRate - a.passRate;
    if (Math.abs(rate) > 1e-9) return rate;
    const cost = (columnCost(a) ?? Infinity) - (columnCost(b) ?? Infinity);
    if (cost) return cost;
    return (columnTime(a) ?? Infinity) - (columnTime(b) ?? Infinity);
  });
  const winner = ranked[0];
  const winnerIndex = (columns || []).indexOf(winner);

  const leader = (valueOf, better) => {
    const list = usable
      .map((c, index) => ({ col: c, index: (columns || []).indexOf(c), value: valueOf(c) }))
      .filter((x) => typeof x.value === 'number' && Number.isFinite(x.value))
      .sort((a, b) => (better === 'high' ? b.value - a.value : a.value - b.value));
    return list;
  };

  const metricCard = (label, direction, list, format, deltaText) => {
    if (!list.length) return null;
    const first = list[0];
    const second = list[1];
    const delta = second ? deltaText(first.value, second.value) : null;
    return h(
      'article',
      { className: 'metric-card' },
      h('div', { className: 'metric-head' }, h('h3', { textContent: label }), h('span', { className: 'direction-label', textContent: direction })),
      h('div', { className: 'metric-value tabular' }, format(first.value)),
      h(
        'p',
        { className: 'muted' },
        colorize(h('span', { className: 'agent-dot', 'aria-hidden': 'true' }), agentColor(first.index)),
        h('span', { textContent: ` ${first.col.agentName}` }),
        second ? h('span', { textContent: ` · ${delta} vs ${second.col.agentName}` }) : null
      )
    );
  };

  const totalTime = winner.durations && winner.durations.length ? winner.durations.reduce((a, b) => a + b, 0) : null;

  return h(
    'div',
    { className: 'summary-strip' },
    h(
      'article',
      { className: 'winner-card' },
      h(
        'div',
        { className: 'winner-top' },
        colorize(h('span', { className: 'agent-bar', 'aria-hidden': 'true' }), agentColor(winnerIndex)),
        h('span', { className: 'badge-best', textContent: 'Best Overall' })
      ),
      h('h2', { textContent: winner.agentName }),
      h('p', { className: 'muted', textContent: `${winner.modelLabel}${winner.effortLabel ? ` · ${winner.effortLabel} effort` : ''}` }),
      h(
        'dl',
        { className: 'winner-stats' },
        h('div', {}, h('dt', { textContent: 'Solve rate' }), h('dd', { className: 'tabular', textContent: fmtPct(winner.passRate) })),
        h('div', {}, h('dt', { textContent: 'Total cost' }), h('dd', { className: 'tabular', textContent: winner.totalCost != null ? fmtCost(winner.totalCost) : 'not reported' })),
        h('div', {}, h('dt', { textContent: 'Total time' }), h('dd', { className: 'tabular', textContent: totalTime != null ? fmtDuration(totalTime) : '—' }))
      )
    ),
    metricCard('Solve Rate', 'Higher is better', leader((c) => c.passRate, 'high'), (v) => fmtPct(v), (a, b) => `${Math.round((a - b) * 100)} pts`),
    metricCard('Avg Cost / Task', 'Lower is better', leader(columnCost, 'low'), (v) => fmtCost(v), (a, b) => `${fmtCost(Math.abs(a - b))} ${a < b ? 'less' : 'more'}`),
    metricCard('Avg Time / Task', 'Lower is better', leader(columnTime, 'low'), (v) => fmtDuration(v), (a, b) => `${fmtDuration(Math.abs(a - b))} ${a < b ? 'faster' : 'slower'}`)
  );
}

function getToken() {
  return authToken;
}

function setConnError(message) {
  if (!message) {
    connBanner.hidden = true;
    return;
  }
  connBannerText.textContent = message;
  connBanner.hidden = false;
}

function announce(text) {
  liveStatusEl.textContent = text;
}

async function apiGet(url) {
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json', 'X-Benchmyagent-Token': getToken() } });
  } catch {
    setConnError('Connection to local server lost. Check that "benchmyagent" is running.');
    throw new Error('Server unreachable');
  }
  setConnError(null);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function apiPost(url, body) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Benchmyagent-Token': getToken(),
      },
      body: JSON.stringify(body || {}),
    });
  } catch {
    setConnError('Connection to local server lost. Check that "benchmyagent" is running.');
    throw new Error('Server unreachable');
  }
  setConnError(null);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function apiText(url) {
  const res = await fetch(url, { headers: { 'X-Benchmyagent-Token': getToken() } });
  if (!res.ok) throw new Error(`Failed to load file (${res.status})`);
  return res.text();
}

function runFileUrl(runId, relPath) {
  const safeSegs = String(relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..')
    .map((s) => encodeURIComponent(s));
  return `/api/runs/${encodeURIComponent(runId)}/files/${safeSegs.join('/')}?token=${encodeURIComponent(getToken())}`;
}

function statusPill(status) {
  const cls =
    status === 'done' || status === 'passed'
      ? 'pill ok'
      : status === 'failed' || status === 'stopped'
        ? 'pill bad'
        : status === 'running'
          ? 'pill accent'
          : 'pill';
  return h('span', { className: cls }, status || 'unknown');
}

function downloadText(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showStateBox(title, body, actionEl = null) {
  setChildren(
    mainEl,
    h(
      'div',
      { className: 'empty-box' },
      h('h2', { textContent: title }),
      body ? h('p', { className: 'muted', textContent: body }) : null,
      actionEl
    )
  );
}

function openConfirm(title, message, okLabel, onConfirm, okClass = 'btn btn-danger') {
  if (confirmCleanup) {
    confirmCleanup();
    confirmCleanup = null;
  }
  document.getElementById('confirm-dialog-title').textContent = title;
  confirmBody.textContent = message;
  confirmOkBtn.textContent = okLabel;
  confirmOkBtn.className = okClass;
  const cleanup = () => {
    confirmOkBtn.removeEventListener('click', onOk);
    confirmCancelBtn.removeEventListener('click', onCancel);
    confirmDialog.removeEventListener('close', onClose);
    if (confirmCleanup === cleanup) confirmCleanup = null;
  };
  const onOk = async () => {
    cleanup();
    confirmDialog.close();
    try {
      await onConfirm();
    } catch (err) {
      setConnError((err && err.message) || 'Action failed');
    }
  };
  const onCancel = () => {
    cleanup();
    confirmDialog.close();
  };
  const onClose = () => {
    cleanup();
  };
  confirmCleanup = cleanup;
  confirmOkBtn.addEventListener('click', onOk);
  confirmCancelBtn.addEventListener('click', onCancel);
  confirmDialog.addEventListener('close', onClose);
  confirmDialog.showModal();
}

// ---------- Theme ----------

function applyTheme(mode) {
  const root = document.documentElement;
  const dark =
    mode === 'dark' ||
    (mode === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  root.setAttribute('data-theme', dark ? 'dark' : 'light');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', dark ? '#0B0E14' : '#F8F9FA');
  }
  refreshChartTheme();
}

function initTheme() {
  let saved = 'auto';
  try {
    saved = localStorage.getItem('benchmyagent-theme') || 'auto';
  } catch {
    /* ignore storage failures */
  }
  themeSelect.value = saved;
  applyTheme(saved);
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) {
      mq.addEventListener('change', () => {
        if (themeSelect.value === 'auto') applyTheme('auto');
      });
    }
  }
  const pickerKbd = document.getElementById('picker-kbd');
  if (pickerKbd) {
    pickerKbd.textContent = shortcutHint(navigator.platform, navigator.userAgent);
  }
  themeSelect.addEventListener('change', () => {
    const val = themeSelect.value;
    try {
      localStorage.setItem('benchmyagent-theme', val);
    } catch {
      /* ignore */
    }
    applyTheme(val);
  });
}

// ---------- Global Run Switcher (Ctrl/Cmd+K) ----------

let pickerInputHandler = null;
let pickerKeyHandler = null;
let pickerListKeyHandler = null;

async function openRunPicker() {
  if (cellDialog.open || confirmDialog.open) return;
  pickerSearchInput.value = '';
  pickerSearchInput.removeAttribute('aria-activedescendant');
  setChildren(pickerListEl, h('li', { role: 'none', className: 'muted', textContent: 'Loading runs…' }));
  pickerDialog.showModal();
  pickerSearchInput.focus();

  let runs = [];
  try {
    runs = await apiGet('/api/runs');
  } catch (err) {
    setChildren(pickerListEl, h('li', { role: 'none', className: 'error-inline', textContent: err.message }));
    return;
  }

  let activeIdx = 0;
  let currentFiltered = [];

  const updateActiveOption = () => {
    const btns = pickerListEl.querySelectorAll('.picker-item');
    btns.forEach((btn, i) => {
      const selected = i === activeIdx;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.className = `picker-item${selected ? ' is-active' : ''}`;
    });
    const activeBtn = btns[activeIdx];
    if (activeBtn && activeBtn.id) {
      pickerSearchInput.setAttribute('aria-activedescendant', activeBtn.id);
    } else {
      pickerSearchInput.removeAttribute('aria-activedescendant');
    }
  };

  const renderItems = (q) => {
    const needle = String(q || '').trim().toLowerCase();
    currentFiltered = (runs || []).filter((r) => {
      if (!needle) return true;
      const hay = `${r.id} ${r.name || ''} ${r.status} ${(r.agents || []).map((a) => a.name || a.id).join(' ')}`.toLowerCase();
      return hay.includes(needle);
    });
    activeIdx = 0;
    if (!currentFiltered.length) {
      pickerSearchInput.removeAttribute('aria-activedescendant');
      setChildren(pickerListEl, h('li', { role: 'none', className: 'muted', textContent: 'No matching runs.' }));
      return;
    }
    setChildren(
      pickerListEl,
      ...currentFiltered.map((r, i) =>
        h(
          'li',
          { role: 'none' },
          h(
            'button',
            {
              id: `picker-opt-${i}`,
              type: 'button',
              role: 'option',
              'aria-selected': i === 0 ? 'true' : 'false',
              className: `picker-item${i === 0 ? ' is-active' : ''}`,
              onClick: () => {
                pickerDialog.close();
                window.location.hash = `#/runs/${encodeURIComponent(r.id)}`;
              },
            },
            h(
              'span',
              {},
              h('strong', { textContent: r.name || r.id }),
              r.name ? h('span', { className: 'muted mono', textContent: ` · ${r.id}` }) : null
            ),
            statusPill(r.status)
          )
        )
      )
    );
    updateActiveOption();
  };

  renderItems('');
  if (pickerInputHandler) pickerSearchInput.removeEventListener('input', pickerInputHandler);
  if (pickerKeyHandler) pickerSearchInput.removeEventListener('keydown', pickerKeyHandler);
  if (pickerListKeyHandler) pickerListEl.removeEventListener('keydown', pickerListKeyHandler);

  pickerInputHandler = () => renderItems(pickerSearchInput.value);
  pickerKeyHandler = (e) => {
    const btns = pickerListEl.querySelectorAll('.picker-item');
    if (!btns.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % btns.length;
      updateActiveOption();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + btns.length) % btns.length;
      updateActiveOption();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = btns[activeIdx] || btns[0];
      if (target) target.click();
    }
  };
  pickerListKeyHandler = (e) => {
    const btns = pickerListEl.querySelectorAll('.picker-item');
    if (!btns.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % btns.length;
      updateActiveOption();
      btns[activeIdx]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + btns.length) % btns.length;
      updateActiveOption();
      btns[activeIdx]?.focus();
    }
  };

  pickerSearchInput.addEventListener('input', pickerInputHandler);
  pickerSearchInput.addEventListener('keydown', pickerKeyHandler);
  pickerListEl.addEventListener('keydown', pickerListKeyHandler);
}

runPickerBtn.addEventListener('click', openRunPicker);
pickerCloseBtn.addEventListener('click', () => pickerDialog.close());

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    if (cellDialog.open || confirmDialog.open) return;
    e.preventDefault();
    if (pickerDialog.open) pickerDialog.close();
    else openRunPicker();
  }
});

// ---------- Route 1: #/runs ----------

async function renderRunsList(token = routeToken) {
  showStateBox('Loading runs…', 'Fetching benchmark history from the local server.');
  let runs;
  try {
    runs = await apiGet('/api/runs');
  } catch (err) {
    if (token !== routeToken) return null;
    showStateBox(
      'Unable to load runs',
      err.message,
      h('button', { type: 'button', className: 'btn btn-primary', onClick: () => route() }, 'Retry')
    );
    return null;
  }
  if (token !== routeToken) return null;

  let query = '';
  let sortKey = 'startedAt';
  let sortDir = 'desc';
  const selectedForCompare = new Set();
  let timer = null;
  let overviewRunId = null;
  let overviewNode = null;

  // One GET for the newest finished run gives the Overview its winner and charts.
  const loadOverview = async () => {
    const done = (runs || [])
      .filter((r) => r.status === 'done')
      .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    const latest = done[0];
    if (!latest) {
      overviewNode = null;
      overviewRunId = null;
      return;
    }
    if (overviewRunId === latest.id && overviewNode) return;
    try {
      const detail = await apiGet(`/api/runs/${encodeURIComponent(latest.id)}`);
      if (token !== routeToken) return;
      const model = hydrateRun(latest.id, detail);
      const matrix = buildMatrix(model, model.notes);
      const summary = renderSummaryStrip(matrix.columns);
      overviewRunId = latest.id;
      if (!summary) {
        overviewNode = null;
        return;
      }
      overviewNode = h(
        'section',
        { className: 'overview', 'aria-label': 'Latest run overview' },
        h(
          'div',
          { className: 'overview-head' },
          h('h2', { textContent: 'Latest run overview' }),
          h('a', { href: `#/runs/${encodeURIComponent(latest.id)}`, className: 'btn btn-sm' }, `Open ${latest.name || latest.id}`)
        ),
        summary,
        h(
          'div',
          { className: 'charts-strip overview-charts' },
          renderSolveRateChart(matrix.columns),
          renderCostChart(matrix.columns)
        )
      );
    } catch {
      overviewNode = null;
      overviewRunId = null;
    }
  };

  const draw = () => {
    const filtered = (runs || []).filter((r) => {
      if (!query.trim()) return true;
      const needle = query.trim().toLowerCase();
      const hay = `${r.id} ${r.name || ''} ${r.status} ${(r.agents || []).map((a) => `${a.name} ${a.id} ${a.model || ''}`).join(' ')}`.toLowerCase();
      return hay.includes(needle);
    });
    const sorted = sortRuns(filtered, sortKey, sortDir);

    const cmpBtn = h(
      'button',
      {
        type: 'button',
        className: 'btn btn-sm',
        disabled: selectedForCompare.size < 2,
        onClick: () => {
          window.location.hash = `#/compare?ids=${[...selectedForCompare].map(encodeURIComponent).join(',')}`;
        },
      },
      `Compare Selected (${selectedForCompare.size})`
    );

    const head = h(
      'div',
      { className: 'page-head' },
      h('h1', { textContent: 'Benchmark Runs' }),
      h(
        'div',
        { className: 'page-actions' },
        h('label', { className: 'sr-only', for: 'runs-filter-input' }, 'Filter runs'),
        h('input', {
          id: 'runs-filter-input',
          name: 'filter',
          className: 'runs-filter',
          type: 'search',
          autocomplete: 'off',
          spellcheck: 'false',
          placeholder: 'Filter runs…',
          value: query,
          onInput: (e) => {
            const pos = e.target.selectionStart;
            query = e.target.value;
            draw();
            const inp = document.getElementById('runs-filter-input');
            if (inp) {
              inp.focus();
              if (pos != null) inp.setSelectionRange(pos, pos);
            }
          },
        }),
        cmpBtn,
        h('a', { href: '#/new', className: 'btn btn-primary btn-sm' }, 'New Run')
      )
    );

    if (!runs.length) {
      preserveFocus(mainEl, () =>
        setChildren(
          mainEl,
          head,
          h(
            'div',
            { className: 'empty-box' },
            h('h2', { textContent: 'No runs recorded yet' }),
            h('p', { className: 'muted', textContent: 'Configure agents and tasks to start your first local benchmark.' }),
            h('a', { href: '#/new', className: 'btn btn-primary' }, 'Create First Run')
          )
        )
      );
      return;
    }

    const thSort = (label, key) => {
      const active = sortKey === key;
      const arrow = active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
      return h(
        'th',
        { 'aria-sort': active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none' },
        h(
          'button',
          {
            type: 'button',
            className: 'sort-btn',
            'data-focus-key': `sort:${key}`,
            onClick: () => {
              if (sortKey === key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
              else {
                sortKey = key;
                sortDir = key === 'name' || key === 'status' ? 'asc' : 'desc';
              }
              draw();
            },
          },
          `${label}${arrow}`
        )
      );
    };

    const tbody = h(
      'tbody',
      {},
      ...sorted.map((r) => {
        const validAttempts = Math.max(0, (r.attempts || 0) - (r.errors || 0));
        const solveRate = validAttempts ? (r.passed || 0) / validAttempts : null;
        const agentsSummary = (r.agents || [])
          .map((a) => `${a.name || a.id}${a.model ? ` (${a.model})` : ''}`)
          .join(', ');
        const durMs = r.finishedAt && r.startedAt ? Date.parse(r.finishedAt) - Date.parse(r.startedAt) : null;
        const isPartial =
          r.status !== 'running' &&
          ((r.total > 0 && (r.attempts || 0) < r.total) || (r.status === 'stopped' && r.total > 0));
        const allBuiltin =
          Array.isArray(r.agents) &&
          r.agents.length > 0 &&
          r.agents.every((a) => a.builtin || a.id === 'oracle' || a.id === 'noop');
        const solvedCell =
          r.status === 'running'
            ? `${r.finished || 0}/${r.total || r.attempts || 0} done`
            : isPartial
              ? h(
                  'span',
                  {},
                  `${r.passed || 0}/${r.attempts || 0} of ${r.total} planned `,
                  h('span', { className: 'pill warn' }, 'partial')
                )
              : `${r.passed || 0}/${validAttempts} (${fmtPct(solveRate)})`;
        return h(
          'tr',
          {},
          h(
            'td',
            {},
            h(
              'label',
              { className: 'check-hit' },
              h('input', {
                type: 'checkbox',
                name: 'compare',
                'aria-label': `Select ${r.name || r.id} for compare`,
                checked: selectedForCompare.has(r.id),
                onChange: (e) => {
                  if (e.target.checked) selectedForCompare.add(r.id);
                  else selectedForCompare.delete(r.id);
                  cmpBtn.disabled = selectedForCompare.size < 2;
                  cmpBtn.textContent = `Compare Selected (${selectedForCompare.size})`;
                },
              })
            )
          ),
          h(
            'td',
            {},
            h('a', { href: `#/runs/${encodeURIComponent(r.id)}` }, h('strong', { textContent: r.name || r.id })),
            r.name ? h('div', { className: 'muted mono', textContent: r.id }) : null
          ),
          h('td', {}, statusPill(r.status)),
          h('td', {}, agentsSummary || '—'),
          h('td', { className: 'tabular' }, `${(r.scenarios || []).length} × ${r.repeat || 1}`),
          h(
            'td',
            { className: 'tabular' },
            solvedCell
          ),
          h('td', { className: 'tabular' }, String(r.errors || 0)),
          h('td', { className: 'tabular' }, costNode(r.costUsd, allBuiltin)),
          h('td', { className: 'tabular' }, fmtDate(r.startedAt)),
          h('td', { className: 'tabular' }, fmtDuration(durMs))
        );
      })
    );

    preserveFocus(mainEl, () =>
      setChildren(
        mainEl,
        head,
        overviewNode,
        h(
          'div',
          { className: 'table-scroll' },
          h(
            'table',
            { className: 'data-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col' }, 'Select'),
                thSort('Run', 'name'),
                thSort('Status', 'status'),
                h('th', { scope: 'col' }, 'Agents'),
                h('th', { scope: 'col' }, 'Tasks'),
                thSort('Solved', 'solveRate'),
                thSort('Errors', 'errors'),
                thSort('Cost', 'costUsd'),
                thSort('Started', 'startedAt'),
                h('th', { scope: 'col' }, 'Duration')
              )
            ),
            tbody
          )
        )
      )
    );
  };

  await loadOverview();
  draw();

  if (runs.some((r) => r.status === 'running')) {
    timer = setInterval(async () => {
      try {
        runs = await apiGet('/api/runs');
        if (token !== routeToken) return;
        await loadOverview();
        if (token !== routeToken) return;
        draw();
        if (!runs.some((r) => r.status === 'running')) clearInterval(timer);
      } catch {
        /* banner already notifies user */
      }
    }, 3000);
  }
  return () => {
    if (timer) clearInterval(timer);
  };
}

// ---------- Route 2: #/new ----------

async function renderNewRun(token = routeToken) {
  showStateBox('Loading configuration…', 'Detecting installed agents and benchmark scenarios.');
  let agents, scenarios;
  try {
    [agents, scenarios] = await Promise.all([apiGet('/api/agents'), apiGet('/api/scenarios')]);
  } catch (err) {
    if (token !== routeToken) return null;
    showStateBox(
      'Unable to load agents or scenarios',
      err.message,
      h('button', { type: 'button', className: 'btn btn-primary', onClick: () => route() }, 'Retry')
    );
    return null;
  }
  if (token !== routeToken) return null;

  const selectedAgents = new Set();
  const models = {};
  const efforts = {};
  let suiteFilter = defaultSuite(scenarios);
  const selectedScenarios = new Set(
    scenarios.filter((s) => suiteFilter === 'all' || (s.suites || []).includes(suiteFilter)).map((s) => s.id)
  );
  if (!selectedScenarios.size && scenarios.length) {
    scenarios.forEach((s) => selectedScenarios.add(s.id));
    suiteFilter = 'all';
  }
  let repeat = 1;
  let timeoutSec = '';
  let submitError = null;
  let submitting = false;

  const requestStart = () => {
    if (submitting) return;
    const runAgents = startableAgentIds(agents, selectedAgents, builtinsDisabled(scenarios, selectedScenarios));
    if (!runAgents.length) {
      submitError = 'Select at least one agent.';
      draw();
      return;
    }
    if (!selectedScenarios.size) {
      submitError = 'Select at least one task.';
      draw();
      return;
    }
    const repNum = Number(repeat);
    if (!Number.isInteger(repNum) || repNum < 1 || repNum > 20) {
      submitError = 'Repeats must be a whole number from 1 to 20.';
      draw();
      return;
    }

    const payload = {
      agents: runAgents,
      scenarios: [...selectedScenarios],
      repeat: repNum,
      models: {},
      efforts: {},
    };
    for (const id of runAgents) {
      if (models[id] && models[id].trim()) payload.models[id] = models[id].trim();
      if (efforts[id]) payload.efforts[id] = efforts[id];
    }
    if (timeoutSec !== '' && Number(timeoutSec) > 0) {
      payload.timeoutSec = Number(timeoutSec);
    }

    const agentNames = runAgents
      .map((id) => agents.find((a) => a.id === id)?.name || id)
      .join(', ');
    const total = runAgents.length * selectedScenarios.size * repNum;
    const usesAi = agents.some((a) => runAgents.includes(a.id) && !a.builtin);
    const message =
      `Start ${agentNames} on ${selectedScenarios.size} task${selectedScenarios.size === 1 ? '' : 's'} × ${repNum} repeat${repNum === 1 ? '' : 's'} = ${total} attempts? ` +
      (usesAi
        ? 'Selected coding agents run with auto-approve permissions and consume your own AI subscription or API quota.'
        : 'Built-in agents run locally with no AI usage.');

    openConfirm(
      'Start Benchmark Run',
      message,
      'Start Run',
      async () => {
        submitting = true;
        submitError = null;
        draw();
        try {
          const res = await apiPost('/api/runs', payload);
          window.location.hash = `#/runs/${encodeURIComponent(res.id)}`;
        } catch (err) {
          submitting = false;
          submitError = err.message;
          draw();
        }
      },
      'btn btn-primary'
    );
  };

  const draw = () => {
    const visibleScenarios =
      suiteFilter === 'all'
        ? scenarios
        : scenarios.filter((s) => (s.suites || []).includes(suiteFilter));

    // Fun tasks have no solution/ folder, so oracle and no-op cannot run on them.
    const builtinsBlocked = builtinsDisabled(scenarios, selectedScenarios);
    if (builtinsBlocked) {
      for (const ag of agents) {
        if (ag.builtin) selectedAgents.delete(ag.id);
      }
    }

    const realSelected = agents.some((a) => !a.builtin && selectedAgents.has(a.id));
    const totalAttempts = selectedAgents.size * selectedScenarios.size * (Number(repeat) || 1);
    const funSelected = scenarios.some((s) => selectedScenarios.has(s.id) && (s.suites || []).includes('fun'));

    const installedAgents = agents.filter((a) => !a.builtin && a.installed === true);
    const notInstalledAgents = agents.filter((a) => !a.builtin && !a.installed);
    const builtinAgents = agents.filter((a) => a.builtin);

    const renderAgentRow = (ag, { allowSelect = true, suffix = null } = {}) => {
      const checked = allowSelect && selectedAgents.has(ag.id);
      const cbId = `ag-cb-${ag.id}`;
      const modelId = `ag-model-${ag.id}`;
      const effortId = `ag-effort-${ag.id}`;
      return h(
        'div',
        { className: allowSelect ? 'agent-row' : 'agent-row agent-row-disabled' },
        h('input', {
          id: cbId,
          name: 'agents',
          type: 'checkbox',
          checked,
          disabled: !allowSelect,
          'aria-disabled': allowSelect ? null : 'true',
          onChange: (e) => {
            if (e.target.checked) selectedAgents.add(ag.id);
            else selectedAgents.delete(ag.id);
            draw();
          },
        }),
        h(
          'div',
          {},
          h(
            'label',
            { for: cbId },
            h('strong', { textContent: ag.name || ag.id }),
            ag.version ? h('span', { className: 'muted mono', textContent: ` ${ag.version}` }) : null,
            ag.builtin ? h('span', { className: 'pill', textContent: ' no AI' }) : null,
            suffix ? h('span', { className: 'muted', textContent: suffix }) : null
          ),
          allowSelect && !ag.builtin
            ? h(
                'div',
                { className: 'agent-config' },
                h('label', { className: 'sr-only', for: modelId }, `Model for ${ag.name}`),
                h('input', {
                  id: modelId,
                  name: 'model',
                  type: 'text',
                  autocomplete: 'off',
                  spellcheck: 'false',
                  placeholder: 'Default model…',
                  disabled: !checked,
                  value: models[ag.id] || '',
                  onInput: (e) => {
                    models[ag.id] = e.target.value;
                  },
                }),
                h('label', { className: 'sr-only', for: effortId }, `Effort for ${ag.name}`),
                h(
                  'select',
                  {
                    id: effortId,
                    name: 'effort',
                    className: 'compact-select',
                    disabled: !checked || !ag.supportsEffort,
                    title: ag.supportsEffort ? 'Reasoning effort' : 'Effort flag not supported by this CLI',
                    onChange: (e) => {
                      efforts[ag.id] = e.target.value;
                    },
                  },
                  h('option', { value: '', selected: !efforts[ag.id] }, ag.supportsEffort ? 'Effort: default' : 'Effort: unsupported'),
                  ...EFFORT_LEVELS.map((lvl) =>
                    h('option', { value: lvl, selected: efforts[ag.id] === lvl }, `Effort: ${lvl}`)
                  )
                )
              )
            : null
        )
      );
    };

    const installedSection = installedAgents.length
      ? h('div', { className: 'agent-group-installed' }, ...installedAgents.map((ag) => renderAgentRow(ag)))
      : h('p', { className: 'muted', textContent: 'No AI agent CLIs detected on PATH.' });

    const notInstalledSection = notInstalledAgents.length
      ? h(
          'details',
          { className: 'not-installed-details' },
          h('summary', { textContent: `Not installed (${notInstalledAgents.length})` }),
          ...notInstalledAgents.map((ag) => renderAgentRow(ag, { allowSelect: false, suffix: ' · not installed' }))
        )
      : null;

    const builtinSection = builtinAgents.length
      ? h(
          'div',
          { className: 'agent-group agent-group-builtin' },
          h('h3', { textContent: 'Built-in (no AI)' }),
          ...builtinAgents.map((ag) =>
            renderAgentRow(ag, {
              allowSelect: !builtinsBlocked,
              suffix: builtinsBlocked ? ' · needs a reference solution' : null,
            })
          ),
          builtinsBlocked
            ? h('p', { className: 'muted' }, 'Built-in agents need a reference solution. The selected tasks have no solution, so they are unavailable.')
            : null
        )
      : null;

    const suites = ['all', ...new Set(scenarios.flatMap((s) => s.suites || []))];
    const suiteBtns = suites.map((su) =>
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-sm',
          'aria-pressed': suiteFilter === su,
          'data-focus-key': `suite:${su}`,
          onClick: () => {
            suiteFilter = su;
            selectedScenarios.clear();
            const matching = su === 'all' ? scenarios : scenarios.filter((s) => (s.suites || []).includes(su));
            matching.forEach((s) => selectedScenarios.add(s.id));
            draw();
          },
        },
        su === 'all' ? 'All Suites' : su
      )
    );

    const scenarioRows = visibleScenarios.map((sc) => {
      const cbId = `sc-cb-${sc.id}`;
      return h(
        'div',
        { className: 'scenario-item' },
        h('input', {
          id: cbId,
          name: 'scenarios',
          type: 'checkbox',
          checked: selectedScenarios.has(sc.id),
          onChange: (e) => {
            if (e.target.checked) selectedScenarios.add(sc.id);
            else selectedScenarios.delete(sc.id);
            draw();
          },
        }),
        h(
          'label',
          { for: cbId },
          h('strong', { textContent: sc.title || sc.id }),
          h(
            'div',
            { className: 'muted' },
            `${sc.category || 'task'} · ${sc.difficulty || 'medium'}${sc.render ? ` · visual (${sc.render})` : ''}${sc.preview ? ' · live preview' : ''}${sc.hasSolution === false ? ' · no reference solution' : ''}`
          )
        )
      );
    });

    const form = h(
      'form',
      {
        // Enter in any field must never start a paid run: starting requires a click + confirm.
        onSubmit: (e) => {
          e.preventDefault();
        },
      },
      h(
        'div',
        { className: 'page-head' },
        h('h1', { textContent: 'New Benchmark Run' }),
        h('a', { href: '#/runs', className: 'btn btn-sm' }, 'Back to Runs')
      ),
      h(
        'div',
        { className: 'form-grid' },
        h(
          'section',
          { className: 'panel' },
          h('h2', { textContent: '1. Agents' }),
          agents.length
            ? [installedSection, notInstalledSection, builtinSection]
            : h('p', { className: 'muted', textContent: 'No agents detected on PATH.' })
        ),
        h(
          'section',
          { className: 'panel' },
          h('h2', { textContent: '2. Tasks' }),
          h('div', { className: 'suite-tabs' }, ...suiteBtns),
          scenarioRows.length
            ? scenarioRows
            : h('p', { className: 'muted', textContent: 'No scenarios in this suite.' })
        )
      ),
      h(
        'section',
        { className: 'panel' },
        h('h2', { textContent: '3. Schedule & Launch' }),
        h(
          'div',
          { className: 'toolbar-row' },
          h(
            'label',
            { className: 'field-inline' },
            'Repeats (1–20):',
            h('input', {
              id: 'new-repeat',
              name: 'repeat',
              type: 'number',
              min: 1,
              max: 20,
              autocomplete: 'off',
              inputmode: 'numeric',
              className: 'num-input',
              value: repeat,
              onInput: (e) => {
                repeat = e.target.value;
                const el = document.getElementById('new-total-attempts');
                if (el) {
                  const n = selectedAgents.size * selectedScenarios.size * (Number(repeat) || 1);
                  el.textContent = `${selectedAgents.size} agents × ${selectedScenarios.size} tasks × ${Number(repeat) || 1} repeats = ${n} total attempts`;
                }
              },
            })
          ),
          h(
            'label',
            { className: 'field-inline' },
            'Timeout (sec, optional):',
            h('input', {
              id: 'new-timeout',
              name: 'timeoutSec',
              type: 'number',
              min: 10,
              max: 7200,
              autocomplete: 'off',
              inputmode: 'numeric',
              className: 'num-input',
              placeholder: 'Default…',
              value: timeoutSec,
              onInput: (e) => {
                timeoutSec = e.target.value;
              },
            })
          )
        ),
        h(
          'p',
          { id: 'new-total-attempts', className: 'tabular muted' },
          `${selectedAgents.size} agents × ${selectedScenarios.size} tasks × ${Number(repeat) || 1} repeats = ${totalAttempts} total attempts`
        ),
        realSelected
          ? h(
              'div',
              { className: 'warning-box', role: 'note' },
              'Auto-approve warning: Selected coding agents run with auto-approve permissions inside temporary copies of each scenario. They can execute commands on this machine and consume your own AI subscription or API quota.'
            )
          : null,
        funSelected
          ? h(
              'div',
              { className: 'warning-box warning-fun', role: 'note' },
              'Fun tasks are live build sessions: expect up to 15–30 minutes per agent, and they use your AI credits. Cost depends on your agent and model; nothing is charged by benchmyagent itself.'
            )
          : null,
        submitError
          ? h(
              'p',
              { className: 'error-inline', role: 'alert' },
              submitError,
              submitError.toLowerCase().includes('active')
                ? h('span', {}, ' ', h('a', { href: '#/runs' }, 'View active runs'))
                : null
            )
          : null,
        h(
          'div',
          { className: 'toolbar-row' },
          h(
            'button',
            { type: 'button', className: 'btn btn-primary', disabled: submitting || totalAttempts === 0, onClick: requestStart },
            submitting ? 'Starting…' : 'Start Benchmark'
          )
        )
      )
    );

    preserveFocus(mainEl, () => setChildren(mainEl, form));
  };

  draw();
}

// ---------- Attempt Inspector <dialog> ----------

function renderDialogBody(ctx) {
  const { runId, runModel, cell, repIndex, activeTab } = ctx;
  const attempt = cell.attempts[repIndex];
  const sc = ctx.scenario;
  const isBuiltin = cell.agentId === 'oracle' || cell.agentId === 'noop' || !!cell.builtin;

  cellDialogTitle.textContent = `${sc.title || sc.id} · ${cell.agentName}`;
  cellDialogSub.textContent = `${cell.model || (isBuiltin ? 'no AI' : 'not reported')}${cell.effort ? ` · ${cell.effort}` : ''} · Repeat ${attempt ? attempt.rep : 1}`;
  repLabel.textContent = `${repIndex + 1} / ${Math.max(1, cell.attempts.length)}`;
  repPrevBtn.disabled = repIndex <= 0;
  repNextBtn.disabled = repIndex >= cell.attempts.length - 1;

  const tabs = TAB_KEYS;
  for (const t of tabs) {
    const btn = document.getElementById(`tab-${t}`);
    if (!btn) continue;
    const selected = activeTab === t;
    btn.setAttribute('aria-selected', selected ? 'true' : 'false');
    btn.setAttribute('tabindex', selected ? '0' : '-1');
  }

  // Sync note draft from storage only when the attempt changes (tab switches keep drafts)
  const currentNote = attempt
    ? (runModel.notes || []).find(
        (n) => n.agent === attempt.agent && n.scenario === attempt.scenario && n.rep === attempt.rep
      ) || null
    : null;
  const draftKey = attempt ? attemptKey(attempt.agent, attempt.scenario, attempt.rep) : '';
  if (ctx.draftKey !== draftKey) {
    ctx.draftKey = draftKey;
    ctx.draftRating = currentNote ? currentNote.rating || null : null;
    ctx.draftComment = currentNote ? currentNote.comment || '' : '';
    noteCommentInput.value = ctx.draftComment;
  }
  noteUpBtn.setAttribute('aria-pressed', ctx.draftRating === 'up' ? 'true' : 'false');
  noteDownBtn.setAttribute('aria-pressed', ctx.draftRating === 'down' ? 'true' : 'false');
  noteStatus.textContent = '';

  if (!attempt) {
    setChildren(cellDialogBody, h('p', { className: 'muted', textContent: 'No attempt data available.' }));
    return;
  }

  if (activeTab === 'tests') {
    if (attempt.state !== 'done') {
      const message =
        attempt.state === 'running'
          ? 'Attempt is currently running…'
          : ctx.runStatus && ctx.runStatus !== 'running'
            ? 'Not run (run stopped).'
            : 'Waiting in queue…';
      setChildren(cellDialogBody, h('p', { className: 'muted', textContent: message }));
      return;
    }
    const failures = attempt.tests?.failures || [];
    setChildren(
      cellDialogBody,
      h(
        'div',
        { className: 'toolbar-row' },
        statusPill(attempt.passed ? 'passed' : 'failed'),
        h('span', { className: 'tabular' }, `${attempt.tests?.passed ?? 0} / ${attempt.tests?.total ?? 0} hidden tests passed`),
        h('span', { className: 'muted' }, CATEGORY_LABELS[attempt.category] || attempt.category || '')
      ),
      attempt.reason ? h('p', { className: 'muted', textContent: attempt.reason }) : null,
      failures.length
        ? h('ul', {}, ...failures.map((f) => h('li', { className: 'mono', textContent: f })))
        : h('p', { className: 'muted', textContent: attempt.passed ? 'All hidden tests passed.' : 'No individual failure lines recorded.' })
    );
    return;
  }

  if (activeTab === 'diff') {
    if (!attempt.files?.diff) {
      setChildren(cellDialogBody, h('p', { className: 'muted', textContent: 'No diff recorded for this attempt.' }));
      return;
    }
    setChildren(cellDialogBody, h('p', { className: 'muted', textContent: 'Loading diff…' }));
    const stillCurrent = () =>
      cellDialog.open && dialogContext === ctx && ctx.activeTab === 'diff' && ctx.cell.attempts[ctx.repIndex] === attempt;
    apiText(runFileUrl(runId, attempt.files.diff))
      .then((txt) => {
        if (!stillCurrent()) return;
        const lines = parseDiffLines(txt);
        if (!lines.length) {
          setChildren(cellDialogBody, h('p', { className: 'muted', textContent: 'No code changes.' }));
          return;
        }
        setChildren(
          cellDialogBody,
          h(
            'div',
            { className: 'diff-box' },
            ...lines.map((l) => h('div', { className: `diff-line ${l.kind}`, textContent: l.text }))
          )
        );
      })
      .catch((err) => {
        if (stillCurrent()) {
          setChildren(cellDialogBody, h('p', { className: 'error-inline', textContent: err.message }));
        }
      });
    return;
  }

  if (activeTab === 'log') {
    const k = attemptKey(attempt.agent, attempt.scenario, attempt.rep);
    const liveLines = runModel.logs instanceof Map ? runModel.logs.get(k) : null;
    if (liveLines && liveLines.length && (attempt.state !== 'done' || !attempt.files?.log)) {
      setChildren(cellDialogBody, h('pre', { id: 'dialog-live-log', className: 'log-pre', textContent: liveLines.join('\n') }));
      return;
    }
    if (!attempt.files?.log) {
      setChildren(
        cellDialogBody,
        h('pre', { id: 'dialog-live-log', className: 'log-pre', textContent: attempt.state === 'running' ? 'Waiting for output…' : 'No log captured.' })
      );
      return;
    }
    setChildren(cellDialogBody, h('p', { className: 'muted', textContent: 'Loading log…' }));
    const stillCurrent = () =>
      cellDialog.open && dialogContext === ctx && ctx.activeTab === 'log' && ctx.cell.attempts[ctx.repIndex] === attempt;
    apiText(runFileUrl(runId, attempt.files.log))
      .then((txt) => {
        if (!stillCurrent()) return;
        setChildren(cellDialogBody, h('pre', { className: 'log-pre', textContent: txt || 'Empty log.' }));
      })
      .catch((err) => {
        if (stillCurrent()) {
          setChildren(cellDialogBody, h('p', { className: 'error-inline', textContent: err.message }));
        }
      });
    return;
  }

  if (activeTab === 'picture') {
    const refPath = (runModel.references || {})[sc.id] || null;
    const renderPath = attempt.files?.render || null;
    const refCard = h(
      'figure',
      { className: 'pic-frame' },
      h('figcaption', { textContent: 'Reference (expected)' }),
      refPath
        ? h('img', {
            src: runFileUrl(runId, refPath),
            alt: `Reference render for ${sc.title || sc.id}`,
            width: 400,
            height: 300,
          })
        : h('p', { className: 'muted', textContent: 'No reference picture for this task.' })
    );
    const agentCard = h(
      'figure',
      { className: 'pic-frame' },
      h('figcaption', { textContent: `${cell.agentName} (repeat ${attempt.rep})` }),
      renderPath
        ? h('img', {
            src: runFileUrl(runId, renderPath),
            alt: `${cell.agentName} render for ${sc.title || sc.id}`,
            width: 400,
            height: 300,
          })
        : h('p', { className: 'muted', textContent: attempt.renderError || 'No picture produced.' })
    );
    setChildren(cellDialogBody, h('div', { className: 'pic-compare' }, refCard, agentCard));
    return;
  }

  // Details tab
  const changes = attempt.changes || {};
  const detailsList = h(
    'dl',
    { className: 'kv-grid' },
    h('dt', { textContent: 'Status' }),
    h('dd', {}, statusPill(attempt.state === 'done' ? (attempt.passed ? 'passed' : 'failed') : attempt.state)),
    h('dt', { textContent: 'Category' }),
    h('dd', { textContent: CATEGORY_LABELS[attempt.category] || attempt.category || '—' }),
    h('dt', { textContent: 'Model' }),
    h('dd', { className: 'mono', textContent: attempt.model || cell.model || (isBuiltin ? 'no AI' : 'not reported') }),
    h('dt', { textContent: 'Effort' }),
    h('dd', { textContent: attempt.effort || cell.effort || '—' }),
    h('dt', { textContent: 'Duration' }),
    h('dd', { className: 'tabular', textContent: fmtDuration(attempt.durationMs) }),
    h('dt', { textContent: 'Exit code' }),
    h('dd', { className: 'tabular', textContent: attempt.exitCode != null ? String(attempt.exitCode) : '—' }),
    h('dt', { textContent: 'Tokens' }),
    h(
      'dd',
      { className: 'tabular' },
      attempt.inputTokens != null || attempt.outputTokens != null
        ? `${fmtTokens(attempt.inputTokens)} in / ${fmtTokens(attempt.outputTokens)} out`
        : isBuiltin
          ? 'no AI'
          : notReportedNode('not reported')
    ),
    h('dt', { textContent: 'Cost' }),
    h('dd', { className: 'tabular' }, costNode(attempt.costUsd, isBuiltin)),
    h('dt', { textContent: 'Changed files' }),
    h(
      'dd',
      { className: 'mono' },
      Array.isArray(changes.files) && changes.files.length
        ? `${changes.files.join(', ')} (+${changes.insertions || 0} / -${changes.deletions || 0})`
        : 'none'
    )
  );
  const warnings = [];
  if (attempt.touchedTests && attempt.touchedTests.length) {
    warnings.push(
      h('p', { className: 'warning-box' }, `Edited repository test files (${attempt.touchedTests.join(', ')}). Hidden tests are graded separately.`)
    );
  }
  if (attempt.webLookup && attempt.webLookup.detected) {
    warnings.push(
      h('p', { className: 'warning-box' }, `Web lookup detected: ${(attempt.webLookup.evidence || []).join(', ')}`)
    );
  }
  setChildren(cellDialogBody, detailsList, ...warnings);
}

function openCellDialog(ctx) {
  dialogContext = { ...ctx, runStatus: ctx.runStatus || ctx.runModel?.status || null };
  renderDialogBody(dialogContext);
  if (!cellDialog.open) cellDialog.showModal();
}

cellDialogClose.addEventListener('click', () => cellDialog.close());
cellDialog.addEventListener('close', () => {
  dialogContext = null;
});

repPrevBtn.addEventListener('click', () => {
  if (!dialogContext || dialogContext.repIndex <= 0) return;
  dialogContext.repIndex--;
  renderDialogBody(dialogContext);
});
repNextBtn.addEventListener('click', () => {
  if (!dialogContext || dialogContext.repIndex >= dialogContext.cell.attempts.length - 1) return;
  dialogContext.repIndex++;
  renderDialogBody(dialogContext);
});

window.addEventListener('keydown', (e) => {
  if (!cellDialog.open || !dialogContext) return;
  if (e.defaultPrevented) return;
  if (isInside(cellDialogTabs, document.activeElement)) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.key === 'ArrowLeft' && dialogContext.repIndex > 0) {
    e.preventDefault();
    dialogContext.repIndex--;
    renderDialogBody(dialogContext);
  } else if (e.key === 'ArrowRight' && dialogContext.repIndex < dialogContext.cell.attempts.length - 1) {
    e.preventDefault();
    dialogContext.repIndex++;
    renderDialogBody(dialogContext);
  }
});

noteCommentInput.addEventListener('input', () => {
  if (dialogContext) dialogContext.draftComment = noteCommentInput.value;
});

noteUpBtn.addEventListener('click', () => {
  if (!dialogContext) return;
  dialogContext.draftRating = dialogContext.draftRating === 'up' ? null : 'up';
  noteUpBtn.setAttribute('aria-pressed', dialogContext.draftRating === 'up' ? 'true' : 'false');
  noteDownBtn.setAttribute('aria-pressed', dialogContext.draftRating === 'down' ? 'true' : 'false');
});
noteDownBtn.addEventListener('click', () => {
  if (!dialogContext) return;
  dialogContext.draftRating = dialogContext.draftRating === 'down' ? null : 'down';
  noteUpBtn.setAttribute('aria-pressed', dialogContext.draftRating === 'up' ? 'true' : 'false');
  noteDownBtn.setAttribute('aria-pressed', dialogContext.draftRating === 'down' ? 'true' : 'false');
});

noteForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!dialogContext) return;
  const { runId, runModel, cell, repIndex, onNoteSaved } = dialogContext;
  const attempt = cell.attempts[repIndex];
  if (!attempt) return;
  const payload = {
    agent: attempt.agent,
    scenario: attempt.scenario,
    rep: attempt.rep,
    rating: dialogContext.draftRating ?? null,
    comment: noteCommentInput.value.slice(0, 2000),
  };
  noteSaveBtn.disabled = true;
  noteStatus.textContent = 'Saving…';
  try {
    await apiPost(`/api/runs/${encodeURIComponent(runId)}/notes`, payload);
    const notes = runModel.notes || [];
    const idx = notes.findIndex(
      (n) => n.agent === payload.agent && n.scenario === payload.scenario && n.rep === payload.rep
    );
    if (idx >= 0) notes[idx] = payload;
    else notes.push(payload);
    runModel.notes = notes;
    noteStatus.textContent = 'Saved';
    if (onNoteSaved) onNoteSaved();
  } catch (err) {
    noteStatus.textContent = err.message;
  } finally {
    noteSaveBtn.disabled = false;
  }
});

// ---------- Route 3: #/runs/:id (Promptfoo-style Live + Finished Matrix) ----------

async function renderRunDetail(runId, params, token = routeToken) {
  document.title = `${runId} — benchmyagent`;
  showStateBox('Loading run…', `Fetching data for ${runId}.`);

  let apiRun, allRuns;
  try {
    [apiRun, allRuns] = await Promise.all([
      apiGet(`/api/runs/${encodeURIComponent(runId)}`),
      apiGet('/api/runs').catch(() => []),
    ]);
  } catch (err) {
    if (token !== routeToken) return null;
    showStateBox(
      err.status === 404 ? 'Run not found' : 'Unable to load run',
      err.message,
      h('a', { href: '#/runs', className: 'btn btn-primary' }, 'Back to Runs')
    );
    return null;
  }
  if (token !== routeToken) return null;

  let runModel = hydrateRun(runId, apiRun);
  let state = parseRunParams(params);
  let chartsTouched = !!(params && typeof params.has === 'function' && params.has('charts'));
  if (!chartsTouched && runModel.status !== 'running') {
    state.charts = true;
  }
  let cmpRunModel = null;
  let renaming = false;
  let es = null;
  let liveTimer = null;
  let sseDisconnected = false;

  const updateTitle = () => {
    document.title = `${runModel.name || runModel.id} — benchmyagent`;
  };
  updateTitle();

  const syncHash = () => {
    let nextHash = buildRunHash(runId, state);
    if (chartsTouched && !state.charts) {
      nextHash += (nextHash.includes('?') ? '&' : '?') + 'charts=0';
    }
    if (window.location.hash !== nextHash) {
      history.replaceState(null, '', nextHash);
    }
  };

  const loadComparisonRun = async (cmpId) => {
    if (!cmpId) {
      cmpRunModel = null;
      return;
    }
    try {
      const cmpApi = await apiGet(`/api/runs/${encodeURIComponent(cmpId)}`);
      cmpRunModel = hydrateRun(cmpId, cmpApi);
    } catch {
      cmpRunModel = null;
    }
  };

  if (state.cmp) await loadComparisonRun(state.cmp);
  if (token !== routeToken) return null;

  const draw = () => {
    const matrix = buildMatrix(runModel, runModel.notes);
    const filtered = filterMatrix(matrix, state);
    const sortedRows = sortMatrixRows(filtered.rows, state.sort, state.dir);
    const visibleCols = filtered.visibleColumns;

    const cmpMatrix = cmpRunModel ? buildMatrix(cmpRunModel, cmpRunModel.notes) : null;
    const cmpBadges = cmpMatrix ? compareColumns(matrix, cmpMatrix) : null;

    // Header + inline rename + actions
    const titleNode = renaming
      ? h(
          'form',
          {
            className: 'rename-form',
            onSubmit: async (e) => {
              e.preventDefault();
              const input = document.getElementById('rename-run-input');
              const nextName = (input ? input.value : '').trim().slice(0, 120);
              try {
                await apiPost(`/api/runs/${encodeURIComponent(runId)}/name`, { name: nextName });
                runModel.name = nextName;
                updateTitle();
                renaming = false;
                announce('Run renamed');
                draw();
              } catch (err) {
                announce(err.message);
              }
            },
          },
          h('label', { className: 'sr-only', for: 'rename-run-input' }, 'Run name'),
          h('input', {
            id: 'rename-run-input',
            name: 'name',
            type: 'text',
            maxlength: 120,
            autocomplete: 'off',
            value: runModel.name || '',
            placeholder: 'Run name…',
          }),
          h('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Save'),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              onClick: () => {
                renaming = false;
                draw();
              },
            },
            'Cancel'
          )
        )
      : h(
          'div',
          { className: 'run-title-group' },
          h('h1', { textContent: runModel.name || runModel.id }),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              onClick: () => {
                renaming = true;
                draw();
                document.getElementById('rename-run-input')?.focus();
              },
            },
            'Rename'
          ),
          statusPill(runModel.status),
          runModel.name ? h('span', { className: 'muted mono', textContent: runModel.id }) : null,
          runModel.startedAt ? h('span', { className: 'muted', textContent: fmtDate(runModel.startedAt) }) : null
        );

    const actions = h(
      'div',
      { className: 'page-actions' },
      (runModel.attempts || []).some((a) => a.files && a.files.site)
        ? h('a', { href: `#/runs/${encodeURIComponent(runId)}/showcase`, className: 'btn btn-primary btn-sm' }, 'Showcase')
        : null,
      runModel.status === 'running'
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger btn-sm',
              onClick: () => {
                openConfirm(
                  'Stop Benchmark Run',
                  'Stop this benchmark run? Active agent processes will be terminated immediately.',
                  'Stop Run',
                  async () => {
                    await apiPost(`/api/runs/${encodeURIComponent(runId)}/stop`, {});
                    runModel.status = 'stopped';
                    if (es) es.close();
                    if (liveTimer) {
                      clearInterval(liveTimer);
                      liveTimer = null;
                    }
                    draw();
                  }
                );
              },
            },
            'Stop Run'
          )
        : null,
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-sm',
          onClick: () => {
            const csv = exportMatrixCsv(
              { columns: matrix.columns, rows: sortedRows },
              visibleCols,
              runModel.name || runModel.id
            );
            downloadText(`${runModel.id}.csv`, csv, 'text/csv;charset=utf-8');
          },
        },
        'Export CSV'
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-sm',
          onClick: () => {
            const json = exportMatrixJson(runModel, { columns: visibleCols, rows: sortedRows });
            downloadText(`${runModel.id}.json`, json, 'application/json;charset=utf-8');
          },
        },
        'Export JSON'
      )
    );

    const runHead = h('div', { className: 'run-header' }, titleNode, actions);

    // Live / Partial progress strip
    const isPartialRun =
      runModel.status !== 'running' &&
      runModel.total > 0 &&
      ((runModel.finished || 0) < runModel.total || runModel.status === 'stopped');
    const passedTotal = matrix.columns.reduce((s, c) => s + c.passed, 0);
    const doneTotal = matrix.columns.reduce((s, c) => s + c.total, 0);
    const errorsTotal = matrix.columns.reduce((s, c) => s + (c.errors || 0), 0);
    const progressStrip =
      runModel.status === 'running' || isPartialRun || sseDisconnected || runModel.error
        ? h(
            'div',
            { className: 'progress-strip' },
            runModel.status === 'running'
              ? h('progress', { max: Math.max(1, runModel.total || 1), value: runModel.finished || 0 })
              : null,
            isPartialRun
              ? [
                  h('span', { className: 'tabular' }, `${passedTotal}/${doneTotal} of ${runModel.total} planned`),
                  h('span', { className: 'pill warn' }, 'partial'),
                ]
              : h(
                  'span',
                  { className: 'tabular' },
                  `${runModel.finished || 0} / ${runModel.total || 0} attempts completed`
                ),
            h('span', { className: 'tabular' }, `${errorsTotal} errors`),
            sseDisconnected
              ? h('span', { className: 'error-inline' }, 'Live stream disconnected — reconnecting…')
              : null,
            runModel.error ? h('span', { className: 'error-inline' }, runModel.error) : null
          )
        : null;

    // Toolbar
    const modes = [
      ['all', 'All'],
      ['failures', 'Failures'],
      ['passes', 'Passes'],
      ['errors', 'Errors'],
      ['different', 'Different'],
      ['rated', 'Rated'],
    ];

    const colMenu = h(
      'details',
      {
        className: 'col-menu',
        onToggle: (e) => {
          const det = e.target;
          if (!det.open) return;
          const panel = det.querySelector('.col-menu-panel');
          if (!panel || typeof panel.getBoundingClientRect !== 'function') return;
          det.className = 'col-menu';
          const rect = panel.getBoundingClientRect();
          if (rect.right > (window.innerWidth || 1280) - 8) {
            det.className = 'col-menu align-right';
          }
        },
      },
      h('summary', { className: 'btn btn-sm' }, `Columns (${visibleCols.length}/${matrix.columns.length})`),
      h(
        'div',
        { className: 'col-menu-panel' },
        ...matrix.columns.map((c) => {
          const isShown = !state.hide.includes(c.key);
          return h(
            'label',
            { className: 'col-check' },
            h('input', {
              type: 'checkbox',
              name: 'hide',
              'data-focus-key': `col:${c.key}`,
              checked: isShown,
              onChange: (e) => {
                const nextHide = new Set(state.hide);
                if (e.target.checked) nextHide.delete(c.key);
                else nextHide.add(c.key);
                state.hide = [...nextHide];
                syncHash();
                draw();
              },
            }),
            `${c.agentName} (${c.modelLabel})`
          );
        })
      )
    );

    const cmpSelect = h(
      'select',
      {
        id: 'cmp-run-select',
        name: 'cmp',
        className: 'compact-select',
        'aria-label': 'Compare against another run',
        onChange: async (e) => {
          state.cmp = e.target.value;
          syncHash();
          await loadComparisonRun(state.cmp);
          draw();
        },
      },
      h('option', { value: '', selected: !state.cmp }, 'Compare: none'),
      ...(allRuns || [])
        .filter((r) => r.id !== runId)
        .map((r) =>
          h('option', { value: r.id, selected: state.cmp === r.id }, `vs ${r.name || r.id}`)
        )
    );

    // Filter chips
    const chips = [];
    if (state.mode !== 'all') {
      chips.push(
        h(
          'span',
          { className: 'chip' },
          `Mode: ${state.mode}`,
          h(
            'button',
            {
              type: 'button',
              'aria-label': 'Clear mode filter',
              onClick: () => {
                state.mode = 'all';
                syncHash();
                draw();
              },
            },
            '×'
          )
        )
      );
    }
    if (state.q) {
      chips.push(
        h(
          'span',
          { className: 'chip' },
          `${state.regex ? 'Regex' : 'Search'}: ${state.q}`,
          h(
            'button',
            {
              type: 'button',
              'aria-label': 'Clear search filter',
              onClick: () => {
                state.q = '';
                syncHash();
                draw();
              },
            },
            '×'
          )
        )
      );
    }
    if (state.maxCost != null) {
      chips.push(
        h(
          'span',
          { className: 'chip' },
          `Max cost ≤ $${state.maxCost}`,
          h(
            'button',
            {
              type: 'button',
              'aria-label': 'Clear max cost filter',
              onClick: () => {
                state.maxCost = null;
                syncHash();
                draw();
              },
            },
            '×'
          )
        )
      );
    }
    if (state.maxTime != null) {
      chips.push(
        h(
          'span',
          { className: 'chip' },
          `Max time ≤ ${state.maxTime}s`,
          h(
            'button',
            {
              type: 'button',
              'aria-label': 'Clear max time filter',
              onClick: () => {
                state.maxTime = null;
                syncHash();
                draw();
              },
            },
            '×'
          )
        )
      );
    }

    const toolbar = h(
      'section',
      { className: 'toolbar', 'aria-label': 'Matrix controls' },
      h(
        'div',
        { className: 'toolbar-row' },
        h(
          'div',
          { className: 'mode-group', role: 'group', 'aria-label': 'Filter mode' },
          ...modes.map(([val, label]) =>
            h(
              'button',
              {
                type: 'button',
                className: 'btn mode-btn',
                'aria-pressed': state.mode === val ? 'true' : 'false',
                'data-focus-key': `mode:${val}`,
                onClick: () => {
                  state.mode = val;
                  syncHash();
                  draw();
                },
              },
              label
            )
          )
        ),
        h(
          'div',
          { className: 'search-box' },
          h('label', { className: 'sr-only', for: 'matrix-search' }, 'Search tasks, agents, tests, or failures'),
          h('input', {
            id: 'matrix-search',
            name: 'q',
            type: 'search',
            autocomplete: 'off',
            spellcheck: 'false',
            placeholder: 'Search tasks, agents, test names, failures…',
            value: state.q,
            onInput: (e) => {
              state.q = e.target.value;
              syncHash();
              draw();
              const inp = document.getElementById('matrix-search');
              if (inp) {
                inp.focus();
                inp.setSelectionRange(inp.value.length, inp.value.length);
              }
            },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-sm',
              'aria-pressed': state.regex ? 'true' : 'false',
              title: 'Toggle regular expression search',
              'aria-label': 'Use regular expression search',
              onClick: () => {
                state.regex = !state.regex;
                syncHash();
                draw();
              },
            },
            '.*'
          )
        ),
        h(
          'label',
          { className: 'field-inline' },
          'Max $',
          h('input', {
            id: 'max-cost-input',
            name: 'maxCost',
            type: 'number',
            step: '0.01',
            min: '0',
            autocomplete: 'off',
            inputmode: 'decimal',
            className: 'num-input',
            placeholder: 'Any…',
            value: state.maxCost != null ? String(state.maxCost) : '',
            onChange: (e) => {
              const v = e.target.value.trim();
              state.maxCost = v === '' ? null : Number(v);
              syncHash();
              draw();
            },
          })
        ),
        h(
          'label',
          { className: 'field-inline' },
          'Max s',
          h('input', {
            id: 'max-time-input',
            name: 'maxTime',
            type: 'number',
            step: '1',
            min: '0',
            autocomplete: 'off',
            inputmode: 'numeric',
            className: 'num-input',
            placeholder: 'Any…',
            value: state.maxTime != null ? String(state.maxTime) : '',
            onChange: (e) => {
              const v = e.target.value.trim();
              state.maxTime = v === '' ? null : Number(v);
              syncHash();
              draw();
            },
          })
        )
      ),
      h(
        'div',
        { className: 'toolbar-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            'aria-pressed': state.charts ? 'true' : 'false',
            'data-focus-key': 'toggle:charts',
            onClick: () => {
              chartsTouched = true;
              state.charts = !state.charts;
              syncHash();
              draw();
            },
          },
          'Charts'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            'aria-pressed': state.pictures ? 'true' : 'false',
            'data-focus-key': 'toggle:pictures',
            onClick: () => {
              state.pictures = !state.pictures;
              syncHash();
              draw();
            },
          },
          'Pictures'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            'aria-pressed': state.density === 'compact' ? 'true' : 'false',
            'data-focus-key': 'toggle:density',
            onClick: () => {
              state.density = state.density === 'compact' ? 'comfortable' : 'compact';
              syncHash();
              draw();
            },
          },
          state.density === 'compact' ? 'Density: Compact' : 'Density: Comfortable'
        ),
        colMenu,
        cmpSelect,
        h(
          'span',
          { className: 'muted tabular', 'aria-live': 'polite' },
          `showing ${filtered.matchedRowCount} of ${filtered.totalRowCount}`
        ),
        filtered.isFiltered
          ? h('span', { className: 'muted' }, '· Header shows full run totals')
          : null
      ),
      filtered.searchError
        ? h('div', { className: 'error-inline', role: 'alert' }, filtered.searchError)
        : null,
      chips.length ? h('div', { className: 'chips-row' }, ...chips) : null
    );

    // Winner + headline metrics, then ECharts (bars best-first per metric, then scatters).
    const summaryStrip = renderSummaryStrip(visibleCols);
    const chartsStrip = state.charts
      ? h(
          'div',
          { className: 'charts-strip' },
          renderSolveRateChart(visibleCols),
          renderCostChart(visibleCols),
          renderTimeChart(visibleCols),
          renderSolveVsCostChart(visibleCols),
          renderSolveVsTimeChart(visibleCols)
        )
      : null;

    // Matrix Table
    const renderColHeader = (col, isCmpCol = false, parentRunLabel = '') => {
      const sortActive = !isCmpCol && state.sort === col.key;
      const arrow = sortActive ? (state.dir === 'asc' ? ' ▲' : ' ▼') : '';
      return h(
        'th',
        {
          scope: 'col',
          'aria-sort': sortActive ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none',
        },
        h(
          'div',
          { className: 'col-head-top' },
          isCmpCol
            ? h('span', { textContent: `${col.agentName} (${parentRunLabel})` })
            : h(
                'button',
                {
                  type: 'button',
                  className: 'sort-btn',
                  'data-focus-key': `sort:${col.key}`,
                  onClick: () => {
                    if (state.sort === col.key) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
                    else {
                      state.sort = col.key;
                      state.dir = 'desc';
                    }
                    syncHash();
                    draw();
                  },
                },
                `${col.agentName}${arrow}`
              ),
          col.builtin ? h('span', { className: 'pill' }, 'no AI') : null
        ),
        h(
          'div',
          { className: 'col-head-meta' },
          h('span', { className: 'mono', textContent: col.modelLabel }),
          col.effortLabel ? h('span', { textContent: `effort: ${col.effortLabel}` }) : null
        ),
        h(
          'div',
          { className: 'col-head-stats tabular' },
          (runModel.status === 'stopped' || (col.completedCount < col.planned && runModel.status !== 'running')) && col.planned > 0
            ? h('span', {}, `${col.passed}/${col.total} of ${col.planned} planned `, h('span', { className: 'pill warn' }, 'partial'))
            : h('span', { textContent: `${fmtPct(col.passRate)} (${col.passed}/${col.total})` }),
          h('span', { textContent: `${col.errors || 0} err` }),
          h('span', { textContent: fmtDuration(col.avgDurationMs) }),
          col.hasTokens
            ? h('span', { textContent: `${fmtTokens(col.totalTokens)} tok` })
            : col.builtin
              ? null
              : h('span', {}, notReportedNode('tokens not reported')),
          h('span', {}, costNode(col.totalCost, col.builtin))
        )
      );
    };

    const cmpColPairs = [];
    if (cmpMatrix) {
      for (const col of visibleCols) {
        const match =
          cmpMatrix.columns.find((c) => c.key === col.key) ||
          cmpMatrix.columns.find((c) => c.agentId === col.agentId && c.model === col.model) ||
          cmpMatrix.columns.find((c) => c.agentId === col.agentId);
        cmpColPairs.push({ baseCol: col, cmpCol: match || null });
      }
      for (const oc of cmpMatrix.columns) {
        if (!cmpColPairs.some((p) => p.cmpCol && p.cmpCol.key === oc.key)) {
          cmpColPairs.push({ baseCol: null, cmpCol: oc });
        }
      }
    }

    const headerCells = [
      h(
        'th',
        {
          scope: 'col',
          className: 'task-col',
          'aria-sort': state.sort === 'task' ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none',
        },
        h(
          'button',
          {
            type: 'button',
            className: 'sort-btn',
            'data-focus-key': 'sort:task',
            onClick: () => {
              if (state.sort === 'task') state.dir = state.dir === 'asc' ? 'desc' : 'asc';
              else {
                state.sort = 'task';
                state.dir = 'asc';
              }
              syncHash();
              draw();
            },
          },
          `Task${state.sort === 'task' ? (state.dir === 'asc' ? ' ▲' : ' ▼') : ''}`
        )
      ),
    ];

    if (cmpMatrix) {
      for (const pair of cmpColPairs) {
        if (pair.baseCol) headerCells.push(renderColHeader(pair.baseCol, false));
        if (pair.cmpCol) headerCells.push(renderColHeader(pair.cmpCol, true, cmpRunModel.name || cmpRunModel.id));
      }
    } else {
      for (const col of visibleCols) headerCells.push(renderColHeader(col, false));
    }

    const renderCellContent = (cell, sc, cmpBadge = null) => {
      if (!cell || !cell.attempts.length) {
        return h('span', { className: 'muted', textContent: '—' });
      }
      const isBuiltin = !!cell.builtin || cell.agentId === 'oracle' || cell.agentId === 'noop';
      const cls = `cell-btn${cell.matched === false ? ' cell-dim' : ''}`;
      let scoreText = 'waiting';
      let scoreCls = 'cell-score muted';
      let timerEl = null;

      if (cell.state === 'running') {
        scoreText = 'running';
        scoreCls = 'cell-score accent';
        const elapsed = cell.startedAtMs ? Date.now() - cell.startedAtMs : 0;
        timerEl = h('span', {
          className: 'muted tabular',
          'data-live-start': cell.startedAtMs ? String(cell.startedAtMs) : '',
          textContent: fmtDuration(Math.max(0, elapsed)),
        });
      } else if (cell.attemptCount > 0) {
        const valid = cell.validCount ?? cell.attemptCount;
        scoreText = `${cell.passedCount}/${valid}`;
        scoreCls =
          valid > 0 && cell.passedCount === valid
            ? 'cell-score ok'
            : cell.passedCount === 0
              ? 'cell-score bad'
              : 'cell-score warn';
      }

      const cmpPill =
        cmpBadge && cmpBadge.status === 'gained'
          ? h('span', { className: 'pill ok' }, 'gained')
          : cmpBadge && cmpBadge.status === 'lost'
            ? h('span', { className: 'pill bad' }, 'lost')
            : null;

      const notePill = cell.rating
        ? h(
            'span',
            { className: 'pill' },
            typeof cell.rating === 'number' ? `★ ${cell.rating}` : cell.rating === 'up' ? '+1' : '-1'
          )
        : cell.hasNote
          ? h('span', { className: 'pill' }, 'note')
          : null;

      return h(
        'button',
        {
          type: 'button',
          className: cls,
          onClick: () =>
            openCellDialog({
              runId,
              runModel,
              scenario: sc,
              cell,
              repIndex: 0,
              activeTab: cell.state === 'running' ? 'log' : 'tests',
              onNoteSaved: draw,
            }),
        },
        h(
          'div',
          { className: 'cell-top' },
          h('span', { className: scoreCls, textContent: scoreText }),
          timerEl,
          cmpPill,
          notePill
        ),
        cell.attemptCount > 0
          ? h(
              'div',
              { className: 'cell-metrics tabular' },
              h('span', { textContent: `${cell.testsPassed}/${cell.testsTotal} tests` }),
              h('span', { textContent: `${cell.envErrorCount || 0} err` }),
              h('span', { textContent: fmtDuration(cell.avgDurationMs) }),
              cell.totalTokens != null
                ? h('span', { textContent: `${fmtTokens(cell.totalTokens)} tok` })
                : !isBuiltin
                  ? h('span', {}, notReportedNode('tokens not reported'))
                  : null,
              cell.totalCost != null
                ? h('span', { textContent: fmtCost(cell.totalCost) })
                : !isBuiltin
                  ? h('span', {}, notReportedNode('not reported'))
                  : null
            )
          : null,
        cell.failedTests.length
          ? h(
              'ul',
              { className: 'fail-list' },
              ...cell.failedTests.map((f) => h('li', { textContent: f }))
            )
          : null,
        cell.renderPath
          ? h('img', {
              className: 'cell-thumb',
              src: runFileUrl(runId, cell.renderPath),
              alt: `${cell.agentName} render for ${sc.title || sc.id}`,
              width: 200,
              height: 150,
              loading: 'lazy',
            })
          : null
      );
    };

    const bodyRows = sortedRows.map((row) => {
      const sc = row.scenario;
      const tds = [
        h(
          'th',
          { scope: 'row', className: 'task-col' },
          h('strong', { textContent: sc.title || sc.id }),
          h('div', { className: 'muted', textContent: [sc.category, sc.difficulty].filter(Boolean).join(' · ') })
        ),
      ];

      if (cmpMatrix) {
        const cmpRow = cmpMatrix.rows.find((r) => r.scenario.id === sc.id);
        for (const pair of cmpColPairs) {
          if (pair.baseCol) {
            const cell = row.cells[pair.baseCol.key];
            const badge = cmpBadges ? cmpBadges.get(`${sc.id}::${pair.baseCol.key}`) : null;
            tds.push(h('td', { className: 'cell-td' }, renderCellContent(cell, sc, badge)));
          }
          if (pair.cmpCol) {
            const oCell = cmpRow ? cmpRow.cells[pair.cmpCol.key] : null;
            tds.push(h('td', { className: 'cell-td' }, renderCellContent(oCell, sc, null)));
          }
        }
      } else {
        for (const col of visibleCols) {
          tds.push(h('td', { className: 'cell-td' }, renderCellContent(row.cells[col.key], sc, null)));
        }
      }
      return h('tr', {}, ...tds);
    });

    const visualRows = state.pictures
      ? sortedRows.filter((row) => {
          const refPath = (matrix.references || {})[row.scenario.id];
          return refPath || visibleCols.some((c) => row.cells[c.key]?.renderPath || row.cells[c.key]?.renderError) || row.scenario.render;
        })
      : [];

    const picturesGallery = state.pictures
      ? h(
          'section',
          { className: 'pic-gallery', 'aria-label': 'Pictures gallery' },
          visualRows.length
            ? visualRows.map((row) => {
                const sc = row.scenario;
                const refPath = (matrix.references || {})[sc.id] || null;
                const refCard = h(
                  'figure',
                  { className: 'pic-frame pic-frame-ref' },
                  h('figcaption', { textContent: 'Reference (expected)' }),
                  refPath
                    ? h('img', {
                        src: runFileUrl(runId, refPath),
                        alt: `Reference render for ${sc.title || sc.id}`,
                        width: 320,
                        height: 240,
                        loading: 'lazy',
                      })
                    : h('p', { className: 'muted', textContent: 'No reference picture for this task.' })
                );
                const agentCards = visibleCols.map((col) => {
                  const cell = row.cells[col.key];
                  const valid = cell ? (cell.validCount ?? cell.attemptCount) : 0;
                  const pillStatus = !cell || !cell.attemptCount
                    ? (cell?.state || 'empty')
                    : valid > 0 && cell.passedCount === valid
                      ? 'passed'
                      : 'failed';
                  return h(
                    'button',
                    {
                      type: 'button',
                      className: 'pic-card-btn',
                      onClick: () => {
                        if (!cell || !cell.attempts.length) return;
                        openCellDialog({
                          runId,
                          runModel,
                          scenario: sc,
                          cell,
                          repIndex: 0,
                          activeTab: 'picture',
                          onNoteSaved: draw,
                        });
                      },
                    },
                    h(
                      'div',
                      { className: 'pic-card-head' },
                      h('strong', { textContent: col.agentName }),
                      h('span', { className: 'muted mono', textContent: col.modelLabel }),
                      statusPill(pillStatus)
                    ),
                    cell && cell.renderPath
                      ? h('img', {
                          src: runFileUrl(runId, cell.renderPath),
                          alt: `${col.agentName} render for ${sc.title || sc.id}`,
                          width: 320,
                          height: 240,
                          loading: 'lazy',
                        })
                      : h('p', { className: 'muted', textContent: cell?.renderError || 'No picture produced.' })
                  );
                });
                return h(
                  'article',
                  { className: 'pic-gallery-task' },
                  h(
                    'div',
                    { className: 'pic-gallery-head' },
                    h('h3', { textContent: sc.title || sc.id }),
                    h('span', { className: 'muted', textContent: [sc.category, sc.difficulty].filter(Boolean).join(' · ') })
                  ),
                  h('div', { className: 'pic-gallery-grid' }, refCard, ...agentCards)
                );
              })
            : h('div', { className: 'empty-box' }, h('p', { className: 'muted', textContent: 'No visual tasks in this run.' }))
        )
      : null;

    const matrixSection = sortedRows.length
      ? h(
          'div',
          { className: 'matrix-wrap' },
          h(
            'table',
            { className: `matrix-table density-${state.density}` },
            h('thead', {}, h('tr', {}, ...headerCells)),
            h('tbody', {}, ...bodyRows)
          )
        )
      : h(
          'div',
          { className: 'empty-box' },
          h('p', { className: 'muted', textContent: matrix.rows.length ? 'No tasks match the active filters.' : 'No tasks in this run.' })
        );

    preserveFocus(mainEl, () => setChildren(mainEl, runHead, progressStrip, summaryStrip, toolbar, chartsStrip, picturesGallery, matrixSection));
  };

  draw();

  // Live SSE & Elapsed timer if running
  if (runModel.status === 'running') {
    es = new EventSource(`/api/runs/${encodeURIComponent(runId)}/events?token=${encodeURIComponent(getToken())}`);
    es.onopen = async () => {
      // Reconnect/refresh must re-read status: another tab or a restart may have stopped the run.
      try {
        const fresh = await apiGet(`/api/runs/${encodeURIComponent(runId)}`);
        if (token !== routeToken) return;
        const hydrated = hydrateRun(runId, fresh);
        if (hydrated.status !== 'running') {
          runModel = hydrated;
          updateTitle();
          if (es) es.close();
          if (liveTimer) {
            clearInterval(liveTimer);
            liveTimer = null;
          }
          sseDisconnected = false;
          draw();
          return;
        }
      } catch {
        /* keep reduced state */
      }
      if (token !== routeToken) return;
      if (sseDisconnected) {
        sseDisconnected = false;
        draw();
      }
    };
    es.onmessage = async (msg) => {
      let ev;
      try {
        ev = JSON.parse(msg.data);
      } catch {
        return;
      }
      const next = reduceRunEvent(runModel, ev, msg.lastEventId);
      runModel = { ...next, notes: runModel.notes };

      // Update live log in open dialog if viewing this attempt's log
      if (ev.type === 'output' && cellDialog.open && dialogContext && dialogContext.activeTab === 'log') {
        const activeAttempt = dialogContext.cell.attempts[dialogContext.repIndex];
        if (
          activeAttempt &&
          activeAttempt.agent === ev.agent &&
          activeAttempt.scenario === ev.scenario &&
          activeAttempt.rep === ev.rep
        ) {
          const pre = document.getElementById('dialog-live-log');
          const lines = runModel.logs.get(attemptKey(ev.agent, ev.scenario, ev.rep)) || [];
          if (pre) {
            pre.textContent = lines.join('\n');
            pre.scrollTop = pre.scrollHeight;
          }
        }
      }
      // Output lines must never redraw the matrix (H1).
      if (ev.type === 'output') return;

      if (ev.type === 'run-end' || ev.type === 'run-error') {
        es.close();
        if (liveTimer) {
          clearInterval(liveTimer);
          liveTimer = null;
        }
        try {
          const finalApi = await apiGet(`/api/runs/${encodeURIComponent(runId)}`);
          if (token !== routeToken) return;
          runModel = hydrateRun(runId, finalApi);
          updateTitle();
          if (!chartsTouched && runModel.status !== 'running') state.charts = true;
        } catch {
          /* keep reduced state */
        }
      }
      if (token !== routeToken) return;
      draw();
    };
    es.onerror = () => {
      if (token !== routeToken) return;
      if (runModel.status === 'running') {
        sseDisconnected = true;
        draw();
      }
    };

    liveTimer = setInterval(() => {
      const nodes = mainEl.querySelectorAll('[data-live-start]');
      const now = Date.now();
      for (const node of nodes) {
        const start = Number(node.getAttribute('data-live-start'));
        if (start > 0) node.textContent = fmtDuration(Math.max(0, now - start));
      }
    }, 1000);
  }

  return () => {
    if (es) es.close();
    if (liveTimer) clearInterval(liveTimer);
  };
}

// ---------- Route 4: #/compare?ids=a,b ----------

async function renderComparePage(initialIds, token = routeToken) {
  showStateBox('Loading runs to compare…', '');
  let allRuns;
  try {
    allRuns = await apiGet('/api/runs');
  } catch (err) {
    if (token !== routeToken) return null;
    showStateBox('Unable to load runs', err.message);
    return null;
  }
  if (token !== routeToken) return null;

  let selectedIds = selectCompareIds(initialIds, allRuns);

  const runCache = new Map();

  const draw = async () => {
    const details = await Promise.all(
      selectedIds.map(async (id) => {
        if (!runCache.has(id)) {
          const d = await apiGet(`/api/runs/${encodeURIComponent(id)}`).catch(() => null);
          if (d) runCache.set(id, hydrateRun(id, d));
        }
        return runCache.get(id) || null;
      })
    );
    if (token !== routeToken) return;
    const loaded = details.filter(Boolean);

    const pickerRow = h(
      'div',
      { className: 'panel' },
      h('h2', { textContent: 'Select Runs (first run is baseline)' }),
      h(
        'div',
        { className: 'toolbar-row' },
        ...(allRuns || []).map((r) =>
          h(
            'label',
            { className: 'col-check' },
            h('input', {
              type: 'checkbox',
              name: 'compareRun',
              'data-focus-key': `cmp:${r.id}`,
              checked: selectedIds.includes(r.id),
              onChange: (e) => {
                if (e.target.checked) selectedIds.push(r.id);
                else selectedIds = selectedIds.filter((x) => x !== r.id);
                history.replaceState(null, '', `#/compare?ids=${selectedIds.map(encodeURIComponent).join(',')}`);
                draw();
              },
            }),
            `${r.name || r.id} (${r.status})`,
            selectedIds[0] === r.id ? h('span', { className: 'pill accent' }, 'baseline') : null
          )
        )
      )
    );

    const head = h(
      'div',
      { className: 'page-head' },
      h('h1', { textContent: 'Compare Runs' }),
      h('a', { href: '#/runs', className: 'btn btn-sm' }, 'All Runs')
    );

    if (loaded.length < 2) {
      setChildren(
        mainEl,
        head,
        pickerRow,
        h('div', { className: 'empty-box' }, h('p', { className: 'muted', textContent: 'Choose at least 2 runs to compare.' }))
      );
      return;
    }

    const matrices = loaded.map((r) => ({ run: r, matrix: buildMatrix(r, r.notes) }));
    const base = matrices[0];
    const scenarioIds = [...new Set(matrices.flatMap((m) => m.matrix.rows.map((r) => r.scenario)))];
    const uniqueScenarios = [];
    const seenSc = new Set();
    for (const sc of scenarioIds) {
      if (!seenSc.has(sc.id)) {
        seenSc.add(sc.id);
        uniqueScenarios.push(sc);
      }
    }

    const colHeaders = [h('th', { scope: 'col', className: 'task-col' }, 'Task')];
    matrices.forEach((m, mIdx) => {
      for (const col of m.matrix.columns) {
        colHeaders.push(
          h(
            'th',
            { scope: 'col' },
            h(
              'div',
              {},
              `${col.agentName} · ${m.run.name || m.run.id}`,
              mIdx === 0 ? h('span', { className: 'pill accent' }, ' baseline') : null
            ),
            h('div', { className: 'muted mono', textContent: `${col.modelLabel} · ${fmtPct(col.passRate)}` })
          )
        );
      }
    });

    const cmpMaps = matrices.slice(1).map((m) => compareColumns(m.matrix, base.matrix));

    const rows = uniqueScenarios.map((sc) => {
      const cells = [h('th', { scope: 'row', className: 'task-col' }, sc.title || sc.id)];
      matrices.forEach((m, mIdx) => {
        const row = m.matrix.rows.find((r) => r.scenario.id === sc.id);
        for (const col of m.matrix.columns) {
          const cell = row ? row.cells[col.key] : null;
          if (!cell || !cell.attemptCount) {
            cells.push(h('td', { className: 'muted', textContent: '—' }));
            continue;
          }
          const badge = mIdx > 0 ? cmpMaps[mIdx - 1].get(`${sc.id}::${col.key}`) : null;
          cells.push(
            h(
              'td',
              { className: 'tabular' },
              h('span', { className: cell.passedCount === (cell.validCount ?? cell.attemptCount) ? 'ok' : cell.passedCount === 0 ? 'bad' : 'warn' }, `${cell.passedCount}/${cell.validCount ?? cell.attemptCount}`),
              ' ',
              h('span', { className: 'muted', textContent: `${cell.envErrorCount || 0} err` }),
              ' ',
              h('span', { className: 'muted', textContent: fmtDuration(cell.avgDurationMs) }),
              badge && badge.status === 'gained' ? h('span', { className: 'pill ok' }, ' gained') : null,
              badge && badge.status === 'lost' ? h('span', { className: 'pill bad' }, ' lost') : null
            )
          );
        }
      });
      return h('tr', {}, ...cells);
    });

    preserveFocus(mainEl, () =>
      setChildren(
        mainEl,
        head,
        pickerRow,
        h(
          'div',
          { className: 'table-scroll' },
          h('table', { className: 'data-table compare-table' }, h('thead', {}, h('tr', {}, ...colHeaders)), h('tbody', {}, ...rows))
        )
      )
    );
  };

  await draw();
}

// ---------- Route 5: #/leaderboard ----------

async function renderLeaderboard(token = routeToken) {
  showStateBox('Building leaderboard…', 'Aggregating finished runs across agent, model, and effort configurations.');
  let runs;
  try {
    runs = await apiGet('/api/runs');
  } catch (err) {
    if (token !== routeToken) return null;
    showStateBox('Unable to load runs', err.message);
    return null;
  }
  if (token !== routeToken) return null;

  const finished = (runs || []).filter((r) => r.status === 'done');
  const details = [];
  const queue = [...finished];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const r = queue.shift();
      try {
        const d = await apiGet(`/api/runs/${encodeURIComponent(r.id)}`);
        details.push(hydrateRun(r.id, d));
      } catch {
        /* skip unreadable run */
      }
    }
  });
  await Promise.all(workers);
  if (token !== routeToken) return null;

  const entries = buildLeaderboard(details);
  let sortKey = 'solveRate';
  let sortDir = 'desc';

  const draw = () => {
    const sorted = sortLeaderboard(entries, sortKey, sortDir);
    const head = h(
      'div',
      { className: 'page-head' },
      h('h1', { textContent: 'Leaderboard' }),
      h('span', { className: 'muted', textContent: 'Finished runs combined by agent, model, and effort (built-in agents excluded)' })
    );

    if (!sorted.length) {
      setChildren(
        mainEl,
        head,
        h(
          'div',
          { className: 'empty-box' },
          h('h2', { textContent: 'No finished runs to rank yet' }),
          h('p', { className: 'muted', textContent: 'Complete at least one benchmark run with non-built-in agents.' }),
          h('a', { href: '#/new', className: 'btn btn-primary' }, 'Start a Run')
        )
      );
      return;
    }

    const thSort = (label, key) => {
      const active = sortKey === key;
      const arrow = active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
      return h(
        'th',
        { 'aria-sort': active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none' },
        h(
          'button',
          {
            type: 'button',
            className: 'sort-btn',
            'data-focus-key': `sort:${key}`,
            onClick: () => {
              if (sortKey === key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
              else {
                sortKey = key;
                sortDir = key === 'name' || key === 'medianDurationMs' || key === 'costPerSolve' ? 'asc' : 'desc';
              }
              draw();
            },
          },
          `${label}${arrow}`
        )
      );
    };

    const tbody = h(
      'tbody',
      {},
      ...sorted.map((e) => {
        const runIds = e.runIds || [];
        const primaryHref =
          runIds.length === 1
            ? `#/runs/${encodeURIComponent(runIds[0])}`
            : runIds.length > 1
              ? `#/compare?ids=${runIds.map(encodeURIComponent).join(',')}`
              : '#/runs';
        const runLinks = runIds.map((rid, i) => [
          i > 0 ? ', ' : null,
          h('a', { href: `#/runs/${encodeURIComponent(rid)}`, className: 'muted mono' }, rid),
        ]);
        return h(
          'tr',
          {},
          h('td', { className: 'tabular' }, e.rank != null ? String(e.rank) : '—'),
          h(
            'td',
            {},
            h('a', { href: primaryHref }, h('strong', { textContent: e.agentName })),
            runIds.length
              ? h('div', { className: 'muted' }, runIds.length === 1 ? 'run: ' : 'runs: ', ...runLinks)
              : null
          ),
          h('td', { className: 'mono' }, e.modelLabel),
          h('td', {}, e.effort || '—'),
          h(
            'td',
            { className: 'tabular' },
            e.attempts === 0
              ? h('span', { className: 'muted', textContent: 'no valid runs' })
              : [
                  h('strong', { textContent: fmtPct(e.solveRate) }),
                  e.ci ? h('span', { className: 'muted', textContent: ` (95% CI ${fmtPct(e.ci[0])}–${fmtPct(e.ci[1])})` }) : null,
                ]
          ),
          h(
            'td',
            { className: 'tabular' },
            `${e.passed}/${e.attempts} (${e.uniqueTasks} tasks)`,
            e.lowSample ? h('span', { className: 'pill warn' }, ' low sample') : null
          ),
          h(
            'td',
            { className: 'tabular' },
            e.errors > 0 ? h('span', { className: 'pill bad' }, String(e.errors)) : '0'
          ),
          h('td', { className: 'tabular' }, fmtDuration(e.medianDurationMs)),
          h('td', { className: 'tabular' }, tokensNode(e.totalTokens, false)),
          h(
            'td',
            { className: 'tabular' },
            e.costPerSolve != null ? `${fmtCost(e.costPerSolve)}/solve` : costNode(e.totalCost, false)
          )
        );
      })
    );

    preserveFocus(mainEl, () =>
      setChildren(
        mainEl,
        head,
        h(
          'div',
          { className: 'table-scroll' },
          h(
            'table',
            { className: 'data-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col' }, '#'),
                thSort('Agent', 'name'),
                h('th', { scope: 'col' }, 'Model'),
                h('th', { scope: 'col' }, 'Effort'),
                thSort('Solve Rate', 'solveRate'),
                thSort('Sample Size', 'attempts'),
                thSort('Errors', 'errors'),
                thSort('Median Time', 'medianDurationMs'),
                h('th', { scope: 'col' }, 'Tokens'),
                thSort('Cost', 'costPerSolve')
              )
            ),
            tbody
          )
        ),
        h('p', { className: 'muted', textContent: 'Entries under 5 tasks × 3 repeats (15 attempts across 5 tasks) are flagged "low sample" and unranked. Environment/agent errors are excluded from solve rate.' })
      )
    );
  };

  draw();
}

// ---------- Route 6: #/showcase and #/runs/:id/showcase ----------

async function renderShowcase(runId, token = routeToken) {
  document.title = 'Showcase — benchmyagent';
  showStateBox('Loading showcase…', 'Fetching live previews, task hints and ratings.');
  let runs, info, scenarios;
  try {
    [runs, info, scenarios] = await Promise.all([
      apiGet('/api/runs'),
      apiGet('/api/info').catch(() => ({})),
      apiGet('/api/scenarios').catch(() => []),
    ]);
  } catch (err) {
    if (token !== routeToken) return null;
    showStateBox('Unable to load showcase', err.message);
    return null;
  }
  if (token !== routeToken) return null;

  const head = h(
    'div',
    { className: 'page-head' },
    h('h1', { textContent: 'Showcase' }),
    h('span', { className: 'muted', textContent: 'Live, sandboxed side-by-side previews of what each agent built' })
  );

  if (!runId) {
    const done = (runs || []).filter((r) => r.status === 'done');
    if (!done.length) {
      setChildren(
        mainEl,
        head,
        h('div', { className: 'empty-box' }, h('h2', { textContent: 'No finished runs yet' }), h('p', { className: 'muted', textContent: 'Finish a fun-suite run to compare live previews.' }), h('a', { href: '#/new', className: 'btn btn-primary' }, 'Start a Run'))
      );
      return null;
    }
    setChildren(
      mainEl,
      head,
      h(
        'div',
        { className: 'panel' },
        h('h2', { textContent: 'Pick a run' }),
        h(
          'ul',
          { className: 'showcase-run-list' },
          ...done.map((r) =>
            h(
              'li',
              {},
              h('a', { href: `#/runs/${encodeURIComponent(r.id)}/showcase` }, r.name || r.id),
              h('span', { className: 'muted', textContent: ` · ${fmtDate(r.startedAt)} · ${(r.agents || []).map((a) => a.name || a.id).join(', ')}` })
            )
          )
        )
      )
    );
    return null;
  }

  let apiRun;
  try {
    apiRun = await apiGet(`/api/runs/${encodeURIComponent(runId)}`);
  } catch (err) {
    if (token !== routeToken) return null;
    showStateBox('Unable to load run', err.message, h('a', { href: '#/showcase', className: 'btn btn-primary' }, 'Back to Showcase'));
    return null;
  }
  if (token !== routeToken) return null;

  const runModel = hydrateRun(runId, apiRun);
  const notesList = Array.isArray(runModel.notes) ? runModel.notes : [];
  const metaById = new Map((scenarios || []).map((s) => [s.id, s]));
  const matrix = buildMatrix(runModel, runModel.notes);
  const origin = info && info.previewOrigin ? info.previewOrigin : null;

  const tasks = [];
  for (const row of matrix.rows) {
    const meta = metaById.get(row.scenario.id) || row.scenario;
    const hasSite = matrix.columns.some((col) =>
      ((row.cells[col.key] && row.cells[col.key].attempts) || []).some((a) => a.files && a.files.site)
    );
    if (meta.preview || hasSite) tasks.push({ row, meta });
  }

  const findNote = (agent, scenario, rep) =>
    notesList.find((n) => n && n.agent === agent && n.scenario === scenario && n.rep === rep) || null;

  const makeStars = (agent, scenario, rawRep, label) => {
    // A legacy attempt may omit rep; the notes API needs a whole number here.
    const rep = Number.isInteger(rawRep) && rawRep >= 1 ? rawRep : 1;
    let current = validRating(findNote(agent, scenario, rep) && findNote(agent, scenario, rep).rating);
    const buttons = [];
    const paint = () => {
      for (const { btn, n } of buttons) {
        btn.className = `star-btn${current && n <= current ? ' is-on' : ''}`;
        btn.setAttribute('aria-pressed', current === n ? 'true' : 'false');
        btn.textContent = current && n <= current ? '★' : '☆';
      }
    };
    const group = h('div', { className: 'stars', role: 'group', 'aria-label': label });
    for (let n = 1; n <= 5; n++) {
      const btn = h(
        'button',
        {
          type: 'button',
          className: 'star-btn',
          'aria-label': `Rate ${n} stars`,
          'aria-pressed': 'false',
          onClick: async () => {
            const next = current === n ? null : n;
            try {
              await apiPost(
                `/api/runs/${encodeURIComponent(runId)}/notes`,
                notePayload(agent, scenario, rep, next, (findNote(agent, scenario, rep) || {}).comment || '')
              );
              const existing = findNote(agent, scenario, rep);
              if (existing) existing.rating = next;
              else notesList.push({ agent, scenario, rep, rating: next, comment: '' });
              current = next;
              paint();
              announce(next ? `Rated ${next} of 5 stars` : 'Rating cleared');
            } catch (err) {
              announce(`Rating not saved: ${err.message}`);
            }
          },
        },
        '☆'
      );
      buttons.push({ btn, n });
      group.append(btn);
    }
    paint();
    return group;
  };

  const renderTile = (col, attempt, taskTitle, scenarioId) => {
    const sitePath = attempt && attempt.files ? attempt.files.site : null;
    const src = previewUrl(origin, runId, sitePath);
    const passed = attempt ? attempt.passed === true : null;
    const pill = passed === null
      ? h('span', { className: 'pill warn' }, 'no preview')
      : h('span', { className: `pill ${passed ? 'ok' : 'bad'}` }, passed ? 'PASS' : 'FAIL');

    const frame = src
      ? h('iframe', {
          className: 'preview-iframe',
          sandbox: 'allow-scripts allow-pointer-lock',
          loading: 'lazy',
          src,
          title: `Preview: ${col.agentName} — ${taskTitle}`,
        })
      : h('p', { className: 'muted preview-empty' }, origin ? 'No site files were captured for this attempt.' : 'Preview server unavailable.');

    const tile = h(
      'article',
      { className: 'showcase-tile' },
      h(
        'div',
        { className: 'tile-head' },
        colorize(h('span', { className: 'agent-dot', 'aria-hidden': 'true' }), agentColor(matrix.columns.indexOf(col))),
        h('strong', { className: 'tile-agent', textContent: col.agentName }),
        h('span', { className: 'muted mono', textContent: col.modelLabel }),
        pill
      ),
      h(
        'div',
        { className: 'tile-meta tabular' },
        h('span', { textContent: `Time: ${attempt ? fmtDuration(attempt.durationMs) : '—'}` }),
        h('span', {}, h('span', { textContent: 'Cost: ' }), attempt ? costNode(attempt.costUsd, col.builtin) : '—')
      ),
      h('div', { className: 'preview-frame' }, frame),
      h(
        'div',
        { className: 'tile-foot' },
        makeStars(col.agentId, scenarioId, attempt ? attempt.rep : 1, `Rate ${col.agentName} on ${taskTitle}`),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm tile-fullscreen',
            'aria-pressed': 'false',
            onClick: (e) => {
              const btn = e.target;
              const open = !tile.className.includes('is-fullscreen');
              tile.className = open ? 'showcase-tile is-fullscreen' : 'showcase-tile';
              btn.setAttribute('aria-pressed', open ? 'true' : 'false');
              btn.textContent = open ? 'Exit full screen' : 'Full screen';
            },
          },
          'Full screen'
        )
      )
    );
    return tile;
  };

  const row = tasks.length
    ? tasks.map(({ row: taskRow, meta }) => {
        const taskTitle = meta.title || taskRow.scenario.title || taskRow.scenario.id;
        const watchFor = Array.isArray(meta.watchFor) ? meta.watchFor : [];
        const source = meta.source && typeof meta.source === 'object' ? meta.source : null;
        return h(
          'section',
          { className: 'showcase-task' },
          h(
            'div',
            { className: 'showcase-task-head' },
            h('h2', { textContent: taskTitle }),
            h('span', { className: 'muted', textContent: `${meta.category || taskRow.scenario.category || 'task'}${meta.preview ? ` · ${meta.preview}` : ''}` }),
            watchFor.length
              ? h('div', { className: 'watch-for' }, h('strong', { textContent: 'What to look for: ' }), watchFor.join(' · '))
              : null,
            source
              ? h('p', { className: 'muted source-credit' }, `Prompt: ${source.repo || 'unknown repo'}${source.path ? ` ${source.path}` : ''} (${source.license || 'unknown license'}${source.commit ? `, ${String(source.commit).slice(0, 8)}` : ''})`)
              : null
          ),
          h(
            'div',
            { className: 'showcase-grid' },
            ...matrix.columns.map((col) => {
              const cell = taskRow.cells[col.key];
              const attempts = (cell && cell.attempts) || [];
              const withSite = attempts.find((a) => a.files && a.files.site);
              const attempt = withSite || attempts.filter((a) => a.state === 'done')[0] || null;
              if (!cell || (!attempt && cell.totalReps === 0)) return null;
              return renderTile(col, attempt, taskTitle, taskRow.scenario.id);
            })
          )
        );
      })
    : null;

  if (!tasks.length) {
    setChildren(
      mainEl,
      head,
      h('div', { className: 'empty-box' }, h('h2', { textContent: 'No live previews in this run' }), h('p', { className: 'muted', textContent: 'Fun-suite tasks save each agent-built site so it can be shown here.' }), h('a', { href: '#/showcase', className: 'btn btn-primary' }, 'Choose Another Run'))
    );
    return null;
  }

  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    for (const tile of mainEl.querySelectorAll('.showcase-tile.is-fullscreen')) {
      tile.className = 'showcase-tile';
    }
    for (const btn of mainEl.querySelectorAll('.tile-fullscreen')) {
      if (btn && btn.setAttribute) {
        btn.setAttribute('aria-pressed', 'false');
        btn.textContent = 'Full screen';
      }
    }
  };
  window.addEventListener('keydown', onKey);

  setChildren(
    mainEl,
    head,
    h('div', { className: 'run-title-group showcase-run-head' }, h('strong', { textContent: runModel.name || runModel.id }), h('span', { className: 'muted', textContent: `${tasks.length} task${tasks.length === 1 ? '' : 's'} · previews run in a sandboxed origin` }), h('a', { href: `#/runs/${encodeURIComponent(runId)}`, className: 'btn btn-sm' }, 'Open Run')),
    row
  );

  return () => {
    window.removeEventListener('keydown', onKey);
  };
}

// ---------- Router ----------

async function runRoute(token) {
  if (token !== routeToken) return;
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  closeAllDialogs();
  const parsed = parseHash(window.location.hash);

  for (const link of document.querySelectorAll('.topnav a[data-nav]')) {
    const target = link.getAttribute('data-nav');
    const isCurrent = target === parsed.route || (parsed.route === 'run' && target === 'runs');
    if (isCurrent) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  let cleanup = null;
  if (parsed.route === 'new') {
    document.title = 'New Run — benchmyagent';
    cleanup = await renderNewRun(token);
  } else if (parsed.route === 'leaderboard') {
    document.title = 'Leaderboard — benchmyagent';
    cleanup = await renderLeaderboard(token);
  } else if (parsed.route === 'showcase') {
    document.title = 'Showcase — benchmyagent';
    cleanup = await renderShowcase(parsed.runId || null, token);
  } else if (parsed.route === 'compare') {
    document.title = 'Compare Runs — benchmyagent';
    cleanup = await renderComparePage(parsed.ids || [], token);
  } else if (parsed.route === 'run' && parsed.runId) {
    cleanup = await renderRunDetail(parsed.runId, parsed.params, token);
  } else if (parsed.route === 'not-found') {
    document.title = 'Page not found — benchmyagent';
    showStateBox(
      'Page not found',
      'This link is not a valid benchmyagent page.',
      h('a', { href: '#/runs', className: 'btn btn-primary' }, 'Back to Runs')
    );
  } else {
    document.title = 'Runs — benchmyagent';
    cleanup = await renderRunsList(token);
  }

  if (token !== routeToken) {
    if (typeof cleanup === 'function') cleanup();
    return;
  }
  activeCleanup = typeof cleanup === 'function' ? cleanup : null;
  mainEl.focus();
  announce(document.title);
}

function route() {
  const token = ++routeToken;
  routeQueue = routeQueue
    .then(() => runRoute(token))
    .catch((err) => {
      if (token === routeToken) setConnError(err.message || 'Navigation failed');
    });
  return routeQueue;
}

for (const link of document.querySelectorAll('.skip-link')) {
  link.addEventListener('click', (e) => {
    e.preventDefault();
    mainEl.focus();
  });
}
// The sticky top bar wraps on narrow screens: keep anchor and focus scrolling clear of its real height.
const topbarEl = document.querySelector('.topbar');
const syncTopbarOffset = () => {
  if (!topbarEl || !topbarEl.offsetHeight || !document.documentElement?.style) return;
  document.documentElement.style.setProperty('--topbar-h', `${topbarEl.offsetHeight}px`);
};
syncTopbarOffset();
window.addEventListener('resize', syncTopbarOffset);

initDialogTabs();
initTheme();
if (!authToken) {
  showStateBox(
    'Open the link printed in your terminal',
    'This page needs the one-time link that benchmyagent printed when it started. Copy it from the terminal and open it in this browser.'
  );
} else {
  connRetryBtn.addEventListener('click', route);
  window.addEventListener('hashchange', route);
  route();
}
