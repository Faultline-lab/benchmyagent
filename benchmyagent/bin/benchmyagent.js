#!/usr/bin/env node
'use strict';

const [major] = process.versions.node.split('.').map(Number);
if (major < 20) {
  console.error(`benchmyagent needs Node.js 20 or newer (you have ${process.versions.node}).`);
  process.exit(1);
}

require('../src/cli').main(process.argv.slice(2)).then(
  (code) => process.exit(code || 0),
  (err) => {
    console.error(`\nbenchmyagent: ${err && err.message ? err.message : err}`);
    if (process.env.BENCHMYAGENT_DEBUG) console.error(err);
    process.exit(1);
  }
);
