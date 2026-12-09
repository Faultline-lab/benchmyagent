# benchmyagent — UI & Visualization Design Brief

> Reference screenshots: `docs/design-refs/01-home.png`, `02-leaderboard.png`, `03-models.png`, `04-scatter.png`.
> Constraint: Plain HTML, CSS, and inline SVG only — zero external JS/CSS libraries.

---

## 1. Why Artificial Analysis Works (In Our Own Words)

- **Immediate visual hierarchy:** A high-contrast display heading sets context, followed immediately by a 3-card "at-a-glance" metric strip (`Intelligence`, `Time per Task`, `Cost per Task`) before any dense table appears.
- **Directionality cues everywhere:** Every chart subtitle states `Higher is better` or `Lower is better` so readers never guess whether a taller bar is good or bad.
- **Consistent entity identity:** Each provider/model keeps one signature color and icon across every chart and table row, letting the eye track an entity across metrics without re-reading labels.
- **Direct data labeling:** Values sit directly on or above bars (`65`, `$4.00`, `17.6`), eliminating axis-tracing guesswork.
- **Progressive density:** Summary cards → filterable/sortable leaderboard table → deep-dive full-width charts with a sticky left anchor rail.

---

## 2. Page Structure for `benchmyagent`

Top-level navigation bar (sticky, single row): `Overview` | `Leaderboard` | `Charts` | `Showcase` | `New Run` (primary CTA) + Light/Dark theme toggle.

1. **Top Summary Strip (Overview):**
   - **Winner Card (1fr):** Highlights the #1 overall agent for the active run/suite (agent color bar, name, solve rate %, total cost, total time, and "Best Overall" badge).
   - **Headline Metric Cards (3 cards, 1fr each):** `Solve Rate` (Higher is better), `Avg Cost / Task` (Lower is better), `Avg Time / Task` (Lower is better) — each showing the leading agent's value and delta vs. runner-up.
2. **Leaderboard Table:**
   - Filter bar: text search (`Filter agent...`), suite selector, status/pass filter pills, and `Expand columns` toggle.
   - Columns: `Rank`, `Agent` (left-aligned, 3px vertical color bar + name), `Solve Rate (%)`, `Pass / Total`, `Avg Cost ($)`, `Total Cost ($)`, `Avg Time (s)`, `Actions` (`View Run`, `Showcase`).
   - All numeric cells use `font-variant-numeric: tabular-nums` and right alignment; sortable column headers with `aria-sort`.
3. **Chart Section:**
   - 2-up or 3-up grid of sorted horizontal bar charts, followed by 2-up scatter plots (`Solve Rate vs. Cost`, `Solve Rate vs. Time`).
4. **Showcase Gallery:**
   - Task-grouped grid of live sandboxed `<iframe>` previews comparing what each agent built side-by-side (see Section 5).

---

## 3. Chart Specifications (Plain HTML / CSS / SVG)

### A. Horizontal Bar Charts (One per Metric, Sorted Best-First)
- **Metrics:** `Solve Rate (%)` (desc), `Avg Cost per Task ($)` (asc), `Avg Time per Task (s)` (asc).
- **Layout:** Pure HTML/CSS flex rows or inline `<svg>`. Each row: `[Agent Label (140px)] [Colored Bar (flex-1)] [Direct Value (64px, tabular-nums)]`.
- **Rules:** Always sort best-first (top row = winner). Include `Higher is better` or `Lower is better` in the card subtitle. Show a subtle dashed vertical reference line for the suite average if helpful.

### B. Scatter Plots (`Solve Rate vs. Cost` & `Solve Rate vs. Time`)
- **Axes:**
  - Y-axis: `Solve Rate (%)`, `0%` to `100%`, horizontal gridlines at `25%`, `50%`, `75%`, `100%`.
  - X-axis: `Avg Cost ($)` or `Avg Time (s)`, `0` to `max * 1.1` (linear; switchable to log if spread > 20x).
- **Best Quadrant Highlight:** Shade the top-left quadrant (`Solve Rate >= 50%` and `Cost/Time <= median`) with a subtle tinted `<rect>` (`rgba(16, 185, 129, 0.08)`) and a small corner label `Sweet Spot`.
- **Points & Labels:**
  - `<circle r="6">` in the agent's assigned color with a `2px` surface-colored stroke so overlapping points stay distinct.
  - Direct text label (`11px`, offset `dx="8" dy="-6"`) with simple collision avoidance (flip `dy` if near top edge).
- **Tooltip (Zero-Library):**
  - Single shared `<div class="chart-tooltip" role="status" hidden>` positioned via `mousemove` on `<circle>`/`[data-tip]`: shows Agent Name, Solve Rate, Cost, Time. Also accessible via keyboard `focus` on `<circle tabindex="0">`.

---

## 4. Visual Tokens (Light & Dark)

### Surface, Text & Border Tokens
| Token | Light | Dark | Usage |
| :--- | :--- | :--- | :--- |
| `--bg-page` | `#F8F9FA` | `#0B0E14` | Page canvas |
| `--bg-surface` | `#FFFFFF` | `#131720` | Cards, table, modals |
| `--bg-subtle` | `#F1F3F5` | `#1C2230` | Filter pills, table hover, iframe chrome |
| `--border` | `#E2E8F0` | `#262F40` | 1px card & table dividers |
| `--text-primary` | `#0F172A` | `#F1F5F9` | Headings, primary values |
| `--text-secondary` | `#475569` | `#94A3B8` | Subtitles, axis labels, units |
| `--focus-ring` | `#2563EB` | `#60A5FA` | `2px solid` keyboard focus outline |

### Agent Palette (Max 8, Color-Blind Safe — Okabe-Ito Derived)
Assign one color per agent deterministically by index (`0..7`):
1. `#0072B2` (Blue)
2. `#E69F00` (Amber)
3. `#009E73` (Teal/Green)
4. `#D55E00` (Vermilion)
5. `#CC79A7` (Rose)
6. `#56B4E9` (Sky)
7. `#6D28D9` (Indigo)
8. `#64748B` (Slate)

### Typography, Spacing & Cards
- **Fonts:** Display headings: `Georgia, 'Times New Roman', serif` (editorial contrast); UI/Body/Data: `system-ui, -apple-system, sans-serif`; Code/IDs: `ui-monospace, monospace`.
- **Type Scale:** `h1`: `28px/1.2` (600); `h2`: `18px/1.3` (600); `card-title`: `15px/1.3` (600); `body/table`: `13px/1.5`; `caption/axis`: `11px/1.4`.
- **Spacing:** `4px` base unit. Card padding `16px`; grid gap `16px`; section gap `28px`.
- **Card Style & Radius:** `1px solid var(--border)`, `border-radius: 10px`, flat surface (no heavy drop shadows; `0 1px 2px rgba(0,0,0,0.04)` in light mode only).

---

## 5. Showcase View (Side-by-Side Live Previews)

- **Task Selector / Grouping:** Sticky task header (`Task: <name>`) with task prompt summary and a `Reference` toggle.
- **Grid:** Responsive CSS Grid (`grid-template-columns: repeat(auto-fit, minmax(360px, 1fr))`, `gap: 16px`).
- **Reference Tile:** First tile in each task group (when available) labeled `Reference` with a neutral border, showing the target/baseline output.
- **Agent Tile Structure:**
  - **Header:** Agent color dot + name, `PASS` / `FAIL` pill (`#009E73` / `#D55E00`), `Time (s)`, `Cost ($)`.
  - **Viewport:** `<iframe sandbox="allow-scripts" loading="lazy">` at `16:10` or `320px` fixed height, with an explicit empty/error state if no artifact was produced.
  - **Footer:** Interactive `1–5` star rating widget (5 `<button aria-label="Rate N stars">` elements, persisted to `localStorage` or backend) + `Fullscreen` toggle button (`dialog` modal or CSS `.is-fullscreen` overlay with `Esc` to close).

---

## 6. New Run Page

- **Suite Selection:** Radio/card group of available benchmark suites with **`fun` suite preselected by default**.
- **Agent & Model Checkboxes:** Multi-select list using the agent color tokens.
- **Cost & Time Warning Banner:** Prominent callout (`--bg-subtle` with `#E69F00` left border) above the `Start Run` button:
  - Estimates total API cost range and wall-clock duration based on selected agents × tasks in the chosen suite.
  - Explicit note: *"Running benchmarks invokes live LLM APIs and incurs real token costs. Estimated: ~$X.XX–$Y.YY, ~M–N minutes."*
- **Submit State:** Disable `Start Run` if 0 agents selected; show inline progress/redirect to live run log on submit.
