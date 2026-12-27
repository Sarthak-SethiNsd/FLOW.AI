/**
 * Server-Side Quota Engine — FLOW.AI Rolling 7-Day Token Limit
 *
 * Uses Firebase Admin SDK (NOT the client SDK) so all Firestore reads/writes
 * are performed with service-account privileges and bypass Security Rules.
 *
 * Firestore document path: users/{uid}/aiUsage/current
 *
 * All transactional quota logic lives in `./quotaEngine.js` so it is shared
 * verbatim between the live server route and automated regression tests.
 */

import { getAdminDb } from '@/lib/firebaseAdmin';
import {
  TOTAL_QUOTA,
  MIN_ADMISSION_TOKENS,
  MAX_REQUEST_TOKEN_BUDGET,
  WINDOW_DURATION_MS,
  STALE_RESERVATION_MS,
  computePublicQuotaState,
  extractGroqUsageTokens,
  resolveSettlementTokens,
  sweepReservations,
  createQuotaStore,
} from '@/lib/quotaEngine';

export {
  TOTAL_QUOTA,
  MIN_ADMISSION_TOKENS,
  MAX_REQUEST_TOKEN_BUDGET,
  WINDOW_DURATION_MS,
  STALE_RESERVATION_MS,
  computePublicQuotaState,
  extractGroqUsageTokens,
  resolveSettlementTokens,
  sweepReservations,
  createQuotaStore,
};

const defaultQuotaStore = createQuotaStore({
  getDb: getAdminDb,
});

export const getUserQuotaStatus = defaultQuotaStore.getUserQuotaStatus;
export const reserveQuotaAtomic = defaultQuotaStore.reserveQuotaAtomic;
export const reconcileQuotaAtomic = defaultQuotaStore.reconcileQuotaAtomic;
export const markPendingReconciliationAtomic = defaultQuotaStore.markPendingReconciliationAtomic;
export const rollbackReservationAtomic = defaultQuotaStore.rollbackReservationAtomic;
