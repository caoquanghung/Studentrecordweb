/**
 * Replaceable combination selector (spec §6.4).
 *
 * A selector only proposes a candidate. Quota is enforced separately and
 * atomically by `reserve_study_assignment` in PostgreSQL, so a selector never
 * needs locks and may work from a snapshot that is already slightly stale.
 */

/** Point-in-time view of one eligible combination and its quota usage. */
export interface CombinationSnapshot {
  combinationId: string;
  version: number;
  targetQuota: number;
  /** Assignments that finished the study. */
  completedCount: number;
  /** Unexpired reservations plus valid active attempts (spec §6.3). */
  heldCount: number;
}

export interface SelectCombinationInput {
  participantId: string;
  /** Submitted pre-study answers. Available to future algorithms; never copy them into metadata. */
  preStudyResponse: Readonly<Record<string, unknown>> | null;
  /** Enabled combinations with content and at least one free slot at snapshot time. */
  eligibleCombinationSnapshots: readonly CombinationSnapshot[];
}

export type SelectCombinationResult =
  | { kind: 'selected'; combinationId: string; metadata: Record<string, unknown> }
  | { kind: 'no_eligible_combination' };

export interface CombinationSelector {
  /** Stored as `assignments.selector_version`. */
  algorithmVersion: string;
  select(input: SelectCombinationInput): SelectCombinationResult;
}

function compareIds(a: CombinationSnapshot, b: CombinationSnapshot) {
  return a.combinationId < b.combinationId ? -1 : a.combinationId > b.combinationId ? 1 : 0;
}

function hasFreeSlot(snapshot: CombinationSnapshot) {
  return snapshot.completedCount + snapshot.heldCount < snapshot.targetQuota;
}

/**
 * Owner-approved study selector: assign the combination with the fewest
 * participants so far, counting completed runs plus currently held slots.
 * Ties prefer fewer completed runs, then the lowest combination ID, so the
 * choice is deterministic.
 *
 * Balancing is best effort under concurrency: two simultaneous requests can
 * pick the same combination from the same snapshot. Quota itself stays exact.
 */
export const leastAssignedSelector: CombinationSelector = {
  algorithmVersion: 'least-assigned-v1',
  select({ eligibleCombinationSnapshots }) {
    const candidates = eligibleCombinationSnapshots.filter(hasFreeSlot);
    if (candidates.length === 0) return { kind: 'no_eligible_combination' };
    const [chosen] = [...candidates].sort((a, b) =>
      (a.completedCount + a.heldCount) - (b.completedCount + b.heldCount)
      || a.completedCount - b.completedCount
      || compareIds(a, b));
    return {
      kind: 'selected',
      combinationId: chosen.combinationId,
      metadata: {
        strategy: 'least-assigned',
        candidateCount: candidates.length,
        usageAtSelection: { completed: chosen.completedCount, held: chosen.heldCount },
      },
    };
  },
};

/** Development stub (spec §6.4): first eligible combination by ID. Rejected in production builds. */
export const developmentStubSelector: CombinationSelector = {
  algorithmVersion: 'development-stub-v1',
  select({ eligibleCombinationSnapshots }) {
    const [chosen] = eligibleCombinationSnapshots.filter(hasFreeSlot).sort(compareIds);
    if (!chosen) return { kind: 'no_eligible_combination' };
    return { kind: 'selected', combinationId: chosen.combinationId, metadata: { strategy: 'development-stub' } };
  },
};

export function selectorForMode(mode: 'development-stub' | 'configured'): CombinationSelector {
  return mode === 'configured' ? leastAssignedSelector : developmentStubSelector;
}
