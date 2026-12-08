'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_GEOM,
  DEFAULT_STATE,
  pistonPosition,
  volume,
  pressure,
  torque,
  simulateCycle,
  netWorkPerCycle,
} = require('../src/engine');

test('pistonPosition places TDC at r + l and BDC at l - r', () => {
  const tdc = pistonPosition(0, DEFAULT_GEOM);
  const bdc = pistonPosition(Math.PI, DEFAULT_GEOM);
  assert.ok(Math.abs(tdc - (DEFAULT_GEOM.r + DEFAULT_GEOM.l)) < 1e-12);
  assert.ok(Math.abs(bdc - (DEFAULT_GEOM.l - DEFAULT_GEOM.r)) < 1e-12);
});

test('volume increases from TDC to BDC', () => {
  assert.ok(volume(Math.PI, DEFAULT_GEOM) > volume(0, DEFAULT_GEOM));
});

test('cycle produces positive net work', () => {
  const samples = simulateCycle(DEFAULT_GEOM, DEFAULT_STATE, 1);
  const work = netWorkPerCycle(samples);
  assert.ok(work > 0, `expected positive net work, got ${work}`);
});

test('torque includes connecting-rod obliquity on the compression stroke', () => {
  const thetaRad = (225 * Math.PI) / 180;
  const sin = Math.sin(thetaRad);
  const cos = Math.cos(thetaRad);
  const area = Math.PI * (DEFAULT_GEOM.bore / 2) ** 2;
  const dVdTheta =
    area *
    (DEFAULT_GEOM.r * sin +
      (DEFAULT_GEOM.r ** 2 * sin * cos) / Math.sqrt(DEFAULT_GEOM.l ** 2 - DEFAULT_GEOM.r ** 2 * sin ** 2));
  const expected = (pressure(225, DEFAULT_STATE, DEFAULT_GEOM) - DEFAULT_STATE.pAtm) * dVdTheta;
  const actual = torque(225, DEFAULT_GEOM, DEFAULT_STATE);
  assert.ok(
    Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)),
    `torque at 225 deg must equal (p - pAtm) * dV/dtheta including rod obliquity; got ${actual}, expected ${expected}`
  );
  assert.ok(actual < 0, 'compression torque must be negative when cylinder pressure exceeds pAtm');
  assert.ok(torque(450, DEFAULT_GEOM, DEFAULT_STATE) > 0, 'power-stroke torque must be positive');
});
