'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { start, readBody } = require('../src/app/server');

const RUN_ID = 'fixture-run';
const PUBLIC_DIR = path.join(__dirname, '..', 'src', 'app', 'public');

let root;
let server;

function request(pathname, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(server.url + pathname);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method,
        headers,
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function openSse(pathname) {
  const url = new URL(server.url + pathname);
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, agent: false }, (res) => {
      res.on('data', () => {});
      res.on('error', () => {});
      resolve({
        status: res.statusCode,
        headers: res.headers,
        destroy() {
          req.destroy();
          res.destroy();
        },
      });
    });
    req.on('error', reject);
  });
}

const authHeaders = () => ({ 'X-Benchmyagent-Token': server.token });

before(async () => {
  root = fs.mkdtempSync(path.join(__dirname, '.tmp-server-security-'));
  const dataDir = path.join(root, 'runs');
  const runDir = path.join(dataDir, RUN_ID);
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(
    path.join(runDir, 'run.json'),
    JSON.stringify({
      id: RUN_ID,
      status: 'done',
      startedAt: '2024-01-01T00:00:00.000Z',
      finishedAt: '2024-01-01T00:01:00.000Z',
      name: null,
      agents: [{ id: 'claude', name: 'Claude Code', model: null, effort: null }],
      scenarios: ['demo'],
      repeat: 1,
      passed: 1,
      attempts: 1,
      finished: 1,
      total: 1,
      costUsd: 0.01,
      errors: 0,
    })
  );
  fs.writeFileSync(path.join(runDir, 'file.txt'), 'fixture file');
  fs.writeFileSync(
    path.join(runDir, 'events.ndjson'),
    JSON.stringify({ t: '2024-01-01T00:00:00.000Z', type: 'run-start', agents: [{ id: 'claude' }], scenarios: [{ id: 'demo' }], repeat: 1, total: 1 }) + '\n'
  );

  server = await start({ port: 0, dir: dataDir, publicDir: PUBLIC_DIR, open: false });
});

after(async () => {
  if (server) await server.close();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

test('never serves the access token in HTML or static assets', async () => {
  assert.equal(server.openUrl, `${server.url}/?token=${server.token}`);

  for (const pathname of ['/', '/index.html', '/INDEX.HTML', '/app.js', '/app.css']) {
    const res = await request(pathname);
    if (pathname === '/INDEX.HTML' && res.status === 404) continue; // case-sensitive filesystem
    assert.equal(res.status, 200, `${pathname} returned ${res.status}`);
    assert.equal(res.body.includes(server.token), false, `${pathname} leaked the token`);
    assert.equal(res.body.includes('__TOKEN__'), false, `${pathname} served the token placeholder`);
  }

  const denied = await request('/api/runs');
  assert.equal(denied.status, 403);
  assert.equal(denied.body.includes(server.token), false);
});

test('every /api route rejects requests without a valid token', async () => {
  const routes = [
    ['GET', '/api/agents'],
    ['HEAD', '/api/agents'],
    ['GET', '/api/scenarios'],
    ['GET', '/api/runs'],
    ['HEAD', '/api/runs'],
    ['GET', `/api/runs/${RUN_ID}`],
    ['GET', `/api/runs/${RUN_ID}/files/file.txt`],
    ['GET', `/api/runs/${RUN_ID}/events`],
    ['POST', '/api/runs'],
    ['POST', `/api/runs/${RUN_ID}/stop`],
    ['POST', `/api/runs/${RUN_ID}/name`],
    ['POST', `/api/runs/${RUN_ID}/notes`],
  ];
  for (const [method, pathname] of routes) {
    for (const headers of [{}, { 'X-Benchmyagent-Token': 'wrong-token' }]) {
      const res = await request(pathname, { method, headers, body: method === 'POST' ? '{}' : undefined });
      assert.ok(res.status === 401 || res.status === 403, `${method} ${pathname} returned ${res.status}`);
    }
  }
});

test('a query token is accepted only for SSE and run file links', async () => {
  const query = `?token=${encodeURIComponent(server.token)}`;
  for (const pathname of ['/api/agents', '/api/scenarios', '/api/runs', `/api/runs/${RUN_ID}`]) {
    const res = await request(pathname + query);
    assert.equal(res.status, 403, `${pathname} accepted a query token`);
  }

  const file = await request(`/api/runs/${RUN_ID}/files/file.txt${query}`);
  assert.equal(file.status, 200);
  assert.equal(file.body, 'fixture file');

  const sse = await openSse(`/api/runs/${RUN_ID}/events${query}`);
  try {
    assert.equal(sse.status, 200);
    assert.match(sse.headers['content-type'], /text\/event-stream/);
  } finally {
    sse.destroy();
  }
});

test('readBody does not answer an oversized request twice when its end arrives', () => {
  const req = new EventEmitter();
  req.destroy = () => {};
  const res = new EventEmitter();
  res.headersSent = false;
  res.writeHead = (status) => {
    if (res.headersSent) {
      const err = new Error('Cannot write headers after they are sent');
      err.code = 'ERR_HTTP_HEADERS_SENT';
      throw err;
    }
    res.statusCode = status;
    res.headersSent = true;
  };
  res.end = () => res.emit('finish');

  readBody(req, res, () => {
    throw new Error('the body handler must not run for an oversized body');
  });
  req.emit('data', Buffer.alloc(64 * 1024 + 1, 120));
  assert.equal(res.statusCode, 413);
  assert.doesNotThrow(() => req.emit('end'));
});

test('an oversized chunked POST answers 413 and leaves the server running', { timeout: 15000 }, async () => {
  const response = await new Promise((resolve, reject) => {
    const url = new URL(server.url + '/api/runs');
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    const chunk = 'x'.repeat(30000);
    req.write(chunk);
    req.write(chunk);
    req.write(chunk);
    req.end();
  });
  assert.equal(response.status, 413);

  const after = await request('/api/agents', { headers: authHeaders() });
  assert.equal(after.status, 200, 'the server stopped answering after the oversized body');
});
