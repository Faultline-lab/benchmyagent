'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream');

// Mirrors the capture allow-list in runner.js; a preview needs no other file types.
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const SEGMENT = /^[A-Za-z0-9_.-]+$/;
const inside = (root, target) => target === root || target.startsWith(root + path.sep);

/**
 * A second server for agent-built pages, so untrusted code never shares the app's origin.
 * It serves only <dir>/<runId>/attempts/<slug>/site/ and <dir>/<runId>/reference/<id>/site/.
 */
function startPreview({ dir, appPort }) {
  const root = path.resolve(dir);
  const csp =
    "default-src 'self' 'unsafe-inline' data: blob:; connect-src 'none'; form-action 'none'; " +
    `frame-ancestors http://127.0.0.1:${appPort} http://localhost:${appPort}`;
  const streams = new Set();
  let port = 0;

  const send = (res, status, body) => {
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  };

  function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 404, 'Not found');
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, 'Invalid Host header');

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    } catch {
      return send(res, 404, 'Not found');
    }
    const match = /^\/([^/]+)\/(attempts|reference)\/([^/]+)\/site\/(.+)$/.exec(pathname);
    if (!match) return send(res, 404, 'Not found');
    const [, runId, kind, name, relative] = match;
    if (!SEGMENT.test(runId) || runId === '.' || runId === '..') return send(res, 404, 'Not found');
    if (!SEGMENT.test(name) || name === '.' || name === '..') return send(res, 404, 'Not found');
    const parts = relative.split('/');
    for (const part of parts) {
      if (!SEGMENT.test(part) || part === '.' || part === '..') return send(res, 404, 'Not found');
    }

    let realRoot;
    let siteRoot;
    let real;
    try {
      realRoot = fs.realpathSync(root);
      siteRoot = fs.realpathSync(path.join(root, runId, kind, name, 'site'));
      real = fs.realpathSync(path.join(root, runId, kind, name, 'site', ...parts));
    } catch {
      return send(res, 404, 'Not found');
    }
    if (!inside(realRoot, siteRoot) || !inside(siteRoot, real)) return send(res, 404, 'Not found');
    let stat;
    try {
      stat = fs.statSync(real);
    } catch {
      return send(res, 404, 'Not found');
    }
    if (!stat.isFile()) return send(res, 404, 'Not found');

    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(real).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();
    // pipeline destroys the read stream when the response closes mid-transfer, so an
    // aborted download cannot leave a file handle open and lock the run folder on Windows.
    const stream = fs.createReadStream(real);
    streams.add(stream);
    stream.on('close', () => streams.delete(stream));
    pipeline(stream, res, () => {});
  }

  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch {
      if (!res.headersSent) send(res, 404, 'Not found');
      else res.destroy();
    }
  });

  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      port = server.address().port;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        port,
        async close() {
          const closed = new Promise((done) => {
            server.close(() => done());
            if (server.closeAllConnections) server.closeAllConnections();
          });
          await closed;
          await Promise.all(
            [...streams].map(
              (stream) =>
                new Promise((done) => {
                  stream.once('close', done);
                  stream.destroy();
                })
            )
          );
        },
      });
    });
  });
}

module.exports = { startPreview };
