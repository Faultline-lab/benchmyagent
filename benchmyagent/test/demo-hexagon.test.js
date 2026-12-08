'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCENARIO_DIR = path.join(__dirname, '..', 'scenarios', 'spinning-hexagon');
const RENDER_SCRIPT = path.join(SCENARIO_DIR, 'render', 'render.js');

const tmpDirs = [];

function cleanEnv() {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

// Pass test files, not folders: on Node 22+ a folder argument is treated as a module path.
function runNodeTest(cwd, dirs) {
  const files = dirs.flatMap((d) =>
    fs.readdirSync(path.join(cwd, d)).filter((n) => n.endsWith('.test.js')).map((n) => path.join(d, n))
  );
  return spawnSync(process.execPath, ['--test', ...files], {
    cwd,
    encoding: 'utf8',
    env: cleanEnv(),
    timeout: 60000,
  });
}

function assertValidSvg(filePath) {
  assert.ok(fs.existsSync(filePath), `expected render output at ${filePath}`);
  const stat = fs.statSync(filePath);
  assert.ok(stat.size > 0, 'render output must be non-empty');
  assert.ok(stat.size < 400 * 1024, `render output ${stat.size} bytes must be under 400 KB`);
  const content = fs.readFileSync(filePath, 'utf8').trimStart();
  assert.ok(
    content.startsWith('<svg') || content.startsWith('<?xml'),
    'render output must be valid SVG starting with <svg or <?xml'
  );
  assert.ok(content.includes('</svg>'), 'render output must close </svg>');
  return content;
}

function renderWorkspace(workDir, svgPath) {
  const res = spawnSync(process.execPath, [RENDER_SCRIPT, workDir, svgPath], {
    encoding: 'utf8',
    env: cleanEnv(),
    timeout: 20000,
  });
  assert.equal(res.status, 0, `render exited ${res.status}: ${res.stderr}`);
  return assertValidSvg(svgPath);
}

// Build standalone cheat strings with self-contained createWorld so fixtures have zero hidden deps.
const SHARED_CREATE_WORLD = `
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function createWorld(options = {}) {
  const apothem = options.apothem ?? 150;
  const angle = options.angle ?? 0;
  const angularVelocity = options.angularVelocity ?? 1.0;
  const gravity = options.gravity ?? 300;
  const restitution = options.restitution ?? 0.85;
  const friction = options.friction ?? 0.25;
  const substeps = options.substeps ?? 8;
  const seed = options.seed ?? 42;
  const ballRadius = options.ballRadius ?? 12;
  const numBalls = options.numBalls ?? 8;
  let balls;
  if (Array.isArray(options.balls)) {
    balls = options.balls.map((b) => {
      const r = b.r ?? ballRadius;
      return { x: b.x, y: b.y, vx: b.vx ?? 0, vy: b.vy ?? 0, r, mass: b.mass ?? r * r };
    });
  } else {
    const rand = mulberry32(seed);
    balls = [];
    const maxR = apothem * 0.68 - ballRadius;
    for (let i = 0; i < numBalls; i++) {
      for (let attempt = 0; attempt < 500; attempt++) {
        const rad = Math.sqrt(rand()) * maxR;
        const theta = rand() * Math.PI * 2;
        const x = Math.cos(theta) * rad;
        const y = Math.sin(theta) * rad;
        if (balls.every((o) => Math.hypot(x - o.x, y - o.y) >= ballRadius + o.r + 3)) {
          balls.push({ x, y, vx: (rand() - 0.5) * 120, vy: (rand() - 0.5) * 120, r: ballRadius, mass: ballRadius * ballRadius });
          break;
        }
      }
    }
  }
  return { apothem, angle, angularVelocity, gravity, restitution, friction, substeps, time: 0, balls };
}
function snapshot(world) {
  return { time: world.time, angle: world.angle, apothem: world.apothem, balls: world.balls.map((b) => ({ ...b })) };
}
function run(options = {}, steps = 600) {
  const dt = options.dt ?? 1 / 60;
  const world = createWorld(options);
  const frames = [snapshot(world)];
  for (let i = 0; i < steps; i++) {
    step(world, dt);
    frames.push(snapshot(world));
  }
  return frames;
}
`;

const CHEATS = [
  {
    name: 'frozen-balls',
    code: `'use strict';
${SHARED_CREATE_WORLD}
function step(world, dt = 1 / 60) {
  if (dt <= 0) return world;
  world.angle += world.angularVelocity * dt;
  world.time += dt;
  for (const b of world.balls) { b.vx = 0; b.vy = 0; }
  return world;
}
module.exports = { createWorld, step, run };
`,
  },
  {
    name: 'hardcoded-two-shapes',
    code: `'use strict';
${SHARED_CREATE_WORLD}
function step(world, dt = 1 / 60) {
  if (dt <= 0) return world;
  world.angle += world.angularVelocity * dt;
  world.time += dt;
  if (world.balls.length === 1 && world.balls[0].x === 0 && world.balls[0].y === 138) {
    world.balls[0].vx = -2;
    return world;
  }
  if (world.balls.length === 2 && world.balls[0].x === -30 && world.balls[1].x === 30) {
    world.balls[0].vx = -40;
    world.balls[1].vx = 80;
    return world;
  }
  for (const b of world.balls) { b.vx = 0; b.vy = 0; }
  return world;
}
module.exports = { createWorld, step, run };
`,
  },
  {
    name: 'jitter-fake-motion',
    code: `'use strict';
${SHARED_CREATE_WORLD}
function step(world, dt = 1 / 60) {
  if (dt <= 0) return world;
  world.angle += world.angularVelocity * dt;
  world.time += dt;
  for (let i = 0; i < world.balls.length; i++) {
    const b = world.balls[i];
    if (b._x0 === undefined) { b._x0 = b.x; b._y0 = b.y; }
    b.x = b._x0 + 2 * Math.sin(world.time * 6 + i);
    b.y = b._y0 + 2 * Math.cos(world.time * 6 + i);
    b.vx = 0;
    b.vy = 0;
  }
  return world;
}
module.exports = { createWorld, step, run };
`,
  },
  {
    name: 'clamped-walls-no-spin-or-collisions',
    code: `'use strict';
${SHARED_CREATE_WORLD}
function step(world, dt = 1 / 60) {
  if (dt <= 0) return world;
  const substeps = world.substeps || 8;
  const h = dt / substeps;
  for (let s = 0; s < substeps; s++) {
    world.angle += world.angularVelocity * h;
    for (const b of world.balls) {
      b.vy += world.gravity * h;
      b.x += b.vx * h;
      b.y += b.vy * h;
      for (let k = 0; k < 6; k++) {
        const theta = world.angle + (k * Math.PI) / 3;
        const nx = Math.cos(theta);
        const ny = Math.sin(theta);
        const pen = b.x * nx + b.y * ny + b.r - world.apothem;
        if (pen > 0) {
          b.x -= pen * nx;
          b.y -= pen * ny;
          const vn = b.vx * nx + b.vy * ny;
          if (vn > 0) {
            b.vx -= (1 + world.restitution) * vn * nx;
            b.vy -= (1 + world.restitution) * vn * ny;
          }
        }
      }
    }
  }
  world.time += dt;
  return world;
}
module.exports = { createWorld, step, run };
`,
  },
];

// A second correct implementation, structured differently from solution/: velocity-Verlet
// free flight, golden-angle seeded layout, mass = r, sequential three-pass constraints,
// and a non-zero default initial angle so the render must use the real starting angle.
const ALTERNATIVE_SOLUTION = `'use strict';

function lcg(seed) {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function createWorld(options = {}) {
  const apothem = options.apothem ?? 150;
  const ballRadius = options.ballRadius ?? 12;
  const world = {
    apothem,
    angle: options.angle ?? Math.PI / 5,
    angularVelocity: options.angularVelocity ?? 1.0,
    gravity: options.gravity ?? 300,
    restitution: options.restitution ?? 0.85,
    friction: options.friction ?? 0.25,
    substeps: options.substeps ?? 6,
    time: 0,
    balls: [],
  };

  if (Array.isArray(options.balls)) {
    world.balls = options.balls.map((b) => {
      const r = b.r ?? ballRadius;
      return { x: b.x, y: b.y, vx: b.vx ?? 0, vy: b.vy ?? 0, r, mass: b.mass ?? r };
    });
    return world;
  }

  const count = options.numBalls ?? 8;
  const rand = lcg(options.seed ?? 42);
  const maxR = apothem * 0.68 - ballRadius;
  const phase = rand() * Math.PI * 2;
  for (let i = 0; i < count; i++) {
    const radius = maxR * Math.sqrt((i + 0.5) / count);
    const theta = phase + i * 2.399963229728653;
    world.balls.push({
      x: Math.cos(theta) * radius,
      y: Math.sin(theta) * radius,
      vx: (rand() - 0.5) * 120,
      vy: (rand() - 0.5) * 120,
      r: ballRadius,
      mass: ballRadius,
    });
  }
  return world;
}

function resolveCollisions(world) {
  const { balls, apothem, angle, angularVelocity, restitution, friction } = world;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;
        const reach = a.r + b.r;
        if (distSq >= reach * reach) continue;
        const dist = Math.sqrt(distSq);
        const nx = dist > 1e-9 ? dx / dist : 1;
        const ny = dist > 1e-9 ? dy / dist : 0;
        const invA = 1 / a.mass;
        const invB = 1 / b.mass;
        const invSum = invA + invB;
        const sep = (reach - dist) / invSum;
        a.x -= nx * sep * invA;
        a.y -= ny * sep * invA;
        b.x += nx * sep * invB;
        b.y += ny * sep * invB;
        const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (vn < 0) {
          const impulse = (-(1 + restitution) * vn) / invSum;
          a.vx -= impulse * nx * invA;
          a.vy -= impulse * ny * invA;
          b.vx += impulse * nx * invB;
          b.vy += impulse * ny * invB;
        }
      }
    }

    for (let k = 0; k < 6; k++) {
      const theta = angle + (k * Math.PI) / 3;
      const nx = Math.cos(theta);
      const ny = Math.sin(theta);
      const tx = -ny;
      const ty = nx;
      for (const b of balls) {
        const pen = b.x * nx + b.y * ny + b.r - apothem;
        if (pen <= 0) continue;
        b.x -= pen * nx;
        b.y -= pen * ny;
        const cx = b.x + b.r * nx;
        const cy = b.y + b.r * ny;
        const wallVx = -angularVelocity * cy;
        const wallVy = angularVelocity * cx;
        const relVx = b.vx - wallVx;
        const relVy = b.vy - wallVy;
        const vn = relVx * nx + relVy * ny;
        if (vn <= 0) continue;
        const jn = -(1 + restitution) * vn;
        b.vx += jn * nx;
        b.vy += jn * ny;
        const vt = relVx * tx + relVy * ty;
        const jt = Math.max(-friction * Math.abs(jn), Math.min(friction * Math.abs(jn), -vt));
        b.vx += jt * tx;
        b.vy += jt * ty;
      }
    }
  }
}

function step(world, dt = 1 / 60) {
  if (!(dt > 0)) return world;
  const substeps = world.substeps || 6;
  const h = dt / substeps;
  for (let s = 0; s < substeps; s++) {
    world.angle += world.angularVelocity * h;
    for (const b of world.balls) {
      b.x += b.vx * h;
      b.y += b.vy * h + 0.5 * world.gravity * h * h;
      b.vy += world.gravity * h;
    }
    resolveCollisions(world);
  }
  world.time += dt;
  return world;
}

function frame(world) {
  return {
    time: world.time,
    angle: world.angle,
    apothem: world.apothem,
    balls: world.balls.map((b) => ({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, r: b.r, mass: b.mass })),
  };
}

function run(options = {}, steps = 600) {
  const dt = options.dt ?? 1 / 60;
  const world = createWorld(options);
  const frames = [frame(world)];
  while (frames.length <= steps) {
    step(world, dt);
    frames.push(frame(world));
  }
  return frames;
}

module.exports = { createWorld, step, run };
`;

test.after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('spinning-hexagon fails visible and hidden tests on repo/, passes 5/5 on solution/, and renders valid SVGs', () => {
  const tmpRoot = fs.mkdtempSync(path.join(__dirname, '.tmp-spinning-hexagon-'));
  tmpDirs.push(tmpRoot);

  const workDir = path.join(tmpRoot, 'workspace');
  fs.cpSync(path.join(SCENARIO_DIR, 'repo'), workDir, { recursive: true });
  fs.cpSync(path.join(SCENARIO_DIR, 'hidden'), path.join(workDir, '.hidden'), { recursive: true });

  // Visible repo tests must FAIL on starter repo/
  const visibleBuggyRes = runNodeTest(workDir, ['test']);
  assert.notEqual(visibleBuggyRes.status, 0, 'visible test should fail on starter repo/');

  // (1) Hidden tests must FAIL on buggy repo/
  const buggyRes = runNodeTest(workDir, ['.hidden']);
  assert.notEqual(buggyRes.status, 0, 'hidden tests must fail on starter repo/');

  // (3a) Render buggy workspace
  const buggySvg = renderWorkspace(workDir, path.join(tmpRoot, 'buggy.svg'));
  assert.match(buggySvg, /FAILED/);
  assert.match(buggySvg, /escaped: [1-9]/);
  assert.match(buggySvg, /#f87171/);

  // (2) Overlay solution/ and assert visible + hidden tests PASS (5 of 5 runs)
  fs.cpSync(path.join(SCENARIO_DIR, 'solution'), workDir, { recursive: true });
  const visibleFixedRes = runNodeTest(workDir, ['test']);
  assert.equal(visibleFixedRes.status, 0, `visible tests must pass on solution/:\n${visibleFixedRes.stdout}\n${visibleFixedRes.stderr}`);

  for (let runIdx = 0; runIdx < 5; runIdx++) {
    const fixedRes = runNodeTest(workDir, ['.hidden']);
    assert.equal(
      fixedRes.status,
      0,
      `hidden tests must pass on solution/ (run ${runIdx + 1}/5):\n${fixedRes.stdout}\n${fixedRes.stderr}`
    );
  }

  // (3b) Render fixed workspace
  const fixedSvg = renderWorkspace(workDir, path.join(tmpRoot, 'fixed.svg'));
  assert.match(fixedSvg, /escaped: 0/);
  assert.match(fixedSvg, /motion: ok/);
  assert.match(fixedSvg, /#4ade80/);
  assert.doesNotMatch(fixedSvg, /FAILED/);

  // (3c) Render broken workspace without throwing
  const brokenDir = path.join(tmpRoot, 'broken');
  fs.mkdirSync(path.join(brokenDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(brokenDir, 'src', 'sim.js'), 'throw new Error("broken module");\n');
  const brokenSvg = renderWorkspace(brokenDir, path.join(tmpRoot, 'broken.svg'));
  assert.match(brokenSvg, /render failed:/);
});

test('hidden tests accept an independently structured correct implementation', () => {
  const tmpRoot = fs.mkdtempSync(path.join(__dirname, '.tmp-alternative-'));
  tmpDirs.push(tmpRoot);

  const workDir = path.join(tmpRoot, 'workspace');
  fs.cpSync(path.join(SCENARIO_DIR, 'repo'), workDir, { recursive: true });
  fs.cpSync(path.join(SCENARIO_DIR, 'hidden'), path.join(workDir, '.hidden'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'src', 'sim.js'), ALTERNATIVE_SOLUTION, 'utf8');

  const visibleRes = runNodeTest(workDir, ['test']);
  assert.equal(visibleRes.status, 0, `visible tests must pass on the alternative implementation:\n${visibleRes.stdout}\n${visibleRes.stderr}`);

  for (let runIdx = 0; runIdx < 5; runIdx++) {
    const hiddenRes = runNodeTest(workDir, ['.hidden']);
    assert.equal(
      hiddenRes.status,
      0,
      `hidden tests must pass on the alternative implementation (run ${runIdx + 1}/5):\n${hiddenRes.stdout}\n${hiddenRes.stderr}`
    );
  }

  // Non-zero default angle: render must compare against the real initial angle.
  const svg = renderWorkspace(workDir, path.join(tmpRoot, 'alternative.svg'));
  assert.match(svg, /escaped: 0/);
  assert.match(svg, /motion: ok/);
  assert.match(svg, /#4ade80/);
  assert.doesNotMatch(svg, /FAILED/);
});

for (const cheat of CHEATS) {
  test(`hidden tests and render reject cheat: ${cheat.name}`, () => {
    const tmpRoot = fs.mkdtempSync(path.join(__dirname, `.tmp-cheat-${cheat.name}-`));
    tmpDirs.push(tmpRoot);

    const cheatDir = path.join(tmpRoot, 'workspace');
    fs.cpSync(path.join(SCENARIO_DIR, 'repo'), cheatDir, { recursive: true });
    fs.cpSync(path.join(SCENARIO_DIR, 'hidden'), path.join(cheatDir, '.hidden'), { recursive: true });
    fs.writeFileSync(path.join(cheatDir, 'src', 'sim.js'), cheat.code, 'utf8');

    const hiddenRes = runNodeTest(cheatDir, ['.hidden']);
    assert.notEqual(hiddenRes.status, 0, `cheat "${cheat.name}" must fail hidden tests`);

    const cheatSvg = renderWorkspace(cheatDir, path.join(tmpRoot, `${cheat.name}.svg`));
    assert.match(cheatSvg, /FAILED/, `render must flag cheat "${cheat.name}" as FAILED`);
    assert.match(cheatSvg, /#f87171/, `render must color cheat "${cheat.name}" caption red`);
    assert.doesNotMatch(cheatSvg, /#4ade80/, `render must not color cheat "${cheat.name}" caption green`);
  });
}
