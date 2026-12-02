'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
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
import type { SourceMode, StudyStatus, StudyVideo, TelemetryEvent } from '@/types/study';
import { Countdown } from './Countdown';
import { PostStudyForm } from './PostStudyForm';
import styles from './StudyRuntime.module.css';

type RuntimePhase = 'loading' | 'ready' | 'watching' | 'post-study' | 'invalid' | 'error';
type Authority = { attemptId: string; controlVersion: number };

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
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Set when this page opens on an assignment whose previous attempt was invalidated (BR-9.4). */
  const [retrying, setRetrying] = useState(false);
  const [videoIndex, setVideoIndex] = useState(0);
  const [progress, setProgress] = useState(0);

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

  const invalidate = useCallback(async (reason: string) => {
    const authority = authorityRef.current;
    if (!authority || invalidatingRef.current || phaseRef.current === 'invalid') return;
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
  }, [clearBufferingTimer, transition]);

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

  useEffect(() => {
    let current = true;
    studyClient.status().then(async (next) => {
      if (!current) return;
      setStatus(next);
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
  }, [initialSourceMode, invalidate, router, transition]);

  useEffect(() => {
    const hidden = () => {
      if (armedRef.current && document.visibilityState !== 'visible') void invalidate('page-hidden');
    };
    const blur = () => { if (armedRef.current) void invalidate('window-blurred'); };
    const fullscreen = () => {
      if (armedRef.current && !document.fullscreenElement) void invalidate('fullscreen-exited');
    };
    const offline = () => { if (armedRef.current) void invalidate('connection-lost'); };
    // beforeunload only warns. Invalidating here would revoke the attempt even when the
    // participant answers "Stay"; the actual departure is handled by pagehide.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!armedRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const pageHide = () => { if (armedRef.current) void invalidate('page-unloaded'); };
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
      clearBufferingTimer();
    };
  }, [clearBufferingTimer, invalidate]);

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
    if (window.innerWidth < 800 || window.innerHeight < 550) {
      setError('Màn hình hiện tại quá nhỏ cho phiên study. Vui lòng dùng laptop và mở rộng cửa sổ.');
      return;
    }
    if (!document.documentElement.requestFullscreen) {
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
    let attemptCreated = false;
    // Names the step that failed so the participant knows whether to retry, re-prepare, or reload.
    let stage = 'Không thể vào chế độ toàn màn hình';
    try {
      // Fullscreen first: it needs the click's transient user activation, which the network calls below would outlast.
      await document.documentElement.requestFullscreen();
      stage = 'Kiểm tra lại nguồn phát không đạt';
      setStartStage(initialSourceMode === 'zip' ? 'Đang xác nhận video đã tải…' : 'Đang kiểm tra lại kết nối…');
      await refreshReadiness();
      stage = 'Server chưa cho phép bắt đầu';
      setStartStage('Đang bắt đầu…');
      const next = await studyClient.start(initialSourceMode);
      if (!next.attempt) throw new Error('Server không trả về attempt hợp lệ.');
      attemptCreated = true;
      stage = 'Không thể phát video';
      authorityRef.current = {
        attemptId: next.attempt.id,
        controlVersion: next.attempt.controlVersion,
      };
      invalidatingRef.current = false;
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
      video.playbackRate = 1;
      await video.play();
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
      playbackStartedRef.current = false;
      // The preloaded element keeps its key, so React reuses it (and its buffer) as the new current video.
      setPreloadNext(false);
      setVideoIndex((current) => current + 1);
      setProgress(0);
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(async () => {
          try {
            if (!videoRef.current) throw new Error('Player unavailable.');
            videoRef.current.muted = false;
            videoRef.current.playbackRate = 1;
            await videoRef.current.play();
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

  function checkpoint(videoId: string, mediaTime: number, durationSeconds: number) {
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
      void invalidate(startup ? 'startup-timeout' : 'buffering-timeout');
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

  if (phase === 'loading') return <div className={styles.readyShell}><p>Đang tải phiên study…</p></div>;
  if (phase === 'error') return <div className={styles.readyShell}><div className={styles.readyCard}><div className={styles.readyBody}><p className={styles.error}>{error}</p><Link className={styles.back} href="/">Quay lại trang chuẩn bị</Link></div></div></div>;
  if (phase === 'invalid') {
    // After invalidation the server may have extended the deadline (BR-9.6) or released the slot.
    const retryAssignment = status?.assignment?.status === 'retry_required' ? status.assignment : null;
    return <div className={styles.invalidOverlay}><div className={styles.invalidCard}><span className={styles.invalidIcon}><Icon name="warning" size={28} /></span><h1>Phiên xem không còn hợp lệ</h1><p>Tiến trình và telemetry xem của lần này đã bị xóa. Pre-study và câu trả lời form đã lưu vẫn được giữ.</p>
      {retryAssignment && status
        ? <p className={styles.reservation}><span>Bạn vẫn giữ suất và có thể xem lại toàn bộ playlist trong</span><Countdown key={retryAssignment.reservationExpiresAt} className={styles.countdown} expiresAt={retryAssignment.reservationExpiresAt} serverTime={status.serverTime} /></p>
        : status?.assignment?.status === 'released' && <p>Thời hạn giữ suất đã hết nên suất đã được trả lại. Hãy quay lại trang chính để nhận playlist mới.</p>}
      {retryAssignment
        ? <><button className={styles.start} type="button" onClick={() => window.location.reload()}><Icon name="play" /> Xem lại từ đầu</button><Link className={styles.back} href="/">Quay lại trang chuẩn bị</Link></>
        : <Link href="/">Quay lại và kiểm tra suất</Link>}</div></div>;
  }
  if (phase === 'ready') return <div className={styles.readyShell}><section className={styles.readyCard}><header className={styles.readyHeader}><span>Xác nhận cuối cùng</span><h1>Sẵn sàng bắt đầu study?</h1><p>Từ thời điểm bấm nút bên dưới đến khi khảo sát cuối được gửi thành công, phiên phải diễn ra liên tục.</p></header><div className={styles.readyBody}>
    <ul className={styles.ruleList}><li className={styles.rule}><Icon name="check" /> Video chạy tự động theo thứ tự ở tốc độ 1×.</li><li className={styles.rule}><Icon name="check" /> Không chuyển tab, thu nhỏ, tải lại hoặc thoát toàn màn hình.</li><li className={styles.rule}><Icon name="check" /> Không pause, tua, bỏ qua hoặc thay đổi tốc độ.</li><li className={styles.rule}><Icon name="check" /> Sự cố kỹ thuật cũng yêu cầu xem lại playlist từ đầu.</li></ul>
    {retrying && <p className={styles.reservation}><span>Lần xem trước không hợp lệ nên dữ liệu xem của lần đó đã bị xóa. Lần này bạn xem lại playlist từ video đầu tiên.</span></p>}
    <label className={styles.confirm}><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /><span>Tôi đã đóng các ứng dụng gây xao nhãng, kiểm tra âm thanh và sẵn sàng hoàn thành liên tục.</span></label>
    {status?.assignment && ['reserved', 'retry_required'].includes(status.assignment.status) && <div className={styles.reservation}><span>Suất còn hiệu lực</span><Countdown key={status.assignment.reservationExpiresAt} className={styles.countdown} expiresAt={status.assignment.reservationExpiresAt} serverTime={status.serverTime} onExpire={markReservationExpired} /></div>}
    {reservationExpired && <p className={styles.error}>Đã hết thời hạn giữ suất. Hãy quay lại trang chính để nhận playlist mới.</p>}
    {error && <p className={styles.error}>{error}</p>}
    <button className={styles.start} type="button" disabled={!confirmed || busy || reservationExpired} onClick={() => void start()}><Icon name="play" /> {busy ? (startStage || 'Đang bắt đầu…') : 'Bắt đầu study'}</button><Link className={styles.back} href="/">Chưa sẵn sàng — quay lại bước chuẩn bị</Link>
  </div></section></div>;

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
  return <div className={styles.runtime}>
    <header className={styles.topbar}><div className={styles.status}><span className={styles.liveDot} /><div><strong>{phase === 'post-study' ? 'Khảo sát sau study' : currentVideo?.title}</strong><span>Phiên đang được giám sát · Không rời khỏi trang</span></div></div><div className={styles.sync}><Icon name="shield" size={15} /> Đang đồng bộ</div></header>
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
      onTimeUpdate={(event) => checkpoint(currentVideo.id, event.currentTarget.currentTime, currentVideo.durationSeconds)}
      onPause={() => { if (armedRef.current && !internalMediaChangeRef.current && !videoRef.current?.ended) void invalidate('unexpected-pause'); }}
      onSeeking={() => { if (armedRef.current && !internalMediaChangeRef.current) void invalidate('seeking-detected'); }}
      onRateChange={(event) => { if (armedRef.current && event.currentTarget.playbackRate !== 1) void invalidate('rate-changed'); }}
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
    {phase === 'post-study' && <main className={styles.postShell}><section className={styles.postCard}><header className={styles.postHeader}><span>Post-study</span><h1>Trải nghiệm của bạn</h1><p>Hãy trả lời dựa trên playlist vừa xem. Không có câu trả lời đúng hoặc sai. Quy tắc tập trung vẫn còn hiệu lực đến khi gửi thành công.</p></header>{error && <p className={styles.error}>{error}</p>}<PostStudyForm busy={busy} onSubmit={(answers, timing) => void submitPostStudy(answers, timing)} /></section></main>}
  </div>;
}
