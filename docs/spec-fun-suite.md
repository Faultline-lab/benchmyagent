# Spec: "fun" suite (build-something tasks) and live previews

CEO decisions (2026-12-09): ship 4 build tasks (2D arcade game, 3D animated scene, landing page from a brief,
particle/physics toy). Scoring = hidden tests on the basics + live side-by-side preview + the user's star rating.
`fun` becomes the default suite selected in the browser app. Bug-fix suites stay (quick, full, visual).

## 1. Scenarios (folder `benchmyagent/scenarios/<id>/`)

| id | title | category | difficulty |
|---|---|---|---|
| `fun-arcade` | Build a 2D arcade game | game | medium |
| `fun-3d-scene` | Build a 3D animated solar system | 3d graphics | hard |
| `fun-landing` | Build a landing page from a brief | web design | easy |
| `fun-particles` | Build a particle playground | simulation | medium |

`scenario.json` (all four): `"suites": ["fun"]`, `"order"`: 1-4 (fun first), `"timeoutSec": 900`,
`"preview": "index.html"` (entry file, relative to the workspace), and a `task` text.

Rules for every fun scenario:
- Plain HTML, CSS and JavaScript in the browser. No build step, no npm packages, no CDN or any network URL
  (`http://`, `https://`, `//host`), no external fonts. Everything works offline from `index.html`.
- The logic lives in a small plain-script module (no import/export) that works in the browser and in Node, loaded by the page with a
  plain `<script src>`: the module must work both ways, e.g. end with
  `if (typeof module !== 'undefined') module.exports = { ... }; else window.X = { ... };`
- The task text tells the agent the exact module contract below, the visual goal, and "run the tests with npm test".
- `repo/` is a minimal start: `package.json` (`"test": "node --test test/"`), a stub `index.html`, an empty or stub
  module that throws "not implemented", and 1-2 public tests in `test/` so the agent can self-check.
- `hidden/*.test.js` (node:test, CommonJS, no deps) checks the contract deterministically, plus static checks of
  `index.html`: it exists, loads the module with a relative `<script src>`, has `<meta name="viewport">`, a `<title>`,
  and contains no network URL. Hidden tests must be fair: they only test what the task text states.
- `solution/` is a complete, good-looking reference build (the oracle). It must pass every hidden test, and its page
  must actually run in a browser.
- The no-op agent must fail at least one hidden test (stubs throw).

Module contracts (the task text states them verbatim):

- **fun-arcade** `src/game.js` exports `createGame({ width, height, seed })` returning an object with
  `step(dtSeconds, input)` where `input = { left, right, launch }` booleans, and `state()` returning
  `{ score, lives, level, status: 'ready'|'playing'|'won'|'lost', paddle: {x,y,w,h}, ball: {x,y,vx,vy,r},
  bricks: [{x,y,w,h,alive}] }`. Rules: 3 lives; ball starts on the paddle until `launch`; walls and paddle bounce;
  a hit brick dies and adds 10 points; ball below the bottom costs a life and resets to the paddle; 0 lives =
  `lost`; all bricks dead = next level with more bricks (level 3 cleared = `won`). Same seed = same game.
  The page draws it on a `<canvas>`, keyboard (arrows/A-D, space) and mouse/touch control, shows score/lives/level.
- **fun-3d-scene** `src/scene.js` exports `createScene()` returning `{ planets: [{ name, radius, orbitRadius,
  periodSeconds, color }], positionAt(name, tSeconds) -> {x,y,z}, project(point, camera, width, height) ->
  {x, y, depth} | null }` with `camera = { yaw, pitch, distance, fov }` (fov in degrees, looking at the origin).
  At least 5 planets plus a sun at the origin; circular orbits in the x-z plane; `positionAt` is periodic in
  `periodSeconds`; `project` is a correct perspective projection (centre of screen for the origin, null for points
  behind the camera, larger depth = farther). The page renders an animated 3D scene with WebGL or 2D canvas, the
  user can drag to orbit the camera and scroll to zoom.
- **fun-landing** a landing page for a fictional coffee roaster "Ember & Oak" from the brief in the task text:
  hero with a headline and a call-to-action button, a menu section with exactly 3 coffees with prices, a
  testimonials section, and a contact form (name, email, message) whose every input has a `<label>`. Module
  `src/cart.js` exports `createCart()` with `add(id)`, `remove(id)`, `total()` (sum of prices in cents, from the
  menu data `MENU` it also exports) and `count()`. Static checks: one `<h1>`, headings in order, every `<img>` has
  `alt`, a `@media` rule in the CSS, no network URLs.
- **fun-particles** `src/world.js` exports `createWorld({ width, height, seed, gravity })` returning
  `{ spawn(x, y, n), step(dtSeconds), particles() -> [{x,y,vx,vy,r}], setGravity(g), clear() }`. Particles fall
  with gravity, bounce off the four walls losing some energy, never leave the box, collide with each other
  (no two particles overlap by more than 1 px after `step`), same seed = same result, `step` with 500 particles
  takes under 50 ms. The page spawns particles on click/drag, has sliders for gravity and bounciness and a clear
  button, and runs smoothly.

## 2. Saving the built site (runner)

If `scenario.preview` is set, after the agent stops and before the workspace is deleted, copy the workspace's site
files to `<outDir>/attempts/<slug>/site/`: only `.html .htm .css .js .mjs .json .svg .png .jpg .jpeg .gif .webp
.ico .txt .woff .woff2`, skipping `node_modules`, `.git`, the hidden-test folder and dotfiles; at most 300 files and
10 MB total (stop copying at the cap and record `siteTruncated: true`). The attempt record gets
`files.site: "attempts/<slug>/site/<preview>"` (relative to outDir, forward slashes) or `null` when the entry file
does not exist. Same for the oracle reference: `reference/<scenarioId>/site/<preview>` like reference pictures.

## 3. Preview server (agent-built code is untrusted)

The app must never run agent-built pages in its own origin (they could read the access token).
`src/app/preview.js` exports `startPreview({ dir })`: a second HTTP server on `127.0.0.1`, random port, started and
closed together with the app server. It serves only files under `<dir>/<runId>/attempts/<slug>/site/` and
`<dir>/<runId>/reference/<scenarioId>/site/` (path traversal, symlinks and other paths -> 404), GET/HEAD only,
checks the Host header, and sends on every response:
`Content-Security-Policy: default-src 'self' 'unsafe-inline' data: blob:; connect-src 'none'; form-action 'none';
frame-ancestors http://127.0.0.1:<appPort> http://localhost:<appPort>`, `X-Content-Type-Options: nosniff`,
`Cache-Control: no-store`, correct `Content-Type`. It needs no token (it serves no secrets). The app API exposes the
preview origin: `GET /api/info` returns `{ version, previewOrigin }` (token required like every /api route).
The UI embeds previews as `<iframe sandbox="allow-scripts allow-pointer-lock" src="<previewOrigin>/<runId>/<site path>">`
(no allow-same-origin, no forms, no popups).

## 4. UI (later wave, after the design brief)

Design brief: `docs/design-brief.md` (inspired by artificialanalysis.ai). New Run preselects the `fun` suite. A run
with fun tasks shows a **Showcase** view: per task, every agent's live preview side by side (and the reference),
pass/fail from the hidden tests, and a 1-5 star rating per attempt saved with the existing notes API.
