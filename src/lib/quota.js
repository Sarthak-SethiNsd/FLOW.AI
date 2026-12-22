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
 *   windowStartedAt        — ISO string, start of the active 7-day window
 *   windowExpiresAt        — ISO string, end of the active 7-day window
 *   tokensUsed             — Total tokens actually consumed (reconciled)
 *   reservedTokens         — Tokens held by in-flight requests (pre-Groq)
 *   requestCount           — Count of successfully completed requests
 *   activeReservationsCount— Count of currently in-flight requests
 *   lastRequestAt          — ISO string, timestamp of most recent request
 *   updatedAt              — ISO string, last write timestamp
 */

import { getAdminDb } from '@/lib/firebaseAdmin';

export const TOTAL_QUOTA            = 15000;
export const MIN_ADMISSION_TOKENS   = 2250;   // 15% of 15,000
export const MAX_REQUEST_TOKEN_BUDGET = 2750; // worst-case single request
export const WINDOW_DURATION_MS     = 7 * 24 * 60 * 60 * 1000;

/**
 * Returns the Admin SDK DocumentReference for a user's quota document.
 */
function getAiUsageDocRef(uid) {
  return getAdminDb().collection('users').doc(uid).collection('aiUsage').doc('current');
}

/**
 * Reads public quota status for the user without mutating Firestore.
 * Never returns raw token counts — only the public fields.
 */
export async function getUserQuotaStatus(uid) {
  const docRef = getAiUsageDocRef(uid);
  const snap   = await docRef.get();

  if (!snap.exists) {
    return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false };
  }

  const data             = snap.data();
  const now              = Date.now();
  const windowExpiresAtMs = data.windowExpiresAt ? new Date(data.windowExpiresAt).getTime() : 0;

  if (!windowExpiresAtMs || now >= windowExpiresAtMs) {
    return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false };
  }

  const tokensUsed        = Number(data.tokensUsed)      || 0;
  const reservedTokens    = Number(data.reservedTokens)  || 0;
  const effectiveCommitted = tokensUsed + reservedTokens;
  const tokensAvailable   = Math.max(0, TOTAL_QUOTA - effectiveCommitted);
  const remainingPercentage = Math.max(0, Math.min(100, Math.round((tokensAvailable / TOTAL_QUOTA) * 100)));
  const isLowQuota        = tokensAvailable < MIN_ADMISSION_TOKENS || remainingPercentage < 15;

  return { remainingPercentage, windowExpiresAt: data.windowExpiresAt, hasActiveWindow: true, isLowQuota };
}

/**
 * STEP 1 — Pre-Groq Atomic Reservation Transaction
 *
 * Atomically:
 *  1. Checks / initialises the rolling 7-day window.
 *  2. Applies the 15% admission threshold.
 *  3. If admitted, reserves MAX_REQUEST_TOKEN_BUDGET tokens and increments
 *     activeReservationsCount so concurrent siblings can see this reservation.
 *
 * Returns { admitted, isNewWindow, windowExpiresAt, hasActiveWindow, remainingPercentage, isLowQuota }
 */
export async function reserveQuotaAtomic(uid) {
  const docRef = getAiUsageDocRef(uid);
  const db     = getAdminDb();

  return db.runTransaction(async (transaction) => {
    const docSnap = await transaction.get(docRef);
    const nowMs   = Date.now();
    const nowIso  = new Date(nowMs).toISOString();

    let isNewWindow = false;
    let windowStartedAt, windowExpiresAt;
    let tokensUsed = 0, reservedTokens = 0, requestCount = 0, previousActiveCount = 0;

    if (!docSnap.exists) {
      isNewWindow     = true;
      windowStartedAt = nowIso;
      windowExpiresAt = new Date(nowMs + WINDOW_DURATION_MS).toISOString();
    } else {
      const d = docSnap.data();
      const existingExpiresMs = d.windowExpiresAt ? new Date(d.windowExpiresAt).getTime() : 0;

      if (!existingExpiresMs || nowMs >= existingExpiresMs) {
        // Expired — start a fresh window
        isNewWindow     = true;
        windowStartedAt = nowIso;
        windowExpiresAt = new Date(nowMs + WINDOW_DURATION_MS).toISOString();
      } else {
        windowStartedAt     = d.windowStartedAt;
        windowExpiresAt     = d.windowExpiresAt;
        tokensUsed          = Number(d.tokensUsed)               || 0;
        reservedTokens      = Number(d.reservedTokens)           || 0;
        requestCount        = Number(d.requestCount)             || 0;
        previousActiveCount = Number(d.activeReservationsCount)  || 0;
      }
    }

    // 15% admission check
    const effectiveCommitted  = tokensUsed + reservedTokens;
    const tokensAvailable     = Math.max(0, TOTAL_QUOTA - effectiveCommitted);
    const remainingPercentage = Math.max(0, Math.min(100, Math.round((tokensAvailable / TOTAL_QUOTA) * 100)));

    if (tokensAvailable < MIN_ADMISSION_TOKENS || remainingPercentage < 15) {
      return { admitted: false, isNewWindow: false, windowExpiresAt, hasActiveWindow: true, remainingPercentage, isLowQuota: true };
    }

    // Atomically reserve budget and increment in-flight counter
    const newReservedTokens = reservedTokens + MAX_REQUEST_TOKEN_BUDGET;
    // On a new/reset window the previous activeReservationsCount is irrelevant
    const baseActiveCount   = isNewWindow ? 0 : previousActiveCount;
    const newActiveCount    = baseActiveCount + 1;

    transaction.set(docRef, {
      windowStartedAt,
      windowExpiresAt,
      tokensUsed,
      reservedTokens: newReservedTokens,
      requestCount,
      activeReservationsCount: newActiveCount,
      lastRequestAt: nowIso,
      updatedAt: nowIso,
    }, { merge: true });

    const postAvailable         = Math.max(0, TOTAL_QUOTA - (tokensUsed + newReservedTokens));
    const postRemainingPct      = Math.max(0, Math.min(100, Math.round((postAvailable / TOTAL_QUOTA) * 100)));

    return {
      admitted: true,
      isNewWindow,
      windowExpiresAt,
      hasActiveWindow: true,
      remainingPercentage: postRemainingPct,
      isLowQuota: postAvailable < MIN_ADMISSION_TOKENS,
    };
  });
}

/**
 * STEP 2 — Post-Groq Reconciliation Transaction
 *
 * When Groq succeeds:
 *  1. Releases MAX_REQUEST_TOKEN_BUDGET from reservedTokens.
 *  2. Adds actual token consumption to tokensUsed.
 *  3. Increments requestCount.
 *  4. Decrements activeReservationsCount.
 *
 * Returns updated public quota state (percentage only, no raw tokens).
 */
export async function reconcileQuotaAtomic(uid, actualTokens) {
  const docRef = getAiUsageDocRef(uid);
  const db     = getAdminDb();

  return db.runTransaction(async (transaction) => {
    const docSnap = await transaction.get(docRef);
    if (!docSnap.exists) {
      return { remainingPercentage: 100, windowExpiresAt: null, hasActiveWindow: false, isLowQuota: false };
    }

    const d              = docSnap.data();
    const nowIso         = new Date().toISOString();
    const previousUsed   = Number(d.tokensUsed)               || 0;
    const previousReserved = Number(d.reservedTokens)         || 0;
    const previousRequests = Number(d.requestCount)           || 0;
    const previousActiveCount = Number(d.activeReservationsCount) || 0;

    const newReserved   = Math.max(0, previousReserved   - MAX_REQUEST_TOKEN_BUDGET);
    const newActiveCount = Math.max(0, previousActiveCount - 1);
    const consumed      = Math.max(0, Number(actualTokens) || 0);
    const newUsed       = Math.min(TOTAL_QUOTA, previousUsed + consumed);
    const newRequests   = previousRequests + 1;

    transaction.update(docRef, {
      tokensUsed: newUsed,
      reservedTokens: newReserved,
      requestCount: newRequests,
      activeReservationsCount: newActiveCount,
      lastRequestAt: nowIso,
      updatedAt: nowIso,
    });

    const tokensAvailable     = Math.max(0, TOTAL_QUOTA - (newUsed + newReserved));
    const remainingPercentage = Math.max(0, Math.min(100, Math.round((tokensAvailable / TOTAL_QUOTA) * 100)));
    const isLowQuota          = tokensAvailable < MIN_ADMISSION_TOKENS || remainingPercentage < 15;

    return { remainingPercentage, windowExpiresAt: d.windowExpiresAt, hasActiveWindow: true, isLowQuota };
  });
}

/**
 * STEP 3 — Rollback on Groq Failure
 *
 * Releases this request's reservation. Deletes the document ONLY when:
 *   - This reservation created the window (isNewWindow === true)
 *   - After decrementing, no other active reservations remain
 *   - No successful requests have ever been recorded
 *
 * This prevents a failing concurrent first request from wiping a window
 * that a sibling request — still in-flight — legitimately reserved.
 */
export async function rollbackReservationAtomic(uid, isNewWindow = false) {
  const docRef = getAiUsageDocRef(uid);
  const db     = getAdminDb();

  try {
    await db.runTransaction(async (transaction) => {
      const docSnap = await transaction.get(docRef);
      if (!docSnap.exists) return;

      const d = docSnap.data();
      const previousRequests    = Number(d.requestCount)             || 0;
      const previousUsed        = Number(d.tokensUsed)               || 0;
      const previousReserved    = Number(d.reservedTokens)           || 0;
      const previousActiveCount = Number(d.activeReservationsCount)  || 0;

      const newActiveCount = Math.max(0, previousActiveCount - 1);
      const newReserved    = Math.max(0, previousReserved    - MAX_REQUEST_TOKEN_BUDGET);

      // Only delete when: this created the window AND we are the last in-flight AND no successes yet
      if (isNewWindow && newActiveCount === 0 && previousRequests === 0 && previousUsed === 0) {
        transaction.delete(docRef);
        return;
      }

      transaction.update(docRef, {
        reservedTokens: newReserved,
        activeReservationsCount: newActiveCount,
        updatedAt: new Date().toISOString(),
      });
    });
  } catch (err) {
    console.error('[quota] Error rolling back reservation:', err);
  }
}
