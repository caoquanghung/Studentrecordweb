import 'server-only';

export interface StudyConfig {
  reservationDurationSeconds: number;
  /** Added to the reservation deadline when an attempt is invalidated (0 disables; BR-9.6). */
  retryGraceSeconds: number;
  /** Maximum grace extensions per assignment. */
  retryGraceLimit: number;
  heartbeatIntervalSeconds: number;
  connectionTimeoutSeconds: number;
  telemetryFlushSeconds: number;
  playbackSampleSeconds: number;
  maxBufferingSeconds: number;
  /** Grace before a video's first frame; separate from the mid-playback stall limit. */
  maxStartupSeconds: number;
  /** Grace to fix the first focus or fullscreen incident in a group (C-09 revised). */
  violationGraceSeconds: number;
  /** Grace to come back online after the first offline incident. */
  networkGraceSeconds: number;
  /** Warnings per rule group and attempt before an incident invalidates (0 = invalidate at once). */
  violationWarningsPerGroup: number;
  /** Largest forward jump between playback checkpoints that still counts as contiguous viewing. */
  maxCoverageGapSeconds: number;
  readinessTtlSeconds: number;
  readinessSampleBytes: number;
  readinessTimeoutSeconds: number;
  streamBitrateMargin: number;
  minimumStreamMbps: number;
  minimumPlaybackRatio: number;
  assignmentMode: 'development-stub' | 'configured';
  demoMode: boolean;
  /** Developer debug mode: autofill shortcuts and per-rule violation bypass (see devModeEnabled). */
  devMode: boolean;
  /**
   * STUDENTWEB_ADMIN_DEV_MODE=true: the same debug mode, but only for users whose server-verified
   * role is admin. Allowed in production (owner decision 2026-12-06); participants never get it.
   */
  adminDevMode: boolean;
}

/**
 * Boolean environment flag. Values pasted into a dashboard often carry spaces, capitals or quotes,
 * so `true`, ` TRUE `, `"true"` and `1` all count; anything else, including unset, is false.
 */
export function envFlag(name: string) {
  const value = process.env[name]?.trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
  return value === 'true' || value === '1';
}

/** Host part of a PostgreSQL connection string, or null when it cannot be read. */
export function databaseHost(connectionString: string) {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^:/?#]+)/i.exec(connectionString.trim());
  return match ? match[1].toLowerCase() : null;
}

/**
 * STUDENTWEB_DEV_MODE=true turns on the developer debug mode. It fails closed:
 * - never in a production build or a Vercel Production deployment;
 * - with a database, STUDENTWEB_DEV_DATABASE_HOST must repeat the DATABASE_URL host, as an
 *   explicit statement that the connection is an isolated development branch. Pointing at the
 *   study database by accident therefore refuses to start instead of mixing in test data.
 */
function devModeEnabled() {
  if (!envFlag('STUDENTWEB_DEV_MODE')) return false;
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production') {
    throw new Error('STUDENTWEB_DEV_MODE must not be enabled in production.');
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl) {
    const host = databaseHost(databaseUrl);
    const confirmed = process.env.STUDENTWEB_DEV_DATABASE_HOST?.trim().toLowerCase();
    if (!host || confirmed !== host) {
      throw new Error('STUDENTWEB_DEV_MODE with a database requires STUDENTWEB_DEV_DATABASE_HOST set to the DATABASE_URL host of an isolated development branch.');
    }
  }
  return true;
}

/**
 * Playback-time ratio stored for developer-perspective attempts. complete_study_attempt rejects a
 * ratio <= 0, so a tiny positive value effectively disables the wall-time check (BR-13.1 exception).
 */
export const DEVELOPER_MIN_PLAYBACK_RATIO = 0.000001;

/** Whether a user with this role gets the debug mode: everyone in dev mode, admins in admin dev mode. */
export function devModeFor(config: StudyConfig, role: 'student' | 'admin') {
  return config.devMode || (config.adminDevMode && role === 'admin');
}

/** Extra policy fields the browser receives only in dev mode (debug panel hints). */
export function devPolicyFields(config: StudyConfig, role: 'student' | 'admin'): {
  devMode?: true;
  minimumPlaybackRatio?: number;
  maxCoverageGapSeconds?: number;
} {
  if (!devModeFor(config, role)) return {};
  return {
    devMode: true as const,
    minimumPlaybackRatio: config.minimumPlaybackRatio,
    maxCoverageGapSeconds: config.maxCoverageGapSeconds,
  };
}

function positiveInteger(name: string, fallback: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

function nonNegativeInteger(name: string, fallback: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
  return value;
}

function positiveNumber(name: string, fallback: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number.`);
  return value;
}

export function getStudyConfig(): StudyConfig {
  const heartbeatIntervalSeconds = positiveInteger('STUDY_HEARTBEAT_INTERVAL_SECONDS', 5);
  const connectionTimeoutSeconds = positiveInteger('STUDY_CONNECTION_TIMEOUT_SECONDS', 20);
  if (connectionTimeoutSeconds <= heartbeatIntervalSeconds) {
    throw new Error('STUDY_CONNECTION_TIMEOUT_SECONDS must be greater than the heartbeat interval.');
  }

  const assignmentMode = process.env.STUDY_ASSIGNMENT_MODE === 'configured'
    ? 'configured'
    : 'development-stub';
  const demoMode = process.env.NODE_ENV !== 'production'
    && process.env.STUDENTWEB_DEMO_MODE !== 'false';

  if (process.env.NODE_ENV === 'production' && assignmentMode === 'development-stub') {
    throw new Error('Production requires STUDY_ASSIGNMENT_MODE=configured.');
  }

  const playbackSampleSeconds = positiveInteger('STUDY_PLAYBACK_SAMPLE_SECONDS', 1);
  const maxCoverageGapSeconds = positiveNumber('STUDY_MAX_COVERAGE_GAP_SECONDS', 5);
  if (maxCoverageGapSeconds <= playbackSampleSeconds) {
    throw new Error('STUDY_MAX_COVERAGE_GAP_SECONDS must be greater than the playback sample interval.');
  }

  const minimumPlaybackRatio = positiveNumber('STUDY_MIN_PLAYBACK_RATIO', 0.9);
  if (minimumPlaybackRatio > 1) throw new Error('STUDY_MIN_PLAYBACK_RATIO must be at most 1.');

  return {
    reservationDurationSeconds: positiveInteger('STUDY_RESERVATION_DURATION_SECONDS', 1800),
    retryGraceSeconds: nonNegativeInteger('STUDY_RETRY_GRACE_SECONDS', 600),
    retryGraceLimit: nonNegativeInteger('STUDY_RETRY_GRACE_LIMIT', 3),
    heartbeatIntervalSeconds,
    connectionTimeoutSeconds,
    telemetryFlushSeconds: positiveInteger('STUDY_TELEMETRY_FLUSH_SECONDS', 5),
    playbackSampleSeconds,
    maxBufferingSeconds: positiveInteger('STUDY_MAX_BUFFERING_SECONDS', 5),
    maxStartupSeconds: positiveInteger('STUDY_MAX_STARTUP_SECONDS', 15),
    violationGraceSeconds: positiveInteger('STUDY_VIOLATION_GRACE_SECONDS', 5),
    networkGraceSeconds: positiveInteger('STUDY_NETWORK_GRACE_SECONDS', 15),
    violationWarningsPerGroup: nonNegativeInteger('STUDY_VIOLATION_WARNINGS_PER_GROUP', 1),
    maxCoverageGapSeconds,
    readinessTtlSeconds: positiveInteger('STUDY_READINESS_TTL_SECONDS', 120),
    readinessSampleBytes: positiveInteger('STUDY_READINESS_SAMPLE_BYTES', 1_048_576),
    readinessTimeoutSeconds: positiveInteger('STUDY_READINESS_TIMEOUT_SECONDS', 15),
    streamBitrateMargin: positiveNumber('STUDY_STREAM_BITRATE_MARGIN', 1.5),
    minimumStreamMbps: positiveNumber('STUDY_MIN_STREAM_MBPS', 2),
    minimumPlaybackRatio,
    assignmentMode,
    demoMode,
    devMode: devModeEnabled(),
    adminDevMode: envFlag('STUDENTWEB_ADMIN_DEV_MODE'),
  };
}

/**
 * Browser-exposed Google Drive API key used to build media URLs for `gdrive` videos
 * (document/media-package-contract.md §C). It must be restricted to the study origins and
 * the Drive API. Null when unset; participant media requests then fail closed.
 */
export function getDriveApiKey() {
  return process.env.GOOGLE_DRIVE_API_KEY?.trim() || null;
}

/** Drive folder whose videos admins can turn into counterbalanced designs (BR-15.8). */
export function getDriveMediaFolderId() {
  return process.env.GOOGLE_DRIVE_MEDIA_FOLDER_ID?.trim() || null;
}

export function isClerkConfigured() {
  return Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY && process.env.CLERK_SECRET_KEY);
}

export function isDatabaseConfigured() {
  return Boolean(process.env.DATABASE_URL);
}
