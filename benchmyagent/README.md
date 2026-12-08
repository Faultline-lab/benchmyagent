# Faultline Bench

Find the best AI coding agent for your codebase. Faultline Bench runs agent CLIs such as Claude Code, Codex CLI, Gemini CLI, OpenCode, Antigravity CLI and Cursor Agent on 9 built-in tasks, grades them with hidden tests, and writes a local HTML report.

**Warning:** The app and CLI start agent CLIs with auto-approve flags (for example `--dangerously-skip-permissions`) on your machine. Each task runs in a throwaway temporary copy, but the agent can still execute commands and read or write files outside that copy. Every run uses your own AI subscriptions or API credits.

## Prerequisites

Install the runtime, version control, and at least one supported agent CLI before you run a benchmark:

- **Node.js 18.19 or newer**: runs the CLI and grades solutions with `node --test`
- **Git**: required; it records a baseline in each temporary workspace and captures diffs (the run stops with a clear message if git is missing)
- **At least one agent CLI**: installed and signed in

Faultline Bench includes primary adapters for `claude` (Claude Code), `codex` (Codex CLI), `gemini` (Gemini CLI), `opencode` (OpenCode), and `agy` or `antigravity` (Antigravity CLI).

Experimental adapters support `qwen` (Qwen Code), `cursor` (`cursor-agent`), `copilot` (GitHub Copilot CLI), `amp` (Amp), `aider` (Aider), and `goose` (Goose).

## Open the local app (recommended)

From the `benchmyagent` directory in a checkout, start the local app:

```bash
node bin/benchmyagent.js
```

The app opens in your browser and is the main way to use Faultline Bench: start a run, watch attempts finish live, compare agents and runs, and save a note on any attempt. It listens on `127.0.0.1` only, with a random per-session token, so it is not reachable from your network.

The app is not in the published npm release yet. Run it from a checkout as shown, or run `npm link` once and then `benchmyagent`.

| App option | Description |
| --- | --- |
| `--port <n>` | Port on `127.0.0.1` (default: a free port) |
| `--dir <dir>` | Results folder to browse (default `./benchmyagent-results`) |
| `--no-open` | Do not open the browser |

## Run from the command line

The published npm release has the CLI. Start the interactive runner to detect installed CLIs, choose agents and a suite, and open the HTML report:

```bash
npx benchmyagent
```

Run a non-interactive comparison across the 6 coding scenarios in the `full` suite with 3 repeats per task:

```bash
benchmyagent run --agents claude,codex --suite full --repeat 3
```

A single run per task is a smoke test, not a measurement. Use at least `--repeat 3` before comparing agents; one run cannot tell skill from luck.

You can also inspect your environment before starting a run:

- **Detect installed CLIs**: `benchmyagent detect` lists supported agent binaries found on your `PATH`
- **List built-in scenarios**: `benchmyagent list` prints every scenario ID, category, difficulty, and suite

## Command-line options

Faultline Bench accepts these run options on `benchmyagent` and `benchmyagent run`, and supports `detect`, `list`, and `help` subcommands. App options are listed above.

| Option | Description |
| --- | --- |
| `--agents <ids>` | Comma list of agent IDs such as `claude,codex`, or `all` for every installed CLI |
| `--suite <name>` | Built-in suite to run: `quick` (3 tasks, default), `full` (6 tasks) or `visual` (3 simulations you can see) |
| `--scenarios <ids>` | Comma list of specific scenario IDs to run instead of a suite |
| `--repeat <n>` | Times to run each scenario (`1` to `20`, default `1`). Use at least `3` before comparing agents; one run is a smoke test |
| `--timeout <sec>` | Per-task timeout in seconds (`10` to `7200`; defaults per scenario to `420s` to `600s`) |
| `--model <agent=model>` | Override the model for an agent, such as `--model claude=sonnet` (repeatable) |
| `--effort <level>` | Reasoning effort: `low`, `medium`, `high`, `xhigh` or `max`; use `--effort agent=level` to set it per agent (repeatable) |
| `--agent-cmd <spec>` | Register a custom agent command template as `"name=mycli --yes -p {prompt}"` (repeatable) |
| `--parallel <n>` | Maximum agents to run concurrently (`1` to `16`, default: all selected agents) |
| `--out <dir>` | Directory for reports and logs (default `./benchmyagent-results/<run>`) |
| `--workdir <dir>` | Root directory for temporary scenario workspaces (overrides `BENCHMYAGENT_WORKDIR`) |
| `-y`, `--yes` | Skip interactive selection and confirmation prompts |
| `--no-open` | Skip opening `report.html` automatically when the run finishes |
| `-h`, `--help` | Print usage help and exit |
| `-v`, `--version` | Print the CLI version and exit |

## Built-in benchmark scenarios

Each attempt starts from a fresh copy of the scenario with a `TASK.md`. Hidden grading tests are added only after the agent finishes:

| ID | Kind | Difficulty | Suites |
| --- | --- | --- | --- |
| `pagination-off-by-one` | bug fix | easy | `quick`, `full` |
| `duration-parser` | implement from spec | easy | `quick`, `full` |
| `lru-cache` | feature on existing code | medium | `quick`, `full` |
| `invoice-rounding` | multi-file bug fix | medium | `full` |
| `csv-parser` | make tests pass | medium | `full` |
| `event-emitter` | feature + edge cases | hard | `full` |
| `spinning-hexagon` | physics simulation | hard | `visual` |
| `engine-sim` | engineering simulation | hard | `visual` |
| `raytracer` | graphics | hard | `visual` |

### Visual scenarios: see what each agent built

The `visual` suite has three simulations whose result you can look at, not only score:

- **`spinning-hexagon`**: balls bouncing under gravity inside a rotating hexagon. A wrong fix shows balls escaping (drawn in red) and energy blowing up.
- **`engine-sim`**: a single-cylinder four-stroke engine. The picture animates the piston, rod and crank and plots the pressure-volume loop and the torque curve.
- **`raytracer`**: a small ray tracer. The picture puts the agent's image next to the correct one with the share of matching pixels.

Hidden tests still decide pass or fail. After grading, Faultline also draws each attempt's result and the correct reference, and the report shows them side by side:

```bash
benchmyagent run --agents claude,codex --suite visual
```


## Add a custom agent CLI

Pass `--agent-cmd` with a `name=command args {prompt}` specification to benchmark any CLI that accepts a prompt.

Faultline Bench splits the command on whitespace, substitutes `{prompt}` with the task instruction (or appends it if omitted), and extracts token and cost fields from any JSON printed to standard output.

Run a custom agent alongside built-in options:

```bash
benchmyagent run --agent-cmd "myagent=mycli --yes -p {prompt}" --agents myagent
```

## Verify the harness with dry runs

Use the built-in `oracle` and `noop` pseudo-agents to test scenario workspaces and grading with zero AI calls:

- **`oracle`**: copies each scenario's reference `solution/` directory into the workspace so all hidden tests pass
- **`noop`**: makes no edits to confirm baseline failures and diff tracking

Run both dry-run agents against the default suite:

```bash
benchmyagent run --agents oracle,noop
```

## Understand the report and failure categories

Each run writes a self-contained `report.html`, structured `results.json`, and per-attempt `.log`, `.diff`, and `.grade.txt` files under the `--out` directory.

The HTML report has these sections:

- **Overview**: headline pass counts and the run settings
- **Demos** (visual suite only): the reference picture, then every attempt's picture with a PASS or FAIL badge
- **Performance**: solve rate with a 95% interval, hidden test pass rate, median duration, web lookups and failure breakdown. With `--repeat` above `1` it adds *Solved every run* (pass^k), *Solved at least once* (pass@k), *Same result every run*, flaky scenarios, and cost and time per solved task
- **Cost and tokens**: reported spend and token use, when the agent CLI reports them
- **Time**: duration by agent and task
- **Results by task**: per-task solve counts and median durations across agents, linking directly to each attempt
- **Every run**: each attempt's failing hidden test names, syntax-highlighted `git` diff, log tail, exit code, and a warning if the agent edited visible test files

Faultline Bench classifies every attempt into one of 6 outcomes:

| Category | Label | Meaning |
| --- | --- | --- |
| `passed` | Passed | All hidden tests ran and passed |
| `tests_failed` | Wrong behavior (tests fail) | Agent modified files and hidden tests ran, with at least 1 failure |
| `broken_code` | Code does not load / tests crash | Agent modified files, but hidden tests crashed or timed out |
| `no_changes` | Made no changes | Agent exited with code `0`, reported no error, and modified no files |
| `agent_error` | Agent crashed or refused | Agent exited non-zero, or its CLI reported an error, and it modified no files; the reason appears in the console and `results.json` |
| `timeout` | Timed out | Agent exceeded the per-task timeout and terminated |

## Keeping agents from looking up answers

The prompt does not name Faultline or say it is a test, the workspace folder and its git history use neutral names, and the prompt asks agents not to search the web. Where an agent CLI has a verified switch to turn off its web tools (currently Claude Code), Faultline uses it. Every attempt's output is also scanned for web tool calls and download commands; an attempt that looked something up gets a *looked up the web* badge and counts in the Performance table's *Web lookups* column.

## Local execution and privacy

Faultline Bench itself has no accounts and no telemetry, and it uploads nothing. The local app listens on `127.0.0.1` only and requires a random per-session token. The agent CLIs you select send the scenario code to their own AI providers, as they normally do.

## License and prior art credits

Faultline Bench has zero runtime dependencies and uses the MIT license in [LICENSE](LICENSE). See [NOTICE.md](NOTICE.md) for prior-art acknowledgments and details on the CLI flags and usage formats studied from other open-source benchmarks.
