'use strict';

// Process lifecycle regressions: stopping a run must end every agent process,
// a stopped run must stay stopped when a late run-error lands, and a new run
// waits for the old child to exit.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createStore } = require('../src/app/runs');
const { killTree, resolveLaunch, run } = require('../src/util');

const isWin = process.platform === 'win32';
const ROOT = path.join(__dirname, '.tmp', `process-lifecycle-${process.pid}`);
const CLI_PATH = path.join(ROOT, 'fake-cli.js');
const AGENT_PATH = path.join(ROOT, 'fake-agent.js');
const CONTROL_FILE = path.join(ROOT, 'control.json');
const CONFIG = { agents: ['fake'], scenarios: ['fake'], repeat: 1 };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const FAKE_AGENT = `'use strict';
const fs = require('node:fs');
fs.writeFileSync(process.argv[2], String(process.pid));
setInterval(() => {}, 1000);
`;

const FAKE_CLI = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { run } = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'util'))});

const args = process.argv.slice(2);
const value = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : null;
};
const out = value('--out');
const events = value('--events');
const control = JSON.parse(fs.readFileSync(${JSON.stringify(CONTROL_FILE)}, 'utf8'));

fs.appendFileSync(events, JSON.stringify({
  t: new Date().toISOString(),
  type: 'run-start',
  agents: [{ id: 'fake', name: 'Fake' }],
  scenarios: [{ id: 'fake', title: 'Fake' }],
  repeat: 1,
  total: 1
}) + '\\n');
fs.writeFileSync(path.join(out, 'cli.pid'), String(process.pid));

if (control.mode === 'agent' || control.mode === 'block' || control.mode === 'crash') {
  run(process.execPath, [${JSON.stringify(AGENT_PATH)}, control.agentPidFile], {}).then(() => {}, () => {});
}
if (control.mode === 'block') {
  // The CLI cannot handle SIGTERM while its event loop is blocked like this.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12000);
}
if (control.mode === 'crash') {
  // Exit without cleaning up: the detached agent is now an orphan.
  setTimeout(() => process.exit(0), 100);
}
if (control.cleanupFile) {
  // Stand-in for the benchmark runner's own SIGTERM cleanup.
  process.once('SIGTERM', () => {
    fs.writeFileSync(control.cleanupFile, 'cleaned');
    process.exit(130);
  });
}
setInterval(() => {}, 1000);
`;

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function killExternal(pid) {
  if (!alive(pid)) return;
  if (isWin) {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* already gone */
  }
}

async function waitFor(fn, label, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await delay(50);
  }
  throw new Error(`timed out waiting for ${label}${last && last.message ? `: ${last.message}` : ''}`);
}

function useControl(control) {
  fs.writeFileSync(CONTROL_FILE, JSON.stringify(control));
}

async function startedAgent(store, id, pidFile) {
  await waitFor(() => fs.existsSync(path.join(store.runDir(id), 'cli.pid')), 'the fake CLI to start');
  await waitFor(() => fs.existsSync(pidFile), 'the agent to start');
  return Number(fs.readFileSync(pidFile, 'utf8'));
}

before(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(CLI_PATH, FAKE_CLI);
  fs.writeFileSync(AGENT_PATH, FAKE_AGENT);
});

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 });
  try {
    fs.rmdirSync(path.join(__dirname, '.tmp'));
  } catch {
    /* another test process may still be using it */
  }
});

test('stop kills every agent, not only the CLI process group', async () => {
  const store = createStore({ dir: path.join(ROOT, 'runs-stop'), cliPath: CLI_PATH });
  const pidFile = path.join(ROOT, 'agent-stop.pid');
  const cleanupFile = path.join(ROOT, 'cleanup-stop.txt');
  useControl({ mode: 'agent', agentPidFile: pidFile, cleanupFile });
  const id = store.start(CONFIG);
  let pid = null;
  try {
    pid = await startedAgent(store, id, pidFile);
    assert.ok(alive(pid), 'the agent is running before stop');
    assert.equal(store.stop(id), true);
    await waitFor(() => !alive(pid), 'the agent to die with the run', 15000);
    if (!isWin) await waitFor(() => fs.existsSync(cleanupFile), 'the CLI SIGTERM cleanup to run');
  } finally {
    killExternal(pid || 0);
    await store.close();
  }
});

test('stop kills agents left behind after the CLI exited on its own', { skip: isWin ? 'this Windows host kills children with their parent, so no agent is left behind' : false }, async () => {
  const store = createStore({ dir: path.join(ROOT, 'runs-crash'), cliPath: CLI_PATH });
  const pidFile = path.join(ROOT, 'agent-crash.pid');
  useControl({ mode: 'crash', agentPidFile: pidFile });
  const id = store.start(CONFIG);
  let pid = null;
  try {
    pid = await startedAgent(store, id, pidFile);
    await waitFor(() => store.get(id).run.status !== 'running', 'the fake CLI to exit');
    assert.ok(alive(pid), 'the agent outlived its CLI');
    store.stop(id);
    await waitFor(() => !alive(pid), 'the orphaned agent to die', 15000);
  } finally {
    killExternal(pid || 0);
    await store.close();
  }
});

test('stop still kills recorded agents when the CLI cannot handle SIGTERM', { skip: isWin ? 'taskkill /T /F covers the tree on Windows' : false }, async () => {
  const store = createStore({ dir: path.join(ROOT, 'runs-block'), cliPath: CLI_PATH });
  const pidFile = path.join(ROOT, 'agent-block.pid');
  useControl({ mode: 'block', agentPidFile: pidFile });
  const id = store.start(CONFIG);
  let pid = null;
  try {
    pid = await startedAgent(store, id, pidFile);
    const stoppedAt = Date.now();
    store.stop(id);
    await waitFor(() => !alive(pid), 'the agent to die after the SIGKILL grace period', 15000);
    assert.ok(Date.now() - stoppedAt >= 2000, 'the CLI got its grace period before the agent was killed');
  } finally {
    killExternal(pid || 0);
    await store.close();
  }
});

test('start is refused until the stopped child has actually exited', async () => {
  const store = createStore({ dir: path.join(ROOT, 'runs-gate'), cliPath: CLI_PATH });
  useControl({ mode: 'stay' });
  const id = store.start(CONFIG);
  await waitFor(() => fs.existsSync(path.join(store.runDir(id), 'cli.pid')), 'the fake CLI to start');
  store.stop(id);
  assert.throws(
    () => store.start(CONFIG),
    (err) => err.code === 'ACTIVE' && /still stopping/.test(err.message)
  );
  let secondId = null;
  try {
    await waitFor(() => {
      try {
        secondId = store.start(CONFIG);
        return true;
      } catch (err) {
        assert.equal(err.code, 'ACTIVE');
        return false;
      }
    }, 'the stopped child to exit');
    assert.notEqual(secondId, id);
    store.stop(secondId);
  } finally {
    await store.close();
  }
});

test('a run-error after stop does not overwrite the stopped status', async () => {
  const store = createStore({ dir: path.join(ROOT, 'runs-error'), cliPath: CLI_PATH });
  useControl({ mode: 'stay' });
  const id = store.start(CONFIG);
  try {
    await waitFor(() => fs.existsSync(path.join(store.runDir(id), 'cli.pid')), 'the fake CLI to start');
    store.stop(id);
    fs.appendFileSync(store.eventsFile(id), `${JSON.stringify({ t: new Date().toISOString(), type: 'run-error', message: 'late failure' })}\n`);
    assert.equal(store.get(id).run.status, 'stopped');
    assert.equal(JSON.parse(fs.readFileSync(path.join(store.runDir(id), 'run.json'), 'utf8')).status, 'stopped');
  } finally {
    await store.close();
  }
});

test('killTree does nothing without a pid or after the child was signalled', () => {
  let killed = 0;
  const kill = () => {
    killed += 1;
  };
  killTree(null, true);
  killTree({ exitCode: null, signalCode: null, kill }, true);
  killTree({ pid: 2147483647, exitCode: null, signalCode: 'SIGKILL', kill }, true);
  assert.equal(killed, 0);
});

test('cmd.exe fallback rejects newlines and keeps percent signs literal', { skip: isWin ? false : 'cmd.exe only exists on Windows' }, () => {
  const cmd = path.join(ROOT, 'fallback.cmd');
  fs.writeFileSync(cmd, '@echo off\r\nnode -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n');
  assert.throws(() => resolveLaunch(cmd, ['ok', 'line\r\nbreak']), /multi-line/);

  const args = ['%PATH%', 'a b%'];
  const launch = resolveLaunch(cmd, args);
  assert.equal(launch.shell, true);
  const r = spawnSync(launch.command, { shell: true, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), args);
});

test('run() resolves when its log stream fails to open', async () => {
  const result = await run(process.execPath, ['-e', 'console.log("ok")'], {
    raw: true,
    logFile: path.join(ROOT, 'missing-dir', 'attempt.log'),
  });
  assert.equal(result.code, 0);
  assert.match(result.stdout, /ok/);
});

test('run() kills grandchildren that keep the pipe open after the child exits', { skip: isWin ? 'taskkill cannot find a tree by a dead parent pid' : false }, async () => {
  const pidFile = path.join(ROOT, 'grandchild.pid');
  const script = `
    const fs = require('node:fs');
    const { spawn } = require('node:child_process');
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(function(){}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));
    setTimeout(() => process.exit(0), 50);
  `;
  let pid = null;
  try {
    const result = await run(process.execPath, ['-e', script], { raw: true });
    assert.equal(result.code, 0);
    pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await waitFor(() => !alive(pid), 'the pipe-holding grandchild to die', 5000);
  } finally {
    killExternal(pid || 0);
  }
});
