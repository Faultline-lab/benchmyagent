'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const tmpDirs = [];

// Run npm's JS entry point with node. Spawning npm.cmd through a shell is how a
// path with spaces or shell metacharacters turns into an injection on Windows.
function findNpmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  return candidates.find((p) => typeof p === 'string' && fs.existsSync(p)) || null;
}

const npmCli = findNpmCli();

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 300000, ...options });
}

test.after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

test('package.json version matches the top released CHANGELOG heading', () => {
  const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  const top = changelog.match(/^## \[(\d+\.\d+\.\d+[^\]]*)\]/m);
  assert.ok(top, 'no released version heading in CHANGELOG.md');
  assert.strictEqual(top[1], pkg.version);
});

test('every entry in files exists', () => {
  for (const entry of pkg.files) {
    assert.ok(fs.existsSync(path.join(root, entry)), `missing: ${entry}`);
  }
});

test('bin targets exist and start with a node shebang', () => {
  for (const [name, target] of Object.entries(pkg.bin)) {
    const file = path.join(root, target);
    assert.ok(fs.existsSync(file), `${name}: missing ${target}`);
    const firstLine = fs.readFileSync(file, 'utf8').split(/\r?\n/, 1)[0];
    assert.strictEqual(firstLine, '#!/usr/bin/env node', `${name}: bad shebang in ${target}`);
  }
});

test('package has no dependencies', () => {
  assert.strictEqual(pkg.dependencies, undefined);
});

test('packed package ships the app and ignores node_modules in a workspace', (t) => {
  if (!npmCli) return t.skip('npm CLI (npm-cli.js) not found next to node or in npm_execpath');

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'benchmyagent-pack-'));
  tmpDirs.push(work);
  const packDir = path.join(work, 'pack');
  const unpackDir = path.join(work, 'unpack');
  fs.mkdirSync(packDir);
  fs.mkdirSync(unpackDir);

  const packed = run(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--offline', '--pack-destination', packDir], {
    cwd: root,
    env: { ...process.env, npm_config_update_notifier: 'false' },
  });
  assert.strictEqual(packed.status, 0, `npm pack failed:\n${packed.stdout}\n${packed.stderr}`);
  const tarball = fs.readdirSync(packDir).find((f) => f.endsWith('.tgz'));
  assert.ok(tarball, 'npm pack produced no .tgz');

  // Relative paths keep GNU tar on Windows from reading "C:\..." as a remote host.
  const rel = (p) => path.relative(work, p).replace(/\\/g, '/');
  const untar = run('tar', ['-xzf', rel(path.join(packDir, tarball)), '-C', rel(unpackDir)], { cwd: work });
  assert.strictEqual(untar.status, 0, `tar could not unpack the package:\n${untar.stderr}`);
  const pkgDir = path.join(unpackDir, 'package');

  assert.ok(fs.existsSync(path.join(pkgDir, 'src/app/server.js')), 'src/app/server.js missing from tarball');
  assert.ok(fs.existsSync(path.join(pkgDir, 'src/app/runs.js')), 'src/app/runs.js missing from tarball');
  const publicDir = path.join(root, 'src/app/public');
  const publicFiles = fs.readdirSync(publicDir, { recursive: true }).filter((f) => fs.statSync(path.join(publicDir, f)).isFile());
  assert.ok(publicFiles.length > 0, 'no src/app/public files to check');
  for (const file of publicFiles) {
    assert.ok(fs.existsSync(path.join(pkgDir, 'src/app/public', file)), `src/app/public/${file} missing from tarball`);
  }

  // Shared scenario assets (the fun suite's scenarios/_shared/three: three.module.js, three.core.js,
  // THREE-LICENSE.txt) must ship with the scenarios folder, or the fun suite cannot run from the package.
  const sharedDir = path.join(root, 'scenarios', '_shared');
  const sharedFiles = fs.existsSync(sharedDir)
    ? fs.readdirSync(sharedDir, { recursive: true }).filter((f) => fs.statSync(path.join(sharedDir, f)).isFile())
    : [];
  for (const file of sharedFiles) {
    const rel = path.join('scenarios', '_shared', file);
    assert.ok(fs.existsSync(path.join(pkgDir, rel)), `${rel.replaceAll('\\', '/')} missing from tarball`);
  }

  // npm strips every .gitignore from the package, which is why prepareWorkspace must write one.
  assert.ok(!fs.existsSync(path.join(pkgDir, 'scenarios/lru-cache/repo/.gitignore')), 'npm no longer strips .gitignore; update this test');

  // The oracle copies solution/ into the workspace, so this puts node_modules there.
  const probe = path.join(pkgDir, 'scenarios/lru-cache/solution/node_modules/probe/index.js');
  fs.mkdirSync(path.dirname(probe), { recursive: true });
  fs.writeFileSync(probe, 'module.exports = 1;\n');

  const out = path.join(work, 'out');
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  const bench = run(
    process.execPath,
    [path.join(pkgDir, 'bin/benchmyagent.js'), 'run', '--agents', 'oracle', '--scenarios', 'lru-cache', '-y', '--no-open', '--out', out, '--workdir', path.join(work, 'ws')],
    { cwd: pkgDir, env }
  );
  assert.strictEqual(bench.status, 0, `packed bin failed:\n${bench.stdout}\n${bench.stderr}`);

  const report = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  assert.strictEqual(report.attempts.length, 1);
  const attempt = report.attempts[0];
  assert.strictEqual(attempt.category, 'passed', `${attempt.category}: ${attempt.reason || 'no reason'}`);
  assert.ok(attempt.changes.files.includes('src/cache.js'), `expected the oracle's src/cache.js change, got: ${attempt.changes.files.join(', ')}`);
  assert.ok(!attempt.changes.files.some((f) => f.includes('node_modules')), `node_modules leaked into changes: ${attempt.changes.files.join(', ')}`);
  const diff = fs.readFileSync(path.join(out, attempt.files.diff), 'utf8');
  assert.ok(!diff.includes('node_modules'), 'node_modules leaked into the diff');
});
