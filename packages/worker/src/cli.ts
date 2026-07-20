#!/usr/bin/env bun
/**
 * Usage: bun packages/worker/src/cli.ts
 * Prefer importing runWorker from your own entry that registers tasks.
 */
console.error(
  "Register tasks in your own entry file and call runWorker({ apiUrl, workerToken, tasks }).\nSee examples/basic.",
);
process.exit(1);
