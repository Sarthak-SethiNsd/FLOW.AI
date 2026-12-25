import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCameraError,
  classifyMediaPipeError,
  stopMediaStream,
  safeStopCamera,
  safeClosePose,
  createMediaSessionGuard,
  createCountdownTimerController,
} from '../src/utils/mediaLifecycle.js';

// ---------------------------------------------------------------------------
// 1. Camera & MediaPipe error classification (no raw internal error leakage)
// ---------------------------------------------------------------------------
test('classifyCameraError maps known DOMException names to safe actionable messages', () => {
  const denied = classifyCameraError({ name: 'NotAllowedError', message: 'secret internal detail' });
  assert.equal(denied.code, 'permission_denied');
  assert.equal(denied.retryable, true);
  assert.doesNotMatch(denied.message, /secret internal detail/i);

  assert.equal(classifyCameraError({ name: 'PermissionDeniedError' }).code, 'permission_denied');
  assert.equal(classifyCameraError({ name: 'NotFoundError' }).code, 'device_unavailable');
  assert.equal(classifyCameraError({ name: 'DevicesNotFoundError' }).code, 'device_unavailable');
  assert.equal(classifyCameraError({ name: 'NotReadableError' }).code, 'device_in_use');
  assert.equal(classifyCameraError({ name: 'TrackStartError' }).code, 'device_in_use');
  assert.equal(classifyCameraError({ name: 'AbortError' }).code, 'device_in_use');
  assert.equal(classifyCameraError({ name: 'OverconstrainedError' }).code, 'constraints_error');

  const fallback = classifyCameraError(new Error('raw stacktrace info'));
  assert.equal(fallback.code, 'camera_error');
  assert.equal(fallback.retryable, true);
  assert.doesNotMatch(fallback.message, /raw stacktrace info/i);
});

test('classifyMediaPipeError distinguishes unsupported vs retryable failures', () => {
  const unsupported = classifyMediaPipeError('unsupported');
  assert.equal(unsupported.code, 'unsupported');
  assert.equal(unsupported.retryable, false);

  const scriptLoad = classifyMediaPipeError('script_load');
  assert.equal(scriptLoad.code, 'script_load');
  assert.equal(scriptLoad.retryable, true);

  const initFailed = classifyMediaPipeError('init_failed');
  assert.equal(initFailed.code, 'init_failed');
  assert.equal(initFailed.retryable, true);

  const detectionFailed = classifyMediaPipeError('detection_failed');
  assert.equal(detectionFailed.code, 'detection_failed');
  assert.equal(detectionFailed.retryable, true);

  const unknown = classifyMediaPipeError('unexpected');
  assert.equal(unknown.code, 'init_failed');
  assert.equal(unknown.retryable, true);
});

// ---------------------------------------------------------------------------
// 2. Resource cleanup helpers
// ---------------------------------------------------------------------------
test('stopMediaStream stops every track and tolerates null or throwing tracks', () => {
  assert.doesNotThrow(() => stopMediaStream(null));
  assert.doesNotThrow(() => stopMediaStream({}));

  const stopped = [];
  const stream = {
    getTracks: () => [
      { stop: () => stopped.push('video-0') },
      { stop: () => { throw new Error('already ended'); } },
      { stop: () => stopped.push('video-2') },
    ],
  };

  assert.doesNotThrow(() => stopMediaStream(stream));
  assert.deepEqual(stopped, ['video-0', 'video-2']);
});

test('safeStopCamera and safeClosePose handle sync throws and rejected promises', async () => {
  assert.doesNotThrow(() => safeStopCamera(null));
  assert.doesNotThrow(() => safeClosePose(undefined));

  let cameraStopped = 0;
  safeStopCamera({ stop: () => { cameraStopped += 1; } });
  assert.equal(cameraStopped, 1);

  assert.doesNotThrow(() => safeStopCamera({ stop: () => { throw new Error('boom'); } }));
  assert.doesNotThrow(() => safeStopCamera({ stop: () => Promise.reject(new Error('async boom')) }));

  let poseClosed = 0;
  safeClosePose({ close: () => { poseClosed += 1; } });
  assert.equal(poseClosed, 1);

  assert.doesNotThrow(() => safeClosePose({ close: () => { throw new Error('boom'); } }));
  assert.doesNotThrow(() => safeClosePose({ close: () => Promise.reject(new Error('async boom')) }));

  // Allow microtasks from rejected promises to settle without unhandledRejection
  await Promise.resolve();
});

// ---------------------------------------------------------------------------
// 3. Session generation guard against async races
// ---------------------------------------------------------------------------
test('createMediaSessionGuard invalidates stale generations cleanly', () => {
  const guard = createMediaSessionGuard();
  const g1 = guard.next();
  assert.equal(guard.isCurrent(g1), true);

  const g2 = guard.next();
  assert.equal(guard.isCurrent(g1), false);
  assert.equal(guard.isCurrent(g2), true);

  guard.invalidate();
  assert.equal(guard.isCurrent(g2), false);
});

// ---------------------------------------------------------------------------
// 4. Watch Mode countdown timer controller (single active interval/timeout)
// ---------------------------------------------------------------------------
function createFakeTimers() {
  let now = 0;
  let nextId = 1;
  const intervals = new Map();
  const timeouts = new Map();

  return {
    advance(ms) {
      now += ms;
    },
    getActiveIntervalCount() {
      return intervals.size;
    },
    getActiveTimeoutCount() {
      return timeouts.size;
    },
    fireAllIntervals() {
      for (const fn of Array.from(intervals.values())) {
        fn();
      }
    },
    fireAllTimeouts() {
      for (const fn of Array.from(timeouts.values())) {
        fn();
      }
    },
    getIntervalSnapshot() {
      return Array.from(intervals.values());
    },
    getTimeoutSnapshot() {
      return Array.from(timeouts.values());
    },
    api: {
      nowFn: () => now,
      setIntervalFn(fn) {
        const id = nextId++;
        intervals.set(id, fn);
        return id;
      },
      clearIntervalFn(id) {
        intervals.delete(id);
      },
      setTimeoutFn(fn) {
        const id = nextId++;
        timeouts.set(id, fn);
        return id;
      },
      clearTimeoutFn(id) {
        timeouts.delete(id);
      },
    },
  };
}

test('countdown timer controller keeps at most one active interval across restarts', () => {
  const fake = createFakeTimers();
  const ctrl = createCountdownTimerController(fake.api);

  ctrl.start(2500);
  assert.equal(fake.getActiveIntervalCount(), 1);
  assert.equal(fake.getActiveTimeoutCount(), 1);

  // Repeated start/restart must replace previous handles, never stack them
  ctrl.start(2500);
  ctrl.start(2500);
  assert.equal(fake.getActiveIntervalCount(), 1);
  assert.equal(fake.getActiveTimeoutCount(), 1);

  ctrl.clear();
  assert.equal(fake.getActiveIntervalCount(), 0);
  assert.equal(fake.getActiveTimeoutCount(), 0);
  assert.equal(ctrl.hasActiveTimers(), false);
});

test('countdown timer pause clears timers and preserves remaining duration', () => {
  const fake = createFakeTimers();
  const ctrl = createCountdownTimerController(fake.api);
  const ticks = [];
  let completed = 0;

  ctrl.start(2500, {
    onTick: (v) => ticks.push(v),
    onComplete: () => { completed += 1; },
  });

  const staleIntervals = fake.getIntervalSnapshot();
  const staleTimeouts = fake.getTimeoutSnapshot();

  fake.advance(800);
  fake.fireAllIntervals();
  const remaining = ctrl.pause();
  assert.equal(remaining, 1700);
  assert.equal(fake.getActiveIntervalCount(), 0);
  assert.equal(fake.getActiveTimeoutCount(), 0);

  // Even if a stale callback fires manually, it must not mutate state
  const tickCountAtPause = ticks.length;
  for (const fn of staleIntervals) fn();
  for (const fn of staleTimeouts) fn();
  assert.equal(ticks.length, tickCountAtPause);
  assert.equal(completed, 0);

  // Resume with remaining time and complete
  ctrl.start(remaining, {
    onTick: (v) => ticks.push(v),
    onComplete: () => { completed += 1; },
  });
  assert.equal(fake.getActiveIntervalCount(), 1);
  assert.equal(fake.getActiveTimeoutCount(), 1);

  fake.advance(1700);
  fake.fireAllTimeouts();
  assert.equal(completed, 1);
  assert.equal(fake.getActiveIntervalCount(), 0);
  assert.equal(fake.getActiveTimeoutCount(), 0);
  assert.equal(ctrl.getRemainingMs(), 0);
});

test('countdown timer respects emitInitial: false and handles zero duration', () => {
  const fake = createFakeTimers();
  const ctrl = createCountdownTimerController(fake.api);
  const ticks = [];
  let completed = 0;

  ctrl.start(2500, {
    emitInitial: false,
    onTick: (v) => ticks.push(v),
    onComplete: () => { completed += 1; },
  });
  assert.deepEqual(ticks, []);
  ctrl.clear();

  ctrl.start(0, {
    onTick: (v) => ticks.push(v),
    onComplete: () => { completed += 1; },
  });
  assert.deepEqual(ticks, [0]);
  assert.equal(completed, 1);
  assert.equal(ctrl.hasActiveTimers(), false);
});
