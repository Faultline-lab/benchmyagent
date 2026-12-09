# benchmyagent

Find the best AI coding agent for your codebase. benchmyagent runs the AI coding agents installed on your machine on the same small coding tasks and shows which did best, in your browser.

## Quick start

You need Node.js 20 or newer and git.

```bash
npx benchmyagent
```

The command opens a page in your browser where you pick agents, start the run and see results. By default each agent builds four small web projects, and you watch them side by side in the Showcase.

## Supported agents

| Agent | Command |
| --- | --- |
| Claude Code | `claude` |
| Codex CLI | `codex` |
| Gemini CLI | `gemini` |
| OpenCode | `opencode` |
| Antigravity CLI | `agy` or `antigravity` |
| Others (experimental) | Cursor Agent (`cursor-agent`), Qwen Code (`qwen`), GitHub Copilot CLI (`copilot`), Amp (`amp`), Aider (`aider`), Goose (`goose`) |

Any other CLI works with `--agent-cmd`.

## Tasks

| Task | Type | Suite |
| --- | --- | --- |
| Balls bouncing in a spinning hexagon | physics toy | fun |
| First-person shooter (three.js) | 3D game | fun |
| Landing page for Driftwood | web page | fun |
| One-lane MOBA (three.js) | 3D game | fun |
| Fix a buggy pagination helper | bug fix | quick, full |
| Implement a duration parser and formatter | implement from spec | quick, full |
| Add LRU eviction to an existing cache | feature on existing code | quick, full |
| Fix cent-rounding bugs across two modules | multi-file bug fix | full |
| Make a failing CSV test suite pass | make tests pass | full |
| Extend an event emitter without breaking it | feature + edge cases | full |
| Fix balls escaping a spinning hexagon | physics simulation | visual |
| Fix a four-stroke engine simulator | engineering simulation | visual |
| Fix a small ray tracer | graphics | visual |

## How it is scored

- Hidden tests run after the agent stops.
- Solved means all hidden tests pass. For fun tasks they check the page is complete and works offline; you judge the rest in the Showcase and give each build 1 to 5 stars.
- Fun tasks take up to 15 to 30 minutes per agent.
- Time, tokens and cost appear when the agent reports them.

## Safety

- Agents run with auto-approve in a throwaway copy and can still run commands on your machine.
- benchmyagent uses your own AI subscription or credits.
- It runs locally with no account, no telemetry and nothing uploaded. The grader is not a sandbox.

## For scripts and CI

```bash
npx benchmyagent run --agents claude,codex --suite full --yes
npx benchmyagent --help
```

## License

MIT. Fun task prompts come from [glancehall_public](https://github.com/haohuazheng3/glancehall_public) (MIT); three.js and Apache ECharts ship with their licenses. See NOTICE.md.
