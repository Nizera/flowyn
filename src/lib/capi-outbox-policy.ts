/** Backoff do outbox CAPI: 1min, 5min, 15min, 1h, 6h (teto). */
export function capiRetryDelayMs(attempt: number): number {
  const steps = [60_000, 300_000, 900_000, 3_600_000, 21_600_000]
  return steps[Math.min(Math.max(attempt, 0), steps.length - 1)]
}
export const CAPI_OUTBOX_MAX_ATTEMPTS = 8
