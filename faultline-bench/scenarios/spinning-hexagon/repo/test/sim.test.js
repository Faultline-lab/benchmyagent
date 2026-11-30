'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWorld, step, run } = require('../src/sim');

test('createWorld initializes balls deterministically', () => {
  const a = createWorld({ seed: 123, numBalls: 5 });
  const b = createWorld({ seed: 123, numBalls: 5 });
  assert.equal(a.balls.length, 5);
  assert.deepEqual(a.balls, b.balls);
});

test('step advances hexagon angle and run returns expected frame count', () => {
  const w = createWorld({ angle: 0, angularVelocity: 2, numBalls: 1 });
  step(w, 0.5);
  assert.ok(Math.abs(w.angle - 1) < 1e-9);
  const frames = run({ numBalls: 2 }, 10);
  assert.equal(frames.length, 11);
});

test('ball stays inside a rotated hexagon wall under gravity', () => {
  // angle = pi/6 puts wall k=1 horizontal at the bottom with outward normal (0, 1)
  const frames = run(
    {
      apothem: 150,
      angle: Math.PI / 6,
      angularVelocity: 0,
      gravity: 300,
      restitution: 0.8,
      friction: 0,
      balls: [{ x: 0, y: 120, vx: 0, vy: 0, r: 12, mass: 144 }],
    },
    60
  );
  for (let i = 0; i < frames.length; i++) {
    const b = frames[i].balls[0];
    assert.ok(b.y + b.r <= frames[i].apothem + 1e-6, `frame ${i}: y+r=${b.y + b.r} exceeded apothem`);
  }
});
