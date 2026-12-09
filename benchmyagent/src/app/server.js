'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream');
const crypto = require('node:crypto');
const { openInBrowser } = require('../util');
const { AGENTS, BUILTIN, detectAgents } = require('../agents');
const { loadScenarios } = require('../scenarios');
const { createStore, validRunId, EFFORT_LEVELS, readCompleteLines, lineOffset } = require('./runs');
const { startPreview } = require('./preview');

const VERSION = require('../../package.json').version;

const MAX_BODY = 64 * 1024;
const MAX_SSE_CLIENTS = 64;
const MAX_MODEL = 128;
const MAX_COMMENT = 2000;
const MAX_NAME = 120;
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+#-]*$/;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const contentType = (file) => TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

const fail = (res, status, message) => sendJson(res, status, { error: message });

function readBody(req, res, onBody) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  req.on('data', (chunk) => {
    if (tooLarge) return;
    size += chunk.length;
    if (size > MAX_BODY) {
      tooLarge = true;
      chunks.length = 0;
      fail(res, 413, 'Request body is larger than 64 KB');
      // Do not drain a body that may never end; close once the 413 is flushed.
      res.once('finish', () => req.destroy());
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (tooLarge) return;
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      return fail(res, 400, 'Invalid JSON');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(res, 400, 'Expected a JSON object');
    try {
      onBody(body);
    } catch {
      if (!res.headersSent) fail(res, 500, 'Internal server error');
      else res.destroy();
    }
  });
  req.on('error', () => {});
}

function inside(root, target) {
  return target === root || target.startsWith(root + path.sep);
}

const WIN_DEVICE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;

// Windows folds these into another file or a device; refuse them before realpath sees them.
function unsafeRelative(relative) {
  if (!relative || relative.includes('\0')) return true;
  if (process.platform !== 'win32') return false;
  if (relative.includes('\\') || relative.includes(':')) return true;
  for (const part of relative.split('/')) {
    if (!part || /[. ]$/.test(part) || WIN_DEVICE.test(part.replace(/\..*$/, '').toUpperCase())) return true;
  }
  return false;
}

async function start(options = {}) {
  const dir = path.resolve(options.dir || path.join(process.cwd(), 'benchmyagent-runs'));
  const publicDir = path.resolve(options.publicDir || path.join(__dirname, 'public'));
  const cliPath = path.resolve(options.cliPath || path.join(__dirname, '..', '..', 'bin', 'benchmyagent.js'));
  const requestedPort = options.port == null ? 0 : Number(options.port);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) throw new Error('Invalid port');
  const token = crypto.randomBytes(32).toString('hex');
  const store = createStore({ dir, cliPath });
  const clients = new Set();
  const streams = new Set();
  let port = 0;
  let previewOrigin = null;

  const agentIds = new Set([...AGENTS, ...BUILTIN].map((a) => a.id));
  const scenarioIds = new Set(loadScenarios().map((s) => s.id));

  const agentRow = (a) => ({
    id: a.id,
    name: a.name,
    version: typeof a.version === 'string' ? a.version : null,
    builtin: a.builtin === true,
    supportsEffort: a.effortFlag === true,
    installed: a.installed !== false,
  });
  let agentCache = null;
  let agentTimer = null;
  function detectNow() {
    const detection = detectAgents();
    const cache = { rows: detection.agents.map(agentRow), probing: true, at: Date.now() };
    detection.versionReady.then(
      () => {
        cache.rows = detection.agents.map(agentRow);
        cache.probing = false;
      },
      () => {
        cache.probing = false;
      }
    );
    return cache;
  }
  // Never make a request wait for a version probe: serve the cache, refresh in the background.
  function agentRows() {
    if (!agentCache || (!agentCache.probing && Date.now() - agentCache.at > 60000)) agentCache = detectNow();
    if (!agentTimer) {
      agentTimer = setInterval(() => {
        agentCache = detectNow();
      }, 60000);
      if (agentTimer.unref) agentTimer.unref();
    }
    return [...agentCache.rows, ...BUILTIN.map(agentRow)];
  }
  function installedAgent(id) {
    const row = agentRows().find((a) => a.id === id);
    return !!row && row.installed;
  }

  const sameOrigin = (origin) => origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;

  function authorized(req, res, queryToken = null) {
    const origin = req.headers.origin;
    if (origin !== undefined && !sameOrigin(origin)) {
      fail(res, 403, 'Cross-origin request rejected');
      return false;
    }
    const header = req.headers['x-benchmyagent-token'];
    const given = typeof header === 'string' ? header : typeof queryToken === 'string' ? queryToken : null;
    const a = given === null ? null : Buffer.from(given);
    const b = Buffer.from(token);
    const ok = !!a && a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!ok) {
      fail(res, 403, 'Missing or invalid X-Benchmyagent-Token');
      return false;
    }
    return true;
  }

  const hostOk = (host) => {
    const value = String(host || '').toLowerCase();
    return value === `127.0.0.1:${port}` || value === `localhost:${port}`;
  };

  function validateRun(body) {
    if (!Array.isArray(body.agents) || !body.agents.length) return { error: 'agents must be a non-empty array' };
    for (const id of body.agents) {
      if (typeof id !== 'string' || !agentIds.has(id)) return { error: `Unknown agent "${id}"` };
      if (!installedAgent(id)) return { error: `Agent "${id}" is not installed` };
    }
    if (!Array.isArray(body.scenarios) || !body.scenarios.length) return { error: 'scenarios must be a non-empty array' };
    for (const id of body.scenarios) {
      if (typeof id !== 'string' || !scenarioIds.has(id)) return { error: `Unknown scenario "${id}"` };
    }
    const repeat = body.repeat === undefined ? 1 : body.repeat;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) return { error: 'repeat must be a whole number from 1 to 20' };
    const models = {};
    if (body.models !== undefined) {
      if (!body.models || typeof body.models !== 'object' || Array.isArray(body.models)) return { error: 'models must be an object' };
      for (const [id, model] of Object.entries(body.models)) {
        if (!agentIds.has(id)) return { error: `Unknown agent "${id}" in models` };
        if (typeof model !== 'string' || model.length > MAX_MODEL || !SAFE_MODEL.test(model)) {
          return { error: `Invalid model for "${id}"` };
        }
        models[id] = model;
      }
    }
    const efforts = {};
    if (body.efforts !== undefined) {
      if (!body.efforts || typeof body.efforts !== 'object' || Array.isArray(body.efforts)) return { error: 'efforts must be an object' };
      for (const [id, level] of Object.entries(body.efforts)) {
        if (!agentIds.has(id)) return { error: `Unknown agent "${id}" in efforts` };
        if (!EFFORT_LEVELS.includes(level)) return { error: `Invalid effort for "${id}". Valid: ${EFFORT_LEVELS.join(', ')}` };
        efforts[id] = level;
      }
    }
    let timeoutSec;
    if (body.timeoutSec !== undefined) {
      if (!Number.isInteger(body.timeoutSec) || body.timeoutSec < 10 || body.timeoutSec > 7200) {
        return { error: 'timeoutSec must be a whole number from 10 to 7200' };
      }
      timeoutSec = body.timeoutSec;
    }
    return {
      config: {
        agents: [...new Set(body.agents)],
        scenarios: [...new Set(body.scenarios)],
        repeat,
        models,
        efforts,
        timeoutSec,
      },
    };
  }

  // Validate against the run itself: custom agents and CLI-only runs never appear in
  // agentIds/scenarioIds, and a note must name an attempt the run actually contains.
  function validateNote(body, run) {
    if (typeof body.agent !== 'string' || !run.agents.some((a) => a.id === body.agent)) return { error: 'Unknown agent' };
    if (typeof body.scenario !== 'string' || !run.scenarios.includes(body.scenario)) return { error: 'Unknown scenario' };
    if (!Number.isInteger(body.rep) || body.rep < 1 || body.rep > run.repeat) return { error: `rep must be a whole number from 1 to ${run.repeat}` };
    const rating = body.rating === undefined ? null : body.rating;
    const stars = Number.isInteger(rating) && rating >= 1 && rating <= 5;
    if (rating !== null && rating !== 'up' && rating !== 'down' && !stars) {
      return { error: "rating must be a 1-5 star number, 'up', 'down' or null" };
    }
    const comment = body.comment === undefined ? '' : body.comment;
    if (typeof comment !== 'string' || comment.length > MAX_COMMENT) return { error: 'comment must be a string of at most 2000 characters' };
    return { note: { agent: body.agent, scenario: body.scenario, rep: body.rep, rating, comment } };
  }

  // pipeline destroys the read stream when the response closes mid-transfer, so an
  // aborted download cannot leave the file handle open and lock the folder on Windows.
  function streamFile(res, file) {
    const stream = fs.createReadStream(file);
    streams.add(stream);
    stream.on('close', () => streams.delete(stream));
    pipeline(stream, res, () => {});
  }

  function serveApp(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    if (!relative || relative.includes('\0')) return fail(res, 404, 'Not found');
    if (unsafeRelative(relative)) return fail(res, 403, 'Forbidden');
    let root;
    try {
      root = fs.realpathSync(publicDir);
    } catch {
      return fail(res, 404, 'Not found');
    }
    const target = path.resolve(root, relative);
    let real;
    try {
      real = fs.realpathSync(target);
    } catch {
      return fail(res, 404, 'Not found');
    }
    if (!inside(root, real)) return fail(res, 403, 'Forbidden');
    let stat;
    try {
      stat = fs.statSync(real);
    } catch {
      return fail(res, 404, 'Not found');
    }
    if (!stat.isFile()) return fail(res, 404, 'Not found');
    const headers = {
      'Content-Type': contentType(real),
      'Content-Length': stat.size,
      // The Showcase iframes agent-built pages from the separate preview origin.
      'Content-Security-Policy': previewOrigin
        ? `default-src 'self'; frame-src ${previewOrigin} ${previewOrigin.replace('127.0.0.1', 'localhost')}; frame-ancestors 'none'`
        : "default-src 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    streamFile(res, real);
  }

  function serveRunFile(req, res, id, relative) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
    if (!relative || relative.includes('\0')) return fail(res, 404, 'Not found');
    if (unsafeRelative(relative)) return fail(res, 403, 'Forbidden');
    let root;
    try {
      root = fs.realpathSync(store.runDir(id));
    } catch {
      return fail(res, 404, 'Unknown run');
    }
    const target = path.resolve(root, relative);
    let real;
    try {
      // realpath is what makes a symlink out of the run folder fail closed.
      real = fs.realpathSync(target);
    } catch {
      return fail(res, 404, 'Not found');
    }
    if (!inside(root, real) || real === root) return fail(res, 403, 'Forbidden');
    let stat;
    try {
      stat = fs.statSync(real);
    } catch {
      return fail(res, 404, 'Not found');
    }
    if (!stat.isFile()) return fail(res, 404, 'Not found');
    res.writeHead(200, {
      'Content-Type': contentType(real),
      'Content-Length': stat.size,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') return res.end();
    streamFile(res, real);
  }

  function serveEvents(req, res, id) {
    if (req.method !== 'GET') return fail(res, 405, 'Method not allowed');
    if (!store.has(id)) return fail(res, 404, 'Unknown run');
    if (clients.size >= MAX_SSE_CLIENTS) return fail(res, 503, 'Too many event streams');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    });
    if (res.flushHeaders) res.flushHeaders();
    const last = Number(req.headers['last-event-id']);
    const startLine = Number.isInteger(last) && last >= 0 ? last + 1 : 0;
    const file = store.eventsFile(id);
    let offset = startLine > 0 ? lineOffset(file, startLine) : 0;
    let lineNo = startLine;
    let closed = false;
    let live = store.isRunning(id);
    let timer = null;
    const client = {
      end: () => {
        res.end();
        res.destroy();
      },
    };
    clients.add(client);
    const done = () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      clients.delete(client);
    };
    req.on('close', done);
    res.on('close', done);
    res.on('error', done);

    const pump = () => {
      if (closed) return;
      const parsed = readCompleteLines(file, offset);
      if (parsed.offset !== offset) {
        for (const line of parsed.lines) {
          const idNo = lineNo;
          lineNo += 1;
          if (line) res.write(`id: ${idNo}\ndata: ${line}\n\n`);
          if (line.includes('"type":"run-end"') || line.includes('"type":"run-error"')) live = false;
        }
        offset = parsed.offset;
      }
      if (!closed && live && store.isRunning(id)) timer = setTimeout(pump, 120);
    };
    pump();
  }

  function handle(req, res) {
    if (!hostOk(req.headers.host)) return fail(res, 403, 'Invalid Host header');
    let pathname;
    let searchParams;
    try {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      pathname = decodeURIComponent(parsed.pathname);
      searchParams = parsed.searchParams;
    } catch {
      return fail(res, 400, 'Bad request');
    }
    if (pathname.startsWith('/api/')) {
      // EventSource and <img> links cannot set headers, so those two route families also accept ?token=.
      const queryAllowed = /^\/api\/runs\/[^/]+\/(?:events|files(?:\/|$))/.test(pathname);
      if (!authorized(req, res, queryAllowed ? searchParams.get('token') : null)) return;
    }
    if (pathname === '/api/info') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
      return sendJson(res, 200, { version: VERSION, previewOrigin });
    }
    if (pathname === '/api/agents') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
      return sendJson(res, 200, agentRows());
    }
    if (pathname === '/api/scenarios') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
      return sendJson(
        res,
        200,
        loadScenarios().map((s) => ({
          id: s.id,
          title: s.title,
          category: s.category,
          difficulty: s.difficulty,
          render: s.render || null,
          suites: s.suites,
          preview: s.preview,
          watchFor: s.watchFor,
          source: s.source,
          hasSolution: s.hasSolution,
        }))
      );
    }
    if (pathname === '/api/runs') {
      if (req.method === 'GET' || req.method === 'HEAD') return sendJson(res, 200, store.list());
      if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');
      return readBody(req, res, (body) => {
        if (store.isActive()) return fail(res, 409, 'A run is already active');
        const checked = validateRun(body);
        if (checked.error) return fail(res, 400, checked.error);
        let id;
        try {
          id = store.start(checked.config);
        } catch (err) {
          return fail(res, err.code === 'ACTIVE' ? 409 : 500, err.message || 'Could not start the run');
        }
        return sendJson(res, 201, { id });
      });
    }
    if (!pathname.startsWith('/api/')) return serveApp(req, res, pathname);
    if (!pathname.startsWith('/api/runs/')) return fail(res, 404, 'Not found');

    const rest = pathname.slice('/api/runs/'.length);
    const slash = rest.indexOf('/');
    const id = slash === -1 ? rest : rest.slice(0, slash);
    const tail = slash === -1 ? '' : rest.slice(slash + 1);
    if (!validRunId(id)) return fail(res, 400, 'Invalid run id');
    if (!store.has(id)) return fail(res, 404, 'Unknown run');

    if (tail === 'events') return serveEvents(req, res, id);

    if (tail.startsWith('files/')) return serveRunFile(req, res, id, tail.slice('files/'.length));

    if (tail === '') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'Method not allowed');
      const detail = store.get(id);
      return sendJson(res, 200, {
        ...detail.run,
        status: detail.run.status,
        events: detail.events,
        report: detail.report,
        notes: detail.notes,
      });
    }

    if (tail === 'stop') {
      if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');
      store.stop(id);
      return sendJson(res, 200, { ok: true });
    }

    if (tail === 'name') {
      if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');
      return readBody(req, res, (body) => {
        if (typeof body.name !== 'string' || body.name.length > MAX_NAME) {
          return fail(res, 400, 'name must be a string of at most 120 characters');
        }
        store.setName(id, body.name);
        return sendJson(res, 200, { ok: true });
      });
    }

    if (tail === 'notes') {
      if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');
      return readBody(req, res, (body) => {
        const detail = store.get(id);
        if (!detail) return fail(res, 404, 'Unknown run');
        const checked = validateNote(body, detail.run);
        if (checked.error) return fail(res, 400, checked.error);
        store.setNote(id, checked.note);
        return sendJson(res, 200, { ok: true });
      });
    }

    return fail(res, 404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (err) {
      if (!res.headersSent) fail(res, 500, 'Internal server error');
      else res.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(requestedPort, '127.0.0.1', () => {
      server.removeListener('error', onError);
      port = server.address().port;
      resolve();
    });
  });

  const url = `http://127.0.0.1:${port}`;
  const openUrl = `${url}/?token=${encodeURIComponent(token)}`;
  let preview;
  try {
    preview = await startPreview({ dir, appPort: port });
  } catch (err) {
    server.close();
    if (server.closeAllConnections) server.closeAllConnections();
    throw err;
  }
  previewOrigin = preview.origin;
  if (options.open) openInBrowser(openUrl);

  return {
    url,
    token,
    openUrl,
    port,
    async close() {
      if (agentTimer) clearInterval(agentTimer);
      for (const client of clients) {
        try {
          client.end();
        } catch {
          /* already gone */
        }
      }
      clients.clear();
      const closed = new Promise((resolve) => {
        server.close(() => resolve());
        if (server.closeAllConnections) server.closeAllConnections();
      });
      // The run child may still own its folder; wait for store.close() to kill
      // it and persist run.json before resolving, but close the listener either way.
      try {
        await store.close();
      } finally {
        await closed;
      }
      // Every response is gone by now; wait for its read stream's file handle to
      // close too, so the served folder can be deleted as soon as close() resolves.
      await Promise.all(
        [...streams].map(
          (stream) =>
            new Promise((resolve) => {
              stream.once('close', resolve);
              stream.destroy();
            })
        )
      );
      await preview.close();
    },
  };
}

module.exports = { start, readBody };
