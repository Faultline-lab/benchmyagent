'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const pkg = require('../package.json');
const { startPreview } = require('../src/app/preview');
const { start } = require('../src/app/server');

const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-preview-'));
const runsDir = path.join(tmp, 'runs');
const RUN = 'run-1';
const SLUG = 'agent__fun-arcade__r1';
const APP_PORT = 45678;
const CSP =
  "default-src 'self' 'unsafe-inline' data: blob:; connect-src 'none'; form-action 'none'; " +
  `frame-ancestors http://127.0.0.1:${APP_PORT} http://localhost:${APP_PORT}`;

let preview;
let symlinkMade = false;

function get(urlString, { method = 'GET', headers = {} } = {}) {
  const url = new URL(urlString);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname + url.search, method, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

const site = (file) => `${preview.origin}/${RUN}/attempts/${SLUG}/site/${file}`;
const reference = (file) => `${preview.origin}/${RUN}/reference/fun-arcade/site/${file}`;

before(async () => {
  const siteDir = path.join(runsDir, RUN, 'attempts', SLUG, 'site');
  fs.mkdirSync(path.join(siteDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(siteDir, 'index.html'), '<!doctype html><title>preview</title>\n');
  fs.writeFileSync(path.join(siteDir, 'assets', 'app.js'), 'window.ok = true;\n');
  fs.writeFileSync(path.join(siteDir, 'module.mjs'), 'export default 1;\n');
  fs.writeFileSync(path.join(siteDir, 'assets', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n');
  fs.writeFileSync(path.join(siteDir, 'assets', 'font.woff2'), Buffer.from('wOF2'));
  fs.writeFileSync(path.join(siteDir, 'photo.png'), Buffer.from('png'));
  // Inside the run but outside the site folder.
  fs.writeFileSync(path.join(runsDir, RUN, 'attempts', SLUG, 'secret.txt'), 'secret\n');

  const referenceDir = path.join(runsDir, RUN, 'reference', 'fun-arcade', 'site');
  fs.mkdirSync(referenceDir, { recursive: true });
  fs.writeFileSync(path.join(referenceDir, 'index.html'), '<!doctype html><title>reference</title>\n');

  const outside = path.join(tmp, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret\n');
  try {
    fs.symlinkSync(outside, path.join(siteDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    symlinkMade = true;
  } catch {
    symlinkMade = false;
  }

  preview = await startPreview({ dir: runsDir, appPort: APP_PORT });
});

after(async () => {
  if (preview) await preview.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('serves a site file with the exact security headers', async () => {
  const res = await get(site('index.html'));
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-security-policy'], CSP);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(res.body, /preview/);
});

test('serves the reference site from the same server', async () => {
  const res = await get(reference('index.html'));
  assert.equal(res.status, 200);
  assert.match(res.body, /reference/);
});

test('sends correct content types for scripts, modules, styles, images and fonts', async () => {
  const cases = {
    'assets/app.js': 'text/javascript; charset=utf-8',
    'module.mjs': 'text/javascript; charset=utf-8',
    'assets/icon.svg': 'image/svg+xml',
    'assets/font.woff2': 'font/woff2',
    'photo.png': 'image/png',
  };
  for (const [file, type] of Object.entries(cases)) {
    const res = await get(site(file));
    assert.equal(res.status, 200, file);
    assert.equal(res.headers['content-type'], type, file);
  }
});

test('answers HEAD with headers and no body', async () => {
  const res = await get(site('index.html'), { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(res.body, '');
  assert.ok(Number(res.headers['content-length']) > 0);
});

test('rejects path traversal with 404', async () => {
  for (const pathname of [
    `/${RUN}/attempts/${SLUG}/site/../secret.txt`,
    `/${RUN}/attempts/${SLUG}/site/%2e%2e/secret.txt`,
    `/${RUN}/attempts/${SLUG}/site/..%2fsecret.txt`,
  ]) {
    const res = await get(preview.origin + pathname);
    assert.equal(res.status, 404, pathname);
  }
});

test('rejects a path outside the site folder with 404', async () => {
  const paths = [
    `/${RUN}/attempts/${SLUG}/secret.txt`,
    `/${RUN}/attempts/${SLUG}/site`,
    `/${RUN}/reference/fun-arcade/secret.txt`,
    `/${RUN}/other/${SLUG}/site/index.html`,
    '/no-such-run/attempts/x/site/index.html',
  ];
  for (const pathname of paths) {
    const res = await get(preview.origin + pathname);
    assert.equal(res.status, 404, pathname);
  }
});

test('rejects a symlink that escapes the site folder with 404', (t) => {
  if (!symlinkMade) {
    t.skip('cannot create a symlink on this machine');
    return;
  }
  return get(site('linked/secret.txt')).then((res) => assert.equal(res.status, 404));
});

test('rejects methods other than GET and HEAD with 404', async () => {
  const res = await get(site('index.html'), { method: 'POST' });
  assert.equal(res.status, 404);
});

test('rejects a bad Host header with 403', async () => {
  const res = await get(site('index.html'), { headers: { Host: 'evil.example' } });
  assert.equal(res.status, 403);
});

test('/api/info returns previewOrigin only with the token, and the preview closes with the app', async () => {
  const app = await start({ port: 0, dir: runsDir, open: false });
  let origin;
  try {
    const denied = await get(`${app.url}/api/info`);
    assert.equal(denied.status, 403);

    const info = await get(`${app.url}/api/info`, { headers: { 'X-Benchmyagent-Token': app.token } });
    assert.equal(info.status, 200);
    const body = JSON.parse(info.body);
    assert.equal(body.version, pkg.version);
    assert.match(body.previewOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
    origin = body.previewOrigin;

    const page = await get(`${origin}/${RUN}/attempts/${SLUG}/site/index.html`);
    assert.equal(page.status, 200);
    assert.match(page.body, /preview/);
    assert.equal(page.headers['content-security-policy'], CSP.replaceAll(String(APP_PORT), new URL(app.url).port));
  } finally {
    await app.close();
  }
  await assert.rejects(get(`${origin}/${RUN}/attempts/${SLUG}/site/index.html`));
});
