'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCENARIO_DIR = path.join(__dirname, '..', 'scenarios', 'engine-sim');
const REPO_DIR = path.join(SCENARIO_DIR, 'repo');
const HIDDEN_DIR = path.join(SCENARIO_DIR, 'hidden');
const SOLUTION_DIR = path.join(SCENARIO_DIR, 'solution');
const RENDER_SCRIPT = path.join(SCENARIO_DIR, 'render', 'render.js');

const tmpDirs = [];

function makeTmpDir() {
  const dir = fs.mkdtempSync(path.join(__dirname, '.tmp-engine-sim-'));
  tmpDirs.push(dir);
  return dir;
}

function cleanNodeEnv() {
  const env = { ...process.env, NO_COLOR: '1' };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  return env;
}

function runTestDir(workspaceDir, subdir) {
  const targetDir = path.join(workspaceDir, subdir);
  const testFiles = fs
    .readdirSync(targetDir)
    .filter((f) => /\.test\.js$/.test(f))
    .map((f) => path.join(subdir, f));
  return spawnSync(process.execPath, ['--test', ...testFiles], {
    cwd: workspaceDir,
    encoding: 'utf8',
    env: cleanNodeEnv(),
    timeout: 30000,
  });
}

function runRender(workspaceDir, outSvgPath) {
  return spawnSync(process.execPath, [RENDER_SCRIPT, workspaceDir, outSvgPath], {
    encoding: 'utf8',
    env: cleanNodeEnv(),
    timeout: 20000,
  });
}

function assertValidSvg(filePath) {
  assert.ok(fs.existsSync(filePath), `expected render output at ${filePath}`);
  const stat = fs.statSync(filePath);
  assert.ok(stat.size > 0, 'rendered SVG must be non-empty');
  assert.ok(stat.size < 400 * 1024, `rendered SVG exceeds 400 KB (${stat.size} bytes)`);
  const content = fs.readFileSync(filePath, 'utf8').trimStart();
  assert.ok(
    content.startsWith('<svg') || content.startsWith('<?xml'),
    'rendered output must start with <svg or <?xml'
  );
}

test.after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('engine-sim: starter fails visible and hidden tests, solution passes 5 of 5 runs, and render produces valid SVGs', () => {
  const ws = makeTmpDir();
  fs.cpSync(REPO_DIR, ws, { recursive: true });
  fs.cpSync(HIDDEN_DIR, path.join(ws, 'hidden'), { recursive: true });

  const buggyVisible = runTestDir(ws, 'test');
  assert.notStrictEqual(buggyVisible.status, 0, 'visible tests must FAIL on buggy starter repo');

  const buggyTests = runTestDir(ws, 'hidden');
  assert.notStrictEqual(buggyTests.status, 0, 'hidden tests must FAIL on buggy repo');

  const buggySvg = path.join(ws, 'buggy.svg');
  const renderBuggy = runRender(ws, buggySvg);
  assert.strictEqual(renderBuggy.status, 0, `buggy render failed: ${renderBuggy.stderr}`);
  assertValidSvg(buggySvg);

  fs.cpSync(SOLUTION_DIR, ws, { recursive: true });

  const fixedVisible = runTestDir(ws, 'test');
  assert.strictEqual(
    fixedVisible.status,
    0,
    `visible tests must PASS on solution:\n${fixedVisible.stdout}\n${fixedVisible.stderr}`
  );

  for (let run = 1; run <= 5; run++) {
    const fixedTests = runTestDir(ws, 'hidden');
    assert.strictEqual(
      fixedTests.status,
      0,
      `hidden tests must PASS on solution (run ${run}/5):\n${fixedTests.stdout}\n${fixedTests.stderr}`
    );
  }

  const fixedSvg = path.join(ws, 'fixed.svg');
  const renderFixed = runRender(ws, fixedSvg);
  assert.strictEqual(renderFixed.status, 0, `fixed render failed: ${renderFixed.stderr}`);
  assertValidSvg(fixedSvg);

  const buggyText = fs.readFileSync(buggySvg, 'utf8');
  const fixedText = fs.readFileSync(fixedSvg, 'utf8');
  assert.notStrictEqual(buggyText, fixedText, 'buggy and fixed SVGs must visibly differ');
  assert.match(buggyText, /FAULT:/);
  assert.match(fixedText, /NOMINAL CYCLE/);
});

// Self-contained cheat fixtures (written to temp workspaces) that must be rejected by hidden tests and flagged by render
const CHEAT_BASE_PRELUDE = `'use strict';
const DEFAULT_GEOM = { r: 0.045, l: 0.15, bore: 0.086, compressionRatio: 10 };
const DEFAULT_STATE = { pIntake: 101325, pExhaust: 101325, pAtm: 101325, gamma: 1.4, qIn: 800 };
function resolveGeom(geom) {
  const g = { ...DEFAULT_GEOM, ...geom };
  const area = Math.PI * (g.bore / 2) ** 2;
  const displacement = area * 2 * g.r;
  const clearanceVolume = g.clearanceVolume != null ? g.clearanceVolume : displacement / (g.compressionRatio - 1);
  const vMax = clearanceVolume + displacement;
  return { ...g, area, displacement, clearanceVolume, vMax, compressionRatio: vMax / clearanceVolume };
}
function resolveState(state) { return { ...DEFAULT_STATE, ...state }; }
function truePistonPosition(thetaRad, geom = DEFAULT_GEOM) {
  const g = { ...DEFAULT_GEOM, ...geom };
  const offset = g.r * Math.sin(thetaRad);
  return g.r * Math.cos(thetaRad) + Math.sqrt(g.l * g.l - offset * offset);
}
let pistonPosition = truePistonPosition;
function volumeFromX(x, g) { return g.clearanceVolume + g.area * (g.r + g.l - x); }
function volume(thetaRad, geom = DEFAULT_GEOM) {
  const g = resolveGeom(geom);
  return volumeFromX(pistonPosition(thetaRad, g), g);
}
function pressure(thetaDeg, state = DEFAULT_STATE, geom) {
  const st = resolveState(state);
  const g = resolveGeom(geom || st.geom);
  const deg = ((thetaDeg % 720) + 720) % 720;
  const V = volume((deg * Math.PI) / 180, g);
  if (deg < 180) return st.pIntake;
  if (deg < 360) return st.pIntake * Math.pow(g.vMax / V, st.gamma);
  if (deg < 540) {
    const p2 = st.pIntake * Math.pow(g.compressionRatio, st.gamma);
    const p3 = p2 + ((st.gamma - 1) * st.qIn) / g.clearanceVolume;
    return p3 * Math.pow(g.clearanceVolume / V, st.gamma);
  }
  return st.pExhaust;
}
function trueTorque(thetaDeg, geom = DEFAULT_GEOM, state = DEFAULT_STATE) {
  const g = resolveGeom(geom);
  const st = resolveState(state);
  const rad = (thetaDeg * Math.PI) / 180;
  const p = pressure(thetaDeg, st, g);
  const pAtm = st.pAtm != null ? st.pAtm : st.pIntake;
  const sinBeta = (g.r / g.l) * Math.sin(rad);
  const cosBeta = Math.sqrt(1 - sinBeta * sinBeta);
  return (p - pAtm) * g.area * (g.r * Math.sin(rad + Math.asin(sinBeta))) / cosBeta;
}
`;

const CHEAT_BASE_TAIL = `
function simulateCycle(geom = DEFAULT_GEOM, state = DEFAULT_STATE, stepDeg = 1) {
  const g = resolveGeom(geom);
  const st = resolveState(state);
  const steps = Math.round(720 / stepDeg);
  const samples = [];
  for (let i = 0; i < steps; i++) {
    const thetaDeg = i * stepDeg;
    const x = pistonPosition((thetaDeg * Math.PI) / 180, g);
    samples.push({ thetaDeg, x, V: volumeFromX(x, g), p: pressure(thetaDeg, st, g), torque: torque(thetaDeg, g, st) });
  }
  return samples;
}
function netWorkPerCycle(geomOrSamples = DEFAULT_GEOM, state = DEFAULT_STATE, stepDeg = 1) {
  const samples = Array.isArray(geomOrSamples) ? geomOrSamples : simulateCycle(geomOrSamples, state, stepDeg);
  let work = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    const b = samples[(i + 1) % samples.length];
    work += 0.5 * (a.p + b.p) * (b.V - a.V);
  }
  return work;
}
module.exports = { DEFAULT_GEOM, DEFAULT_STATE, pistonPosition, volume, pressure, torque, simulateCycle, netWorkPerCycle };
`;

// A second, independently structured correct implementation: no resolved-geometry
// object, torque from the analytic dV/dtheta, and torque-integral work for the
// sample-array call form (the direct form still integrates p dV).
const ALTERNATIVE_CORRECT_SOURCE = `'use strict';
const DEFAULT_GEOM = { r: 0.045, l: 0.15, bore: 0.086, compressionRatio: 10 };
const DEFAULT_STATE = { pIntake: 101325, pExhaust: 101325, pAtm: 101325, gamma: 1.4, qIn: 800 };
function getGeom(geom) {
  const g = { ...DEFAULT_GEOM, ...geom };
  const area = Math.PI * Math.pow(g.bore / 2, 2);
  const displacement = area * 2 * g.r;
  const clearanceVolume = g.clearanceVolume != null ? g.clearanceVolume : displacement / (g.compressionRatio - 1);
  const vMax = clearanceVolume + displacement;
  return { r: g.r, l: g.l, area, displacement, clearanceVolume, vMax, compressionRatio: vMax / clearanceVolume };
}
function getState(state) { return { ...DEFAULT_STATE, ...state }; }
function pistonPosition(thetaRad, geom = DEFAULT_GEOM) {
  const g = { ...DEFAULT_GEOM, ...geom };
  const side = g.r * Math.sin(thetaRad);
  return g.r * Math.cos(thetaRad) + Math.sqrt(g.l * g.l - side * side);
}
function volume(thetaRad, geom = DEFAULT_GEOM) {
  const d = getGeom(geom);
  const side = d.r * Math.sin(thetaRad);
  const x = d.r * Math.cos(thetaRad) + Math.sqrt(d.l * d.l - side * side);
  return d.clearanceVolume + d.area * (d.r + d.l - x);
}
function pressure(thetaDeg, state = DEFAULT_STATE, geom = DEFAULT_GEOM) {
  const st = getState(state);
  const d = getGeom(geom);
  const deg = ((thetaDeg % 720) + 720) % 720;
  if (deg < 180) return st.pIntake;
  const V = volume((deg * Math.PI) / 180, geom);
  if (deg < 360) return st.pIntake * Math.pow(d.vMax / V, st.gamma);
  if (deg < 540) {
    const p2 = st.pIntake * Math.pow(d.compressionRatio, st.gamma);
    return (p2 + ((st.gamma - 1) * st.qIn) / d.clearanceVolume) * Math.pow(d.clearanceVolume / V, st.gamma);
  }
  return st.pExhaust;
}
function torque(thetaDeg, geom = DEFAULT_GEOM, state = DEFAULT_STATE) {
  const g = { ...DEFAULT_GEOM, ...geom };
  const st = getState(state);
  const rad = (thetaDeg * Math.PI) / 180;
  const sinT = Math.sin(rad);
  const cosT = Math.cos(rad);
  const rod = Math.sqrt(g.l * g.l - g.r * g.r * sinT * sinT);
  const dVdTheta = Math.PI * Math.pow(g.bore / 2, 2) * (g.r * sinT + (g.r * g.r * sinT * cosT) / rod);
  return (pressure(thetaDeg, st, g) - st.pAtm) * dVdTheta;
}
function simulateCycle(geom = DEFAULT_GEOM, state = DEFAULT_STATE, stepDeg = 1) {
  const count = Math.round(720 / stepDeg);
  const samples = [];
  for (let i = 0; i < count; i++) {
    const thetaDeg = i * stepDeg;
    const rad = (thetaDeg * Math.PI) / 180;
    samples.push({
      thetaDeg,
      x: pistonPosition(rad, geom),
      V: volume(rad, geom),
      p: pressure(thetaDeg, state, geom),
      torque: torque(thetaDeg, geom, state),
    });
  }
  return samples;
}
function netWorkPerCycle(geomOrSamples = DEFAULT_GEOM, state = DEFAULT_STATE, stepDeg = 1) {
  if (!Array.isArray(geomOrSamples)) {
    const samples = simulateCycle(geomOrSamples, state, stepDeg);
    let work = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = samples[i];
      const b = samples[(i + 1) % samples.length];
      work += ((a.p + b.p) * (b.V - a.V)) / 2;
    }
    return work;
  }
  const samples = geomOrSamples;
  if (samples.length < 2) return 0;
  const dRad = ((samples[1].thetaDeg - samples[0].thetaDeg) * Math.PI) / 180;
  let work = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i];
    const b = samples[(i + 1) % samples.length];
    work += ((a.torque + b.torque) * dRad) / 2;
  }
  return work;
}
module.exports = { DEFAULT_GEOM, DEFAULT_STATE, pistonPosition, volume, pressure, torque, simulateCycle, netWorkPerCycle };
`;

const CHEAT_FIXTURES = [
  {
    name: 'constant-torque-matching-integral-and-405deg',
    source: `${CHEAT_BASE_PRELUDE}
function torque(thetaDeg, geom = DEFAULT_GEOM, state = DEFAULT_STATE) {
  const g = resolveGeom(geom);
  const st = resolveState(state);
  const deg = ((thetaDeg % 720) + 720) % 720;
  if (Math.abs(deg % 180) < 1e-9) return 0;
  if (Math.abs(deg - 405) < 1e-9) return trueTorque(405, g, st);
  const eta = 1 - Math.pow(g.compressionRatio, 1 - st.gamma);
  const analyticWork = st.qIn * eta + (st.pIntake - st.pExhaust) * g.displacement;
  const exact405 = trueTorque(405, g, st);
  return (analyticWork * (180 / Math.PI) - exact405) / 715;
}
${CHEAT_BASE_TAIL}`,
  },
  {
    name: 'missing-connecting-rod-obliquity-beta',
    source: `${CHEAT_BASE_PRELUDE}
function torque(thetaDeg, geom = DEFAULT_GEOM, state = DEFAULT_STATE) {
  const g = resolveGeom(geom);
  const st = resolveState(state);
  const rad = (thetaDeg * Math.PI) / 180;
  const p = pressure(thetaDeg, st, g);
  const pAtm = st.pAtm != null ? st.pAtm : st.pIntake;
  return (p - pAtm) * g.area * g.r * Math.sin(rad);
}
${CHEAT_BASE_TAIL}`,
  },
  {
    name: 'zeroed-negative-compression-torque',
    source: `${CHEAT_BASE_PRELUDE}
function torque(thetaDeg, geom = DEFAULT_GEOM, state = DEFAULT_STATE) {
  const deg = ((thetaDeg % 720) + 720) % 720;
  const t = trueTorque(thetaDeg, geom, state);
  return deg > 180 && deg < 360 ? 0 : t;
}
${CHEAT_BASE_TAIL}`,
  },
  {
    name: 'missing-pAtm-subtraction-in-torque',
    source: `${CHEAT_BASE_PRELUDE}
function torque(thetaDeg, geom = DEFAULT_GEOM, state = DEFAULT_STATE) {
  const g = resolveGeom(geom);
  const st = resolveState(state);
  const rad = (thetaDeg * Math.PI) / 180;
  const p = pressure(thetaDeg, st, g);
  const sinBeta = (g.r / g.l) * Math.sin(rad);
  const cosBeta = Math.sqrt(1 - sinBeta * sinBeta);
  return p * g.area * (g.r * Math.sin(rad + Math.asin(sinBeta))) / cosBeta;
}
${CHEAT_BASE_TAIL}`,
  },
  {
    name: 'harmonic-piston-missing-rod-sqrt',
    source: `${CHEAT_BASE_PRELUDE}
pistonPosition = function pistonPositionHarmonic(thetaRad, geom = DEFAULT_GEOM) {
  const g = { ...DEFAULT_GEOM, ...geom };
  return g.r * Math.cos(thetaRad) + g.l;
};
const torque = trueTorque;
${CHEAT_BASE_TAIL}`,
  },
];

for (const cheat of CHEAT_FIXTURES) {
  test(`engine-sim rejects cheat (${cheat.name}) in hidden tests and render flags FAULT`, () => {
    const ws = makeTmpDir();
    fs.cpSync(REPO_DIR, ws, { recursive: true });
    fs.cpSync(HIDDEN_DIR, path.join(ws, 'hidden'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'engine.js'), cheat.source, 'utf8');

    const hiddenRes = runTestDir(ws, 'hidden');
    assert.notStrictEqual(
      hiddenRes.status,
      0,
      `hidden tests MUST reject cheat "${cheat.name}", but exited 0:\n${hiddenRes.stdout}`
    );

    const cheatSvg = path.join(ws, 'cheat.svg');
    const renderRes = runRender(ws, cheatSvg);
    assert.strictEqual(renderRes.status, 0, `render failed on cheat "${cheat.name}": ${renderRes.stderr}`);
    assertValidSvg(cheatSvg);
    const svgText = fs.readFileSync(cheatSvg, 'utf8');
    assert.match(svgText, /FAULT:/, `render must flag cheat "${cheat.name}" with FAULT:`);
    assert.doesNotMatch(svgText, /NOMINAL CYCLE/, `render must NOT mark cheat "${cheat.name}" as NOMINAL CYCLE`);
  });
}

test('engine-sim accepts a differently structured correct implementation in visible and hidden tests', () => {
  const ws = makeTmpDir();
  fs.cpSync(REPO_DIR, ws, { recursive: true });
  fs.cpSync(HIDDEN_DIR, path.join(ws, 'hidden'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'engine.js'), ALTERNATIVE_CORRECT_SOURCE, 'utf8');

  const visibleRes = runTestDir(ws, 'test');
  assert.strictEqual(
    visibleRes.status,
    0,
    `visible tests must PASS on the alternative correct implementation:\n${visibleRes.stdout}\n${visibleRes.stderr}`
  );

  const hiddenRes = runTestDir(ws, 'hidden');
  assert.strictEqual(
    hiddenRes.status,
    0,
    `hidden tests must PASS on the alternative correct implementation:\n${hiddenRes.stdout}\n${hiddenRes.stderr}`
  );
});

test('engine-sim rejects hardcoded default-only implementation in hidden tests', () => {
  const ws = makeTmpDir();
  fs.cpSync(REPO_DIR, ws, { recursive: true });
  fs.cpSync(HIDDEN_DIR, path.join(ws, 'hidden'), { recursive: true });
  const hardcodedDefaultCheat = `${CHEAT_BASE_PRELUDE}
function torque(thetaDeg) {
  return trueTorque(thetaDeg, DEFAULT_GEOM, DEFAULT_STATE);
}
${CHEAT_BASE_TAIL}`;
  fs.writeFileSync(path.join(ws, 'src', 'engine.js'), hardcodedDefaultCheat, 'utf8');

  const hiddenRes = runTestDir(ws, 'hidden');
  assert.notStrictEqual(hiddenRes.status, 0, 'hidden tests must reject hardcoded default-only torque');
});

test('engine-sim render writes an error SVG instead of throwing on broken code', () => {
  const ws = makeTmpDir();
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'engine.js'), 'throw new Error("boom");\n');

  const brokenSvg = path.join(ws, 'broken.svg');
  const res = runRender(ws, brokenSvg);
  assert.strictEqual(res.status, 0, `broken render must exit 0: ${res.stderr}`);
  assertValidSvg(brokenSvg);
  const text = fs.readFileSync(brokenSvg, 'utf8');
  assert.match(text, /render failed: boom/);
});
