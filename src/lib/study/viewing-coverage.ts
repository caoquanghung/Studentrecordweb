/**
 * Server-side check that each assigned video was watched contiguously (spec §7.4, §10.3).
 *
 * The client records a `playback_checkpoint` ({ videoId, mediaTime }) every
 * `playbackSampleSeconds` of media time. A video counts as covered when its
 * checkpoints start near 0, never move backwards, never jump forward by more
 * than `maxGapSeconds`, and reach the declared duration. Pure: shared by the
 * database repository and the demo store.
 */

export interface CoverageVideo {
  videoId: string;
  sequence: number;
  durationSeconds: number;
}

export interface CoverageCheckpoint {
  /** Telemetry sequence; defines the order checkpoints were recorded in. */
  sequence: number;
  videoId: string;
  mediaTime: number;
}

export type CoverageProblem = 'no-checkpoints' | 'late-start' | 'rewind' | 'gap' | 'short';

export type CoverageResult =
  | { ok: true }
  | { ok: false; videoId: string; problem: CoverageProblem; mediaTime: number };

/** Small backwards jitter between `timeupdate` samples is not a rewind. */
const REWIND_TOLERANCE_SECONDS = 0.25;

/** Declared durations are metadata; allow the same drift the ZIP import accepts (max of the gap or 2 %). */
export function endToleranceSeconds(durationSeconds: number, maxGapSeconds: number) {
  return Math.max(maxGapSeconds, durationSeconds * 0.02);
}

export function verifyViewingCoverage(
  videos: readonly CoverageVideo[],
  checkpoints: readonly CoverageCheckpoint[],
  maxGapSeconds: number,
): CoverageResult {
  const ordered = [...checkpoints]
    .filter((item) => Number.isFinite(item.mediaTime))
    .sort((left, right) => left.sequence - right.sequence);
  for (const video of [...videos].sort((left, right) => left.sequence - right.sequence)) {
    const times = ordered.filter((item) => item.videoId === video.videoId).map((item) => item.mediaTime);
    if (!times.length) return { ok: false, videoId: video.videoId, problem: 'no-checkpoints', mediaTime: 0 };
    if (times[0] > maxGapSeconds) return { ok: false, videoId: video.videoId, problem: 'late-start', mediaTime: times[0] };
    for (let index = 1; index < times.length; index += 1) {
      const step = times[index] - times[index - 1];
      if (step < -REWIND_TOLERANCE_SECONDS) {
        return { ok: false, videoId: video.videoId, problem: 'rewind', mediaTime: times[index] };
      }
      if (step > maxGapSeconds) return { ok: false, videoId: video.videoId, problem: 'gap', mediaTime: times[index] };
    }
    const last = times[times.length - 1];
    if (last < video.durationSeconds - endToleranceSeconds(video.durationSeconds, maxGapSeconds)) {
      return { ok: false, videoId: video.videoId, problem: 'short', mediaTime: last };
    }
  }
  return { ok: true };
}
