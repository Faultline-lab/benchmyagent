'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { start } = require('../src/app/server');

let root;
let server;

function request(pathname, options = {}) {
  const url = new URL(server.url + pathname);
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
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
        });
      }
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function postJson(pathname, value) {
  return request(pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Benchmyagent-Token': server.token },
    body: JSON.stringify(value),
  });
}

async function getJson(pathname) {
  const res = await request(pathname, { headers: { 'X-Benchmyagent-Token': server.token } });
  return { ...res, json: JSON.parse(res.body) };
}

before(async () => {
  root = fs.mkdtempSync(path.join(__dirname, '.tmp-preview-frame-'));
  fs.mkdirSync(path.join(root, 'fun-run'));
  fs.writeFileSync(
    path.join(root, 'fun-run', 'run.json'),
    JSON.stringify({
      id: 'fun-run',
      status: 'done',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:01:00.000Z',
      name: null,
      agents: [{ id: 'fake', name: 'Fake', model: null, effort: null }],
      scenarios: ['fun-fps'],
      repeat: 1,
      passed: 1,
      attempts: 1,
      finished: 1,
      total: 1,
      costUsd: 0,
      errors: 0,
    })
  );
  server = await start({ port: 0, dir: root, open: false });
});

after(async () => {
  if (server) await server.close();
  if (root) {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.warn(`warning: could not remove temporary folder ${root}: ${err.message}`);
    }
  }
});

test('app CSP allows frames only from this instance preview origin', async () => {
  const info = await getJson('/api/info');
  const previewOrigin = info.json.previewOrigin;
  assert.match(previewOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const port = new URL(previewOrigin).port;

  const page = await request('/');
  assert.equal(page.status, 200);
  const csp = page.headers['content-security-policy'];
  const directives = csp
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
  assert.deepEqual(
    directives.filter((d) => d.startsWith('frame-src')),
    [`frame-src http://127.0.0.1:${port} http://localhost:${port}`]
  );
  assert.ok(directives.includes("default-src 'self'"));
  assert.ok(directives.includes("frame-ancestors 'none'"));
  assert.ok(!/unsafe-/.test(csp), 'CSP must not add unsafe sources');
  assert.ok(!/(^|[;\s])\*([;/\s]|$)/.test(csp), 'CSP must not add a wildcard source');
});

test('accepts and persists a rating-only note for a fun scenario of a custom agent', async () => {
  const draft = { agent: 'fake', scenario: 'fun-fps', rep: 1, rating: 4 };
  let res = await postJson('/api/runs/fun-run/notes', draft); // no comment key at all
  assert.equal(res.status, 200, res.body);

  res = await postJson('/api/runs/fun-run/notes', { ...draft, rating: 2, comment: '' });
  assert.equal(res.status, 200, res.body);

  const detail = await getJson('/api/runs/fun-run');
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.json.notes, [{ agent: 'fake', scenario: 'fun-fps', rep: 1, rating: 2, comment: '' }]);

  for (const bad of [
    { ...draft, agent: 'other' },
    { ...draft, scenario: 'fun-nope' },
    { ...draft, rep: 2 },
    { ...draft, rating: 6 },
    { ...draft, rating: 'sideways' },
  ]) {
    res = await postJson('/api/runs/fun-run/notes', bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
});
