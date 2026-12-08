'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { render, shade, intersectSphere, intersectPlane, normalAt, primaryRay } = require('../src/trace');
const { vec, add, sub, scale, cross, dot, length, normalize, reflect } = require('../src/vec');
const { defaultScene, sphere, plane } = require('../src/scene');

const GAMMA = 2.2;
const W = 64;
const H = 48;

// Every expected value below is computed here from the geometry and the shading rules in
// TASK.md; nothing is imported from solution/. The reference solution matches these values
// exactly on the seeded inputs, so the few-step 8-bit limits leave headroom for a correct
// implementation that rounds in a different order.
const sRGB = (x) => Math.round(255 * Math.min(1, Math.max(0, x)) ** (1 / GAMMA));
const close = (a, b, eps = 1e-9, msg) =>
  assert.ok(Math.abs(a - b) <= eps, msg || `${a} != ${b} (tolerance ${eps})`);

// Independent camera model: origin -> lookAt, vertical fov in degrees, +y up, pixel centres,
// row 0 at the top.
function cameraRay(camera, width, height, i, j) {
  const forward = normalize(sub(camera.lookAt, camera.origin));
  const right = normalize(cross(forward, vec(0, 1, 0)));
  const up = cross(right, forward);
  const h = Math.tan((camera.fov * Math.PI) / 360);
  const u = ((2 * (i + 0.5)) / width - 1) * h * (width / height);
  const v = (1 - (2 * (j + 0.5)) / height) * h;
  return normalize(add(forward, add(scale(right, u), scale(up, v))));
}

// Independent ray-sphere intersection (analytic quadratic), used to decide expected hits.
function raySphere(origin, dir, s) {
  const oc = sub(origin, s.center);
  const b = dot(oc, dir);
  const c = dot(oc, oc) - s.radius * s.radius;
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  const root = Math.sqrt(disc);
  const t1 = -b - root;
  if (t1 > 0) return t1;
  const t2 = -b + root;
  return t2 > 0 ? t2 : Infinity;
}

// True when the open segment a -> b passes through the sphere (independent of the tracer).
function segmentBlocked(a, b, s) {
  const ab = sub(b, a);
  const len = length(ab);
  const dir = scale(ab, 1 / len);
  const t = raySphere(a, dir, s);
  return t > 1e-6 && t < len - 1e-6;
}

function hitPixel(scene, i, j, width, height) {
  const o = scene.camera.origin;
  const d = cameraRay(scene.camera, width, height, i, j);
  const s = scene.objects[0];
  const t = raySphere(o, d, s);
  return t === Infinity ? null : { d, t, p: add(o, scale(d, t)) };
}

function expectedSpherePixel(scene, p, s) {
  const n = scale(sub(p, s.center), 1 / s.radius);
  const l = normalize(sub(scene.light.position, p));
  const ndl = dot(n, l);
  const factor =
    ndl > 0 ? scene.ambient + scene.light.intensity * ndl : scene.ambient;
  return [sRGB(s.color.x * factor), sRGB(s.color.y * factor), sRGB(s.color.z * factor)];
}

// mulberry32: deterministic, integer-only, identical on every OS.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = (rng, lo, hi) => lo + (hi - lo) * rng();
const color = (rng) => vec(rand(rng, 0.2, 0.9), rand(rng, 0.2, 0.9), rand(rng, 0.2, 0.9));

function randomSphereScene(seed) {
  const rng = seeded(seed);
  const radius = rand(rng, 0.55, 1.15);
  const center = vec(rand(rng, -1.5, 1.5), rand(rng, -0.8, 1.2), rand(rng, -0.4, 0.4));
  const lightPos = vec(rand(rng, -4, 4), rand(rng, 3, 6), rand(rng, 2, 5));
  return {
    camera: { origin: vec(0, 0.3, 6), lookAt: vec(0, 0.2, 0), fov: 45 },
    light: { position: lightPos, intensity: rand(rng, 0.7, 1.2) },
    ambient: rand(rng, 0.05, 0.2),
    background: vec(rand(rng, 0.02, 0.2), rand(rng, 0.05, 0.3), rand(rng, 0.2, 0.6)),
    objects: [sphere(center, radius, color(rng))],
  };
}

const defaultImage = render(defaultScene(), W, H);

test('ray-sphere distances: nearest positive hit, exit from inside, Infinity on a miss or a sphere behind', () => {
  const s = { type: 'sphere', center: vec(1, -2, 0.5), radius: 1.5 };
  const origin = vec(4, 3, 5);
  const dir = normalize(sub(s.center, origin));
  close(intersectSphere(origin, dir, s), length(sub(s.center, origin)) - s.radius, 1e-9);

  const inside = { type: 'sphere', center: vec(0, 0, 0), radius: 2 };
  close(intersectSphere(vec(0, 0, 0), vec(1, 0, 0), inside), 2, 1e-9);

  assert.equal(intersectSphere(vec(0, 3, 5), vec(0, 0, -1), inside), Infinity);
  assert.equal(intersectSphere(vec(0, 0, 5), vec(0, 0, 1), inside), Infinity);
});

test('ray-plane distances: hit, parallel and behind', () => {
  const p = plane(vec(0, 1, 0), vec(0, 2, 1), vec(1, 1, 1));
  const origin = vec(0.5, 3, -1);
  const dir = normalize(vec(1, -1, 0.5));
  const expected = dot(sub(p.point, origin), p.normal) / dot(dir, p.normal);
  close(intersectPlane(origin, dir, p), expected, 1e-9);
  assert.equal(intersectPlane(vec(0, 2, 0), vec(1, 0, 0), p), Infinity);
  assert.equal(intersectPlane(vec(0, 2, 0), vec(0, 1, 0), p), Infinity);
});

test('sphere normals are unit length, point outward, and plane normals stay unit', () => {
  const s = { type: 'sphere', center: vec(1, 2, 3), radius: 2.5 };
  const dir = normalize(vec(3, -2, 5));
  const n = normalAt(s, add(s.center, scale(dir, s.radius)));
  close(length(n), 1, 1e-9, `sphere normal length ${length(n)}`);
  close(n.x, dir.x, 1e-9);
  close(n.y, dir.y, 1e-9);
  close(n.z, dir.z, 1e-9);

  const q = plane(vec(0, 1, 0), vec(0, 3, 0), vec(1, 1, 1));
  const pn = normalAt(q, vec(4, 1, -2));
  close(length(pn), 1, 1e-9);
  close(pn.x, 0, 1e-9);
  close(pn.y, 1, 1e-9);
  close(pn.z, 0, 1e-9);
});

test('reflect mirrors a unit direction across a unit normal: normal part flips, tangent part stays', () => {
  const d = normalize(vec(1, -2, 0.5));
  const n = normalize(vec(-0.3, 1, 0.2));
  const r = reflect(d, n);
  const dn = dot(d, n);
  close(length(r), length(d), 1e-9);
  close(dot(r, n), -dn, 1e-9, 'normal component must change sign');
  const tangent = sub(d, scale(n, dn));
  close(dot(r, tangent), dot(d, tangent), 1e-9, 'tangent component must be unchanged');
  close(dot(sub(r, tangent), n), -dn, 1e-9, 'only the normal component changes');
  close(r.x, d.x - 2 * dn * n.x, 1e-9);
  close(r.y, d.y - 2 * dn * n.y, 1e-9);
  close(r.z, d.z - 2 * dn * n.z, 1e-9);
  const back = reflect(r, n);
  close(back.x, d.x, 1e-9);
  close(back.y, d.y, 1e-9);
  close(back.z, d.z, 1e-9);

  // Simple slope: incoming (0.6, -0.8, 0) on a floor normal (0, 1, 0) leaves as (0.6, 0.8, 0).
  const floorBounce = reflect(vec(0.6, -0.8, 0), vec(0, 1, 0));
  close(floorBounce.x, 0.6, 1e-12);
  close(floorBounce.y, 0.8, 1e-12);
  close(floorBounce.z, 0, 1e-12);
});

test('primaryRay matches the stated camera convention at several pixels', () => {
  const camera = { origin: vec(-1.3, 2.4, 5.2), lookAt: vec(0.4, 0.3, -0.5), fov: 58 };
  for (const [i, j] of [[0, 0], [7, 3], [37, 11], [63, 47]]) {
    const got = primaryRay(camera, W, H, i, j);
    const want = cameraRay(camera, W, H, i, j);
    close(got.x, want.x, 1e-12);
    close(got.y, want.y, 1e-12);
    close(got.z, want.z, 1e-12);
  }
});

test('shading: object colour times (ambient + intensity * max(0, n.l)), ambient only on the dark side', () => {
  const s = sphere(vec(0.4, 0.5, -0.2), 0.9, vec(0.7, 0.4, 0.2));
  const scene = {
    camera: { origin: vec(0, 0, 5), lookAt: vec(0, 0, 0), fov: 45 },
    light: { position: vec(-3, 4, 2), intensity: 0.8 },
    ambient: 0.15,
    background: vec(0, 0, 0),
    objects: [s],
  };
  for (let a = -0.5; a <= 0.5; a += 0.1) {
    for (let b = -0.5; b <= 0.5; b += 0.1) {
      const n = normalize(vec(1 + a, 0.2 + b, 0.6));
      const p = add(s.center, scale(n, s.radius));
      const c = shade(scene, add(p, scale(n, 4)), scale(n, -1));
      const want = expectedSpherePixel(scene, p, s);
      // Compare in 8-bit steps so rounding is not the subject of this test.
      assert.ok(Math.abs(sRGB(c.x) - want[0]) <= 4, `red ${sRGB(c.x)} vs ${want[0]}`);
      assert.ok(Math.abs(sRGB(c.y) - want[1]) <= 4, `green ${sRGB(c.y)} vs ${want[1]}`);
      assert.ok(Math.abs(sRGB(c.z) - want[2]) <= 4, `blue ${sRGB(c.z)} vs ${want[2]}`);
    }
  }

  // A point facing away from the light gets exactly the ambient term, never a negative term.
  const dark = add(s.center, scale(normalize(vec(-1, -1, -0.2)), s.radius));
  const c = shade(scene, add(dark, scale(normalize(vec(-1, -1, -0.2)), 3)), normalize(vec(1, 1, 0.2)));
  close(c.x, s.color.x * scene.ambient, 1e-9);
  close(c.y, s.color.y * scene.ambient, 1e-9);
  close(c.z, s.color.z * scene.ambient, 1e-9);
});

test('floor shadow follows the light: independent geometry decides lit vs shadowed', () => {
  const floor = plane(vec(0, 0, 0), vec(0, 1, 0), vec(0.6, 0.65, 0.7));
  const ball = sphere(vec(0, 0.7, 0), 0.6, vec(0.9, 0.2, 0.1));
  const lights = [vec(-3, 5, 2), vec(3, 5, -1), vec(2, 4, 3)];
  for (const lightPos of lights) {
    const scene = {
      camera: { origin: vec(0, 2, 5), lookAt: vec(0, 0, 0), fov: 45 },
      light: { position: lightPos, intensity: 1 },
      ambient: 0.1,
      background: vec(0, 0, 0),
      objects: [floor, ball],
    };
    const n = vec(0, 1, 0);
    let shadowed = 0;
    let lit = 0;
    for (let x = -3; x <= 3; x += 0.25) {
      for (let z = -3; z <= 3; z += 0.25) {
        // Skip points under the ball (the downward ray would hit the ball, not the floor)
        // and points near the shadow edge, where the tracer's bias may legitimately switch.
        const p = vec(x, 0, z);
        if (Math.hypot(x - ball.center.x, z - ball.center.z) < ball.radius + 0.05) continue;
        const toLight = sub(lightPos, p);
        const along = dot(toLight, normalize(toLight));
        const closest = sub(toLight, scale(normalize(toLight), along));
        if (Math.abs(length(closest) - ball.radius) < 0.08) continue;

        const c = shade(scene, vec(x, 1, z), vec(0, -1, 0));
        const blocked = segmentBlocked(p, lightPos, ball);
        const l = normalize(toLight);
        const factor = blocked ? scene.ambient : scene.ambient + scene.light.intensity * Math.max(0, dot(n, l));
        if (blocked) shadowed++;
        else lit++;
        close(c.x, floor.color.x * factor, 1e-9, `red at (${x}, ${z}) light ${JSON.stringify(lightPos)} blocked=${blocked}`);
        close(c.y, floor.color.y * factor, 1e-9);
        close(c.z, floor.color.z * factor, 1e-9);
      }
    }
    assert.ok(shadowed > 5, `light ${JSON.stringify(lightPos)}: only ${shadowed} shadowed floor points`);
    assert.ok(lit > 5, `light ${JSON.stringify(lightPos)}: only ${lit} lit floor points`);
  }
});

test('empty scene renders the background everywhere as an sRGB byte triple per pixel', () => {
  const bg = vec(0.05, 0.4, 0.8);
  const scene = {
    camera: { origin: vec(2, 1, 4), lookAt: vec(0, 0.2, 0), fov: 50 },
    light: { position: vec(0, 5, 1), intensity: 1 },
    ambient: 0.1,
    background: bg,
    objects: [],
  };
  const img = render(scene, 37, 23);
  assert.equal(img.width, 37);
  assert.equal(img.height, 23);
  assert.ok(img.pixels instanceof Uint8Array, 'pixels must be a Uint8Array');
  assert.equal(img.pixels.length, 37 * 23 * 3);
  const want = [sRGB(bg.x), sRGB(bg.y), sRGB(bg.z)];
  for (let k = 0; k < img.pixels.length; k += 3) {
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(img.pixels[k + c] - want[c]) <= 1, `pixel ${k / 3} channel ${c}: ${img.pixels[k + c]} vs ${want[c]}`);
    }
  }
});

test('render uses the scene it is given: five seeded single-sphere scenes, different positions and colours', () => {
  for (const seed of [11, 29, 47, 83, 131]) {
    const scene = randomSphereScene(seed);
    const img = render(scene, W, H);
    const s = scene.objects[0];
    let hits = 0;
    let misses = 0;
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const o = scene.camera.origin;
        const d = cameraRay(scene.camera, W, H, i, j);
        const t = raySphere(o, d, s);
        const k = (j * W + i) * 3;

        // Only assert pixels clearly inside or clearly outside the silhouette.
        const centreToRay = dot(sub(s.center, o), d);
        const perpendicular =
          centreToRay > 0 ? length(sub(s.center, add(o, scale(d, centreToRay)))) : Infinity;

        if (t !== Infinity && perpendicular < s.radius - 0.08) {
          const p = add(o, scale(d, t));
          const n = scale(sub(p, s.center), 1 / s.radius);
          const ndl = dot(n, normalize(sub(scene.light.position, p)));
          if (Math.abs(ndl) < 0.05) continue; // terminator: either side is defensible
          const want = expectedSpherePixel(scene, p, s);
          for (let c = 0; c < 3; c++) {
            assert.ok(
              Math.abs(img.pixels[k + c] - want[c]) <= 4,
              `seed ${seed} pixel ${i},${j} channel ${c}: ${img.pixels[k + c]} vs ${want[c]}`
            );
          }
          hits++;
        } else if (t === Infinity && perpendicular > s.radius + 0.08) {
          const want = [sRGB(scene.background.x), sRGB(scene.background.y), sRGB(scene.background.z)];
          for (let c = 0; c < 3; c++) {
            assert.ok(
              Math.abs(img.pixels[k + c] - want[c]) <= 2,
              `seed ${seed} background pixel ${i},${j} channel ${c}: ${img.pixels[k + c]} vs ${want[c]}`
            );
          }
          misses++;
        }
      }
    }
    assert.ok(hits > 40, `seed ${seed}: only ${hits} clear sphere pixels`);
    assert.ok(misses > 500, `seed ${seed}: only ${misses} clear background pixels`);
  }
});

test('row 0 is the top: a sphere above the look-at point lands in the upper half', () => {
  const scene = {
    camera: { origin: vec(0, 0, 5), lookAt: vec(0, 0, 0), fov: 45 },
    light: { position: vec(0, 0, 5), intensity: 1 },
    ambient: 0.1,
    background: vec(0, 0, 0.3),
    objects: [sphere(vec(0, 1, 0), 0.5, vec(0, 0.8, 0.1))],
  };
  const img = render(scene, W, H);
  const top = (10 * W + 32) * 3;
  const bottom = (40 * W + 32) * 3;
  assert.ok(hitPixel(scene, 32, 10, W, H) !== null, 'upper pixel should hit the sphere');
  assert.equal(hitPixel(scene, 32, 40, W, H), null, 'lower pixel should miss the sphere');
  assert.ok(img.pixels[top + 1] > img.pixels[top] + 20, `upper pixel ${Array.from(img.pixels.slice(top, top + 3))} should be green`);
  const bg = [sRGB(0), sRGB(0), sRGB(0.3)];
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(img.pixels[bottom + c] - bg[c]) <= 2, `lower pixel channel ${c}: ${img.pixels[bottom + c]} vs ${bg[c]}`);
  }
});

test('mirror ball shows the reflected red ball, and reflectivity blends local and reflected colour', () => {
  const red = sphere(vec(0, 0, 20), 5, vec(1, 0, 0));
  const camera = { origin: vec(0, 0, 5), lookAt: vec(0, 0, 0), fov: 45 };
  const around = {
    camera,
    light: { position: vec(0, 0, 10), intensity: 1 },
    ambient: 0.1,
    background: vec(0.02, 0.05, 0.08),
    objects: [sphere(vec(0, 0, 0), 1, vec(0, 1, 0), 1), red],
  };
  const img = render(around, 65, 49);
  const k = (24 * 65 + 32) * 3; // centre of the mirror ball (odd size puts a pixel exactly on the axis)
  assert.ok(img.pixels[k] >= 250, `mirror centre red ${img.pixels[k]} should be the red ball`);
  assert.ok(img.pixels[k + 1] <= 3, `mirror centre green ${img.pixels[k + 1]} should be 0`);
  assert.ok(img.pixels[k + 2] <= 3, `mirror centre blue ${img.pixels[k + 2]} should be 0`);

  const half = {
    ...around,
    objects: [sphere(vec(0, 0, 0), 1, vec(0, 1, 0), 0.5), red],
  };
  const blend = render(half, 65, 49);
  const want = sRGB(0.55); // 0.5 * 1.1 local green + 0.5 * 1.1 reflected red
  for (let c = 0; c < 2; c++) {
    assert.ok(Math.abs(blend.pixels[k + c] - want) <= 4, `blend channel ${c}: ${blend.pixels[k + c]} vs ${want}`);
  }
  assert.ok(blend.pixels[k + 2] <= 3, `blend blue ${blend.pixels[k + 2]} should be 0`);
});

test('the lit side of the default scene sphere is fully lit, with no dark speckles', () => {
  const scene = defaultScene();
  const red = scene.objects[1];
  const towardLight = normalize(vec(-1, 1, 1));
  let dark = 0;
  let total = 0;
  for (let a = -0.4; a <= 0.4; a += 0.05) {
    for (let b = -0.4; b <= 0.4; b += 0.05) {
      const n = normalize(vec(towardLight.x + a, towardLight.y + b, towardLight.z));
      const target = vec(red.center.x + red.radius * n.x, red.center.y + red.radius * n.y, red.center.z + red.radius * n.z);
      const dir = normalize(vec(target.x - scene.camera.origin.x, target.y - scene.camera.origin.y, target.z - scene.camera.origin.z));
      const c = shade(scene, scene.camera.origin, dir);
      total++;
      if (c.x < 0.35) dark++;
    }
  }
  assert.ok(dark / total < 0.02, `${dark} of ${total} lit samples are dark (shadow acne)`);
});

test('default scene: the mirror ball reflects the red ball on its left side', () => {
  // Rendered larger than the main image so the small reflection covers enough pixels.
  const w = 160;
  const h = 120;
  const big = render(defaultScene(), w, h);
  let reddest = { r: -Infinity };
  for (let j = 0; j < h; j++) {
    for (let i = 75; i < 135; i++) {
      const k = (j * w + i) * 3;
      const r = big.pixels[k] - (big.pixels[k + 1] + big.pixels[k + 2]) / 2;
      if (r > reddest.r) reddest = { r, i, j };
    }
  }
  assert.ok(reddest.r > 40, `no red reflection found in the mirror ball (best ${reddest.r.toFixed(1)})`);
  assert.ok(reddest.i < 105, `red reflection at x=${reddest.i} should be on the left half of the mirror ball`);
});

test('default scene brightness matches the reference image', () => {
  let sum = 0;
  for (const v of defaultImage.pixels) sum += v;
  const mean = sum / defaultImage.pixels.length / 255;
  assert.ok(Math.abs(mean - 0.701) < 0.035, `mean brightness ${mean.toFixed(3)} should be about 0.701`);
});
