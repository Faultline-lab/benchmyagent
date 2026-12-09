# Notices

Faultline Bench is an independent implementation with no runtime dependencies. The bug-fix scenarios
(starting code, hidden tests and reference solutions) were written for Faultline Bench and are covered by
this project's MIT license. The four `fun` scenarios reuse task text and three.js from other projects, both
MIT licensed and credited below.
## Reused task prompts and assets (fun suite)

| Project | License | What we reuse |
|---|---|---|
| [haohuazheng3/glancehall_public](https://github.com/haohuazheng3/glancehall_public) | MIT, Copyright (c) 2026 GlanceHall | Task text of `fun-hexagon`, `fun-fps`, `fun-landing` and `fun-moba`, copied verbatim from `tasks/<slug>/prompt.txt` at commit `dcc4c446`, each followed by one paragraph added by Faultline Bench. The `watchFor` hints come from the same tasks' `task.json`. |
| [three.js](https://threejs.org) r186 | MIT, Copyright 2010-2026 three.js authors | `three.module.js` and `three.core.js`, given to the agent in `fun-fps` and `fun-moba`. Unmodified copies of `tasks/04-fps-arena/assets/` in glancehall_public. |

License texts:

- glancehall_public: `scenarios/_shared/glancehall-LICENSE.txt` (also at `docs/oss/glancehall/LICENSE`).
- three.js: `scenarios/_shared/three/THREE-LICENSE.txt`, next to the two modules.

The four prompts are stored in `scenarios/fun-*/scenario.json` and `docs/oss/glancehall/`. We wrote the
hidden tests, the starting `repo/` folders and the offline paragraph ourselves.

## Prior art we studied

We read these projects to learn how other benchmarks drive agent CLIs and parse their output. Command-line
flags and output formats of third-party CLIs are interface facts, not copied code. We thank the authors.

| Project | License | What we learned |
|---|---|---|
| [aws-samples/sample-agent-cost-bench](https://github.com/aws-samples/sample-agent-cost-bench) | MIT-0 (LICENSE file); pyproject says Apache-2.0 | Headless flags per CLI, JSON usage formats for Codex, OpenCode and Antigravity |
| [minghinmatthewlam/openbench](https://github.com/minghinmatthewlam/openbench) | MIT | Codex needs a closed stdin and `--skip-git-repo-check` in temp folders |
| [UiPath/coder_eval](https://github.com/UiPath/coder_eval) | Apache-2.0 | `opencode run` leaves a child process holding stdout open |
| [aabbcdl/AgentArena](https://github.com/aabbcdl/AgentArena) | MIT (LICENSE file); package.json says ISC | Local result inspection UX |
| [AniruddhaPKawarase/terminal-agent-bench](https://github.com/AniruddhaPKawarase/terminal-agent-bench) | MIT per pyproject (no LICENSE file) | Task layout with hidden tests |
| [usamadar/coding-agent-benchmark](https://github.com/usamadar/coding-agent-benchmark) | MIT | General reference |
| [codecrafters-io/ccbench](https://github.com/codecrafters-io/ccbench) | No license file (all rights reserved) | Read only; nothing reused |
