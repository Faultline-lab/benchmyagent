'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, step, run } = require('../src/sim');

// Local deterministic PRNG for generating varied test cases (OS-independent).
function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function totalEnergy(frame, gravity) {
  let energy = 0;
  for (const b of frame.balls) {
    energy += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy);
    energy += b.mass * gravity * (frame.apothem - b.y);
  }
  return energy;
}

function totalMomentum(balls) {
  let px = 0;
  let py = 0;
  for (const b of balls) {
    px += b.mass * b.vx;
    py += b.mass * b.vy;
  }
  return { px, py };
}

function totalKinetic(balls) {
  let ke = 0;
  for (const b of balls) {
    ke += 0.5 * b.mass * (b.vx * b.vx + b.vy * b.vy);
  }
  return ke;
}

function minBallGap(balls) {
  let minGap = Infinity;
  for (let i = 0; i < balls.length; i++) {
    for (let j = i + 1; j < balls.length; j++) {
      const gap = Math.hypot(balls[i].x - balls[j].x, balls[i].y - balls[j].y) - (balls[i].r + balls[j].r);
      if (gap < minGap) minGap = gap;
    }
  }
  return minGap;
}

function minPathLength(frames) {
  const n = frames[0].balls.length;
  const paths = new Array(n).fill(0);
  for (let f = 1; f < frames.length; f++) {
    for (let i = 0; i < n; i++) {
      paths[i] += Math.hypot(frames[f].balls[i].x - frames[f - 1].balls[i].x, frames[f].balls[i].y - frames[f - 1].balls[i].y);
    }
  }
  return Math.min(...paths);
}

test('frame schema, time/angle progression, determinism, and seed sensitivity', () => {
  const opts = { seed: 101, numBalls: 4, apothem: 120, angle: 0.25, angularVelocity: -1.7, gravity: 250, restitution: 0.9, friction: 0.2 };
  const framesA = run(opts, 180);
  const framesB = run(opts, 180);
  assert.equal(framesA.length, 181);
  assert.deepEqual(framesA, framesB);

  const dt = 1 / 60;
  for (let i = 0; i < framesA.length; i++) {
    const f = framesA[i];
    assert.equal(typeof f.time, 'number');
    assert.equal(typeof f.angle, 'number');
    assert.equal(f.apothem, 120);
    assert.ok(Math.abs(f.time - i * dt) < 1e-9, `frame ${i}: time=${f.time}`);
    assert.ok(Math.abs(f.angle - (0.25 + i * dt * -1.7)) < 1e-7, `frame ${i}: angle=${f.angle}`);
    assert.equal(f.balls.length, 4);
    for (const b of f.balls) {
      for (const k of ['x', 'y', 'vx', 'vy', 'r', 'mass']) {
        assert.ok(Number.isFinite(b[k]), `frame ${i}: non-finite ${k}`);
      }
      assert.ok(b.r > 0 && b.mass > 0);
    }
  }

  const otherSeed = run({ ...opts, seed: 102 }, 1);
  assert.notDeepEqual(framesA[0].balls, otherSeed[0].balls);

  const coarse = run({ ...opts, dt: 1 / 30 }, 10);
  assert.ok(Math.abs(coarse[10].time - 10 / 30) < 1e-9);
});

test('free-fall ballistic kinematics match analytical gravity across seeded cases', () => {
  const rng = makeRng(7331);
  const dt = 1 / 60;
  const steps = 15;
  const t = steps * dt;

  for (let c = 0; c < 4; c++) {
    const g = 180 + Math.floor(rng() * 340);
    const omega = (rng() - 0.5) * 4;
    const x0 = (rng() - 0.5) * 60;
    const y0 = -220 + rng() * 60;
    const vx0 = (rng() - 0.5) * 100;
    const vy0 = (rng() - 0.5) * 60;
    const r = 8 + Math.floor(rng() * 8);
    const frames = run(
      {
        apothem: 600,
        angle: rng() * Math.PI,
        angularVelocity: omega,
        gravity: g,
        restitution: 0.9,
        friction: 0.3,
        balls: [{ x: x0, y: y0, vx: vx0, vy: vy0, r, mass: r * r }],
      },
      steps
    );
    const b = frames[steps].balls[0];
    const ex = x0 + vx0 * t;
    const ey = y0 + vy0 * t + 0.5 * g * t * t;
    const evy = vy0 + g * t;

    assert.ok(Math.abs(b.x - ex) < 1e-6, `case ${c}: x=${b.x}, expected ${ex}`);
    assert.ok(Math.abs(b.vx - vx0) < 1e-6, `case ${c}: vx=${b.vx}, expected ${vx0}`);
    assert.ok(Math.abs(b.vy - evy) < 1e-6, `case ${c}: vy=${b.vy}, expected ${evy}`);
    // Solution semi-implicit Euler error is <= 0.14 px; limit 0.6 gives > 4x margin.
    assert.ok(Math.abs(b.y - ey) < 0.6, `case ${c}: y=${b.y}, expected ${ey}`);
  }
});

test('balls stay inside rotating walls, avoid overlap, and move over 600 steps for varied seeds, spins, and ball counts', () => {
  const configs = [
    { seed: 101, numBalls: 4, apothem: 120, angularVelocity: -1.7, gravity: 250, restitution: 0.9, friction: 0.2 },
    { seed: 2029, numBalls: 11, apothem: 190, angularVelocity: 2.3, gravity: 420, restitution: 0.75, friction: 0.4 },
    { seed: 8817, numBalls: 6, apothem: 140, angularVelocity: 0.6, gravity: 180, restitution: 0.95, friction: 0.1 },
    { seed: 5503, numBalls: 9, apothem: 165, angularVelocity: -2.5, gravity: 350, restitution: 0.8, friction: 0.3 },
  ];

  for (const cfg of configs) {
    const frames = run(cfg, 600);
    for (let f = 0; f < frames.length; f++) {
      const frame = frames[f];
      for (let k = 0; k < 6; k++) {
        const theta = frame.angle + (k * Math.PI) / 3;
        const nx = Math.cos(theta);
        const ny = Math.sin(theta);
        for (let i = 0; i < frame.balls.length; i++) {
          const b = frame.balls[i];
          const signed = b.x * nx + b.y * ny + b.r;
          assert.ok(
            signed <= frame.apothem + 1e-6,
            `seed=${cfg.seed} frame ${f}, ball ${i}, wall ${k}: signed+r=${signed} > apothem=${frame.apothem}`
          );
        }
      }
      const gap = minBallGap(frame.balls);
      // Solution worst-case overlap across dense clusters is ~0.066 px; 0.5 gives > 7x margin.
      assert.ok(gap >= -0.5, `seed=${cfg.seed} frame ${f}: min ball gap ${gap} < -0.5`);
    }

    const minPath = minPathLength(frames);
    assert.ok(minPath > 100, `seed=${cfg.seed}: balls barely moved (minPath=${minPath})`);
  }
});

test('rotated stationary walls reflect normal velocity by restitution and preserve tangential velocity when friction is 0', () => {
  const cases = [
    { angle: 0.37, k: 0, restitution: 1.0 },
    { angle: 1.15, k: 2, restitution: 0.7 },
    { angle: -0.52, k: 4, restitution: 0.85 },
  ];

  for (const { angle, k, restitution } of cases) {
    const apothem = 160;
    const r = 12;
    const vnIn = 120;
    const vtIn = 65;
    const theta = angle + (k * Math.PI) / 3;
    const nx = Math.cos(theta);
    const ny = Math.sin(theta);
    const tx = -ny;
    const ty = nx;
    const dist0 = apothem - r - 10;

    const w = createWorld({
      apothem,
      angle,
      angularVelocity: 0,
      gravity: 0,
      restitution,
      friction: 0,
      balls: [{ x: dist0 * nx, y: dist0 * ny, vx: vnIn * nx + vtIn * tx, vy: vnIn * ny + vtIn * ty, r, mass: 144 }],
    });

    for (let i = 0; i < 15; i++) step(w, 1 / 60);
    const b = w.balls[0];
    const vnOut = b.vx * nx + b.vy * ny;
    const vtOut = b.vx * tx + b.vy * ty;
    assert.ok(Math.abs(vnOut - -restitution * vnIn) < 1e-4, `angle=${angle} k=${k}: vnOut=${vnOut}`);
    assert.ok(Math.abs(vtOut - vtIn) < 1e-4, `angle=${angle} k=${k}: vtOut=${vtOut}`);
    const normPos = b.x * nx + b.y * ny;
    assert.ok(normPos < apothem - r - 2, `ball did not bounce inward from rotated wall: normPos=${normPos}`);
  }
});

test('moving walls impart tangential velocity via contact velocity and friction', () => {
  // 1. Resting/sliding on moving bottom wall (gravity > apothem * omega^2 keeps contact)
  for (const [omega, apothem, r] of [[1.1, 150, 12], [-1.2, 160, 12]]) {
    const w = createWorld({
      apothem,
      angle: Math.PI / 6,
      angularVelocity: omega,
      gravity: 480,
      restitution: 0,
      friction: 0.5,
      balls: [{ x: 0, y: apothem - r, vx: 0, vy: 0, r, mass: r * r }],
    });
    for (let i = 0; i < 10; i++) step(w, 1 / 60);
    const expectedSign = Math.sign(-omega);
    assert.ok(
      w.balls[0].vx * expectedSign > 1.0,
      `omega=${omega}: expected vx in direction ${expectedSign}, got ${w.balls[0].vx}`
    );
  }

  // 2. Oblique impact on rotating wall at arbitrary angle matches rigid-wall Coulomb impulse
  const cases = [
    { angle: 0.43, k: 2, omega: 1.6, restitution: 0.75, friction: 0.4 },
    { angle: -0.81, k: 5, omega: -1.6, restitution: 0.75, friction: 0.4 },
    { angle: 1.9, k: 1, omega: 2.1, restitution: 0.8, friction: 0.35 },
  ];
  for (const { angle, k, omega, restitution, friction } of cases) {
    const apothem = 160;
    const r = 12;
    const th = angle + (k * Math.PI) / 3;
    const nx = Math.cos(th);
    const ny = Math.sin(th);
    const tx = -ny;
    const ty = nx;
    const d = apothem - r;
    const vx0 = 140 * nx + 20 * tx;
    const vy0 = 140 * ny + 20 * ty;

    const w = createWorld({
      apothem,
      angle,
      angularVelocity: omega,
      gravity: 0,
      restitution,
      friction,
      balls: [{ x: d * nx, y: d * ny, vx: vx0, vy: vy0, r, mass: 144 }],
    });
    step(w, 1 / 60);

    const cx = apothem * nx;
    const cy = apothem * ny;
    const vwx = -omega * cy;
    const vwy = omega * cx;
    const rvx = vx0 - vwx;
    const rvy = vy0 - vwy;
    const rvn = rvx * nx + rvy * ny;
    const rvt = rvx * tx + rvy * ty;
    const jn = -(1 + restitution) * rvn;
    const jt = Math.max(-friction * Math.abs(jn), Math.min(friction * Math.abs(jn), -rvt));
    const evx = vx0 + jn * nx + jt * tx;
    const evy = vy0 + jn * ny + jt * ty;

    const err = Math.hypot(w.balls[0].vx - evx, w.balls[0].vy - evy);
    // Solution deviation from t=0 impulse due to substep wall rotation is <= 2.6 px/s; 12 gives > 4.5x margin.
    assert.ok(err < 12, `omega=${omega} k=${k}: moving-wall bounce error ${err} >= 12`);
  }
});

test('pairwise ball collisions satisfy momentum conservation and independent scattering laws', () => {
  // 1. Diagonal head-on equal-mass swap with restitution: 1
  {
    const ux = Math.cos(0.6);
    const uy = Math.sin(0.6);
    const w = createWorld({
      apothem: 300,
      angle: 0,
      angularVelocity: 0,
      gravity: 0,
      restitution: 1,
      friction: 0,
      balls: [
        { x: -35 * ux, y: -35 * uy, vx: 90 * ux, vy: 90 * uy, r: 12, mass: 144 },
        { x: 35 * ux, y: 35 * uy, vx: -50 * ux, vy: -50 * uy, r: 12, mass: 144 },
      ],
    });
    for (let i = 0; i < 60; i++) step(w, 1 / 60);
    assert.ok(Math.hypot(w.balls[0].vx - -50 * ux, w.balls[0].vy - -50 * uy) < 1e-4);
    assert.ok(Math.hypot(w.balls[1].vx - 90 * ux, w.balls[1].vy - 90 * uy) < 1e-4);
  }

  // 2. Oblique unequal-mass 2-ball collisions compared to analytical ray-circle scattering
  for (const restitution of [1.0, 0.75]) {
    const b1 = { x: -30, y: -15, vx: 90, vy: 40, r: 12, mass: 144 };
    const b2 = { x: 25, y: 12, vx: -50, vy: -20, r: 16, mass: 256 };
    const w = createWorld({
      apothem: 500,
      angle: 0,
      angularVelocity: 0,
      gravity: 0,
      restitution,
      friction: 0,
      balls: [{ ...b1 }, { ...b2 }],
    });
    const p0 = totalMomentum(w.balls);
    const k0 = totalKinetic(w.balls);

    for (let i = 0; i < 60; i++) step(w, 1 / 60);
    const p1 = totalMomentum(w.balls);
    const k1 = totalKinetic(w.balls);

    // Solution momentum error is ~4e-12; 1e-6 leaves a > 2e5x margin.
    assert.ok(Math.hypot(p1.px - p0.px, p1.py - p0.py) < 1e-6, 'momentum not conserved');
    if (restitution === 1) {
      // Solution relative energy change is 0 (elastic); 1e-6 leaves a large margin.
      assert.ok(Math.abs(k1 - k0) / k0 < 1e-6, `elastic collision energy changed: ${k0} -> ${k1}`);
    } else {
      // Both implementations measure k1/k0 = 0.568; requiring 10% loss gives > 4x margin.
      assert.ok(k1 < k0 * 0.9, `inelastic collision did not dissipate energy: ${k0} -> ${k1}`);
    }

    const rx = b2.x - b1.x;
    const ry = b2.y - b1.y;
    const dvx = b2.vx - b1.vx;
    const dvy = b2.vy - b1.vy;
    const R = b1.r + b2.r;
    const A = dvx * dvx + dvy * dvy;
    const B = 2 * (rx * dvx + ry * dvy);
    const C = rx * rx + ry * ry - R * R;
    const tHit = (-B - Math.sqrt(B * B - 4 * A * C)) / (2 * A);
    const nx = (rx + dvx * tHit) / R;
    const ny = (ry + dvy * tHit) / R;
    const vn = dvx * nx + dvy * ny;
    const inv1 = 1 / b1.mass;
    const inv2 = 1 / b2.mass;
    const j = (-(1 + restitution) * vn) / (inv1 + inv2);
    const ev1x = b1.vx - j * nx * inv1;
    const ev1y = b1.vy - j * ny * inv1;
    const ev2x = b2.vx + j * nx * inv2;
    const ev2y = b2.vy + j * ny * inv2;

    const e1 = Math.hypot(w.balls[0].vx - ev1x, w.balls[0].vy - ev1y);
    const e2 = Math.hypot(w.balls[1].vx - ev2x, w.balls[1].vy - ev2y);
    // Solution substep discretization error is <= 0.19 px/s; limit 1.0 gives > 5x margin.
    assert.ok(e1 < 1.0 && e2 < 1.0, `restitution=${restitution}: scattering error (${e1}, ${e2})`);
  }

  // 3. Multi-ball free-space cluster conserves momentum and energy without overlapping
  {
    const cluster = [
      { x: -45, y: -10, vx: 80, vy: 20, r: 10, mass: 100 },
      { x: 40, y: -12, vx: -75, vy: 25, r: 14, mass: 196 },
      { x: 0, y: 40, vx: 10, vy: -85, r: 12, mass: 144 },
      { x: -20, y: -45, vx: 35, vy: 70, r: 11, mass: 121 },
      { x: 35, y: 35, vx: -60, vy: -55, r: 13, mass: 169 },
      { x: 0, y: 0, vx: -15, vy: 15, r: 12, mass: 144 },
    ];
    const w = createWorld({ apothem: 600, angle: 0, angularVelocity: 0, gravity: 0, restitution: 1, friction: 0, balls: cluster });
    const p0 = totalMomentum(w.balls);
    const k0 = totalKinetic(w.balls);
    for (let i = 0; i < 60; i++) step(w, 1 / 60);
    const p1 = totalMomentum(w.balls);
    const k1 = totalKinetic(w.balls);
    // Solution momentum error is ~4e-12; 1e-6 leaves a > 2e5x margin.
    assert.ok(Math.hypot(p1.px - p0.px, p1.py - p0.py) < 1e-6);
    // Solution relative energy change is 0 (elastic); 1e-5 leaves a large margin.
    assert.ok(Math.abs(k1 - k0) / k0 < 1e-5);
    // Solution cluster gap is +7.5 px; worst dense-config overlap is 0.066 px. 0.5 gives > 7x margin.
    assert.ok(minBallGap(w.balls) >= -0.5);
    const totalDeltaV = w.balls.reduce((s, b, idx) => s + Math.hypot(b.vx - cluster[idx].vx, b.vy - cluster[idx].vy), 0);
    assert.ok(totalDeltaV > 100, `cluster collisions did not alter velocities (deltaV=${totalDeltaV})`);
  }
});

test('zero-spin mechanical energy obeys restitution and spin direction transfers angular momentum', () => {
  const gravity = 320;
  for (const seed of [313, 7741]) {
    for (const restitution of [1, 0.75]) {
      const frames = run({ seed, numBalls: 7, apothem: 150, angularVelocity: 0, restitution, friction: 0, gravity }, 600);
      const e0 = totalEnergy(frames[0], gravity);
      for (let f = 1; f < frames.length; f++) {
        const e = totalEnergy(frames[f], gravity);
        // Solution max ratio is 1.000; velocity-Verlet + projection measures 1.014, so 1.05 gives > 3x margin.
        assert.ok(e <= e0 * 1.05, `seed=${seed} restitution=${restitution} frame=${f}: ${e} > 1.05 * ${e0}`);
      }
      assert.ok(minPathLength(frames) > 100, `seed=${seed} restitution=${restitution}: frozen`);
      if (restitution === 0.75) {
        const eEnd = totalEnergy(frames[frames.length - 1], gravity);
        assert.ok(eEnd < e0 * 0.75, `seed=${seed} restitution=0.75 did not dissipate enough energy (${eEnd} vs ${e0})`);
      }
    }
  }

  // Normalise by total ball mass so any positive mass convention is accepted.
  const meanAngMomPerMass = (angularVelocity) => {
    const frames = run({ seed: 619, numBalls: 6, apothem: 150, angularVelocity, gravity: 300, restitution: 0.85, friction: 0.35 }, 600);
    let sum = 0;
    let totalMass = 0;
    for (let f = 400; f < frames.length; f++) {
      for (const b of frames[f].balls) {
        sum += b.mass * (b.x * b.vy - b.y * b.vx);
        totalMass += b.mass;
      }
    }
    return sum / totalMass;
  };

  const posL = meanAngMomPerMass(2.2);
  const negL = meanAngMomPerMass(-2.2);
  // Solution measures ~4.7e4 and ~-5.0e4 px^2/s; 1e4 gives > 4x margin.
  assert.ok(posL > 1e4, `expected positive angular momentum per mass for +spin, got ${posL}`);
  assert.ok(negL < -1e4, `expected negative angular momentum per mass for -spin, got ${negL}`);
});
