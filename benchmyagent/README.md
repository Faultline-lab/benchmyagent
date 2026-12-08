# benchmyagent

benchmyagent is a free, open-source tool that runs AI coding agents on the same coding tasks on your own machine and shows which one did best. Find the best AI coding agent for your codebase. It runs Claude Code, Codex CLI, Gemini CLI, OpenCode, Antigravity CLI, experimental agent CLIs, and any command-line agent you add with `--agent-cmd`. `npx benchmyagent` starts a local server and opens a page where you pick agents, start the run, watch progress, and compare results. After that one command, you work in the browser.

## Quick start

You need Node.js 18.19 or newer, git, and at least one agent command-line tool installed and signed in.

```bash
npx benchmyagent

# or install it once:
npm install -g benchmyagent
benchmyagent
```

The command prints the local URL and opens the page. Keep the terminal window open while a run is active. The app accepts `--port <n>`, `--dir <dir>`, and `--no-open`.

## What you see in the browser

The **New Run** page detects agent CLIs on your `PATH` and shows their versions. Agents that are not installed appear in a **Not installed** section and cannot be selected. Pick agents, then pick a suite: `quick` (3 tasks), `full` (6 tasks), or `visual` (3 simulations). You can also select tasks one at a time, set repeats and a per-task timeout, and set a model or effort level for each agent. A confirmation dialog shows the number of attempts before the run starts.

A running benchmark shows live progress for every agent and task. The **Stop** button ends the run and keeps the results collected so far. The **Leaderboard** combines attempts from finished runs by agent, model, and effort, then ranks each group by solve rate, with median time, plus cost when an agent CLI reports it. Open an attempt to see its tests, diff, log, picture for a visual task, and details. The **Runs** page lists past runs, and **Compare** shows two runs side by side.

## The tasks

Every task is a small project with a starting repo, a task description in `TASK.md`, hidden tests, and a reference solution. Each attempt gets a fresh copy of the repo. The agent receives the same short prompt: read `TASK.md` and complete the task in the current directory.

| ID | What it tests | Difficulty | Suites |
| --- | --- | --- | --- |
| `pagination-off-by-one` | Fix a 1-based pagination helper | easy | `quick`, `full` |
| `duration-parser` | Implement a duration parser and formatter from a spec | easy | `quick`, `full` |
| `lru-cache` | Add LRU eviction to an existing cache | medium | `quick`, `full` |
| `invoice-rounding` | Fix cent rounding across two modules | medium | `full` |
| `csv-parser` | Make a failing RFC 4180 CSV test suite pass | medium | `full` |
| `event-emitter` | Extend an emitter with `off`, `once`, listener counts, and `emit` edge cases | hard | `full` |
| `spinning-hexagon` | Fix a physics simulation of balls in a spinning hexagon | hard | `visual` |
| `engine-sim` | Fix a four-stroke engine simulator | hard | `visual` |
| `raytracer` | Fix a small ray tracer | hard | `visual` |

## How scoring works

Each attempt starts from a fresh copy of the task's `repo/` folder with a git baseline. The agent works alone in that copy. The hidden tests live in the task's `hidden/` folder, outside the project the agent starts with. benchmyagent copies them in only after the agent stops, and a separate Node process runs them. The score comes from a signed test report, not from the agent's console output.

An attempt counts as solved when every expected hidden test runs and passes. The report shows solve count and solve rate, test pass rate (the average share of hidden tests each attempt passed), median time per attempt, and tokens and cost when the agent CLI reports them. With `--repeat`, it also shows how often repeats agreed and how often an agent solved every run.

benchmyagent classifies every attempt into one of six outcomes:

| Outcome | Meaning |
| --- | --- |
| Passed | Every expected hidden test ran once and passed |
| Wrong behavior | The agent changed files and hidden tests ran, with at least one failure |
| Code does not load / tests crash | The agent changed files, but the hidden test process crashed or timed out |
| Made no changes | The agent exited cleanly and changed no files |
| Agent crashed or refused | The agent exited non-zero or reported an error and changed no files |
| Timed out | The agent hit the per-task time limit |

## Supported agents

benchmyagent passes the prompt to each agent as a command-line argument and uses the agent's own non-interactive mode. Brackets mark optional flags. Model and effort flags are added only when you set them.

| Agent | ID | Binary | Flags |
| --- | --- | --- | --- |
| Claude Code | `claude` | `claude` | `-p <prompt> --output-format json --dangerously-skip-permissions [--model <model>] [--effort <level>] --disallowedTools WebSearch WebFetch` |
| Codex CLI | `codex` | `codex` | `exec --json --skip-git-repo-check --sandbox workspace-write [-m <model>] [-c model_reasoning_effort=<level>] <prompt>` |
| Gemini CLI | `gemini` | `gemini` | `-p <prompt> --yolo --output-format json [-m <model>]` |
| OpenCode | `opencode` | `opencode` | `run --standalone --auto --format json [-m <model>] <prompt>` |
| Antigravity CLI | `agy` | `agy` or `antigravity` | `-p <prompt> --output-format json --add-dir <workspace> --print-timeout <seconds>s --dangerously-skip-permissions [--model <model>] [--effort <level>]` |
| Qwen Code (experimental) | `qwen` | `qwen` | `-p <prompt> --yolo [-m <model>]` |
| Cursor Agent (experimental) | `cursor` | `cursor-agent` | `-p --force --trust --output-format json [--model <model>] <prompt>` |
| GitHub Copilot CLI (experimental) | `copilot` | `copilot` | `-p <prompt> --allow-all-tools [--model <model>]` |
| Amp (experimental) | `amp` | `amp` | `-x <prompt> --dangerously-allow-all` |
| Aider (experimental) | `aider` | `aider` | `--yes-always --no-auto-commits --no-check-update [--model <model>] --message <prompt>` |
| Goose (experimental) | `goose` | `goose` | `run -t <prompt>` |

OpenCode applies effort by appending `#<level>` to the model, so set `--model` as well.

Any other CLI that accepts a prompt works with `--agent-cmd`:

```bash
benchmyagent run --agent-cmd "myagent=mycli --yes -p {prompt}" --agents myagent
```

benchmyagent splits the spec on whitespace, replaces `{prompt}` with the task prompt (or appends it), and reads token and cost fields from any JSON the CLI prints.

## Safety

Agents run with auto-approve flags in a throwaway copy of each task. That copy is not a security boundary: a selected agent can still run commands and read or write files elsewhere on your machine. Every run uses your own AI subscription or API credits.

The app listens only on `127.0.0.1`. The terminal prints the local link you need to open. Run controls need a random per-session token that the page carries.

The grader blocks common tricks. It freezes test built-ins, blocks `process.exit`, and signs its report. It is not a sandbox, so a determined agent could still game it. Use the scores to compare agents, not to certify code.

benchmyagent has no account and no telemetry, and it uploads nothing. The agent CLIs you select send the task code to their own providers.

## Scripting and CI

Use these commands in scripts and continuous integration (CI):

```bash
benchmyagent run --agents claude,codex --suite full --repeat 3 --yes
```

`--yes` skips the confirmation prompt. A non-terminal run needs it when real agents are selected. Use `--agents all` to run every installed agent.

```bash
benchmyagent detect
benchmyagent list
benchmyagent --cli
```

`detect` lists agent CLIs found on your `PATH`. `list` prints every task ID, category, difficulty, and suite. `--cli` uses the older terminal flow: detect agents, pick agents and a suite, confirm, run, and open the HTML report.

Run options:

| Option | Description |
| --- | --- |
| `--agents <ids>` | Comma list of agent IDs (`claude,codex`), or `all` for every installed agent |
| `--suite <name>` | `quick` (3 tasks, default), `full` (6 tasks), or `visual` (3 simulations) |
| `--scenarios <ids>` | Comma list of task IDs instead of a suite |
| `--repeat <n>` | Runs per task, 1 to 20 (default 1) |
| `--timeout <sec>` | Per-task limit, 10 to 7200 seconds. Defaults per scenario (420 to 600 seconds) |
| `--model <agent=model>` | Set a model for one agent (repeatable) |
| `--effort <level>` | `low`, `medium`, `high`, `xhigh`, or `max`; use `<agent>=<level>` for one agent (repeatable) |
| `--agent-cmd <spec>` | Add a CLI as `"name=mycli --yes -p {prompt}"` (repeatable) |
| `--parallel <n>` | Agents to run at once, 1 to 16 (default all selected) |
| `--out <dir>` | Directory for the report and logs (default `./benchmyagent-results/<run>`) |
| `--workdir <dir>` | Root for temporary task copies (default `$BENCHMYAGENT_WORKDIR` or the system temp directory) |
| `-y`, `--yes` | Skip confirmation prompts |
| `--no-open` | Do not open the HTML report when the run finishes |

One run per task is a smoke test. Use `--repeat 3` or more before you compare agents.

## Adding your own task

A task is a folder in `scenarios/` with:

- `scenario.json`: the task metadata: `id`, `title`, `category`, `difficulty`, `suites`, `timeoutSec`, and `task`.
- `repo/`: the starting project. benchmyagent copies it for every attempt.
- `hidden/`: the grading tests. benchmyagent copies them in after the agent stops.
- `solution/`: the reference solution.

Check the new task with the reference solution:

```bash
benchmyagent run --agents oracle --scenarios my-task
```

The `oracle` agent copies `solution/` into the workspace, so every hidden test should pass. The `noop` agent changes nothing and shows the baseline failures.

## License

benchmyagent is released under the MIT license. See [LICENSE](LICENSE). Prior-art credits are in [NOTICE.md](NOTICE.md).

Source and issues: [benchmyagent on GitHub](https://github.com/Faultline-lab/benchmyagent).
