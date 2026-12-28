'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAuthWatcher } = require('./auth-watcher.cjs');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('auth watcher stops and reports success once the session is authenticated', async () => {
  let calls = 0;
  let successes = 0;
  let timeouts = 0;
  const watcher = createAuthWatcher({
    intervalMs: 5,
    timeoutMs: 1000,
    checkSession: async () => {
      calls += 1;
      return calls < 2 ? { kind: 'auth' } : { kind: 'ok', data: { studentInfoId: 42 } };
    },
    onSuccess: () => { successes += 1; },
    onTimeout: () => { timeouts += 1; }
  });
  watcher.start();
  for (let i = 0; i < 100 && successes === 0; i += 1) await wait(10);
  assert.equal(successes, 1);
  assert.equal(timeouts, 0);
  assert.equal(watcher.active, false);
  assert.ok(calls >= 2);
});

test('auth watcher times out when the user never finishes verification', async () => {
  let timeouts = 0;
  const watcher = createAuthWatcher({
    intervalMs: 5,
    timeoutMs: 40,
    checkSession: async () => ({ kind: 'auth' }),
    onTimeout: () => { timeouts += 1; }
  });
  watcher.start();
  for (let i = 0; i < 100 && timeouts === 0; i += 1) await wait(10);
  assert.equal(timeouts, 1);
  assert.equal(watcher.active, false);
});

test('auth watcher stops silently when the view is no longer the login view', async () => {
  let calls = 0;
  let successes = 0;
  let timeouts = 0;
  let continueWatching = true;
  const watcher = createAuthWatcher({
    intervalMs: 5,
    timeoutMs: 1000,
    shouldContinue: () => continueWatching,
    checkSession: async () => { calls += 1; return { kind: 'auth' }; },
    onSuccess: () => { successes += 1; },
    onTimeout: () => { timeouts += 1; }
  });
  watcher.start();
  await wait(20);
  continueWatching = false;
  for (let i = 0; i < 30 && watcher.active; i += 1) await wait(10);
  assert.equal(watcher.active, false);
  assert.equal(successes, 0);
  assert.equal(timeouts, 0);
  assert.ok(calls >= 1);
});

test('manual stop cancels the watcher', async () => {
  let calls = 0;
  const watcher = createAuthWatcher({
    intervalMs: 5,
    timeoutMs: 1000,
    checkSession: async () => { calls += 1; return { kind: 'auth' }; }
  });
  watcher.start();
  await wait(20);
  watcher.stop();
  const stoppedAt = calls;
  await wait(40);
  assert.equal(watcher.active, false);
  assert.equal(calls, stoppedAt);
});
