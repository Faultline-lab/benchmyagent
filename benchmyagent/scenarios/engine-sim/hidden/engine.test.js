'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pistonPosition,
  volume,
  pressure,
  torque,
  simulateCycle,
  netWorkPerCycle,
} = require('../src/engine');

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function deriveGeom(geom) {
  const area = Math.PI * (geom.bore / 2) ** 2;
  const displacement = area * 2 * geom.r;
  const clearanceVolume =
    geom.clearanceVolume != null
      ? geom.clearanceVolume
      : displacement / (geom.compressionRatio - 1);
  const vMax = clearanceVolume + displacement;
  const compressionRatio = vMax / clearanceVolume;
  return { area, displacement, clearanceVolume, vMax, compressionRatio };
}

function buildCases() {
  const rng = makeRng(0x5eed2026);
  const between = (lo, hi) => lo + (hi - lo) * rng();
  const cases = [];

  for (let i = 0; i < 4; i++) {
    const r = between(0.028, 0.062);
    const l = r * between(2.3, 4.1);
    const bore = between(0.064, 0.112);
    const compressionRatio = between(8.0, 13.5);
    const pAtm = between(88000, 105000);
    // Alternate throttled, boosted, and backpressure operating regimes
    const pIntake = i === 1 ? pAtm * between(0.55, 0.8) : i === 2 ? pAtm * between(1.25, 1.65) : pAtm * between(0.9, 1.15);
    const pExhaust = i === 2 ? pAtm * between(1.15, 1.35) : pAtm * between(0.98, 1.12);
    const gamma = between(1.3, 1.42);
    const qIn = between(500, 1400);

    cases.push({
      label: `seeded-case-${i}`,
      geom: { r, l, bore, compressionRatio },
      state: { pIntake, pExhaust, pAtm, gamma, qIn },
    });
  }

  // Explicit clearanceVolume override case
  const r = 0.038;
  const l = 0.132;
  const bore = 0.079;
  const area = Math.PI * (bore / 2) ** 2;
  const disp = area * 2 * r;
  cases.push({
    label: 'explicit-clearance-volume',
    geom: { r, l, bore, clearanceVolume: disp / 9.5 },
    state: { pIntake: 78000, pExhaust: 108000, pAtm: 98000, gamma: 1.36, qIn: 760 },
  });

  return cases;
}

const CASES = buildCases();

// Analytic slider-crank derivative for x = r*cos(t) + sqrt(l^2 - r^2*sin^2(t)):
// dx/dt = -(r*sin(t) + r^2*sin(t)*cos(t) / sqrt(l^2 - r^2*sin^2(t))).
// V = clearanceVolume + area * (r + l - x), so dV/dt = -area * dx/dt.
function analyticDVdTheta(thetaRad, geom) {
  const { area } = deriveGeom(geom);
  const sinT = Math.sin(thetaRad);
  const cosT = Math.cos(thetaRad);
  const rod = Math.sqrt(geom.l * geom.l - geom.r * geom.r * sinT * sinT);
  const dxdTheta = -(geom.r * sinT + (geom.r * geom.r * sinT * cosT) / rod);
  return -area * dxdTheta;
}

test('kinematics satisfy slider-crank triangle invariant across seeded geometries and angles', () => {
  const rng = makeRng(0x11223344);
  for (const { label, geom } of CASES) {
    const xTdc = pistonPosition(0, geom);
    const xBdc = pistonPosition(Math.PI, geom);
    assert.ok(Math.abs(xTdc - (geom.r + geom.l)) < 1e-11, `${label}: TDC mismatch`);
    assert.ok(Math.abs(xBdc - (geom.l - geom.r)) < 1e-11, `${label}: BDC mismatch`);
    assert.ok(Math.abs(xTdc - xBdc - 2 * geom.r) < 1e-11, `${label}: stroke != 2r`);

    for (let k = 0; k < 24; k++) {
      const thetaRad = (rng() * 8 - 4) * Math.PI;
      const x = pistonPosition(thetaRad, geom);
      const xc = geom.r * Math.cos(thetaRad);
      const yc = geom.r * Math.sin(thetaRad);
      const rodLenSq = (x - xc) ** 2 + yc ** 2;

      assert.ok(x > xc, `${label}: wrist pin must remain above crank pin`);
      assert.ok(x >= geom.l - geom.r - 1e-12 && x <= geom.r + geom.l + 1e-12, `${label}: x out of bounds`);
      assert.ok(
        Math.abs(rodLenSq - geom.l * geom.l) < 1e-10 * geom.l * geom.l,
        `${label}: rod triangle invariant failed at ${thetaRad}`
      );

      assert.ok(Math.abs(pistonPosition(-thetaRad, geom) - x) < 1e-11, `${label}: symmetry failed`);
      assert.ok(
        Math.abs(pistonPosition(thetaRad + 2 * Math.PI, geom) - x) < 1e-11,
        `${label}: 2pi periodicity failed`
      );
    }
  }
});

test('volume satisfies clearance, displacement, cross-sectional area, and symmetry invariants', () => {
  const rng = makeRng(0x55667788);
  for (const { label, geom } of CASES) {
    const { area, displacement, clearanceVolume, vMax } = deriveGeom(geom);
    const v0 = volume(0, geom);
    const vPi = volume(Math.PI, geom);
    assert.ok(Math.abs(v0 - clearanceVolume) < 1e-12, `${label}: TDC volume != clearanceVolume`);
    assert.ok(Math.abs(vPi - vMax) < 1e-12, `${label}: BDC volume != vMax`);
    assert.ok(Math.abs(vPi - v0 - displacement) < 1e-12, `${label}: V(pi)-V(0) != displacement`);

    const x0 = pistonPosition(0, geom);
    for (let k = 0; k < 20; k++) {
      const thetaRad = (0.15 + rng() * 0.7) * Math.PI + (k % 2) * Math.PI;
      const v = volume(thetaRad, geom);
      const x = pistonPosition(thetaRad, geom);
      const impliedArea = (v - v0) / (x0 - x);
      assert.ok(
        Math.abs(impliedArea - area) / area < 1e-8,
        `${label}: cylinder cross-section area mismatch`
      );
      assert.ok(Math.abs(volume(-thetaRad, geom) - v) < 1e-12, `${label}: volume symmetry failed`);
    }
  }
});

test('Otto-cycle pressure satisfies stroke laws, first law heat addition, and 720-deg periodicity', () => {
  const rng = makeRng(0x99aabbcc);
  for (const { label, geom, state } of CASES) {
    const { clearanceVolume, vMax } = deriveGeom(geom);
    const p2 = state.pIntake * Math.pow(vMax / clearanceVolume, state.gamma);
    const p3 = pressure(360, state, geom);

    // First law at constant-volume TDC combustion: (p3 - p2) * Vc / (gamma - 1) == qIn
    const impliedQIn = ((p3 - p2) * clearanceVolume) / (state.gamma - 1);
    assert.ok(
      Math.abs(impliedQIn - state.qIn) / state.qIn < 1e-6,
      `${label}: combustion energy jump mismatch`
    );

    // Intake stroke (0 <= deg < 180)
    for (const deg of [12, 67.5, 145, -630, 795]) {
      const p = pressure(deg, state, geom);
      assert.ok(Math.abs(p - state.pIntake) / state.pIntake < 1e-6, `${label}: intake pressure at ${deg}`);
    }

    // Compression stroke (180 <= deg < 360): adiabatic invariant p * V^gamma == const
    let prevP = -Infinity;
    for (const deg of [185, 225, 270, 315, 355]) {
      const p = pressure(deg, state, geom);
      const v = volume((deg * Math.PI) / 180, geom);
      const inv = p * Math.pow(v, state.gamma);
      const refInv = state.pIntake * Math.pow(vMax, state.gamma);
      assert.ok(Math.abs(inv - refInv) / refInv < 1e-6, `${label}: compression adiabatic invariant at ${deg}`);
      assert.ok(p > prevP, `${label}: compression pressure must rise monotonically`);
      prevP = p;
    }

    // Power stroke (360 <= deg < 540): adiabatic expansion from p3 * Vc^gamma
    for (let k = 0; k < 6; k++) {
      const deg = 361 + rng() * 175;
      const p = pressure(deg, state, geom);
      const v = volume((deg * Math.PI) / 180, geom);
      const inv = p * Math.pow(v, state.gamma);
      const refInv = p3 * Math.pow(clearanceVolume, state.gamma);
      assert.ok(Math.abs(inv - refInv) / refInv < 1e-6, `${label}: expansion adiabatic invariant at ${deg}`);
      assert.ok(
        Math.abs(pressure(deg + 720, state, geom) - p) / p < 1e-9,
        `${label}: 720-deg periodicity failed`
      );
    }

    // Exhaust stroke (540 <= deg < 720)
    for (const deg of [545, 630, 705, -90, 1350]) {
      const p = pressure(deg, state, geom);
      assert.ok(Math.abs(p - state.pExhaust) / state.pExhaust < 1e-6, `${label}: exhaust pressure at ${deg}`);
    }
  }
});

test('torque matches (p - pAtm) * dV/dtheta across the cycle, geometries, and operating regimes', () => {
  const rng = makeRng(0xdeadbeef);
  for (const { label, geom, state } of CASES) {
    // Dead centers have zero lever arm
    for (const deg of [0, 180, 360, 540, 720, -180]) {
      const t = torque(deg, geom, state);
      assert.ok(Math.abs(t) < 1e-6, `${label}: expected zero torque at dead center ${deg}, got ${t}`);
    }

    // Full-cycle shape check against independent numerical dV/dtheta
    const offset = rng() * 7;
    for (let base = 5; base < 720; base += 15) {
      const deg = base + offset;
      const rad = (deg * Math.PI) / 180;
      const p = pressure(deg, state, geom);
      const dVdTheta = analyticDVdTheta(rad, geom);
      const expected = (p - state.pAtm) * dVdTheta;
      const actual = torque(deg, geom, state);
      const tol = Math.max(1e-4, 1e-3 * Math.abs(expected));
      assert.ok(
        Math.abs(actual - expected) <= tol,
        `${label}: torque mismatch at ${deg.toFixed(2)} deg: got ${actual}, expected ${expected}`
      );
      assert.ok(
        Math.abs(torque(deg - 720, geom, state) - actual) <= tol,
        `${label}: torque 720-deg periodicity failed`
      );
    }

    // Explicit sign checks across strokes (when cylinder pressure exceeds pAtm)
    assert.ok(pressure(325, state, geom) > state.pAtm, `${label}: expected p > pAtm near end of compression`);
    for (const deg of [215, 270, 325]) {
      const p = pressure(deg, state, geom);
      if (p > state.pAtm) {
        assert.ok(torque(deg, geom, state) < 0, `${label}: compression torque at ${deg} deg must be negative when p > pAtm`);
      } else if (p < state.pAtm) {
        assert.ok(torque(deg, geom, state) > 0, `${label}: compression torque at ${deg} deg must be positive when p < pAtm`);
      }
    }
    for (const deg of [395, 450, 505]) {
      assert.ok(torque(deg, geom, state) > 0, `${label}: power torque at ${deg} deg must be positive`);
    }
    if (state.pIntake < state.pAtm - 1000) {
      assert.ok(torque(90, geom, state) < 0, `${label}: throttled intake torque must be negative`);
    } else if (state.pIntake > state.pAtm + 1000) {
      assert.ok(torque(90, geom, state) > 0, `${label}: boosted intake torque must be positive`);
    }
    if (state.pExhaust > state.pAtm + 1000) {
      assert.ok(torque(630, geom, state) < 0, `${label}: backpressure exhaust torque must be negative`);
    }
  }
});

test('simulateCycle and netWorkPerCycle match analytic Otto work and torque integral across step sizes', () => {
  const stepSizes = [0.5, 1, 2, 5];
  for (const { label, geom, state } of CASES) {
    const { displacement, compressionRatio } = deriveGeom(geom);
    const etaOtto = 1 - Math.pow(compressionRatio, 1 - state.gamma);
    const analyticWork = state.qIn * etaOtto + (state.pIntake - state.pExhaust) * displacement;

    for (const stepDeg of stepSizes) {
      const samples = simulateCycle(geom, state, stepDeg);
      const expectedLen = Math.round(720 / stepDeg);
      assert.strictEqual(samples.length, expectedLen, `${label} step=${stepDeg}: sample count`);

      let peak = samples[0];
      let workFromTorque = 0;
      const dThetaRad = (stepDeg * Math.PI) / 180;

      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        assert.ok(Math.abs(s.thetaDeg - i * stepDeg) < 1e-9, `${label} step=${stepDeg}: thetaDeg mismatch`);
        if (s.p > peak.p) peak = s;

        const rad = (s.thetaDeg * Math.PI) / 180;
        const xc = geom.r * Math.cos(rad);
        const yc = geom.r * Math.sin(rad);
        assert.ok(
          Math.abs((s.x - xc) ** 2 + yc ** 2 - geom.l * geom.l) < 1e-9 * geom.l * geom.l,
          `${label} step=${stepDeg}: sample x rod invariant failed at ${s.thetaDeg}`
        );
        assert.ok(
          Math.abs(s.V - volume(rad, geom)) < 1e-11,
          `${label} step=${stepDeg}: sample V mismatch at ${s.thetaDeg}`
        );
        assert.ok(
          Math.abs(s.p - pressure(s.thetaDeg, state, geom)) / s.p < 1e-8,
          `${label} step=${stepDeg}: sample p mismatch at ${s.thetaDeg}`
        );

        const expectedT = (s.p - state.pAtm) * analyticDVdTheta(rad, geom);
        const tTol = Math.max(1e-4, 1e-3 * Math.abs(expectedT));
        assert.ok(
          Math.abs(s.torque - expectedT) <= tTol,
          `${label} step=${stepDeg}: sample torque mismatch at ${s.thetaDeg}`
        );

        const next = samples[(i + 1) % samples.length];
        workFromTorque += 0.5 * (s.torque + next.torque) * dThetaRad;
      }

      assert.ok(
        peak.thetaDeg >= 360 && peak.thetaDeg <= 380,
        `${label} step=${stepDeg}: peak pressure at ${peak.thetaDeg}`
      );

      const workFromSamples = netWorkPerCycle(samples);
      const workDirect = netWorkPerCycle(geom, state, stepDeg);
      // Coarser steps allow more quadrature error; both call forms must still
      // track the analytic Otto work independently (no bit-identical requirement).
      const workTol = 0.025 + 0.005 * stepDeg;
      assert.ok(
        Math.abs(workFromSamples - analyticWork) / analyticWork <= workTol,
        `${label} step=${stepDeg}: netWorkPerCycle(samples) (${workFromSamples.toFixed(3)}) vs analytic (${analyticWork.toFixed(3)}), tol ${workTol}`
      );
      assert.ok(
        Math.abs(workDirect - analyticWork) / analyticWork <= workTol,
        `${label} step=${stepDeg}: netWorkPerCycle(geom, state, step) (${workDirect.toFixed(3)}) vs analytic (${analyticWork.toFixed(3)}), tol ${workTol}`
      );
      assert.ok(
        Math.abs(workFromTorque - workFromSamples) / workFromSamples <= 0.02,
        `${label} step=${stepDeg}: torque integral (${workFromTorque.toFixed(3)}) vs P-V work (${workFromSamples.toFixed(3)})`
      );
    }
  }
});
