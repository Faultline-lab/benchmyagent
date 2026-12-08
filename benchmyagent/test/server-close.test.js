'use strict';

// server.close() must not resolve before store.close() has waited for the run
// child to exit and persisted its final run.json; otherwise Windows callers can
// hit ENOTEMPTY while cleaning the run folder.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { start } = require('../src/app/server');
const { loadScenarios } = require('../src/scenarios');

const SCENARIO = loadScenarios()[0];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Stays alive until killed, like a long agent run. A SIGTERM handler that lags
// the exit keeps the child alive for a moment after the stop request.
const FAKE_CLI = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const value = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : null;
};
const out = value('--out');
const events = value('--events');
fs.appendFileSync(events, JSON.stringify({
  t: new Date().toISOString(),
  type: 'run-start',
  agents: [{ id: 'oracle', name: 'Fake' }],
  scenarios: [{ id: '${SCENARIO.id}', title: 'Fake' }],
  repeat: 1,
  total: 1
}) + '\\n');
fs.writeFileSync(path.join(out, 'child.pid'), String(process.pid));
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 750));
setInterval(() => {}, 1000);
`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};

const killExternal = (pid) => {
  if (!alive(pid)) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
};

async function waitFor(fn, label, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}${last && last.message ? `: ${last.message}` : ''}`);
}

function postJson(server, pathname, body) {
  const url = new URL(server.url + pathname);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Benchmyagent-Token': server.token },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

test('close() waits for the run child and its final run.json write', { timeout: 30000 }, async () => {
  const root = fs.mkdtempSync(path.join(__dirname, '.tmp-server-close-'));
  const cliPath = path.join(root, 'fake-cli.js');
  fs.writeFileSync(cliPath, FAKE_CLI);
  let server = null;
  let pid = null;

  try {
    server = await start({ port: 0, dir: path.join(root, 'runs'), cliPath, open: false });
    const created = await postJson(server, '/api/runs', { agents: ['oracle'], scenarios: [SCENARIO.id], repeat: 1 });
    assert.equal(created.status, 201, created.body);
    const { id } = JSON.parse(created.body);
    const runDir = path.join(root, 'runs', id);
    const pidFile = path.join(runDir, 'child.pid');
    const runFile = path.join(runDir, 'run.json');

    await waitFor(() => fs.existsSync(pidFile), 'the fake run child to start');
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(alive(pid), 'the fake run child should be running');

    await server.close();
    server = null;

    assert.equal(alive(pid), false, 'close() resolved while the run child was still alive');
    const before = { mtimeMs: fs.statSync(runFile).mtimeMs, text: fs.readFileSync(runFile, 'utf8') };
    await delay(500);
    const after = { mtimeMs: fs.statSync(runFile).mtimeMs, text: fs.readFileSync(runFile, 'utf8') };
    assert.deepEqual(after, before, 'run.json changed after close() resolved');
    assert.equal(JSON.parse(before.text).status, 'stopped');
  } finally {
    if (pid) killExternal(pid);
    if (server) await server.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
