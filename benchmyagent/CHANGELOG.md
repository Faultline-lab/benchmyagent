# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2026-12-10

### Added

- Fun suite, the default in the browser app: four web projects (hexagon physics, three.js shooter, Driftwood landing page, three.js MOBA) with prompts reused from glancehall_public (MIT).
- Showcase view: every agent's build runs live, side by side, in sandboxed previews on a separate local origin, with what-to-look-for hints and a 1-5 star rating.
- Scenarios can share assets (three.js r186 ships once); they are copied into the workspace and left out of the diff.

### Changed

- Redesigned app UI with Apache ECharts charts: winner card, headline metrics, sorted bars with values, solve rate vs cost and vs time.
- Oracle and no-op only run on tasks that have a reference solution.
- Star ratings (1-5) are accepted by the notes API, including for custom agents.

## [0.2.1] - 2026-12-08

### Changed

- Renamed from Faultline Bench to benchmyagent. `npx benchmyagent` opens the local app in your browser; the old terminal flow is behind `--cli`.
- Node.js 20 or newer is required.
- Shorter README.
- The agent prompt no longer names the tool or calls the run an evaluation, and asks agents not to search the web. Claude Code runs with its web tools disabled.
- Agents no longer see the task id in their folder name or git history; the fixed git identity names the tool.
- *Consistent* is renamed *Same result every run*.
- The README presents the local app as the main way to use benchmyagent, lists 9 tasks and the current report sections, documents `--effort`, and states the auto-approve, repeat and loopback facts.

### Added

- `visual` suite with three scenarios whose result you can see: a spinning-hexagon physics simulation, a four-stroke engine simulator and a small ray tracer.
- The report's *See the results* gallery shows the correct reference picture next to every attempt's picture, with PASS or FAIL.
- Reliability metrics: *Solved every run* (pass^k), *Solved at least once* (pass@k), flaky scenarios, a 95% interval on the solve rate, and cost and time per solved task. They are also in `results.json` under `summary[].metrics`.
- Web lookup detection: attempts whose output shows web tool calls or download commands get a badge and count in a *Web lookups* column.
- `benchmyagent app`: a local web app to start runs, watch attempts finish live, compare agents and runs, and save a note on any attempt. It listens on `127.0.0.1` only.
- A package test that packs the tarball, runs the packed CLI with the built-in oracle agent, and checks that the app files ship.

### Fixed

- Grading still works when benchmyagent itself runs under `node --test`.
- The report never embeds a render file from outside its output folder.
- Installed copies now write `.gitignore` with `node_modules/` into each workspace when the scenario has none, so dependencies an agent installs no longer count as its changes. npm strips `.gitignore` from packages.
- `npm test` runs the suite once on Node 18.19, 20, 22 and 24 instead of loading some test files twice on Node 18.

## [0.2.0] - 2026-11-27

### Added

- Parser, harness, CLI, report and runner tests, run by `npm test`.
- CI on Ubuntu, macOS and Windows with Node 18.20, 20 and 22.
- README covering install, usage, outcomes and privacy.
- Package metadata: author, homepage and repository.
- Startup check for Node 18.19 or later.
- Startup check for `git`, with a clear message when it is missing.

### Changed

- Agent failures are classified as `agent_error` and record the reason.
- The agy agent's timeout follows `--timeout`.
- The HTML report gives each repeat its own anchor and links logs with `file://` URLs.
- The report shows each agent's final message instead of raw JSON output; the full raw log stays linked.
- `benchmyagent run` refuses to start real agents with auto-approve when not attached to a terminal unless `--yes` is given (`oracle` and `noop` still run).
- Options that need a value (`--agents`, `--timeout`, ...) now fail with a clear message instead of swallowing the next flag; unknown short flags are reported as options.
- A `.gitignore` in every scenario keeps `node_modules` out of diffs and change counts.
- `CHANGELOG.md` ships in the package, and a tag-driven release workflow publishes to npm with provenance.

### Fixed

- Ctrl+C and SIGTERM now clean up temporary work directories and never delete a
  user-supplied `--workdir`.
- The report no longer links to a matrix cell for pairs with no attempts.
- OpenCode now works in the scenario copy: it takes its project directory from `PWD`, so agents are started with `PWD` set to the workspace. Before this, it worked in the directory benchmyagent was started from and never changed the scenario.
- On Windows, CLIs installed as PowerShell `.cmd` shims (such as `cursor-agent`) are launched without `cmd.exe` quoting, which broke the prompt.
- An agent that cannot be started is reported as `agent could not be started: <reason>`.

## [0.1.0]

### Added

- Initial release.

[Unreleased]: https://github.com/Faultline-lab/benchmyagent/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/Faultline-lab/benchmyagent/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Faultline-lab/benchmyagent/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Faultline-lab/benchmyagent/releases/tag/v0.1.0
