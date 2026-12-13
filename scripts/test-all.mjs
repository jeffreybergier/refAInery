#!/usr/bin/env node
// Run every refAInery suite in a sandbox that belongs to this checkout.
//
// Two failure modes this exists to prevent:
//
//   1. A suite quietly reading or writing the real ~/.config/refainery,
//      ~/.local/state/refainery or XDG_RUNTIME_DIR. The suites are largely
//      hermetic already, but that is a property of each one, not of the
//      repository, and one test that forgets is enough to make two concurrent
//      checkouts interfere. Everything here points at ./.test-env instead.
//
//   2. A green run that dropped tests. node:test prints a "skipped" count and
//      still exits 0, so a suite that skipped everything looks like a pass.
//      Every suite's counts are parsed and any skip is a failure.
//
// Usage:
//   scripts/test-all.mjs [--with-host] [--with-browser] [--with-spec] [--keep]
//
// --with-host     also run the host Pi suite (needs a pi binary)
// --with-browser  also run the Chromium session suite (needs chromium)
// --with-spec     also run requirements traceability
// --keep          leave .test-env in place instead of wiping it first
//
// The default run needs no container runtime, and neither does --with-spec
// any more: the spec check uses a host StrictDoc when one is installed and
// falls back to a container otherwise. It is a live CI gate on FLOOR pull
// requests, so it stays available here even though nothing else in the
// project uses containers.
//
// Suites whose runtime is missing are reported as "not run", never as a pass.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = join(root, '.test-env');
const argv = process.argv.slice(2);
const keep = argv.includes('--keep');

const dirs = Object.fromEntries(['config', 'state', 'cache', 'control', 'tmp']
  .map(name => [name, join(sandbox, name)]));

if (!keep) rmSync(sandbox, { recursive: true, force: true });
for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
// The control launcher refuses a directory that is not private.
mkdirSync(dirs.control, { recursive: true, mode: 0o700 });

// No config is seeded on purpose. examples/host.json points defaultModel at a
// live gufo provider, and the suites are hermetic without it, so seeding would
// add a network dependency to a run that is supposed to be offline.
const sandboxEnv = {
  ...process.env,
  REFAINERY_CONFIG_DIR: dirs.config,
  REFAINERY_STATE_DIR: dirs.state,
  REFAINERY_CACHE_DIR: dirs.cache,
  REFAINERY_CONTROL_DIR: dirs.control,
  XDG_RUNTIME_DIR: dirs.control,
  XDG_STATE_HOME: dirs.state,
  XDG_CONFIG_HOME: dirs.config,
  XDG_CACHE_HOME: dirs.cache,
  TMPDIR: dirs.tmp,
  PI_OFFLINE: '1',
};

const run = (command, args, cwd) => new Promise(resolveRun => {
  const child = spawn(command, args, { cwd: join(root, cwd), env: sandboxEnv });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  child.on('error', error => resolveRun({ code: 1, output: output + String(error) }));
  child.on('exit', code => resolveRun({ code: code ?? 1, output }));
});

const count = (output, key) => {
  const match = output.match(new RegExp(`^ℹ ${key} (\\d+)$`, 'm'));
  return match ? Number(match[1]) : undefined;
};

const findExecutable = (...names) => {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (candidate && existsSync(candidate)) return candidate;
    }
  }
  return undefined;
};

// kind 'test' suites print node:test counts and must run every test they
// contain. kind 'tool' suites (tsc, the spec check) verify something else, so
// only their exit status means anything.
const suites = [
  { name: 'floor  tests', cwd: 'refAInery-floor', command: 'npm', args: ['test'], kind: 'test' },
  { name: 'floor  types', cwd: 'refAInery-floor', command: 'npm', args: ['run', 'check'], kind: 'tool' },
  { name: 'noc    tests', cwd: 'refAInery-noc', command: 'npm', args: ['test'], kind: 'test' },
  { name: 'mess   tests', cwd: 'refAInery-mess', command: 'npm', args: ['test'], kind: 'test' },
  { name: 'mess   integration', cwd: '.', command: 'node', args: ['--test', 'scripts/test-mess-send.mjs'], kind: 'test' },
];

if (argv.includes('--with-host')) {
  const pi = process.env.REFAINERY_TEST_PI_BIN ?? findExecutable('pi');
  suites.push(pi
    ? { name: 'floor  host', cwd: 'refAInery-floor', command: 'npm', args: ['run', 'test:host'], kind: 'test' }
    : { name: 'floor  host', skip: 'no pi binary on PATH' });
}

if (argv.includes('--with-browser')) {
  const chromium = findExecutable('chromium', 'chromium-browser', 'google-chrome');
  suites.push(chromium
    ? { name: 'floor  browser', cwd: 'refAInery-floor', command: 'node', args: ['--test', 'tests/browser-sessions.mjs'], kind: 'test' }
    : { name: 'floor  browser', skip: 'no chromium on PATH' });
}

if (argv.includes('--with-spec')) {
  // The check prefers a host StrictDoc and only needs a container engine when
  // there is none, so either one is enough to run it.
  const engine = findExecutable('strictdoc') ?? findExecutable('podman', 'docker');
  suites.push(engine
    ? { name: 'spec   check', cwd: 'refAInery-spec', command: './check', args: [], kind: 'tool' }
    : { name: 'spec   check', skip: 'no strictdoc, podman or docker on PATH' });
}

const results = [];
for (const suite of suites) {
  if (suite.skip) {
    console.log(`NOT RUN  ${suite.name.padEnd(16)} ${suite.skip}`);
    results.push({ ...suite, status: 'not-run' });
    continue;
  }
  const { code, output } = await run(suite.command, suite.args, suite.cwd);
  const isTest = suite.kind === 'test';
  const tests = count(output, 'tests');
  const pass = count(output, 'pass');
  const skipped = count(output, 'skipped') ?? 0;

  let status;
  if (code !== 0) status = 'fail';
  else if (isTest && tests === undefined) status = 'unknown';
  else if (isTest && skipped > 0) status = 'skipped';
  else status = 'pass';

  const detail = tests === undefined ? '' : `  ${pass}/${tests} passed, ${skipped} skipped`;
  console.log(`${status === 'pass' ? 'PASS    ' : status === 'fail' ? 'FAIL    ' : 'CHECK   '} ${suite.name.padEnd(16)}${detail}`);
  if (status === 'skipped') {
    console.error(`  ${suite.name} skipped ${skipped} test(s); a skipped test is not a passing test.`);
    console.error('  Re-run with the output visible to see which were skipped and why.');
  }
  if (status === 'unknown') {
    console.error(`  ${suite.name} produced no test summary, so nothing was verified.`);
  }
  if (status === 'fail') console.error(output.split('\n').slice(-25).join('\n'));
  results.push({ ...suite, status, skipped });
}

const bad = results.filter(r => r.status !== 'pass' && r.status !== 'not-run');
const notRun = results.filter(r => r.status === 'not-run');
console.log('');
if (bad.length) {
  console.error(`${bad.length} suite(s) did not pass: ${bad.map(r => r.name.trim()).join(', ')}`);
  process.exitCode = 1;
} else if (notRun.length) {
  console.log(`All run suites passed. Not run: ${notRun.map(r => r.name.trim()).join(', ')}.`);
} else {
  console.log('All suites passed.');
}