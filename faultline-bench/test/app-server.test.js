'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { start } = require('../src/app/server');
const { loadScenarios } = require('../src/scenarios');

const SCENARIO = loadScenarios()[0];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let root;
let dataDir;
let publicDir;
let cliPath;
let server;
let symlinkPath = null;

function fakeCli() {
  return `'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const value = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : null;
};
const eventsFile = value('--events');
const out = value('--out');
let control = {};
try {
  control = JSON.parse(fs.readFileSync(path.join(path.dirname(out), '.fake.json'), 'utf8'));
} catch {}
const write = (event) => fs.appendFileSync(eventsFile, JSON.stringify(Object.assign({ t: new Date().toISOString() }, event)) + '\\n');
const agents = (value('--agents') || 'oracle').split(',');
const scenarios = (value('--scenarios') || 'demo').split(',');
const repeat = Number(value('--repeat') || 1);
const total = agents.length * scenarios.length * repeat;
write({
  type: 'run-start',
  runId: path.basename(out),
  agents: agents.map((id) => ({ id, name: 'Fake ' + id })),
  scenarios: scenarios.map((id) => ({ id, title: 'Fake ' + id })),
  repeat,
  total
});

if (control.mode === 'stay') {
  setInterval(() => {}, 1000);
} else if (control.mode === 'tree') {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(function(){}, 1000)'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(out, 'pids.json'), JSON.stringify({ child: process.pid, grandchild: grandchild.pid }));
  setInterval(() => {}, 1000);
} else {
  setTimeout(() => {
    let n = 0;
    const attempt = () => {
      const agent = agents[n % agents.length];
      const scenario = scenarios[Math.floor(n / agents.length) % scenarios.length];
      const rep = Math.floor(n / (agents.length * scenarios.length)) + 1;
      write({ type: 'attempt-start', agent, scenario, rep });
      write({ type: 'output', agent, scenario, rep, line: 'working' });
      write({ type: 'attempt-end', agent, scenario, rep, passed: true, category: 'pass', reason: '', durationMs: 10, tests: { passed: 1, total: 1 }, costUsd: 0.01, model: 'fake-1', effort: null, finished: n + 1, total });
      n += 1;
      if (n < total) setTimeout(attempt, control.attemptGapMs || 0);
      else setTimeout(() => { write({ type: 'run-end', runId: path.basename(out) }); process.exit(0); }, control.endDelayMs || 0);
    };
    attempt();
  }, control.startDelayMs || 0);
}
`;
}

function writeControl(control) {
  fs.writeFileSync(path.join(dataDir, '.fake.json'), JSON.stringify(control));
}

function request(pathname, options = {}) {
  const url = new URL((options.base || server.url) + pathname);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: options.method || 'GET',
        headers: options.headers || {},
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, body: body.toString('utf8') });
        });
      }
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function postJson(pathname, value, { token = server.token, origin, base } = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-Faultline-Token': token };
  if (origin) headers.Origin = origin;
  return request(pathname, { method: 'POST', headers, body: JSON.stringify(value), base });
}

async function getJson(pathname) {
  const res = await request(pathname);
  return { ...res, json: JSON.parse(res.body) };
}

function collectSse(pathname, { headers = {}, count = 1, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(server.url + pathname);
    let done = false;
    const req = http.get(
      { hostname: url.hostname, port: url.port, path: url.pathname, headers, agent: false },
      (res) => {
        const events = [];
        let buffer = '';
        const finish = (timedOut) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          req.destroy();
          resolve({ status: res.statusCode, headers: res.headers, events, timedOut });
        };
        const timer = setTimeout(() => finish(true), timeoutMs);
        res.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          let at;
          while ((at = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, at);
            buffer = buffer.slice(at + 2);
            let id = null;
            let data = null;
            for (const line of block.split('\n')) {
              if (line.startsWith('id: ')) id = Number(line.slice(4));
              else if (line.startsWith('data: ')) data = line.slice(6);
            }
            if (data != null) {
              let event = null;
              try {
                event = JSON.parse(data);
              } catch {
                /* recorded as null so a broken line fails the assertion */
              }
              events.push({ id, event });
            }
          }
          if (events.length >= count) finish(false);
        });
        res.on('error', () => {});
      }
    );
    req.on('error', reject);
  });
}

async function waitFor(fn, label, timeoutMs = 10000) {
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

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

before(async () => {
  root = fs.mkdtempSync(path.join(__dirname, '.tmp-app-server-'));
  dataDir = path.join(root, 'runs');
  publicDir = path.join(root, 'public');
  cliPath = path.join(root, 'fake-cli.js');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(cliPath, fakeCli());
  fs.writeFileSync(
    path.join(publicDir, 'index.html'),
    '<!doctype html><html><head><meta name="faultline-token" content="__TOKEN__"></head><body><script src="/app.js"></script></body></html>'
  );
  fs.writeFileSync(path.join(publicDir, 'app.js'), "console.log('app');\n");
  fs.writeFileSync(path.join(root, 'secret.txt'), 'TOP SECRET');

  const older = path.join(dataDir, 'older-run');
  fs.mkdirSync(older);
  fs.writeFileSync(
    path.join(older, 'results.json'),
    JSON.stringify({
      tool: 'faultline-bench',
      version: '0.2.0',
      runId: 'older-run',
      startedAt: '2024-01-01T00:00:00.000Z',
      finishedAt: '2024-01-01T00:01:00.000Z',
      config: { repeat: 2 },
      agents: [{ id: 'claude', name: 'Claude Code', model: 'sonnet', effort: null }],
      scenarios: [{ id: SCENARIO.id, title: SCENARIO.title }],
      summary: [],
      attempts: [
        { agent: 'claude', scenario: SCENARIO.id, passed: true, usage: { costUsd: 0.1 } },
        { agent: 'claude', scenario: SCENARIO.id, passed: false, usage: { costUsd: 0.2 } },
      ],
    })
  );
  fs.writeFileSync(path.join(older, 'evil.html'), '<script>alert(1)</script>');
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP SECRET');
  try {
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(older, 'link.txt'));
    symlinkPath = '/api/runs/older-run/files/link.txt';
  } catch {
    // Windows without developer mode cannot create file symlinks; a directory
    // junction needs no special privilege and exercises the same realpath check.
    try {
      fs.symlinkSync(outsideDir, path.join(older, 'linkdir'), 'junction');
      symlinkPath = '/api/runs/older-run/files/linkdir/secret.txt';
    } catch {
      /* no symlink support: traversal is still covered */
    }
  }

  const stale = path.join(dataDir, 'stale-run');
  fs.mkdirSync(stale);
  fs.writeFileSync(
    path.join(stale, 'run.json'),
    JSON.stringify({
      id: 'stale-run',
      status: 'running',
      startedAt: '2024-02-01T00:00:00.000Z',
      finishedAt: null,
      name: null,
      agents: [{ id: 'claude', name: 'Claude Code', model: null, effort: null }],
      scenarios: [SCENARIO.id],
      repeat: 1,
      passed: 0,
      attempts: 0,
      finished: 0,
      total: 1,
      costUsd: 0,
    })
  );

  server = await start({ port: 0, dir: dataDir, publicDir, cliPath, open: false });
});

after(async () => {
  if (server) await server.close();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test('serves agents, scenarios and the app shell with CSP and an injected token', async () => {
  const agents = await getJson('/api/agents');
  assert.equal(agents.status, 200);
  assert.ok(Array.isArray(agents.json));
  const claude = agents.json.find((a) => a.id === 'claude');
  assert.ok(claude);
  for (const a of agents.json) {
    assert.equal(typeof a.id, 'string');
    assert.equal(typeof a.name, 'string');
    assert.equal(typeof a.builtin, 'boolean');
    assert.equal(typeof a.supportsEffort, 'boolean');
    assert.ok(a.version === null || typeof a.version === 'string');
  }
  assert.equal(agents.json.find((a) => a.id === 'oracle').builtin, true);

  const scenarios = await getJson('/api/scenarios');
  assert.equal(scenarios.status, 200);
  assert.ok(scenarios.json.some((s) => s.id === SCENARIO.id));
  for (const s of scenarios.json) {
    assert.equal(typeof s.title, 'string');
    assert.ok(Array.isArray(s.suites));
  }

  const index = await request('/');
  assert.equal(index.status, 200);
  assert.match(index.headers['content-security-policy'], /default-src 'self'/);
  assert.ok(!index.body.includes('__TOKEN__'));
  assert.ok(index.body.includes(`content="${server.token}"`));

  const app = await request('/app.js');
  assert.equal(app.status, 200);
  assert.match(app.headers['content-type'], /javascript/);
});

test('rejects a foreign Host, missing token, foreign Origin and oversized bodies', async () => {
  const host = await request('/api/agents', { headers: { Host: 'evil.example' } });
  assert.equal(host.status, 403);

  const noToken = await request('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noToken.status, 403);

  const wrongToken = await postJson('/api/runs', {}, { token: 'nope' });
  assert.equal(wrongToken.status, 403);

  const badOrigin = await postJson('/api/runs', {}, { origin: 'http://evil.example' });
  assert.equal(badOrigin.status, 403);

  const big = await postJson('/api/runs', { pad: 'x'.repeat(70000) });
  assert.equal(big.status, 413);

  const goodOrigin = await postJson('/api/runs', { agents: ['nope'] }, { origin: server.url });
  assert.equal(goodOrigin.status, 400);
});

test('validates agents, scenarios, repeat, models and efforts', async () => {
  const base = { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 };
  const cases = [
    { ...base, agents: ['not-an-agent'] },
    { ...base, scenarios: ['not-a-scenario'] },
    { ...base, repeat: 0 },
    { ...base, repeat: 21 },
    { ...base, repeat: 1.5 },
    { ...base, models: { claude: '-p' } },
    { ...base, models: { claude: '--dangerously-skip-permissions' } },
    { ...base, models: { nobody: 'sonnet' } },
    { ...base, efforts: { claude: 'ultra' } },
    { ...base, efforts: { nobody: 'high' } },
    { ...base, timeoutSec: 5 },
  ];
  for (const body of cases) {
    const res = await postJson('/api/runs', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(JSON.parse(res.body).error);
  }
  const invalid = await request('/api/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Faultline-Token': server.token },
    body: '{not json',
  });
  assert.equal(invalid.status, 400);
});

test('starts a run, lists it, and replays then follows its SSE stream', async () => {
  writeControl({ startDelayMs: 200, endDelayMs: 200 });
  const created = await postJson('/api/runs', { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
  assert.equal(created.status, 201);
  const { id } = JSON.parse(created.body);
  assert.match(id, /^[A-Za-z0-9_.-]+$/);
  assert.ok(!id.includes('..'));

  const listed = await getJson('/api/runs');
  const row = listed.json.find((r) => r.id === id);
  assert.ok(row);
  assert.equal(row.repeat, 1);
  assert.deepEqual(row.scenarios, [SCENARIO.id]);

  const stream = await collectSse(`/api/runs/${id}/events`, { count: 5 });
  assert.equal(stream.timedOut, false);
  assert.deepEqual(
    stream.events.map((e) => e.event.type),
    ['run-start', 'attempt-start', 'output', 'attempt-end', 'run-end']
  );
  assert.deepEqual(
    stream.events.map((e) => e.id),
    [0, 1, 2, 3, 4]
  );

  await waitFor(async () => {
    const detail = await getJson(`/api/runs/${id}`);
    return detail.json.status === 'done';
  }, 'run to finish');

  const replay = await collectSse(`/api/runs/${id}/events`, { count: 5 });
  assert.equal(replay.timedOut, false);
  assert.equal(replay.events.length, 5);
  assert.equal(replay.events[0].event.type, 'run-start');

  const resumed = await collectSse(`/api/runs/${id}/events`, { count: 2, headers: { 'Last-Event-ID': '2' } });
  assert.equal(resumed.timedOut, false);
  assert.deepEqual(
    resumed.events.map((e) => e.id),
    [3, 4]
  );

  const detail = await getJson(`/api/runs/${id}`);
  assert.equal(detail.json.status, 'done');
  assert.deepEqual(detail.json.events.map((e) => e.type), ['run-start', 'attempt-start', 'attempt-end', 'run-end']);
  assert.equal(detail.json.report, null);
});

test('returns 409 while a run is active and stop kills the whole child tree', async () => {
  writeControl({ mode: 'tree' });
  const created = await postJson('/api/runs', { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
  assert.equal(created.status, 201);
  const { id } = JSON.parse(created.body);

  const pidsFile = path.join(dataDir, id, 'pids.json');
  await waitFor(() => fs.existsSync(pidsFile), 'fake child pids');
  const pids = JSON.parse(fs.readFileSync(pidsFile, 'utf8'));

  const second = await postJson('/api/runs', { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
  assert.equal(second.status, 409);
  assert.ok(JSON.parse(second.body).error);

  const stopped = await postJson(`/api/runs/${id}/stop`, {});
  assert.equal(stopped.status, 200);
  assert.deepEqual(JSON.parse(stopped.body), { ok: true });

  await waitFor(() => !alive(pids.child) && !alive(pids.grandchild), 'process tree to die', 15000);
  const detail = await getJson(`/api/runs/${id}`);
  assert.equal(detail.json.status, 'stopped');
});

test('recovers history: stale running runs become stopped and results-only folders appear', async () => {
  const listed = await getJson('/api/runs');
  assert.equal(listed.status, 200);
  const stale = listed.json.find((r) => r.id === 'stale-run');
  assert.ok(stale);
  assert.equal(stale.status, 'stopped');

  const older = listed.json.find((r) => r.id === 'older-run');
  assert.ok(older);
  assert.equal(older.status, 'done');
  assert.equal(older.startedAt, '2024-01-01T00:00:00.000Z');
  assert.equal(older.finishedAt, '2024-01-01T00:01:00.000Z');
  assert.equal(older.passed, 1);
  assert.equal(older.attempts, 2);
  assert.equal(older.repeat, 2);
  assert.equal(older.agents[0].model, 'sonnet');
  assert.ok(Math.abs(older.costUsd - 0.3) < 1e-9);

  for (let i = 1; i < listed.json.length; i++) {
    assert.ok(String(listed.json[i - 1].startedAt || '') >= String(listed.json[i].startedAt || ''));
  }

  const detail = await getJson('/api/runs/older-run');
  assert.equal(detail.status, 200);
  assert.equal(detail.json.status, 'done');
  assert.equal(detail.json.name, null);
  assert.deepEqual(detail.json.events, []);
  assert.deepEqual(detail.json.notes, []);
  assert.equal(detail.json.report.runId, 'older-run');
});

test('stores notes and run names with the same token and validation rules', async () => {
  const note = { agent: 'claude', scenario: SCENARIO.id, rep: 1, rating: 'up', comment: 'solid' };
  let res = await postJson('/api/runs/older-run/notes', note);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true });

  res = await postJson('/api/runs/older-run/notes', { ...note, rating: 'down', comment: 'changed' });
  assert.equal(res.status, 200);

  let detail = await getJson('/api/runs/older-run');
  assert.equal(detail.json.notes.length, 1);
  assert.equal(detail.json.notes[0].rating, 'down');
  assert.equal(detail.json.notes[0].comment, 'changed');

  for (const bad of [
    { ...note, comment: 'x'.repeat(2001) },
    { ...note, rating: 'sideways' },
    { ...note, agent: 'nope' },
    { ...note, scenario: 'nope' },
    { ...note, rep: 0 },
    { ...note, comment: 42 },
  ]) {
    res = await postJson('/api/runs/older-run/notes', bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }

  res = await postJson('/api/runs/older-run/name', { name: 'My comparison' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true });

  detail = await getJson('/api/runs/older-run');
  assert.equal(detail.json.name, 'My comparison');
  const listed = await getJson('/api/runs');
  assert.equal(listed.json.find((r) => r.id === 'older-run').name, 'My comparison');

  res = await postJson('/api/runs/older-run/name', { name: 'x'.repeat(121) });
  assert.equal(res.status, 400);

  res = await request('/api/runs/older-run/name', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'no token' }),
  });
  assert.equal(res.status, 403);

  res = await postJson('/api/runs/nope-123/notes', note);
  assert.equal(res.status, 404);
});

test('serves run files with a sandbox CSP and blocks traversal and symlink escape', async () => {
  const html = await request('/api/runs/older-run/files/evil.html');
  assert.equal(html.status, 200);
  assert.match(html.headers['content-security-policy'], /sandbox/);
  assert.equal(html.headers['x-content-type-options'], 'nosniff');
  assert.match(html.body, /<script>/);

  const traversal = await request('/api/runs/older-run/files/%2e%2e%2f%2e%2e%2fsecret.txt');
  assert.equal(traversal.status, 403);

  if (symlinkPath) {
    const link = await request(symlinkPath);
    assert.equal(link.status, 403);
  }

  const invalidId = await request('/api/runs/bad..id');
  assert.equal(invalidId.status, 400);

  const missing = await request('/api/runs/nope-123');
  assert.equal(missing.status, 404);

  const apiMissing = await request('/api/runs/nope-123/events');
  assert.equal(apiMissing.status, 404);
});

test('close() stops the active run and persists it as stopped', async () => {
  const closeDir = path.join(root, 'close-runs');
  fs.mkdirSync(closeDir, { recursive: true });
  fs.writeFileSync(path.join(closeDir, '.fake.json'), JSON.stringify({ mode: 'tree' }));
  const second = await start({ port: 0, dir: closeDir, publicDir, cliPath, open: false });
  const created = await postJson(
    '/api/runs',
    { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 },
    { token: second.token, base: second.url }
  );
  assert.equal(created.status, 201);
  const { id } = JSON.parse(created.body);
  const pidsFile = path.join(closeDir, id, 'pids.json');
  await waitFor(() => fs.existsSync(pidsFile), 'close-test child pids');
  const pids = JSON.parse(fs.readFileSync(pidsFile, 'utf8'));

  await second.close();
  await waitFor(() => !alive(pids.child) && !alive(pids.grandchild), 'close to kill the process tree', 15000);

  const run = JSON.parse(fs.readFileSync(path.join(closeDir, id, 'run.json'), 'utf8'));
  assert.equal(run.status, 'stopped');
});
