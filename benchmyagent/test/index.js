'use strict';

// Node's test runner isolates each file in its own child process. app-server.test.js
// replaces process.env.PATH while it runs, so requiring every suite into one process
// breaks git/node lookups in the other files. Pass the files explicitly instead of a
// directory or shell glob: that works on Windows and on Node 18.19 through 24.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Overridable so run-all.test.js can point this at a scratch folder and prove the
// exit code without recursing into itself.
const dir = process.env.BENCHMYAGENT_TEST_DIR || __dirname;
const files = fs
  .readdirSync(dir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => path.join(dir, name));

const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(run.status === null ? 1 : run.status);
