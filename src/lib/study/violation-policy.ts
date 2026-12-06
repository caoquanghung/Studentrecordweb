/**
 * Grace-period policy for strict-period violations (spec C-09 revised 2026-12-06).
 *
 * The first incident in a rule group pauses playback and gives the participant a grace period to
 * restore the correct state; a second incident in the same group, or not recovering in time,
 * invalidates the attempt. One user action often fires several events at once (switching tabs
 * fires blur, visibilitychange and a fullscreen exit), so every event that arrives while an
 * incident is open joins that incident instead of counting as a repeat.
 *
 * Pure: no browser APIs, so the runtime and unit tests share it.
 */

export type ViolationGroup = 'focus' | 'fullscreen' | 'network';

/** Reason codes that belong to a grace group; anything else is handled outside this policy. */
const GROUP_BY_REASON: Record<string, ViolationGroup> = {
  'page-hidden': 'focus',
  'window-blurred': 'focus',
  'focus-lost': 'focus',
  'fullscreen-exited': 'fullscreen',
  'connection-lost': 'network',
};

export function violationGroup(reason: string): ViolationGroup | null {
  return GROUP_BY_REASON[reason] ?? null;
}

export interface GracePolicy {
  /** Grace period for the focus and fullscreen groups (default 5 s). */
  graceMs: number;
  /** Grace period for the network group (default 15 s, owner decision Q5). */
  networkGraceMs: number;
  /** Warnings allowed per group and attempt before an incident invalidates (default 1). */
  warningsPerGroup: number;
}

export interface Incident {
  groups: ViolationGroup[];
  reasons: string[];
  startedAt: number;
  deadline: number;
}

export interface ViolationState {
  warned: Partial<Record<ViolationGroup, number>>;
  incident: Incident | null;
}

export const initialViolationState = (): ViolationState => ({ warned: {}, incident: null });

function graceFor(group: ViolationGroup, policy: GracePolicy) {
  return group === 'network' ? policy.networkGraceMs : policy.graceMs;
}

export type ViolationEffect =
  | { kind: 'warn'; incident: Incident }
  | { kind: 'join'; incident: Incident }
  | { kind: 'invalidate'; reason: string };

/** A violation in `group` at time `now`: open an incident, join the open one, or invalidate. */
export function onViolation(
  state: ViolationState,
  group: ViolationGroup,
  reason: string,
  now: number,
  policy: GracePolicy,
): { state: ViolationState; effect: ViolationEffect } {
  const incident = state.incident;
  if (incident?.groups.includes(group)) {
    const reasons = incident.reasons.includes(reason) ? incident.reasons : [...incident.reasons, reason];
    const joined = { ...incident, reasons };
    return { state: { ...state, incident: joined }, effect: { kind: 'join', incident: joined } };
  }
  if ((state.warned[group] ?? 0) >= policy.warningsPerGroup) {
    return { state: { ...state, incident: null }, effect: { kind: 'invalidate', reason: `${reason}-repeat` } };
  }
  const warned = { ...state.warned, [group]: (state.warned[group] ?? 0) + 1 };
  const deadline = now + graceFor(group, policy);
  if (incident) {
    const joined: Incident = {
      groups: [...incident.groups, group],
      reasons: [...incident.reasons, reason],
      startedAt: incident.startedAt,
      deadline: Math.max(incident.deadline, deadline),
    };
    return { state: { warned, incident: joined }, effect: { kind: 'join', incident: joined } };
  }
  const opened: Incident = { groups: [group], reasons: [reason], startedAt: now, deadline };
  return { state: { warned, incident: opened }, effect: { kind: 'warn', incident: opened } };
}

export type TickEffect =
  | { kind: 'none' }
  | { kind: 'recovered'; incident: Incident; recoveredAfterMs: number }
  | { kind: 'invalidate'; reason: string };

/** Called periodically while an incident is open: recover when every condition is right again. */
export function onTick(state: ViolationState, now: number, conditionsOk: boolean): { state: ViolationState; effect: TickEffect } {
  const incident = state.incident;
  if (!incident) return { state, effect: { kind: 'none' } };
  if (conditionsOk) {
    return { state: { ...state, incident: null }, effect: { kind: 'recovered', incident, recoveredAfterMs: now - incident.startedAt } };
  }
  if (now >= incident.deadline) {
    return { state: { ...state, incident: null }, effect: { kind: 'invalidate', reason: `not-recovered-${incident.groups.join('-')}` } };
  }
  return { state, effect: { kind: 'none' } };
}

/** Participant-facing instruction for each group while the warning is shown. */
export const GROUP_INSTRUCTIONS: Record<ViolationGroup, { title: string; action: string }> = {
  focus: { title: 'Bạn đã rời khỏi cửa sổ study', action: 'Quay lại cửa sổ này (không chuyển tab, ứng dụng hay desktop khác).' },
  fullscreen: { title: 'Bạn đã thoát chế độ toàn màn hình', action: 'Bấm "Vào lại toàn màn hình".' },
  network: { title: 'Mất kết nối Internet', action: 'Kiểm tra Wi-Fi hoặc cáp mạng; video tiếp tục khi có mạng lại.' },
};

/** C4: why an attempt became invalid, in Vietnamese, for the invalid-attempt screen. */
export function invalidReasonMessage(reason: string | null | undefined): string {
  if (!reason) return 'Phiên xem đã bị gián đoạn.';
  const base = reason.replace(/-repeat$/, '');
  const repeat = reason.endsWith('-repeat') ? ' lần thứ hai (lần đầu bạn đã được cảnh báo)' : '';
  if (reason.startsWith('not-recovered-')) {
    return 'Bạn đã không khắc phục kịp trong thời gian cho phép sau khi được cảnh báo.';
  }
  const messages: Record<string, string> = {
    'page-hidden': `Bạn đã chuyển tab, thu nhỏ cửa sổ hoặc chuyển desktop${repeat}.`,
    'window-blurred': `Cửa sổ study đã mất focus (bạn chuyển sang ứng dụng hoặc màn hình khác)${repeat}.`,
    'focus-lost': `Cửa sổ study đã mất focus (bạn chuyển sang ứng dụng hoặc desktop khác)${repeat}.`,
    'fullscreen-exited': `Bạn đã thoát chế độ toàn màn hình${repeat}.`,
    'connection-lost': `Mất kết nối Internet${repeat}.`,
    'page-reloaded': 'Trang đã được tải lại trong khi đang xem.',
    'page-unloaded': 'Bạn đã rời hoặc đóng trang trong khi đang xem.',
    'unexpected-pause': 'Video bị dừng và không thể tự phát tiếp.',
    'seeking-detected': 'Vị trí video bị thay đổi và không thể khôi phục.',
    'rate-changed': 'Tốc độ phát bị thay đổi và không thể khôi phục.',
    'buffering-timeout': 'Video tải quá chậm (mạng yếu) nên bị dừng quá lâu.',
    'startup-timeout': 'Video không bắt đầu phát được trong thời gian cho phép.',
    'media-error': 'Trình duyệt không phát được video.',
    'heartbeat-rejected': 'Máy chủ không còn nhận phiên này (có thể đã mở ở tab khác hoặc mất kết nối quá lâu).',
    'connection_timeout': 'Máy chủ mất liên lạc với trình duyệt quá lâu.',
    'telemetry-sync-failed': 'Không gửi được dữ liệu xem lên máy chủ.',
    'coverage-incomplete': 'Dữ liệu cho thấy video không được xem liên tục từ đầu đến cuối.',
    'auto-advance-failed': 'Không tự chuyển được sang video tiếp theo.',
    'start-failed': 'Không bắt đầu được phiên xem.',
    admin_reset: 'Nhóm nghiên cứu đã đặt lại lần xem này.',
    admin_reassigned: 'Nhóm nghiên cứu đã cấp cho bạn playlist khác.',
  };
  return messages[base] ?? `Phiên xem đã bị gián đoạn (mã: ${reason}).`;
}
