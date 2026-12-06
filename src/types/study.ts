export type AppRole = 'student' | 'admin';

export type WorkflowStep =
  | 'introduction'
  | 'consent'
  | 'pre-study'
  | 'assignment'
  | 'preparation'
  | 'run'
  | 'post-study'
  | 'complete';

export type AssignmentStatus =
  | 'reserved'
  | 'active'
  | 'retry_required'
  | 'released'
  | 'completed';

export type AttemptStatus =
  | 'watching'
  | 'post_study'
  | 'completing'
  | 'invalid'
  | 'completed';

export type SourceMode = 'stream' | 'zip';

export interface StudyVideo {
  id: string;
  title: string;
  sequence: number;
  durationSeconds: number;
  storageUrl: string;
  mimeType: string;
  sizeBytes?: number;
}

/** `sha256-chunks-v1`: SHA-256 of each consecutive fixed-size chunk; the last may be shorter. */
export interface ChunkIntegrity {
  algorithm: 'sha256-chunks-v1';
  chunkSizeBytes: number;
  orderedChunkDigests: string[];
}

/** Whole-file MD5, as reported by Google Drive (`md5Checksum`); used by generated designs. */
export interface Md5Integrity {
  algorithm: 'md5';
  md5: string;
}

export type MediaIntegrity = ChunkIntegrity | Md5Integrity;

/** One video of a local package (media package contract v2 §C). */
export interface StudyPackageVideo {
  videoId: string;
  sequence: number;
  title: string;
  url: string;
  mimeType: string;
  durationSeconds: number;
  sizeBytes: number;
  integrity: MediaIntegrity;
}

/** `GET /api/study/package` response (media package contract v2 §C). */
export interface StudyPackageDescriptor {
  schemaVersion: 2;
  participantId: string;
  packageId: string;
  combinationId: string;
  contentVersion: number;
  totalBytes: number;
  videos: StudyPackageVideo[];
}

export interface Combination {
  id: string;
  title: string;
  description: string;
  version: number;
  targetQuota: number;
  completedCount: number;
  heldCount: number;
  enabled: boolean;
  videos: StudyVideo[];
}

export interface Assignment {
  id: string;
  combinationId: string;
  combinationVersion: number;
  status: AssignmentStatus;
  assignedAt: string;
  reservationExpiresAt: string;
  stateVersion: number;
}

export interface StudyAttempt {
  id: string;
  assignmentId: string;
  attemptNumber: number;
  controlVersion: number;
  status: AttemptStatus;
  sourceMode: SourceMode;
  currentVideoSequence: number;
  leaseExpiresAt: string;
  /** Reason code of an invalid attempt; the invalid screen explains it (C4). */
  invalidationReason?: string | null;
}

export interface StudyStatus {
  mode: 'demo' | 'configured' | 'setup-required';
  participantId: string | null;
  email: string | null;
  role: AppRole;
  invited: boolean;
  consented: boolean;
  preStudySubmitted: boolean;
  assignment: Assignment | null;
  attempt: StudyAttempt | null;
  combination: Combination | null;
  postStudySubmitted: boolean;
  /** The latest assignment is completed. The participant may start another run (owner 2026-12-06). */
  completed: boolean;
  /** Runs this participant has completed. */
  completedRuns: number;
  serverTime: string;
  policy?: {
    heartbeatIntervalSeconds: number;
    connectionTimeoutSeconds: number;
    telemetryFlushSeconds: number;
    playbackSampleSeconds: number;
    maxBufferingSeconds: number;
    maxStartupSeconds: number;
    /** Grace periods and warning budget of the violation policy (C-09 revised). */
    violationGraceSeconds: number;
    networkGraceSeconds: number;
    violationWarningsPerGroup: number;
    readinessSampleBytes: number;
    readinessTimeoutSeconds: number;
    streamBitrateMargin: number;
    minimumStreamMbps: number;
    /** Present only when the server runs in developer debug mode (STUDENTWEB_DEV_MODE). */
    devMode?: true;
    /** Dev mode only: completion requires this share of the playlist duration in wall time. */
    minimumPlaybackRatio?: number;
    /** Dev mode only: largest checkpoint jump that still counts as contiguous viewing. */
    maxCoverageGapSeconds?: number;
    /** Dev mode only: the perspective the running attempt was started with (from its snapshot). */
    devPerspective?: 'participant' | 'developer';
  };
}

export interface TelemetryEvent {
  eventId: string;
  sequence: number;
  eventType: string;
  clientWallTime: string;
  clientMonotonicMs: number;
  payload: Record<string, unknown>;
}

export interface ApiErrorBody {
  error: string;
  code: string;
}

export interface ApiResult<T> {
  data: T;
}

/** Admin input for a shareable invitation link (BR-2.7). */
export interface InvitationLinkInput {
  label: string;
  /** ISO timestamp; null for no expiry. */
  expiresAt: string | null;
  /** null for unlimited uses. */
  maxUses: number | null;
}

/** An invitation link as admins see it; the token itself is never returned after creation. */
export interface InvitationLinkSummary {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  revokedAt: string | null;
  status: 'active' | 'revoked' | 'expired' | 'exhausted';
}
