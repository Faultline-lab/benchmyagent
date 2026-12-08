import { fmtDuration, fmtPct } from './lib.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) el.setAttribute(k, String(v));
  }
  if (text != null) el.textContent = text;
  return el;
}

function niceMax(val) {
  if (!(val > 0)) return 1;
  const exp = 10 ** Math.floor(Math.log10(val));
  for (const mult of [1, 1.5, 2, 2.5, 5, 10]) {
    if (mult * exp >= val) return mult * exp;
  }
  return val * 1.1;
}

/** Pass rate with 95% Wilson CI whiskers per column */
export function renderPassRateChart(columns) {
  const wrap = document.createElement('section');
  wrap.className = 'chart-card';

  const head = document.createElement('div');
  head.className = 'chart-head';
  const title = document.createElement('h3');
  title.textContent = 'Pass Rate & 95% CI';
  const sub = document.createElement('span');
  sub.className = 'muted';
  sub.textContent = 'Wilson 95% confidence interval';
  head.append(title, sub);
  wrap.append(head);

  const active = columns.filter((c) => c.total > 0);
  if (!active.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No completed attempts yet.';
    wrap.append(empty);
    return wrap;
  }

  const rowH = 34;
  const W = 540;
  const padL = 148;
  const padR = 132;
  const padT = 10;
  const padB = 22;
  const H = padT + active.length * rowH + padB;
  const plotW = W - padL - padR;
  const X = (r) => padL + r * plotW;

  const summaries = active.map((col) => {
    const rate = col.passRate ?? 0;
    const ci = col.ci || [rate, rate];
    const errs = col.errors || 0;
    return `${col.agentName} (${col.modelLabel}): ${fmtPct(rate)} (${col.passed}/${col.total}, ${errs} errors), 95% CI ${fmtPct(ci[0])}–${fmtPct(ci[1])}`;
  });

  const svg = svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `Pass rate with 95 percent confidence intervals: ${summaries.join('; ')}`,
  });

  for (const tick of [0, 0.25, 0.5, 0.75, 1]) {
    const x = X(tick);
    svg.append(svgEl('line', { class: 'svg-grid', x1: x, x2: x, y1: padT, y2: H - padB }));
    svg.append(svgEl('text', { class: 'svg-tick', x, y: H - 6, 'text-anchor': 'middle' }, `${tick * 100}%`));
  }

  active.forEach((col, i) => {
    const cy = padT + i * rowH + rowH / 2;
    const rate = col.passRate ?? 0;
    const ci = col.ci || [rate, rate];
    const errs = col.errors || 0;
    const g = svgEl('g', { class: 'svg-row' });
    g.append(svgEl('title', {}, summaries[i]));
    const rawLabel = col.model ? `${col.agentName} · ${col.model}` : col.agentName;
    const labelText = rawLabel.length > 21 ? `${rawLabel.slice(0, 20)}…` : rawLabel;
    g.append(svgEl('text', { class: 'svg-label', x: padL - 8, y: cy + 4, 'text-anchor': 'end' }, labelText));

    // Track + rate bar
    g.append(svgEl('rect', { class: 'svg-track', x: padL, y: cy - 7, width: plotW, height: 14, rx: 2 }));
    g.append(svgEl('rect', { class: 'svg-bar', x: padL, y: cy - 7, width: Math.max(2, rate * plotW), height: 14, rx: 2 }));

    // 95% CI whisker
    const xLo = X(ci[0]);
    const xHi = X(ci[1]);
    g.append(svgEl('line', { class: 'svg-ci', x1: xLo, x2: xHi, y1: cy, y2: cy }));
    g.append(svgEl('line', { class: 'svg-ci', x1: xLo, x2: xLo, y1: cy - 4, y2: cy + 4 }));
    g.append(svgEl('line', { class: 'svg-ci', x1: xHi, x2: xHi, y1: cy - 4, y2: cy + 4 }));

    g.append(
      svgEl(
        'text',
        { class: 'svg-val', x: padL + plotW + 8, y: cy + 4 },
        `${fmtPct(rate)} (${col.passed}/${col.total}, ${errs} err)`
      )
    );
    svg.append(g);
  });

  const scroll = document.createElement('div');
  scroll.className = 'chart-scroll';
  scroll.append(svg);
  wrap.append(scroll);
  return wrap;
}

/** Time distribution per column (min-max range, median mark, and attempt dots) */
export function renderTimeDistChart(columns) {
  const wrap = document.createElement('section');
  wrap.className = 'chart-card';

  const head = document.createElement('div');
  head.className = 'chart-head';
  const title = document.createElement('h3');
  title.textContent = 'Time Distribution';
  const sub = document.createElement('span');
  sub.className = 'muted';
  sub.textContent = 'Min–max range, median bar, individual attempts';
  head.append(title, sub);
  wrap.append(head);

  const active = columns.filter((c) => c.durations && c.durations.length);
  if (!active.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No duration data yet.';
    wrap.append(empty);
    return wrap;
  }

  const maxMs = niceMax(Math.max(...active.flatMap((c) => c.durations)));
  const rowH = 34;
  const W = 520;
  const padL = 148;
  const padR = 76;
  const padT = 10;
  const padB = 22;
  const H = padT + active.length * rowH + padB;
  const plotW = W - padL - padR;
  const X = (ms) => padL + (ms / maxMs) * plotW;

  const summaries = active.map((col) => {
    const min = Math.min(...col.durations);
    const max = Math.max(...col.durations);
    const med = col.medianDurationMs ?? min;
    return `${col.agentName}: median ${fmtDuration(med)}, min ${fmtDuration(min)}, max ${fmtDuration(max)} (${col.durations.length} attempts)`;
  });

  const svg = svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `Attempt duration distribution: ${summaries.join('; ')}`,
  });

  for (let i = 0; i <= 4; i++) {
    const v = (maxMs * i) / 4;
    const x = X(v);
    svg.append(svgEl('line', { class: 'svg-grid', x1: x, x2: x, y1: padT, y2: H - padB }));
    svg.append(svgEl('text', { class: 'svg-tick', x, y: H - 6, 'text-anchor': 'middle' }, fmtDuration(v)));
  }

  active.forEach((col, i) => {
    const cy = padT + i * rowH + rowH / 2;
    const min = Math.min(...col.durations);
    const max = Math.max(...col.durations);
    const med = col.medianDurationMs ?? min;
    const g = svgEl('g', { class: 'svg-row' });
    g.append(svgEl('title', {}, summaries[i]));
    const rawLabel = col.model ? `${col.agentName} · ${col.model}` : col.agentName;
    const labelText = rawLabel.length > 21 ? `${rawLabel.slice(0, 20)}…` : rawLabel;
    g.append(svgEl('text', { class: 'svg-label', x: padL - 8, y: cy + 4, 'text-anchor': 'end' }, labelText));

    g.append(svgEl('line', { class: 'svg-whisker', x1: X(min), x2: X(max), y1: cy, y2: cy }));
    for (const d of col.durations) {
      g.append(svgEl('circle', { class: 'svg-dot-sm', cx: X(d), cy, r: 3 }));
    }
    g.append(svgEl('line', { class: 'svg-median', x1: X(med), x2: X(med), y1: cy - 7, y2: cy + 7 }));
    g.append(svgEl('text', { class: 'svg-val', x: padL + plotW + 8, y: cy + 4 }, fmtDuration(med)));
    svg.append(g);
  });

  const scroll = document.createElement('div');
  scroll.className = 'chart-scroll';
  scroll.append(svg);
  wrap.append(scroll);
  return wrap;
}

/** Head-to-head scatter of two chosen columns */
export function renderHeadToHeadChart(matrix, colAKey, colBKey, onSelectCols) {
  const wrap = document.createElement('section');
  wrap.className = 'chart-card';

  const cols = matrix.columns || [];
  const head = document.createElement('div');
  head.className = 'chart-head';
  const title = document.createElement('h3');
  title.textContent = 'Head-to-Head Scatter';
  head.append(title);

  if (cols.length < 2) {
    const sub = document.createElement('span');
    sub.className = 'muted';
    sub.textContent = 'Need at least 2 columns';
    head.append(sub);
    wrap.append(head);
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'Run 2 or more agent configurations to compare head-to-head.';
    wrap.append(empty);
    return wrap;
  }

  const keyA = cols.some((c) => c.key === colAKey) ? colAKey : cols[0].key;
  const keyB = cols.some((c) => c.key === colBKey && c.key !== keyA)
    ? colBKey
    : (cols.find((c) => c.key !== keyA) || cols[0]).key;

  const controls = document.createElement('div');
  controls.className = 'scatter-controls';

  const makeSel = (id, labelTxt, selectedKey, onChange) => {
    const lbl = document.createElement('label');
    lbl.className = 'sr-only';
    lbl.setAttribute('for', id);
    lbl.textContent = labelTxt;
    const sel = document.createElement('select');
    sel.id = id;
    sel.name = id;
    sel.className = 'compact-select';
    sel.setAttribute('data-focus-key', `chart:${id}`);
    sel.setAttribute('aria-label', labelTxt);
    for (const c of cols) {
      const opt = document.createElement('option');
      opt.value = c.key;
      opt.textContent = `${c.agentName} (${c.modelLabel})`;
      if (c.key === selectedKey) opt.selected = true;
      sel.append(opt);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    return [lbl, sel];
  };

  const vs = document.createElement('span');
  vs.className = 'muted';
  vs.textContent = 'vs';
  controls.append(
    ...makeSel('chart-col-a', 'Horizontal axis agent', keyA, (val) => onSelectCols(val, keyB)),
    vs,
    ...makeSel('chart-col-b', 'Vertical axis agent', keyB, (val) => onSelectCols(keyA, val))
  );
  head.append(controls);
  wrap.append(head);

  const colA = cols.find((c) => c.key === keyA);
  const colB = cols.find((c) => c.key === keyB);

  const points = [];
  for (const row of matrix.rows) {
    const ca = row.cells[keyA];
    const cb = row.cells[keyB];
    if (!ca || !cb || ca.avgDurationMs == null || cb.avgDurationMs == null) continue;
    const aValid = ca.validCount ?? ca.attemptCount ?? 0;
    const bValid = cb.validCount ?? cb.attemptCount ?? 0;
    points.push({
      title: row.scenario.title || row.scenario.id,
      x: ca.avgDurationMs,
      y: cb.avgDurationMs,
      aPass: aValid > 0 && ca.passedCount === aValid,
      bPass: bValid > 0 && cb.passedCount === bValid,
      aRate: ca.passRate,
      bRate: cb.passRate,
    });
  }

  if (!points.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No overlapping completed tasks for these two columns.';
    wrap.append(empty);
    return wrap;
  }

  const maxVal = niceMax(Math.max(...points.flatMap((p) => [p.x, p.y])));
  const W = 430;
  const H = 230;
  const m = { l: 66, r: 16, t: 12, b: 36 };
  const plotW = W - m.l - m.r;
  const plotH = H - m.t - m.b;
  const X = (v) => m.l + (v / maxVal) * plotW;
  const Y = (v) => m.t + (1 - v / maxVal) * plotH;

  const pointSummaries = points.map(
    (p) => `${p.title}: ${colA.agentName} ${fmtPct(p.aRate)} in ${fmtDuration(p.x)}, ${colB.agentName} ${fmtPct(p.bRate)} in ${fmtDuration(p.y)}`
  );

  const svg = svgEl('svg', {
    class: 'chart-svg',
    viewBox: `0 0 ${W} ${H}`,
    role: 'img',
    'aria-label': `Duration scatter comparing ${colA.agentName} and ${colB.agentName}: ${pointSummaries.join('; ')}`,
  });

  // Grid + diagonal parity line
  for (let i = 0; i <= 4; i++) {
    const v = (maxVal * i) / 4;
    svg.append(svgEl('line', { class: 'svg-grid', x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }));
    svg.append(svgEl('line', { class: 'svg-grid', x1: X(v), x2: X(v), y1: m.t, y2: H - m.b }));
    svg.append(svgEl('text', { class: 'svg-tick', x: m.l - 6, y: Y(v) + 4, 'text-anchor': 'end' }, fmtDuration(v)));
    svg.append(svgEl('text', { class: 'svg-tick', x: X(v), y: H - m.b + 14, 'text-anchor': 'middle' }, fmtDuration(v)));
  }
  svg.append(svgEl('line', { class: 'svg-diag', x1: X(0), y1: Y(0), x2: X(maxVal), y2: Y(maxVal) }));
  svg.append(svgEl('text', { class: 'svg-tick', x: (m.l + W - m.r) / 2, y: H - 4, 'text-anchor': 'middle' }, `${colA.agentName} time`));
  const yMid = (m.t + H - m.b) / 2;
  svg.append(
    svgEl(
      'text',
      { class: 'svg-tick', x: 12, y: yMid, 'text-anchor': 'middle', transform: `rotate(-90 12 ${yMid})` },
      `${colB.agentName} time`
    )
  );

  for (let idx = 0; idx < points.length; idx++) {
    const p = points[idx];
    const cls = p.aPass && p.bPass ? 'svg-dot ok' : !p.aPass && !p.bPass ? 'svg-dot bad' : 'svg-dot warn';
    const g = svgEl('g');
    g.append(
      svgEl(
        'title',
        {},
        `${p.title}\n${colA.agentName}: ${fmtPct(p.aRate)} (${fmtDuration(p.x)})\n${colB.agentName}: ${fmtPct(p.bRate)} (${fmtDuration(p.y)})`
      )
    );
    g.append(svgEl('circle', { class: cls, cx: X(p.x), cy: Y(p.y), r: 5 }));
    svg.append(g);
  }

  const scroll = document.createElement('div');
  scroll.className = 'chart-scroll';
  scroll.append(svg);
  wrap.append(scroll);

  const legend = document.createElement('div');
  legend.className = 'chart-legend';
  for (const [dotCls, label] of [
    ['ok', 'Both passed all'],
    ['warn', 'One passed all'],
    ['bad', 'Neither passed all'],
  ]) {
    const item = document.createElement('span');
    item.className = 'chart-legend-item';
    const dot = document.createElement('span');
    dot.className = `legend-dot ${dotCls}`;
    dot.setAttribute('aria-hidden', 'true');
    item.append(dot, document.createTextNode(label));
    legend.append(item);
  }
  wrap.append(legend);
  return wrap;
}
