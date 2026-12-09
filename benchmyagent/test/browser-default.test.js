'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { cli } = require('./helpers');
const { parseArgs, pickCommand } = require('../src/cli');

test('no arguments opens the local app', () => {
  assert.equal(pickCommand(parseArgs([])), 'app');
});

test('--cli selects the terminal flow', () => {
  assert.equal(pickCommand(parseArgs(['--cli'])), 'cli');
});

test('run flags without a subcommand select run', () => {
  assert.equal(pickCommand(parseArgs(['--agents', 'oracle', '--yes'])), 'run');
});

test('--version prints 0.3.0', () => {
  const r = cli(['--version']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '0.3.0');
});

test('package is benchmyagent with a single bin', () => {
  const pkg = require('../package.json');
  assert.equal(pkg.name, 'benchmyagent');
  assert.deepEqual(pkg.bin, { benchmyagent: 'bin/benchmyagent.js' });
});
