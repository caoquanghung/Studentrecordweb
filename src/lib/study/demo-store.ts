import type {
  Assignment,
  Combination,
  InvitationLinkInput,
  InvitationLinkSummary,
  SourceMode,
  StudyAttempt,
  StudyStatus,
  TelemetryEvent,
} from '@/types/study';
import { devPolicyFields, getStudyConfig } from '@/lib/study/config';
import { adminRevokeRejection, type AdminListEntry } from '@/lib/study/admin-roles';
import {
  latestPlayback,
  participantDisplayName,
  warningSummary,
  progressStep,
  type AdminAuditRow,
  type AdminParticipantLive,
  type AdminRunSummary,
  type AdminSessionRow,
  type LiveEvent,
  type ParticipantAction,
} from '@/lib/study/admin-participants';
import { StudyError } from '@/lib/study/errors';
import { leastAssignedSelector } from '@/lib/study/assignment-selector';
import { verifyViewingCoverage } from '@/lib/study/viewing-coverage';
import { invitationLinkRejection, invitationLinkStatus } from '@/lib/study/invitation-links';
import { retryDeadline } from '@/lib/study/reservation-policy';
import { buildPackageDescriptor } from '@/lib/study/package-descriptor';
import {
  buildDesignCombinations,
  planCounterbalancedDesign,
  stableVideoId,
  titleFromFileName,
  videoLabel,
  type DesignVideo,
} from '@/lib/study/counterbalance';

/**
 * Exact size and `sha256-chunks-v1` digest (one 8 MiB chunk) of the CC0 demo video
 * (MDN `flower.mp4`, 5 s), so demo mode exercises real local-package verification.
 */
const DEMO_VIDEO_URL = 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4';
/** Whole-file MD5 of the demo video, as Drive would report it for the same file. */
const DEMO_VIDEO_MD5 = 'a2b96faeb02581770a4736f61bd3b6b7';

/** A fake Drive media folder: four "lectures", all backed by the CC0 demo video (5 s). */
const DEMO_DRIVE_VIDEOS = ['Bai giang A', 'Bai giang B', 'Bai giang C', 'Bai giang D'].map((name, index) => ({
  fileId: `demo-drive-video-${index + 1}`,
  name: `${name}.mp4`,
  mimeType: 'video/mp4',
  sizeBytes: 1_128_375,
  md5: DEMO_VIDEO_MD5,
  durationSeconds: 5,
  modifiedTime: '2026-12-02T00:00:00.000Z',
  ready: true,
  issue: null,
  parents: ['demo-drive-folder'],
}));

const DEMO_MEDIA = {
  sizeBytes: 1_128_375,
  integrity: {
    algorithm: 'sha256-chunks-v1',
    chunkSizeBytes: 8_388_608,
    orderedChunkDigests: ['0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451'],
  },
};

interface DemoParticipant {
  id: string;
  email: string;
  consented: boolean;
  preStudy: Record<string, unknown> | null;
  postStudy: Record<string, unknown> | null;
  assignment: Assignment | null;
  attempt: StudyAttempt | null;
  telemetry: TelemetryEvent[];
  sourceMode: SourceMode | null;
  /** The latest assignment is completed (a new run may follow). */
  completed: boolean;
  /** Completed runs so far; a run's pre-study belongs to run index `completedRuns` (migration 0006). */
  completedRuns?: number;
  /** Run index the stored `preStudy` was submitted for. */
  preStudyRun?: number;
  /** Name typed when giving consent; admins see it as the participant's name. */
  typedName?: string;
  /** Perspective the current attempt was started with in dev mode (plan: dev test perspectives). */
  devPerspective?: 'participant' | 'developer' | null;
  /** Marked as test data by an admin; left out of exports by default (BR-15.15). */
  isTest?: boolean;
  /** Grace extensions used by the current assignment (BR-9.6). */
  retryExtensions?: number;
}

interface DemoInvitation {
  id: string;
  email: string;
  status: 'pending' | 'accepted' | 'revoked';
  deliveryStatus: string;
  source?: 'admin' | 'link';
  createdAt: string;
}

interface DemoInvitationLink extends Omit<InvitationLinkSummary, 'status'> {
  tokenHash: string;
}

interface DemoState {
  invitations: DemoInvitation[];
  invitationLinks: DemoInvitationLink[];
  participants: Map<string, DemoParticipant>;
  combinations: Combination[];
  /** Emails granted admin from the admin UI (BR-1.10); optional for hot-reloaded state. */
  adminGrants?: Array<{ email: string; grantedBy: string; grantedAt: string }>;
  /** Admin audit entries, newest first (BR-15.16); optional for hot-reloaded state. */
  audit?: AdminAuditRow[];
  /** Generated counterbalanced designs (BR-15.9); optional so state from before survives hot reload. */
  designs?: Array<Record<string, unknown>>;
  /** Integrity of generated videos by video ID; other demo videos use DEMO_MEDIA. */
  mediaIntegrity?: Record<string, { algorithm: 'md5'; md5: string }>;
}

const demoCombinations: Combination[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Foundations of Human–Computer Interaction',
    description: 'A two-part sample lecture playlist for development and protocol rehearsal.',
    version: 1,
    targetQuota: 12,
    completedCount: 3,
    heldCount: 0,
    enabled: true,
    videos: [
      {
        id: '11111111-1111-4111-8111-111111111101', sequence: 0,
        title: 'Introduction to HCI', durationSeconds: 5,
        storageUrl: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
        mimeType: 'video/mp4',
      },
      {
        id: '11111111-1111-4111-8111-111111111102', sequence: 1,
        title: 'Evaluating Interactive Systems', durationSeconds: 5,
        storageUrl: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
        mimeType: 'video/mp4',
      },
    ],
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    title: 'Designing for People',
    description: 'An alternate fixture used to exercise assignment and quota behavior.',
    version: 1,
    targetQuota: 10,
    completedCount: 4,
    heldCount: 0,
    enabled: true,
    videos: [
      {
        id: '22222222-2222-4222-8222-222222222201', sequence: 0,
        title: 'Human-Centered Design', durationSeconds: 5,
        storageUrl: 'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
        mimeType: 'video/mp4',
      },
    ],
  },
];

const globalDemo = globalThis as typeof globalThis & { __studentWebDemo?: DemoState };
const state: DemoState = globalDemo.__studentWebDemo ?? {
  invitations: [{
    id: '00000000-0000-4000-8000-000000000001', email: 'student.demo@example.com',
    status: 'accepted', deliveryStatus: 'demo', createdAt: new Date().toISOString(),
  }],
  invitationLinks: [],
  participants: new Map(),
  combinations: structuredClone(demoCombinations),
};
// State created by an older build during hot reload has no link list yet.
state.invitationLinks ??= [];
globalDemo.__studentWebDemo = state;

function now() { return new Date(); }
function clone<T>(value: T): T { return structuredClone(value); }

export function demoBootstrap(email: string, role: 'student' | 'admin' = 'student') {
  const invitation = state.invitations.find((item) => item.email === email && item.status !== 'revoked');
  const revoked = state.invitations.some((item) => item.email === email && item.status === 'revoked');
  // BR-1.5: an admin without any invitation joins directly; a revoked invitation still blocks.
  if (!invitation && !(role === 'admin' && !revoked) && email !== 'researcher.demo@example.com') {
    throw new StudyError(403, 'INVITATION_REQUIRED', 'This email has not been invited.');
  }
  let participant = state.participants.get(email);
  if (!participant) {
    participant = {
      id: email === 'student.demo@example.com' ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' : crypto.randomUUID(),
      email, consented: false, preStudy: null, postStudy: null,
      assignment: null, attempt: null, telemetry: [], sourceMode: null, completed: false,
    };
    state.participants.set(email, participant);
  }
  if (invitation) invitation.status = 'accepted';
  return clone(participant);
}

function participant(email: string, role: 'student' | 'admin' = 'student') {
  if (!state.participants.has(email)) demoBootstrap(email, role);
  return state.participants.get(email)!;
}

/** The stored pre-study belongs to the current run (each run answers its own, migration 0006). */
function hasCurrentPreStudy(item: DemoParticipant) {
  return Boolean(item.preStudy) && (item.preStudyRun ?? 0) === (item.completedRuns ?? (item.completed ? 1 : 0));
}
function combinationFor(item: DemoParticipant) {
  return state.combinations.find((combination) => combination.id === item.assignment?.combinationId) ?? null;
}

function expire(item: DemoParticipant) {
  if (item.assignment && ['reserved', 'retry_required'].includes(item.assignment.status)
      && Date.parse(item.assignment.reservationExpiresAt) <= Date.now()) {
    const combination = combinationFor(item);
    if (combination) combination.heldCount = Math.max(0, combination.heldCount - 1);
    item.assignment = { ...item.assignment, status: 'released', stateVersion: item.assignment.stateVersion + 1 };
  }
}

function demoPolicy(role: 'student' | 'admin' = 'student'): NonNullable<StudyStatus['policy']> {
  const config = getStudyConfig();
  return {
    heartbeatIntervalSeconds: config.heartbeatIntervalSeconds,
    connectionTimeoutSeconds: config.connectionTimeoutSeconds,
    telemetryFlushSeconds: config.telemetryFlushSeconds,
    playbackSampleSeconds: config.playbackSampleSeconds,
    maxBufferingSeconds: config.maxBufferingSeconds,
    maxStartupSeconds: config.maxStartupSeconds,
    violationGraceSeconds: config.violationGraceSeconds ?? 5,
    networkGraceSeconds: config.networkGraceSeconds ?? 15,
    violationWarningsPerGroup: config.violationWarningsPerGroup ?? 1,
    readinessSampleBytes: config.readinessSampleBytes,
    readinessTimeoutSeconds: config.readinessTimeoutSeconds,
    streamBitrateMargin: config.streamBitrateMargin,
    minimumStreamMbps: config.minimumStreamMbps,
    ...devPolicyFields(config, role),
  };
}

export function demoStatus(email: string, role: 'student' | 'admin'): StudyStatus {
  let item: DemoParticipant;
  try {
    item = participant(email, role);
  } catch (cause) {
    // Same as the database path: an uninvited account gets `invited: false`, not an error,
    // so the UI can show the "not invited / open your join link" screen.
    if (!(cause instanceof StudyError) || cause.code !== 'INVITATION_REQUIRED') throw cause;
    return {
      mode: 'demo', participantId: null, email, role, invited: false, consented: false,
      preStudySubmitted: false, assignment: null, attempt: null, combination: null,
      postStudySubmitted: false, completed: false, completedRuns: 0, serverTime: now().toISOString(),
      policy: demoPolicy(role),
    };
  }
  expire(item);
  return {
    mode: 'demo', participantId: item.id, email, role, invited: true,
    consented: item.consented, preStudySubmitted: hasCurrentPreStudy(item),
    assignment: item.assignment ? clone(item.assignment) : null,
    attempt: item.attempt ? clone(item.attempt) : null,
    combination: combinationFor(item) ? clone(combinationFor(item)!) : null,
    postStudySubmitted: Boolean(item.postStudy), completed: item.completed,
    completedRuns: item.completedRuns ?? (item.completed ? 1 : 0),
    serverTime: now().toISOString(),
    policy: {
      ...demoPolicy(role),
      ...(item.devPerspective && item.attempt && ['watching', 'post_study', 'completing'].includes(item.attempt.status)
        ? { devPerspective: item.devPerspective } : {}),
    },
  };
}

export function demoSaveConsent(email: string, accepted: boolean, typedName?: string) {
  const item = participant(email);
  item.consented = accepted;
  if (accepted && typedName?.trim()) item.typedName = typedName.trim();
  return { accepted, version: 'consent-v1', acceptedAt: now().toISOString() };
}

export function demoSavePreStudy(email: string, answers: Record<string, unknown>) {
  const item = participant(email);
  if (!item.consented) throw new StudyError(409, 'CONSENT_REQUIRED', 'Consent is required before the pre-study form.');
  item.preStudy = clone(answers);
  item.preStudyRun = item.completedRuns ?? (item.completed ? 1 : 0);
  return { submitted: true, version: 'pre-v2', answers: clone(answers) };
}

export function demoAssign(email: string) {
  const item = participant(email);
  expire(item);
  if (!hasCurrentPreStudy(item)) throw new StudyError(409, 'PRE_STUDY_REQUIRED', 'Complete the pre-study form first.');
  if (item.assignment && !['released', 'completed'].includes(item.assignment.status)) return clone(item.assignment);
  if (item.completed) {
    // A new run after a completed one (owner 2026-12-06): start clean; the demo keeps no run history.
    item.completed = false;
    item.postStudy = null;
    item.telemetry = [];
    item.sourceMode = null;
  }
  const selection = leastAssignedSelector.select({
    participantId: item.id,
    preStudyResponse: item.preStudy,
    eligibleCombinationSnapshots: state.combinations.filter((value) => value.enabled).map((value) => ({
      combinationId: value.id, version: value.version, targetQuota: value.targetQuota,
      completedCount: value.completedCount, heldCount: value.heldCount,
    })),
  });
  const candidate = selection.kind === 'selected'
    ? state.combinations.find((value) => value.id === selection.combinationId)
    : undefined;
  if (!candidate) throw new StudyError(409, 'NO_CAPACITY', 'No combination currently has an available slot.');
  const assignedAt = now();
  item.assignment = {
    id: crypto.randomUUID(), combinationId: candidate.id, combinationVersion: candidate.version,
    status: 'reserved', assignedAt: assignedAt.toISOString(),
    reservationExpiresAt: new Date(assignedAt.getTime() + getStudyConfig().reservationDurationSeconds * 1000).toISOString(),
    stateVersion: 1,
  };
  item.attempt = null;
  item.retryExtensions = 0;
  candidate.heldCount += 1;
  return clone(item.assignment);
}

export function demoPackage(email: string) {
  const item = participant(email);
  expire(item);
  const combination = combinationFor(item);
  if (!item.assignment || item.assignment.status === 'released' || !combination) {
    throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'An active assignment is required.');
  }
  const descriptor = buildPackageDescriptor({
    participantId: item.id,
    packageId: `demo-${combination.id}-v${combination.version}`,
    combinationId: combination.id,
    contentVersion: combination.version,
    videos: combination.videos.map((video) => ({
      videoId: video.id, sequence: video.sequence, title: video.title, url: video.storageUrl,
      mimeType: video.mimeType, durationSeconds: video.durationSeconds,
      sizeBytes: video.sizeBytes ?? DEMO_MEDIA.sizeBytes,
      integrity: state.mediaIntegrity?.[video.id] ?? DEMO_MEDIA.integrity,
    })),
  });
  if (!descriptor) throw new StudyError(409, 'PACKAGE_UNAVAILABLE', 'The demo package is incomplete.');
  return clone(descriptor);
}

export function demoReadiness(email: string, sourceMode: SourceMode, metrics: Record<string, unknown>) {
  const item = participant(email);
  expire(item);
  if (!item.assignment || item.assignment.status === 'released') throw new StudyError(409, 'RESERVATION_EXPIRED', 'The reservation expired.');
  if (sourceMode === 'zip') {
    // Same evidence check as the repository: the package verified in the browser is the assigned one.
    const expected = demoPackage(email);
    if (metrics.packageId !== expected.packageId || Number(metrics.videoCount) !== expected.videos.length) {
      throw new StudyError(422, 'READINESS_EVIDENCE_INVALID', 'The local package readiness evidence does not match the assigned package.');
    }
  }
  item.sourceMode = sourceMode;
  return { status: 'passed', sourceMode, metrics, expiresAt: new Date(Date.now() + getStudyConfig().readinessTtlSeconds * 1000).toISOString() };
}

export function demoStart(email: string, sourceMode: SourceMode, perspective: 'participant' | 'developer' | null = null) {
  const item = participant(email);
  expire(item);
  if (!item.assignment || item.assignment.status === 'released') throw new StudyError(409, 'RESERVATION_EXPIRED', 'The reservation expired.');
  if (!item.consented) throw new StudyError(409, 'CONSENT_REQUIRED', 'Consent is required before starting.');
  if (!hasCurrentPreStudy(item)) throw new StudyError(409, 'PRE_STUDY_REQUIRED', 'Complete the pre-study form before starting.');
  if (!item.sourceMode || item.sourceMode !== sourceMode) throw new StudyError(409, 'READINESS_REQUIRED', 'Complete preparation first.');
  if (item.attempt && ['watching', 'post_study', 'completing'].includes(item.attempt.status)) return clone(item.attempt);
  const attemptNumber = (item.attempt?.attemptNumber ?? 0) + 1;
  item.attempt = {
    id: crypto.randomUUID(), assignmentId: item.assignment.id, attemptNumber,
    controlVersion: attemptNumber, status: 'watching', sourceMode, currentVideoSequence: 0,
    leaseExpiresAt: new Date(Date.now() + getStudyConfig().connectionTimeoutSeconds * 1000).toISOString(),
  };
  item.assignment.status = 'active';
  item.assignment.stateVersion += 1;
  item.telemetry = [];
  item.devPerspective = perspective;
  if (perspective === 'developer') item.isTest = true;
  return clone(item.attempt);
}

/**
 * Same rule as study_retry_deadline() in 0003_retry_grace.sql. The demo has no per-attempt
 * policy snapshot, so it uses the current configuration. Returns whether a retry is allowed.
 */
function applyRetryGrace(item: DemoParticipant) {
  const assignment = item.assignment;
  if (!assignment) return false;
  const config = getStudyConfig();
  const invalidatedAt = now();
  const { deadline, extended } = retryDeadline(new Date(assignment.reservationExpiresAt), invalidatedAt,
    item.retryExtensions ?? 0, {
      retryGraceSeconds: config.retryGraceSeconds,
      retryGraceLimit: config.retryGraceLimit,
      reservationDurationSeconds: config.reservationDurationSeconds,
    });
  if (extended) item.retryExtensions = (item.retryExtensions ?? 0) + 1;
  const eligible = deadline.getTime() > invalidatedAt.getTime();
  assignment.reservationExpiresAt = deadline.toISOString();
  assignment.status = eligible ? 'retry_required' : 'released';
  assignment.stateVersion += 1;
  return eligible;
}

function currentAttempt(email: string, attemptId: string, controlVersion: number, requireLive = true) {
  const item = participant(email);
  const attempt = item.attempt;
  if (!attempt || attempt.id !== attemptId) throw new StudyError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found.');
  if (attempt.controlVersion !== controlVersion) throw new StudyError(409, 'STALE_CONTROL', 'This tab no longer controls the attempt.');
  if (attempt.status === 'invalid') throw new StudyError(409, 'ATTEMPT_INVALID', 'The attempt is no longer valid.');
  if (requireLive && attempt.status !== 'completed' && Date.parse(attempt.leaseExpiresAt) <= Date.now()) {
    item.telemetry = [];
    attempt.status = 'invalid';
    attempt.currentVideoSequence = 0;
    if (item.assignment) applyRetryGrace(item);
    throw new StudyError(409, 'ATTEMPT_INVALID', 'The attempt connection lease expired.');
  }
  return { item, attempt };
}

export function demoHeartbeat(email: string, attemptId: string, controlVersion: number) {
  const { attempt } = currentAttempt(email, attemptId, controlVersion);
  attempt.leaseExpiresAt = new Date(Date.now() + getStudyConfig().connectionTimeoutSeconds * 1000).toISOString();
  return clone(attempt);
}

export function demoAppendEvents(email: string, attemptId: string, controlVersion: number, events: TelemetryEvent[]) {
  const { item, attempt } = currentAttempt(email, attemptId, controlVersion);
  const combination = combinationFor(item);
  if (!combination) throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'Combination not found.');
  const nextTelemetry = item.telemetry.map(clone);
  let nextVideoSequence = attempt.currentVideoSequence;
  for (const event of events) {
    const duplicate = nextTelemetry.find((existing) => existing.eventId === event.eventId || existing.sequence === event.sequence);
    if (duplicate) {
      if (JSON.stringify(duplicate) !== JSON.stringify(event)) {
        throw new StudyError(409, 'EVENT_CONFLICT', 'An event ID or sequence was reused with different content.');
      }
      continue;
    }
    if (event.eventType === 'video_ended' && typeof event.payload.videoSequence === 'number') {
      const expected = combination.videos[nextVideoSequence];
      if (!expected || event.payload.videoSequence !== expected.sequence || event.payload.videoId !== expected.id) {
        throw new StudyError(409, 'VIEWING_ORDER_INVALID', 'Videos must finish in their assigned order.');
      }
      nextVideoSequence += 1;
    }
    nextTelemetry.push(clone(event));
  }
  item.telemetry = nextTelemetry;
  attempt.currentVideoSequence = nextVideoSequence;
  if (combination && attempt.currentVideoSequence >= combination.videos.length) attempt.status = 'post_study';
  const accepted = new Set(item.telemetry.map((event) => event.sequence));
  let acceptedThrough = 0;
  while (accepted.has(acceptedThrough + 1)) acceptedThrough += 1;
  return { acceptedThrough, attempt: clone(attempt) };
}

export function demoSavePostStudy(email: string, answers: Record<string, unknown>, submitted: boolean) {
  const item = participant(email);
  if (!item.assignment) throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'An assignment is required.');
  if (!item.attempt || item.attempt.status !== 'post_study') {
    throw new StudyError(409, 'POST_STUDY_LOCKED', 'Finish every assigned video before post-study.');
  }
  item.postStudy = clone(answers);
  return { submitted, version: 'post-v2', answers: clone(answers) };
}

export function demoInvalidate(email: string, attemptId: string, controlVersion: number, reason: string) {
  const { item, attempt } = currentAttempt(email, attemptId, controlVersion, false);
  attempt.status = 'invalid';
  attempt.currentVideoSequence = 0;
  attempt.invalidationReason = reason;
  item.telemetry = [];
  if (!item.assignment) throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'Assignment not found.');
  const eligible = applyRetryGrace(item);
  return { retryEligible: eligible, reason, assignment: clone(item.assignment), attempt: clone(attempt) };
}

/** Same contiguous-viewing rule as the database path (see viewing-coverage.ts). */
export function demoAssertViewingCoverage(email: string, attemptId: string) {
  const item = participant(email);
  const combination = combinationFor(item);
  if (!combination || item.attempt?.id !== attemptId) return;
  if (item.devPerspective === 'developer') return;
  const result = verifyViewingCoverage(
    combination.videos.map((video) => ({ videoId: video.id, sequence: video.sequence, durationSeconds: video.durationSeconds })),
    item.telemetry
      .filter((event) => event.eventType === 'playback_checkpoint' && typeof event.payload.mediaTime === 'number')
      .map((event) => ({ sequence: event.sequence, videoId: String(event.payload.videoId), mediaTime: Number(event.payload.mediaTime) })),
    getStudyConfig().maxCoverageGapSeconds ?? 5,
  );
  if (!result.ok) {
    throw new StudyError(409, 'VIEWING_COVERAGE_INCOMPLETE', `Playback coverage for video ${result.videoId} failed (${result.problem}).`);
  }
}

export function demoComplete(email: string, attemptId: string, controlVersion: number, acknowledgedSequence: number) {
  const { item, attempt } = currentAttempt(email, attemptId, controlVersion);
  if (attempt.status === 'completed' && item.assignment?.status === 'completed') {
    return { completed: true, attempt: clone(attempt), assignment: clone(item.assignment) };
  }
  const combination = combinationFor(item);
  if (attempt.status !== 'post_study' || !combination || attempt.currentVideoSequence < combination.videos.length) {
    throw new StudyError(409, 'VIEWING_INCOMPLETE', 'All videos must finish before completion.');
  }
  demoAssertViewingCoverage(email, attemptId);
  if (!item.postStudy) throw new StudyError(409, 'POST_STUDY_REQUIRED', 'Submit the post-study form first.');
  const accepted = new Set(item.telemetry.map((event) => event.sequence));
  let acceptedThrough = 0;
  while (accepted.has(acceptedThrough + 1)) acceptedThrough += 1;
  const maximumSequence = Math.max(0, ...item.telemetry.map((event) => event.sequence));
  if (!item.telemetry.some((event) => event.eventType === 'post_study_submitted')
    || acknowledgedSequence <= 0 || acknowledgedSequence !== acceptedThrough
    || acceptedThrough !== maximumSequence) {
    throw new StudyError(409, 'SYNC_PENDING', 'Required telemetry has not synchronized.');
  }
  attempt.status = 'completed';
  if (!item.assignment) throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'Assignment not found.');
  item.assignment.status = 'completed';
  item.assignment.stateVersion += 1;
  item.completed = true;
  item.completedRuns = (item.completedRuns ?? 0) + 1;
  combination.completedCount += 1;
  combination.heldCount = Math.max(0, combination.heldCount - 1);
  return { completed: true, attempt: clone(attempt), assignment: clone(item.assignment) };
}

/** The built-in demo admin, whose role comes from the demo identity rather than a grant. */
const DEMO_BUILT_IN_ADMIN = 'researcher.demo@example.com';

export function demoAdmins(actorEmail: string): AdminListEntry[] {
  const grants = state.adminGrants ?? [];
  const entries: AdminListEntry[] = [
    { email: DEMO_BUILT_IN_ADMIN, status: 'active', grantedAt: null, grantedBy: null, isSelf: actorEmail === DEMO_BUILT_IN_ADMIN },
    ...grants.filter((item) => item.email !== DEMO_BUILT_IN_ADMIN).map((item) => ({
      email: item.email, status: 'active' as const, grantedAt: item.grantedAt, grantedBy: item.grantedBy,
      isSelf: item.email === actorEmail,
    })),
  ];
  return entries.sort((left, right) => left.email.localeCompare(right.email));
}

export function demoGrantAdmin(actorEmail: string, email: string) {
  state.adminGrants ??= [];
  if (email !== DEMO_BUILT_IN_ADMIN && !state.adminGrants.some((item) => item.email === email)) {
    state.adminGrants.push({ email, grantedBy: actorEmail, grantedAt: now().toISOString() });
  }
  return demoAdmins(actorEmail);
}

export function demoRevokeAdmin(actorEmail: string, email: string) {
  const grants = state.adminGrants ?? [];
  const builtIn = email === DEMO_BUILT_IN_ADMIN;
  const rejection = adminRevokeRejection({
    actorEmail, targetEmail: email,
    targetIsAdmin: builtIn || grants.some((item) => item.email === email),
    targetHasGrant: grants.some((item) => item.email === email),
    // The built-in demo admin stands in for a Clerk-claim admin: it cannot be removed here.
    targetClerkAdmin: builtIn,
  });
  if (rejection) {
    throw new StudyError(rejection === 'ADMIN_NOT_FOUND' ? 404 : 409, rejection, 'The admin role cannot be removed.');
  }
  state.adminGrants = grants.filter((item) => item.email !== email);
  return demoAdmins(actorEmail);
}

export function demoAdminInvitations() { return clone(state.invitations); }
export function demoAdminCreateInvitation(email: string) {
  const normalized = email.trim().toLowerCase();
  let invitation = state.invitations.find((item) => item.email === normalized);
  if (!invitation) {
    invitation = { id: crypto.randomUUID(), email: normalized, status: 'pending', deliveryStatus: 'unconfigured', createdAt: now().toISOString() };
    state.invitations.unshift(invitation);
  }
  return clone(invitation);
}
function demoLinkSummary(link: DemoInvitationLink): InvitationLinkSummary {
  const { tokenHash, ...summary } = link;
  void tokenHash;
  return { ...summary, status: invitationLinkStatus(link, now()) };
}

export function demoAdminCreateInvitationLink(input: InvitationLinkInput, tokenHash: string) {
  const link: DemoInvitationLink = {
    id: crypto.randomUUID(), tokenHash, label: input.label, createdAt: now().toISOString(),
    expiresAt: input.expiresAt, maxUses: input.maxUses, useCount: 0, revokedAt: null,
  };
  state.invitationLinks.unshift(link);
  return demoLinkSummary(link);
}

export function demoAdminInvitationLinks() { return state.invitationLinks.map(demoLinkSummary); }

export function demoAdminRevokeInvitationLink(id: string) {
  const link = state.invitationLinks.find((item) => item.id === id);
  if (!link) throw new StudyError(404, 'INVITATION_LINK_NOT_FOUND', 'Invitation link not found.');
  link.revokedAt ??= now().toISOString();
  return demoLinkSummary(link);
}

/** Same rules as redeem_invitation_link in database/migrations/0002_invitation_links.sql. */
export function demoRedeemInvitationLink(email: string, tokenHash: string) {
  const link = state.invitationLinks.find((item) => item.tokenHash === tokenHash);
  if (!link) throw new StudyError(404, 'INVITATION_LINK_INVALID', 'The invitation link cannot be used.');
  const normalized = email.trim().toLowerCase();
  const existing = state.invitations.find((item) => item.email === normalized);
  if (existing) return clone(existing);
  const rejection = invitationLinkRejection(link, now());
  if (rejection) throw new StudyError(410, rejection, 'The invitation link cannot be used.');
  const invitation: DemoInvitation = {
    id: crypto.randomUUID(), email: normalized, status: 'pending', deliveryStatus: 'link',
    source: 'link', createdAt: now().toISOString(),
  };
  state.invitations.unshift(invitation);
  link.useCount += 1;
  return clone(invitation);
}

export function demoAdminCombinations() { return clone(state.combinations); }
export function demoAdminCreateCombination(input: { title: string; description?: string; targetQuota: number }) {
  const combination: Combination = {
    id: crypto.randomUUID(), title: input.title, description: input.description ?? '', version: 1,
    targetQuota: input.targetQuota, completedCount: 0, heldCount: 0, enabled: false, videos: [],
  };
  state.combinations.push(combination);
  return clone(combination);
}
export function demoAdminUpdateCombination(id: string, patch: Partial<Pick<Combination, 'title' | 'description' | 'targetQuota' | 'enabled'>>) {
  const combination = state.combinations.find((item) => item.id === id);
  if (!combination) throw new StudyError(404, 'COMBINATION_NOT_FOUND', 'Combination not found.');
  if (patch.enabled === true && combination.videos.length === 0) {
    throw new StudyError(409, 'COMBINATION_NOT_READY', 'A combination requires videos before it can be enabled.');
  }
  Object.assign(combination, patch);
  return clone(combination);
}
export function demoDriveVideos() {
  return clone({ folderId: 'demo-drive-folder', videos: DEMO_DRIVE_VIDEOS });
}

/** Same rules as `adminGenerateCounterbalancedDesign`, stored in memory with URL sources. */
export async function demoGenerateDesign(input: { fileIds: string[]; expectedParticipants: number; title: string }) {
  const planned = planCounterbalancedDesign(input.fileIds.length, input.expectedParticipants);
  if (!planned.ok) throw new StudyError(422, 'INVALID_DESIGN', `Invalid design: ${planned.error}.`);
  const videos: DesignVideo[] = [];
  for (const [index, fileId] of input.fileIds.entries()) {
    const video = DEMO_DRIVE_VIDEOS.find((item) => item.fileId === fileId);
    if (!video) throw new StudyError(422, 'INVALID_DESIGN', `Drive file ${fileId} is not in the media folder.`);
    videos.push({
      label: videoLabel(index), videoId: await stableVideoId(`gdrive:${fileId}`), name: video.name,
      title: titleFromFileName(video.name), provider: 'url', fileId, url: DEMO_VIDEO_URL,
      mimeType: video.mimeType, sizeBytes: video.sizeBytes, durationSeconds: video.durationSeconds, md5: video.md5,
    });
  }
  const designId = crypto.randomUUID();
  const combinations = buildDesignCombinations({
    designId, title: input.title, plan: planned.plan, videos, newId: () => crypto.randomUUID(),
  });
  state.mediaIntegrity ??= {};
  for (const video of videos) state.mediaIntegrity[video.videoId] = { algorithm: 'md5', md5: video.md5 };
  state.combinations.push(...combinations.map((combination): Combination => ({
    id: combination.id, title: combination.title, description: combination.description, version: 1,
    targetQuota: combination.quota, completedCount: 0, heldCount: 0, enabled: true,
    videos: combination.videos.map((video) => ({
      id: video.videoId, title: video.title, sequence: video.sequence, durationSeconds: video.durationSeconds,
      storageUrl: DEMO_VIDEO_URL, mimeType: video.mimeType, sizeBytes: video.sizeBytes,
    })),
  })));
  (state.designs ??= []).push({
    id: designId, title: input.title, videoCount: planned.plan.videoCount, groupCount: planned.plan.groupCount,
    expectedParticipants: planned.plan.expectedParticipants, quotaPerGroup: planned.plan.quotaPerGroup, videos,
  });
  return {
    designId,
    groupCount: planned.plan.groupCount,
    quotaPerGroup: planned.plan.quotaPerGroup,
    combinationIds: combinations.map((combination) => combination.id),
  };
}

export function demoAdminParticipants() {
  return [...state.participants.values()].map((item) => ({
    id: item.id, email: item.email, typedName: item.typedName ?? null, consented: item.consented, preStudySubmitted: Boolean(item.preStudy),
    status: item.completed ? 'completed' : item.attempt?.status ?? item.assignment?.status ?? '',
    assignment: item.assignment, sourceMode: item.sourceMode, invitationSource: demoInvitationSource(item.email),
    isTest: Boolean(item.isTest),
  }));
}
export function demoAdminParticipant(id: string) {
  const item = [...state.participants.values()].find((value) => value.id === id);
  if (!item) throw new StudyError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
  return clone({ ...item, combination: combinationFor(item) });
}
function demoInvitationSource(email: string) {
  return state.invitations.find((invitation) => invitation.email === email)?.source ?? 'admin';
}

export function demoAdminExport(includeTest = false) {
  const values = [...state.participants.values()].filter((item) => includeTest || !item.isTest);
  return clone({
    metadata: [{
      schemaVersion: 'student-study-export-v1',
      exportedAt: new Date().toISOString(),
      timeZone: 'UTC',
      identityMappingIncluded: false,
      invalidAttemptTelemetry: 'purged',
      testParticipantsIncluded: includeTest,
      mode: 'demo',
    }],
    participants: values.map((item) => ({ id: item.id, invitationSource: demoInvitationSource(item.email), isTest: Boolean(item.isTest) })),
    assignments: values.flatMap((item) => item.assignment ? [item.assignment] : []),
    attempts: values.flatMap((item) => item.attempt ? [item.attempt] : []),
    forms: values.flatMap((item) => [
      item.preStudy ? { participantId: item.id, formKind: 'pre_study', status: 'submitted', answers: item.preStudy } : null,
      item.postStudy ? { participantId: item.id, formKind: 'post_study', status: 'submitted', answers: item.postStudy } : null,
    ].filter(Boolean)),
    telemetry: values.flatMap((item) => item.telemetry),
    combinations: state.combinations,
    counterbalanceDesigns: state.designs ?? [],
  });
}
export function demoCleanup() {
  let changed = 0;
  for (const item of state.participants.values()) {
    const before = item.assignment?.status;
    expire(item);
    if (before !== item.assignment?.status) changed += 1;
  }
  return { processed: changed };
}

// Admin participant tools (BR-15.13–15.16), mirroring the SQL functions of migration 0008.

const CURRENT_ASSIGNMENT = ['reserved', 'active', 'retry_required'];
const LIVE_ATTEMPT = ['watching', 'post_study', 'completing'];

function participantById(id: string) {
  const item = [...state.participants.values()].find((value) => value.id === id);
  if (!item) throw new StudyError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
  return item;
}

function demoRun(item: DemoParticipant): AdminRunSummary | null {
  if (!item.assignment) return null;
  const combination = combinationFor(item);
  return {
    assignmentId: item.assignment.id, status: item.assignment.status, combinationId: item.assignment.combinationId,
    combinationTitle: combination?.title ?? '', selectorVersion: 'demo',
    assignedAt: item.assignment.assignedAt, reservationExpiresAt: item.assignment.reservationExpiresAt,
    completedAt: null, releaseReason: null, attemptCount: item.attempt ? item.attempt.attemptNumber : 0,
    lastAttemptStatus: item.attempt?.status ?? null, invalidationReason: null,
    devPerspective: item.attempt ? item.devPerspective ?? null : null,
  };
}

function attemptLive(item: DemoParticipant) {
  return Boolean(item.attempt && LIVE_ATTEMPT.includes(item.attempt.status)
    && Date.parse(item.attempt.leaseExpiresAt) > Date.now());
}

export function demoAdminParticipantLive(id: string): AdminParticipantLive {
  const item = participantById(id);
  expire(item);
  const completedRuns = item.completedRuns ?? (item.completed ? 1 : 0);
  const run = demoRun(item);
  const isCurrent = Boolean(item.assignment && CURRENT_ASSIGNMENT.includes(item.assignment.status));
  const live = isCurrent && item.attempt && LIVE_ATTEMPT.includes(item.attempt.status) ? item.attempt : null;
  const recentEvents: LiveEvent[] = live ? [...item.telemetry]
    .sort((left, right) => right.sequence - left.sequence).slice(0, 20)
    .map((event) => ({ sequence: event.sequence, eventType: event.eventType, receivedAt: event.clientWallTime, payload: clone(event.payload) }))
    : [];
  const position = latestPlayback(recentEvents);
  const video = position ? combinationFor(item)?.videos.find((value) => value.id === position.videoId) : undefined;
  return {
    participant: { id: item.id, email: item.email, name: participantDisplayName(item.email, item.typedName), isTest: Boolean(item.isTest), createdAt: null },
    consented: item.consented, completedRuns, preStudyCurrentRun: hasCurrentPreStudy(item),
    step: progressStep({
      consented: item.consented, preStudyCurrentRun: hasCurrentPreStudy(item), completedRuns,
      assignmentStatus: item.assignment?.status ?? null, attemptStatus: item.attempt?.status ?? null,
    }),
    current: isCurrent && run ? {
      assignment: { ...run, videoCount: combinationFor(item)?.videos.length ?? 0 },
      attempt: live ? {
        id: live.id, status: live.status, attemptNumber: live.attemptNumber, sourceMode: live.sourceMode,
        currentVideoSequence: live.currentVideoSequence, startedAt: null, leaseExpiresAt: live.leaseExpiresAt,
        leaseAlive: Date.parse(live.leaseExpiresAt) > Date.now(),
      } : null,
      playback: position ? { ...position, videoTitle: video?.title ?? null, videoSequence: video?.sequence ?? null } : null,
      lastEventAt: recentEvents[0]?.receivedAt ?? null,
      recentEvents,
      ...(live ? warningSummary(item.telemetry) : { warnings: 0, warningActive: false, playbackReverts: 0 }),
    } : null,
    runs: run ? [run] : [],
    serverTime: now().toISOString(),
  };
}

export function demoAdminSessions(): AdminSessionRow[] {
  const rows: AdminSessionRow[] = [];
  for (const item of state.participants.values()) {
    expire(item);
    if (!item.assignment || !CURRENT_ASSIGNMENT.includes(item.assignment.status)) continue;
    const live = attemptLive(item) ? item.attempt : null;
    const preparing = !live && ['reserved', 'retry_required'].includes(item.assignment.status);
    if (!live && !preparing) continue;
    const combination = combinationFor(item);
    const last = item.telemetry.reduce<string | null>((latest, event) => (
      !latest || event.clientWallTime > latest ? event.clientWallTime : latest), null);
    rows.push({
      participantId: item.id, email: item.email, name: participantDisplayName(item.email, item.typedName),
      isTest: Boolean(item.isTest),
      phase: live ? (live.status === 'watching' ? 'watching' : 'post_study') : 'preparing',
      combinationTitle: combination?.title ?? '', videoCount: combination?.videos.length ?? 0,
      currentVideoSequence: live ? live.currentVideoSequence : null, sourceMode: live?.sourceMode ?? null,
      startedAt: null, reservationExpiresAt: item.assignment.reservationExpiresAt,
      leaseExpiresAt: live?.leaseExpiresAt ?? null, lastEventAt: live ? last : null,
    });
  }
  return rows;
}

/** Releases the current assignment and invalidates its live attempt (admin_reset_participant_run). */
function demoReleaseRun(item: DemoParticipant) {
  if (!item.assignment) return;
  if (item.attempt && LIVE_ATTEMPT.includes(item.attempt.status)) {
    item.attempt = { ...item.attempt, status: 'invalid', currentVideoSequence: 0 };
    item.telemetry = [];
  }
  const combination = combinationFor(item);
  if (combination) combination.heldCount = Math.max(0, combination.heldCount - 1);
  item.assignment = { ...item.assignment, status: 'released', stateVersion: item.assignment.stateVersion + 1 };
}

export function demoAdminParticipantAction(id: string, input: ParticipantAction, durationSeconds: number) {
  const item = participantById(id);
  expire(item);
  const current = Boolean(item.assignment && CURRENT_ASSIGNMENT.includes(item.assignment.status));
  const refuse = (code: string) => { throw new StudyError(409, code, 'The participant action was refused.'); };
  if (input.action === 'reset') {
    if (!current) refuse('NO_CURRENT_RUN');
    demoReleaseRun(item);
  } else if (input.action === 'assign') {
    if (attemptLive(item)) refuse('ATTEMPT_ACTIVE');
    if (!hasCurrentPreStudy(item)) refuse('PRE_STUDY_REQUIRED');
    const combination = state.combinations.find((value) => value.id === input.combinationId);
    if (!combination || !combination.enabled) refuse('COMBINATION_UNAVAILABLE');
    if (!combination!.videos.length) refuse('COMBINATION_NOT_READY');
    const releasesSameSlot = current && item.assignment!.combinationId === combination!.id ? 1 : 0;
    if (combination!.completedCount + combination!.heldCount - releasesSameSlot >= combination!.targetQuota) refuse('NO_CAPACITY');
    if (current) demoReleaseRun(item);
    if (item.completed) {
      item.completed = false;
      item.postStudy = null;
      item.telemetry = [];
      item.sourceMode = null;
    }
    const assignedAt = now();
    item.assignment = {
      id: crypto.randomUUID(), combinationId: combination!.id, combinationVersion: combination!.version,
      status: 'reserved', assignedAt: assignedAt.toISOString(),
      reservationExpiresAt: new Date(assignedAt.getTime() + durationSeconds * 1000).toISOString(), stateVersion: 1,
    };
    item.attempt = null;
    item.retryExtensions = 0;
    combination!.heldCount += 1;
  } else if (input.action === 'extend') {
    if (!item.assignment || !['reserved', 'retry_required'].includes(item.assignment.status)) refuse('NO_RESERVATION');
    item.assignment = {
      ...item.assignment!,
      reservationExpiresAt: new Date(Date.parse(item.assignment!.reservationExpiresAt) + input.seconds * 1000).toISOString(),
      stateVersion: item.assignment!.stateVersion + 1,
    };
  } else {
    item.isTest = input.isTest;
  }
}

export function demoRecordAudit(actorEmail: string, action: string, targetType: string, targetId: string, metadata: Record<string, unknown>) {
  state.audit ??= [];
  state.audit.unshift({
    id: crypto.randomUUID(), action, actorEmail, targetType, targetId, metadata: clone(metadata),
    createdAt: now().toISOString(),
  });
  state.audit.splice(300);
}

export function demoAdminAudit() { return clone(state.audit ?? []); }
