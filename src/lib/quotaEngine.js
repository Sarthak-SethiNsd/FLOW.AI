/**
 * Pure Quota Settlement Engine — FLOW.AI Rolling 7-Day Token Limit
 *
 * Dependency-free module (no Next.js path aliases or Firebase Admin imports)
 * so both `src/lib/quota.js` and Node unit/regression tests execute the exact
 * same reservation, reconciliation, pending-marker, rollback, and sweeper logic.
 *
 * Reservation state machine (per entry in `reservations[reservationId]`):
 *   reserved               -> removed (rolled back)     ONLY on pre-success failure
 *   reserved               -> pending_reconciliation    when post-Groq reconcile fails transiently
 *   reserved               -> removed (settled)         via reconcileQuotaAtomic (exact or fallback tokens)
 *   reserved               -> removed (stale settled)   via sweepReservations after STALE_RESERVATION_MS,
 *                                                       charging entry.amount (conservative fallback)
 *   pending_reconciliation -> removed (settled)         via reconcileQuotaAtomic or sweepReservations
 *                                                       (cannot be rolled back)
 */

import crypto from 'crypto';
import {
  TOTAL_QUOTA,
  MIN_ADMISSION_TOKENS,
  MAX_REQUEST_TOKEN_BUDGET,
  WINDOW_DURATION_MS,
  STALE_RESERVATION_MS,
} from './quotaConstants.js';

export {
  TOTAL_QUOTA,
  MIN_ADMISSION_TOKENS,
  MAX_REQUEST_TOKEN_BUDGET,
  WINDOW_DURATION_MS,
  STALE_RESERVATION_MS,
};

/**
 * Generates a unique reservation identifier.
 */
function createReservationId() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `res_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * Computes public quota fields (percentages/flags only, never raw token counts).
 */
export function computePublicQuotaState({ tokensUsed, reservedTokens, windowExpiresAt, hasActiveWindow }) {
  const tokensAvailable = Math.max(0, TOTAL_QUOTA - (tokensUsed + reservedTokens));
  const remainingPercentage = Math.max(0, Math.min(100, Math.round((tokensAvailable / TOTAL_QUOTA) * 100)));
  const isLowQuota = tokensAvailable < MIN_ADMISSION_TOKENS || remainingPercentage < 15;

  return {
    remainingPercentage,
    windowExpiresAt: hasActiveWindow ? windowExpiresAt : null,
    hasActiveWindow,
    isLowQuota,
  };
}

/**
 * Extracts validated provider token usage from a parsed Groq response payload.
 * Returns a positive finite integer, or null if usage metadata is missing or malformed.
 */
export function extractGroqUsageTokens(data) {
  const usage = data && typeof data === 'object' && !Array.isArray(data)
    ? data.usage
    : null;

  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) {
    return null;
  }

  if (
    typeof usage.total_tokens === 'number' &&
    Number.isFinite(usage.total_tokens) &&
    usage.total_tokens > 0
  ) {
    return Math.ceil(usage.total_tokens);
  }

  const promptTokens =
    typeof usage.prompt_tokens === 'number' &&
    Number.isFinite(usage.prompt_tokens) &&
    usage.prompt_tokens >= 0
      ? usage.prompt_tokens
      : null;

  const completionTokens =
    typeof usage.completion_tokens === 'number' &&
    Number.isFinite(usage.completion_tokens) &&
    usage.completion_tokens >= 0
      ? usage.completion_tokens
      : null;

  if (promptTokens !== null || completionTokens !== null) {
    const sum = (promptTokens || 0) + (completionTokens || 0);
    if (Number.isFinite(sum) && sum > 0) {
      return Math.ceil(sum);
    }
  }

  return null;
}

/**
 * Resolves the authoritative settlement token amount conservatively.
 * Prefers a positive finite token count; otherwise falls back to the
 * reservation's held budget (MAX_REQUEST_TOKEN_BUDGET) so a successful or
 * uncertain provider request can never become uncharged.
 */
export function resolveSettlementTokens(candidateTokens, fallbackAmount = MAX_REQUEST_TOKEN_BUDGET) {
  if (typeof candidateTokens === 'number' && Number.isFinite(candidateTokens) && candidateTokens > 0) {
    return Math.min(TOTAL_QUOTA, Math.ceil(candidateTokens));
  }

  const safeFallback =
    typeof fallbackAmount === 'number' && Number.isFinite(fallbackAmount) && fallbackAmount > 0
      ? Math.ceil(fallbackAmount)
      : MAX_REQUEST_TOKEN_BUDGET;

  return Math.min(TOTAL_QUOTA, safeFallback);
}

/**
 * Reconciles any `pending_reconciliation` entries and conservatively settles
 * stale `reserved` entries (uncertain provider outcome) instead of discarding
 * them uncharged.
 *
 * Returns updated reservation map and counters without mutating the caller's object.
 */
export function sweepReservations(rawReservations, nowMs, baseTokensUsed, baseRequestCount) {
  const reservations = rawReservations && typeof rawReservations === 'object'
    ? { ...rawReservations }
    : {};

  let tokensUsed = Math.max(0, Number(baseTokensUsed) || 0);
  let requestCount = Math.max(0, Number(baseRequestCount) || 0);
  let mutated = false;
  let settledPendingCount = 0;
  let settledStaleCount = 0;

  for (const [id, entry] of Object.entries(reservations)) {
    if (!entry || typeof entry !== 'object') {
      delete reservations[id];
      mutated = true;
      continue;
    }

    const entryAmount =
      typeof entry.amount === 'number' && Number.isFinite(entry.amount) && entry.amount > 0
        ? Math.ceil(entry.amount)
        : MAX_REQUEST_TOKEN_BUDGET;

    if (entry.status === 'pending_reconciliation') {
      const consumed = resolveSettlementTokens(entry.actualTokens, entryAmount);
      tokensUsed = Math.min(TOTAL_QUOTA, tokensUsed + consumed);
      requestCount += 1;
      settledPendingCount += 1;
      delete reservations[id];
      mutated = true;
      continue;
    }

    if (entry.status === 'reserved') {
      const createdMs = entry.createdAt ? new Date(entry.createdAt).getTime() : 0;
      if (Number.isFinite(createdMs) && createdMs > 0 && nowMs - createdMs > STALE_RESERVATION_MS) {
        // Uncertain provider outcome (e.g. crash after HTTP 200 or reconcile + pending-marker both failed).
        // Settle conservatively using the held reservation amount rather than silently deleting uncharged.
        const consumed = resolveSettlementTokens(entry.actualTokens, entryAmount);
        tokensUsed = Math.min(TOTAL_QUOTA, tokensUsed + consumed);
        requestCount += 1;
        settledStaleCount += 1;
        delete reservations[id];
        mutated = true;
      }
    }
  }

  let reservedTokens = 0;
  let activeReservationsCount = 0;
  for (const entry of Object.values(reservations)) {
    const entryAmount =
      typeof entry.amount === 'number' && Number.isFinite(entry.amount) && entry.amount > 0
        ? Math.ceil(entry.amount)
        : MAX_REQUEST_TOKEN_BUDGET;
    reservedTokens += entryAmount;
    activeReservationsCount += 1;
  }

  return {
    reservations,
    tokensUsed,
    requestCount,
    reservedTokens,
    activeReservationsCount,
    mutated,
    settledPendingCount,
    settledStaleCount,
  };
}

/**
 * Factory creating quota operations bound to a Firestore-compatible database provider.
 */
export function createQuotaStore({ getDb, now = () => Date.now() }) {
  function getAiUsageDocRef(uid) {
    return getDb().collection('users').doc(uid).collection('aiUsage').doc('current');
  }

  async function getUserQuotaStatus(uid) {
    const docRef = getAiUsageDocRef(uid);
    const snap = await docRef.get();

    if (!snap.exists) {
      return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false };
    }

    const data = snap.data();
    const nowMs = now();
    const windowExpiresAtMs = data.windowExpiresAt ? new Date(data.windowExpiresAt).getTime() : 0;

    if (!windowExpiresAtMs || nowMs >= windowExpiresAtMs) {
      return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false };
    }

    const swept = sweepReservations(data.reservations, nowMs, data.tokensUsed, data.requestCount);
    const hasMapEntries = data.reservations && typeof data.reservations === 'object';
    const reservedTokens = hasMapEntries
      ? swept.reservedTokens
      : Math.max(0, Number(data.reservedTokens) || 0);

    return computePublicQuotaState({
      tokensUsed: swept.tokensUsed,
      reservedTokens,
      windowExpiresAt: data.windowExpiresAt,
      hasActiveWindow: true,
    });
  }

  async function reserveQuotaAtomic(uid) {
    const docRef = getAiUsageDocRef(uid);
    const db = getDb();

    return db.runTransaction(async (transaction) => {
      const docSnap = await transaction.get(docRef);
      const nowMs = now();
      const nowIso = new Date(nowMs).toISOString();

      let isNewWindow = false;
      let windowStartedAt;
      let windowExpiresAt;
      let tokensUsed = 0;
      let requestCount = 0;
      let reservations = {};
      let reservedTokens = 0;
      let activeReservationsCount = 0;

      if (!docSnap.exists) {
        isNewWindow = true;
        windowStartedAt = nowIso;
        windowExpiresAt = new Date(nowMs + WINDOW_DURATION_MS).toISOString();
      } else {
        const d = docSnap.data();
        const existingExpiresMs = d.windowExpiresAt ? new Date(d.windowExpiresAt).getTime() : 0;

        if (!existingExpiresMs || nowMs >= existingExpiresMs) {
          isNewWindow = true;
          windowStartedAt = nowIso;
          windowExpiresAt = new Date(nowMs + WINDOW_DURATION_MS).toISOString();
        } else {
          windowStartedAt = d.windowStartedAt;
          windowExpiresAt = d.windowExpiresAt;
          const swept = sweepReservations(d.reservations, nowMs, d.tokensUsed, d.requestCount);
          reservations = swept.reservations;
          tokensUsed = swept.tokensUsed;
          requestCount = swept.requestCount;
          const hasMap = d.reservations && typeof d.reservations === 'object';
          reservedTokens = hasMap ? swept.reservedTokens : Math.max(0, Number(d.reservedTokens) || 0);
          activeReservationsCount = hasMap ? swept.activeReservationsCount : Math.max(0, Number(d.activeReservationsCount) || 0);

          if (swept.mutated) {
            transaction.set(docRef, {
              windowStartedAt,
              windowExpiresAt,
              tokensUsed,
              reservedTokens,
              requestCount,
              activeReservationsCount,
              reservations,
              lastRequestAt: d.lastRequestAt || nowIso,
              updatedAt: nowIso,
            });
          }
        }
      }

      const preState = computePublicQuotaState({
        tokensUsed,
        reservedTokens,
        windowExpiresAt,
        hasActiveWindow: true,
      });

      if (preState.isLowQuota) {
        return {
          admitted: false,
          reservationId: null,
          isNewWindow: false,
          ...preState,
        };
      }

      const reservationId = createReservationId();
      reservations[reservationId] = {
        amount: MAX_REQUEST_TOKEN_BUDGET,
        status: 'reserved',
        isNewWindow,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const newReservedTokens = reservedTokens + MAX_REQUEST_TOKEN_BUDGET;
      const newActiveCount = activeReservationsCount + 1;

      transaction.set(docRef, {
        windowStartedAt,
        windowExpiresAt,
        tokensUsed,
        reservedTokens: newReservedTokens,
        requestCount,
        activeReservationsCount: newActiveCount,
        reservations,
        lastRequestAt: nowIso,
        updatedAt: nowIso,
      });

      const postState = computePublicQuotaState({
        tokensUsed,
        reservedTokens: newReservedTokens,
        windowExpiresAt,
        hasActiveWindow: true,
      });

      return {
        admitted: true,
        reservationId,
        isNewWindow,
        ...postState,
      };
    });
  }

  async function reconcileQuotaAtomic(uid, reservationId, actualTokens) {
    const docRef = getAiUsageDocRef(uid);
    const db = getDb();

    return db.runTransaction(async (transaction) => {
      const docSnap = await transaction.get(docRef);
      if (!docSnap.exists) {
        return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false, reconciled: false };
      }

      const d = docSnap.data();
      const nowIso = new Date(now()).toISOString();
      const existingReservations = d.reservations && typeof d.reservations === 'object'
        ? { ...d.reservations }
        : {};

      const previousUsed = Math.max(0, Number(d.tokensUsed) || 0);
      const previousReserved = Math.max(0, Number(d.reservedTokens) || 0);
      const previousRequests = Math.max(0, Number(d.requestCount) || 0);
      const previousActiveCount = Math.max(0, Number(d.activeReservationsCount) || 0);

      // Exactly-once guard: if the reservation is already gone, do not double-charge.
      if (!reservationId || !existingReservations[reservationId]) {
        return {
          ...computePublicQuotaState({
            tokensUsed: previousUsed,
            reservedTokens: previousReserved,
            windowExpiresAt: d.windowExpiresAt,
            hasActiveWindow: true,
          }),
          reconciled: false,
        };
      }

      const entry = existingReservations[reservationId];
      const releaseAmount =
        typeof entry.amount === 'number' && Number.isFinite(entry.amount) && entry.amount > 0
          ? Math.ceil(entry.amount)
          : MAX_REQUEST_TOKEN_BUDGET;

      // Prefer valid caller actualTokens, then valid stored entry.actualTokens,
      // and otherwise fall back conservatively to the reservation's held budget.
      const preferredTokens =
        typeof actualTokens === 'number' && Number.isFinite(actualTokens) && actualTokens > 0
          ? actualTokens
          : entry.actualTokens;
      const consumed = resolveSettlementTokens(preferredTokens, releaseAmount);

      delete existingReservations[reservationId];

      const remainingKeys = Object.keys(existingReservations);
      const newReserved = remainingKeys.length > 0
        ? Object.values(existingReservations).reduce((sum, r) => {
            const amt =
              typeof r?.amount === 'number' && Number.isFinite(r.amount) && r.amount > 0
                ? Math.ceil(r.amount)
                : MAX_REQUEST_TOKEN_BUDGET;
            return sum + amt;
          }, 0)
        : Math.max(0, previousReserved - releaseAmount);
      const newActiveCount = remainingKeys.length > 0
        ? remainingKeys.length
        : Math.max(0, previousActiveCount - 1);
      const newUsed = Math.min(TOTAL_QUOTA, previousUsed + consumed);
      const newRequests = previousRequests + 1;

      transaction.set(docRef, {
        windowStartedAt: d.windowStartedAt,
        windowExpiresAt: d.windowExpiresAt,
        tokensUsed: newUsed,
        reservedTokens: newReserved,
        requestCount: newRequests,
        activeReservationsCount: newActiveCount,
        reservations: existingReservations,
        lastRequestAt: nowIso,
        updatedAt: nowIso,
      });

      return {
        ...computePublicQuotaState({
          tokensUsed: newUsed,
          reservedTokens: newReserved,
          windowExpiresAt: d.windowExpiresAt,
          hasActiveWindow: true,
        }),
        reconciled: true,
      };
    });
  }

  async function markPendingReconciliationAtomic(uid, reservationId, actualTokens, reason = 'reconcile_failed') {
    if (!uid || !reservationId) return false;
    const docRef = getAiUsageDocRef(uid);
    const db = getDb();

    try {
      return await db.runTransaction(async (transaction) => {
        const docSnap = await transaction.get(docRef);
        if (!docSnap.exists) return false;

        const d = docSnap.data();
        const existingReservations = d.reservations && typeof d.reservations === 'object'
          ? { ...d.reservations }
          : {};

        const entry = existingReservations[reservationId];
        if (!entry || entry.status !== 'reserved') {
          return false;
        }

        const entryAmount =
          typeof entry.amount === 'number' && Number.isFinite(entry.amount) && entry.amount > 0
            ? Math.ceil(entry.amount)
            : MAX_REQUEST_TOKEN_BUDGET;
        const settledTokens = resolveSettlementTokens(actualTokens, entryAmount);
        const nowIso = new Date(now()).toISOString();

        existingReservations[reservationId] = {
          ...entry,
          status: 'pending_reconciliation',
          actualTokens: settledTokens,
          settlementReason: reason,
          updatedAt: nowIso,
        };

        transaction.set(docRef, {
          ...d,
          reservations: existingReservations,
          updatedAt: nowIso,
        });

        return true;
      });
    } catch (err) {
      console.error('[quota] Failed to mark reservation pending_reconciliation:', {
        uid,
        reservationId,
        reason,
        error: err?.message,
      });
      return false;
    }
  }

  async function rollbackReservationAtomic(uid, reservationId, isNewWindow = false) {
    if (!uid || !reservationId) return false;
    const docRef = getAiUsageDocRef(uid);
    const db = getDb();

    try {
      return await db.runTransaction(async (transaction) => {
        const docSnap = await transaction.get(docRef);
        if (!docSnap.exists) return false;

        const d = docSnap.data();
        const existingReservations = d.reservations && typeof d.reservations === 'object'
          ? { ...d.reservations }
          : {};

        const entry = existingReservations[reservationId];
        // Exactly-once guard & never roll back a reservation awaiting reconciliation or already settled
        if (!entry || entry.status !== 'reserved') {
          return false;
        }

        const previousRequests = Math.max(0, Number(d.requestCount) || 0);
        const previousUsed = Math.max(0, Number(d.tokensUsed) || 0);
        const previousReserved = Math.max(0, Number(d.reservedTokens) || 0);
        const previousActiveCount = Math.max(0, Number(d.activeReservationsCount) || 0);
        const releaseAmount =
          typeof entry.amount === 'number' && Number.isFinite(entry.amount) && entry.amount > 0
            ? Math.ceil(entry.amount)
            : MAX_REQUEST_TOKEN_BUDGET;

        delete existingReservations[reservationId];

        const remainingKeys = Object.keys(existingReservations);
        const remainingCount = remainingKeys.length;
        const newActiveCount = remainingCount > 0
          ? remainingCount
          : Math.max(0, previousActiveCount - 1);
        const newReserved = remainingCount > 0
          ? Object.values(existingReservations).reduce((sum, r) => {
              const amt =
                typeof r?.amount === 'number' && Number.isFinite(r.amount) && r.amount > 0
                  ? Math.ceil(r.amount)
                  : MAX_REQUEST_TOKEN_BUDGET;
              return sum + amt;
            }, 0)
          : Math.max(0, previousReserved - releaseAmount);

        const wasNewWindow = Boolean(isNewWindow || entry.isNewWindow);

        if (wasNewWindow && remainingCount === 0 && newActiveCount === 0 && previousRequests === 0 && previousUsed === 0) {
          transaction.delete(docRef);
          return true;
        }

        const nowIso = new Date(now()).toISOString();
        transaction.set(docRef, {
          windowStartedAt: d.windowStartedAt,
          windowExpiresAt: d.windowExpiresAt,
          tokensUsed: previousUsed,
          reservedTokens: newReserved,
          requestCount: previousRequests,
          activeReservationsCount: newActiveCount,
          reservations: existingReservations,
          lastRequestAt: d.lastRequestAt || nowIso,
          updatedAt: nowIso,
        });

        return true;
      });
    } catch (err) {
      console.error('[quota] Error rolling back reservation:', {
        uid,
        reservationId,
        error: err?.message,
      });
      return false;
    }
  }

  return {
    getUserQuotaStatus,
    reserveQuotaAtomic,
    reconcileQuotaAtomic,
    markPendingReconciliationAtomic,
    rollbackReservationAtomic,
  };
}
