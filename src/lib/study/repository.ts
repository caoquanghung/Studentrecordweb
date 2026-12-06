import 'server-only';

import { clerkClient } from '@clerk/nextjs/server';
import { getDb } from '@/lib/db';
import { clerkUserIsAdmin, type AuthContext, type SessionContext } from '@/lib/auth';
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
import { DEVELOPER_MIN_PLAYBACK_RATIO, devModeFor, devPolicyFields, getDriveApiKey, getDriveMediaFolderId, getStudyConfig } from '@/lib/study/config';
import { StudyError } from '@/lib/study/errors';
import { selectorForMode, type CombinationSnapshot } from '@/lib/study/assignment-selector';
import { verifyViewingCoverage } from '@/lib/study/viewing-coverage';
import { resolvePerspective } from '@/lib/study/dev-mode';
import { generateInvitationToken, hashInvitationToken, invitationLinkStatus } from '@/lib/study/invitation-links';
import { isMediaProvider, resolveMediaUrl } from '@/lib/study/media-source';
import { buildPackageDescriptor } from '@/lib/study/package-descriptor';
import {
  buildDesignCombinations,
  planCounterbalancedDesign,
  stableVideoId,
  titleFromFileName,
  videoLabel,
  type DesignVideo,
} from '@/lib/study/counterbalance';
import { listDriveFolderVideos } from '@/lib/study/drive';
import * as demo from '@/lib/study/demo-store';
import type {
  Assignment,
  Combination,
  InvitationLinkInput,
  InvitationLinkSummary,
  SourceMode,
  StudyAttempt,
  StudyStatus,
  StudyVideo,
  TelemetryEvent,
} from '@/types/study';

type Row = Record<string, unknown>;

function text(value: unknown) { return typeof value === 'string' ? value : ''; }
function number(value: unknown) { return typeof value === 'number' ? value : Number(value ?? 0); }
function iso(value: unknown) { return value instanceof Date ? value.toISOString() : text(value); }
function jsonObject(value: unknown) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

async function recordAdminAudit(
  context: AuthContext,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Record<string, unknown> = {},
) {
  if (context.demo) {
    demo.demoRecordAudit(context.email, action, targetType, targetId, metadata);
    return;
  }
  const sql = getDb();
  await sql`INSERT INTO admin_audit_log (actor_user_id, action, target_type, target_id, metadata)
    VALUES (${context.userId}, ${action}, ${targetType}, ${targetId}, ${JSON.stringify(metadata)}::jsonb);`;
}

function mapAssignment(row: Row): Assignment {
  return {
    id: text(row.id), combinationId: text(row.combination_id), combinationVersion: number(row.combination_version),
    status: text(row.status) as Assignment['status'], assignedAt: iso(row.assigned_at),
    reservationExpiresAt: iso(row.reservation_expires_at), stateVersion: number(row.state_version),
  };
}

function mapAttempt(row: Row): StudyAttempt {
  return {
    id: text(row.id), assignmentId: text(row.assignment_id), attemptNumber: number(row.attempt_number),
    controlVersion: number(row.control_version), status: text(row.status) as StudyAttempt['status'],
    sourceMode: text(row.source_mode) as SourceMode, currentVideoSequence: number(row.current_video_sequence),
    leaseExpiresAt: iso(row.lease_expires_at),
    invalidationReason: row.invalidation_reason ? text(row.invalidation_reason) : null,
  };
}

/**
 * The browser URL of a stored video (media package contract v2 §C), or '' when it cannot be
 * built. Rows written before migration 0004 have no media_provider and are plain URLs.
 */
function videoUrl(row: Row) {
  const provider = isMediaProvider(row.media_provider) ? row.media_provider : 'url';
  return resolveMediaUrl(
    { provider, url: text(row.storage_url) || null, fileId: text(row.media_file_id) || null },
    { driveApiKey: getDriveApiKey() },
  ) ?? '';
}

function mapVideo(row: Row): StudyVideo {
  return {
    id: text(row.video_id), title: text(row.title), sequence: number(row.sequence),
    durationSeconds: number(row.duration_seconds), storageUrl: videoUrl(row),
    mimeType: text(row.mime_type), sizeBytes: row.size_bytes == null ? undefined : number(row.size_bytes),
  };
}

/** Fails closed when a video URL cannot be built, for example a Drive video without GOOGLE_DRIVE_API_KEY. */
function requireMediaUrls(combination: Combination) {
  if (combination.videos.some((video) => !video.storageUrl)) {
    throw new StudyError(503, 'MEDIA_NOT_CONFIGURED', 'Media delivery is not configured for this combination.');
  }
}

async function dbCombination(combinationId: string, version?: number): Promise<Combination | null> {
  const sql = getDb();
  const rows = await sql`SELECT c.*, COALESCE(${version ?? null}::integer, c.current_version) AS selected_version,
      (SELECT COUNT(*) FROM assignments a WHERE a.combination_id = c.id AND a.status = 'completed') AS completed_count,
      (SELECT COUNT(*) FROM assignments a WHERE a.combination_id = c.id AND (
        (a.status IN ('reserved','retry_required') AND a.reservation_expires_at > clock_timestamp())
        OR (a.status = 'active' AND (a.reservation_expires_at > clock_timestamp() OR EXISTS (
          SELECT 1 FROM attempts t WHERE t.assignment_id = a.id
            AND t.status IN ('watching','post_study','completing') AND t.lease_expires_at > clock_timestamp()
        )))
      )) AS held_count
    FROM combinations c WHERE c.id = ${combinationId}::uuid LIMIT 1;`;
  if (!rows[0]) return null;
  const selectedVersion = number(rows[0].selected_version);
  const videos = await sql`SELECT * FROM combination_videos WHERE combination_id = ${combinationId}::uuid
    AND combination_version = ${selectedVersion} ORDER BY sequence;`;
  return {
    id: text(rows[0].id), title: text(rows[0].title), description: text(rows[0].description),
    version: selectedVersion, targetQuota: number(rows[0].target_quota), completedCount: number(rows[0].completed_count),
    heldCount: number(rows[0].held_count), enabled: Boolean(rows[0].enabled), videos: videos.map(mapVideo),
  };
}

export async function bootstrap(context: AuthContext) {
  if (context.demo) return demo.demoBootstrap(context.email, context.role);
  const sql = getDb();
  const rows = await sql`WITH user_row AS (
      INSERT INTO app_users (id, email, normalized_email, role)
      VALUES (${context.userId}, ${context.email}, ${context.email}, ${context.role})
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, normalized_email = EXCLUDED.normalized_email,
        updated_at = NOW(), role = CASE WHEN app_users.role = 'admin' THEN 'admin' ELSE EXCLUDED.role END
      RETURNING *
    ), accepted AS (
      UPDATE invitations SET status = 'accepted', accepted_by = ${context.userId}, accepted_at = COALESCE(accepted_at, NOW())
      WHERE normalized_email = ${context.email} AND status IN ('pending','accepted') RETURNING *
    ), admin_invitation AS (
      -- BR-1.5: an admin without any invitation joins through a self-issued one
      -- (source 'admin', invited_by = accepted_by = the admin). A revoked invitation still blocks.
      INSERT INTO invitations (email, normalized_email, status, invited_by, accepted_by, accepted_at, source)
      SELECT ${context.email}, ${context.email}, 'accepted', ${context.userId}, ${context.userId}, NOW(), 'admin'
      WHERE ${context.role === 'admin'}
      ON CONFLICT (normalized_email) DO NOTHING
      RETURNING *
    ), participant_row AS (
      INSERT INTO participants (user_id, invitation_id)
      SELECT ${context.userId}, id FROM (SELECT id FROM accepted UNION ALL SELECT id FROM admin_invitation) i LIMIT 1
      ON CONFLICT (user_id) DO UPDATE SET invitation_id = EXCLUDED.invitation_id
      RETURNING *
    ) SELECT * FROM participant_row;`;
  if (!rows[0] && context.role !== 'admin') {
    throw new StudyError(403, 'INVITATION_REQUIRED', 'This email has not been invited.');
  }
  return rows[0] ?? { id: null, email: context.email, role: context.role };
}

async function participantId(context: AuthContext) {
  const row = await bootstrap(context) as Row;
  if (!row.id) throw new StudyError(403, 'PARTICIPANT_REQUIRED', 'An invited participant account is required.');
  return text(row.id);
}

/** Read-only participant lookup for the session-only hot path; never creates rows. */
async function sessionParticipantId(context: SessionContext) {
  const sql = getDb();
  const rows = await sql`SELECT id FROM participants WHERE user_id = ${context.userId} LIMIT 1;`;
  if (!rows[0]) throw new StudyError(403, 'PARTICIPANT_REQUIRED', 'An invited participant account is required.');
  return text(rows[0].id);
}

async function reconcileParticipantState(pid: string) {
  const sql = getDb();
  const expiredAttempts = await sql`SELECT t.id, t.control_version FROM attempts t
    JOIN assignments a ON a.id = t.assignment_id
    WHERE a.participant_id = ${pid}::uuid
      AND t.status IN ('watching','post_study','completing')
      AND t.lease_expires_at <= clock_timestamp()
    ORDER BY t.started_at LIMIT 10;`;
  for (const attempt of expiredAttempts) {
    await sql`SELECT invalidate_study_attempt(${pid}::uuid, ${text(attempt.id)}::uuid,
      ${number(attempt.control_version)}, 'connection_timeout');`;
  }
  await sql`UPDATE assignments SET status = 'released', released_at = clock_timestamp(),
      release_reason = 'reservation_expired', state_version = state_version + 1
    WHERE participant_id = ${pid}::uuid AND status IN ('reserved','retry_required')
      AND reservation_expires_at <= clock_timestamp();`;
}

export async function getStatus(context: AuthContext): Promise<StudyStatus> {
  if (context.demo) return demo.demoStatus(context.email, context.role);
  const sql = getDb();
  const runtimeConfig = getStudyConfig();
  const policy: NonNullable<StudyStatus['policy']> = {
    heartbeatIntervalSeconds: runtimeConfig.heartbeatIntervalSeconds,
    connectionTimeoutSeconds: runtimeConfig.connectionTimeoutSeconds,
    telemetryFlushSeconds: runtimeConfig.telemetryFlushSeconds,
    playbackSampleSeconds: runtimeConfig.playbackSampleSeconds,
    maxBufferingSeconds: runtimeConfig.maxBufferingSeconds,
    maxStartupSeconds: runtimeConfig.maxStartupSeconds,
    violationGraceSeconds: runtimeConfig.violationGraceSeconds,
    networkGraceSeconds: runtimeConfig.networkGraceSeconds,
    violationWarningsPerGroup: runtimeConfig.violationWarningsPerGroup,
    readinessSampleBytes: runtimeConfig.readinessSampleBytes,
    readinessTimeoutSeconds: runtimeConfig.readinessTimeoutSeconds,
    streamBitrateMargin: runtimeConfig.streamBitrateMargin,
    minimumStreamMbps: runtimeConfig.minimumStreamMbps,
    ...devPolicyFields(runtimeConfig, context.role),
  };
  const participants = await sql`SELECT p.* FROM participants p WHERE p.user_id = ${context.userId} LIMIT 1;`;
  const participant = participants[0];
  const invitations = await sql`SELECT status FROM invitations WHERE normalized_email = ${context.email} LIMIT 1;`;
  if (!participant) {
    return {
      mode: 'configured', participantId: null, email: context.email, role: context.role,
      // An admin with no invitation at all joins on the first participant action (BR-1.5).
      invited: invitations[0]?.status === 'pending' || invitations[0]?.status === 'accepted'
        || (context.role === 'admin' && !invitations[0]),
      consented: false, preStudySubmitted: false, assignment: null, attempt: null, combination: null,
      postStudySubmitted: false, completed: false, completedRuns: 0, serverTime: new Date().toISOString(), policy,
    };
  }
  const pid = text(participant.id);
  await reconcileParticipantState(pid);
  const configRows = await sql`SELECT * FROM study_config WHERE id = 'default';`;
  const config = configRows[0];
  const consent = await sql`SELECT 1 FROM consents WHERE participant_id = ${pid}::uuid
    AND version = ${text(config.consent_version)} AND accepted LIMIT 1;`;
  const runs = await sql`SELECT COUNT(*)::integer AS completed_runs FROM assignments
    WHERE participant_id = ${pid}::uuid AND status = 'completed';`;
  const completedRuns = number(runs[0]?.completed_runs);
  // Each run has its own pre-study (BR-4.x, owner 2026-12-06): only the current run's form counts.
  const pre = await sql`SELECT 1 FROM form_responses WHERE participant_id = ${pid}::uuid
    AND form_kind = 'pre_study' AND form_version = ${text(config.pre_study_version)} AND status = 'submitted'
    AND run_index = ${completedRuns} LIMIT 1;`;
  const assignments = await sql`SELECT * FROM assignments WHERE participant_id = ${pid}::uuid
    ORDER BY assigned_at DESC LIMIT 1;`;
  const assignment = assignments[0] ? mapAssignment(assignments[0]) : null;
  const attempts = assignment ? await sql`SELECT * FROM attempts WHERE assignment_id = ${assignment.id}::uuid
    ORDER BY attempt_number DESC LIMIT 1;` : [];
  const attempt = attempts[0] ? mapAttempt(attempts[0]) : null;
  if (attempts[0] && ['watching', 'post_study', 'completing'].includes(text(attempts[0].status))) {
    const snapshot = jsonObject(attempts[0].policy_snapshot);
    if (number(snapshot.telemetryFlushSeconds) > 0) policy.telemetryFlushSeconds = number(snapshot.telemetryFlushSeconds);
    if (number(snapshot.playbackSampleSeconds) > 0) policy.playbackSampleSeconds = number(snapshot.playbackSampleSeconds);
    if (number(snapshot.maxBufferingSeconds) > 0) policy.maxBufferingSeconds = number(snapshot.maxBufferingSeconds);
    if (number(snapshot.maxStartupSeconds) > 0) policy.maxStartupSeconds = number(snapshot.maxStartupSeconds);
    // A running attempt keeps the violation policy it started with.
    if (number(snapshot.violationGraceSeconds) > 0) policy.violationGraceSeconds = number(snapshot.violationGraceSeconds);
    if (number(snapshot.networkGraceSeconds) > 0) policy.networkGraceSeconds = number(snapshot.networkGraceSeconds);
    if (snapshot.violationWarningsPerGroup !== undefined) policy.violationWarningsPerGroup = number(snapshot.violationWarningsPerGroup);
    if (number(snapshot.connectionTimeoutSeconds) > 0) policy.connectionTimeoutSeconds = number(snapshot.connectionTimeoutSeconds);
    if (snapshot.devPerspective === 'participant' || snapshot.devPerspective === 'developer') {
      policy.devPerspective = snapshot.devPerspective;
    }
  }
  const combination = assignment ? await dbCombination(assignment.combinationId, assignment.combinationVersion) : null;
  if (combination && assignment && !['completed', 'released'].includes(assignment.status)) requireMediaUrls(combination);
  const post = assignment ? await sql`SELECT 1 FROM form_responses WHERE participant_id = ${pid}::uuid
    AND form_kind = 'post_study' AND form_version = ${text(config.post_study_version)}
    AND assignment_id = ${assignment.id}::uuid AND status = 'submitted' LIMIT 1;` : [];
  return {
    mode: 'configured', participantId: pid, email: context.email, role: context.role, invited: true,
    consented: Boolean(consent[0]), preStudySubmitted: Boolean(pre[0]), assignment, attempt, combination,
    postStudySubmitted: Boolean(post[0]), completed: assignment?.status === 'completed', completedRuns,
    serverTime: new Date().toISOString(), policy,
  };
}

export async function saveConsent(context: AuthContext, input: { accepted: boolean; typedName?: string; timing?: Record<string, unknown> }) {
  if (context.demo) return demo.demoSaveConsent(context.email, input.accepted, input.typedName);
  const pid = await participantId(context);
  const sql = getDb();
  const rows = await sql`INSERT INTO consents (participant_id, version, confirmation_method, typed_name, accepted, timing)
    SELECT ${pid}::uuid, consent_version, 'typed-confirmation', ${input.typedName ?? null}, ${input.accepted},
      ${JSON.stringify(input.timing ?? {})}::jsonb
      FROM study_config WHERE id = 'default'
    ON CONFLICT (participant_id, version) DO UPDATE SET confirmation_method = EXCLUDED.confirmation_method,
      typed_name = EXCLUDED.typed_name, accepted = EXCLUDED.accepted, timing = EXCLUDED.timing, accepted_at = NOW()
    RETURNING *;`;
  return rows[0];
}

export async function savePreStudy(context: AuthContext, answers: Record<string, unknown>, timing: Record<string, unknown>) {
  if (context.demo) return demo.demoSavePreStudy(context.email, answers);
  const pid = await participantId(context);
  const sql = getDb();
  // run_index = completed runs so far: a new run gets a new pre-study row, the current run updates its own.
  const rows = await sql`INSERT INTO form_responses (participant_id, form_kind, form_version, status, answers, timing, submitted_at, run_index)
    SELECT ${pid}::uuid, 'pre_study', pre_study_version, 'submitted', ${JSON.stringify(answers)}::jsonb,
      ${JSON.stringify(timing)}::jsonb, NOW(),
      (SELECT COUNT(*)::integer FROM assignments WHERE participant_id = ${pid}::uuid AND status = 'completed')
      FROM study_config sc WHERE id = 'default'
      AND EXISTS (SELECT 1 FROM consents c WHERE c.participant_id = ${pid}::uuid
        AND c.version = sc.consent_version AND c.accepted)
    ON CONFLICT (participant_id, form_kind, form_version, run_index) WHERE form_kind = 'pre_study'
    DO UPDATE SET answers = EXCLUDED.answers, timing = EXCLUDED.timing, status = 'submitted',
      submitted_at = NOW(), updated_at = NOW() RETURNING *;`;
  if (!rows[0]) throw new StudyError(409, 'CONSENT_REQUIRED', 'Consent is required before the pre-study form.');
  return rows[0];
}

/** Bounded re-selection when a chosen candidate fills or changes before the reservation commits (spec §6.3). */
const MAX_SELECTION_ROUNDS = 10;
const RETRYABLE_RESERVATION_ERRORS = new Set(['NO_CAPACITY', 'COMBINATION_UNAVAILABLE', 'COMBINATION_NOT_READY']);

/** Enabled combinations with content and a free slot, with usage counted by server time (spec §6.3). */
async function eligibleCombinationSnapshots(): Promise<CombinationSnapshot[]> {
  const sql = getDb();
  const rows = await sql`SELECT * FROM (
      SELECT c.id, c.current_version, c.target_quota,
        (SELECT COUNT(*) FROM assignments a WHERE a.combination_id = c.id AND a.status = 'completed') AS completed_count,
        (SELECT COUNT(*) FROM assignments a WHERE a.combination_id = c.id AND (
          (a.status IN ('reserved','retry_required') AND a.reservation_expires_at > clock_timestamp())
          OR (a.status = 'active' AND (a.reservation_expires_at > clock_timestamp() OR EXISTS (
            SELECT 1 FROM attempts t WHERE t.assignment_id = a.id AND t.status IN ('watching','post_study','completing')
              AND t.lease_expires_at > clock_timestamp()
          )))
        )) AS held_count
      FROM combinations c
      WHERE c.enabled AND EXISTS (
        SELECT 1 FROM combination_videos cv
        WHERE cv.combination_id = c.id AND cv.combination_version = c.current_version
      )
    ) s WHERE s.completed_count + s.held_count < s.target_quota ORDER BY s.id;`;
  return rows.map((row) => ({
    combinationId: text(row.id), version: number(row.current_version), targetQuota: number(row.target_quota),
    completedCount: number(row.completed_count), heldCount: number(row.held_count),
  }));
}

export async function requestAssignment(context: AuthContext) {
  if (context.demo) return demo.demoAssign(context.email);
  const pid = await participantId(context);
  const config = getStudyConfig();
  const selector = selectorForMode(config.assignmentMode);
  const sql = getDb();
  // The pre-study of the current run (run_index = completed runs so far), not an earlier run's.
  const preStudy = await sql`SELECT f.id, f.answers FROM form_responses f JOIN study_config sc ON sc.id = 'default'
    WHERE f.participant_id = ${pid}::uuid AND f.form_kind = 'pre_study'
      AND f.form_version = sc.pre_study_version AND f.status = 'submitted'
      AND f.run_index = (SELECT COUNT(*)::integer FROM assignments
        WHERE participant_id = ${pid}::uuid AND status = 'completed') LIMIT 1;`;
  if (!preStudy[0]) {
    throw new StudyError(409, 'PRE_STUDY_REQUIRED', 'Complete the pre-study form before assignment.');
  }
  const preStudyResponse = jsonObject(preStudy[0].answers);
  const excluded = new Set<string>();
  for (let round = 0; round < MAX_SELECTION_ROUNDS; round += 1) {
    const snapshots = (await eligibleCombinationSnapshots()).filter((item) => !excluded.has(item.combinationId));
    const selection = selector.select({ participantId: pid, preStudyResponse, eligibleCombinationSnapshots: snapshots });
    if (selection.kind === 'no_eligible_combination') break;
    const chosen = snapshots.find((item) => item.combinationId === selection.combinationId);
    if (!chosen) {
      throw new StudyError(500, 'SELECTOR_INVALID_RESULT', 'The assignment selector returned an ineligible combination.');
    }
    const rows = await sql`SELECT reserve_study_assignment(${pid}::uuid, ${chosen.combinationId}::uuid,
      ${chosen.version}, ${selector.algorithmVersion},
      ${JSON.stringify({ ...selection.metadata, preStudyResponseId: text(preStudy[0].id) })}::jsonb,
      ${config.reservationDurationSeconds}) AS result;`;
    const result = jsonObject(rows[0]?.result);
    if (result.assignment) return mapAssignment(jsonObject(result.assignment));
    if (!RETRYABLE_RESERVATION_ERRORS.has(text(result.error))) {
      throw new StudyError(409, text(result.error) || 'ASSIGNMENT_FAILED', 'The selected combination is unavailable.');
    }
    excluded.add(chosen.combinationId);
  }
  throw new StudyError(409, 'NO_CAPACITY', 'No combination currently has an available slot.');
}

export async function getPackage(context: AuthContext) {
  if (context.demo) return demo.demoPackage(context.email);
  const status = await getStatus(context);
  if (!status.assignment || !status.combination || status.assignment.status === 'released') {
    throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'An active assignment is required.');
  }
  const sql = getDb();
  const { combinationId, combinationVersion } = status.assignment;
  const [versions, integrities] = await Promise.all([
    sql`SELECT package_id FROM combination_versions
      WHERE combination_id = ${combinationId}::uuid AND version = ${combinationVersion} LIMIT 1;`,
    sql`SELECT video_id, integrity FROM combination_videos
      WHERE combination_id = ${combinationId}::uuid AND combination_version = ${combinationVersion};`,
  ]);
  const integrityByVideo = new Map(integrities.map((row) => [text(row.video_id), row.integrity]));
  const descriptor = buildPackageDescriptor({
    participantId: status.participantId ?? '',
    packageId: text(versions[0]?.package_id),
    combinationId,
    contentVersion: combinationVersion,
    videos: status.combination.videos.map((video) => ({
      videoId: video.id, sequence: video.sequence, title: video.title, url: video.storageUrl,
      mimeType: video.mimeType, durationSeconds: video.durationSeconds, sizeBytes: video.sizeBytes,
      integrity: integrityByVideo.get(video.id),
    })),
  });
  if (!descriptor) {
    throw new StudyError(409, 'PACKAGE_UNAVAILABLE', 'This playlist has no verifiable local package; use streaming.');
  }
  return descriptor;
}

export async function saveReadiness(context: AuthContext, sourceMode: SourceMode, passed: boolean, metrics: Record<string, unknown>) {
  if (context.demo) return demo.demoReadiness(context.email, sourceMode, metrics);
  const status = await getStatus(context);
  if (!status.assignment || status.assignment.status === 'released') throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'An active assignment is required.');
  const sql = getDb();
  const config = getStudyConfig();
  if (passed && sourceMode === 'stream') {
    const measuredMbps = number(metrics.downloadMbps);
    const measuredVideos = status.combination?.videos.filter((video) => video.sizeBytes && video.durationSeconds > 0) ?? [];
    const mediaRequirement = measuredVideos.length
      ? Math.max(...measuredVideos.map((video) => (Number(video.sizeBytes) * 8) / video.durationSeconds / 1_000_000))
        * config.streamBitrateMargin
      : 0;
    const requiredMbps = Math.max(config.minimumStreamMbps, mediaRequirement);
    if (!Number.isFinite(measuredMbps) || measuredMbps < requiredMbps
      || number(metrics.sampleBytes) < 65_536
      || text(metrics.testedVideoId) !== status.combination?.videos[0]?.id
      || number(metrics.reachableVideoCount) !== (status.combination?.videos.length ?? 0)) {
      throw new StudyError(422, 'READINESS_EVIDENCE_INVALID', 'The streaming readiness evidence does not meet the configured policy.');
    }
  }
  if (passed && sourceMode === 'zip') {
    const versions = await sql`SELECT package_id FROM combination_versions
      WHERE combination_id = ${status.assignment.combinationId}::uuid
        AND version = ${status.assignment.combinationVersion} LIMIT 1;`;
    if (text(metrics.packageId) !== text(versions[0]?.package_id)
      || number(metrics.videoCount) !== (status.combination?.videos.length ?? 0)) {
      throw new StudyError(422, 'READINESS_EVIDENCE_INVALID', 'The local package readiness evidence does not match the assigned package.');
    }
  }
  const rows = await sql`INSERT INTO readiness_results (assignment_id, source_mode, combination_version, status, metrics, expires_at)
    VALUES (${status.assignment.id}::uuid, ${sourceMode}, ${status.assignment.combinationVersion},
      ${passed ? 'passed' : 'failed'}, ${JSON.stringify(metrics)}::jsonb,
      NOW() + make_interval(secs => ${config.readinessTtlSeconds})) RETURNING *;`;
  return rows[0];
}

export async function startAttempt(
  context: AuthContext,
  sourceMode: SourceMode,
  requestedPerspective: 'participant' | 'developer' | null = null,
) {
  const config = getStudyConfig();
  // Only dev-mode users choose a perspective; anyone else always runs under the real rules.
  const devAttempt = devModeFor(config, context.role);
  const perspective = resolvePerspective(devAttempt, requestedPerspective);
  if (context.demo) return demo.demoStart(context.email, sourceMode, perspective);
  const pid = await participantId(context);
  const status = await getStatus(context);
  if (!status.assignment) throw new StudyError(409, 'ASSIGNMENT_REQUIRED', 'An active assignment is required.');
  const sql = getDb();
  const policySnapshot = {
    connectionTimeoutSeconds: config.connectionTimeoutSeconds,
    telemetryFlushSeconds: config.telemetryFlushSeconds,
    playbackSampleSeconds: config.playbackSampleSeconds,
    maxBufferingSeconds: config.maxBufferingSeconds,
    maxStartupSeconds: config.maxStartupSeconds,
    violationGraceSeconds: config.violationGraceSeconds,
    networkGraceSeconds: config.networkGraceSeconds,
    violationWarningsPerGroup: config.violationWarningsPerGroup,
    maxCoverageGapSeconds: config.maxCoverageGapSeconds,
    // Read by study_retry_deadline() when this attempt is invalidated (BR-9.6).
    retryGraceSeconds: config.retryGraceSeconds,
    retryGraceLimit: config.retryGraceLimit,
    reservationDurationSeconds: config.reservationDurationSeconds,
    minimumPlaybackRatio: config.minimumPlaybackRatio,
    // Marks attempts made in developer debug mode so they can be told apart later.
    ...(devAttempt ? { devMode: true, devPerspective: perspective } : {}),
    // Developer perspective: complete_study_attempt reads this ratio, and coverage is skipped.
    ...(perspective === 'developer' ? { minimumPlaybackRatio: DEVELOPER_MIN_PLAYBACK_RATIO } : {}),
  };
  const rows = await sql`SELECT start_study_attempt(${pid}::uuid, ${status.assignment.id}::uuid,
    ${sourceMode}, ${config.connectionTimeoutSeconds}, ${JSON.stringify(policySnapshot)}::jsonb) AS result;`;
  const result = jsonObject(rows[0]?.result);
  if (result.error) throw new StudyError(409, text(result.error), 'The study attempt could not be started.');
  if (perspective === 'developer') {
    // Developer runs are test data by definition: exports leave them out (plan Q2).
    const marked = await sql`UPDATE participants SET is_test = TRUE WHERE id = ${pid}::uuid AND NOT is_test RETURNING id;`;
    if (marked[0] && context.role === 'admin') {
      await recordAdminAudit(context, 'participant.mark-test', 'participant', pid, { isTest: true, automatic: 'developer-perspective' });
    }
  }
  return mapAttempt(jsonObject(result.attempt));
}

export async function heartbeat(context: SessionContext, attemptId: string, controlVersion: number) {
  if (context.demo) return demo.demoHeartbeat(context.email, attemptId, controlVersion);
  const pid = await sessionParticipantId(context);
  const sql = getDb();
  const rows = await sql`UPDATE attempts t SET lease_expires_at = clock_timestamp()
      + make_interval(secs => COALESCE(NULLIF(t.policy_snapshot->>'connectionTimeoutSeconds', '')::integer,
        ${getStudyConfig().connectionTimeoutSeconds}))
    FROM assignments a WHERE t.id = ${attemptId}::uuid AND t.assignment_id = a.id
      AND a.participant_id = ${pid}::uuid AND t.control_version = ${controlVersion}
      AND t.status IN ('watching','post_study','completing') AND t.lease_expires_at > clock_timestamp()
    RETURNING t.*;`;
  if (!rows[0]) throw new StudyError(409, 'ATTEMPT_INVALID', 'The attempt expired or this tab no longer controls it.');
  return mapAttempt(rows[0]);
}

export async function appendEvents(context: SessionContext, attemptId: string, controlVersion: number, events: TelemetryEvent[]) {
  if (context.demo) return demo.demoAppendEvents(context.email, attemptId, controlVersion, events);
  const pid = await sessionParticipantId(context);
  const sql = getDb();
  const rows = await sql`WITH locked AS MATERIALIZED (
      SELECT t.id, t.assignment_id FROM attempts t JOIN assignments a ON a.id = t.assignment_id
      WHERE t.id = ${attemptId}::uuid AND a.participant_id = ${pid}::uuid
        AND t.control_version = ${controlVersion} AND t.status IN ('watching','post_study','completing')
        AND t.lease_expires_at > clock_timestamp() FOR UPDATE OF t
    ), event_rows AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(events)}::jsonb)
        AS e("eventId" UUID, sequence BIGINT, "eventType" TEXT, "clientWallTime" TIMESTAMPTZ,
          "clientMonotonicMs" NUMERIC, payload JSONB)
    ), conflicts AS (
      SELECT COUNT(*)::integer AS count
      FROM telemetry_events existing
      CROSS JOIN locked
      CROSS JOIN event_rows incoming
      WHERE (existing.id = incoming."eventId"
          OR (existing.attempt_id = locked.id AND existing.sequence = incoming.sequence))
        AND (existing.attempt_id <> locked.id
        OR existing.id <> incoming."eventId"
        OR existing.sequence <> incoming.sequence
        OR existing.event_type IS DISTINCT FROM incoming."eventType"
        OR existing.client_wall_time IS DISTINCT FROM incoming."clientWallTime"
        OR existing.client_monotonic_ms IS DISTINCT FROM incoming."clientMonotonicMs"
        OR existing.payload IS DISTINCT FROM incoming.payload)
    ), inserted AS (
      INSERT INTO telemetry_events (id, attempt_id, sequence, event_type, client_wall_time, client_monotonic_ms, payload)
      SELECT e."eventId", locked.id, e.sequence, e."eventType", e."clientWallTime", e."clientMonotonicMs", e.payload
      FROM locked CROSS JOIN event_rows e
      WHERE (SELECT count FROM conflicts) = 0
      ON CONFLICT DO NOTHING RETURNING sequence, event_type, payload
    ), all_events AS MATERIALIZED (
      SELECT e.sequence, e.event_type, e.payload
      FROM telemetry_events e CROSS JOIN locked WHERE e.attempt_id = locked.id
      UNION ALL
      SELECT sequence, event_type, payload FROM inserted
    ), bounds AS (
      SELECT COALESCE(MAX(sequence), 0)::bigint AS max_sequence FROM all_events
    ), watermark AS (
      SELECT CASE WHEN bounds.max_sequence = 0 THEN 0 ELSE COALESCE((
        SELECT missing - 1 FROM generate_series(1, bounds.max_sequence) AS missing
        WHERE NOT EXISTS (SELECT 1 FROM all_events e WHERE e.sequence = missing)
        ORDER BY missing LIMIT 1
      ), bounds.max_sequence) END::bigint AS accepted_through FROM bounds
    ), expected AS MATERIALIZED (
      SELECT cv.video_id, cv.sequence FROM combination_videos cv
      JOIN assignments a ON a.combination_id = cv.combination_id
        AND a.combination_version = cv.combination_version
      CROSS JOIN locked WHERE a.id = locked.assignment_id
    ), proof AS (
      SELECT
        (SELECT COUNT(*)::integer FROM expected) AS required,
        COALESCE((SELECT MIN(expected.sequence) FROM expected WHERE NOT EXISTS (
          SELECT 1 FROM all_events e WHERE e.event_type = 'video_ended'
            AND e.payload->>'videoId' = expected.video_id::text
            AND (e.payload->>'videoSequence')::integer = expected.sequence
        )), (SELECT COUNT(*)::integer FROM expected)) AS video_sequence,
        EXISTS (SELECT 1 FROM all_events e WHERE e.event_type = 'video_ended'
            AND NOT EXISTS (SELECT 1 FROM expected
              WHERE expected.video_id::text = e.payload->>'videoId'
                AND expected.sequence = (e.payload->>'videoSequence')::integer)) AS unexpected,
        EXISTS (SELECT 1 FROM expected earlier CROSS JOIN expected later
          JOIN all_events later_event ON later_event.event_type = 'video_ended'
            AND later_event.payload->>'videoId' = later.video_id::text
            AND (later_event.payload->>'videoSequence')::integer = later.sequence
          JOIN all_events earlier_event ON earlier_event.event_type = 'video_ended'
            AND earlier_event.payload->>'videoId' = earlier.video_id::text
            AND (earlier_event.payload->>'videoSequence')::integer = earlier.sequence
          WHERE earlier.sequence < later.sequence
            AND earlier_event.sequence >= later_event.sequence) AS out_of_order
    ), updated AS (
      UPDATE attempts t SET
        last_accepted_sequence = GREATEST(t.last_accepted_sequence, watermark.accepted_through),
        current_video_sequence = GREATEST(t.current_video_sequence, proof.video_sequence),
        status = CASE WHEN proof.required > 0 AND proof.video_sequence = proof.required
          AND NOT proof.unexpected AND NOT proof.out_of_order THEN 'post_study' ELSE t.status END
      FROM locked, watermark, proof WHERE t.id = locked.id RETURNING t.*
    ) SELECT updated.*, conflicts.count AS conflict_count FROM updated CROSS JOIN conflicts;`;
  if (!rows[0]) throw new StudyError(409, 'ATTEMPT_INVALID', 'The attempt is no longer accepting telemetry.');
  if (number(rows[0].conflict_count) > 0) {
    throw new StudyError(409, 'EVENT_CONFLICT', 'An event ID or sequence was reused with different content.');
  }
  return { acceptedThrough: number(rows[0].last_accepted_sequence), attempt: mapAttempt(rows[0]) };
}

export async function savePostStudy(context: AuthContext, attemptId: string, controlVersion: number, answers: Record<string, unknown>, timing: Record<string, unknown>, submitted: boolean) {
  if (context.demo) return demo.demoSavePostStudy(context.email, answers, submitted);
  const pid = await participantId(context);
  const sql = getDb();
  const rows = await sql`INSERT INTO form_responses (
      participant_id, form_kind, form_version, assignment_id, attempt_id, status, answers, timing, submitted_at, run_index
    ) SELECT ${pid}::uuid, 'post_study', sc.post_study_version, a.id, t.id,
      ${submitted ? 'submitted' : 'draft'}, ${JSON.stringify(answers)}::jsonb,
      ${JSON.stringify(timing)}::jsonb, ${submitted ? new Date().toISOString() : null}::timestamptz,
      (SELECT COUNT(*)::integer FROM assignments x WHERE x.participant_id = ${pid}::uuid AND x.status = 'completed')
      FROM study_config sc JOIN attempts t ON t.id = ${attemptId}::uuid
      JOIN assignments a ON a.id = t.assignment_id
      WHERE sc.id = 'default' AND a.participant_id = ${pid}::uuid
        AND t.control_version = ${controlVersion} AND t.status = 'post_study'
        AND t.lease_expires_at > clock_timestamp()
    ON CONFLICT (participant_id, form_kind, form_version, assignment_id) WHERE form_kind = 'post_study'
    DO UPDATE SET attempt_id = EXCLUDED.attempt_id, answers = EXCLUDED.answers, timing = EXCLUDED.timing,
      status = EXCLUDED.status, submitted_at = EXCLUDED.submitted_at, updated_at = NOW() RETURNING *;`;
  if (!rows[0]) throw new StudyError(409, 'POST_STUDY_LOCKED', 'Post-study is not available for this attempt.');
  return rows[0];
}

/**
 * Rejects post-study and completion unless playback checkpoints show contiguous viewing of
 * every assigned video (spec §10.3). Scoped to the participant's own attempt; an unknown
 * attempt is left to the lifecycle functions, which report it with their own error.
 */
async function assertViewingCoverage(pid: string, attemptId: string) {
  const sql = getDb();
  const attempts = await sql`SELECT t.assignment_id, t.policy_snapshot FROM attempts t
    JOIN assignments a ON a.id = t.assignment_id
    WHERE t.id = ${attemptId}::uuid AND a.participant_id = ${pid}::uuid LIMIT 1;`;
  if (!attempts[0]) return;
  const [videos, checkpoints] = await Promise.all([
    sql`SELECT cv.video_id, cv.sequence, cv.duration_seconds FROM combination_videos cv
      JOIN assignments a ON a.combination_id = cv.combination_id AND a.combination_version = cv.combination_version
      WHERE a.id = ${text(attempts[0].assignment_id)}::uuid ORDER BY cv.sequence;`,
    sql`SELECT sequence, payload->>'videoId' AS video_id, (payload->>'mediaTime')::float8 AS media_time
      FROM telemetry_events WHERE attempt_id = ${attemptId}::uuid AND event_type = 'playback_checkpoint'
        AND jsonb_typeof(payload->'mediaTime') = 'number' ORDER BY sequence;`,
  ]);
  const snapshot = jsonObject(attempts[0].policy_snapshot);
  // Developer-perspective attempts skip coverage (BR-11.2 exception); the snapshot fixes it at Start.
  if (snapshot.devPerspective === 'developer') return;
  const snapshotGap = number(snapshot.maxCoverageGapSeconds);
  const result = verifyViewingCoverage(
    videos.map((row) => ({ videoId: text(row.video_id), sequence: number(row.sequence), durationSeconds: number(row.duration_seconds) })),
    checkpoints.map((row) => ({ sequence: number(row.sequence), videoId: text(row.video_id), mediaTime: number(row.media_time) })),
    snapshotGap > 0 ? snapshotGap : getStudyConfig().maxCoverageGapSeconds,
  );
  if (!result.ok) {
    throw new StudyError(409, 'VIEWING_COVERAGE_INCOMPLETE',
      `Playback coverage for video ${result.videoId} failed (${result.problem} at ${result.mediaTime.toFixed(1)} s).`);
  }
}

/** Confirms the server opened post-study for this attempt and that viewing coverage is complete. */
export async function confirmViewingComplete(context: AuthContext, attemptId: string, controlVersion: number) {
  const status = await getStatus(context);
  if (status.attempt?.id !== attemptId || status.attempt.controlVersion !== controlVersion
    || status.attempt.status !== 'post_study') {
    throw new StudyError(409, 'VIEWING_INCOMPLETE', 'All assigned videos must finish before post-study.');
  }
  if (context.demo) demo.demoAssertViewingCoverage(context.email, attemptId);
  else await assertViewingCoverage(status.participantId ?? '', attemptId);
  return status;
}

export async function invalidateAttempt(context: AuthContext, attemptId: string, controlVersion: number, reason: string) {
  if (context.demo) return demo.demoInvalidate(context.email, attemptId, controlVersion, reason);
  const pid = await participantId(context);
  const sql = getDb();
  const rows = await sql`SELECT invalidate_study_attempt(${pid}::uuid, ${attemptId}::uuid,
    ${controlVersion}, ${reason}) AS result;`;
  const result = jsonObject(rows[0]?.result);
  if (result.error) throw new StudyError(409, text(result.error), 'The attempt could not be invalidated.');
  return result;
}

export async function completeAttempt(context: AuthContext, attemptId: string, controlVersion: number, acknowledgedSequence: number) {
  if (context.demo) return demo.demoComplete(context.email, attemptId, controlVersion, acknowledgedSequence);
  const pid = await participantId(context);
  await assertViewingCoverage(pid, attemptId);
  const sql = getDb();
  const rows = await sql`SELECT complete_study_attempt(${pid}::uuid, ${attemptId}::uuid,
    ${controlVersion}, ${acknowledgedSequence}) AS result;`;
  const result = jsonObject(rows[0]?.result);
  if (result.error) throw new StudyError(409, text(result.error), 'The study could not be completed.');
  return result;
}

/**
 * Joins the study through a shareable link (BR-2.6). The signed-in user's verified email
 * receives an invitation through `redeem_invitation_link`, which enforces revocation,
 * expiry and the use limit under a row lock; the existing bootstrap then creates the pID.
 */
export async function redeemInvitationLink(context: AuthContext, token: string) {
  const tokenHash = await hashInvitationToken(token);
  if (context.demo) {
    demo.demoRedeemInvitationLink(context.email, tokenHash);
    demo.demoBootstrap(context.email);
    return;
  }
  const sql = getDb();
  const rows = await sql`SELECT redeem_invitation_link(${tokenHash}, ${context.email}) AS result;`;
  const result = jsonObject(rows[0]?.result);
  if (result.error) {
    const code = text(result.error);
    throw new StudyError(code === 'INVITATION_LINK_INVALID' ? 404 : 410, code, 'The invitation link cannot be used.');
  }
  await bootstrap(context);
}

function mapInvitationLink(row: Row): InvitationLinkSummary {
  const link = {
    id: text(row.id),
    label: text(row.label),
    createdAt: iso(row.created_at),
    expiresAt: row.expires_at ? iso(row.expires_at) : null,
    maxUses: row.max_uses == null ? null : number(row.max_uses),
    useCount: number(row.use_count),
    revokedAt: row.revoked_at ? iso(row.revoked_at) : null,
  };
  return { ...link, status: invitationLinkStatus(link, new Date()) };
}

/** Creates a link and returns its token once; only the token hash is stored. */
export async function adminCreateInvitationLink(context: AuthContext, input: InvitationLinkInput) {
  const token = generateInvitationToken();
  const tokenHash = await hashInvitationToken(token);
  if (context.demo) return { link: demo.demoAdminCreateInvitationLink(input, tokenHash), token };
  const sql = getDb();
  const rows = await sql`INSERT INTO invitation_links (token_hash, label, created_by, expires_at, max_uses)
    VALUES (${tokenHash}, ${input.label}, ${context.userId}, ${input.expiresAt}::timestamptz, ${input.maxUses})
    RETURNING *;`;
  const link = mapInvitationLink(rows[0]);
  await recordAdminAudit(context, 'invitation_link.created', 'invitation_link', link.id, {
    label: input.label, expiresAt: input.expiresAt, maxUses: input.maxUses,
  });
  return { link, token };
}

export async function adminInvitationLinks(context: AuthContext): Promise<InvitationLinkSummary[]> {
  if (context.demo) return demo.demoAdminInvitationLinks();
  const sql = getDb();
  const rows = await sql`SELECT * FROM invitation_links ORDER BY created_at DESC LIMIT 200;`;
  return rows.map(mapInvitationLink);
}

export async function adminRevokeInvitationLink(context: AuthContext, id: string) {
  if (context.demo) return demo.demoAdminRevokeInvitationLink(id);
  const sql = getDb();
  const rows = await sql`UPDATE invitation_links SET revoked_at = COALESCE(revoked_at, NOW())
    WHERE id = ${id}::uuid RETURNING *;`;
  if (!rows[0]) throw new StudyError(404, 'INVITATION_LINK_NOT_FOUND', 'Invitation link not found.');
  await recordAdminAudit(context, 'invitation_link.revoked', 'invitation_link', id);
  return mapInvitationLink(rows[0]);
}

/** Admins (database role) and granted emails not yet promoted (BR-1.10). */
export async function adminAdmins(context: AuthContext): Promise<AdminListEntry[]> {
  if (context.demo) return demo.demoAdmins(context.email);
  const sql = getDb();
  const rows = await sql`SELECT COALESCE(u.normalized_email, g.normalized_email) AS email,
      COALESCE(u.role = 'admin', FALSE) AS is_admin, g.granted_at, gu.normalized_email AS granted_by
    FROM app_users u FULL OUTER JOIN admin_grants g ON g.normalized_email = u.normalized_email
    LEFT JOIN app_users gu ON gu.id = g.granted_by
    WHERE u.role = 'admin' OR g.normalized_email IS NOT NULL
    ORDER BY 1 LIMIT 500;`;
  return rows.map((row) => ({
    email: text(row.email),
    status: row.is_admin ? 'active' : 'pending',
    grantedAt: row.granted_at ? iso(row.granted_at) : null,
    grantedBy: row.granted_by ? text(row.granted_by) : null,
    isSelf: text(row.email) === context.email,
  }));
}

/** Grants the admin role to an email; an existing account is promoted at once (BR-1.10). */
export async function adminGrantAdmin(context: AuthContext, email: string) {
  if (context.demo) return demo.demoGrantAdmin(context.email, email);
  const sql = getDb();
  const rows = await sql`WITH grant_row AS (
      INSERT INTO admin_grants (normalized_email, granted_by) VALUES (${email}, ${context.userId})
      ON CONFLICT (normalized_email) DO NOTHING RETURNING 1
    ), promoted AS (
      UPDATE app_users SET role = 'admin', updated_at = NOW()
      WHERE normalized_email = ${email} AND role <> 'admin' RETURNING 1
    ) SELECT (SELECT COUNT(*) FROM grant_row)::integer AS granted, (SELECT COUNT(*) FROM promoted)::integer AS promoted;`;
  await recordAdminAudit(context, 'admin.granted', 'admin', email, {
    newGrant: number(rows[0]?.granted) > 0,
    promotedExistingAccount: number(rows[0]?.promoted) > 0,
  });
  return adminAdmins(context);
}

/** Removes the admin role from an email: deletes its grant and demotes the account (BR-1.10). */
export async function adminRevokeAdmin(context: AuthContext, email: string) {
  if (context.demo) return demo.demoRevokeAdmin(context.email, email);
  const sql = getDb();
  const targets = await sql`SELECT u.id, COALESCE(u.role = 'admin', FALSE) AS is_admin,
      EXISTS (SELECT 1 FROM admin_grants g WHERE g.normalized_email = ${email}) AS has_grant
    FROM (SELECT 1) one LEFT JOIN app_users u ON u.normalized_email = ${email};`;
  const target = targets[0];
  const userId = target?.id ? text(target.id) : null;
  const targetIsAdmin = Boolean(target?.is_admin);
  // A deleted Clerk user cannot hold the claim; any other Clerk failure surfaces as an error.
  const targetClerkAdmin = userId && targetIsAdmin
    ? await clerkUserIsAdmin(userId).catch((cause) => {
      if ((cause as { status?: number })?.status === 404) return false;
      throw cause;
    })
    : false;
  const rejection = adminRevokeRejection({
    actorEmail: context.email, targetEmail: email, targetIsAdmin,
    targetHasGrant: Boolean(target?.has_grant), targetClerkAdmin,
  });
  if (rejection) {
    throw new StudyError(rejection === 'ADMIN_NOT_FOUND' ? 404 : 409, rejection, 'The admin role cannot be removed.');
  }
  await sql`WITH removed AS (DELETE FROM admin_grants WHERE normalized_email = ${email} RETURNING 1)
    UPDATE app_users SET role = 'student', updated_at = NOW() WHERE normalized_email = ${email} AND role = 'admin';`;
  await recordAdminAudit(context, 'admin.revoked', 'admin', email);
  return adminAdmins(context);
}

export async function adminInvitations(context: AuthContext) {
  if (context.demo) return demo.demoAdminInvitations();
  const sql = getDb();
  return sql`SELECT * FROM invitations ORDER BY created_at DESC LIMIT 500;`;
}

export async function adminCreateInvitation(context: AuthContext, email: string) {
  if (context.demo) return demo.demoAdminCreateInvitation(email);
  const normalized = email.trim().toLowerCase();
  const sql = getDb();
  const rows = await sql`INSERT INTO invitations (email, normalized_email, invited_by, delivery_status)
    VALUES (${email.trim()}, ${normalized}, ${context.userId}, 'unconfigured')
    ON CONFLICT (normalized_email) DO UPDATE SET email = EXCLUDED.email,
      status = CASE WHEN invitations.status IN ('revoked','send_failed') THEN 'pending' ELSE invitations.status END,
      revoked_at = NULL RETURNING *;`;
  const row = rows[0];
  if (row?.delivery_status === 'sent' && row?.status !== 'send_failed') return row;
  let outcome: Row;
  let auditAction: string;
  try {
    const client = await clerkClient();
    const invitation = await client.invitations.createInvitation({
      emailAddress: normalized,
      ignoreExisting: true,
      notify: true,
      redirectUrl: process.env.NEXT_PUBLIC_APP_URL
        ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')}/sign-in`
        : '/sign-in',
      publicMetadata: { role: 'student' },
    });
    const delivered = await sql`UPDATE invitations SET delivery_status = 'sent',
      delivery_reference = ${invitation.id}, status = 'pending'
      WHERE id = ${text(row.id)}::uuid RETURNING *;`;
    outcome = delivered[0];
    auditAction = 'invitation.sent';
  } catch {
    const failed = await sql`UPDATE invitations SET delivery_status = 'failed', status = 'send_failed'
      WHERE id = ${text(row.id)}::uuid RETURNING *;`;
    outcome = failed[0];
    auditAction = 'invitation.delivery_failed';
  }
  await recordAdminAudit(context, auditAction, 'invitation', text(row.id), {
    deliveryStatus: text(outcome.delivery_status),
  });
  return outcome;
}

export async function adminCombinations(context: AuthContext) {
  if (context.demo) return demo.demoAdminCombinations();
  const sql = getDb();
  const rows = await sql`SELECT id FROM combinations ORDER BY created_at;`;
  return Promise.all(rows.map((row) => dbCombination(text(row.id))));
}

export async function adminCreateCombination(context: AuthContext, input: { title: string; description?: string; targetQuota: number }) {
  if (context.demo) return demo.demoAdminCreateCombination(input);
  const sql = getDb();
  const rows = await sql`WITH combination AS (
      INSERT INTO combinations (title, description, target_quota, enabled) VALUES (${input.title}, ${input.description ?? ''}, ${input.targetQuota}, FALSE) RETURNING *
    ), version AS (
      INSERT INTO combination_versions (combination_id, version, package_id, manifest, total_duration_seconds)
      SELECT id, 1, 'placeholder-' || id::text, jsonb_build_object('schemaVersion', 1, 'videos', '[]'::jsonb), 0 FROM combination
    ) SELECT * FROM combination;`;
  await recordAdminAudit(context, 'combination.created', 'combination', text(rows[0].id), {
    targetQuota: input.targetQuota,
    enabled: false,
  });
  return dbCombination(text(rows[0].id));
}

export async function adminUpdateCombination(context: AuthContext, id: string, patch: { title?: string; description?: string; targetQuota?: number; enabled?: boolean }) {
  if (context.demo) return demo.demoAdminUpdateCombination(id, patch);
  const sql = getDb();
  const current = await dbCombination(id);
  if (!current) throw new StudyError(404, 'COMBINATION_NOT_FOUND', 'Combination not found.');
  if (patch.enabled === true && current.videos.length === 0) {
    throw new StudyError(409, 'COMBINATION_NOT_READY', 'Add a validated content version with at least one video before enabling this combination.');
  }
  if (patch.enabled === true) requireMediaUrls(current);
  const target = patch.targetQuota ?? current.targetQuota;
  const rows = await sql`UPDATE combinations SET title = ${patch.title ?? current.title},
      description = ${patch.description ?? current.description}, target_quota = ${target},
      enabled = ${patch.enabled ?? current.enabled}, updated_at = NOW()
    WHERE id = ${id}::uuid AND ${target} >= (
      SELECT COUNT(*) FROM assignments WHERE combination_id = ${id}::uuid
        AND (status = 'completed' OR (status IN ('reserved','retry_required') AND reservation_expires_at > clock_timestamp())
          OR status = 'active')
    ) RETURNING id;`;
  if (!rows[0]) throw new StudyError(409, 'QUOTA_BELOW_CURRENT_USAGE', 'Quota cannot be lower than completed and held slots.');
  await recordAdminAudit(context, 'combination.updated', 'combination', id, {
    changedFields: Object.keys(patch).sort(),
  });
  return dbCombination(id);
}

function requireDriveConfig() {
  const apiKey = getDriveApiKey();
  const folderId = getDriveMediaFolderId();
  if (!apiKey || !folderId) {
    throw new StudyError(503, 'DRIVE_NOT_CONFIGURED', 'GOOGLE_DRIVE_API_KEY and GOOGLE_DRIVE_MEDIA_FOLDER_ID are required.');
  }
  return { apiKey, folderId };
}

/** Videos in the Drive media folder, for the design generator (BR-15.8). Metadata only. */
export async function adminDriveVideos(context: AuthContext, origin: string) {
  if (context.demo) return demo.demoDriveVideos();
  const { apiKey, folderId } = requireDriveConfig();
  return { folderId, videos: await listDriveFolderVideos(folderId, apiKey, origin) };
}

/**
 * Creates a full counterbalanced design (BR-15.9–15.11): k! enabled combinations, one per
 * ordering of the picked videos, each with quota ⌈M / k!⌉, in one transaction. Other
 * combinations are left as they are; the admin disables them manually (owner 2026-12-02).
 */
export async function adminGenerateCounterbalancedDesign(
  context: AuthContext,
  input: { fileIds: string[]; expectedParticipants: number; title: string },
  origin: string,
) {
  if (context.demo) return demo.demoGenerateDesign(input);
  const planned = planCounterbalancedDesign(input.fileIds.length, input.expectedParticipants);
  if (!planned.ok) throw new StudyError(422, 'INVALID_DESIGN', `Invalid design: ${planned.error}.`);
  const { apiKey, folderId } = requireDriveConfig();
  // Selected videos must still be in the media folder; their metadata comes from that listing.
  const folder = new Map((await listDriveFolderVideos(folderId, apiKey, origin)).map((video) => [video.fileId, video]));
  const videos: DesignVideo[] = [];
  for (const [index, fileId] of input.fileIds.entries()) {
    const video = folder.get(fileId);
    if (!video) throw new StudyError(422, 'INVALID_DESIGN', `Drive file ${fileId} is not in the media folder.`);
    if (!video.ready || video.sizeBytes == null || !video.md5 || video.durationSeconds == null) {
      throw new StudyError(409, 'DRIVE_VIDEO_NOT_READY', `Drive has not finished processing ${video.name}.`);
    }
    videos.push({
      label: videoLabel(index),
      videoId: await stableVideoId(`gdrive:${fileId}`),
      name: video.name,
      title: titleFromFileName(video.name),
      provider: 'gdrive',
      fileId,
      url: null,
      mimeType: video.mimeType.split(';')[0].trim().toLowerCase(),
      sizeBytes: video.sizeBytes,
      durationSeconds: video.durationSeconds,
      md5: video.md5,
    });
  }
  const designId = crypto.randomUUID();
  const combinations = buildDesignCombinations({
    designId, title: input.title, plan: planned.plan, videos, newId: () => crypto.randomUUID(),
  });
  const videoRows = combinations.flatMap((combination) => combination.videos.map((video) => ({
    combinationId: combination.id, videoId: video.videoId, sequence: video.sequence, title: video.title,
    fileId: video.fileId, mimeType: video.mimeType, durationSeconds: video.durationSeconds,
    sizeBytes: video.sizeBytes, integrity: { algorithm: 'md5', md5: video.md5 },
  })));
  const sql = getDb();
  await sql.transaction([
    sql`INSERT INTO counterbalance_designs (
        id, title, video_count, group_count, expected_participants, quota_per_group, videos, created_by
      ) VALUES (${designId}::uuid, ${input.title}, ${planned.plan.videoCount}, ${planned.plan.groupCount},
        ${planned.plan.expectedParticipants}, ${planned.plan.quotaPerGroup}, ${JSON.stringify(videos)}::jsonb,
        ${context.userId});`,
    sql`INSERT INTO combinations (
        id, title, description, enabled, target_quota, current_version, design_id, design_group, design_order
      ) SELECT e.id, e.title, e.description, TRUE, e.quota, 1, ${designId}::uuid, e."group", e.labels
      FROM jsonb_to_recordset(${JSON.stringify(combinations.map((combination) => ({
        id: combination.id, title: combination.title, description: combination.description,
        quota: combination.quota, group: combination.group, labels: combination.labels,
      })))}::jsonb) AS e(id UUID, title TEXT, description TEXT, quota INTEGER, "group" INTEGER, labels JSONB);`,
    sql`INSERT INTO combination_versions (combination_id, version, package_id, manifest, total_duration_seconds)
      SELECT e.id, 1, e."packageId", e.manifest, e."totalDurationSeconds"
      FROM jsonb_to_recordset(${JSON.stringify(combinations.map((combination) => ({
        id: combination.id, packageId: combination.packageId, manifest: combination.manifest,
        totalDurationSeconds: combination.totalDurationSeconds,
      })))}::jsonb) AS e(id UUID, "packageId" TEXT, manifest JSONB, "totalDurationSeconds" NUMERIC);`,
    sql`INSERT INTO combination_videos (
        combination_id, combination_version, video_id, sequence, title, media_provider, media_file_id,
        storage_url, mime_type, duration_seconds, size_bytes, integrity
      ) SELECT e."combinationId", 1, e."videoId", e.sequence, e.title, 'gdrive', e."fileId",
        NULL, e."mimeType", e."durationSeconds", e."sizeBytes", e.integrity
      FROM jsonb_to_recordset(${JSON.stringify(videoRows)}::jsonb) AS e(
        "combinationId" UUID, "videoId" UUID, sequence INTEGER, title TEXT, "fileId" TEXT,
        "mimeType" TEXT, "durationSeconds" NUMERIC, "sizeBytes" BIGINT, integrity JSONB
      );`,
  ]);
  await recordAdminAudit(context, 'combination.design_generated', 'counterbalance_design', designId, {
    videoCount: planned.plan.videoCount,
    groupCount: planned.plan.groupCount,
    quotaPerGroup: planned.plan.quotaPerGroup,
    expectedParticipants: planned.plan.expectedParticipants,
  });
  return {
    designId,
    groupCount: planned.plan.groupCount,
    quotaPerGroup: planned.plan.quotaPerGroup,
    combinationIds: combinations.map((combination) => combination.id),
  };
}

export async function adminParticipants(context: AuthContext) {
  if (context.demo) return demo.demoAdminParticipants();
  const sql = getDb();
  return sql`SELECT p.id, u.email, i.source AS invitation_source, p.is_test,
      (SELECT c.typed_name FROM consents c WHERE c.participant_id = p.id AND c.accepted
        ORDER BY c.accepted_at DESC NULLS LAST LIMIT 1) AS typed_name,
      EXISTS (SELECT 1 FROM consents c WHERE c.participant_id = p.id AND c.accepted) AS consented,
      EXISTS (SELECT 1 FROM form_responses f WHERE f.participant_id = p.id AND f.form_kind = 'pre_study' AND f.status = 'submitted') AS pre_study_submitted,
      a.id AS assignment_id, a.status, a.combination_id, a.reservation_expires_at,
      c.title AS combination_title, t.status AS attempt_status, t.source_mode,
      COALESCE(t.completed_at, t.invalidated_at, t.started_at, a.completed_at, a.assigned_at, p.created_at) AS updated_at
    FROM participants p JOIN app_users u ON u.id = p.user_id
    JOIN invitations i ON i.id = p.invitation_id
    LEFT JOIN LATERAL (SELECT * FROM assignments WHERE participant_id = p.id ORDER BY assigned_at DESC LIMIT 1) a ON TRUE
    LEFT JOIN LATERAL (SELECT * FROM attempts WHERE assignment_id = a.id ORDER BY attempt_number DESC LIMIT 1) t ON TRUE
    LEFT JOIN combinations c ON c.id = a.combination_id
    ORDER BY p.created_at DESC LIMIT 1000;`;
}

export async function adminOverview(context: AuthContext) {
  const [invitationRows, participantRows, combinationRows] = await Promise.all([
    adminInvitations(context),
    adminParticipants(context),
    adminCombinations(context),
  ]);
  const invitations = (invitationRows as Row[]).map((row) => ({
    id: text(row.id),
    email: text(row.email),
    status: text(row.status),
    deliveryStatus: text(row.delivery_status ?? row.deliveryStatus),
    source: text(row.source) || 'admin',
    createdAt: iso(row.created_at ?? row.createdAt),
    acceptedAt: row.accepted_at || row.acceptedAt ? iso(row.accepted_at ?? row.acceptedAt) : null,
  }));
  const combinations = (combinationRows as Combination[]).map((combination) => ({
    id: combination.id,
    title: combination.title,
    targetQuota: combination.targetQuota,
    completedCount: combination.completedCount,
    heldCount: combination.heldCount,
    enabled: combination.enabled,
    version: combination.version,
    videoCount: combination.videos.length,
  }));
  const combinationTitles = new Map(combinations.map((combination) => [combination.id, combination.title]));
  const participants = (participantRows as Row[]).map((row) => {
    const assignment = jsonObject(row.assignment);
    const combinationId = text(row.combination_id ?? assignment.combinationId);
    const attemptStatus = text(row.attempt_status);
    const assignmentStatus = text(row.status);
    // Before any assignment, show how far the participant got (consent, pre-study).
    const beforeAssignment = row.pre_study_submitted || row.preStudySubmitted ? 'pre_study'
      : row.consented ? 'consented' : 'invited';
    const currentStatus = ['watching', 'post_study', 'completing', 'completed'].includes(attemptStatus)
      ? attemptStatus
      : assignmentStatus || attemptStatus || beforeAssignment;
    return {
      id: text(row.id),
      email: text(row.email),
      name: participantDisplayName(text(row.email), text(row.typed_name ?? row.typedName)),
      combination: text(row.combination_title) || combinationTitles.get(combinationId) || '—',
      status: currentStatus,
      sourceMode: text(row.source_mode ?? row.sourceMode) || null,
      invitationSource: text(row.invitation_source ?? row.invitationSource) || 'admin',
      isTest: Boolean(row.is_test ?? row.isTest),
      updatedAt: iso(row.updated_at ?? row.updatedAt) || new Date().toISOString(),
    };
  });
  const statuses = (name: string) => participants.filter((participant) => participant.status === name).length;
  return {
    mode: context.demo ? 'demo' : 'configured',
    metrics: {
      invited: invitations.length,
      reserved: statuses('reserved') + statuses('retry_required'),
      active: statuses('watching') + statuses('active'),
      postStudy: statuses('post_study'),
      completed: statuses('completed'),
      available: combinations.reduce((sum, combination) => (
        sum + Math.max(0, combination.targetQuota - combination.completedCount - combination.heldCount)
      ), 0),
    },
    invitations,
    participants,
    combinations,
  };
}

export async function adminParticipant(context: AuthContext, id: string) {
  if (context.demo) return demo.demoAdminParticipant(id);
  const sql = getDb();
  const rows = await sql`SELECT p.*, u.email FROM participants p JOIN app_users u ON u.id = p.user_id WHERE p.id = ${id}::uuid;`;
  if (!rows[0]) throw new StudyError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
  const [forms, assignments, attempts, telemetry] = await Promise.all([
    sql`SELECT * FROM form_responses WHERE participant_id = ${id}::uuid ORDER BY created_at;`,
    sql`SELECT * FROM assignments WHERE participant_id = ${id}::uuid ORDER BY assigned_at;`,
    sql`SELECT t.* FROM attempts t JOIN assignments a ON a.id = t.assignment_id
      WHERE a.participant_id = ${id}::uuid ORDER BY t.started_at;`,
    sql`SELECT e.* FROM telemetry_events e JOIN attempts t ON t.id = e.attempt_id
      JOIN assignments a ON a.id = t.assignment_id WHERE a.participant_id = ${id}::uuid ORDER BY e.received_at;`,
  ]);
  return { participant: rows[0], forms, assignments, attempts, telemetry };
}

/** Study export; participants marked as test data are left out unless `includeTest` (BR-15.15). */
export async function adminExport(context: AuthContext, includeTest = false) {
  if (context.demo) return demo.demoAdminExport(includeTest);
  const sql = getDb();
  const rows = await sql`SELECT
      clock_timestamp() AS exported_at,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id), '[]'::jsonb)
        FROM (SELECT p.id, p.created_at, i.source AS invitation_source, p.is_test
          FROM participants p JOIN invitations i ON i.id = p.invitation_id
          WHERE ${includeTest} OR NOT p.is_test) r) AS participants,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.assigned_at), '[]'::jsonb)
        FROM (SELECT a.* FROM assignments a JOIN participants p ON p.id = a.participant_id
          WHERE ${includeTest} OR NOT p.is_test) r) AS assignments,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.started_at), '[]'::jsonb)
        FROM (SELECT t.* FROM attempts t JOIN assignments a ON a.id = t.assignment_id
          JOIN participants p ON p.id = a.participant_id WHERE ${includeTest} OR NOT p.is_test) r) AS attempts,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at), '[]'::jsonb)
        FROM (SELECT f.* FROM form_responses f JOIN participants p ON p.id = f.participant_id
          WHERE ${includeTest} OR NOT p.is_test) r) AS forms,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.attempt_id, r.sequence), '[]'::jsonb)
        FROM (SELECT e.* FROM telemetry_events e JOIN attempts t ON t.id = e.attempt_id
          JOIN assignments a ON a.id = t.assignment_id JOIN participants p ON p.id = a.participant_id
          WHERE ${includeTest} OR NOT p.is_test) r) AS telemetry,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.id), '[]'::jsonb)
        FROM (SELECT * FROM combinations) r) AS combinations,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.combination_id, r.version), '[]'::jsonb)
        FROM (SELECT * FROM combination_versions) r) AS combination_versions,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.combination_id, r.combination_version, r.sequence), '[]'::jsonb)
        FROM (SELECT * FROM combination_videos) r) AS combination_videos,
      (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.created_at), '[]'::jsonb)
        FROM (SELECT id, title, video_count, group_count, expected_participants, quota_per_group, videos, created_at
          FROM counterbalance_designs) r) AS counterbalance_designs;`;
  const snapshot = rows[0] ?? {};
  const exportedAt = iso(snapshot.exported_at);
  await recordAdminAudit(context, 'study_data.exported', 'study', 'default', {
    schemaVersion: 'student-study-export-v1',
    exportedAt,
    identityMappingIncluded: false,
  });
  return {
    metadata: [{
      schemaVersion: 'student-study-export-v1',
      exportedAt,
      timeZone: 'UTC',
      identityMappingIncluded: false,
      invalidAttemptTelemetry: 'purged',
      testParticipantsIncluded: includeTest,
    }],
    participants: Array.isArray(snapshot.participants) ? snapshot.participants : [],
    assignments: Array.isArray(snapshot.assignments) ? snapshot.assignments : [],
    attempts: Array.isArray(snapshot.attempts) ? snapshot.attempts : [],
    forms: Array.isArray(snapshot.forms) ? snapshot.forms : [],
    telemetry: Array.isArray(snapshot.telemetry) ? snapshot.telemetry : [],
    combinations: Array.isArray(snapshot.combinations) ? snapshot.combinations : [],
    combinationVersions: Array.isArray(snapshot.combination_versions) ? snapshot.combination_versions : [],
    combinationVideos: Array.isArray(snapshot.combination_videos) ? snapshot.combination_videos : [],
    counterbalanceDesigns: Array.isArray(snapshot.counterbalance_designs) ? snapshot.counterbalance_designs : [],
  };
}

export async function cleanup(context: AuthContext) {
  if (context.demo) return demo.demoCleanup();
  const sql = getDb();
  const expired = await sql`SELECT t.id, t.control_version, a.participant_id
    FROM attempts t JOIN assignments a ON a.id = t.assignment_id
    WHERE t.status IN ('watching','post_study','completing') AND t.lease_expires_at <= clock_timestamp()
    ORDER BY t.lease_expires_at LIMIT 100;`;
  let invalidated = 0;
  for (const attempt of expired) {
    const result = await sql`SELECT invalidate_study_attempt(${text(attempt.participant_id)}::uuid,
      ${text(attempt.id)}::uuid, ${number(attempt.control_version)}, 'connection_timeout') AS result;`;
    if (!jsonObject(result[0]?.result).error) invalidated += 1;
  }
  const released = await sql`UPDATE assignments SET status = 'released', released_at = clock_timestamp(),
      release_reason = 'reservation_expired', state_version = state_version + 1
    WHERE id IN (SELECT id FROM assignments WHERE status IN ('reserved','retry_required')
      AND reservation_expires_at <= clock_timestamp() ORDER BY reservation_expires_at LIMIT 100) RETURNING id;`;
  return { invalidated, released: released.length };
}

function optionalIso(value: unknown) { return value == null ? null : iso(value); }

function mapRun(row: Row): AdminRunSummary {
  return {
    assignmentId: text(row.id), status: text(row.status), combinationId: text(row.combination_id),
    combinationTitle: text(row.combination_title), selectorVersion: text(row.selector_version),
    assignedAt: optionalIso(row.assigned_at), reservationExpiresAt: optionalIso(row.reservation_expires_at),
    completedAt: optionalIso(row.completed_at), releaseReason: row.release_reason ? text(row.release_reason) : null,
    attemptCount: number(row.attempt_count), lastAttemptStatus: row.attempt_status ? text(row.attempt_status) : null,
    invalidationReason: row.invalidation_reason ? text(row.invalidation_reason) : null,
    devPerspective: row.dev_perspective ? text(row.dev_perspective) : row.dev_mode === 'true' ? 'dev' : null,
  };
}

/** Progress, run history and the live session of one participant (BR-15.13). */
export async function adminParticipantLive(context: AuthContext, id: string): Promise<AdminParticipantLive> {
  if (context.demo) return demo.demoAdminParticipantLive(id);
  const sql = getDb();
  const participants = await sql`SELECT p.id, p.is_test, p.created_at, u.normalized_email AS email,
      (SELECT c.typed_name FROM consents c WHERE c.participant_id = p.id AND c.accepted
        ORDER BY c.accepted_at DESC NULLS LAST LIMIT 1) AS typed_name
    FROM participants p JOIN app_users u ON u.id = p.user_id WHERE p.id = ${id}::uuid;`;
  if (!participants[0]) throw new StudyError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
  await reconcileParticipantState(id);
  const facts = await sql`SELECT
      EXISTS (SELECT 1 FROM consents c JOIN study_config sc ON sc.id = 'default'
        WHERE c.participant_id = ${id}::uuid AND c.version = sc.consent_version AND c.accepted) AS consented,
      (SELECT COUNT(*)::integer FROM assignments WHERE participant_id = ${id}::uuid AND status = 'completed') AS completed_runs;`;
  const completedRuns = number(facts[0]?.completed_runs);
  const pre = await sql`SELECT 1 FROM form_responses f JOIN study_config sc ON sc.id = 'default'
    WHERE f.participant_id = ${id}::uuid AND f.form_kind = 'pre_study' AND f.form_version = sc.pre_study_version
      AND f.status = 'submitted' AND f.run_index = ${completedRuns} LIMIT 1;`;
  const runs = await sql`SELECT a.*, c.title AS combination_title,
      (SELECT COUNT(*)::integer FROM combination_videos v
        WHERE v.combination_id = a.combination_id AND v.combination_version = a.combination_version) AS video_count,
      (SELECT COUNT(*)::integer FROM attempts x WHERE x.assignment_id = a.id) AS attempt_count,
      t.id AS attempt_id, t.status AS attempt_status, t.attempt_number, t.source_mode, t.current_video_sequence,
      t.started_at AS attempt_started_at, t.lease_expires_at, t.invalidation_reason,
      t.policy_snapshot->>'devPerspective' AS dev_perspective, t.policy_snapshot->>'devMode' AS dev_mode,
      COALESCE(t.lease_expires_at > clock_timestamp(), FALSE) AS lease_alive
    FROM assignments a LEFT JOIN combinations c ON c.id = a.combination_id
    LEFT JOIN LATERAL (SELECT * FROM attempts WHERE assignment_id = a.id ORDER BY attempt_number DESC LIMIT 1) t ON TRUE
    WHERE a.participant_id = ${id}::uuid ORDER BY a.assigned_at DESC LIMIT 50;`;
  const latest = runs[0];
  const isCurrent = latest && ['reserved', 'active', 'retry_required'].includes(text(latest.status));
  const liveAttempt = isCurrent && latest.attempt_id && ['watching', 'post_study', 'completing'].includes(text(latest.attempt_status));
  let current: AdminParticipantLive['current'] = null;
  if (isCurrent) {
    const eventRows = liveAttempt ? await sql`SELECT sequence, event_type, received_at, payload FROM telemetry_events
      WHERE attempt_id = ${text(latest.attempt_id)}::uuid ORDER BY sequence DESC LIMIT 20;` : [];
    const recentEvents: LiveEvent[] = eventRows.map((row) => ({
      sequence: number(row.sequence), eventType: text(row.event_type), receivedAt: iso(row.received_at),
      payload: jsonObject(row.payload),
    }));
    const position = latestPlayback(recentEvents);
    const warningEvents = liveAttempt ? await sql`SELECT sequence, event_type FROM telemetry_events
      WHERE attempt_id = ${text(latest.attempt_id)}::uuid
        AND event_type IN ('rule_warning', 'rule_recovered', 'playback_reverted');` : [];
    const warnings = warningSummary(warningEvents.map((row) => ({ sequence: number(row.sequence), eventType: text(row.event_type) })));
    const video = position ? (await sql`SELECT title, sequence FROM combination_videos
      WHERE combination_id = ${text(latest.combination_id)}::uuid AND combination_version = ${number(latest.combination_version)}
        AND video_id::text = ${position.videoId} LIMIT 1;`)[0] : undefined;
    current = {
      assignment: { ...mapRun(latest), videoCount: number(latest.video_count) },
      attempt: latest.attempt_id && liveAttempt ? {
        id: text(latest.attempt_id), status: text(latest.attempt_status), attemptNumber: number(latest.attempt_number),
        sourceMode: text(latest.source_mode), currentVideoSequence: number(latest.current_video_sequence),
        startedAt: optionalIso(latest.attempt_started_at), leaseExpiresAt: optionalIso(latest.lease_expires_at),
        leaseAlive: Boolean(latest.lease_alive),
      } : null,
      playback: position ? {
        ...position, videoTitle: video ? text(video.title) : null, videoSequence: video ? number(video.sequence) : null,
      } : null,
      lastEventAt: recentEvents[0]?.receivedAt ?? null,
      recentEvents,
      ...warnings,
    };
  }
  return {
    participant: {
      id: text(participants[0].id), email: text(participants[0].email),
      name: participantDisplayName(text(participants[0].email), text(participants[0].typed_name)),
      isTest: Boolean(participants[0].is_test),
      createdAt: optionalIso(participants[0].created_at),
    },
    consented: Boolean(facts[0]?.consented), completedRuns, preStudyCurrentRun: Boolean(pre[0]),
    step: progressStep({
      consented: Boolean(facts[0]?.consented), preStudyCurrentRun: Boolean(pre[0]), completedRuns,
      assignmentStatus: latest ? text(latest.status) : null,
      attemptStatus: latest?.attempt_status ? text(latest.attempt_status) : null,
    }),
    current,
    runs: runs.map(mapRun),
    serverTime: new Date().toISOString(),
  };
}

/** Participants holding an unexpired reservation or in a live attempt (BR-15.14). */
export async function adminSessions(context: AuthContext): Promise<AdminSessionRow[]> {
  if (context.demo) return demo.demoAdminSessions();
  const sql = getDb();
  const rows = await sql`SELECT p.id AS participant_id, u.normalized_email AS email, p.is_test,
      (SELECT c.typed_name FROM consents c WHERE c.participant_id = p.id AND c.accepted
        ORDER BY c.accepted_at DESC NULLS LAST LIMIT 1) AS typed_name,
      a.status AS assignment_status, a.reservation_expires_at, c.title AS combination_title,
      (SELECT COUNT(*)::integer FROM combination_videos v
        WHERE v.combination_id = a.combination_id AND v.combination_version = a.combination_version) AS video_count,
      t.status AS attempt_status, t.current_video_sequence, t.source_mode, t.started_at, t.lease_expires_at,
      (SELECT MAX(e.received_at) FROM telemetry_events e WHERE e.attempt_id = t.id) AS last_event_at
    FROM assignments a JOIN participants p ON p.id = a.participant_id JOIN app_users u ON u.id = p.user_id
    LEFT JOIN combinations c ON c.id = a.combination_id
    LEFT JOIN LATERAL (SELECT * FROM attempts WHERE assignment_id = a.id
      AND status IN ('watching','post_study','completing') AND lease_expires_at > clock_timestamp()
      ORDER BY attempt_number DESC LIMIT 1) t ON TRUE
    WHERE (t.id IS NOT NULL)
      OR (a.status IN ('reserved','retry_required') AND a.reservation_expires_at > clock_timestamp())
    ORDER BY COALESCE(t.started_at, a.assigned_at) DESC LIMIT 200;`;
  return rows.map((row) => ({
    participantId: text(row.participant_id), email: text(row.email),
    name: participantDisplayName(text(row.email), text(row.typed_name)), isTest: Boolean(row.is_test),
    phase: row.attempt_status === 'watching' ? 'watching' : row.attempt_status ? 'post_study' : 'preparing',
    combinationTitle: text(row.combination_title), videoCount: number(row.video_count),
    currentVideoSequence: row.attempt_status ? number(row.current_video_sequence) : null,
    sourceMode: row.source_mode ? text(row.source_mode) : null, startedAt: optionalIso(row.started_at),
    reservationExpiresAt: optionalIso(row.reservation_expires_at), leaseExpiresAt: optionalIso(row.lease_expires_at),
    lastEventAt: optionalIso(row.last_event_at),
  }));
}

const ACTION_ERRORS = new Set([
  'NO_CURRENT_RUN', 'ATTEMPT_ACTIVE', 'PRE_STUDY_REQUIRED', 'NO_CAPACITY', 'COMBINATION_UNAVAILABLE',
  'COMBINATION_NOT_READY', 'NO_RESERVATION', 'INVALID_EXTENSION',
]);

function actionResult(result: Record<string, unknown>) {
  const error = text(result.error);
  if (error) throw new StudyError(ACTION_ERRORS.has(error) ? 409 : 500, error || 'ACTION_FAILED', 'The participant action was refused.');
  return result;
}

/** Reset, assign, extend or mark-test on one participant; every action is audited (BR-15.13–15.16). */
export async function adminParticipantAction(context: AuthContext, id: string, input: ParticipantAction) {
  if (context.demo) {
    demo.demoAdminParticipantAction(id, input, getStudyConfig().reservationDurationSeconds);
    await recordAdminAudit(context, `participant.${input.action}`, 'participant', id, { ...input });
    return adminParticipantLive(context, id);
  }
  const sql = getDb();
  const exists = await sql`SELECT 1 FROM participants WHERE id = ${id}::uuid;`;
  if (!exists[0]) throw new StudyError(404, 'PARTICIPANT_NOT_FOUND', 'Participant not found.');
  let metadata: Record<string, unknown> = { ...input };
  if (input.action === 'reset') {
    const rows = await sql`SELECT admin_reset_participant_run(${id}::uuid, 'admin_reset') AS result;`;
    metadata = { ...metadata, ...actionResult(jsonObject(rows[0]?.result)) };
  } else if (input.action === 'assign') {
    const combination = await sql`SELECT current_version FROM combinations WHERE id = ${input.combinationId}::uuid;`;
    if (!combination[0]) throw new StudyError(409, 'COMBINATION_UNAVAILABLE', 'Combination not found.');
    const rows = await sql`SELECT admin_assign_combination(${id}::uuid, ${input.combinationId}::uuid,
      ${number(combination[0].current_version)}, ${context.userId},
      ${getStudyConfig().reservationDurationSeconds}) AS result;`;
    const result = actionResult(jsonObject(rows[0]?.result));
    metadata = { ...metadata, assignmentId: text(jsonObject(result.assignment).id) };
  } else if (input.action === 'extend') {
    const rows = await sql`SELECT admin_extend_reservation(${id}::uuid, ${input.seconds}) AS result;`;
    const result = actionResult(jsonObject(rows[0]?.result));
    metadata = { ...metadata, reservationExpiresAt: jsonObject(result.assignment).reservation_expires_at };
  } else {
    await sql`UPDATE participants SET is_test = ${input.isTest} WHERE id = ${id}::uuid;`;
  }
  await recordAdminAudit(context, `participant.${input.action}`, 'participant', id, metadata);
  return adminParticipantLive(context, id);
}

/** Most recent admin audit entries (BR-15.16). */
export async function adminAuditLog(context: AuthContext): Promise<AdminAuditRow[]> {
  if (context.demo) return demo.demoAdminAudit();
  const sql = getDb();
  const rows = await sql`SELECT l.id, l.action, l.target_type, l.target_id, l.metadata, l.created_at,
      u.normalized_email AS actor_email
    FROM admin_audit_log l LEFT JOIN app_users u ON u.id = l.actor_user_id
    ORDER BY l.created_at DESC LIMIT 300;`;
  return rows.map((row) => ({
    id: text(row.id), action: text(row.action), actorEmail: row.actor_email ? text(row.actor_email) : null,
    targetType: text(row.target_type), targetId: text(row.target_id), metadata: jsonObject(row.metadata),
    createdAt: optionalIso(row.created_at),
  }));
}
