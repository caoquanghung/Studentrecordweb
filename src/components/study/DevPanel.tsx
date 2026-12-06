'use client';

import { useEffect, useState } from 'react';
import { readTelemetryQueue } from '@/lib/study/telemetry-client';
import { DEV_FIXED_RULES, DEV_PERSPECTIVES, DEV_RULES, DEV_SEEK_END_LEAD_SECONDS, type DevPerspective, type DevRule } from '@/lib/study/dev-mode';
import styles from './DevPanel.module.css';

export interface DevSnapshot {
  phase: string;
  sourceMode: string;
  attemptId: string | null;
  controlVersion: number | null;
  attemptNumber: number | null;
  videoIndex: number;
  videoCount: number;
  currentTime: number | null;
  duration: number | null;
  playbackRate: number | null;
  paused: boolean | null;
  muted: boolean | null;
  lastHeartbeatAgeMs: number | null;
  leaseMs: number;
  sequence: number;
  acknowledged: number;
}

export interface DevLogEntry {
  id: number;
  at: string;
  reason: string;
  bypassed: boolean;
}

export interface DevActions {
  togglePause: () => void;
  setRate: (rate: number) => void;
  seekBy: (seconds: number) => void;
  seekToEnd: () => void;
  simulate: (reason: string) => void;
  setMuted: (muted: boolean) => void;
}

/** Real reason codes (BR-8.2/8.3) that "simulate" sends; simulation always invalidates. */
const SIMULATED_REASONS = [
  'page-hidden',
  'window-blurred',
  'fullscreen-exited',
  'unexpected-pause',
  'seeking-detected',
  'rate-changed',
  'buffering-timeout',
  'startup-timeout',
  'connection-lost',
  'media-error',
] as const;

const RATES = [1, 2, 4, 8, 16] as const;

function seconds(value: number | null) {
  return value == null ? '—' : `${value.toFixed(1)}s`;
}

export function DevPanel({
  phase,
  perspective,
  perspectiveLocked,
  onPerspective,
  bypass,
  muted,
  onToggle,
  onSetAll,
  snapshot,
  actions,
  log,
  safeRate,
  coverageGapSeconds,
}: {
  /** Runtime phase; the panel opens while watching and folds away on screens with controls. */
  phase: string;
  /** Test perspective: chosen before Start, then fixed for the attempt by the server. */
  perspective: DevPerspective | null;
  perspectiveLocked: boolean;
  onPerspective: (value: DevPerspective) => void;
  bypass: ReadonlySet<DevRule>;
  muted: boolean;
  onToggle: (rule: DevRule, enabled: boolean) => void;
  onSetAll: (enabled: boolean) => void;
  snapshot: () => DevSnapshot;
  actions: DevActions;
  log: readonly DevLogEntry[];
  safeRate: number;
  /** Server STUDY_MAX_COVERAGE_GAP_SECONDS: the longest skip that still passes coverage. */
  coverageGapSeconds: number;
}) {
  const developer = perspective === 'developer';
  const [open, setOpen] = useState(phase === 'watching');
  const [openedFor, setOpenedFor] = useState(phase);
  if (openedFor !== phase) {
    // Adjust on phase change (render-time update): an open panel would cover the Start
    // button, the post-study form and the retry screen, which people and agents must click.
    setOpenedFor(phase);
    setOpen(phase === 'watching');
  }
  const [view, setView] = useState<DevSnapshot>(snapshot);
  const [queued, setQueued] = useState<number | null>(null);
  const [simulated, setSimulated] = useState<string>(SIMULATED_REASONS[0]);

  useEffect(() => {
    if (!open) return;
    let current = true;
    const tick = () => {
      const next = snapshot();
      setView(next);
      if (next.attemptId) {
        readTelemetryQueue(next.attemptId)
          .then((queue) => { if (current) setQueued(queue.length); })
          .catch(() => { if (current) setQueued(null); });
      } else {
        setQueued(null);
      }
    };
    tick();
    const timer = window.setInterval(tick, 500);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [open, snapshot]);

  if (!open) {
    return <button className={styles.fab} type="button" data-testid="dev-panel-open" onClick={() => setOpen(true)}>DEV</button>;
  }

  const watching = view.phase === 'watching';
  const leaseLeft = view.lastHeartbeatAgeMs == null ? null : (view.leaseMs - view.lastHeartbeatAgeMs) / 1000;
  const canPause = developer && watching && bypass.has('unexpected-pause');
  const canRate = developer && watching && bypass.has('rate-changed');
  const canSeek = developer && watching && bypass.has('seeking-detected');

  return <aside className={styles.panel} data-testid="dev-panel" aria-label="Dev mode panel">
    <header className={styles.header}>
      <strong>DEV MODE</strong>
      <button type="button" className={styles.link} data-testid="dev-panel-close" onClick={() => setOpen(false)}>Thu gọn</button>
    </header>
    <div className={developer ? styles.perspectiveDeveloper : perspective ? styles.perspectiveParticipant : styles.perspectiveNone} data-testid="dev-perspective-badge">
      {developer ? 'NHÀ PHÁT TRIỂN · quy tắc được nới, kết quả không phản ánh trải nghiệm thật'
        : perspective ? 'PARTICIPANT · mọi quy tắc áp dụng như thật'
          : 'CHƯA CHỌN GÓC NHÌN · chọn trước khi bắt đầu'}
    </div>

    <section className={styles.section}>
      <h2>Góc nhìn kiểm thử</h2>
      {DEV_PERSPECTIVES.map((option) => <label key={option.id} className={styles.choice}>
        <input type="radio" name="dev-panel-perspective" checked={perspective === option.id} disabled={perspectiveLocked}
          onChange={() => onPerspective(option.id)} data-testid={`dev-panel-perspective-${option.id}`} />
        <span>{option.label}<small>{option.description}</small></span>
      </label>)}
      {perspectiveLocked && <p className={styles.hint}>Đã khoá cho lần chạy này. Muốn đổi, hãy bắt đầu lần chạy mới.</p>}
    </section>

    <section className={styles.section}>
      <h2>Trạng thái</h2>
      <dl className={styles.grid} data-testid="dev-state">
        <dt>Phase</dt><dd data-testid="dev-phase">{view.phase}</dd>
        <dt>Nguồn</dt><dd>{view.sourceMode}</dd>
        <dt>Attempt</dt><dd title={view.attemptId ?? ''}>{view.attemptId ? `${view.attemptId.slice(0, 8)}… #${view.attemptNumber ?? '?'} v${view.controlVersion}` : '—'}</dd>
        <dt>Video</dt><dd>{view.videoCount ? `${view.videoIndex + 1} / ${view.videoCount}` : '—'}</dd>
        <dt>Thời gian</dt><dd data-testid="dev-media-time">{seconds(view.currentTime)} / {seconds(view.duration)}</dd>
        <dt>Tốc độ</dt><dd>{view.playbackRate == null ? '—' : `${view.playbackRate}×`}{view.paused ? ' (paused)' : ''}{view.muted ? ' (muted)' : ''}</dd>
        <dt>Lease còn</dt><dd className={leaseLeft != null && leaseLeft < 5 ? styles.bad : undefined}>{leaseLeft == null ? '—' : seconds(leaseLeft)}</dd>
        <dt>Telemetry</dt><dd>seq {view.sequence} · ack {view.acknowledged} · queue {queued ?? '—'}</dd>
      </dl>
    </section>

    <section className={styles.section}>
      <h2>Điều khiển video</h2>
      {developer ? <>
        <div className={styles.row}>
          <button type="button" data-testid="dev-toggle-pause" disabled={!canPause} onClick={actions.togglePause}>{view.paused ? 'Play' : 'Pause'}</button>
          <button type="button" data-testid="dev-seek-forward" disabled={!canSeek} onClick={() => actions.seekBy(30)}>+30s</button>
          <button type="button" data-testid="dev-seek-end" disabled={!canSeek} onClick={actions.seekToEnd}>Tua tới cuối video</button>
        </div>
        <div className={styles.row}>
          {RATES.map((rate) => <button key={rate} type="button" data-testid={`dev-rate-${rate}`} disabled={!canRate} className={view.playbackRate === rate ? styles.active : undefined} onClick={() => actions.setRate(rate)}>{rate}×</button>)}
        </div>
        <p className={styles.hint} data-testid="dev-seek-hint">Pause/tốc độ/tua cần bật bỏ qua quy tắc tương ứng. “Tua tới cuối video” nhảy tới {DEV_SEEK_END_LEAD_SECONDS}s cuối để video tự kết thúc và chuyển bài. <span className={styles.ok}>Server bỏ qua coverage và thời gian xem cho lần chạy ở góc nhìn này.</span></p>
      </> : <p className={styles.hint} data-testid="dev-seek-hint">Góc nhìn participant: không có pause, tua hay đổi tốc độ; server kiểm tra coverage ({coverageGapSeconds}s) và thời gian xem (tốc độ an toàn tối đa {safeRate.toFixed(1)}×) như thật.</p>}
      <label className={styles.toggle}><input type="checkbox" data-testid="dev-mute" checked={muted} onChange={(event) => actions.setMuted(event.target.checked)} /> Tắt tiếng video (trình duyệt tự động không có audio có thể đứng ở 0s khi phát có tiếng)</label>
    </section>

    {developer && <>
    <section className={styles.section}>
      <div className={styles.sectionHeader}>
        <h2>Bỏ qua quy tắc</h2>
        <span className={styles.row}>
          <button type="button" className={styles.link} data-testid="dev-bypass-all" onClick={() => onSetAll(true)}>Tất cả</button>
          <button type="button" className={styles.link} data-testid="dev-bypass-none" onClick={() => onSetAll(false)}>Không</button>
        </span>
      </div>
      <ul className={styles.rules}>
        {DEV_RULES.map((rule) => <li key={rule.id}>
          <label>
            <input type="checkbox" data-testid={`dev-bypass-${rule.id}`} checked={bypass.has(rule.id)} onChange={(event) => onToggle(rule.id, event.target.checked)} />
            <span>{rule.label}{rule.note && <small>{rule.note}</small>}</span>
          </label>
        </li>)}
      </ul>
      <p className={styles.hint}>Luôn huỷ: {DEV_FIXED_RULES.join('; ')}.</p>
    </section>
    </>}

    <section className={styles.section}>
      <h2>Mô phỏng vi phạm (huỷ thật)</h2>
      <div className={styles.row}>
        <select value={simulated} data-testid="dev-simulate-reason" onChange={(event) => setSimulated(event.target.value)}>
          {SIMULATED_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
        </select>
        <button type="button" data-testid="dev-simulate" disabled={!view.attemptId || !['watching', 'post-study'].includes(view.phase)} onClick={() => actions.simulate(simulated)}>Huỷ attempt</button>
      </div>
    </section>

    <section className={styles.section}>
      <h2>Nhật ký vi phạm</h2>
      {log.length === 0
        ? <p className={styles.hint}>Chưa có.</p>
        : <ol className={styles.log} data-testid="dev-violation-log">
          {log.slice(-30).reverse().map((entry) => <li key={entry.id} data-bypassed={entry.bypassed}>
            <time>{entry.at}</time> <code>{entry.reason}</code> {entry.bypassed ? <span className={styles.ok}>bỏ qua</span> : <span className={styles.bad}>huỷ</span>}
          </li>)}
        </ol>}
    </section>
  </aside>;
}
