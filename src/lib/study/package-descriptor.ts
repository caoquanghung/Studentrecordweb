/**
 * Builds the local package descriptor (media package contract v2 §C) from stored video rows.
 * Pure (type-only imports), shared by the repository, the demo store and unit tests.
 */
import type { MediaIntegrity, StudyPackageDescriptor, StudyPackageVideo } from '@/types/study';

export const MIN_CHUNK_BYTES = 65_536;
export const MAX_CHUNK_BYTES = 67_108_864;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/i;
const MD5_PATTERN = /^[0-9a-f]{32}$/i;

export interface PackageVideoInput {
  videoId: string;
  sequence: number;
  title: string;
  url: string;
  mimeType: string;
  durationSeconds: number;
  sizeBytes: number | null | undefined;
  integrity: unknown;
}

/**
 * The integrity of a file of `sizeBytes`, or null when it is missing or inconsistent:
 * `sha256-chunks-v1` (per-chunk SHA-256) or `md5` (whole-file MD5 from Drive).
 */
export function validMediaIntegrity(value: unknown, sizeBytes: number): MediaIntegrity | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.algorithm === 'md5') {
    return typeof candidate.md5 === 'string' && MD5_PATTERN.test(candidate.md5)
      ? { algorithm: 'md5', md5: candidate.md5.toLowerCase() }
      : null;
  }
  const chunkSizeBytes = Number(candidate.chunkSizeBytes);
  const digests = candidate.orderedChunkDigests;
  if (candidate.algorithm !== 'sha256-chunks-v1'
    || !Number.isSafeInteger(chunkSizeBytes) || chunkSizeBytes < MIN_CHUNK_BYTES || chunkSizeBytes > MAX_CHUNK_BYTES
    || !Array.isArray(digests) || digests.length !== Math.ceil(sizeBytes / chunkSizeBytes)
    || !digests.every((digest) => typeof digest === 'string' && DIGEST_PATTERN.test(digest))) {
    return null;
  }
  return {
    algorithm: 'sha256-chunks-v1',
    chunkSizeBytes,
    orderedChunkDigests: (digests as string[]).map((digest) => digest.toLowerCase()),
  };
}

/**
 * The descriptor, or null when any video lacks an exact size or valid integrity: such a
 * package cannot be verified in the browser, so only streaming is offered for it.
 */
export function buildPackageDescriptor(input: {
  participantId: string;
  packageId: string;
  combinationId: string;
  contentVersion: number;
  videos: PackageVideoInput[];
}): StudyPackageDescriptor | null {
  if (!input.packageId || !input.videos.length) return null;
  const videos: StudyPackageVideo[] = [];
  for (const video of [...input.videos].sort((left, right) => left.sequence - right.sequence)) {
    const sizeBytes = Number(video.sizeBytes);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || !video.url) return null;
    const integrity = validMediaIntegrity(video.integrity, sizeBytes);
    if (!integrity) return null;
    videos.push({
      videoId: video.videoId,
      sequence: video.sequence,
      title: video.title,
      url: video.url,
      mimeType: video.mimeType,
      durationSeconds: video.durationSeconds,
      sizeBytes,
      integrity,
    });
  }
  return {
    schemaVersion: 2,
    participantId: input.participantId,
    packageId: input.packageId,
    combinationId: input.combinationId,
    contentVersion: input.contentVersion,
    totalBytes: videos.reduce((sum, video) => sum + video.sizeBytes, 0),
    videos,
  };
}
