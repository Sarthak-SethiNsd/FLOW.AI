/**
 * Pure lifecycle, error-classification, and timer helper utilities for
 * Practice Mode (MediaPipe / camera) and Watch Mode (alt-view countdown).
 *
 * Kept framework-free so every helper can be unit-tested with `node --test`.
 */

/**
 * Classifies camera / getUserMedia errors into safe, actionable user messages.
 * Never exposes raw internal error strings to the UI.
 *
 * @param {Error|{name?: string}|null|undefined} err
 * @returns {{ code: string, message: string, retryable: boolean }}
 */
export function classifyCameraError(err) {
  const name = typeof err?.name === 'string' ? err.name : '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      code: 'permission_denied',
      message:
        'Camera permission was denied. Please allow camera access in your browser settings and try again.',
      retryable: true,
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      code: 'device_unavailable',
      message:
        'No camera device was found. Please connect a camera and click Retry.',
      retryable: true,
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      code: 'device_in_use',
      message:
        'Your camera appears to be in use by another app or tab. Close it and click Retry.',
      retryable: true,
    };
  }

  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      code: 'constraints_error',
      message:
        'Your camera does not support the requested video settings. Please try another camera or retry.',
      retryable: true,
    };
  }

  return {
    code: 'camera_error',
    message:
      'Unable to access the camera right now. Please check your camera permissions and click Retry.',
    retryable: true,
  };
}

/**
 * Classifies MediaPipe / browser capability errors into safe, actionable messages.
 *
 * @param {'unsupported'|'script_load'|'init_failed'|'detection_failed'|string} stage
 * @returns {{ code: string, message: string, retryable: boolean }}
 */
export function classifyMediaPipeError(stage) {
  switch (stage) {
    case 'unsupported':
      return {
        code: 'unsupported',
        message:
          'Your browser does not support camera access required for Practice Mode. Please use a modern browser over HTTPS.',
        retryable: false,
      };
    case 'script_load':
      return {
        code: 'script_load',
        message:
          'Failed to load the pose detection library. Check your internet connection and click Retry.',
        retryable: true,
      };
    case 'init_failed':
      return {
        code: 'init_failed',
        message:
          'Could not initialize pose detection. Please click Retry to restart the session.',
        retryable: true,
      };
    case 'detection_failed':
      return {
        code: 'detection_failed',
        message:
          'Camera is active, but pose detection stopped responding. Click Retry to restart tracking.',
        retryable: true,
      };
    default:
      return {
        code: 'init_failed',
        message:
          'An unexpected error occurred while setting up Practice Mode. Please click Retry.',
        retryable: true,
      };
  }
}

/**
 * Safely stops every track on a MediaStream.
 * @param {MediaStream|null|undefined} stream
 */
export function stopMediaStream(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return;
  const tracks = stream.getTracks();
  for (const track of tracks) {
    try {
      if (typeof track?.stop === 'function') {
        track.stop();
      }
    } catch {
      // Ignore already-stopped or driver-released tracks during cleanup.
    }
  }
}

/**
 * Safely stops a MediaPipe Camera instance.
 * @param {{ stop?: Function }|null|undefined} cameraInstance
 */
export function safeStopCamera(cameraInstance) {
  if (!cameraInstance || typeof cameraInstance.stop !== 'function') return;
  try {
    const result = cameraInstance.stop();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // Ignore cleanup errors on already-stopped camera instances.
  }
}

/**
 * Safely closes a MediaPipe Pose instance.
 * @param {{ close?: Function }|null|undefined} poseInstance
 */
export function safeClosePose(poseInstance) {
  if (!poseInstance || typeof poseInstance.close !== 'function') return;
  try {
    const result = poseInstance.close();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // Ignore cleanup errors on already-closed pose instances.
  }
}

/**
 * Creates a monotonically increasing generation guard so stale async
 * callbacks (script loads, getUserMedia resolutions, pose.send results)
 * cannot mutate state after a restart or unmount.
 */
export function createMediaSessionGuard() {
  let generation = 0;
  return {
    next() {
      generation += 1;
      return generation;
    },
    isCurrent(gen) {
      return gen === generation;
    },
    invalidate() {
      generation += 1;
    },
    current() {
      return generation;
    },
  };
}

/**
 * Creates a single-active countdown timer controller for Watch Mode.
 * Guarantees at most one active interval and one active timeout at any time.
 *
 * Accepts optional timer functions for deterministic unit testing.
 */
export function createCountdownTimerController({
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  nowFn = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
} = {}) {
  let intervalId = null;
  let timeoutId = null;
  let startTime = null;
  let remainingMs = 0;
  let token = 0;

  const clearHandles = () => {
    if (intervalId !== null) {
      clearIntervalFn(intervalId);
      intervalId = null;
    }
    if (timeoutId !== null) {
      clearTimeoutFn(timeoutId);
      timeoutId = null;
    }
  };

  return {
    start(ms, { onTick, onComplete, emitInitial = true } = {}) {
      clearHandles();
      token += 1;
      const activeToken = token;
      const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
      remainingMs = safeMs;
      startTime = nowFn();

      if (emitInitial && onTick) {
        onTick(safeMs / 1000);
      }

      if (safeMs === 0) {
        startTime = null;
        if (onComplete) onComplete();
        return;
      }

      intervalId = setIntervalFn(() => {
        if (activeToken !== token || startTime === null) {
          clearHandles();
          return;
        }
        const elapsed = nowFn() - startTime;
        const rem = Math.max(0, remainingMs - elapsed);
        if (onTick) onTick(rem / 1000);
        if (rem <= 0 && intervalId !== null) {
          clearIntervalFn(intervalId);
          intervalId = null;
        }
      }, 100);

      timeoutId = setTimeoutFn(() => {
        if (activeToken !== token) return;
        clearHandles();
        remainingMs = 0;
        startTime = null;
        if (onTick) onTick(0);
        if (onComplete) onComplete();
      }, safeMs);
    },

    pause() {
      if (startTime !== null) {
        const elapsed = nowFn() - startTime;
        remainingMs = Math.max(0, remainingMs - elapsed);
        startTime = null;
      }
      token += 1;
      clearHandles();
      return remainingMs;
    },

    clear() {
      token += 1;
      startTime = null;
      clearHandles();
    },

    setRemaining(ms) {
      remainingMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
    },

    getRemainingMs() {
      return remainingMs;
    },

    hasActiveTimers() {
      return intervalId !== null || timeoutId !== null;
    },
  };
}
