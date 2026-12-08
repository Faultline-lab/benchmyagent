'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { start } = require('../src/app/server');
const { killTree } = require('../src/util');
const { loadScenarios } = require('../src/scenarios');

const SCENARIO = loadScenarios()[0];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let root;
let dataDir;
let publicDir;
let cliPath;
let server;
let symlinkPath = null;
let originalPath;
const runPids = new Set();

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
const event = (fields) => Object.assign({ t: new Date().toISOString() }, fields);
const write = (fields) => fs.appendFileSync(eventsFile, JSON.stringify(event(fields)) + '\\n');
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
} else if (control.mode === 'graceful') {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(function(){}, 1000)'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(out, 'pids.json'), JSON.stringify({ child: process.pid, grandchild: grandchild.pid }));
  process.on('SIGTERM', () => {
    fs.writeFileSync(path.join(out, 'cleanup.txt'), 'term');
    try { grandchild.kill('SIGTERM'); } catch {}
    setTimeout(() => process.exit(0), 50);
  });
  setInterval(() => {}, 1000);
} else if (control.mode === 'tree') {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(function(){}, 1000)'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(out, 'pids.json'), JSON.stringify({ child: process.pid, grandchild: grandchild.pid }));
  setInterval(() => {}, 1000);
} else if (control.mode === 'finish') {
  write({ type: 'run-end', runId: path.basename(out) });
  setInterval(() => {}, 1000);
} else if (control.mode === 'torn') {
  const fields = { type: 'attempt-end', agent: agents[0], scenario: scenarios[0], rep: 1, passed: true, category: 'pass', costUsd: 0.02, model: 'caf\\u00e9-1', effort: 'high', finished: 1, total };
  const buf = Buffer.from(JSON.stringify(event(fields)) + '\\n');
  const cut = buf.indexOf(Buffer.from([0xc3, 0xa9])) + 1;
  fs.appendFileSync(eventsFile, buf.subarray(0, cut));
  setTimeout(() => {
    fs.appendFileSync(eventsFile, buf.subarray(cut));
    write({ type: 'run-end', runId: path.basename(out) });
    process.exit(0);
  }, control.tornDelayMs || 400);
} else {
  setTimeout(() => {
    let n = 0;
    const attempt = () => {
      const agent = agents[n % agents.length];
      const scenario = scenarios[Math.floor(n / agents.length) % scenarios.length];
      const rep = Math.floor(n / (agents.length * scenarios.length)) + 1;
      write({ type: 'attempt-start', agent, scenario, rep });
      write({ type: 'output', agent, scenario, rep, line: 'working' });
      const category = Array.isArray(control.categories) ? control.categories[n % control.categories.length] : control.category || 'pass';
      const model = Array.isArray(control.models) ? control.models[n % control.models.length] : control.model !== undefined ? control.model : 'fake-1';
      const effort = Array.isArray(control.efforts) ? control.efforts[n % control.efforts.length] : control.effort !== undefined ? control.effort : null;
      write({
        type: 'attempt-end',
        agent,
        scenario,
        rep,
        passed: category === 'pass' || category === 'passed',
        category,
        reason: '',
        durationMs: 10,
        tests: { passed: 1, total: 1 },
        costUsd: control.noCost ? undefined : control.costUsd != null ? control.costUsd : 0.01,
        model,
        effort,
        finished: n + 1,
        total
      });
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
  const headers = { 'Content-Type': 'application/json', 'X-Benchmyagent-Token': token };
  if (origin) headers.Origin = origin;
  return request(pathname, { method: 'POST', headers, body: JSON.stringify(value), base });
}

async function getJson(pathname) {
  const res = await request(pathname, { headers: { 'X-Benchmyagent-Token': server.token } });
  return { ...res, json: JSON.parse(res.body) };
}

function withToken(pathname) {
  return `${pathname}${pathname.includes('?') ? '&' : '?'}token=${encodeURIComponent(server.token)}`;
}

function collectSse(pathname, { headers = {}, count = 1, timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(server.url + withToken(pathname));
    let done = false;
    const req = http.get(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, headers, agent: false },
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

function openSse(pathname) {
  return new Promise((resolve, reject) => {
    const url = new URL(server.url + withToken(pathname));
    const req = http.get({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, headers: {}, agent: false }, (res) => {
      res.on('data', () => {});
      res.on('error', () => {});
      resolve({ req, res });
    });
    req.on('error', reject);
  });
}

async function waitFor(fn, label, timeoutMs = process.platform === 'win32' ? 30000 : 10000) {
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

// A done run can still have a live child for a moment on Windows, and
// POST /api/runs answers 409 "A run is still stopping" until it exits.
async function startRun(server, body) {
  const res = await waitFor(async () => {
    const attempt = await postJson('/api/runs', body, { token: server.token, base: server.url });
    return attempt.status === 409 ? null : attempt;
  }, 'POST /api/runs');
  if (res.status !== 201) {
    throw new Error(`POST /api/runs -> HTTP ${res.status}: ${res.body.slice(0, 300)}`);
  }
  return JSON.parse(res.body);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function trackPids(...pids) {
  for (const pid of pids) if (Number.isInteger(pid) && pid > 0) runPids.add(pid);
}

// A done run can still have a live child for a moment on Windows; the next
// POST /api/runs answers 409 "A run is still stopping" until it exits.
async function waitForDone(id, label) {
  const row = await waitFor(async () => {
    const detail = await getJson(`/api/runs/${id}`);
    return detail.json.status === 'done' ? detail.json : null;
  }, label);
  trackPids(row.pid);
  await waitFor(() => !row.pid || !alive(row.pid), `${label} child to exit`);
  return row;
}

// test/index.js runs each test file in its own process, so the temporary PATH set in
// before() cannot leak into another file's process.
before(async () => {
  root = fs.mkdtempSync(path.join(__dirname, '.tmp-app-server-'));
  dataDir = path.join(root, 'runs');
  publicDir = path.join(root, 'public');
  cliPath = path.join(root, 'fake-cli.js');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });
  fs.writeFileSync(cliPath, fakeCli());

  // A fake `claude` on PATH keeps agent detection deterministic and never runs a real AI CLI.
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(binDir, 'claude.cmd'), '@echo 1.2.3\r\n');
  } else {
    fs.writeFileSync(path.join(binDir, 'claude'), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
  }
  originalPath = process.env.PATH;
  const systemPath =
    process.platform === 'win32'
      ? [process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].filter(Boolean).join(path.delimiter)
      : '/usr/bin:/bin';
  process.env.PATH = [binDir, systemPath].filter(Boolean).join(path.delimiter);
  fs.writeFileSync(
    path.join(publicDir, 'index.html'),
    '<!doctype html><html><head><meta name="color-scheme" content="light dark"></head><body><script src="/app.js"></script></body></html>'
  );
  fs.writeFileSync(path.join(publicDir, 'app.js'), "console.log('app');\n");
  fs.writeFileSync(path.join(root, 'secret.txt'), 'TOP SECRET');

  const older = path.join(dataDir, 'older-run');
  fs.mkdirSync(older);
  fs.writeFileSync(
    path.join(older, 'results.json'),
    JSON.stringify({
      tool: 'benchmyagent',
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

  const runningRun = (id, extra) =>
    fs.writeFileSync(
      path.join(dataDir, id, 'run.json'),
      JSON.stringify({
        id,
        status: 'running',
        startedAt: '2024-03-01T00:00:00.000Z',
        finishedAt: null,
        name: null,
        agents: [{ id: 'claude', name: 'Claude Code', model: null, effort: null }],
        scenarios: [SCENARIO.id],
        repeat: 1,
        passed: 0,
        attempts: 0,
        finished: 0,
        total: 1,
        costUsd: null,
        errors: 0,
        ...extra,
      })
    );
  const liveServerRun = path.join(dataDir, 'alive-server-run');
  fs.mkdirSync(liveServerRun);
  runningRun('alive-server-run', { serverPid: process.pid });
  const deadServerRun = path.join(dataDir, 'dead-server-run');
  fs.mkdirSync(deadServerRun);
  runningRun('dead-server-run', { serverPid: 999999 });

  const writeReport = (id, report) => {
    const dir = path.join(dataDir, id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ runId: id, startedAt: '2024-04-01T00:00:00.000Z', finishedAt: '2024-04-01T00:01:00.000Z', ...report }));
  };
  writeReport('malformed-report', {
    config: { repeat: 1 },
    agents: [null, 42, { id: 7 }, { name: 'no id' }, 'claude', { id: 'codex', model: 5, effort: ['x'] }],
    scenarios: [null, { id: SCENARIO.id }, 7],
    attempts: [
      null,
      'bad',
      { agent: 'claude', passed: false, category: 'agent_error' },
      { agent: 'claude', passed: true, category: 'timeout', usage: { costUsd: 0.5 } },
      { agent: 'claude', passed: false, category: 'broken_code' },
      { agent: 'claude', passed: false, category: 'tests_failed' },
    ],
  });
  writeReport('same-model-report', {
    config: { repeat: 2 },
    agents: [{ id: 'claude', name: 'Claude Code', model: 'from-agent', effort: 'from-agent' }],
    scenarios: [{ id: SCENARIO.id }],
    attempts: [
      { agent: 'claude', scenario: SCENARIO.id, passed: true, model: 'model-a', effort: 'high', usage: { costUsd: 0.1 } },
      { agent: 'claude', scenario: SCENARIO.id, passed: true, model: 'model-a', effort: 'high', usage: { costUsd: 0.2 } },
    ],
  });
  writeReport('mixed-model-report', {
    config: { repeat: 2 },
    agents: [{ id: 'claude', name: 'Claude Code', model: 'from-agent', effort: 'from-agent' }],
    scenarios: [{ id: SCENARIO.id }],
    attempts: [
      { agent: 'claude', scenario: SCENARIO.id, passed: true, model: 'model-a', effort: 'high' },
      { agent: 'claude', scenario: SCENARIO.id, passed: false, model: 'model-b', effort: 'low' },
    ],
  });

  const dirty = path.join(dataDir, 'dirty-events');
  fs.mkdirSync(dirty);
  fs.writeFileSync(
    path.join(dirty, 'run.json'),
    JSON.stringify({
      id: 'dirty-events',
      status: 'done',
      startedAt: '2024-05-01T00:00:00.000Z',
      finishedAt: '2024-05-01T00:01:00.000Z',
      name: null,
      agents: [{ id: 'claude', name: 'Claude Code', model: null, effort: null }],
      scenarios: [SCENARIO.id],
      repeat: 1,
      passed: 1,
      attempts: 1,
      finished: 1,
      total: 1,
      costUsd: 0.01,
      errors: 0,
    })
  );
  fs.writeFileSync(
    path.join(dirty, 'events.ndjson'),
    [
      JSON.stringify({ t: '2024-05-01T00:00:00.000Z', type: 'run-start', agents: [{ id: 'claude' }], scenarios: [{ id: SCENARIO.id }], repeat: 1, total: 1 }),
      '',
      'not json at all',
      JSON.stringify({ t: '2024-05-01T00:00:01.000Z', type: 'attempt-end', agent: 'claude', scenario: SCENARIO.id, rep: 1, passed: true, category: 'pass', costUsd: 0.01, finished: 1, total: 1 }),
      JSON.stringify({ t: '2024-05-01T00:00:02.000Z', type: 'attempt-start', agent: 'claude', scenario: SCENARIO.id, rep: 1 }),
      JSON.stringify({ t: '2024-05-01T00:00:03.000Z', type: 'run-end' }),
    ].join('\n') + '\n'
  );

  server = await start({ port: 0, dir: dataDir, publicDir, cliPath, open: false });
});

after(async () => {
  if (server) await server.close();
  if (runPids.size) await waitFor(() => [...runPids].every((pid) => !alive(pid)), 'fake run children to exit');
  if (originalPath !== undefined) process.env.PATH = originalPath;
  if (root) {
    // A leftover gitignored temp folder must warn, never fail CI.
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.warn(`warning: could not remove temporary folder ${root}: ${err.message}`);
    }
  }
});

test('serves agents, scenarios and the app shell with CSP and no token', async () => {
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
    assert.equal(typeof a.installed, 'boolean');
    assert.ok(a.version === null || typeof a.version === 'string');
  }
  assert.equal(claude.installed, true);
  assert.equal(agents.json.find((a) => a.id === 'codex').installed, false);
  assert.equal(agents.json.find((a) => a.id === 'oracle').builtin, true);
  assert.equal(agents.json.find((a) => a.id === 'oracle').installed, true);

  // Versions arrive from the background probe; the cache picks them up without a blocking GET.
  await waitFor(async () => (await getJson('/api/agents')).json.find((a) => a.id === 'claude').version === '1.2.3', 'claude version');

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
  assert.match(index.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.ok(!index.body.includes('__TOKEN__'));
  assert.ok(!index.body.includes(server.token));
  assert.ok(!index.body.includes('benchmyagent-token'));

  const app = await request('/app.js');
  assert.equal(app.status, 200);
  assert.match(app.headers['content-type'], /javascript/);
});

test('serves a case-variant index.html safely on case-insensitive disks, or 404s', async () => {
  const res = await request('/INDEX.HTML');
  if (res.status === 200) {
    assert.ok(!res.body.includes('__TOKEN__'), 'case-variant index served the placeholder');
    assert.ok(!res.body.includes(server.token), 'case-variant index leaked the token');
    assert.match(res.body, /<script src="\/app\.js">/);
  } else {
    assert.equal(res.status, 404);
  }
});

test('destroys a static read stream when the client aborts and close() waits for it', async () => {
  const streamDir = path.join(root, 'abort-public');
  const streamRuns = path.join(root, 'abort-runs');
  fs.mkdirSync(streamDir, { recursive: true });
  fs.mkdirSync(streamRuns, { recursive: true });
  const bigFile = path.join(streamDir, 'big.bin');
  fs.writeFileSync(bigFile, Buffer.alloc(16 * 1024 * 1024, 0x61));

  const created = [];
  const createReadStream = fs.createReadStream;
  fs.createReadStream = function (file, ...rest) {
    const stream = createReadStream.call(this, file, ...rest);
    if (path.resolve(file) === path.resolve(bigFile)) created.push(stream);
    return stream;
  };
  const aborted = await start({ port: 0, dir: streamRuns, publicDir: streamDir, cliPath, open: false });
  try {
    await new Promise((resolve, reject) => {
      const req = http.get(new URL('/big.bin', aborted.url), (res) => {
        res.once('data', () => {
          req.destroy();
          resolve();
        });
        res.on('error', () => {});
      });
      req.on('error', () => {});
      setTimeout(() => {
        req.destroy();
        reject(new Error('static file never started streaming'));
      }, 5000).unref();
    });
    await aborted.close();
  } finally {
    fs.createReadStream = createReadStream;
  }

  assert.ok(created.length >= 1, 'the server never opened the static file');
  for (const stream of created) assert.equal(stream.closed, true, 'a static read stream stayed open after close()');

  // A held file makes the folder undeletable on Windows; prove it is free on every platform.
  fs.rmSync(streamDir, { recursive: true, force: false, maxRetries: 0 });
  assert.equal(fs.existsSync(streamDir), false);
  fs.mkdirSync(streamDir);
  fs.rmSync(streamDir, { recursive: true, force: true });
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

  // latin1 header bytes decode to 64 characters but 128 UTF-8 bytes; timingSafeEqual must not throw.
  const nonAscii = await postJson('/api/runs', {}, { token: '\u00e9'.repeat(64) });
  assert.equal(nonAscii.status, 403);
});

test('rejects an oversized body without waiting for the client to finish sending it', { timeout: 10000 }, async () => {
  const response = await new Promise((resolve, reject) => {
    const url = new URL(server.url + '/api/runs');
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Benchmyagent-Token': server.token,
          'Content-Length': 200000,
        },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          req.destroy();
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
        });
      }
    );
    req.on('error', reject);
    req.write('x'.repeat(70000)); // deliberately never call end()
    setTimeout(() => {
      req.destroy();
      reject(new Error('server waited for the whole request body'));
    }, 5000).unref();
  });
  assert.equal(response.status, 413);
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
    headers: { 'Content-Type': 'application/json', 'X-Benchmyagent-Token': server.token },
    body: '{not json',
  });
  assert.equal(invalid.status, 400);
});

test('starts a run, lists it, and replays then follows its SSE stream', async () => {
  writeControl({ startDelayMs: 200, endDelayMs: 200 });
  const { id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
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

  await waitForDone(id, 'run to finish');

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
  const { id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });

  const pidsFile = path.join(dataDir, id, 'pids.json');
  await waitFor(() => fs.existsSync(pidsFile), 'fake child pids');
  const pids = JSON.parse(fs.readFileSync(pidsFile, 'utf8'));
  trackPids(pids.child, pids.grandchild);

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

test('killTree falls back to child.kill when the tree killer fails', () => {
  let killed = 0;
  killTree({ pid: 2147483647, exitCode: null, kill: () => { killed++; } }, true);
  assert.equal(killed, 1);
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
  const html = await request('/api/runs/older-run/files/evil.html', { headers: { 'X-Benchmyagent-Token': server.token } });
  assert.equal(html.status, 200);
  assert.match(html.headers['content-security-policy'], /sandbox/);
  assert.equal(html.headers['x-content-type-options'], 'nosniff');
  assert.match(html.body, /<script>/);

  const traversal = await request('/api/runs/older-run/files/%2e%2e%2f%2e%2e%2fsecret.txt', { headers: { 'X-Benchmyagent-Token': server.token } });
  assert.equal(traversal.status, 403);

  if (symlinkPath) {
    const link = await request(symlinkPath, { headers: { 'X-Benchmyagent-Token': server.token } });
    assert.equal(link.status, 403);
  }

  const invalidId = await request('/api/runs/bad..id', { headers: { 'X-Benchmyagent-Token': server.token } });
  assert.equal(invalidId.status, 400);

  const missing = await request('/api/runs/nope-123', { headers: { 'X-Benchmyagent-Token': server.token } });
  assert.equal(missing.status, 404);

  const apiMissing = await request('/api/runs/nope-123/events', { headers: { 'X-Benchmyagent-Token': server.token } });
  assert.equal(apiMissing.status, 404);
});

test('rejects an agent that is known but not installed', async () => {
  const res = await postJson('/api/runs', { agents: ['codex'], scenarios: [SCENARIO.id], repeat: 1 });
  assert.equal(res.status, 400);
  assert.match(JSON.parse(res.body).error, /not installed/);
});

test('starts cost at null and counts agent/environment errors', async () => {
  writeControl({ startDelayMs: 50, endDelayMs: 50, noCost: true, category: 'agent_error' });
  const { id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });

  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, id, 'run.json'), 'utf8'));
  assert.equal(stored.serverPid, process.pid);
  assert.ok(Number.isInteger(stored.pid) && stored.pid > 0);
  trackPids(stored.pid);

  const early = (await getJson('/api/runs')).json.find((r) => r.id === id);
  assert.equal(early.costUsd, null);

  await waitForDone(id, 'no-cost run to finish');
  const row = (await getJson('/api/runs')).json.find((r) => r.id === id);
  assert.equal(row.costUsd, null);
  assert.equal(row.errors, 1);
  assert.equal(row.passed, 0);
});

test('takes agent model and effort from attempt-end events, null when attempts differ', async () => {
  writeControl({ startDelayMs: 0, endDelayMs: 0, models: ['model-a'], efforts: ['high'] });
  let { id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
  await waitForDone(id, 'same-model run');
  let row = (await getJson('/api/runs')).json.find((r) => r.id === id);
  assert.equal(row.agents[0].model, 'model-a');
  assert.equal(row.agents[0].effort, 'high');

  writeControl({ startDelayMs: 0, endDelayMs: 0, attemptGapMs: 20, models: ['model-a', 'model-b'], efforts: ['high', 'low'] });
  ({ id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 2 }));
  await waitForDone(id, 'mixed-model run');
  row = (await getJson('/api/runs')).json.find((r) => r.id === id);
  assert.equal(row.agents[0].model, null);
  assert.equal(row.agents[0].effort, null);

  const listed = (await getJson('/api/runs')).json;
  const same = listed.find((r) => r.id === 'same-model-report');
  assert.equal(same.agents[0].model, 'model-a');
  assert.equal(same.agents[0].effort, 'high');
  const mixed = listed.find((r) => r.id === 'mixed-model-report');
  assert.equal(mixed.agents[0].model, null);
  assert.equal(mixed.agents[0].effort, null);
});

test('tails events incrementally, keeping a torn UTF-8 line until it is complete', async () => {
  writeControl({ mode: 'torn', tornDelayMs: 600 });
  const { id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
  await waitFor(async () => {
    const detail = await getJson(`/api/runs/${id}`);
    const events = detail.json && Array.isArray(detail.json.events) ? detail.json.events : null;
    if (detail.status !== 200 || !events) {
      throw new Error(`GET /api/runs/${id} -> HTTP ${detail.status}: ${detail.body.slice(0, 300)}`);
    }
    if (events.some((e) => e.type === 'run-start')) return true;
    throw new Error(`GET /api/runs/${id} -> HTTP 200 without run-start; event types: ${events.map((e) => e.type).join(',') || 'none'}`);
  }, 'run-start event');

  await delay(200);
  let detail = await getJson(`/api/runs/${id}`);
  assert.equal(detail.json.attempts, 0, 'a torn line must not be applied');

  await waitForDone(id, 'torn run to finish');
  detail = await getJson(`/api/runs/${id}`);
  assert.equal(detail.json.attempts, 1);
  assert.equal(detail.json.agents[0].model, 'café-1');
  assert.equal(detail.json.costUsd, 0.02);
});

test('keeps SSE Last-Event-ID correct across blank and malformed lines', async () => {
  const all = await collectSse('/api/runs/dirty-events/events', { count: 5 });
  assert.equal(all.timedOut, false);
  assert.deepEqual(
    all.events.map((e) => e.id),
    [0, 2, 3, 4, 5]
  );
  assert.equal(all.events[1].event, null);

  const resumed = await collectSse('/api/runs/dirty-events/events', { count: 3, headers: { 'Last-Event-ID': '2' } });
  assert.equal(resumed.timedOut, false);
  assert.deepEqual(
    resumed.events.map((e) => e.id),
    [3, 4, 5]
  );
});

test('caps concurrent event streams at 64', async () => {
  const opened = [];
  try {
    for (let i = 0; i < 64; i++) opened.push(await openSse('/api/runs/older-run/events'));
    const overflow = await new Promise((resolve, reject) => {
      const url = new URL(server.url + withToken('/api/runs/older-run/events'));
      const req = http.get({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, agent: false }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      setTimeout(() => {
        req.destroy();
        resolve(-1); // an uncapped SSE stream never ends
      }, 2000).unref();
    });
    assert.equal(overflow, 503);
  } finally {
    for (const { req } of opened) req.destroy();
  }
});

test('stops polling the events file once a run is finished', async () => {
  const eventsFile = path.join(dataDir, 'dirty-events', 'events.ndjson');
  const openSync = fs.openSync;
  let reads = 0;
  fs.openSync = function (file, ...rest) {
    if (file === eventsFile) reads++;
    return openSync.call(this, file, ...rest);
  };
  try {
    const stream = await collectSse('/api/runs/dirty-events/events', { count: 5 });
    assert.equal(stream.timedOut, false);
    const afterFirstRead = reads;
    await delay(500);
    assert.equal(reads, afterFirstRead, 'a finished run kept polling its events file');
  } finally {
    fs.openSync = openSync;
  }
});

test('lists runs the CLI creates after the server has started', async () => {
  const lateDir = path.join(dataDir, 'late-report');
  fs.mkdirSync(lateDir);
  fs.writeFileSync(
    path.join(lateDir, 'results.json'),
    JSON.stringify({
      runId: 'late-report',
      startedAt: '2024-06-01T00:00:00.000Z',
      finishedAt: '2024-06-01T00:01:00.000Z',
      config: { repeat: 1 },
      agents: [{ id: 'claude', name: 'Claude Code' }],
      scenarios: [{ id: SCENARIO.id }],
      attempts: [{ agent: 'claude', scenario: SCENARIO.id, passed: true, category: 'passed' }],
    })
  );

  const liveDir = path.join(dataDir, 'late-live');
  fs.mkdirSync(liveDir);
  fs.writeFileSync(
    path.join(liveDir, 'events.ndjson'),
    [
      JSON.stringify({ t: '2024-06-02T00:00:00.000Z', type: 'run-start', agents: [{ id: 'claude', name: 'Claude Code' }], scenarios: [{ id: SCENARIO.id }], repeat: 1, total: 1 }),
      JSON.stringify({ t: '2024-06-02T00:00:01.000Z', type: 'attempt-end', agent: 'claude', scenario: SCENARIO.id, rep: 1, passed: true, category: 'passed', costUsd: 0.03, model: 'late-model', finished: 1, total: 1 }),
      JSON.stringify({ t: '2024-06-02T00:00:02.000Z', type: 'run-end' }),
    ].join('\n') + '\n'
  );

  const listed = (await getJson('/api/runs')).json;
  const report = listed.find((r) => r.id === 'late-report');
  assert.ok(report);
  assert.equal(report.status, 'done');
  assert.equal(report.costUsd, null);

  const live = listed.find((r) => r.id === 'late-live');
  assert.ok(live);
  assert.equal(live.status, 'done');
  assert.equal(live.agents[0].model, 'late-model');
  assert.equal(live.costUsd, 0.03);

  const detail = await getJson('/api/runs/late-live');
  assert.equal(detail.status, 200);
  assert.equal(detail.json.status, 'done');
});

test('only marks a running run stopped at startup when its server process is gone', async () => {
  const listed = (await getJson('/api/runs')).json;
  const alive = listed.find((r) => r.id === 'alive-server-run');
  const dead = listed.find((r) => r.id === 'dead-server-run');
  assert.ok(alive);
  assert.ok(dead);
  assert.equal(alive.status, 'running');
  assert.equal(dead.status, 'stopped');
});

test('a late run-end does not turn a stopping run back into done', async () => {
  writeControl({ mode: 'stay' });
  const { id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
  await waitFor(async () => (await getJson(`/api/runs/${id}`)).json.status === 'running', 'run to start');

  const stopped = await postJson(`/api/runs/${id}/stop`, {});
  assert.equal(stopped.status, 200);
  fs.appendFileSync(path.join(dataDir, id, 'events.ndjson'), JSON.stringify({ type: 'run-end' }) + '\n');

  let detail = await getJson(`/api/runs/${id}`);
  assert.equal(detail.json.status, 'stopped');
  await delay(300);
  detail = await getJson(`/api/runs/${id}`);
  assert.equal(detail.json.status, 'stopped');
  trackPids(detail.json.pid);
  await waitFor(() => !detail.json.pid || !alive(detail.json.pid), 'stopped run child to exit');
});

test(
  'stop sends SIGTERM first on POSIX so the CLI cleanup handler runs',
  { skip: process.platform === 'win32' ? 'Windows has no POSIX signal groups; taskkill /T /F covers the tree' : false },
  async () => {
    writeControl({ mode: 'graceful' });
    const { id } = await startRun(server, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
    const pidsFile = path.join(dataDir, id, 'pids.json');
    await waitFor(() => fs.existsSync(pidsFile), 'graceful child pids');
    const pids = JSON.parse(fs.readFileSync(pidsFile, 'utf8'));
    trackPids(pids.child, pids.grandchild);

    const stopped = await postJson(`/api/runs/${id}/stop`, {});
    assert.equal(stopped.status, 200);
    await waitFor(() => fs.existsSync(path.join(dataDir, id, 'cleanup.txt')), 'SIGTERM cleanup handler');
    await waitFor(() => !alive(pids.child) && !alive(pids.grandchild), 'graceful process tree to die', 15000);
    const detail = await getJson(`/api/runs/${id}`);
    assert.equal(detail.json.status, 'stopped');
  }
);

test(
  'Ctrl+C exits promptly while an SSE connection is open',
  { skip: process.platform === 'win32' ? 'Windows cannot deliver SIGINT to a child process handler' : false },
  async () => {
    const appDir = path.join(root, 'sigint-app');
    const runDir = path.join(appDir, 'sse-run');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'run.json'),
      JSON.stringify({
        id: 'sse-run',
        status: 'done',
        startedAt: '2024-07-01T00:00:00.000Z',
        finishedAt: '2024-07-01T00:01:00.000Z',
        name: null,
        agents: [{ id: 'claude', name: 'Claude Code', model: null, effort: null }],
        scenarios: [SCENARIO.id],
        repeat: 1,
        passed: 1,
        attempts: 1,
        finished: 1,
        total: 1,
        costUsd: 0.01,
        errors: 0,
      })
    );
    fs.writeFileSync(
      path.join(runDir, 'events.ndjson'),
      JSON.stringify({ t: '2024-07-01T00:00:00.000Z', type: 'run-start', agents: [{ id: 'claude' }], scenarios: [{ id: SCENARIO.id }], repeat: 1, total: 1 }) + '\n'
    );

    const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'benchmyagent.js'), 'app', '--dir', appDir, '--no-open', '--port', '0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    let sseReq = null;
    try {
      const appUrl = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`app URL not printed: ${output}`)), 8000);
        child.stdout.on('data', (chunk) => {
          output += chunk.toString('utf8');
          const match = output.match(/App\s+(http:\/\/127\.0\.0\.1:\d+)/);
          if (match) {
            clearTimeout(timer);
            resolve(match[1]);
          }
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`app exited early (${code}): ${output}`));
        });
      });

      sseReq = http.get(new URL(`${appUrl}/api/runs/sse-run/events`), (res) => {
        res.on('data', () => {});
        res.on('error', () => {});
      });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SSE headers did not arrive')), 5000);
        sseReq.once('response', () => {
          clearTimeout(timer);
          resolve();
        });
        sseReq.once('error', reject);
      });

      const started = Date.now();
      child.kill('SIGINT');
      const code = await new Promise((resolve) => child.once('exit', resolve));
      assert.equal(code, 0);
      assert.ok(Date.now() - started < 5000, 'app did not exit promptly');
    } finally {
      if (sseReq) sseReq.destroy();
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
);

test('blocks Windows path tricks in static and run file routes', async () => {
  const tricks = [
    '/api/runs/older-run/files/..%5c..%5csecret.txt',
    '/api/runs/older-run/files/C:%5cWindows%5cwin.ini',
    '/api/runs/older-run/files/evil.html:secret',
    '/api/runs/older-run/files/evil.html.',
    '/api/runs/older-run/files/CON',
    '/api/runs/older-run/files/NUL',
    '/api/runs/older-run/files/COM1.txt',
    '/%2e%2e%2f%2e%2e%2fsecret.txt',
    '/..%5c..%5csecret.txt',
    '/C:%5cWindows%5cwin.ini',
    '/app.js:secret',
    '/app.js.',
    '/CON',
  ];
  for (const pathname of tricks) {
    const headers = pathname.startsWith('/api/') ? { 'X-Benchmyagent-Token': server.token } : {};
    const res = await request(pathname, { headers });
    assert.ok(res.status === 403 || res.status === 404, `${pathname} returned ${res.status}`);
    assert.ok(!res.body.includes('TOP SECRET'), `${pathname} leaked a file`);
  }
});

test('a malformed results.json does not crash startup and keeps the valid agents', async () => {
  const listed = await getJson('/api/runs');
  assert.equal(listed.status, 200);
  const row = listed.json.find((r) => r.id === 'malformed-report');
  assert.ok(row);
  assert.deepEqual(
    row.agents.map((a) => a.id),
    ['claude', 'codex']
  );
  assert.equal(row.agents[1].model, null);
  assert.equal(row.errors, 3);
  assert.ok(Math.abs(row.costUsd - 0.5) < 1e-9);
});

test('close() stops the active run and persists it as stopped', async () => {
  const closeDir = path.join(root, 'close-runs');
  fs.mkdirSync(closeDir, { recursive: true });
  fs.writeFileSync(path.join(closeDir, '.fake.json'), JSON.stringify({ mode: 'tree' }));
  const second = await start({ port: 0, dir: closeDir, publicDir, cliPath, open: false });
  const { id } = await startRun(second, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 });
  const pidsFile = path.join(closeDir, id, 'pids.json');
  await waitFor(() => fs.existsSync(pidsFile), 'close-test child pids');
  const pids = JSON.parse(fs.readFileSync(pidsFile, 'utf8'));
  trackPids(pids.child, pids.grandchild);

  await second.close();
  await waitFor(() => !alive(pids.child) && !alive(pids.grandchild), 'close to kill the process tree', 15000);

  const run = JSON.parse(fs.readFileSync(path.join(closeDir, id, 'run.json'), 'utf8'));
  assert.equal(run.status, 'stopped');
});

test('close() keeps a run done when its run-end already landed', async () => {
  const closeDir = path.join(root, 'done-close-runs');
  fs.mkdirSync(closeDir, { recursive: true });
  fs.writeFileSync(path.join(closeDir, '.fake.json'), JSON.stringify({ mode: 'finish' }));
  const third = await start({ port: 0, dir: closeDir, publicDir, cliPath, open: false });
  let id;
  try {
    ({ id } = await startRun(third, { agents: ['claude'], scenarios: [SCENARIO.id], repeat: 1 }));
    await waitFor(async () => {
      const detail = await request(`/api/runs/${id}`, { base: third.url, headers: { 'X-Benchmyagent-Token': third.token } });
      return JSON.parse(detail.body).status === 'done';
    }, 'run-end before close');
  } finally {
    await third.close();
  }
  const run = JSON.parse(fs.readFileSync(path.join(closeDir, id, 'run.json'), 'utf8'));
  trackPids(run.pid);
  await waitFor(() => !run.pid || !alive(run.pid), 'done close run child to exit');
  assert.equal(run.status, 'done');
});
