import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  TOTAL_QUOTA,
  MAX_REQUEST_TOKEN_BUDGET,
  STALE_RESERVATION_MS,
  extractGroqUsageTokens,
  resolveSettlementTokens,
  sweepReservations,
  createQuotaStore,
} from '../src/lib/quotaEngine.js';

/**
 * In-memory Firestore-like transactional store with optimistic version checks.
 * Supports injecting transient transaction failures to test retry/fallback paths.
 * NOTE: This tests the quotaEngine transaction logic under serialized/retried
 * optimistic conflicts, not live networked Firestore infrastructure.
 */
function createMockFirestore() {
  const docs = new Map();
  let version = 0;
  let failTransactionsRemaining = 0;
  let failTransactionMessage = 'Simulated Firestore outage';
  let onBeforeCommit = null;

  function clone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  }

  function makeDocRef(key) {
    return {
      __key: key,
      async get() {
        const entry = docs.get(key);
        return {
          exists: Boolean(entry),
          data: () => (entry ? clone(entry.data) : undefined),
        };
      },
    };
  }

  const db = {
    collection(name) {
      return {
        doc(id) {
          return {
            collection(subName) {
              return {
                doc(subId) {
                  return makeDocRef(`${name}/${id}/${subName}/${subId}`);
                },
              };
            },
          };
        },
      };
    },
    async runTransaction(fn) {
      const maxAttempts = 5;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (failTransactionsRemaining > 0) {
          failTransactionsRemaining -= 1;
          throw new Error(failTransactionMessage);
        }

        const readVersions = new Map();
        const stagedWrites = [];

        const tx = {
          async get(docRef) {
            const entry = docs.get(docRef.__key);
            readVersions.set(docRef.__key, entry ? entry.version : 0);
            return {
              exists: Boolean(entry),
              data: () => (entry ? clone(entry.data) : undefined),
            };
          },
          set(docRef, data) {
            stagedWrites.push({ type: 'set', key: docRef.__key, data: clone(data) });
          },
          delete(docRef) {
            stagedWrites.push({ type: 'delete', key: docRef.__key });
          },
        };

        const result = await fn(tx);

        if (onBeforeCommit) {
          const hook = onBeforeCommit;
          onBeforeCommit = null;
          await hook();
        }

        // Optimistic conflict detection: retry if any read doc changed before commit
        let conflict = false;
        for (const [key, readVersion] of readVersions.entries()) {
          const currentVersion = docs.get(key)?.version ?? 0;
          if (currentVersion !== readVersion) {
            conflict = true;
            break;
          }
        }

        if (conflict) {
          if (attempt === maxAttempts) {
            throw new Error('Transaction aborted after max conflict retries');
          }
          continue;
        }

        if (stagedWrites.length > 0) {
          version += 1;
          for (const write of stagedWrites) {
            if (write.type === 'set') {
              docs.set(write.key, { data: write.data, version });
            } else if (write.type === 'delete') {
              docs.delete(write.key);
            }
          }
        }

        return result;
      }
    },
  };

  return {
    db,
    getDoc(uid) {
      return docs.get(`users/${uid}/aiUsage/current`)?.data ?? null;
    },
    setDoc(uid, data) {
      version += 1;
      docs.set(`users/${uid}/aiUsage/current`, { data: clone(data), version });
    },
    failNextTransactions(count, message = 'Simulated Firestore outage') {
      failTransactionsRemaining = count;
      failTransactionMessage = message;
    },
    setBeforeCommitHook(fn) {
      onBeforeCommit = fn;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Usage extraction & conservative fallback helpers
// ---------------------------------------------------------------------------
test('extractGroqUsageTokens validates finite positive usage and rejects malformed values', () => {
  assert.equal(extractGroqUsageTokens({ usage: { total_tokens: 412 } }), 412);
  assert.equal(extractGroqUsageTokens({ usage: { total_tokens: 412.2 } }), 413);
  assert.equal(extractGroqUsageTokens({ usage: { prompt_tokens: 200, completion_tokens: 150 } }), 350);
  assert.equal(extractGroqUsageTokens({ usage: { prompt_tokens: 200 } }), 200);
  assert.equal(extractGroqUsageTokens({ usage: { completion_tokens: 95 } }), 95);

  // Missing / malformed metadata must return null (never invent a fake token count)
  assert.equal(extractGroqUsageTokens(null), null);
  assert.equal(extractGroqUsageTokens('not-an-object'), null);
  assert.equal(extractGroqUsageTokens([]), null);
  assert.equal(extractGroqUsageTokens({}), null);
  assert.equal(extractGroqUsageTokens({ usage: null }), null);
  assert.equal(extractGroqUsageTokens({ usage: { total_tokens: 0 } }), null);
  assert.equal(extractGroqUsageTokens({ usage: { total_tokens: -10 } }), null);
  assert.equal(extractGroqUsageTokens({ usage: { total_tokens: Number.NaN } }), null);
  assert.equal(extractGroqUsageTokens({ usage: { total_tokens: Number.POSITIVE_INFINITY } }), null);
  assert.equal(extractGroqUsageTokens({ usage: { total_tokens: '500' } }), null);
  assert.equal(extractGroqUsageTokens({ usage: { prompt_tokens: -5, completion_tokens: 0 } }), null);
  assert.equal(extractGroqUsageTokens({ usage: { prompt_tokens: Number.POSITIVE_INFINITY, completion_tokens: 10 } }), 10);
});

test('resolveSettlementTokens falls back conservatively to reserved request budget', () => {
  assert.equal(resolveSettlementTokens(420, MAX_REQUEST_TOKEN_BUDGET), 420);
  assert.equal(resolveSettlementTokens(null, MAX_REQUEST_TOKEN_BUDGET), MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(resolveSettlementTokens(undefined, 2000), 2000);
  assert.equal(resolveSettlementTokens(0, MAX_REQUEST_TOKEN_BUDGET), MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(resolveSettlementTokens(-100, MAX_REQUEST_TOKEN_BUDGET), MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(resolveSettlementTokens(Number.NaN, MAX_REQUEST_TOKEN_BUDGET), MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(resolveSettlementTokens(Number.POSITIVE_INFINITY, MAX_REQUEST_TOKEN_BUDGET), MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(resolveSettlementTokens(TOTAL_QUOTA + 5000, MAX_REQUEST_TOKEN_BUDGET), TOTAL_QUOTA);
});

// ---------------------------------------------------------------------------
// 2. Malformed JSON / missing usage settlement paths
// ---------------------------------------------------------------------------
test('successful Groq HTTP response with malformed JSON settles conservatively instead of staying uncharged', async () => {
  const mock = createMockFirestore();
  let currentNow = Date.parse('2026-12-27T04:00:00.000Z');
  const store = createQuotaStore({ getDb: () => mock.db, now: () => currentNow });

  const reservation = await store.reserveQuotaAtomic('user-malformed-json');
  assert.equal(reservation.admitted, true);

  // Simulate groqResponse.json() throwing -> validData is null -> conservative fallback
  const extracted = extractGroqUsageTokens(null);
  assert.equal(extracted, null);
  const settlementTokens = resolveSettlementTokens(extracted, MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(settlementTokens, MAX_REQUEST_TOKEN_BUDGET);

  const reconciled = await store.reconcileQuotaAtomic('user-malformed-json', reservation.reservationId, settlementTokens);
  assert.equal(reconciled.reconciled, true);

  const doc = mock.getDoc('user-malformed-json');
  assert.equal(doc.tokensUsed, MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(doc.reservedTokens, 0);
  assert.equal(doc.requestCount, 1);
  assert.equal(doc.activeReservationsCount, 0);
  assert.deepEqual(doc.reservations, {});
});

test('successful Groq response with missing usage metadata settles conservatively', async () => {
  const mock = createMockFirestore();
  const store = createQuotaStore({ getDb: () => mock.db, now: () => Date.parse('2026-12-27T04:00:00.000Z') });

  const reservation = await store.reserveQuotaAtomic('user-missing-usage');
  const payload = { choices: [{ message: { content: 'Practice Tadasana calmly.' } }] };
  const extracted = extractGroqUsageTokens(payload);
  assert.equal(extracted, null);

  const settlementTokens = resolveSettlementTokens(extracted, MAX_REQUEST_TOKEN_BUDGET);
  await store.reconcileQuotaAtomic('user-missing-usage', reservation.reservationId, settlementTokens);

  const doc = mock.getDoc('user-missing-usage');
  assert.equal(doc.tokensUsed, MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(doc.reservedTokens, 0);
  assert.equal(doc.requestCount, 1);
  assert.deepEqual(doc.reservations, {});
});

// ---------------------------------------------------------------------------
// 3. Reconciliation failure + pending_reconciliation marking + recovery
// ---------------------------------------------------------------------------
test('reconciliation failure marks pending_reconciliation and recovers exact tokens on next request', async () => {
  const mock = createMockFirestore();
  let currentNow = Date.parse('2026-12-27T04:00:00.000Z');
  const store = createQuotaStore({ getDb: () => mock.db, now: () => currentNow });

  const first = await store.reserveQuotaAtomic('user-pending');
  assert.equal(first.admitted, true);

  // Immediate reconciliation fails transiently
  mock.failNextTransactions(1, 'Temporary Firestore write failure');
  await assert.rejects(
    () => store.reconcileQuotaAtomic('user-pending', first.reservationId, 610),
    /Temporary Firestore write failure/
  );

  // Pending marker succeeds
  const marked = await store.markPendingReconciliationAtomic('user-pending', first.reservationId, 610, 'reconcile_failed');
  assert.equal(marked, true);

  const pendingDoc = mock.getDoc('user-pending');
  assert.equal(pendingDoc.reservations[first.reservationId].status, 'pending_reconciliation');
  assert.equal(pendingDoc.reservations[first.reservationId].actualTokens, 610);
  assert.equal(pendingDoc.reservations[first.reservationId].settlementReason, 'reconcile_failed');
  assert.equal(pendingDoc.tokensUsed, 0);
  assert.equal(pendingDoc.reservedTokens, MAX_REQUEST_TOKEN_BUDGET);

  // Rollback MUST refuse a pending_reconciliation reservation
  const rolledBack = await store.rollbackReservationAtomic('user-pending', first.reservationId, first.isNewWindow);
  assert.equal(rolledBack, false);
  assert.equal(mock.getDoc('user-pending').reservations[first.reservationId].status, 'pending_reconciliation');

  // Next reservation sweeps and settles the exact pending tokens atomically
  currentNow += 5_000;
  const second = await store.reserveQuotaAtomic('user-pending');
  assert.equal(second.admitted, true);

  const recoveredDoc = mock.getDoc('user-pending');
  assert.equal(recoveredDoc.tokensUsed, 610);
  assert.equal(recoveredDoc.requestCount, 1);
  assert.equal(recoveredDoc.reservedTokens, MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(recoveredDoc.activeReservationsCount, 1);
  assert.equal(recoveredDoc.reservations[first.reservationId], undefined);
  assert.equal(recoveredDoc.reservations[second.reservationId].status, 'reserved');
});

test('pending_reconciliation with missing/corrupted actualTokens still settles conservatively', () => {
  const nowMs = Date.parse('2026-12-27T04:00:00.000Z');
  const swept = sweepReservations(
    {
      badPending: {
        amount: MAX_REQUEST_TOKEN_BUDGET,
        status: 'pending_reconciliation',
        actualTokens: null,
        createdAt: new Date(nowMs - 1_000).toISOString(),
      },
    },
    nowMs,
    100,
    1
  );

  assert.equal(swept.mutated, true);
  assert.equal(swept.settledPendingCount, 1);
  assert.equal(swept.tokensUsed, 100 + MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(swept.requestCount, 2);
  assert.equal(swept.reservedTokens, 0);
  assert.equal(swept.activeReservationsCount, 0);
  assert.deepEqual(swept.reservations, {});
});

// ---------------------------------------------------------------------------
// 4. Double failure (reconcile + pending marker) and stale sweeper protection
// ---------------------------------------------------------------------------
test('reconciliation failure followed by pending-marker failure is conservatively settled by stale sweeper', async () => {
  const mock = createMockFirestore();
  let currentNow = Date.parse('2026-12-27T04:00:00.000Z');
  const store = createQuotaStore({ getDb: () => mock.db, now: () => currentNow });

  const first = await store.reserveQuotaAtomic('user-double-fail');
  assert.equal(first.admitted, true);

  // Both reconciliation and pending marker fail due to outage
  mock.failNextTransactions(2, 'Firestore unavailable');
  await assert.rejects(
    () => store.reconcileQuotaAtomic('user-double-fail', first.reservationId, 700),
    /Firestore unavailable/
  );
  const marked = await store.markPendingReconciliationAtomic('user-double-fail', first.reservationId, 700, 'reconcile_failed');
  assert.equal(marked, false);

  // Reservation stays in 'reserved'
  assert.equal(mock.getDoc('user-double-fail').reservations[first.reservationId].status, 'reserved');

  // Advance past STALE_RESERVATION_MS (simulate later sweeper run)
  currentNow += STALE_RESERVATION_MS + 1_000;

  // Read-only quota status must NOT treat the stale uncertain reservation as free
  const status = await store.getUserQuotaStatus('user-double-fail');
  const expectedPct = Math.round(((TOTAL_QUOTA - MAX_REQUEST_TOKEN_BUDGET) / TOTAL_QUOTA) * 100);
  assert.equal(status.remainingPercentage, expectedPct);

  // Next reservation commits the conservative stale settlement
  const second = await store.reserveQuotaAtomic('user-double-fail');
  assert.equal(second.admitted, true);

  const doc = mock.getDoc('user-double-fail');
  assert.equal(doc.tokensUsed, MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(doc.requestCount, 1);
  assert.equal(doc.reservedTokens, MAX_REQUEST_TOKEN_BUDGET);
  assert.equal(doc.activeReservationsCount, 1);
  assert.equal(doc.reservations[first.reservationId], undefined);
});

// ---------------------------------------------------------------------------
// 5. Idempotency, concurrency, and rollback safety
// ---------------------------------------------------------------------------
test('repeated reconciliation attempts are idempotent and never double-charge', async () => {
  const mock = createMockFirestore();
  const store = createQuotaStore({ getDb: () => mock.db, now: () => Date.parse('2026-12-27T04:00:00.000Z') });

  const res = await store.reserveQuotaAtomic('user-idempotent');
  const first = await store.reconcileQuotaAtomic('user-idempotent', res.reservationId, 450);
  const second = await store.reconcileQuotaAtomic('user-idempotent', res.reservationId, 450);
  const third = await store.reconcileQuotaAtomic('user-idempotent', res.reservationId, 999);

  assert.equal(first.reconciled, true);
  assert.equal(second.reconciled, false);
  assert.equal(third.reconciled, false);

  const doc = mock.getDoc('user-idempotent');
  assert.equal(doc.tokensUsed, 450);
  assert.equal(doc.requestCount, 1);
  assert.equal(doc.reservedTokens, 0);
  assert.equal(doc.activeReservationsCount, 0);
});

test('concurrent settlement attempts charge exactly once under optimistic transaction conflict', async () => {
  const mock = createMockFirestore();
  const store = createQuotaStore({ getDb: () => mock.db, now: () => Date.parse('2026-12-27T04:00:00.000Z') });

  const res = await store.reserveQuotaAtomic('user-concurrent');

  // Force the first transaction to observe a concurrent commit before committing itself
  let secondAttemptPromise;
  mock.setBeforeCommitHook(async () => {
    secondAttemptPromise = store.reconcileQuotaAtomic('user-concurrent', res.reservationId, 520);
    await secondAttemptPromise;
  });

  const firstAttempt = await store.reconcileQuotaAtomic('user-concurrent', res.reservationId, 520);
  const secondAttempt = await secondAttemptPromise;

  const reconciledCount = [firstAttempt.reconciled, secondAttempt.reconciled].filter(Boolean).length;
  assert.equal(reconciledCount, 1);

  const doc = mock.getDoc('user-concurrent');
  assert.equal(doc.tokensUsed, 520);
  assert.equal(doc.requestCount, 1);
  assert.equal(doc.reservedTokens, 0);
  assert.equal(doc.activeReservationsCount, 0);
  assert.deepEqual(doc.reservations, {});
});

test('rollback after successful settlement returns false and never refunds usage', async () => {
  const mock = createMockFirestore();
  const store = createQuotaStore({ getDb: () => mock.db, now: () => Date.parse('2026-12-27T04:00:00.000Z') });

  const res = await store.reserveQuotaAtomic('user-rollback-after-settle');
  const settled = await store.reconcileQuotaAtomic('user-rollback-after-settle', res.reservationId, 380);
  assert.equal(settled.reconciled, true);

  const rolledBack = await store.rollbackReservationAtomic('user-rollback-after-settle', res.reservationId, res.isNewWindow);
  assert.equal(rolledBack, false);

  const doc = mock.getDoc('user-rollback-after-settle');
  assert.ok(doc, 'Quota document must not be deleted after settlement');
  assert.equal(doc.tokensUsed, 380);
  assert.equal(doc.requestCount, 1);
  assert.equal(doc.reservedTokens, 0);
});

test('normal pre-Groq provider failure rolls back reservation cleanly', async () => {
  const mock = createMockFirestore();
  const store = createQuotaStore({ getDb: () => mock.db, now: () => Date.parse('2026-12-27T04:00:00.000Z') });

  // New window rollback deletes empty doc
  const first = await store.reserveQuotaAtomic('user-normal-rollback');
  assert.equal(first.isNewWindow, true);
  assert.equal(await store.rollbackReservationAtomic('user-normal-rollback', first.reservationId, true), true);
  assert.equal(mock.getDoc('user-normal-rollback'), null);

  // Subsequent rollback on an active window with prior usage preserves tokensUsed
  const second = await store.reserveQuotaAtomic('user-normal-rollback');
  await store.reconcileQuotaAtomic('user-normal-rollback', second.reservationId, 300);

  const third = await store.reserveQuotaAtomic('user-normal-rollback');
  assert.equal(third.isNewWindow, false);
  assert.equal(await store.rollbackReservationAtomic('user-normal-rollback', third.reservationId, false), true);
  assert.equal(await store.rollbackReservationAtomic('user-normal-rollback', third.reservationId, false), false);

  const doc = mock.getDoc('user-normal-rollback');
  assert.equal(doc.tokensUsed, 300);
  assert.equal(doc.requestCount, 1);
  assert.equal(doc.reservedTokens, 0);
  assert.equal(doc.activeReservationsCount, 0);
});

// ---------------------------------------------------------------------------
// 6. Route handler safety contract check
// ---------------------------------------------------------------------------
test('groq-chat route handles JSON parse errors, conservative fallback, and post-success failures safely', () => {
  const routePath = path.join(process.cwd(), 'src', 'app', 'api', 'groq-chat', 'route.js');
  const source = fs.readFileSync(routePath, 'utf8');

  // groqResponse.json() must be wrapped in a dedicated try/catch after groqSucceeded = true
  assert.match(source, /groqSucceeded\s*=\s*true;[\s\S]{0,400}try\s*\{[\s\S]{0,120}await groqResponse\.json\(\)/);
  // Must use conservative usage extraction and settlement helpers
  assert.match(source, /extractGroqUsageTokens\(/);
  assert.match(source, /resolveSettlementTokens\(/);
  // Must check markPendingReconciliationAtomic return value
  assert.match(source, /const markedPending = await markPendingReconciliationAtomic\(/);
  // Outer catch must never roll back once groqSucceeded is true, and should attempt pending mark
  assert.match(source, /if\s*\(!groqSucceeded\)\s*\{[\s\S]{0,120}rollbackReservationAtomic[\s\S]{0,120}\}\s*else\s*\{[\s\S]{0,160}markPendingReconciliationAtomic/);
  // Must return 502 if body parsing fails or payload is invalid
  assert.match(source, /if\s*\(bodyParseError \|\| !validData\)\s*\{[\s\S]{0,120}status:\s*502/);
});
