/**
 * Pure UX helper utilities for Phase 4:
 * - Navigation active state
 * - Pose subtitle deduplication
 * - Chatbot welcome message localization & reset
 * - Quota window expiration check
 * - Localized camera/MediaPipe error key lookup
 */

/**
 * Determines whether a navigation link should be highlighted as active.
 * "My Practice" ('/') is active on the home page and pose routes (/pose/...),
 * not on unrelated routes like /about.
 *
 * @param {string|null|undefined} pathname
 * @param {string} href
 * @returns {boolean}
 */
export function isNavPathActive(pathname, href) {
  if (!pathname || typeof pathname !== 'string') return false;
  if (href === '/') {
    return pathname === '/' || pathname.startsWith('/pose/');
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Returns the subtitle text for a pose without duplicating the main heading (asana.name).
 *
 * @param {{ name?: string, sanskrit?: string, english?: string }|null|undefined} asana
 * @param {'en'|'hi'|string} language
 * @returns {string}
 */
export function getPoseSubtitle(asana, language) {
  if (!asana) return '';
  const heading = (asana.name || '').trim();
  const primary = (language === 'hi' ? asana.sanskrit : asana.english) || '';
  const fallback = (language === 'hi' ? asana.english : asana.sanskrit) || '';

  if (primary.trim() && primary.trim() !== heading) {
    return primary.trim();
  }
  if (fallback.trim() && fallback.trim() !== heading) {
    return fallback.trim();
  }
  return '';
}

/**
 * Creates a welcome message entry tagged so its displayed text always follows
 * the active application language without erasing conversation history.
 *
 * @param {string} welcomeText
 * @returns {{ role: 'assistant', content: string, isWelcome: true }}
 */
export function createWelcomeMessage(welcomeText) {
  return {
    role: 'assistant',
    content: welcomeText,
    isWelcome: true,
  };
}

/**
 * Resolves the display content of a chat message.
 * Welcome messages dynamically reflect the active language's welcome text.
 *
 * @param {{ role: string, content: string, isWelcome?: boolean }} msg
 * @param {string} welcomeText
 * @returns {string}
 */
export function resolveMessageContent(msg, welcomeText) {
  if (!msg) return '';
  if (msg.isWelcome) return welcomeText;
  return msg.content;
}

/**
 * Checks whether an active quota window has expired.
 *
 * @param {{ hasActiveWindow?: boolean, windowExpiresAt?: string|null }} quota
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isQuotaWindowExpired(quota, nowMs = Date.now()) {
  if (!quota?.hasActiveWindow || !quota?.windowExpiresAt) return false;
  const expiresMs = new Date(quota.windowExpiresAt).getTime();
  if (!Number.isFinite(expiresMs)) return false;
  return nowMs >= expiresMs;
}

/**
 * Computes milliseconds until a future quota window expiry (capped to 24h
 * so setTimeout never overflows 32-bit signed integers), or null if invalid/expired.
 *
 * @param {{ hasActiveWindow?: boolean, windowExpiresAt?: string|null }} quota
 * @param {number} [nowMs]
 * @returns {number|null}
 */
export function getQuotaRefreshDelayMs(quota, nowMs = Date.now()) {
  if (!quota?.hasActiveWindow || !quota?.windowExpiresAt) return null;
  const expiresMs = new Date(quota.windowExpiresAt).getTime();
  if (!Number.isFinite(expiresMs)) return null;
  const diff = expiresMs - nowMs;
  if (diff <= 0) return null;
  const MAX_DELAY_MS = 24 * 60 * 60 * 1000;
  return Math.min(diff + 1000, MAX_DELAY_MS);
}

/**
 * Maps a camera/MediaPipe error code from mediaLifecycle.js to its translation key.
 *
 * @param {string|null|undefined} code
 * @returns {string}
 */
export function getMediaErrorTranslationKey(code) {
  switch (code) {
    case 'permission_denied':
      return 'cameraErrorPermissionDenied';
    case 'device_unavailable':
      return 'cameraErrorDeviceUnavailable';
    case 'device_in_use':
      return 'cameraErrorDeviceInUse';
    case 'constraints_error':
      return 'cameraErrorConstraints';
    case 'unsupported':
      return 'mediaErrorUnsupported';
    case 'script_load':
      return 'mediaErrorScriptLoad';
    case 'detection_failed':
      return 'mediaErrorDetectionFailed';
    case 'init_failed':
      return 'mediaErrorInitFailed';
    default:
      return 'cameraErrorGeneric';
  }
}
