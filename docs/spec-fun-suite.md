# Spec: "fun" suite (build-something tasks) and live previews

CEO decisions (2026-12-09): ship 4 build tasks (2D arcade game, 3D animated scene, landing page from a brief,
particle/physics toy). Scoring = hidden tests on the basics + live side-by-side preview + the user's star rating.
`fun` becomes the default suite selected in the browser app. Bug-fix suites stay (quick, full, visual).

## 1. Scenarios (reused prompts, CEO-approved 2026-12-09)

The task prompts are reused verbatim from glancehall_public (MIT, commit dcc4c446, copies in `docs/oss/glancehall/`).
We do not write our own prompts or reference answers.

| id | order | source prompt | title | category | timeoutSec |
|---|---|---|---|---|---|
| `fun-hexagon` | 1 | `03-hexagon-physics` | Balls bouncing in a spinning hexagon | physics | 900 |
| `fun-fps` | 2 | `04-fps-arena` | First-person shooter (three.js) | 3D game | 1800 |
| `fun-landing` | 3 | `01-saas-landing` | Landing page for Driftwood | web design | 900 |
| `fun-moba` | 4 | `06-moba` | One-lane MOBA (three.js) | 3D game | 1800 |

`scenario.json`: `suites: ["fun"]`, `preview: "index.html"`, `task` = the prompt text verbatim followed by one
added paragraph: "Put the entry page at index.html in this folder. Work offline: no network requests, CDNs or
external fonts.", `source: { repo: "haohuazheng3/glancehall_public", path: "tasks/<slug>/prompt.txt",
license: "MIT", commit: "dcc4c446" }`, and `watchFor: [...]` copied from the upstream `task.json` (shown in the
Showcase as hints for the human rating).

three.js r186 (MIT, from the same repo's `tasks/04-fps-arena/assets/`: `three.module.js`, `three.core.js`,
`THREE-LICENSE.txt`) is stored ONCE in `benchmyagent/scenarios/_shared/three/`. A scenario lists it with
`"assets": ["_shared/three"]`; the runner copies those files into the workspace root before the agent starts
(and excludes them from the agent's diff and "changed files" count, since they are given).

No `solution/`: fun scenarios have no reference answer. The built-in oracle and no-op agents only run on scenarios
that have a `solution/` folder; for others they are skipped (no attempt recorded) and the app greys them out.

`repo/`: only what the prompt says is provided (`three.*` via assets for fun-fps and fun-moba; nothing else), plus
a `package.json` whose `test` script runs the visible checks in `test/` (copies of the generic checks below).

`hidden/*.test.js` (node:test, CommonJS, no deps, < 5 s): only generic, fair "it is a real offline page" checks:
`index.html` exists; has a `<title>` and `<meta name="viewport">`; no `http://`, `https://` or protocol-relative
`//` URLs in any .html/.css/.js file (except inside the given three.* files); every local `src`/`href`/`import`
target exists; every non-module .js file parses (`node --check`); for fun-fps/fun-moba `index.html` imports
`./three.module.js` and the three.* files are byte-identical to the given ones; for fun-hexagon a `<canvas>` exists;
for fun-landing the page text mentions "Driftwood" and the four feature names from the prompt. No-op must fail
(the starting folder has no index.html).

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

## 4. UI

Design brief: `docs/design-brief.md` (inspired by artificialanalysis.ai). New Run preselects the `fun` suite. A run
with fun tasks shows a **Showcase** view: per task, every agent's live preview side by side (no reference tile: fun tasks have no reference answer),
pass/fail from the hidden tests, and a 1-5 star rating per attempt saved with the existing notes API.

UI details (CEO-approved reuse): charts use **Apache ECharts** (Apache-2.0), vendored as one file
`benchmyagent/src/app/public/vendor/echarts/echarts.min.js` with its `LICENSE` and `NOTICE` next to it, loaded with a
plain `<script src>` (works offline). No other UI library. Follow `docs/design-brief.md` for layout, hierarchy,
colours and chart choices, but use ECharts for every chart instead of hand-made SVG. `/api/scenarios` returns for each
scenario `preview`, `watchFor`, `source` and `hasSolution` so the UI can build preview URLs, show the "watch for"
hints next to the star rating, credit the prompt source, and grey out oracle/no-op on tasks without a solution.
