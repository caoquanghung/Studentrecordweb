/**
 * Counterbalanced Measures Design for generated combinations (BR-15.8–15.12).
 *
 * The admin picks k videos (labelled A, B, C, … in pick order) and the expected number of
 * participants M. Full counterbalancing uses every ordering of the k videos, so the number of
 * groups is f(k) = k!, and each group (one combination) gets a quota of ⌈M / k!⌉, so the total
 * capacity is at least M. Groups are numbered in lexicographic order of their ordering:
 * k = 3 gives A→B→C, A→C→B, B→A→C, B→C→A, C→A→B, C→B→A.
 *
 * Pure (Web Crypto global only), shared by the repository, the demo store, the admin UI and
 * unit tests.
 */

export const MIN_DESIGN_VIDEOS = 2;
/** 5! = 120 groups; beyond that a study cannot fill every ordering. */
export const MAX_DESIGN_VIDEOS = 5;
export const MAX_EXPECTED_PARTICIPANTS = 100_000;

export type DesignWarning = 'FEWER_PARTICIPANTS_THAN_GROUPS' | 'UNEVEN_GROUPS';

export interface DesignGroup {
  /** 1-based group number. */
  group: number;
  /** Indexes into the picked videos, in playback order. */
  order: number[];
  /** The same order as labels, for example ['A', 'C', 'B']. */
  labels: string[];
}

export interface DesignPlan {
  /** k: videos per participant. */
  videoCount: number;
  /** K = f(k) = k!. */
  groupCount: number;
  expectedParticipants: number;
  /** ⌈M / K⌉. */
  quotaPerGroup: number;
  /** quotaPerGroup × K, at least M. */
  totalCapacity: number;
  warnings: DesignWarning[];
  groups: DesignGroup[];
}

export type DesignPlanResult =
  | { ok: true; plan: DesignPlan }
  | { ok: false; error: 'VIDEO_COUNT_OUT_OF_RANGE' | 'EXPECTED_PARTICIPANTS_INVALID' };

export function factorial(n: number) {
  let result = 1;
  for (let value = 2; value <= n; value += 1) result *= value;
  return result;
}

export function videoLabel(index: number) {
  return String.fromCharCode(65 + index);
}

/** Every ordering of 0…k−1, in lexicographic order. */
export function permutations(k: number): number[][] {
  if (k <= 0) return [[]];
  const result: number[][] = [];
  const walk = (prefix: number[], rest: number[]) => {
    if (!rest.length) {
      result.push(prefix);
      return;
    }
    rest.forEach((value, index) => walk([...prefix, value], [...rest.slice(0, index), ...rest.slice(index + 1)]));
  };
  walk([], Array.from({ length: k }, (_, index) => index));
  return result;
}

export function planCounterbalancedDesign(videoCount: number, expectedParticipants: number): DesignPlanResult {
  if (!Number.isSafeInteger(videoCount) || videoCount < MIN_DESIGN_VIDEOS || videoCount > MAX_DESIGN_VIDEOS) {
    return { ok: false, error: 'VIDEO_COUNT_OUT_OF_RANGE' };
  }
  if (!Number.isSafeInteger(expectedParticipants) || expectedParticipants < 1
    || expectedParticipants > MAX_EXPECTED_PARTICIPANTS) {
    return { ok: false, error: 'EXPECTED_PARTICIPANTS_INVALID' };
  }
  const groupCount = factorial(videoCount);
  const quotaPerGroup = Math.ceil(expectedParticipants / groupCount);
  const warnings: DesignWarning[] = [];
  if (expectedParticipants < groupCount) warnings.push('FEWER_PARTICIPANTS_THAN_GROUPS');
  else if (expectedParticipants % groupCount !== 0) warnings.push('UNEVEN_GROUPS');
  return {
    ok: true,
    plan: {
      videoCount,
      groupCount,
      expectedParticipants,
      quotaPerGroup,
      totalCapacity: quotaPerGroup * groupCount,
      warnings,
      groups: permutations(videoCount).map((order, index) => ({
        group: index + 1,
        order,
        labels: order.map(videoLabel),
      })),
    },
  };
}

/**
 * A stable UUID for a media source (for example `gdrive:<fileId>`), so the same video has the
 * same `videoId` in every group and every design. SHA-256 based, formatted as a version-8 UUID.
 */
export async function stableVideoId(source: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))).slice(0, 16);
  digest[6] = (digest[6] & 0x0f) | 0x80;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface DesignVideo {
  label: string;
  videoId: string;
  name: string;
  title: string;
  provider: 'gdrive' | 'url';
  fileId: string | null;
  url: string | null;
  mimeType: string;
  sizeBytes: number;
  durationSeconds: number;
  md5: string;
}

export interface DesignCombination {
  id: string;
  group: number;
  labels: string[];
  title: string;
  description: string;
  packageId: string;
  quota: number;
  totalDurationSeconds: number;
  /** The design's videos in this group's playback order, with `sequence` 0…k−1. */
  videos: Array<DesignVideo & { sequence: number }>;
  /** Stored as `combination_versions.manifest` (media package contract v2). */
  manifest: Record<string, unknown>;
}

/** Title of a generated video: the file name without its extension. */
export function titleFromFileName(name: string) {
  return name.replace(/\.[A-Za-z0-9]{2,5}$/, '').trim() || name;
}

/** One combination per group of the plan, ready to insert (or to add to the demo store). */
export function buildDesignCombinations(input: {
  designId: string;
  title: string;
  plan: DesignPlan;
  videos: DesignVideo[];
  newId: () => string;
}): DesignCombination[] {
  const legend = input.videos.map((video) => `${video.label} = ${video.title}`).join('; ');
  return input.plan.groups.map((group) => {
    const id = input.newId();
    const packageId = `cb-${input.designId.slice(0, 8)}-g${group.group}-v1`;
    const videos = group.order.map((index, sequence) => ({ ...input.videos[index], sequence }));
    return {
      id,
      group: group.group,
      labels: group.labels,
      title: `${input.title} · G${group.group}: ${group.labels.join('→')}`.slice(0, 180),
      description: `Counterbalanced design ${input.designId}. ${legend}`.slice(0, 1000),
      packageId,
      quota: input.plan.quotaPerGroup,
      totalDurationSeconds: videos.reduce((sum, video) => sum + video.durationSeconds, 0),
      videos,
      manifest: {
        schemaVersion: 2,
        combinationId: id,
        contentVersion: 1,
        packageId,
        design: { designId: input.designId, group: group.group, order: group.labels },
        videos: videos.map((video) => ({
          videoId: video.videoId,
          sequence: video.sequence,
          title: video.title,
          source: video.provider === 'gdrive'
            ? { provider: 'gdrive', fileId: video.fileId }
            : { provider: 'url', url: video.url },
          mimeType: video.mimeType,
          durationSeconds: video.durationSeconds,
          sizeBytes: video.sizeBytes,
          integrity: { algorithm: 'md5', md5: video.md5 },
        })),
      },
    };
  });
}
