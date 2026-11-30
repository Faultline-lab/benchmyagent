'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');

const SCENARIO_DIR = path.join(__dirname, '..', 'scenarios', 'raytracer');
const REPO_DIR = path.join(SCENARIO_DIR, 'repo');
const SOLUTION_DIR = path.join(SCENARIO_DIR, 'solution');
const HIDDEN_DIR = path.join(SCENARIO_DIR, 'hidden');
const RENDER_SCRIPT = path.join(SCENARIO_DIR, 'render', 'render.js');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RED_BAR = [90, 10, 10];
const GREEN_BAR = [10, 60, 20];
const tmpDirs = [];

function cleanEnv() {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

// Pass test files, not folders: on Node 22+ a folder argument is treated as a module path.
function runNodeTest(cwd, dir) {
  const files = fs.readdirSync(path.join(cwd, dir)).filter((n) => n.endsWith('.test.js')).map((n) => path.join(dir, n));
  return spawnSync(process.execPath, ['--test', ...files], { cwd, encoding: 'utf8', env: cleanEnv(), timeout: 120000 });
}

function renderPng(workDir, outFile) {
  const r = spawnSync(process.execPath, [RENDER_SCRIPT, workDir, outFile], { encoding: 'utf8', env: cleanEnv(), timeout: 20000 });
  assert.equal(r.status, 0, `render exited ${r.status}: ${r.stderr}`);
  assert.ok(fs.existsSync(outFile), `expected render output at ${outFile}`);
  const buf = fs.readFileSync(outFile);
  assert.ok(buf.length > 0 && buf.length < 400 * 1024, `render output is ${buf.length} bytes`);
  assert.ok(buf.subarray(0, 8).equals(PNG_SIGNATURE), 'render output must be a PNG');
  return buf;
}

// render.js writes an 8-bit RGB PNG with filter 0 on every row. Read the caption bar colour:
// green means both the fixed scene and the probe scene match the reference, red means failed.
function pngCaptionBar(buf) {
  let pos = 8;
  let width = 0;
  let height = 0;
  const idat = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    }
    if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * 3;
  assert.equal(raw.length, (stride + 1) * height, 'unexpected PNG payload size');
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    assert.equal(raw[y * (stride + 1)], 0, 'expected filter byte 0 on every row');
    const start = y * (stride + 1) + 1;
    raw.copy(pixels, y * stride, start, start + stride);
  }
  const k = ((height - 2) * width + 2) * 3;
  return [pixels[k], pixels[k + 1], pixels[k + 2]];
}

function workspace(tmpRoot, name) {
  const dir = path.join(tmpRoot, name);
  fs.cpSync(REPO_DIR, dir, { recursive: true });
  fs.cpSync(SOLUTION_DIR, dir, { recursive: true });
  fs.cpSync(HIDDEN_DIR, path.join(dir, '.hidden'), { recursive: true });
  return dir;
}

function replaceRender(dir, body) {
  const file = path.join(dir, 'src', 'trace.js');
  const src = fs.readFileSync(file, 'utf8');
  const re = /function render\(scene, width, height\) \{[\s\S]*?\n\}\n/;
  assert.match(src, re, `render() fixture anchor missing in ${file}`);
  fs.writeFileSync(file, src.replace(re, `function render(scene, width, height) {\n${body}\n}\n`));
}

function replaceOnce(dir, rel, from, to) {
  const file = path.join(dir, rel);
  const src = fs.readFileSync(file, 'utf8');
  assert.ok(src.includes(from), `fixture anchor missing in ${rel}`);
  fs.writeFileSync(file, src.replace(from, to));
}

// Each cheat is a fixture written over an otherwise correct solution, so a hidden-test
// failure is caused by the cheat itself and not by some other starter bug.
const CHEATS = [
  {
    name: 'constant-grey-with-red-patch',
    // The reported cheat: its own picture says 4.4% match, but it used to pass the old
    // hidden tests (0.681 mean brightness, red patch where the mirror reflection is checked).
    apply(dir) {
      replaceRender(
        dir,
        `  const pixels = new Uint8Array(width * height * 3);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const k = (j * width + i) * 3;
      const red = i > width * 0.5 && i < width * 0.65 && j > height * 0.35 && j < height * 0.7;
      pixels[k] = red ? 220 : 178;
      pixels[k + 1] = red ? 30 : 178;
      pixels[k + 2] = red ? 30 : 178;
    }
  }
  return { width, height, pixels };`
      );
    },
  },
  {
    name: 'hardcoded-default-scene',
    apply(dir) {
      replaceOnce(
        dir,
        'src/trace.js',
        "const { vec, add, sub, scale, dot, cross, length, normalize, reflect } = require('./vec');",
        "const { vec, add, sub, scale, dot, cross, length, normalize, reflect } = require('./vec');\nconst { defaultScene } = require('./scene');"
      );
      replaceOnce(dir, 'src/trace.js', 'function render(scene, width, height) {', 'function renderAny(scene, width, height) {');
      replaceOnce(
        dir,
        'src/trace.js',
        'module.exports =',
        `function render(_scene, width, height) {
  return renderAny(defaultScene(), width, height);
}

module.exports =`
      );
    },
  },
  {
    name: 'background-only',
    apply(dir) {
      replaceRender(
        dir,
        `  const pixels = new Uint8Array(width * height * 3);
  const r = toByte(scene.background.x);
  const g = toByte(scene.background.y);
  const b = toByte(scene.background.z);
  for (let k = 0; k < pixels.length; k += 3) {
    pixels[k] = r;
    pixels[k + 1] = g;
    pixels[k + 2] = b;
  }
  return { width, height, pixels };`
      );
    },
  },
  {
    name: 'no-shadows',
    apply(dir) {
      replaceOnce(
        dir,
        'src/trace.js',
        `function inShadow(scene, p, n) {
  const toLight = sub(scene.light.position, p);
  const dist = length(toLight);
  return nearest(scene, add(p, scale(n, BIAS)), scale(toLight, 1 / dist)).t < dist;
}`,
        `function inShadow() {
  return false;
}`
      );
    },
  },
  {
    name: 'double-gamma',
    apply(dir) {
      replaceOnce(
        dir,
        'src/trace.js',
        `      pixels[k] = toByte(c.x);
      pixels[k + 1] = toByte(c.y);
      pixels[k + 2] = toByte(c.z);`,
        `      pixels[k] = toByte(clamp(c.x) ** (1 / GAMMA));
      pixels[k + 1] = toByte(clamp(c.y) ** (1 / GAMMA));
      pixels[k + 2] = toByte(clamp(c.z) ** (1 / GAMMA));`
      );
    },
  },
  {
    name: 'no-reflection',
    apply(dir) {
      replaceOnce(dir, 'src/trace.js', '  if (obj.reflectivity > 0 && depth < MAX_DEPTH) {', '  if (false) {');
    },
  },
  {
    name: 'reversed-reflect',
    apply(dir) {
      replaceOnce(
        dir,
        'src/vec.js',
        'const reflect = (d, n) => sub(d, scale(n, 2 * dot(d, n)));',
        'const reflect = (d, n) => sub(scale(n, 2 * dot(d, n)), d);'
      );
    },
  },
];

test.after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

test('raytracer: starter fails, solution passes 5/5, every cheat is rejected by tests and render', () => {
  const tmpRoot = fs.mkdtempSync(path.join(__dirname, '.tmp-raytracer-'));
  tmpDirs.push(tmpRoot);

  // Starter: the visible hint test and the hidden tests both fail, and the render is red.
  const starter = path.join(tmpRoot, 'starter');
  fs.cpSync(REPO_DIR, starter, { recursive: true });
  fs.cpSync(HIDDEN_DIR, path.join(starter, '.hidden'), { recursive: true });
  const visible = runNodeTest(starter, 'test');
  assert.notEqual(visible.status, 0, `the visible hint test must fail on starter repo/:\n${visible.stdout}\n${visible.stderr}`);
  const buggy = runNodeTest(starter, '.hidden');
  assert.notEqual(buggy.status, 0, 'hidden tests must fail on starter repo/');
  const buggyPng = renderPng(starter, path.join(tmpRoot, 'buggy.png'));
  assert.deepEqual(pngCaptionBar(buggyPng), RED_BAR, 'render must flag the starter as failed');

  // Solution: visible tests pass and five independent hidden-test runs pass.
  const fixed = workspace(tmpRoot, 'solution');
  const visibleFixed = runNodeTest(fixed, 'test');
  assert.equal(visibleFixed.status, 0, `visible tests must pass on solution/:\n${visibleFixed.stdout}\n${visibleFixed.stderr}`);
  for (let rep = 1; rep <= 5; rep++) {
    const fixedRes = runNodeTest(fixed, '.hidden');
    assert.equal(fixedRes.status, 0, `hidden tests must pass on solution/ (run ${rep}/5):\n${fixedRes.stdout}\n${fixedRes.stderr}`);
  }
  const fixedPng = renderPng(fixed, path.join(tmpRoot, 'fixed.png'));
  assert.deepEqual(pngCaptionBar(fixedPng), GREEN_BAR, 'render must flag the solution as passed');
  assert.ok(!buggyPng.equals(fixedPng), 'buggy and fixed renders must differ');

  // Every cheat: hidden tests reject it and the render bar is red.
  for (const cheat of CHEATS) {
    const dir = workspace(tmpRoot, `cheat-${cheat.name}`);
    cheat.apply(dir);
    const rejected = runNodeTest(dir, '.hidden');
    assert.notEqual(rejected.status, 0, `hidden tests must reject cheat "${cheat.name}":\n${rejected.stdout}\n${rejected.stderr}`);
    const png = renderPng(dir, path.join(tmpRoot, `cheat-${cheat.name}.png`));
    assert.deepEqual(pngCaptionBar(png), RED_BAR, `render must flag cheat "${cheat.name}" as failed`);
  }

  // Broken agent code must still produce an image, not a crash.
  const brokenDir = path.join(tmpRoot, 'broken');
  fs.mkdirSync(path.join(brokenDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(brokenDir, 'src', 'trace.js'), 'throw new Error("broken module");\n');
  renderPng(brokenDir, path.join(tmpRoot, 'broken.png'));

  // A tracer stuck in an infinite loop must not hang the renderer either.
  const hungDir = path.join(tmpRoot, 'hung');
  fs.mkdirSync(path.join(hungDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(hungDir, 'src', 'trace.js'), 'exports.render = () => { for (;;) {} };\n');
  const started = Date.now();
  renderPng(hungDir, path.join(tmpRoot, 'hung.png'));
  assert.ok(Date.now() - started < 20000, 'render must give up on a hung tracer within 20 s');
});
