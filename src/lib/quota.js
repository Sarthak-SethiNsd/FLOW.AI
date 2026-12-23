/**
 * Server-Side Quota Engine — FLOW.AI Rolling 7-Day Token Limit
 *
 * Uses Firebase Admin SDK (NOT the client SDK) so all Firestore reads/writes
 * are performed with service-account privileges and bypass Security Rules.
 * This is the correct pattern for trusted server-side enforcement.
 *
 * Firestore document path: users/{uid}/aiUsage/current
 *
 * Fields stored:
 *   windowStartedAt         — ISO string, start of the active 7-day window
 *   windowExpiresAt         — ISO string, end of the active 7-day window
 *   tokensUsed              — Total tokens actually consumed (reconciled)
 *   reservedTokens          — Tokens held by in-flight reservations
 *   requestCount            — Count of successfully completed requests
 *   activeReservationsCount — Count of currently active reservations
 *   reservations            — Map of reservationId -> { amount, status, isNewWindow, createdAt, updatedAt, actualTokens? }
 *   lastRequestAt           — ISO string, timestamp of most recent request
 *   updatedAt               — ISO string, last write timestamp
 */

import crypto from 'crypto';
import { getAdminDb } from '@/lib/firebaseAdmin';
import {
  TOTAL_QUOTA,
  MIN_ADMISSION_TOKENS,
  MAX_REQUEST_TOKEN_BUDGET,
  WINDOW_DURATION_MS,
  STALE_RESERVATION_MS,
} from '@/lib/quotaConstants';

export {
  TOTAL_QUOTA,
  MIN_ADMISSION_TOKENS,
  MAX_REQUEST_TOKEN_BUDGET,
  WINDOW_DURATION_MS,
  STALE_RESERVATION_MS,
};

/**
 * Returns the Admin SDK DocumentReference for a user's quota document.
 */
function getAiUsageDocRef(uid) {
  return getAdminDb().collection('users').doc(uid).collection('aiUsage').doc('current');
}

/**
 * Computes public quota fields (percentages/flags only, never raw token counts).
 */
function computePublicQuotaState({ tokensUsed, reservedTokens, windowExpiresAt, hasActiveWindow }) {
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
 * Generates a unique reservation identifier.
 */
function createReservationId() {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `res_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
}

/**
 * Reconciles any pending_reconciliation entries and expires orphaned 'reserved'
 * entries inside the given map. Mutates a shallow copy and returns updated totals.
 */
function sweepReservations(rawReservations, nowMs, baseTokensUsed, baseRequestCount) {
  const reservations = rawReservations && typeof rawReservations === 'object'
    ? { ...rawReservations }
    : {};

  let tokensUsed = Math.max(0, Number(baseTokensUsed) || 0);
  let requestCount = Math.max(0, Number(baseRequestCount) || 0);
  let mutated = false;

  for (const [id, entry] of Object.entries(reservations)) {
    if (!entry || typeof entry !== 'object') {
      delete reservations[id];
      mutated = true;
      continue;
    }

    if (entry.status === 'pending_reconciliation' && typeof entry.actualTokens === 'number') {
      const consumed = Math.max(0, entry.actualTokens);
      tokensUsed = Math.min(TOTAL_QUOTA, tokensUsed + consumed);
      requestCount += 1;
      delete reservations[id];
      mutated = true;
      continue;
    }

    if (entry.status === 'reserved') {
      const createdMs = entry.createdAt ? new Date(entry.createdAt).getTime() : 0;
      if (createdMs && nowMs - createdMs > STALE_RESERVATION_MS) {
        delete reservations[id];
        mutated = true;
      }
    }
  }

  let reservedTokens = 0;
  let activeReservationsCount = 0;
  for (const entry of Object.values(reservations)) {
    reservedTokens += Math.max(0, Number(entry.amount) || MAX_REQUEST_TOKEN_BUDGET);
    activeReservationsCount += 1;
  }

  return {
    reservations,
    tokensUsed,
    requestCount,
    reservedTokens,
    activeReservationsCount,
    mutated,
  };
}

/**
 * Reads public quota status for the user without mutating Firestore.
 * Never returns raw token counts — only the public fields.
 */
export async function getUserQuotaStatus(uid) {
  const docRef = getAiUsageDocRef(uid);
  const snap = await docRef.get();

  if (!snap.exists) {
    return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false };
  }

  const data = snap.data();
  const now = Date.now();
  const windowExpiresAtMs = data.windowExpiresAt ? new Date(data.windowExpiresAt).getTime() : 0;

  if (!windowExpiresAtMs || now >= windowExpiresAtMs) {
    return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false };
  }

  const swept = sweepReservations(data.reservations, now, data.tokensUsed, data.requestCount);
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

/**
 * STEP 1 — Pre-Groq Atomic Reservation Transaction
 *
 * Atomically:
 *  1. Checks / initializes the rolling 7-day window.
 *  2. Sweeps any settled pending_reconciliation entries and expired orphaned holds.
 *  3. Applies the 15% admission threshold.
 *  4. If admitted, creates a uniquely keyed reservation entry in `reservations`,
 *     reserves MAX_REQUEST_TOKEN_BUDGET tokens, and updates activeReservationsCount.
 *
 * Returns { admitted, reservationId, isNewWindow, windowExpiresAt, hasActiveWindow, remainingPercentage, isLowQuota }
 */
export async function reserveQuotaAtomic(uid) {
  const docRef = getAiUsageDocRef(uid);
  const db = getAdminDb();

  return db.runTransaction(async (transaction) => {
    const docSnap = await transaction.get(docRef);
    const nowMs = Date.now();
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
        // Expired — start a fresh window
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

    // 15% admission check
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

    // Create uniquely keyed reservation for exactly-once reconciliation/rollback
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

/**
 * STEP 2 — Post-Groq Idempotent Reconciliation Transaction
 *
 * Consumes `reservationId` exactly once:
 *  - If `reservationId` is no longer present (already reconciled or rolled back),
 *    returns current public quota state without charging again.
 *  - Otherwise removes it, releases its reserved amount, adds actual tokens to
 *    tokensUsed, increments requestCount, and decrements activeReservationsCount.
 */
export async function reconcileQuotaAtomic(uid, reservationId, actualTokens) {
  const docRef = getAiUsageDocRef(uid);
  const db = getAdminDb();

  return db.runTransaction(async (transaction) => {
    const docSnap = await transaction.get(docRef);
    if (!docSnap.exists) {
      return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false, reconciled: false };
    }

    const d = docSnap.data();
    const nowIso = new Date().toISOString();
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
    const releaseAmount = Math.max(0, Number(entry.amount) || MAX_REQUEST_TOKEN_BUDGET);
    const consumed = Math.max(0, Number(actualTokens ?? entry.actualTokens) || 0);

    delete existingReservations[reservationId];

    const newReserved = Object.keys(existingReservations).length > 0
      ? Object.values(existingReservations).reduce((sum, r) => sum + (Math.max(0, Number(r.amount) || MAX_REQUEST_TOKEN_BUDGET)), 0)
      : Math.max(0, previousReserved - releaseAmount);
    const newActiveCount = Object.keys(existingReservations).length > 0
      ? Object.keys(existingReservations).length
      : Math.max(0, previousActiveCount - 1);
    const newUsed = Math.min(TOTAL_QUOTA, previousUsed + consumed);
    const newRequests = previousRequests + 1;

    // Replace the entire reservations map so deleted keys are actually removed in Firestore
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

/**
 * Marks a reservation as pending_reconciliation when Groq has already returned
 * tokens but immediate reconciliation failed transiently. Prevents rollback and
 * allows future requests to settle the exact `actualTokens` atomically.
 */
export async function markPendingReconciliationAtomic(uid, reservationId, actualTokens) {
  if (!uid || !reservationId) return false;
  const docRef = getAiUsageDocRef(uid);
  const db = getAdminDb();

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

      const nowIso = new Date().toISOString();
      existingReservations[reservationId] = {
        ...entry,
        status: 'pending_reconciliation',
        actualTokens: Math.max(0, Number(actualTokens) || 0),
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
    console.error('[quota] Failed to mark reservation pending_reconciliation:', { uid, reservationId, error: err.message });
    return false;
  }
}

/**
 * STEP 3 — Idempotent Rollback on Pre-Success Failure
 *
 * Releases `reservationId` at most once. Refuses to roll back if:
 *   - The reservation is already absent (reconciled or rolled back previously).
 *   - The reservation is already in 'pending_reconciliation' (Groq already succeeded).
 *
 * Deletes the document ONLY when this reservation created the window and no
 * other active reservations, successes, or consumed tokens exist.
 */
export async function rollbackReservationAtomic(uid, reservationId, isNewWindow = false) {
  if (!uid || !reservationId) return false;
  const docRef = getAiUsageDocRef(uid);
  const db = getAdminDb();

  try {
    return await db.runTransaction(async (transaction) => {
      const docSnap = await transaction.get(docRef);
      if (!docSnap.exists) return false;

      const d = docSnap.data();
      const existingReservations = d.reservations && typeof d.reservations === 'object'
        ? { ...d.reservations }
        : {};

      const entry = existingReservations[reservationId];
      // Exactly-once guard & never roll back a reservation awaiting reconciliation
      if (!entry || entry.status !== 'reserved') {
        return false;
      }

      const previousRequests = Math.max(0, Number(d.requestCount) || 0);
      const previousUsed = Math.max(0, Number(d.tokensUsed) || 0);
      const previousReserved = Math.max(0, Number(d.reservedTokens) || 0);
      const previousActiveCount = Math.max(0, Number(d.activeReservationsCount) || 0);
      const releaseAmount = Math.max(0, Number(entry.amount) || MAX_REQUEST_TOKEN_BUDGET);

      delete existingReservations[reservationId];

      const remainingCount = Object.keys(existingReservations).length;
      const newActiveCount = remainingCount > 0
        ? remainingCount
        : Math.max(0, previousActiveCount - 1);
      const newReserved = remainingCount > 0
        ? Object.values(existingReservations).reduce((sum, r) => sum + (Math.max(0, Number(r.amount) || MAX_REQUEST_TOKEN_BUDGET)), 0)
        : Math.max(0, previousReserved - releaseAmount);

      const wasNewWindow = Boolean(isNewWindow || entry.isNewWindow);

      if (wasNewWindow && remainingCount === 0 && newActiveCount === 0 && previousRequests === 0 && previousUsed === 0) {
        transaction.delete(docRef);
        return true;
      }

      transaction.set(docRef, {
        windowStartedAt: d.windowStartedAt,
        windowExpiresAt: d.windowExpiresAt,
        tokensUsed: previousUsed,
        reservedTokens: newReserved,
        requestCount: previousRequests,
        activeReservationsCount: newActiveCount,
        reservations: existingReservations,
        lastRequestAt: d.lastRequestAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      return true;
    });
  } catch (err) {
    console.error('[quota] Error rolling back reservation:', { uid, reservationId, error: err.message });
    return false;
  }
}
