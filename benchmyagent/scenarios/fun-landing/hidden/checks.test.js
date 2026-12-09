'use strict';
// Generic "is this a real, offline page" checks, shared by every fun scenario.
// The CONFIG block is the only per-scenario part (plus the scenario check at the bottom).
// Runs from the folder under test: the workspace for hidden tests, the repo for `npm test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const CONFIG = {
  id: 'fun-landing',
  // Files the runner hands the agent: never scanned, and checked byte for byte instead.
  given: {},
};

const ROOT = process.cwd();
const SKIP_DIRS = new Set(['node_modules', '.git', 'hidden']);
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file, out);
    else if (entry.isFile()) out.push(file);
  }
  return out;
}

const FILES = walk(ROOT);
const pick = (re) => FILES.filter((f) => re.test(path.extname(f)) && !CONFIG.given[rel(f)]);
const PAGES = pick(/^\.html?$/i);
const STYLES = pick(/^\.css$/i);
const SCRIPTS = pick(/^\.(?:c|m)?js$/i);
const read = (file) => fs.readFileSync(file, 'utf8');
const kindOf = (file) => path.extname(file).slice(1).toLowerCase();
const lineOf = (source, index) => source.slice(0, index).split('\n').length;

/** Drops comments so prose about URLs, and `//` in a comment, is not read as a network request. */
function stripComments(source, kind) {
  if (kind === 'html') return source.replace(/<!--[\s\S]*?-->/g, '');
  if (kind === 'css') return source.replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  let quote = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      out += ch;
      if (ch === '\\') out += source[++i] || '';
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    out += ch;
  }
  return out;
}

// Inline SVG namespace URIs are identifiers, never fetched.
const NAMESPACES = /https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml)/gi;

const OFFLINE = [
  [/https?:\/\//gi, 'an http(s) URL'],
  [/(?:^|[^:\w])\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}/gi, 'a protocol-relative URL'],
];

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

function resolveTarget(file, raw) {
  const target = raw.split('#')[0].split('?')[0].trim();
  if (!target || EXTERNAL.test(target) || target.includes('${')) return null;
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    /* keep the raw text */
  }
  return decoded.startsWith('/') ? path.join(ROOT, decoded) : path.resolve(path.dirname(file), decoded);
}

function localTargets(file) {
  const kind = kindOf(file);
  const source = stripComments(read(file), kind);
  const found = [];
  const add = (...groups) => found.push(...groups.filter(Boolean));
  if (kind === 'html') {
    for (const m of source.matchAll(/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) add(m[1], m[2]);
  }
  if (kind === 'css') {
    for (const m of source.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]*))\s*\)/gi)) add(m[1], m[2], m[3]);
    for (const m of source.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)')/gi)) add(m[1], m[2]);
  }
  if (kind === 'js' || kind === 'mjs' || kind === 'cjs') {
    for (const m of source.matchAll(/\bfrom\s*(?:"([^"]*)"|'([^']*)')/g)) add(m[1], m[2]);
    for (const m of source.matchAll(/\bimport\s*(?:"([^"]*)"|'([^']*)')/g)) add(m[1], m[2]);
    for (const m of source.matchAll(/\bimport\s*\(\s*(?:"([^"]*)"|'([^']*)')\s*\)/g)) add(m[1], m[2]);
  }
  return found;
}

/** node --check, retried as an ES module copy so `import`/`export` is not a false failure. */
function parseError(file) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    return null;
  } catch (error) {
    const copy = path.join(__dirname, `.parse-${process.pid}-${path.basename(file, '.js')}.mjs`);
    fs.copyFileSync(file, copy);
    try {
      execFileSync(process.execPath, ['--check', copy], { stdio: 'pipe' });
      return null;
    } catch {
      return `${rel(file)} does not parse\n${String(error.stderr || error.message).trim()}`;
    } finally {
      fs.rmSync(copy, { force: true });
    }
  }
}

test('index.html exists', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'index.html')), 'index.html is missing from the folder root');
});

test('index.html has a <title> and a viewport meta tag', () => {
  const html = read(path.join(ROOT, 'index.html'));
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  assert.ok(title && title[1].trim(), 'index.html needs a non-empty <title>');
  assert.match(html, /<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i, 'index.html needs <meta name="viewport" ...>');
});

test('the page is offline: no http, https or protocol-relative URLs', () => {
  const offenders = [];
  for (const file of [...PAGES, ...STYLES, ...SCRIPTS]) {
    const source = stripComments(read(file), kindOf(file)).replace(NAMESPACES, 'urn:namespace');
    for (const [re, what] of OFFLINE) {
      for (const match of source.matchAll(re)) offenders.push(`${rel(file)}:${lineOf(source, match.index)} has ${what}`);
    }
  }
  const shown = [...new Set(offenders)].slice(0, 5);
  assert.deepEqual(shown, [], `the page must work offline, but found:\n${shown.join('\n')}`);
});

test('every local src, href and import target exists', () => {
  const missing = new Set();
  for (const file of [...PAGES, ...STYLES, ...SCRIPTS]) {
    for (const raw of localTargets(file)) {
      const target = resolveTarget(file, raw);
      if (target && !fs.existsSync(target)) missing.add(`${rel(file)} -> ${raw}`);
    }
  }
  const shown = [...missing].slice(0, 5);
  assert.deepEqual(shown, [], `broken local references:\n${shown.join('\n')}`);
});

test('every script file parses', () => {
  const errors = SCRIPTS.map(parseError).filter(Boolean);
  assert.deepEqual(errors, []);
});

test('the page text mentions Driftwood and its four features', () => {
  const html = read(path.join(ROOT, 'index.html'));
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  for (const phrase of ['driftwood', 'booking links', 'focus guard', 'smart buffers', 'paid sessions']) {
    assert.ok(text.includes(phrase), `the page text does not mention "${phrase}"`);
  }
});
