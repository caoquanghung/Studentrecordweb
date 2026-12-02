/**
 * Retry grace after an invalid attempt (BR-9.4, BR-9.6; owner decision 2026-12-02, revises C-12).
 *
 * When an attempt is invalidated, the reservation deadline moves to
 *   min(old deadline + grace, invalidation time + reservation duration),
 * never earlier than the old deadline, at most `limit` times per assignment. The participant
 * may retry while the resulting deadline is in the future; otherwise the slot is released.
 *
 * The policy comes from the invalidated attempt's `policy_snapshot`, so attempts started under
 * the old rule (no grace keys) keep the original deadline. Mirrors `study_retry_deadline` in
 * database/migrations/0003_retry_grace.sql; keep both in sync. Pure: no imports.
 */

export interface RetryGracePolicy {
  retryGraceSeconds?: number;
  retryGraceLimit?: number;
  reservationDurationSeconds?: number;
}

export interface RetryDeadline {
  deadline: Date;
  /** True when this invalidation used one of the assignment's grace extensions. */
  extended: boolean;
}

const DEFAULT_RESERVATION_SECONDS = 1800;

export function retryDeadline(
  oldDeadline: Date,
  invalidatedAt: Date,
  extensionsUsed: number,
  policy: RetryGracePolicy,
): RetryDeadline {
  const grace = Math.max(0, Number(policy.retryGraceSeconds ?? 0));
  const limit = Math.max(0, Number(policy.retryGraceLimit ?? 0));
  if (!grace || extensionsUsed >= limit) return { deadline: oldDeadline, extended: false };
  const cap = Number(policy.reservationDurationSeconds ?? DEFAULT_RESERVATION_SECONDS);
  const candidate = Math.min(oldDeadline.getTime() + grace * 1000, invalidatedAt.getTime() + cap * 1000);
  const deadline = new Date(Math.max(oldDeadline.getTime(), candidate));
  return { deadline, extended: deadline.getTime() > oldDeadline.getTime() };
}
