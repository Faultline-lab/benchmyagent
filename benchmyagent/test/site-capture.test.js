'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runAttempt, renderReferences, captureSite } = require('../src/runner');

const tmp = fs.mkdtempSync(path.join(__dirname, '.tmp-site-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }));

// A scenario whose workspace gets a fake agent's build, with a passing hidden test.
function makeScenario(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, 'repo', 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'hidden'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'repo', 'index.html'), '<!doctype html><title>stub</title>\n');
  fs.writeFileSync(path.join(dir, 'repo', 'src', 'app.js'), 'exports.ok = () => false;\n');
  fs.writeFileSync(
    path.join(dir, 'hidden', 'a.test.js'),
    "require('node:test')('ok', () => require('node:assert')(require('../src/app.js').ok()));\n"
  );
  return { id: name, title: name, task: 'Make ok() return true.', dir, preview: 'index.html' };
}

function fakeAgent(id, code) {
  const script = path.join(tmp, `${id}.js`);
  fs.writeFileSync(script, code);
  return { id, name: id, bin: ['node'], exe: process.execPath, args: () => [script] };
}

function countFiles(dir) {
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countFiles(path.join(dir, entry.name));
    else n += 1;
  }
  return n;
}

test('runAttempt copies only site files and skips node_modules, .git, hidden tests and dotfiles', async () => {
  const scenario = makeScenario('capture');
  const out = path.join(tmp, 'out-capture');
  const code = `
const fs = require('fs');
const path = require('path');
fs.writeFileSync('src/app.js', 'exports.ok = () => true;\\n');
const files = {
  'index.html': '<!doctype html><title>built page</title>',
  'page.htm': '<!doctype html>',
  'assets/style.css': 'body{}',
  'assets/app.js': 'window.ok = true;',
  'module.mjs': 'export default 1;',
  'data.json': '{}',
  'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
  'pixel.png': 'png',
  'photo.jpg': 'jpg',
  'photo.jpeg': 'jpeg',
  'anim.gif': 'gif',
  'photo.webp': 'webp',
  'favicon.ico': 'ico',
  'notes.txt': 'notes',
  'font.woff': 'woff',
  'font.woff2': 'woff2',
  'notes.md': '# not allowed',
  'src/app.ts': 'not allowed',
  'node_modules/pkg/index.js': 'not allowed',
  'hidden/leak.js': 'not allowed',
  '.secret.js': 'not allowed',
  'assets/.hidden.css': 'not allowed'
};
for (const [file, body] of Object.entries(files)) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}
`;
  const r = await runAttempt({ agent: fakeAgent('fixer', code), scenario, rep: 1, workRoot: path.join(tmp, 'w-capture'), outDir: out, timeoutSec: 60 });

  assert.equal(r.category, 'passed', `${r.category} ${JSON.stringify(r.tests)}`);
  assert.equal(r.files.site, 'attempts/fixer__capture__r1/site/index.html');
  assert.equal(r.siteTruncated, false);
  assert.match(fs.readFileSync(path.join(out, r.files.site), 'utf8'), /built page/);

  const siteDir = path.join(out, 'attempts', 'fixer__capture__r1', 'site');
  for (const file of [
    'page.htm',
    'assets/style.css',
    'assets/app.js',
    'module.mjs',
    'data.json',
    'logo.svg',
    'pixel.png',
    'photo.jpg',
    'photo.jpeg',
    'anim.gif',
    'photo.webp',
    'favicon.ico',
    'notes.txt',
    'font.woff',
    'font.woff2',
  ]) {
    assert.ok(fs.existsSync(path.join(siteDir, file)), `${file} should be copied`);
  }
  for (const file of ['notes.md', 'src/app.ts', 'node_modules', 'hidden', '.secret.js', 'assets/.hidden.css', '.git']) {
    assert.ok(!fs.existsSync(path.join(siteDir, file)), `${file} should be skipped`);
  }
});

test('a site copy that cannot be written does not fail the attempt', async () => {
  const scenario = makeScenario('blocked');
  const out = path.join(tmp, 'out-blocked');
  fs.mkdirSync(path.join(out, 'attempts'), { recursive: true });
  // The site folder's parent is a file, so mkdir for the site fails.
  fs.writeFileSync(path.join(out, 'attempts', 'fixer__blocked__r1'), 'not a folder');
  const code = "require('fs').writeFileSync('src/app.js', 'exports.ok = () => true;\\n');\n";
  const r = await runAttempt({ agent: fakeAgent('fixer', code), scenario, rep: 1, workRoot: path.join(tmp, 'w-blocked'), outDir: out, timeoutSec: 60 });

  assert.equal(r.category, 'passed', `${r.category} ${JSON.stringify(r.tests)}`);
  assert.equal(r.files.site, null);
});

test('captureSite stops at 300 files and marks the site truncated', () => {
  const workspace = path.join(tmp, 'cap-files-ws');
  const out = path.join(tmp, 'cap-files-out');
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'index.html'), '<!doctype html>');
  for (let i = 0; i < 320; i++) fs.writeFileSync(path.join(workspace, `z${String(i).padStart(3, '0')}.css`), 'x');

  const siteDir = path.join(out, 'attempts', 'a__cap__r1', 'site');
  const result = captureSite(workspace, siteDir, 'index.html', out);

  assert.equal(result.truncated, true);
  assert.equal(result.site, 'attempts/a__cap__r1/site/index.html');
  assert.equal(countFiles(siteDir), 300);
});

test('captureSite stops at 10 MB and drops the file that would cross the cap', () => {
  const workspace = path.join(tmp, 'cap-bytes-ws');
  const out = path.join(tmp, 'cap-bytes-out');
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'index.html'), '<!doctype html>');
  fs.writeFileSync(path.join(workspace, 'zbig.txt'), Buffer.alloc(10 * 1024 * 1024 + 1, 0x61));
  fs.writeFileSync(path.join(workspace, 'zz-after.css'), 'body{}');

  const siteDir = path.join(out, 'attempts', 'a__cap__r1', 'site');
  const result = captureSite(workspace, siteDir, 'index.html', out);

  assert.equal(result.truncated, true);
  assert.equal(result.site, 'attempts/a__cap__r1/site/index.html');
  assert.ok(!fs.existsSync(path.join(siteDir, 'zbig.txt')));
  assert.ok(!fs.existsSync(path.join(siteDir, 'zz-after.css')));
});

test('files.site is null when the preview entry file was not copied', () => {
  const workspace = path.join(tmp, 'missing-ws');
  const out = path.join(tmp, 'missing-out');
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'index.html'), '<!doctype html>');

  const result = captureSite(workspace, path.join(out, 'attempts', 'a__missing__r1', 'site'), 'app.html', out);

  assert.deepEqual(result, { site: null, truncated: false });
});

test('a capture error returns null instead of throwing', () => {
  const workspace = path.join(tmp, 'error-ws');
  const out = path.join(tmp, 'error-out');
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(workspace, 'index.html'), '<!doctype html>');
  fs.mkdirSync(path.join(out, 'attempts'), { recursive: true });
  fs.writeFileSync(path.join(out, 'attempts', 'slug'), 'not a folder');

  const result = captureSite(workspace, path.join(out, 'attempts', 'slug', 'site'), 'index.html', out);

  assert.deepEqual(result, { site: null, truncated: false });
});

test('renderReferences copies the oracle site next to the reference picture', async () => {
  const scenario = makeScenario('ref-site');
  fs.mkdirSync(path.join(scenario.dir, 'solution'), { recursive: true });
  fs.writeFileSync(path.join(scenario.dir, 'solution', 'index.html'), '<!doctype html><title>oracle</title>\n');
  const out = path.join(tmp, 'out-ref-site');

  await renderReferences([scenario], out);

  const file = path.join(out, 'reference', 'ref-site', 'site', 'index.html');
  assert.match(fs.readFileSync(file, 'utf8'), /oracle/);
});
