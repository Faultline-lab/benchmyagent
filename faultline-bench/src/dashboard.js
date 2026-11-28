'use strict';

// The HTML report: a plain, data-first dashboard. One self-contained file, no scripts, no external assets.
// Charts are drawn here as HTML bars and inline SVG so the numbers stay exact and the page works offline.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { fmtDuration, fmtTokens, fmtCost } = require('./util');
const { CATEGORY_LABEL } = require('./runner');
const { AGENTS, BUILTIN } = require('./agents');

const MAX_INLINE_IMAGE_BYTES = 600 * 1024;
const IMAGE_MIME = { '.svg': 'image/svg+xml', '.png': 'image/png' };
// The longest bar fills this share of its track, so the value label after it always fits inside the card.
const BAR_ROOM = 86;

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const pct = (x) => `${Math.round(x * 100)}%`;
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mostCommon = (xs) => {
  const counts = new Map();
  for (const x of xs) if (x) counts.set(x, (counts.get(x) || 0) + 1);
  let best = null;
  for (const [x, n] of counts) if (!best || n > best[1]) best = [x, n];
  return best ? best[0] : null;
};

// ---------- agent identity: name, model, effort ----------

function agentConfig(report, id) {
  const declared = (report.agents || []).find((a) => a.id === id) || {};
  const mine = report.attempts.filter((a) => a.agent === id);
  const model = declared.model || mostCommon(mine.map((a) => a.model)) || (report.config.models || {})[id] || null;
  const effort = declared.effort || mostCommon(mine.map((a) => a.effort)) || (report.config.efforts || {})[id] || null;
  const builtin = BUILTIN.some((b) => b.id === id);
  // 'config' means the CLI never printed it and the value is the default from its own config file.
  const fromConfig = mine.some((a) => a.model === model && a.modelSource === 'config');
  return { model, effort, builtin, fromConfig, version: declared.version || null };
}

function configText(cfg) {
  if (cfg.builtin) return 'built-in, no AI';
  const model = cfg.model ? `${cfg.model}${cfg.fromConfig ? ' (CLI default)' : ''}` : 'model not reported';
  return cfg.effort ? `${model} · ${cfg.effort} effort` : model;
}

// ---------- pictures ----------

function renderMedia(relPath, outDir, alt, emptyText) {
  if (!relPath) return `<div class="pic-empty">${esc(emptyText || 'No picture produced.')}</div>`;
  const cleanRel = String(relPath).replace(/\\/g, '/');
  const abs = path.resolve(outDir, relPath);
  // Only files inside the output folder: results.json can be edited, and the report must never embed other files.
  const inside = path.relative(path.resolve(outDir), abs);
  if (path.isAbsolute(String(relPath)) || !inside || inside.startsWith('..') || path.isAbsolute(inside)) {
    return '<div class="pic-empty">Render path outside the report folder was ignored.</div>';
  }
  const mime = IMAGE_MIME[path.extname(cleanRel).toLowerCase()];
  try {
    const stat = fs.statSync(abs);
    if (!mime || stat.size > MAX_INLINE_IMAGE_BYTES) {
      return `<div class="pic-empty"><a href="${esc(cleanRel)}" target="_blank" rel="noopener">Open ${esc(path.basename(cleanRel))}</a> (${Math.round(stat.size / 1024)} KB)</div>`;
    }
    const uri = `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
    // Link to the file itself: browsers refuse to open data: URIs in a new tab, and a second copy would double the size.
    return `<a class="pic-link" href="${esc(cleanRel)}" target="_blank" rel="noopener" title="Open full size"><img src="${uri}" alt="${esc(alt)}" decoding="async"></a>`;
  } catch {
    return `<div class="pic-empty">${esc(emptyText || `Picture missing (${cleanRel})`)}</div>`;
  }
}

const statusPill = (passed) =>
  passed ? '<span class="pill ok">&#10003; Passed</span>' : '<span class="pill bad">&#10007; Failed</span>';

function webPill(a) {
  if (!a.webLookup || !a.webLookup.detected) return '';
  const tip = (a.webLookup.evidence || []).join('\n') || 'Web lookup detected';
  return ` <span class="pill warn" title="${esc(tip)}">looked up the web</span>`;
}

// ---------- charts ----------

/** Horizontal bars with the value at the tip. rows: {label, sub, value (0..max), text, title} */
function barChart(rows, { max, empty } = {}) {
  if (!rows.length) return `<p class="muted">${esc(empty || 'No data.')}</p>`;
  const top = max || Math.max(...rows.map((r) => r.value), 0) || 1;
  return `<div class="bars" role="list">${rows
    .map(
      (r) => `<div class="bar-row" role="listitem" title="${esc(r.title || `${r.label}: ${r.text}`)}">
  <div class="bar-label"><span class="name">${esc(r.label)}</span><span class="sub">${esc(r.sub || '')}</span></div>
  <div class="bar-track"><span class="bar" style="width:${Math.max(0.5, (r.value / top) * BAR_ROOM).toFixed(2)}%"></span><span class="bar-value">${esc(r.text)}</span></div>
</div>`
    )
    .join('')}</div>`;
}

/** Two-part stacked bars (input / output tokens). rows: {label, sub, a, b} */
function stackedChart(rows, names) {
  if (!rows.length) return '<p class="muted">No agent in this run reported token counts.</p>';
  const top = Math.max(...rows.map((r) => r.a + r.b)) || 1;
  const legend = `<div class="legend"><span><i class="sw s1"></i>${esc(names[0])}</span><span><i class="sw s2"></i>${esc(names[1])}</span></div>`;
  return `${legend}<div class="bars">${rows
    .map(
      (r) => `<div class="bar-row" title="${esc(`${r.label}: ${fmtTokens(r.a)} ${names[0].toLowerCase()}, ${fmtTokens(r.b)} ${names[1].toLowerCase()}`)}">
  <div class="bar-label"><span class="name">${esc(r.label)}</span><span class="sub">${esc(r.sub || '')}</span></div>
  <div class="bar-track"><span class="bar s1" style="width:${((r.a / top) * BAR_ROOM).toFixed(2)}%"></span><span class="bar s2 stacked" style="width:${((r.b / top) * BAR_ROOM).toFixed(2)}%"></span><span class="bar-value">${esc(fmtTokens(r.a + r.b))}</span></div>
</div>`
    )
    .join('')}</div>`;
}

function niceTicks(maxValue, count = 4) {
  if (!(maxValue > 0)) return [0, 1];
  const raw = maxValue / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let v = 0; v <= maxValue + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < maxValue) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

/** Scatter: solve rate (y, 0-100%) against a cost-like x where lower is better. points: {label, x, y} */
function scatterChart(points, { xLabel, xFormat }) {
  const W = 1040;
  const H = 340;
  const m = { l: 52, r: 200, t: 16, b: 44 };
  const xTicks = niceTicks(Math.max(...points.map((p) => p.x)));
  const xMax = xTicks[xTicks.length - 1];
  const X = (v) => m.l + (v / xMax) * (W - m.l - m.r);
  const Y = (v) => m.t + (1 - v) * (H - m.t - m.b);
  const grid = [0, 0.25, 0.5, 0.75, 1]
    .map((v) => `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${m.l - 8}" y="${Y(v) + 4}" text-anchor="end">${pct(v)}</text>`)
    .join('');
  const xAxis = xTicks
    .map((v) => `<text class="tick" x="${X(v)}" y="${H - m.b + 18}" text-anchor="middle">${esc(xFormat(v))}</text>`)
    .join('');
  // Points sharing a spot get one combined label instead of labels stacked on top of each other.
  const groups = [];
  for (const p of points) {
    const g = groups.find((q) => Math.abs(X(q.x) - X(p.x)) < 10 && Math.abs(Y(q.y) - Y(p.y)) < 10);
    if (g) g.labels.push(p.label);
    else groups.push({ ...p, labels: [p.label] });
  }
  const dots = groups
    .map(
      (g) => `<g><title>${esc(`${g.labels.join(', ')}: ${pct(g.y)} solved, ${xFormat(g.x)}`)}</title><circle class="dot" cx="${X(g.x)}" cy="${Y(g.y)}" r="5"/><text class="dot-label" x="${X(g.x) + 10}" y="${Y(g.y) + 4}">${esc(g.labels.join(', '))}</text></g>`
    )
    .join('');
  return `<svg class="scatter" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`Tasks solved against ${xLabel}`)}">
<rect class="better" x="${m.l}" y="${m.t}" width="${(W - m.l - m.r) / 2}" height="${(H - m.t - m.b) / 2}"/>
<text class="better-label" x="${m.l + 8}" y="${m.t + 16}">better</text>
${grid}<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${Y(0)}" y2="${Y(0)}"/>${xAxis}
<text class="axis-title" x="${(m.l + W - m.r) / 2}" y="${H - 6}" text-anchor="middle">${esc(xLabel)}</text>
${dots}</svg>`;
}

function chartBlock(id, title, note, body, explain) {
  return `<figure class="chart" id="${id}">
<figcaption><h3>${esc(title)}</h3><span class="muted">${esc(note)}</span></figcaption>
${body}
${explain ? `<p class="explain">${esc(explain)}</p>` : ''}
</figure>`;
}

// ---------- page sections ----------

function readText(file, max, fromEnd, logTailText) {
  try {
    const s = fs.readFileSync(file, 'utf8');
    if (fromEnd) return logTailText(s, max);
    return s.length > max ? `${s.slice(0, max)}\n… (truncated, ${s.length - max} more characters in ${path.basename(file)})` : s;
  } catch {
    return '';
  }
}

function diffHtml(diff) {
  if (!diff.trim()) return '<p class="muted">No changes.</p>';
  return `<pre class="diff">${diff
    .split('\n')
    .map((l) => {
      const cls = l.startsWith('+++') || l.startsWith('---') ? 'f' : l.startsWith('+') ? 'a' : l.startsWith('-') ? 'd' : l.startsWith('@@') ? 'h' : '';
      return cls ? `<span class="${cls}">${esc(l)}</span>` : esc(l);
    })
    .join('\n')}</pre>`;
}

function demosSection(report, outDir, label) {
  const { attempts, scenarios, config } = report;
  const references = report.references || {};
  const visual = scenarios.filter((s) => s.render || references[s.id] || attempts.some((a) => a.scenario === s.id && (a.files?.render || a.renderError)));
  if (!visual.length) return '';
  const blocks = visual.map((s) => {
    const cards = [];
    if (references[s.id]) {
      cards.push(`<figure class="pic ref">${renderMedia(references[s.id], outDir, `Reference result for ${s.title || s.id}`, 'Reference picture missing.')}
<figcaption><div class="pic-head"><strong>Reference</strong><span class="pill ref">expected result</span></div><div class="muted">The correct solution, rendered the same way.</div></figcaption></figure>`);
    }
    const runs = attempts.filter((a) => a.scenario === s.id).sort((a, b) => a.agent.localeCompare(b.agent) || a.rep - b.rep);
    for (const a of runs) {
      const name = label(a.agent).name;
      const bits = [`${a.tests?.passed ?? 0}/${a.tests?.total ?? 0} hidden tests`, fmtDuration(a.durationMs)];
      if (a.usage?.costUsd != null) bits.push(fmtCost(a.usage.costUsd));
      if (config.repeat > 1) bits.push(`run ${a.rep}`);
      cards.push(`<figure class="pic">${renderMedia(a.files?.render, outDir, `${name} result for ${s.title || s.id}`, a.renderError)}
<figcaption><div class="pic-head"><strong>${esc(name)}</strong>${statusPill(a.passed)}${webPill(a)}</div>
<div class="muted">${esc(label(a.agent).config)}</div>
<div class="muted">${esc(bits.join(' · '))}${a.passed ? '' : ` · ${esc(CATEGORY_LABEL[a.category] || a.category)}`} · <a href="#${esc(a.agent)}-${esc(a.scenario)}-r${esc(a.rep)}">details</a></div></figcaption></figure>`);
    }
    return `<div class="demo"><h3>${esc(s.title || s.id)}</h3><p class="muted">${esc([s.category, s.difficulty].filter(Boolean).join(' · '))}. Hidden tests decide pass or fail; the picture shows what the code actually does.</p>
<div class="pics">${cards.join('\n')}</div></div>`;
  });
  return `<section id="demos"><h2>Demos</h2>${blocks.join('\n')}</section>`;
}

function buildHtml(report, outDir, { logTailText }) {
  const { summary, attempts, scenarios, config, environment } = report;
  const labels = new Map();
  const label = (id) => {
    if (!labels.has(id)) {
      const row = summary.find((r) => r.agent === id);
      const declared = (report.agents || []).find((a) => a.id === id);
      const cfg = agentConfig(report, id);
      labels.set(id, { name: (row && row.name) || (declared && declared.name) || id, config: configText(cfg), cfg });
    }
    return labels.get(id);
  };
  const repeat = config.repeat || 1;
  const perTask = (total, n) => (total == null || !n ? null : total / n);

  // Stat tiles: the three numbers a reader wants first.
  const bestSolve = summary[0];
  const timed = summary.filter((r) => r.attempts).slice().sort((a, b) => a.medianDurationMs - b.medianDurationMs)[0];
  const costed = summary
    .map((r) => ({ r, c: r.metrics?.costPerSolve ?? null }))
    .filter((x) => x.c != null)
    .sort((a, b) => a.c - b.c)[0];
  const tile = (title, value, who, note) =>
    `<div class="tile"><div class="tile-label">${esc(title)}</div><div class="tile-value">${esc(value)}</div><div class="tile-who">${esc(who)}</div><div class="muted">${esc(note)}</div></div>`;
  const tiles = `<section class="tiles">
${tile('Most tasks solved', bestSolve ? pct(bestSolve.solveRate) : '-', bestSolve ? bestSolve.name : '', bestSolve ? label(bestSolve.agent).config : '')}
${tile('Fastest median time per task', timed ? fmtDuration(timed.medianDurationMs) : '-', timed ? timed.name : '', timed ? label(timed.agent).config : '')}
${tile('Lowest cost per solved task', costed ? fmtCost(costed.c) : 'not reported', costed ? costed.r.name : 'No agent CLI reported a price', costed ? label(costed.r.agent).config : 'Subscription plans often report no price')}
</section>`;

  // Performance charts.
  const solvedRows = summary.map((r) => ({
    label: r.name,
    sub: label(r.agent).config,
    value: r.solveRate,
    text: `${pct(r.solveRate)} · ${r.passed}/${r.attempts}`,
  }));
  let performance = chartBlock('chart-solved', 'Tasks solved', 'Higher is better', barChart(solvedRows, { max: 1 }), 'Share of attempts where every hidden test passed.');
  if (repeat > 1) {
    const every = summary.map((r) => {
      const v = r.metrics?.passHatK?.[repeat] ?? r.passAllRate ?? 0;
      return { label: r.name, sub: label(r.agent).config, value: v, text: pct(v) };
    });
    performance += chartBlock('chart-every', `Solved every run (${repeat} of ${repeat})`, 'Higher is better', barChart(every.sort((a, b) => b.value - a.value), { max: 1 }), 'Share of tasks the agent solved in every repeated run, not just once. This is the reliability number.');
  }
  const timePoints = summary.filter((r) => r.attempts).map((r) => ({ label: r.name, x: r.medianDurationMs / 1000, y: r.solveRate }));
  if (timePoints.length > 1) {
    performance += chartBlock('chart-vs-time', 'Tasks solved vs. time per task', 'Upper left is better', scatterChart(timePoints, { xLabel: 'Median time per task (seconds)', xFormat: (v) => `${Math.round(v)}s` }), 'Each dot is one agent. Further up solves more tasks; further left finishes faster.');
  }
  const costPoints = summary
    .map((r) => ({ label: r.name, x: perTask(r.costUsd, attempts.filter((a) => a.agent === r.agent && a.usage?.costUsd != null).length), y: r.solveRate }))
    .filter((p) => p.x != null);
  if (costPoints.length > 1) {
    performance += chartBlock('chart-vs-cost', 'Tasks solved vs. cost per task', 'Upper left is better', scatterChart(costPoints, { xLabel: 'Average cost per task (USD)', xFormat: (v) => `$${v.toFixed(2)}` }), 'Only agents whose CLI reports a price appear here.');
  }

  // Cost and tokens.
  const costRows = summary
    .map((r) => {
      const n = attempts.filter((a) => a.agent === r.agent && a.usage?.costUsd != null).length;
      const v = perTask(r.costUsd, n);
      return v == null ? null : { label: r.name, sub: label(r.agent).config, value: v, text: fmtCost(v) };
    })
    .filter(Boolean)
    .sort((a, b) => a.value - b.value);
  const noCost = summary.filter((r) => !costRows.some((x) => x.label === r.name) && !label(r.agent).cfg.builtin).map((r) => r.name);
  const tokenRows = summary
    .map((r) => {
      const n = attempts.filter((a) => a.agent === r.agent && (a.usage?.inputTokens || a.usage?.outputTokens)).length;
      if (!n) return null;
      return { label: r.name, sub: label(r.agent).config, a: (r.inputTokens || 0) / n, b: (r.outputTokens || 0) / n };
    })
    .filter(Boolean)
    .sort((x, y) => x.a + x.b - (y.a + y.b));
  const costSection =
    chartBlock('chart-cost', 'Cost per task', 'Lower is better', barChart(costRows, { empty: 'No agent in this run reported a price.' }), noCost.length ? `Not reported by the CLI: ${noCost.join(', ')}.` : 'Average API cost per attempt, as reported by each agent CLI.') +
    chartBlock('chart-tokens', 'Tokens per task', 'Lower is better', stackedChart(tokenRows, ['Input', 'Output']), 'Average tokens per attempt, split into input (including cached) and output.');

  // Time.
  const timeRows = summary
    .filter((r) => r.attempts)
    .map((r) => ({ label: r.name, sub: label(r.agent).config, value: r.medianDurationMs, text: fmtDuration(r.medianDurationMs) }))
    .sort((a, b) => a.value - b.value);
  const timeSection = chartBlock('chart-time', 'Median time per task', 'Lower is better', barChart(timeRows), 'Wall-clock time from starting the agent until it exits. Grading time is not included.');

  // Summary table: the table view of every chart above.
  const reportAgents = Array.isArray(report.agents) && report.agents.length ? report.agents : summary.map((r) => ({ id: r.agent, name: r.name }));
  const unblocked = reportAgents.filter((a) => {
    if (typeof a.webBlocked === 'boolean') return !a.webBlocked;
    if (BUILTIN.some((b) => b.id === a.id)) return false;
    const known = AGENTS.find((x) => x.id === a.id);
    return known ? !known.webBlocked : false;
  });
  const summaryRows = summary
    .map((r) => {
      const m = r.metrics || {};
      const passHat = m.passHatK?.[repeat] ?? (repeat > 1 ? r.passAllRate : null);
      const passAt = m.passAtK?.[repeat] ?? null;
      const flaky = m.flakyScenarios || [];
      const ci = m.solveRateCI;
      const failures = Object.entries(r.failures || {}).map(([k, n]) => `${CATEGORY_LABEL[k] || k} ×${n}`).join(', ');
      const rep =
        repeat > 1
          ? `<td>${r.consistency != null ? pct(r.consistency) : '-'}</td><td>${passHat != null ? pct(passHat) : '-'}</td><td>${passAt != null ? pct(passAt) : '-'}</td><td title="${esc(flaky.join(', '))}">${flaky.length}</td>`
          : '';
      return `<tr><td>${r.rank}</td><td><strong>${esc(r.name)}</strong><div class="muted">${esc(label(r.agent).config)}${r.version ? ` · v${esc(r.version)}` : ''}</div></td>
<td>${pct(r.solveRate)} <span class="muted">${r.passed}/${r.attempts}${repeat > 1 && ci ? ` · 95% CI ${pct(ci[0])}–${pct(ci[1])}` : ''}</span></td><td>${pct(r.testPassRate)}</td><td>${fmtDuration(r.medianDurationMs)}</td>
<td>${fmtTokens((r.inputTokens || 0) + (r.outputTokens || 0))}</td><td>${fmtCost(r.costUsd)}${m.costPerSolve != null ? ` <span class="muted">· ${fmtCost(m.costPerSolve)} per solve</span>` : ''}</td>${rep}
<td>${r.webLookups || 0}</td><td class="muted">${esc(failures || 'none')}</td></tr>`;
    })
    .join('\n');
  const summaryTable = `<div class="table-wrap"><table><thead><tr><th>#</th><th>Agent and model</th><th>Solved</th><th>Hidden tests passed</th><th>Median time</th><th>Tokens</th><th>Cost</th>${
    repeat > 1 ? '<th>Same result every run</th><th>Solved every run</th><th>Solved at least once</th><th>Flaky tasks</th>' : ''
  }<th>Web lookups</th><th>Failures</th></tr></thead><tbody>${summaryRows}</tbody></table></div>
<p class="muted">Solved means every hidden test passed. Hidden tests are added only after the agent stops, so agents cannot see or edit them. Tokens and cost appear only when the agent CLI reports them.${repeat > 1 ? '' : ' Run with --repeat 3 to measure reliability.'}</p>
${unblocked.length ? `<p class="muted">Web search cannot be switched off by a CLI flag for: ${unblocked.map((a) => esc(a.name || a.id)).join(', ')}. They are asked not to search, and any lookup found in their output is flagged.</p>` : ''}`;

  // Results by task.
  const matrix = `<div class="table-wrap"><table><thead><tr><th>Task</th>${summary.map((r) => `<th>${esc(r.name)}</th>`).join('')}</tr></thead><tbody>${scenarios
    .map((s) => {
      const cells = summary
        .map((r) => {
          const reps = attempts.filter((a) => a.agent === r.agent && a.scenario === s.id);
          if (!reps.length) return '<td class="muted">-</td>';
          const k = reps.filter((a) => a.passed).length;
          const mark = k === reps.length ? '<span class="ok">&#10003;</span>' : k === 0 ? '<span class="bad">&#10007;</span>' : '<span class="warn-text">&#9680;</span>';
          return `<td><a class="cell" href="#${esc(r.agent)}-${esc(s.id)}-r${esc(reps[0].rep)}">${mark} ${k}/${reps.length}</a><div class="muted">tests ${reps.map((a) => `${a.tests.passed}/${a.tests.total}`).join(', ')} · ${fmtDuration(median(reps.map((a) => a.durationMs)))}</div></td>`;
        })
        .join('');
      return `<tr><td><strong>${esc(s.title)}</strong><div class="muted">${esc([s.category, s.difficulty].filter(Boolean).join(' · '))}</div></td>${cells}</tr>`;
    })
    .join('\n')}</tbody></table></div>`;

  // Every run: one row each, then the full details.
  const ordered = attempts.slice().sort((a, b) => a.agent.localeCompare(b.agent) || a.scenario.localeCompare(b.scenario) || a.rep - b.rep);
  const titleOf = (id) => (scenarios.find((x) => x.id === id) || { title: id }).title;
  const runRows = ordered
    .map((a) => {
      const cfg = label(a.agent).cfg;
      return `<tr><td>${esc(label(a.agent).name)}</td><td>${esc(a.model || cfg.model || (cfg.builtin ? '-' : 'default'))}</td><td>${esc(a.effort || cfg.effort || (cfg.builtin ? '-' : 'default'))}</td><td>${esc(titleOf(a.scenario))}</td><td>${a.rep}</td>
<td>${a.passed ? '<span class="ok">&#10003; Passed</span>' : `<span class="bad">&#10007;</span> ${esc(CATEGORY_LABEL[a.category] || a.category)}`}</td><td>${a.tests.passed}/${a.tests.total}</td><td>${fmtDuration(a.durationMs)}</td>
<td>${a.usage?.inputTokens != null ? fmtTokens(a.usage.inputTokens) : '-'}</td><td>${a.usage?.outputTokens != null ? fmtTokens(a.usage.outputTokens) : '-'}</td><td>${fmtCost(a.usage?.costUsd ?? null)}</td>
<td>${a.webLookup?.detected ? '<span class="warn-text">yes</span>' : 'no'}</td><td><a href="#${esc(a.agent)}-${esc(a.scenario)}-r${esc(a.rep)}">open</a></td></tr>`;
    })
    .join('\n');
  const details = ordered
    .map((a) => {
      const diff = readText(path.join(outDir, a.files.diff), 60000, false, logTailText);
      const log = readText(path.join(outDir, a.files.log), 6000, true, logTailText);
      return `<details id="${esc(a.agent)}-${esc(a.scenario)}-r${esc(a.rep)}" class="attempt">
<summary>${statusPill(a.passed)}${webPill(a)} <strong>${esc(label(a.agent).name)}</strong> · ${esc(titleOf(a.scenario))} · run ${a.rep}
<span class="muted">· ${esc(label(a.agent).config)} · tests ${a.tests.passed}/${a.tests.total} · ${fmtDuration(a.durationMs)} · ${a.changes.files.length} files (+${a.changes.insertions} −${a.changes.deletions})${a.usage?.costUsd != null ? ` · ${fmtCost(a.usage.costUsd)}` : ''}${a.passed ? '' : ` · ${esc(CATEGORY_LABEL[a.category] || a.category)}`}</span></summary>
<div class="body">
${a.touchedTests?.length ? `<p class="warn-text">The agent edited test files (${esc(a.touchedTests.join(', '))}). Grading uses separate hidden tests, so this does not affect the score.</p>` : ''}
${a.webLookup?.detected && a.webLookup.evidence?.length ? `<p class="warn-text">Web lookup detected: ${a.webLookup.evidence.map((e) => `<code>${esc(e)}</code>`).join(', ')}</p>` : ''}
${a.reason ? `<p class="muted">${esc(a.reason)}</p>` : ''}
${a.tests.failures.length ? `<h4>Failing hidden tests</h4><ul>${a.tests.failures.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
<h4>Code changes</h4>${diffHtml(diff)}
<h4>Agent's final message</h4><pre class="log">${esc(log) || 'No output.'}</pre>
<p class="muted">Full log: <a href="${esc(pathToFileURL(path.resolve(outDir, a.files.log)).href)}">${esc(a.files.log)}</a> · exit code ${a.exitCode}${a.timedOut ? ' · timed out' : ''}</p>
</div></details>`;
    })
    .join('\n');

  const demos = demosSection(report, outDir, label);
  const nav = [
    ['overview', 'Overview'],
    demos ? ['demos', 'Demos'] : null,
    ['performance', 'Performance'],
    ['cost', 'Cost and tokens'],
    ['time', 'Time'],
    ['tasks', 'Results by task'],
    ['runs', 'Every run'],
  ]
    .filter(Boolean)
    .map(([id, text]) => `<a href="#${id}">${text}</a>`)
    .join('');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Faultline Bench · ${esc(report.runId)}</title>
<style>
:root{color-scheme:light;--page:#f9f9f9;--surface:#ffffff;--ink:#191919;--ink-2:#666666;--grid:#e7e7e7;--axis:#c2c2c2;--line:rgba(11,11,11,.10);--s1:#257de0;--s2:#f47230;--ok:#0a7d1f;--bad:#c62f30;--warn:#a26200;--better:rgba(37,125,224,.05)}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--page:#0b0b0b;--surface:#191919;--ink:#efefef;--ink-2:#9c9c9c;--grid:#303030;--axis:#474747;--line:rgba(255,255,255,.10);--s1:#338ced;--s2:#e76624;--ok:#53c556;--bad:#eb6263;--warn:#fbb315;--better:rgba(51,140,237,.08)}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:1120px;margin:0 auto;padding:28px 24px 72px}
a{color:var(--s1);text-decoration:none}a:hover{text-decoration:underline}
a:focus-visible,summary:focus-visible{outline:2px solid var(--s1);outline-offset:2px;border-radius:3px}
.muted{color:var(--ink-2);font-size:13px}
header.top{display:flex;justify-content:space-between;align-items:baseline;gap:16px;flex-wrap:wrap}
header.top h1{font-size:20px;font-weight:600;margin:0;letter-spacing:-.01em}
nav.sections{display:flex;gap:4px;flex-wrap:wrap;margin:18px 0 8px;border-bottom:1px solid var(--grid);position:sticky;top:0;background:var(--page);z-index:2}
nav.sections a{color:var(--ink-2);padding:10px 12px;border-bottom:2px solid transparent;margin-bottom:-1px;font-size:13px}
nav.sections a:hover{color:var(--ink);text-decoration:none;border-bottom-color:var(--axis)}
h2{font-size:17px;font-weight:600;margin:40px 0 4px;letter-spacing:-.01em}
h3{font-size:14px;font-weight:600;margin:0}
section>p.lead{margin:0 0 16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;margin-top:20px}
.tile{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:16px 18px}
.tile-label{font-size:13px;color:var(--ink-2)}
.tile-value{font-size:30px;font-weight:600;margin:4px 0 2px;letter-spacing:-.02em}
.tile-who{font-weight:600}
.chart{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:18px 20px;margin:14px 0}
.chart figcaption{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:12px}
.explain{color:var(--ink-2);font-size:13px;margin:12px 0 0;border-top:1px solid var(--grid);padding-top:10px}
.bars{display:flex;flex-direction:column;gap:10px}
.bar-row{display:grid;grid-template-columns:minmax(180px,260px) 1fr;gap:16px;align-items:center}
.bar-label{display:flex;flex-direction:column;min-width:0}
.bar-label .name{font-weight:600;overflow-wrap:anywhere}.bar-label .sub{color:var(--ink-2);font-size:12px;overflow-wrap:anywhere}
.bar-track{display:flex;align-items:center;gap:8px;border-left:1px solid var(--axis);min-height:24px}
.bar{display:block;height:16px;background:var(--s1);border-radius:0 4px 4px 0;flex:none}
.bar.s2{background:var(--s2)}.bar.stacked{margin-left:-6px;border-left:2px solid var(--surface)}
.bar-value{font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}
.legend{display:flex;gap:16px;font-size:13px;color:var(--ink-2);margin-bottom:10px}
.sw{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}.sw.s1{background:var(--s1)}.sw.s2{background:var(--s2)}
.scatter{width:100%;height:auto;display:block}
.scatter .grid{stroke:var(--grid);stroke-width:1}.scatter .axis{stroke:var(--axis);stroke-width:1}
.scatter .tick,.scatter .axis-title{fill:var(--ink-2);font-size:12px}
.scatter .dot{fill:var(--s1);stroke:var(--surface);stroke-width:2}
.scatter .dot-label{fill:var(--ink);font-size:12.5px;font-weight:600}
.scatter .better{fill:var(--better)}.scatter .better-label{fill:var(--ink-2);font-size:11px}
.demo{margin:18px 0 28px}.demo>p{margin:2px 0 12px}
.pics{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}
.pic{margin:0;background:var(--surface);border:1px solid var(--line);border-radius:8px;overflow:hidden}
.pic.ref{outline:2px solid var(--s1);outline-offset:-2px}
.pic-link{display:block;background:#0f141a}
.pic img{display:block;width:100%;height:auto}
.pic-empty{padding:40px 16px;text-align:center;color:var(--ink-2);background:var(--page);overflow-wrap:anywhere}
.pic figcaption{padding:10px 14px 12px;display:flex;flex-direction:column;gap:2px}
.pic-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pill{display:inline-block;font-size:12px;font-weight:600;padding:0 8px;border-radius:999px;border:1px solid currentColor;white-space:nowrap;line-height:20px}
.pill.ok,.ok{color:var(--ok)}.pill.bad,.bad{color:var(--bad)}.pill.warn,.warn-text{color:var(--warn)}.pill.ref{color:var(--s1)}
.table-wrap{overflow-x:auto;background:var(--surface);border:1px solid var(--line);border-radius:8px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:9px 12px;border-bottom:1px solid var(--grid);text-align:left;vertical-align:top;white-space:nowrap}
td:nth-child(2){white-space:normal}
tbody tr:last-child td{border-bottom:none}
th{font-size:12px;font-weight:600;color:var(--ink-2)}
a.cell{color:var(--ink);font-weight:600}
details.attempt{background:var(--surface);border:1px solid var(--line);border-radius:8px;margin:8px 0}
details.attempt summary{cursor:pointer;padding:11px 14px}
details .body{padding:0 14px 14px}
pre{background:var(--page);border:1px solid var(--grid);border-radius:6px;padding:12px;overflow:auto;max-height:420px;font:12px/1.45 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre}
pre.log{white-space:pre-wrap;word-break:break-word}
.diff .a{color:var(--ok)}.diff .d{color:var(--bad)}.diff .h{color:var(--s1)}.diff .f{color:var(--ink-2);font-weight:600}
h4{margin:14px 0 6px;font-size:12px;color:var(--ink-2);font-weight:600}
footer{margin-top:56px;color:var(--ink-2);font-size:13px;border-top:1px solid var(--grid);padding-top:16px}
@media (max-width:640px){.bar-row{grid-template-columns:1fr}.pics{grid-template-columns:1fr}}
</style></head><body><main>
<header class="top"><h1>Faultline Bench</h1><div class="muted">Run ${esc(report.runId)} · ${esc(new Date(report.startedAt).toLocaleString())} · ${esc(environment.os)} · Node ${esc(environment.node)}</div></header>
<nav class="sections">${nav}</nav>

<section id="overview"><h2>Overview</h2>
<p class="muted lead">${summary.length} agents · ${scenarios.length} tasks${repeat > 1 ? ` · ${repeat} runs each` : ''} · suite ${esc(config.suite)}. Every agent got the same tasks, the same instructions and the same hidden tests.</p>
${tiles}</section>

${demos}

<section id="performance"><h2>Performance</h2>
${performance}
${summaryTable}</section>

<section id="cost"><h2>Cost and tokens</h2>${costSection}</section>

<section id="time"><h2>Time</h2>${timeSection}</section>

<section id="tasks"><h2>Results by task</h2>${matrix}</section>

<section id="runs"><h2>Every run</h2>
<div class="table-wrap"><table><thead><tr><th>Agent</th><th>Model</th><th>Effort</th><th>Task</th><th>Run</th><th>Result</th><th>Hidden tests</th><th>Time</th><th>Input tokens</th><th>Output tokens</th><th>Cost</th><th>Web lookup</th><th></th></tr></thead><tbody>${runRows}</tbody></table></div>
${details}</section>

<footer>Faultline Bench ${esc(report.version)}. Runs locally: no account, no telemetry, nothing uploaded. Raw data: <a href="results.json">results.json</a></footer>
</main></body></html>`;
}

module.exports = { buildHtml, renderMedia };
