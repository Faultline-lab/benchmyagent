// ECharts renders every chart. Vendor bundle: vendor/echarts/echarts.min.js (Apache-2.0).
import { agentColor, chartEmptyText, fmtCost, fmtDuration, fmtPct } from './lib.js';

const THEMES = {
  light: { text: '#0F172A', muted: '#475569', line: '#E2E8F0', grid: '#E2E8F0', surface: '#FFFFFF' },
  dark: { text: '#F1F5F9', muted: '#94A3B8', line: '#262F40', grid: '#262F40', surface: '#131720' },
};

const instances = new Set();
let resizeBound = false;

function isDark() {
  if (typeof document === 'undefined' || !document.documentElement) return false;
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function tokens() {
  return THEMES[isDark() ? 'dark' : 'light'];
}

function echartsLib() {
  if (typeof window === 'undefined' || !window.echarts) return null;
  return typeof window.echarts.init === 'function' ? window.echarts : null;
}

function reducedMotion() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
}

function colLabel(col) {
  return col.model ? `${col.agentName} · ${col.model}` : col.agentName;
}

function avgCost(col) {
  if (typeof col.totalCost !== 'number' || !Number.isFinite(col.totalCost)) return null;
  const tasks = col.completedCount || col.total || 0;
  return tasks ? col.totalCost / tasks : null;
}

function avgTime(col) {
  return typeof col.avgDurationMs === 'number' && Number.isFinite(col.avgDurationMs) ? col.avgDurationMs : null;
}

function bindResize() {
  if (resizeBound || typeof window === 'undefined' || !window.addEventListener) return;
  resizeBound = true;
  window.addEventListener('resize', () => {
    pruneCharts();
    for (const entry of instances) entry.chart.resize();
  });
}

// A redraw replaces the hosts; dispose the charts that left the document.
function pruneCharts() {
  for (const entry of instances) {
    if (entry.host.isConnected === false) {
      if (entry.observer) {
        try {
          entry.observer.disconnect();
        } catch {
          /* already gone */
        }
      }
      try {
        entry.chart.dispose();
      } catch {
        /* already disposed */
      }
      instances.delete(entry);
    }
  }
}

// Safe for the DOM-less unit tests and for a browser where the vendor script failed to load.
function mount(host, buildOption) {
  const ec = echartsLib();
  if (!ec) return;
  const start = () => {
    if (host.isConnected === false) return;
    pruneCharts();
    const chart = ec.init(host, null, { renderer: 'canvas' });
    chart.setOption(buildOption());
    const entry = { host, chart, buildOption, observer: null };
    // The grid reflows without a window resize (theme, sidebars, a narrower card).
    if (typeof ResizeObserver === 'function') {
      entry.observer = new ResizeObserver(() => {
        try {
          chart.resize();
        } catch {
          /* a disposed chart must not break the observer */
        }
      });
      entry.observer.observe(host);
    }
    instances.add(entry);
    bindResize();
  };
  if (typeof setTimeout === 'function') setTimeout(start, 0);
  else start();
}

function chartCard(title, subtitle, ariaLabel, rows, buildOption, emptyText = 'No completed attempts yet.') {
  const wrap = document.createElement('section');
  wrap.className = 'chart-card';

  const head = document.createElement('div');
  head.className = 'chart-head';
  const h3 = document.createElement('h3');
  h3.textContent = title;
  const sub = document.createElement('span');
  sub.className = 'muted';
  sub.textContent = subtitle;
  head.append(h3, sub);

  const host = document.createElement('div');
  host.className = 'chart-host';
  host.setAttribute('role', 'img');
  host.setAttribute('aria-label', ariaLabel);

  // Always present, so the values survive a canvas renderer and a failed vendor script.
  const list = document.createElement('ul');
  list.className = 'sr-only chart-data';
  for (const row of rows) {
    const li = document.createElement('li');
    li.textContent = `${row.label}: ${row.value}`;
    list.append(li);
  }
  host.append(list);

  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'muted chart-empty';
    empty.textContent = emptyText;
    host.append(empty);
  }

  wrap.append(head, host);
  if (rows.length) mount(host, buildOption);
  return wrap;
}

function barRows(columns, valueOf, dir) {
  const rows = columns
    .map((col, index) => ({ col, index, value: valueOf(col) }))
    .filter((r) => typeof r.value === 'number' && Number.isFinite(r.value));
  rows.sort((a, b) => (dir === 'desc' ? b.value - a.value : a.value - b.value));
  return rows;
}

function barOption(rows, labelFmt, axisFmt, direction, max, interval) {
  const t = tokens();
  return {
    animation: !reducedMotion(),
    grid: { left: 8, right: 76, top: 8, bottom: 24, containLabel: true },
    tooltip: {
      trigger: 'item',
      formatter: (p) => `${colLabel(rows[p.dataIndex].col)}\n${labelFmt(p.value)} (${direction})`,
    },
    xAxis: {
      type: 'value',
      max,
      interval,
      splitNumber: 4,
      axisLabel: { color: t.muted, formatter: (v) => axisFmt(v), hideOverlap: true },
      splitLine: { lineStyle: { color: t.grid } },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: rows.map((r) => colLabel(r.col)),
      axisLabel: { color: t.text, fontSize: 11, width: 150, overflow: 'truncate' },
      axisLine: { lineStyle: { color: t.line } },
      axisTick: { show: false },
    },
    series: [
      {
        type: 'bar',
        barMaxWidth: 16,
        data: rows.map((r) => ({
          value: r.value,
          itemStyle: { color: agentColor(r.index), borderRadius: [0, 3, 3, 0] },
        })),
        label: {
          show: true,
          position: 'right',
          color: t.text,
          fontSize: 11,
          formatter: (p) => labelFmt(p.value),
        },
      },
    ],
  };
}

function barChart(columns, cfg) {
  const rows = barRows(columns, cfg.value, cfg.dir).map((r) => ({
    index: r.index,
    label: colLabel(r.col),
    value: cfg.format(r.value),
  }));
  const aria = `${cfg.title} (${cfg.direction}). ${rows.map((r) => `${r.label}: ${r.value}`).join('; ')}`;
  return chartCard(cfg.title, cfg.direction, aria, rows, () =>
    barOption(barRows(columns, cfg.value, cfg.dir), cfg.format, cfg.axis, cfg.direction, cfg.max, cfg.interval),
    cfg.emptyText
  );
}

function scatterPoints(columns, xOf) {
  return columns
    .map((col, index) => ({ col, index, x: xOf(col), rate: col.passRate }))
    .filter((p) => typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.rate === 'number')
    .sort((a, b) => a.x - b.x);
}

function scatterOption(points, xLabel, xFmt) {
  const t = tokens();
  return {
    animation: !reducedMotion(),
    grid: { left: 8, right: 92, top: 34, bottom: 30, containLabel: true },
    tooltip: {
      trigger: 'item',
      formatter: (p) => {
        const d = points[p.dataIndex];
        return `${colLabel(d.col)}\nSolve rate: ${fmtPct(d.rate)}\n${xLabel}: ${xFmt(d.x)}\nAvg time: ${fmtDuration(avgTime(d.col))}`;
      },
    },
    xAxis: {
      type: 'value',
      name: xLabel,
      nameLocation: 'middle',
      nameGap: 24,
      splitNumber: 4,
      nameTextStyle: { color: t.muted },
      axisLabel: { color: t.muted, formatter: (v) => xFmt(v), hideOverlap: true },
      splitLine: { lineStyle: { color: t.grid } },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 100,
      interval: 25,
      name: 'Solve rate (%)',
      nameTextStyle: { color: t.muted },
      axisLabel: { color: t.muted, formatter: '{value}%' },
      splitLine: { lineStyle: { color: t.grid } },
    },
    series: [
      {
        type: 'scatter',
        symbolSize: 13,
        data: points.map((d) => ({
          value: [d.x, d.rate * 100],
          name: d.col.agentName,
          itemStyle: { color: agentColor(d.index), borderColor: t.surface, borderWidth: 2 },
        })),
        label: {
          show: true,
          position: 'right',
          color: t.text,
          fontSize: 10,
          formatter: (p) => p.name,
        },
      },
    ],
  };
}

function scatterChart(columns, cfg) {
  const points = scatterPoints(columns, cfg.value);
  const rows = points.map((d) => ({
    label: colLabel(d.col),
    value: `${fmtPct(d.rate)} at ${cfg.format(d.x)}`,
  }));
  const aria = `${cfg.title} (higher is better). ${rows.map((r) => `${r.label}: ${r.value}`).join('; ')}`;
  const card = chartCard(cfg.title, cfg.subtitle, aria, rows, () => scatterOption(points, cfg.axisLabel, cfg.format), cfg.emptyText);
  card.className = 'chart-card scatter-chart';
  return card;
}

/** Solve rate by agent, best first. */
export function renderSolveRateChart(columns) {
  return barChart(columns || [], {
    title: 'Solve Rate',
    direction: 'Higher is better',
    value: (c) => (typeof c.passRate === 'number' ? c.passRate : null),
    format: (v) => fmtPct(v),
    axis: (v) => `${Math.round(v * 100)}%`,
    dir: 'desc',
    max: 1,
    interval: 0.25,
  });
}

/** Average cost per completed task, cheapest first. */
export function renderCostChart(columns) {
  const cols = columns || [];
  return barChart(cols, {
    title: 'Avg Cost per Task',
    direction: 'Lower is better',
    value: avgCost,
    format: (v) => fmtCost(v),
    axis: (v) => `$${Number(v).toFixed(2)}`,
    dir: 'asc',
    emptyText: chartEmptyText(cols, 'Cost not reported by these agents.'),
  });
}

/** Average time per completed task, fastest first. */
export function renderTimeChart(columns) {
  return barChart(columns || [], {
    title: 'Avg Time per Task',
    direction: 'Lower is better',
    value: avgTime,
    // One formatter for axis, bar labels and tooltips: ms under a second, then s, then min.
    format: (v) => fmtDuration(v),
    axis: (v) => fmtDuration(v),
    dir: 'asc',
  });
}

export function renderSolveVsCostChart(columns) {
  const cols = columns || [];
  return scatterChart(cols, {
    title: 'Solve Rate vs Cost',
    subtitle: 'Higher and further left is better',
    value: avgCost,
    format: (v) => fmtCost(v),
    axisLabel: 'Avg cost per task ($)',
    emptyText: chartEmptyText(cols, 'Cost not reported by these agents.'),
  });
}

export function renderSolveVsTimeChart(columns) {
  return scatterChart(columns || [], {
    title: 'Solve Rate vs Time',
    subtitle: 'Higher and further left is better',
    value: avgTime,
    format: (v) => fmtDuration(v),
    axisLabel: 'Avg time per task',
  });
}

/** Re-apply the light/dark option colors after the theme toggle. */
export function refreshChartTheme() {
  pruneCharts();
  for (const entry of instances) {
    try {
      entry.chart.setOption(entry.buildOption(), true);
    } catch {
      /* a disposed canvas must not break the theme toggle */
    }
  }
}
