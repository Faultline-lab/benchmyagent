'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { c, fmtDuration, fmtTokens, fmtCost } = require('./util');
const { CATEGORY_LABEL } = require('./runner');
const { summarizeAll, summarizeAgent } = require('./metrics');
const dashboard = require('./dashboard');

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function toMetricsAttempts(results) {
  return results.map((r) => ({
    ...r,
    costUsd: r.costUsd ?? r.usage?.costUsd ?? null,
    inputTokens: r.inputTokens ?? r.usage?.inputTokens ?? null,
    outputTokens: r.outputTokens ?? r.usage?.outputTokens ?? null,
  }));
}

function summarize(results, agents, scenarios, repeat) {
  const byAgent = summarizeAll(toMetricsAttempts(results));
  const rows = agents.map((agent) => {
    const mine = results.filter((r) => r.agent === agent.id);
    const passed = mine.filter((r) => r.passed).length;
    const perScenario = scenarios.map((s) => {
      const reps = mine.filter((r) => r.scenario === s.id);
      const k = reps.filter((r) => r.passed).length;
      return { scenario: s.id, passed: k, runs: reps.length };
    });
    const withUsage = mine.filter((r) => r.usage.inputTokens || r.usage.outputTokens);
    const withCost = mine.filter((r) => r.usage.costUsd != null);
    const failures = {};
    for (const r of mine) if (!r.passed) failures[r.category] = (failures[r.category] || 0) + 1;
    return {
      agent: agent.id,
      name: agent.name,
      version: agent.version || null,
      attempts: mine.length,
      passed,
      solveRate: mine.length ? passed / mine.length : 0,
      testPassRate: mean(mine.map((r) => (r.tests.total ? r.tests.passed / r.tests.total : 0))),
      medianDurationMs: median(mine.map((r) => r.durationMs)),
      totalDurationMs: mine.reduce((a, r) => a + r.durationMs, 0),
      inputTokens: withUsage.length ? withUsage.reduce((a, r) => a + (r.usage.inputTokens || 0), 0) : null,
      outputTokens: withUsage.length ? withUsage.reduce((a, r) => a + (r.usage.outputTokens || 0), 0) : null,
      costUsd: withCost.length ? withCost.reduce((a, r) => a + r.usage.costUsd, 0) : null,
      // Reliability: share of scenarios where every repeat agreed (all pass or all fail).
      consistency: repeat > 1 ? mean(perScenario.map((p) => (p.passed === 0 || p.passed === p.runs ? 1 : 0))) : null,
      // pass^k: share of scenarios solved in EVERY repeat.
      passAllRate: mean(perScenario.map((p) => (p.runs && p.passed === p.runs ? 1 : 0))),
      webLookups: mine.filter((r) => r.webLookup && r.webLookup.detected).length,
      metrics: byAgent[agent.id] || summarizeAgent([]),
      perScenario,
      failures,
    };
  });
  rows.sort((a, b) => b.solveRate - a.solveRate || b.testPassRate - a.testPassRate || a.medianDurationMs - b.medianDurationMs);
  rows.forEach((r, i) => (r.rank = i + 1));
  return rows;
}

// ---------- console ----------
function pad(s, n, right = false) {
  const raw = String(s);
  // eslint-disable-next-line no-control-regex
  const visible = raw.replace(/\x1b\[[0-9;]*m/g, '').length;
  const fill = ' '.repeat(Math.max(0, n - visible));
  return right ? fill + raw : raw + fill;
}

function pct(x) {
  return `${Math.round(x * 100)}%`;
}

function printSummary(report) {
  const { summary, config } = report;
  console.log('');
  console.log(c.bold('  Results'));
  console.log('');
  const head = ['#', 'Agent', 'Solved', 'Tests', 'Median time', 'Tokens', 'Cost'];
  if (config.repeat > 1) head.push('Same result every run', 'Solved every run');
  const nameW = Math.max(6, ...summary.map((r) => r.name.length));
  const widths = config.repeat > 1 ? [3, nameW, 12, 7, 12, 9, 9, 21, 16] : [3, nameW, 12, 7, 12, 9, 9];
  console.log('  ' + head.map((h, i) => pad(c.dim(h), widths[i], i > 1)).join(' '));
  for (const r of summary) {
    const color = r.solveRate >= 0.8 ? c.green : r.solveRate >= 0.5 ? c.yellow : c.red;
    const cells = [
      String(r.rank),
      r.name,
      color(`${r.passed}/${r.attempts} ${pct(r.solveRate)}`),
      pct(r.testPassRate),
      fmtDuration(r.medianDurationMs),
      fmtTokens((r.inputTokens || 0) + (r.outputTokens || 0)),
      fmtCost(r.costUsd),
    ];
    if (config.repeat > 1) {
      const passHat = r.metrics?.passHatK?.[config.repeat] ?? r.passAllRate;
      cells.push(r.consistency == null ? '-' : pct(r.consistency));
      cells.push(passHat == null ? '-' : pct(passHat));
    }
    console.log('  ' + cells.map((v, i) => pad(v, widths[i], i > 1)).join(' '));
  }
  console.log('');
  console.log(c.dim('  Solved = all hidden tests pass. Tests = average share of hidden tests passed.'));
  console.log(c.dim('  Tokens and cost are shown only when the agent CLI reports them.'));
}

// ---------- log tail ----------
// Agent CLIs print machine output: Claude and agy one JSON object (result /
// response), Codex and OpenCode JSONL events (item.text / part.text). Readers
// want the final message, so pull it out and fall back to the raw tail.
function jsonOrNull(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function messageOf(ev) {
  if (!ev || typeof ev !== 'object') return '';
  if (typeof ev.result === 'string' && ev.result.trim()) return ev.result; // claude
  if (typeof ev.response === 'string' && ev.response.trim()) return ev.response; // agy
  const item = ev.item;
  if (item && item.type === 'agent_message' && typeof item.text === 'string' && item.text.trim()) return item.text; // codex
  const part = ev.part;
  if (part && part.type === 'text' && typeof part.text === 'string' && part.text.trim()) return part.text; // opencode
  return '';
}

function tail(s, max) {
  return s.length > max ? `… (${s.length - max} earlier characters omitted)\n` + s.slice(-max) : s;
}

// The agent's final message from raw CLI output, or the raw tail when nothing parses.
function logTailText(raw, max = 6000) {
  const full = String(raw == null ? '' : raw);
  const whole = jsonOrNull(full.trim());
  // JSONL: scan backwards so the last message (the final one) wins.
  const events = whole
    ? [whole]
    : full
        .split(/\r?\n/)
        .reverse()
        .map((l) => jsonOrNull(l.trim()))
        .filter(Boolean);
  for (const ev of events) {
    const msg = messageOf(ev);
    if (msg) return tail(msg, max);
  }
  return tail(full, max);
}

function buildHtml(report, outDir) {
  return dashboard.buildHtml(report, outDir, { logTailText });
}

function writeReports(report, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'results.json');
  const htmlPath = path.join(outDir, 'report.html');
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(htmlPath, buildHtml(report, outDir));
  return { jsonPath, htmlPath };
}

module.exports = { summarize, printSummary, writeReports, buildHtml, logTailText };
