/**
 * Developer debug mode (STUDENTWEB_DEV_MODE, enabled and guarded on the server in config.ts).
 *
 * The browser only learns about it through `status.policy.devMode`; nothing here can turn it
 * on. It offers two things:
 * - per-rule bypass of the client-side invalidation triggers (BR-8.2, BR-8.3), which then log
 *   the violation instead of invalidating the attempt;
 * - sample answers that submit the consent, pre-study and post-study forms through the normal
 *   validated APIs, so automated testers can focus on playback.
 *
 * Server-side checks are not relaxed: lease, control version, purge, viewing coverage and the
 * completion checks still apply. Pure apart from the guarded storage helpers.
 */

export type DevRule =
  | 'page-hidden'
  | 'window-blurred'
  | 'fullscreen'
  | 'small-screen'
  | 'unexpected-pause'
  | 'seeking-detected'
  | 'rate-changed'
  | 'startup-timeout'
  | 'buffering-timeout'
  | 'offline';

export interface DevRuleInfo {
  id: DevRule;
  label: string;
  /** Consequence that remains even when the rule is bypassed. */
  note?: string;
}

export const DEV_RULES: readonly DevRuleInfo[] = [
  { id: 'page-hidden', label: 'Ẩn tab / thu nhỏ cửa sổ' },
  { id: 'window-blurred', label: 'Cửa sổ mất focus (mở DevTools, click app khác)' },
  { id: 'fullscreen', label: 'Thoát fullscreen; cho phép Start khi không vào được fullscreen' },
  { id: 'small-screen', label: 'Cửa sổ nhỏ hơn 800×550 khi Start' },
  { id: 'unexpected-pause', label: 'Tạm dừng video', note: 'Lease vẫn chạy nhờ heartbeat; thời gian dừng được tính vào thời gian xem.' },
  { id: 'seeking-detected', label: 'Tua video', note: 'Server vẫn kiểm tra coverage: đoạn tua dài hơn STUDY_MAX_COVERAGE_GAP_SECONDS làm attempt bị huỷ khi hết playlist.' },
  { id: 'rate-changed', label: 'Đổi tốc độ phát', note: 'Server vẫn yêu cầu thời gian thực ≥ STUDY_MIN_PLAYBACK_RATIO × tổng thời lượng.' },
  { id: 'startup-timeout', label: 'Chờ khung hình đầu quá lâu' },
  { id: 'buffering-timeout', label: 'Buffering giữa chừng quá lâu' },
  { id: 'offline', label: 'Trình duyệt báo offline', note: 'Nếu mất mạng lâu hơn lease, server vẫn huỷ attempt.' },
];

/** Invalidations that dev mode never bypasses, because the server would reject the attempt anyway. */
export const DEV_FIXED_RULES = [
  'Tải lại trang (page-reloaded) và rời trang (page-unloaded)',
  'Heartbeat bị từ chối hoặc mất quá một lease',
  'Lỗi media, lỗi đồng bộ telemetry, thiếu coverage',
] as const;

/**
 * Which point of view an admin tests from (owner 2026-12-06). Chosen before Start and fixed for the
 * attempt, because the server snapshots it:
 * - `participant`: every rule applies exactly as for a real participant;
 * - `developer`: ticked client rules are only logged, and the server skips viewing coverage and the
 *   playback-time ratio for this attempt, so later steps can be reached quickly.
 */
export type DevPerspective = 'participant' | 'developer';

export const DEV_PERSPECTIVES: readonly { id: DevPerspective; label: string; description: string }[] = [
  {
    id: 'participant',
    label: 'Góc nhìn participant',
    description: 'Mọi quy tắc áp dụng như với participant thật: vi phạm sẽ huỷ phiên, server kiểm tra coverage và thời gian xem.',
  },
  {
    id: 'developer',
    label: 'Góc nhìn nhà phát triển',
    description: 'Bỏ qua các quy tắc đã chọn, cho tua và đổi tốc độ; server bỏ qua coverage và thời gian xem cho lần chạy này.',
  },
];

export function isDevPerspective(value: unknown): value is DevPerspective {
  return value === 'participant' || value === 'developer';
}

/**
 * The perspective a new attempt runs under. Only dev-mode users choose one (default `participant`);
 * anyone else gets null and always runs under the real rules, whatever the request says.
 */
export function resolvePerspective(devModeUser: boolean, requested: DevPerspective | null | undefined): DevPerspective | null {
  if (!devModeUser) return null;
  return requested === 'developer' ? 'developer' : 'participant';
}

/** Whether a broken rule is only logged: never from the participant perspective. */
export function bypassAllowed(perspective: DevPerspective | null | undefined, rules: ReadonlySet<DevRule>, rule: DevRule) {
  return perspective === 'developer' && rules.has(rule);
}

const PERSPECTIVE_KEY = 'studentweb-dev-perspective';

/** The `devPerspective` query parameter wins, then the saved choice; null until the admin chooses. */
export function loadDevPerspective(search: string): DevPerspective | null {
  const fromQuery = new URLSearchParams(search).get('devPerspective');
  if (isDevPerspective(fromQuery)) {
    saveDevPerspective(fromQuery);
    return fromQuery;
  }
  try {
    const saved = window.localStorage.getItem(PERSPECTIVE_KEY);
    return isDevPerspective(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function saveDevPerspective(perspective: DevPerspective) {
  try {
    window.localStorage.setItem(PERSPECTIVE_KEY, perspective);
  } catch {
    // Storage can be unavailable; the choice then lasts for this page only.
  }
}

const RULE_IDS = new Set<string>(DEV_RULES.map((rule) => rule.id));
const STORAGE_KEY = 'studentweb-dev-bypass';

export function isDevRule(value: string): value is DevRule {
  return RULE_IDS.has(value);
}

/** Parses `all`, `none` or a comma-separated list of rule IDs; unknown IDs are ignored. */
export function parseDevBypass(value: string | null | undefined): Set<DevRule> | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (trimmed === 'all') return new Set(DEV_RULES.map((rule) => rule.id));
  if (trimmed === '' || trimmed === 'none') return new Set();
  return new Set(trimmed.split(',').map((item) => item.trim()).filter(isDevRule));
}

/** Initial bypass set: the `devBypass` query parameter wins, then the saved choice. */
export function loadDevBypass(search: string): Set<DevRule> {
  const fromQuery = parseDevBypass(new URLSearchParams(search).get('devBypass'));
  if (fromQuery) {
    saveDevBypass(fromQuery);
    return fromQuery;
  }
  try {
    return parseDevBypass(window.localStorage.getItem(STORAGE_KEY)) ?? new Set();
  } catch {
    return new Set();
  }
}

export function saveDevBypass(rules: ReadonlySet<DevRule>) {
  try {
    window.localStorage.setItem(STORAGE_KEY, [...rules].join(',') || 'none');
  } catch {
    // Storage can be unavailable (private window); the choice then lasts for this page only.
  }
}

/**
 * Highest playback rate that still passes the server checks:
 * - completion needs wall time ≥ ratio × duration, so rate ≤ 1 / ratio;
 * - `timeupdate` can be ~250 ms apart, so a checkpoint step (rate × 0.25 s) must stay below the coverage gap.
 */
export function maxServerSafeRate(minimumPlaybackRatio?: number, maxCoverageGapSeconds?: number) {
  const byRatio = minimumPlaybackRatio && minimumPlaybackRatio > 0 ? 1 / minimumPlaybackRatio : 1;
  const byGap = maxCoverageGapSeconds && maxCoverageGapSeconds > 0 ? maxCoverageGapSeconds / 0.25 : 1;
  return Math.max(1, Math.min(byRatio, byGap));
}

const MUTE_KEY = 'studentweb-dev-mute';

/**
 * Whether dev mode plays videos muted. Browsers without an audio output (automated or
 * sandboxed runs) can stall unmuted playback at 0 s, while muted playback advances.
 * The `devMute=1|0` query parameter wins, then the saved choice.
 */
export function loadDevMute(search: string) {
  const fromQuery = new URLSearchParams(search).get('devMute');
  if (fromQuery === '1' || fromQuery === '0') {
    saveDevMute(fromQuery === '1');
    return fromQuery === '1';
  }
  try {
    return window.localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveDevMute(muted: boolean) {
  try {
    window.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // See saveDevBypass.
  }
}

/** Seconds left to play after "seek to end", so the video still reaches `ended` on its own. */
export const DEV_SEEK_END_LEAD_SECONDS = 1;

/** Target time for "seek to end": just before the end, never backwards and never negative. */
export function devSeekEndTarget(currentTime: number, duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const target = Math.max(0, duration - DEV_SEEK_END_LEAD_SECONDS);
  return target > currentTime ? target : null;
}

/** Whether skipping from `from` to `to` still passes the server's viewing-coverage gap check. */
export function seekPassesCoverage(from: number, to: number, maxCoverageGapSeconds?: number) {
  return to - from <= (maxCoverageGapSeconds ?? 5);
}

export const DEV_CONSENT_NAME = 'Dev Tester';

/** Valid for preStudyAnswers() in validation.ts. */
export const DEV_PRE_STUDY_ANSWERS: Readonly<Record<string, string>> = {
  age: '21',
  gender: 'prefer-not',
  education: 'undergraduate',
  major: 'Dev mode autofill',
  familiarity: '3',
  priorStudy: 'no',
  videoFrequency: 'weekly',
  languageComfort: '4',
  supportNeeds: 'Dev mode autofill',
};

/** Valid for postStudyAnswers() in validation.ts. */
export const DEV_POST_STUDY_ANSWERS: Readonly<Record<string, string>> = {
  understanding: '4',
  mentalDemand: '4',
  effort: '4',
  focusEase: '4',
  visualClarity: '4',
  audioClarity: '4',
  satisfaction: '4',
  pace: 'about-right',
  technicalProblem: 'no',
  distraction: 'no',
  helped: 'Dev mode autofill',
  improve: 'Dev mode autofill',
};

/** Form timing for autofilled submissions; `devAutofill` marks the stored record. */
export function devTiming(timing: Record<string, unknown> = {}) {
  return { ...timing, devAutofill: true };
}
