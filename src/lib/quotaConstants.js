/**
 * Shared Quota Constants — FLOW.AI Rolling 7-Day Token Limit
 * Zero-dependency module safe to import from both quota transactions and validators.
 */

export const TOTAL_QUOTA              = 15000;
export const MIN_ADMISSION_TOKENS     = 2250;   // 15% of 15,000
export const MAX_REQUEST_TOKEN_BUDGET = 2750;   // worst-case single request
export const WINDOW_DURATION_MS       = 7 * 24 * 60 * 60 * 1000;
// A reservation still in 'reserved' after 10 minutes is treated as orphaned (e.g. crashed process)
export const STALE_RESERVATION_MS     = 10 * 60 * 1000;
