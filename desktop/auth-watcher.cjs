'use strict';

// Polls the school session during the embedded official-login flow.
// It is deliberately small and host-independent so the auto-return behaviour can be unit tested.
function createAuthWatcher({
  checkSession,
  onSuccess,
  onTimeout,
  shouldContinue = () => true,
  intervalMs = 2000,
  timeoutMs = 5 * 60 * 1000
} = {}) {
  if (typeof checkSession !== 'function') throw new TypeError('checkSession is required');
  let timer = null;
  let running = false;
  let startedAt = 0;
  let checking = false;

  function stop() {
    running = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  async function tick() {
    if (!running) return;
    if (!shouldContinue()) {
      stop();
      return;
    }
    if (Date.now() - startedAt >= timeoutMs) {
      stop();
      if (typeof onTimeout === 'function') onTimeout();
      return;
    }
    if (checking) return;
    checking = true;
    try {
      const result = await checkSession();
      if (!running) return;
      if (result?.kind === 'ok' && result.data && result.data.studentInfoId != null) {
        stop();
        if (typeof onSuccess === 'function') onSuccess(result);
      }
    } catch {
      // Network hiccups should not end the login watch; the timeout still bounds it.
    } finally {
      checking = false;
    }
  }

  function start() {
    stop();
    running = true;
    startedAt = Date.now();
    timer = setInterval(() => { void tick(); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    void tick();
  }

  return { start, stop, tick, get active() { return running; } };
}

module.exports = { createAuthWatcher };
