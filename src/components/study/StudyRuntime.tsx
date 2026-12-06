'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { StudyApiError, studyClient } from '@/lib/study/client';
import { checkStreamingReadiness } from '@/lib/study/readiness-client';
import {
  enqueueTelemetry,
  flushAllTelemetry,
  flushTelemetry,
  purgeOtherTelemetryQueues,
  purgeTelemetryQueue,
} from '@/lib/study/telemetry-client';
import {
  clearPreparedPackage,
  getPreparedVideoUrl,
  hasPreparedPackage,
  preparedPackageEvidence,
  restorePreparedPackage,
} from '@/lib/study/local-package';
import {
  DEV_PERSPECTIVES,
  DEV_RULES,
  bypassAllowed,
  loadDevPerspective,
  saveDevPerspective,
  type DevPerspective,
  loadDevBypass,
  devSeekEndTarget,
  loadDevMute,
  maxServerSafeRate,
  saveDevBypass,
  saveDevMute,
  type DevRule,
} from '@/lib/study/dev-mode';
import {
  GROUP_INSTRUCTIONS,
  initialViolationState,
  invalidReasonMessage,
  onTick,
  onViolation,
  violationGroup,
  type Incident,
  type ViolationState,
} from '@/lib/study/violation-policy';
import type { SourceMode, StudyStatus, StudyVideo, TelemetryEvent } from '@/types/study';
import { Countdown } from './Countdown';
import { DevPanel, type DevActions, type DevLogEntry, type DevSnapshot } from './DevPanel';
import { PostStudyForm } from './PostStudyForm';
import styles from './StudyRuntime.module.css';

type RuntimePhase = 'loading' | 'ready' | 'watching' | 'post-study' | 'invalid' | 'error';
type Authority = { attemptId: string; controlVersion: number };

/** C2: everything a participant confirms before Start (each box is required). */
const READY_CHECKLIST = [
  'Tôi đã bật chế độ Không làm phiền / Tập trung (macOS: Trung tâm điều khiển → Tập trung) và tắt thông báo.',
  'Tôi đã đóng các ứng dụng gây xao nhãng, kiểm tra âm thanh và sẵn sàng hoàn thành liên tục.',
  'Máy đã cắm sạc, hoặc pin đủ cho toàn bộ phiên.',
  'Tôi sẽ không bấm sang màn hình phụ, ứng dụng hay desktop khác cho tới khi gửi khảo sát cuối.',
] as const;

/** C6: remaining viewing time of the playlist, in whole minutes. */
function remainingMinutes(videos: readonly StudyVideo[], index: number, progress: number) {
  const current = videos[index];
  if (!current) return 0;
  const later = videos.slice(index + 1).reduce((sum, video) => sum + video.durationSeconds, 0);
  return Math.max(1, Math.ceil((Math.max(0, current.durationSeconds - progress) + later) / 60));
}

/** Start buffering the next video this many seconds before the current one ends. */
const PRELOAD_LEAD_SECONDS = 30;

/**
 * Retries transient failures (network, 5xx, 429) with exponential backoff: about 15 s
 * over 5 tries, which the 5 s heartbeat keeps inside the server lease. Business errors
 * (4xx) and local failures are not retried. `stopped` aborts once the attempt is invalid.
 */
async function retryTransient<T>(operation: () => Promise<T>, stopped: () => boolean, tries = 5) {
  let delayMs = 1000;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (cause) {
      const transient = cause instanceof StudyApiError && cause.transient;
      if (!transient || attempt >= tries || stopped()) throw cause;
      await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      delayMs = Math.min(delayMs * 2, 8000);
    }
  }
}

export function StudyRuntime({ initialSourceMode }: { initialSourceMode: SourceMode }) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const armedRef = useRef(false);
  const internalMediaChangeRef = useRef(false);
  const invalidatingRef = useRef(false);
  const authorityRef = useRef<Authority | null>(null);
  const sequenceRef = useRef(0);
  const acknowledgedRef = useRef(0);
  const startedAtRef = useRef(0);
  const lastCheckpointRef = useRef(-1);
  const bufferingTimerRef = useRef<number | null>(null);
  /** Monotonic time of the last heartbeat the server accepted (or of attempt start). */
  const lastHeartbeatOkRef = useRef(0);
  /** Whether the current video has produced its first `playing` event; before that, startup grace applies. */
  const playbackStartedRef = useRef(false);
  const phaseRef = useRef<RuntimePhase>('loading');
  const [preloadNext, setPreloadNext] = useState(false);
  const [startStage, setStartStage] = useState('');
  /** The reservation deadline passed while the confirmation screen was open. */
  const [reservationExpired, setReservationExpired] = useState(false);
  const markReservationExpired = useCallback(() => setReservationExpired(true), []);
  const [status, setStatus] = useState<StudyStatus | null>(null);
  const [phase, setPhase] = useState<RuntimePhase>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Set when this page opens on an assignment whose previous attempt was invalidated (BR-9.4). */
  const [retrying, setRetrying] = useState(false);
  const [videoIndex, setVideoIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  /** Developer debug mode (server-enabled only, see lib/study/dev-mode.ts). */
  const devModeRef = useRef(false);
  const devBypassRef = useRef<ReadonlySet<DevRule>>(new Set());
  const devRateRef = useRef(1);
  const devMutedRef = useRef(false);
  const [devMuted, setDevMuted] = useState(false);
  const devLogIdRef = useRef(0);
  const [devBypass, setDevBypass] = useState<ReadonlySet<DevRule>>(() => new Set());
  const [devLog, setDevLog] = useState<DevLogEntry[]>([]);

  /** Grace-period policy (spec C-09 revised): open incident, warnings per group, warning overlay. */
  const violationStateRef = useRef<ViolationState>(initialViolationState());
  const [incident, setIncident] = useState<Incident | null>(null);
  const [clock, setClock] = useState(0);
  const incidentTimerRef = useRef<number | null>(null);
  const titleTimerRef = useRef<number | null>(null);
  const originalTitleRef = useRef('');
  /** The video was paused by the warning itself, so its pause event is not a violation. */
  const warningPausedRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  const beepsLeftRef = useRef(0);
  const lastBeepRef = useRef(0);
  const policyRef = useRef<StudyStatus['policy']>(undefined);
  /** Media time of the last normal progress; an unintended seek is reverted to it (spec C-13). */
  const lastGoodTimeRef = useRef(0);
  const seekGuardRef = useRef(false);
  /** Reason code of the invalidation this tab performed, explained on the invalid screen (C4). */
  const [invalidReason, setInvalidReason] = useState<string | null>(null);
  const recordRef = useRef<(eventType: string, payload?: Record<string, unknown>) => Promise<void>>(async () => undefined);
  /** C2: pre-start checklist, every item must be ticked. */
  const [checks, setChecks] = useState<boolean[]>([false, false, false, false]);
  const confirmed = checks.every(Boolean);
  useEffect(() => { policyRef.current = status?.policy; }, [status?.policy]);

  /**
   * Test perspective: chosen before Start, then the server's value for the running attempt.
   * Bypasses apply only from the developer perspective (bypassAllowed).
   */
  const perspectiveRef = useRef<DevPerspective | null>(null);
  const [devPerspective, setDevPerspectiveState] = useState<DevPerspective | null>(null);
  const applyPerspective = useCallback((value: DevPerspective | null) => {
    perspectiveRef.current = value;
    setDevPerspectiveState(value);
  }, []);
  const devBypasses = useCallback((rule: DevRule) => (
    devModeRef.current && bypassAllowed(perspectiveRef.current, devBypassRef.current, rule)
  ), []);

  const logDev = useCallback((reason: string, bypassed: boolean) => {
    if (!devModeRef.current) return;
    console.info(`[dev mode] ${bypassed ? 'bypassed' : 'invalidating'}: ${reason}`);
    devLogIdRef.current += 1;
    const entry = { id: devLogIdRef.current, at: new Date().toLocaleTimeString(), reason, bypassed };
    setDevLog((current) => [...current.slice(-99), entry]);
  }, []);

  const updateDevBypass = useCallback((next: ReadonlySet<DevRule>) => {
    devBypassRef.current = next;
    setDevBypass(next);
    saveDevBypass(next);
  }, []);

  const transition = useCallback((next: RuntimePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearBufferingTimer = useCallback(() => {
    if (bufferingTimerRef.current !== null) {
      window.clearTimeout(bufferingTimerRef.current);
      bufferingTimerRef.current = null;
    }
  }, []);

  /** Hides the warning and stops its timers, title flashing and beeps. */
  const clearIncidentUi = useCallback(() => {
    if (incidentTimerRef.current !== null) { window.clearInterval(incidentTimerRef.current); incidentTimerRef.current = null; }
    if (titleTimerRef.current !== null) { window.clearInterval(titleTimerRef.current); titleTimerRef.current = null; }
    if (originalTitleRef.current) { document.title = originalTitleRef.current; originalTitleRef.current = ''; }
    beepsLeftRef.current = 0;
    setIncident(null);
  }, []);

  const invalidate = useCallback(async (reason: string) => {
    const authority = authorityRef.current;
    if (!authority || invalidatingRef.current || phaseRef.current === 'invalid') return;
    logDev(reason, false);
    setInvalidReason(reason);
    clearIncidentUi();
    violationStateRef.current = initialViolationState();
    warningPausedRef.current = false;
    invalidatingRef.current = true;
    armedRef.current = false;
    clearBufferingTimer();
    videoRef.current?.pause();
    transition('invalid');
    try {
      // Send the server request synchronously, before any await: during page unload this
      // handler may get no further turn, and keepalive lets the request outlive the page.
      const serverInvalidation = studyClient.invalidate(authority.attemptId, authority.controlVersion, reason);
      await purgeTelemetryQueue(authority.attemptId).catch(() => undefined);
      setStatus(await serverInvalidation);
    } catch {
      // The short server lease is the fallback when this best-effort request cannot arrive.
    } finally {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    }
  }, [clearBufferingTimer, clearIncidentUi, logDev, transition]);

  /** A short, quiet beep (owner decision Q4) for a warning the participant may not be looking at. */
  const beep = useCallback(() => {
    const context = audioRef.current;
    if (!context) return;
    try {
      void context.resume();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 880;
      gain.gain.value = 0.05;
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.18);
    } catch {
      // Audio is a hint only.
    }
  }, []);

  /** Every condition the strict period requires (bypassed rules count as satisfied in dev mode). */
  const conditionsOk = useCallback(() => {
    const focusOk = (document.visibilityState === 'visible' || devBypasses('page-hidden'))
      && (document.hasFocus() || devBypasses('window-blurred'));
    const fullscreenOk = Boolean(document.fullscreenElement) || devBypasses('fullscreen');
    const networkOk = navigator.onLine || devBypasses('offline');
    return focusOk && fullscreenOk && networkOk;
  }, [devBypasses]);

  /** Plays again after a recovered incident, if the warning paused the video. */
  const resumeAfterWarning = useCallback(() => {
    const video = videoRef.current;
    const pausedByWarning = warningPausedRef.current;
    warningPausedRef.current = false;
    if (!pausedByWarning || !video || video.ended || phaseRef.current !== 'watching') return;
    void video.play().catch(() => { void invalidate('unexpected-pause'); });
  }, [invalidate]);

  /** Runs while an incident is open: recovery, timeout, and the beep for an unseen warning. */
  const tickIncident = useCallback(() => {
    const now = performance.now();
    const { state, effect } = onTick(violationStateRef.current, now, conditionsOk());
    violationStateRef.current = state;
    setClock(now);
    if (effect.kind === 'recovered') {
      clearIncidentUi();
      logDev(`recovered:${effect.incident.groups.join('+')}`, true);
      void recordRef.current('rule_recovered', { groups: effect.incident.groups, recoveredAfterMs: Math.round(effect.recoveredAfterMs) });
      resumeAfterWarning();
    } else if (effect.kind === 'invalidate') {
      void invalidate(effect.reason);
    } else if (beepsLeftRef.current > 0 && now - lastBeepRef.current >= 1500
      && (document.visibilityState !== 'visible' || !document.hasFocus())) {
      beepsLeftRef.current -= 1;
      lastBeepRef.current = now;
      beep();
    }
  }, [beep, clearIncidentUi, conditionsOk, invalidate, logDev, resumeAfterWarning]);

  /**
   * play() that tolerates a bypassed dev-mode pause: pausing before play() settles rejects it
   * with AbortError, which would otherwise read as a start or auto-advance failure.
   */
  const playVideo = useCallback(async (video: HTMLVideoElement) => {
    try {
      await video.play();
    } catch (cause) {
      const interrupted = cause instanceof DOMException && cause.name === 'AbortError';
      // A warning that pauses the video (C-09 revised) also interrupts a pending play(); playback
      // resumes when the participant recovers, so that is not a start failure.
      if (!interrupted || !(devBypasses('unexpected-pause') || warningPausedRef.current)) throw cause;
      logDev('play-interrupted', true);
    }
  }, [devBypasses, logDev]);

  /**
   * A strict-period rule was broken. Developer-perspective bypasses only log it; focus, fullscreen
   * and network incidents get one warning per group (C-09 revised); anything else invalidates.
   */
  const violation = useCallback((rule: DevRule, reason: string) => {
    if (!armedRef.current) return;
    if (devBypasses(rule)) {
      logDev(reason, true);
      return;
    }
    const group = violationGroup(reason);
    if (!group) {
      void invalidate(reason);
      return;
    }
    const policy = policyRef.current;
    const previousGroups = violationStateRef.current.incident?.groups.length ?? 0;
    const now = performance.now();
    const { state, effect } = onViolation(violationStateRef.current, group, reason, now, {
      graceMs: (policy?.violationGraceSeconds ?? 5) * 1000,
      networkGraceMs: (policy?.networkGraceSeconds ?? 15) * 1000,
      warningsPerGroup: policy?.violationWarningsPerGroup ?? 1,
    });
    violationStateRef.current = state;
    if (effect.kind === 'invalidate') {
      void invalidate(effect.reason);
      return;
    }
    setIncident(effect.incident);
    setClock(now);
    if (effect.incident.groups.length > previousGroups) {
      logDev(`warning:${reason}`, true);
      void recordRef.current('rule_warning', { groups: effect.incident.groups, reasons: effect.incident.reasons });
    }
    if (effect.kind !== 'warn') return;
    const video = videoRef.current;
    if (video && !video.paused && !video.ended) {
      warningPausedRef.current = true;
      video.pause();
    }
    clearBufferingTimer();
    originalTitleRef.current = document.title;
    let flip = false;
    titleTimerRef.current = window.setInterval(() => {
      const left = Math.max(0, Math.ceil(((violationStateRef.current.incident?.deadline ?? 0) - performance.now()) / 1000));
      flip = !flip;
      document.title = flip ? `⚠ Quay lại trong ${left} giây` : originalTitleRef.current;
    }, 700);
    beepsLeftRef.current = 3;
    lastBeepRef.current = 0;
    incidentTimerRef.current = window.setInterval(tickIncident, 250);
  }, [clearBufferingTimer, devBypasses, invalidate, logDev, tickIncident]);

  function createEvent(eventType: string, payload: Record<string, unknown> = {}): TelemetryEvent {
    sequenceRef.current += 1;
    return {
      eventId: crypto.randomUUID(),
      sequence: sequenceRef.current,
      eventType,
      clientWallTime: new Date().toISOString(),
      clientMonotonicMs: Math.max(0, performance.now() - startedAtRef.current),
      payload,
    };
  }

  async function record(eventType: string, payload?: Record<string, unknown>) {
    const authority = authorityRef.current;
    if (!authority || !armedRef.current || invalidatingRef.current) return;
    try {
      await enqueueTelemetry(authority.attemptId, createEvent(eventType, payload));
    } catch {
      await invalidate('telemetry-queue-failed');
    }
  }
  // Stable callbacks (violation, tickIncident) reach the current `record` through this ref.
  useEffect(() => { recordRef.current = record; });

  useEffect(() => {
    let current = true;
    studyClient.status().then(async (next) => {
      if (!current) return;
      setStatus(next);
      if (next.policy?.devMode) {
        devModeRef.current = true;
        applyPerspective(loadDevPerspective(window.location.search));
        const initial = loadDevBypass(window.location.search);
        devBypassRef.current = initial;
        setDevBypass(initial);
        devMutedRef.current = loadDevMute(window.location.search);
        setDevMuted(devMutedRef.current);
      }
      if (next.completed) {
        router.replace('/study/complete');
        return;
      }
      if (next.attempt?.status === 'watching' || next.attempt?.status === 'post_study') {
        authorityRef.current = {
          attemptId: next.attempt.id,
          controlVersion: next.attempt.controlVersion,
        };
        await purgeTelemetryQueue(next.attempt.id).catch(() => undefined);
        if (current) await invalidate('page-reloaded');
        return;
      }
      if (!next.assignment || next.assignment.status === 'released' || !next.combination) {
        router.replace('/');
        return;
      }
      // A package stored in OPFS survives reloads; restore it before requiring a re-import.
      if (initialSourceMode === 'zip') {
        await restorePreparedPackage(next.participantId ?? '', next.combination.id, next.combination.version)
          .catch(() => false);
        if (!current) return;
      }
      if (initialSourceMode === 'zip'
       && !hasPreparedPackage(next.participantId ?? '', next.combination.id, next.combination.version)) {
        setError('Không tìm thấy package cục bộ đã xác minh trên trình duyệt này. Hãy quay lại bước chuẩn bị để chuẩn bị lại package.');
        transition('error');
        return;
      }
      // An invalid latest attempt does not end the assignment: while it is `retry_required`
      // (deadline not passed, BR-9.4) the participant starts a new attempt from the beginning.
      // Only a non-retryable invalid attempt keeps showing the invalid screen.
      const retryable = next.assignment.status === 'retry_required';
      setRetrying(next.attempt?.status === 'invalid' && retryable);
      transition(next.attempt?.status === 'invalid' && !retryable ? 'invalid' : 'ready');
    }).catch((cause) => {
      if (!current) return;
      setError(cause instanceof Error ? cause.message : 'Không thể tải phiên study.');
      transition('error');
    });
    return () => { current = false; };
  }, [applyPerspective, initialSourceMode, invalidate, router, transition]);

  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState !== 'visible') violation('page-hidden', 'page-hidden');
    };
    const blur = () => violation('window-blurred', 'window-blurred');
    const fullscreen = () => {
      if (!document.fullscreenElement) violation('fullscreen', 'fullscreen-exited');
    };
    const offline = () => violation('offline', 'connection-lost');
    // beforeunload only warns. Invalidating here would revoke the attempt even when the
    // participant answers "Stay"; the actual departure is handled by pagehide.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!armedRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const pageHide = () => { if (armedRef.current) void invalidate('page-unloaded'); };
    // Events alone miss some focus changes (macOS Space switches, Safari in fullscreen), so the
    // window's focus and visibility are also polled while the strict period runs.
    const poll = window.setInterval(() => {
      if (!armedRef.current) return;
      if (document.visibilityState !== 'visible') violation('page-hidden', 'page-hidden');
      else if (!document.hasFocus()) violation('window-blurred', 'focus-lost');
    }, 500);
    document.addEventListener('visibilitychange', hidden);
    document.addEventListener('fullscreenchange', fullscreen);
    window.addEventListener('blur', blur);
    window.addEventListener('offline', offline);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', pageHide);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      document.removeEventListener('fullscreenchange', fullscreen);
      window.removeEventListener('blur', blur);
      window.removeEventListener('offline', offline);
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', pageHide);
      window.clearInterval(poll);
      clearBufferingTimer();
      clearIncidentUi();
    };
  }, [clearBufferingTimer, clearIncidentUi, invalidate, violation]);

  useEffect(() => {
    const authority = authorityRef.current;
    if (!authority || !['watching', 'post-study'].includes(phase)) return;
    const heartbeatSeconds = status?.policy?.heartbeatIntervalSeconds ?? 5;
    const leaseMs = (status?.policy?.connectionTimeoutSeconds ?? 20) * 1000;
    const flushSeconds = status?.policy?.telemetryFlushSeconds ?? 5;
    // A single failed heartbeat is not proof of interruption (spec §8.2): retry transport and
    // server errors, and invalidate only when the server rejects the attempt or no heartbeat
    // has succeeded for a full lease, after which the server lease has expired as well.
    const heartbeat = window.setInterval(() => {
      if (performance.now() - lastHeartbeatOkRef.current > leaseMs) {
        void invalidate('connection-lost');
        return;
      }
      void studyClient.heartbeat(authority.attemptId, authority.controlVersion)
        .then(() => { lastHeartbeatOkRef.current = performance.now(); })
        .catch((cause) => {
          if (cause instanceof StudyApiError && cause.status === 409) void invalidate('heartbeat-rejected');
        });
    }, heartbeatSeconds * 1000);
    const flush = window.setInterval(() => {
      void flushTelemetry(authority.attemptId, authority.controlVersion)
        .then((sequence) => { acknowledgedRef.current = Math.max(acknowledgedRef.current, sequence); })
        .catch(() => undefined);
    }, flushSeconds * 1000);
    return () => {
      window.clearInterval(heartbeat);
      window.clearInterval(flush);
    };
  }, [
    invalidate,
    phase,
    status?.policy?.heartbeatIntervalSeconds,
    status?.policy?.connectionTimeoutSeconds,
    status?.policy?.telemetryFlushSeconds,
  ]);

  /**
   * Readiness evidence expires quickly on the server (STUDY_READINESS_TTL_SECONDS), so it is
   * refreshed right before Start instead of forcing the participant back to preparation.
   * Streaming re-measures the network; a local package re-submits the evidence verified earlier in this tab.
   */
  async function refreshReadiness() {
    const combination = status?.combination;
    if (!combination) throw new Error('Playlist không còn khả dụng.');
    if (initialSourceMode === 'zip') {
      const evidence = preparedPackageEvidence(status?.participantId ?? '', combination.id, combination.version);
      if (!evidence) throw new Error('Video chưa được tải về trình duyệt này. Hãy quay lại bước chuẩn bị.');
      await studyClient.readiness('zip', true, { ...evidence });
      return;
    }
    const metrics = await checkStreamingReadiness(combination, status?.policy);
    await studyClient.readiness('stream', true, metrics);
  }

  async function start() {
    if ((window.innerWidth < 800 || window.innerHeight < 550) && !devBypasses('small-screen')) {
      setError('Màn hình hiện tại quá nhỏ cho phiên study. Vui lòng dùng laptop và mở rộng cửa sổ.');
      return;
    }
    if (!document.documentElement.requestFullscreen && !devBypasses('fullscreen')) {
      setError('Trình duyệt này không hỗ trợ chế độ toàn màn hình bắt buộc.');
      return;
    }
    if (initialSourceMode === 'zip' && status?.combination
      && !hasPreparedPackage(status.participantId ?? '', status.combination.id, status.combination.version)) {
      setError('Video chưa được tải về trình duyệt này. Hãy quay lại bước chuẩn bị.');
      return;
    }
    setBusy(true);
    setError('');
    // Created inside the click so browsers let it play the warning beep later (Q4).
    try { audioRef.current ??= new AudioContext(); } catch { audioRef.current = null; }
    let attemptCreated = false;
    // Names the step that failed so the participant knows whether to retry, re-prepare, or reload.
    let stage = 'Không thể vào chế độ toàn màn hình';
    try {
      // Fullscreen first: it needs the click's transient user activation, which the network calls below would outlast.
      try {
        await document.documentElement.requestFullscreen();
      } catch (cause) {
        // Dev mode can start without fullscreen (automated browsers often refuse it).
        if (!devBypasses('fullscreen')) throw cause;
        logDev('fullscreen-unavailable', true);
      }
      stage = 'Kiểm tra lại nguồn phát không đạt';
      setStartStage(initialSourceMode === 'zip' ? 'Đang xác nhận video đã tải…' : 'Đang kiểm tra lại kết nối…');
      await refreshReadiness();
      stage = 'Server chưa cho phép bắt đầu';
      setStartStage('Đang bắt đầu…');
      const next = await studyClient.start(initialSourceMode, devModeRef.current ? perspectiveRef.current : null);
      if (!next.attempt) throw new Error('Server không trả về attempt hợp lệ.');
      attemptCreated = true;
      // The server's snapshot is authoritative for the rest of this attempt.
      if (devModeRef.current) applyPerspective(next.policy?.devPerspective ?? 'participant');
      stage = 'Không thể phát video';
      authorityRef.current = {
        attemptId: next.attempt.id,
        controlVersion: next.attempt.controlVersion,
      };
      invalidatingRef.current = false;
      violationStateRef.current = initialViolationState();
      warningPausedRef.current = false;
      lastGoodTimeRef.current = 0;
      setInvalidReason(null);
      startedAtRef.current = performance.now();
      lastHeartbeatOkRef.current = performance.now();
      playbackStartedRef.current = false;
      sequenceRef.current = 0;
      acknowledgedRef.current = 0;
      lastCheckpointRef.current = -1;
      setPreloadNext(false);
      setVideoIndex(0);
      setProgress(0);
      setStatus(next);
      armedRef.current = true;
      transition('watching');
      await purgeOtherTelemetryQueues(next.attempt.id).catch(() => undefined);
      await enqueueTelemetry(next.attempt.id, createEvent('attempt_started', {
        sourceMode: initialSourceMode,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        screen: { width: window.screen.width, height: window.screen.height },
        language: navigator.language,
        userAgent: navigator.userAgent.slice(0, 500),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }));
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      const video = videoRef.current;
      if (!video) throw new Error('Không tìm thấy trình phát video.');
      video.playbackRate = devBypasses('rate-changed') ? devRateRef.current : 1;
      video.muted = devModeRef.current && devMutedRef.current;
      await playVideo(video);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Không thể bắt đầu study.';
      setError(`${stage}: ${message}`);
      if (attemptCreated) await invalidate('start-failed');
      else if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    } finally {
      setBusy(false);
      setStartStage('');
    }
  }

  async function ended() {
    const combination = status?.combination;
    const authority = authorityRef.current;
    const currentVideo = combination?.videos[videoIndex];
    if (!combination || !authority || !currentVideo) return;
    await record('video_ended', {
      videoId: currentVideo.id,
      videoSequence: currentVideo.sequence,
    });
    if (phaseRef.current === 'invalid') return;
    if (videoIndex + 1 < combination.videos.length) {
      internalMediaChangeRef.current = true;
      lastCheckpointRef.current = -1;
      lastGoodTimeRef.current = 0;
      playbackStartedRef.current = false;
      // The preloaded element keeps its key, so React reuses it (and its buffer) as the new current video.
      setPreloadNext(false);
      setVideoIndex((current) => current + 1);
      setProgress(0);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(async () => {
          try {
            if (!videoRef.current) throw new Error('Player unavailable.');
            videoRef.current.muted = devModeRef.current && devMutedRef.current;
            videoRef.current.playbackRate = devBypasses('rate-changed') ? devRateRef.current : 1;
            await playVideo(videoRef.current);
          } catch {
            await invalidate('auto-advance-failed');
          } finally {
            internalMediaChangeRef.current = false;
          }
        });
      });
      return;
    }
    const stopped = () => phaseRef.current === 'invalid';
    try {
      // Drain the whole queue (not one 100-event batch) so the final video_ended reaches the server.
      const ack = await retryTransient(() => flushAllTelemetry(authority.attemptId, authority.controlVersion), stopped);
      acknowledgedRef.current = Math.max(acknowledgedRef.current, ack);
      const next = await retryTransient(() => studyClient.videoComplete(authority.attemptId, authority.controlVersion), stopped);
      setStatus(next);
      transition('post-study');
    } catch (cause) {
      if (stopped()) return;
      // The server rejects post-study when checkpoints show a gap in viewing (spec §10.3).
      const coverage = cause instanceof StudyApiError && cause.code === 'VIEWING_COVERAGE_INCOMPLETE';
      await invalidate(coverage ? 'coverage-incomplete' : 'telemetry-sync-failed');
    }
  }

  /** Leaves strict mode after the server has confirmed completion. */
  async function finishCompleted(next: StudyStatus, attemptId: string) {
    armedRef.current = false;
    clearBufferingTimer();
    await purgeTelemetryQueue(attemptId).catch(() => undefined);
    clearPreparedPackage();
    setStatus(next);
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
    router.replace('/study/complete');
  }

  async function submitPostStudy(answers: Record<string, unknown>, timing: Record<string, unknown>) {
    const authority = authorityRef.current;
    if (!authority) return;
    setBusy(true);
    setError('');
    const stopped = () => phaseRef.current === 'invalid';
    try {
      await record('post_study_submitted');
      if (stopped()) return;
      // Each step is idempotent on the server, so transient failures are retried in place.
      await retryTransient(() => studyClient.postStudy(
        authority.attemptId,
        authority.controlVersion,
        answers,
        true,
        timing,
      ), stopped);
      const ack = await retryTransient(() => flushAllTelemetry(authority.attemptId, authority.controlVersion), stopped);
      acknowledgedRef.current = Math.max(acknowledgedRef.current, ack);
      const complete = await retryTransient(() => studyClient.complete(
        authority.attemptId,
        authority.controlVersion,
        acknowledgedRef.current,
      ), stopped);
      await finishCompleted(complete, authority.attemptId);
    } catch (cause) {
      // A completion whose response was lost looks like a failure here; trust the server state.
      const latest = await studyClient.status().catch(() => null);
      if (latest?.completed) {
        await finishCompleted(latest, authority.attemptId);
        return;
      }
      setError(cause instanceof Error ? cause.message : 'Không thể hoàn tất study.');
    } finally {
      setBusy(false);
    }
  }

  /** C-13: an unintended pause (media key, headphones removed) is undone at once. */
  function handlePause() {
    const video = videoRef.current;
    if (!armedRef.current || !video || internalMediaChangeRef.current || warningPausedRef.current || video.ended) return;
    if (devBypasses('unexpected-pause')) {
      logDev('unexpected-pause', true);
      return;
    }
    void video.play()
      .then(() => record('playback_reverted', { kind: 'pause', mediaTime: video.currentTime }))
      .catch(() => invalidate('unexpected-pause'));
  }

  /** C-13: an unintended seek returns to the last normal playback position. */
  function handleSeeking() {
    const video = videoRef.current;
    if (!armedRef.current || !video || internalMediaChangeRef.current || seekGuardRef.current) return;
    if (devBypasses('seeking-detected')) {
      logDev('seeking-detected', true);
      return;
    }
    const from = video.currentTime;
    const to = lastGoodTimeRef.current;
    if (Math.abs(from - to) < 0.5) return;
    seekGuardRef.current = true;
    video.currentTime = to;
    void record('playback_reverted', { kind: 'seek', from, to });
  }

  /** C-13: an unintended speed change returns to 1×. */
  function handleRateChange(rate: number) {
    const video = videoRef.current;
    if (!armedRef.current || !video || rate === 1) return;
    if (devBypasses('rate-changed')) {
      logDev('rate-changed', true);
      return;
    }
    video.playbackRate = 1;
    void record('playback_reverted', { kind: 'rate', rate });
  }

  function checkpoint(videoId: string, mediaTime: number, durationSeconds: number, seeking: boolean) {
    // Positions reached by a seek that is being reverted are never evidence of viewing.
    if (seeking || seekGuardRef.current) return;
    lastGoodTimeRef.current = mediaTime;
    setProgress(mediaTime);
    if (!preloadNext && durationSeconds - mediaTime <= PRELOAD_LEAD_SECONDS) setPreloadNext(true);
    const interval = status?.policy?.playbackSampleSeconds ?? 1;
    const bucket = Math.floor(mediaTime / interval);
    if (bucket > lastCheckpointRef.current) {
      lastCheckpointRef.current = bucket;
      void record('playback_checkpoint', { videoId, mediaTime });
    }
  }

  function bufferingStarted(videoId: string) {
    if (!armedRef.current || bufferingTimerRef.current !== null) return;
    // `waiting` also fires while a video loads its first frames. That startup wait gets a
    // separate, longer grace than a stall in the middle of playback (spec §7.4).
    const startup = !playbackStartedRef.current;
    void record('buffering_started', { videoId, startup });
    const limitSeconds = startup
      ? status?.policy?.maxStartupSeconds ?? 15
      : status?.policy?.maxBufferingSeconds ?? 5;
    bufferingTimerRef.current = window.setTimeout(() => {
      bufferingTimerRef.current = null;
      const reason = startup ? 'startup-timeout' : 'buffering-timeout';
      violation(reason, reason);
    }, limitSeconds * 1000);
  }

  function playing(videoId: string) {
    playbackStartedRef.current = true;
    if (bufferingTimerRef.current !== null) {
      clearBufferingTimer();
      void record('buffering_ended', { videoId });
    }
    void record('playing', { videoId });
  }

  const devSnapshot = useCallback((): DevSnapshot => {
    const video = videoRef.current;
    const authority = authorityRef.current;
    const live = ['watching', 'post-study'].includes(phaseRef.current);
    return {
      phase: phaseRef.current,
      sourceMode: initialSourceMode,
      attemptId: authority?.attemptId ?? null,
      controlVersion: authority?.controlVersion ?? null,
      attemptNumber: status?.attempt?.attemptNumber ?? null,
      videoIndex,
      videoCount: status?.combination?.videos.length ?? 0,
      currentTime: video ? video.currentTime : null,
      duration: video && Number.isFinite(video.duration) ? video.duration : null,
      playbackRate: video ? video.playbackRate : null,
      paused: video ? video.paused : null,
      muted: video ? video.muted : null,
      lastHeartbeatAgeMs: authority && live ? performance.now() - lastHeartbeatOkRef.current : null,
      leaseMs: (status?.policy?.connectionTimeoutSeconds ?? 20) * 1000,
      sequence: sequenceRef.current,
      acknowledged: acknowledgedRef.current,
    };
  }, [initialSourceMode, status, videoIndex]);

  const devActions = useMemo<DevActions>(() => ({
    togglePause: () => {
      const video = videoRef.current;
      if (!video) return;
      if (video.paused) void video.play().catch(() => undefined);
      else video.pause();
    },
    setRate: (rate) => {
      devRateRef.current = rate;
      if (videoRef.current) videoRef.current.playbackRate = rate;
    },
    seekBy: (seconds) => {
      const video = videoRef.current;
      if (!video || !Number.isFinite(video.duration)) return;
      video.currentTime = Math.min(Math.max(0, video.duration - 0.5), video.currentTime + seconds);
    },
    seekToEnd: () => {
      const video = videoRef.current;
      if (!video) return;
      const target = devSeekEndTarget(video.currentTime, video.duration);
      if (target === null) return;
      logDev(`seek-to-end ${video.currentTime.toFixed(1)}s → ${target.toFixed(1)}s`, true);
      // The last second still plays, so `ended` fires and the playlist advances normally.
      video.currentTime = target;
      if (video.paused) void video.play().catch(() => undefined);
    },
    simulate: (reason) => { void invalidate(reason); },
    setMuted: (muted) => {
      devMutedRef.current = muted;
      setDevMuted(muted);
      saveDevMute(muted);
      if (videoRef.current) videoRef.current.muted = muted;
    },
  }), [invalidate, logDev]);

  const perspectiveLocked = ['watching', 'post-study'].includes(phase);
  const choosePerspective = (value: DevPerspective) => {
    if (perspectiveLocked) return;
    saveDevPerspective(value);
    applyPerspective(value);
  };
  const devPanel = status?.policy?.devMode ? <DevPanel
    phase={phase}
    perspective={devPerspective}
    perspectiveLocked={perspectiveLocked}
    onPerspective={choosePerspective}
    bypass={devBypass}
    muted={devMuted}
    onToggle={(rule, enabled) => {
      const next = new Set(devBypassRef.current);
      if (enabled) next.add(rule);
      else next.delete(rule);
      updateDevBypass(next);
    }}
    onSetAll={(enabled) => updateDevBypass(new Set(enabled ? DEV_RULES.map((rule) => rule.id) : []))}
    snapshot={devSnapshot}
    actions={devActions}
    log={devLog}
    safeRate={maxServerSafeRate(status.policy.minimumPlaybackRatio, status.policy.maxCoverageGapSeconds)}
    coverageGapSeconds={status.policy.maxCoverageGapSeconds ?? 5}
  /> : null;

  if (phase === 'loading') return <div className={styles.readyShell}><p>Đang tải phiên study…</p></div>;
  if (phase === 'error') return <>{devPanel}<div className={styles.readyShell}><div className={styles.readyCard}><div className={styles.readyBody}><p className={styles.error}>{error}</p><Link className={styles.back} href="/">Quay lại trang chuẩn bị</Link></div></div></div></>;
  if (phase === 'invalid') {
    // After invalidation the server may have extended the deadline (BR-9.6) or released the slot.
    const retryAssignment = status?.assignment?.status === 'retry_required' ? status.assignment : null;
    return <>{devPanel}<div className={styles.invalidOverlay}><div className={styles.invalidCard}><span className={styles.invalidIcon}><Icon name="warning" size={28} /></span><h1>Phiên xem không còn hợp lệ</h1><p className={styles.invalidReason} data-testid="invalid-reason"><strong>Lý do:</strong> {invalidReasonMessage(invalidReason ?? status?.attempt?.invalidationReason)}</p><p>Tiến trình và telemetry xem của lần này đã bị xóa. Pre-study và câu trả lời form đã lưu vẫn được giữ.</p>
      {retryAssignment && status
        ? <p className={styles.reservation}><span>Bạn vẫn giữ suất và có thể xem lại toàn bộ playlist trong</span><Countdown key={retryAssignment.reservationExpiresAt} className={styles.countdown} expiresAt={retryAssignment.reservationExpiresAt} serverTime={status.serverTime} /></p>
        : status?.assignment?.status === 'released' && <p>Thời hạn giữ suất đã hết nên suất đã được trả lại. Hãy quay lại trang chính để nhận playlist mới.</p>}
      {retryAssignment
        ? <><button className={styles.start} type="button" onClick={() => window.location.reload()}><Icon name="play" /> Xem lại từ đầu</button><Link className={styles.back} href="/">Quay lại trang chuẩn bị</Link></>
        : <Link href="/">Quay lại và kiểm tra suất</Link>}</div></div></>;
  }
  if (phase === 'ready') return <>{devPanel}<div className={styles.readyShell}><section className={styles.readyCard}><header className={styles.readyHeader}><span>Xác nhận cuối cùng</span><h1>Sẵn sàng bắt đầu study?</h1><p>Từ thời điểm bấm nút bên dưới đến khi khảo sát cuối được gửi thành công, phiên phải diễn ra liên tục.</p></header><div className={styles.readyBody}>
    <ul className={styles.ruleList}>
      <li className={styles.rule}><Icon name="check" /> Video chạy tự động theo thứ tự ở tốc độ 1×. Bạn không thể tạm dừng, tua hay đổi tốc độ; nếu lỡ bấm, video tự trở lại như cũ.</li>
      <li className={styles.rule}><Icon name="check" /> Không chuyển tab, ứng dụng hay desktop khác, không thu nhỏ cửa sổ và không thoát toàn màn hình.</li>
      <li className={styles.rule}><Icon name="warning" /> Lần đầu vi phạm mỗi loại (rời cửa sổ, thoát toàn màn hình, mất mạng), video tạm dừng và bạn có {status?.policy?.violationGraceSeconds ?? 5} giây (mất mạng: {status?.policy?.networkGraceSeconds ?? 15} giây) để sửa. Lần thứ hai, phiên bị huỷ và phải xem lại từ đầu.</li>
      <li className={styles.rule}><Icon name="check" /> Tải lại trang hoặc đóng trang sẽ huỷ phiên ngay.</li>
    </ul>
    {retrying && <p className={styles.reservation}><span>Lần xem trước không hợp lệ nên dữ liệu xem của lần đó đã bị xóa. Lần này bạn xem lại playlist từ video đầu tiên.</span></p>}
    {status?.policy?.devMode && <fieldset className={styles.perspective} data-testid="dev-perspective-choice">
      <legend>Dev mode: bạn đang kiểm thử từ góc nhìn nào?</legend>
      {DEV_PERSPECTIVES.map((option) => <label key={option.id} className={devPerspective === option.id ? styles.perspectiveActive : undefined}>
        <input type="radio" name="dev-perspective" value={option.id} checked={devPerspective === option.id} onChange={() => choosePerspective(option.id)} data-testid={`dev-perspective-${option.id}`} />
        <span><strong>{option.label}</strong><small>{option.description}</small></span>
      </label>)}
      {!devPerspective && <p className={styles.error}>Chọn một góc nhìn để bắt đầu.</p>}
    </fieldset>}
    <fieldset className={styles.checklist} data-testid="ready-checklist">
      <legend>Kiểm tra trước khi bắt đầu (bắt buộc)</legend>
      {READY_CHECKLIST.map((item, index) => <label key={item} className={styles.confirm}>
        <input type="checkbox" checked={checks[index]} onChange={(event) => setChecks((current) => current.map((value, position) => position === index ? event.target.checked : value))} />
        <span>{item}</span>
      </label>)}
    </fieldset>
    {status?.assignment && ['reserved', 'retry_required'].includes(status.assignment.status) && <div className={styles.reservation}><span>Suất còn hiệu lực</span><Countdown key={status.assignment.reservationExpiresAt} className={styles.countdown} expiresAt={status.assignment.reservationExpiresAt} serverTime={status.serverTime} onExpire={markReservationExpired} /></div>}
    {reservationExpired && <p className={styles.error}>Đã hết thời hạn giữ suất. Hãy quay lại trang chính để nhận playlist mới.</p>}
    {error && <p className={styles.error}>{error}</p>}
    <button className={styles.start} type="button" disabled={!confirmed || busy || reservationExpired || Boolean(status?.policy?.devMode && !devPerspective)} onClick={() => void start()}><Icon name="play" /> {busy ? (startStage || 'Đang bắt đầu…') : 'Bắt đầu study'}</button><Link className={styles.back} href="/">Chưa sẵn sàng — quay lại bước chuẩn bị</Link>
  </div></section></div></>;

  const combination = status?.combination;
  const currentVideo = combination?.videos[videoIndex];
  const nextVideo = combination?.videos[videoIndex + 1];
  const sourceFor = (video: StudyVideo) => (combination
    ? (initialSourceMode === 'zip'
      ? getPreparedVideoUrl(status?.participantId ?? '', combination.id, combination.version, video.id)
      : video.storageUrl)
    : null);
  const videoSource = currentVideo ? sourceFor(currentVideo) : null;
  const nextSource = nextVideo && preloadNext ? sourceFor(nextVideo) : null;
  const secondsLeft = incident ? Math.max(0, Math.ceil((incident.deadline - clock) / 1000)) : 0;
  const sessionProgress = phase === 'post-study'
    ? 'Bước cuối: khảo sát sau study'
    : combination ? `Video ${videoIndex + 1}/${combination.videos.length} · còn khoảng ${remainingMinutes(combination.videos, videoIndex, progress)} phút` : '';
  // C-09 revised + C7: an accessible warning with a countdown and the one action that fixes it.
  const warningOverlay = incident ? <div className={styles.warningOverlay} role="alertdialog" aria-modal="true" aria-labelledby="violation-title" aria-describedby="violation-body" data-testid="violation-warning">
    <div className={styles.warningCard}>
      <span className={styles.invalidIcon}><Icon name="warning" size={28} /></span>
      <h2 id="violation-title">{GROUP_INSTRUCTIONS[incident.groups[0]].title}</h2>
      <ul id="violation-body" className={styles.warningSteps}>{incident.groups.map((group) => <li key={group}>{GROUP_INSTRUCTIONS[group].action}</li>)}</ul>
      <p className={styles.warningCountdown} aria-live="assertive" data-testid="violation-countdown">Còn <strong>{secondsLeft}</strong> giây</p>
      <p className={styles.warningNote}>Video đã tạm dừng và sẽ tự phát tiếp khi bạn sửa xong. Đây là cảnh báo duy nhất cho lỗi này: lần sau, phiên sẽ bị huỷ và phải xem lại từ đầu.</p>
      {incident.groups.includes('fullscreen') && <button className={styles.start} type="button" autoFocus data-testid="violation-fullscreen"
        onClick={() => { void document.documentElement.requestFullscreen().catch(() => undefined); }}>Vào lại toàn màn hình</button>}
    </div>
  </div> : null;
  return <div className={styles.runtime}>
    {devPanel}
    {warningOverlay}
    <header className={styles.topbar}><div className={styles.status}><span className={styles.liveDot} /><div><strong>{phase === 'post-study' ? 'Khảo sát sau study' : currentVideo?.title}</strong><span data-testid="session-progress">{sessionProgress} · Không rời khỏi trang</span></div></div><div className={styles.sync}><Icon name="shield" size={15} /> Đang đồng bộ</div></header>
    {phase === 'watching' && currentVideo && combination && videoSource && <main className={styles.main}><div className={styles.videoMeta}><div><h1>{currentVideo.title}</h1><p>Bài {videoIndex + 1} / {combination.videos.length} · {initialSourceMode === 'zip' ? 'Video lưu trên trình duyệt' : 'Streaming cloud'}</p></div><span className={styles.timer}>{Math.floor(progress)}s / {currentVideo.durationSeconds}s</span></div><div className={styles.progressTrack}><span style={{ width: `${Math.min(100, (progress / Math.max(1, currentVideo.durationSeconds)) * 100)}%` }} /></div><div className={styles.videoFrame}><video
      key={currentVideo.id}
      ref={videoRef}
      className={styles.video}
      src={videoSource}
      preload="auto"
      muted={false}
      controls={false}
      controlsList="nodownload noplaybackrate nofullscreen"
      disablePictureInPicture
      onContextMenu={(event) => event.preventDefault()}
      onTimeUpdate={(event) => checkpoint(currentVideo.id, event.currentTarget.currentTime, currentVideo.durationSeconds, event.currentTarget.seeking)}
      onPause={handlePause}
      onSeeking={handleSeeking}
      onSeeked={() => { seekGuardRef.current = false; }}
      onRateChange={(event) => handleRateChange(event.currentTarget.playbackRate)}
      onWaiting={() => bufferingStarted(currentVideo.id)}
      onPlaying={() => playing(currentVideo.id)}
      onError={(event) => {
        // Kept in the console for support: MediaError code 2 = network, 3 = decode, 4 = source not supported.
        const mediaError = event.currentTarget.error;
        console.warn(`Video error ${mediaError?.code ?? '?'}: ${mediaError?.message ?? ''}`);
        void invalidate('media-error');
      }}
      onEnded={() => void ended()}
    />{nextVideo && nextSource && <video
      key={nextVideo.id}
      className={styles.videoPreload}
      src={nextSource}
      preload="auto"
      muted
      controls={false}
      disablePictureInPicture
      aria-hidden="true"
      tabIndex={-1}
    />}</div></main>}
    {phase === 'post-study' && <main className={styles.postShell}><section className={styles.postCard}><header className={styles.postHeader}><span>Post-study</span><h1>Trải nghiệm của bạn</h1><p>Hãy trả lời dựa trên playlist vừa xem. Không có câu trả lời đúng hoặc sai. Quy tắc tập trung vẫn còn hiệu lực đến khi gửi thành công.</p></header>{error && <p className={styles.error}>{error}</p>}<PostStudyForm busy={busy} devMode={status?.policy?.devMode === true} onSubmit={(answers, timing) => void submitPostStudy(answers, timing)} /></section></main>}
  </div>;
}
