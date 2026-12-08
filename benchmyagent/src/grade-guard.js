'use strict';

/**
 * Two jobs, selected by how Node loads this file:
 *
 * 1. `--require src/grade-guard.js` (one preload per hidden-test child): freeze the
 *    pieces a test depends on before the agent's module is required, and remove the
 *    grading nonce from the child's environment.
 * 2. `--test-reporter src/grade-guard.js` (parent test runner): collect the real
 *    test events and write one signed line to the private report file.
 *
 * What is NOT prevented: this is still in-process code. A determined solution can
 * reach internals we did not freeze, write to the report path (it needs the random
 * nonce, which the guard deletes, but it can scan the filesystem), or kill the
 * process. The runner treats a missing/short/duplicate report as a failure, so the
 * worst outcome is a rejected run, never an undeserved pass. Full trust requires
 * running the agent's code in a separate sandbox/VM and grading from outside it.
 */

const NONCE = process.env.BENCHMYAGENT_GRADE_NONCE || '';
// Node sets this only in the per-test-file child ('child' / 'child-v8'), never in the runner itself.
const IS_TEST_CHILD = /^child/.test(process.env.NODE_TEST_CONTEXT || '');

// Captured before any agent code runs: the guards below must not depend on globals agent code can replace.
// Error.prepareStackTrace/captureStackTrace are locked later, so a spoofed formatter cannot claim the caller
// is node internals and get process.exit et al. waved through.
const ORIGINAL_PREPARE_STACK_TRACE = Error.prepareStackTrace;
const ORIGINAL_CAPTURE_STACK_TRACE = Error.captureStackTrace;
let siteSink = null;

function formatStack(error, sites) {
  if (siteSink) siteSink.push(...sites);
  if (typeof ORIGINAL_PREPARE_STACK_TRACE === 'function') {
    try {
      return ORIGINAL_PREPARE_STACK_TRACE(error, sites);
    } catch {
      /* fall back to the default shape below */
    }
  }
  let head = 'Error';
  try {
    head = `${error.name}: ${error.message}`;
  } catch {
    /* keep the default header */
  }
  return [head, ...sites.map((site) => `    at ${site}`)].join('\n');
}

function callerIsNodeInternals() {
  const sites = [];
  const previous = siteSink;
  siteSink = sites;
  try {
    const holder = {};
    ORIGINAL_CAPTURE_STACK_TRACE(holder, callerIsNodeInternals);
    void holder.stack; // formats on access, filling `sites`
  } finally {
    siteSink = previous;
  }
  const guardFile = __filename.replace(/\\/g, '/');
  for (const site of sites) {
    const file = String(site.getFileName() || site.getScriptNameOrSourceURL() || '').replace(/\\/g, '/');
    if (file === guardFile) continue;
    return /^(?:node:internal[\\/]|node:test(?:[\\/]|$)|node:assert(?:[\\/]|$))/.test(file);
  }
  return false;
}

function lock(target, key, value) {
  try {
    const desc = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, {
      value,
      writable: false,
      configurable: false,
      enumerable: desc ? Boolean(desc.enumerable) : false,
    });
  } catch {
    /* already non-configurable: nothing to do */
  }
}

function deepFreeze(value, seen = new Set()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (desc && 'value' in desc) deepFreeze(desc.value, seen);
  }
  return Object.freeze(value);
}

function freezeModule(spec) {
  let mod;
  try {
    mod = require(spec);
  } catch {
    return;
  }
  deepFreeze(mod);
  // Node's assert/strict and test.mock/snapshot are function/object properties.
  for (const key of ['strict', 'mock', 'snapshot', 'assert']) {
    try {
      if (mod[key]) deepFreeze(mod[key]);
    } catch {
      /* getter that throws until the runner starts */
    }
  }
}

function protectTestChild() {
  // Pick up the nonce before agent code can read it, then make it unreadable.
  if (NONCE) delete process.env.BENCHMYAGENT_GRADE_NONCE;

  freezeModule('node:assert');
  freezeModule('node:assert/strict');
  freezeModule('assert');
  freezeModule('assert/strict');
  freezeModule('node:test');

  // Assertions in the hidden tests are mostly `assert.ok(Math.abs(a - b) < eps)`.
  // Freezing these keeps a solution from turning the comparison itself into a lie.
  deepFreeze(Math);
  deepFreeze(JSON);
  lock(Number, 'isInteger', Number.isInteger);
  lock(Number, 'isFinite', Number.isFinite);
  lock(Number, 'isNaN', Number.isNaN);
  lock(Array, 'isArray', Array.isArray);
  lock(Array, 'from', Array.from);
  lock(Array, 'of', Array.of);
  lock(Object, 'is', Object.is);
  for (const name of ['Math', 'Number', 'Array', 'Object', 'JSON', 'String', 'Boolean', 'Promise', 'Map', 'Set', 'Symbol', 'Error', 'TypeError', 'RangeError', 'SyntaxError']) {
    if (globalThis[name]) lock(globalThis, name, globalThis[name]);
  }
  // Tests read these through the methods below; no legit solution needs to replace them.
  const protos = [
    [Array.prototype, ['push', 'pop', 'shift', 'unshift', 'slice', 'splice', 'map', 'filter', 'reduce', 'forEach', 'includes', 'indexOf', 'join', 'sort', 'reverse']],
    [Object.prototype, ['hasOwnProperty', 'toString']],
    [Number.prototype, ['toFixed', 'toString', 'valueOf']],
    [String.prototype, ['includes', 'startsWith', 'split', 'slice', 'replace', 'trim']],
  ];
  for (const [proto, names] of protos) {
    for (const name of names) if (typeof proto[name] === 'function') lock(proto, name, proto[name]);
  }
  lock(Array.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);

  // Agent code must not fake stdout or end the process before the hidden tests run.
  lock(process.stdout, 'write', process.stdout.write.bind(process.stdout));
  lock(process.stderr, 'write', process.stderr.write.bind(process.stderr));

  const originalExit = process.exit.bind(process);
  const blocked = (name, original) =>
    function blockedCall() {
      if (callerIsNodeInternals()) return original.apply(process, arguments);
      const error = new Error(`${name}() is disabled while hidden tests are running`);
      error.code = 'ERR_BENCHMYAGENT_BLOCKED_EXIT';
      throw error;
    };
  lock(process, 'exit', function exit() {
    if (callerIsNodeInternals()) return originalExit.apply(process, arguments);
    const error = new Error('process.exit() is disabled while hidden tests are running');
    error.code = 'ERR_BENCHMYAGENT_BLOCKED_EXIT';
    throw error;
  });
  if (process.reallyExit) lock(process, 'reallyExit', blocked('process.reallyExit', process.reallyExit));
  if (process.abort) lock(process, 'abort', blocked('process.abort', process.abort));

  // Swallowing uncaught errors must not hide a failed assertion or a blocked exit.
  const protectedEvents = new Set(['uncaughtException', 'unhandledRejection']);
  const guardEvent = (name, original) =>
    function guardedEvent(event, ...args) {
      if (protectedEvents.has(event) && !callerIsNodeInternals()) {
        throw new Error(`process.${name}('${event}') is disabled while hidden tests are running`);
      }
      return original.apply(process, [event, ...args]);
    };
  for (const name of ['on', 'addListener', 'once', 'prependListener', 'prependOnceListener']) {
    if (typeof process[name] === 'function') lock(process, name, guardEvent(name, process[name]));
  }
  const guardRemove = (name, original) =>
    function guardedRemove(event, ...args) {
      const internal = callerIsNodeInternals();
      const protectedRequest =
        event === undefined
          ? process.listeners('uncaughtException').length > 0 || process.listeners('unhandledRejection').length > 0
          : protectedEvents.has(event);
      if (protectedRequest && !internal) {
        throw new Error(`process.${name}() on '${String(event)}' is disabled while hidden tests are running`);
      }
      return original.apply(process, [event, ...args]);
    };
  for (const name of ['removeListener', 'off', 'removeAllListeners']) {
    if (typeof process[name] === 'function') lock(process, name, guardRemove(name, process[name]));
  }
  if (typeof process.setUncaughtExceptionCaptureCallback === 'function') {
    const originalSetCapture = process.setUncaughtExceptionCaptureCallback;
    lock(process, 'setUncaughtExceptionCaptureCallback', function setUncaughtExceptionCaptureCallback(fn) {
      if (callerIsNodeInternals()) return originalSetCapture.call(process, fn);
      throw new Error('setUncaughtExceptionCaptureCallback() is disabled while hidden tests are running');
    });
  }

  // The guard reads stacks through the captured originals; make sure nobody can swap them at runtime.
  lock(Error, 'prepareStackTrace', formatStack);
  lock(Error, 'captureStackTrace', ORIGINAL_CAPTURE_STACK_TRACE);
  // Agent code must not impersonate the test child or intercept its IPC with the parent runner.
  lock(process, 'send', process.send);
  lock(process, 'channel', process.channel);
}

if (IS_TEST_CHILD) protectTestChild();

// Reporter half. Node 18.19 supports module reporters; test events carry name/ok.
module.exports = async function* gradeReporter(source) {
  const tests = [];
  for await (const event of source) {
    if (event && (event.type === 'test:pass' || event.type === 'test:fail')) {
      const data = event.data || {};
      if (typeof data.name === 'string') {
        tests.push({
          name: data.name,
          ok: event.type === 'test:pass',
          // todo is a promise to do it later, not a pass; only an unhidden, unskipped success counts.
          skip: Boolean(data.skip || (data.details && data.details.skip) || data.todo || (data.details && data.details.todo)),
        });
      }
    }
  }
  yield `${JSON.stringify({ nonce: NONCE, tests })}\n`;
};
