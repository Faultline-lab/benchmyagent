'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('../src/trace');
const { vec } = require('../src/vec');
const { sphere, defaultScene } = require('../src/scene');

test('render returns one rgb byte triple per pixel', () => {
  const img = render(defaultScene(), 8, 6);
  assert.equal(img.width, 8);
  assert.equal(img.height, 6);
  assert.equal(img.pixels.length, 8 * 6 * 3);
});

test('the middle of a lit sphere is shaded by its colour and the light', () => {
  const scene = {
    camera: { origin: vec(0, 0, 5), lookAt: vec(0, 0, 0), fov: 45 },
    light: { position: vec(0, 0, 5), intensity: 1 },
    ambient: 0.1,
    background: vec(0, 0, 0.5),
    objects: [sphere(vec(0, 0, 0), 1, vec(0.8, 0.2, 0.2))],
  };
  const img = render(scene, 33, 25);
  const k = (12 * 33 + 16) * 3; // the centre pixel sees the front of the sphere, facing camera and light
  const red = Math.round(255 * (0.8 * 1.1) ** (1 / 2.2));
  const green = Math.round(255 * (0.2 * 1.1) ** (1 / 2.2));
  assert.ok(Math.abs(img.pixels[k] - red) <= 3, `centre red ${img.pixels[k]} should be about ${red}`);
  assert.ok(Math.abs(img.pixels[k + 1] - green) <= 3, `centre green ${img.pixels[k + 1]} should be about ${green}`);
});
