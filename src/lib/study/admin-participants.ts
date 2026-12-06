/**
 * Admin participant tools (BR-15.13–15.16): progress summary and live session view.
 * Pure: no imports, shared by the repository, the demo store and unit tests.
 */

/**
 * Name shown to admins: the name the participant typed when giving consent, otherwise one derived
 * from the email's local part (`nguyen.van_a+x@…` → `Nguyen Van A`).
 */
export function participantDisplayName(email: string, typedName?: string | null) {
  const typed = typedName?.trim().replace(/\s+/g, ' ');
  if (typed) return typed;
  const local = email.split('@')[0]?.split('+')[0] ?? '';
  const words = local.split(/[._-]+/).filter(Boolean);
  if (!words.length) return email;
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

export type ProgressStep =
  | 'invited'
  | 'consented'
  | 'pre_study'
  | 'assigned'
  | 'watching'
  | 'post_study'
  | 'completed';

export interface ProgressInput {
  consented: boolean;
  /** A submitted pre-study exists for the current run. */
  preStudyCurrentRun: boolean;
  completedRuns: number;
  assignmentStatus: string | null;
  attemptStatus: string | null;
}

/**
 * Where the participant is now. A completed latest assignment reads as `completed` until a new
 * run's pre-study exists; a released assignment falls back to the pre-assignment steps.
 */
export function progressStep(input: ProgressInput): ProgressStep {
  const current = input.assignmentStatus && ['reserved', 'active', 'retry_required'].includes(input.assignmentStatus);
  if (current) {
    if (input.attemptStatus === 'watching') return 'watching';
    if (input.attemptStatus === 'post_study' || input.attemptStatus === 'completing') return 'post_study';
    return 'assigned';
  }
  if (input.assignmentStatus === 'completed' && !input.preStudyCurrentRun) return 'completed';
  if (input.preStudyCurrentRun) return 'pre_study';
  if (input.consented) return 'consented';
  return 'invited';
}

export interface LiveEvent {
  sequence: number;
  eventType: string;
  receivedAt: string;
  payload: Record<string, unknown>;
}

export interface PlaybackPosition {
  videoId: string;
  mediaTime: number;
  receivedAt: string;
}

/** Latest playback position from events ordered newest first, or null before the first checkpoint. */
export function latestPlayback(eventsNewestFirst: readonly LiveEvent[]): PlaybackPosition | null {
  const checkpoint = eventsNewestFirst.find((event) => event.eventType === 'playback_checkpoint'
    && typeof event.payload.videoId === 'string' && Number.isFinite(Number(event.payload.mediaTime)));
  if (!checkpoint) return null;
  return {
    videoId: String(checkpoint.payload.videoId),
    mediaTime: Number(checkpoint.payload.mediaTime),
    receivedAt: checkpoint.receivedAt,
  };
}

/** Admin actions on one participant. */
export type ParticipantAction =
  | { action: 'reset' }
  | { action: 'assign'; combinationId: string }
  | { action: 'extend'; seconds: number }
  | { action: 'mark-test'; isTest: boolean };

/** Default reservation extension: one reservation period (BR-15.15). */
export const ADMIN_EXTENSION_SECONDS = 1800;

/** Parses and validates an action body; returns an error code for anything else. */
export function parseParticipantAction(value: unknown): ParticipantAction | { error: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { error: 'INVALID_REQUEST' };
  const body = value as Record<string, unknown>;
  switch (body.action) {
    case 'reset':
      return { action: 'reset' };
    case 'assign':
      return typeof body.combinationId === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.combinationId)
        ? { action: 'assign', combinationId: body.combinationId.toLowerCase() }
        : { error: 'INVALID_COMBINATION' };
    case 'extend': {
      const seconds = body.seconds === undefined ? ADMIN_EXTENSION_SECONDS : Number(body.seconds);
      return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400
        ? { action: 'extend', seconds }
        : { error: 'INVALID_EXTENSION' };
    }
    case 'mark-test':
      return typeof body.isTest === 'boolean' ? { action: 'mark-test', isTest: body.isTest } : { error: 'INVALID_REQUEST' };
    default:
      return { error: 'INVALID_ACTION' };
  }
}

export interface AdminRunSummary {
  assignmentId: string;
  status: string;
  combinationId: string;
  combinationTitle: string;
  selectorVersion: string;
  assignedAt: string | null;
  reservationExpiresAt: string | null;
  completedAt: string | null;
  releaseReason: string | null;
  attemptCount: number;
  lastAttemptStatus: string | null;
  invalidationReason: string | null;
  /** Dev-mode test perspective of the latest attempt: `participant`, `developer`, `dev` (older dev attempt) or null. */
  devPerspective: string | null;
}

/** `GET /api/admin/participants/:id/live`: progress and the current session (BR-15.13). */
export interface AdminParticipantLive {
  participant: { id: string; email: string; name: string; isTest: boolean; createdAt: string | null };
  consented: boolean;
  completedRuns: number;
  preStudyCurrentRun: boolean;
  step: ProgressStep;
  current: {
    assignment: AdminRunSummary & { videoCount: number };
    attempt: {
      id: string;
      status: string;
      attemptNumber: number;
      sourceMode: string;
      currentVideoSequence: number;
      startedAt: string | null;
      leaseExpiresAt: string | null;
      leaseAlive: boolean;
    } | null;
    playback: (PlaybackPosition & { videoTitle: string | null; videoSequence: number | null }) | null;
    lastEventAt: string | null;
    recentEvents: LiveEvent[];
    /** C-09 revised: warnings shown in this attempt, whether one is open, and reverted playback changes. */
    warnings: number;
    warningActive: boolean;
    playbackReverts: number;
  } | null;
  runs: AdminRunSummary[];
  serverTime: string;
}

/** `GET /api/admin/sessions`: participants holding a reservation or in a live attempt (BR-15.14). */
export interface AdminSessionRow {
  participantId: string;
  email: string;
  name: string;
  isTest: boolean;
  phase: 'preparing' | 'watching' | 'post_study';
  combinationTitle: string;
  videoCount: number;
  currentVideoSequence: number | null;
  sourceMode: string | null;
  startedAt: string | null;
  reservationExpiresAt: string | null;
  leaseExpiresAt: string | null;
  lastEventAt: string | null;
}

/** Warning counters from an attempt's telemetry (events arrive about every 5 s). */
export function warningSummary(events: readonly { sequence: number; eventType: string }[]) {
  let warnings = 0;
  let playbackReverts = 0;
  let lastWarning = 0;
  let lastRecovered = 0;
  for (const event of events) {
    if (event.eventType === 'rule_warning') { warnings += 1; lastWarning = Math.max(lastWarning, event.sequence); }
    if (event.eventType === 'rule_recovered') lastRecovered = Math.max(lastRecovered, event.sequence);
    if (event.eventType === 'playback_reverted') playbackReverts += 1;
  }
  return { warnings, warningActive: lastWarning > lastRecovered, playbackReverts };
}

export interface AdminAuditRow {
  id: string;
  action: string;
  actorEmail: string | null;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
  createdAt: string | null;
}
