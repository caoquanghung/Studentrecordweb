'use client';

import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { studyErrorMessage } from '@/lib/study/error-messages';
import type { AdminParticipantLive as LiveData, ProgressStep } from '@/lib/study/admin-participants';
import styles from './AdminParticipantLive.module.css';

/** Poll interval of the live view; telemetry itself arrives about every 5 s (BR-10.4). */
const POLL_MS = 3000;

const STEPS: { id: ProgressStep; label: string }[] = [
  { id: 'invited', label: 'Được mời' },
  { id: 'consented', label: 'Consent' },
  { id: 'pre_study', label: 'Pre-study' },
  { id: 'assigned', label: 'Đã nhận playlist' },
  { id: 'watching', label: 'Đang xem' },
  { id: 'post_study', label: 'Post-study' },
  { id: 'completed', label: 'Hoàn tất' },
];

const RUN_STATUS: Record<string, string> = {
  reserved: 'Đang giữ suất', active: 'Đang làm', retry_required: 'Cần xem lại', released: 'Đã trả suất', completed: 'Hoàn tất',
};

interface CombinationOption { id: string; title: string; targetQuota: number; completedCount: number; heldCount: number; enabled: boolean; videos?: unknown[] }

function time(value: string | null) {
  return value ? new Date(value).toLocaleString('vi-VN') : '—';
}

function secondsUntil(value: string | null, serverTime: string) {
  if (!value) return null;
  return Math.round((Date.parse(value) - Date.parse(serverTime)) / 1000);
}

function formatSeconds(seconds: number | null) {
  if (seconds == null) return '—';
  if (seconds <= 0) return 'đã hết';
  return seconds >= 60 ? `${Math.floor(seconds / 60)} phút ${seconds % 60}s` : `${seconds}s`;
}

async function request<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: 'no-store', ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.code ? studyErrorMessage(body.code) : body.error ?? 'Yêu cầu thất bại.');
  return (body.data ?? body) as T;
}

/** BR-15.13–15.15: progress, live session and admin actions for one participant. */
export function AdminParticipantLive({ participantId }: { participantId: string }) {
  const [data, setData] = useState<LiveData | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [combinations, setCombinations] = useState<CombinationOption[]>([]);
  const [combinationId, setCombinationId] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await request<LiveData>(`/api/admin/participants/${participantId}/live`));
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, [participantId]);

  useEffect(() => {
    let current = true;
    const tick = () => { if (current && document.visibilityState === 'visible') void load(); };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    return () => { current = false; window.clearInterval(timer); };
  }, [load]);

  useEffect(() => {
    void request<CombinationOption[]>('/api/admin/combinations')
      .then((rows) => setCombinations(rows.filter(Boolean)))
      .catch(() => setCombinations([]));
  }, []);

  async function act(body: Record<string, unknown>, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true); setMessage('');
    try {
      setData(await request<LiveData>(`/api/admin/participants/${participantId}/actions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }));
      setMessage('Đã thực hiện.');
    } catch (cause) {
      setMessage((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <section className={styles.panel}>{error ? <p className={styles.error}>{error}</p> : <p>Đang tải tiến độ…</p>}</section>;

  const stepIndex = STEPS.findIndex((step) => step.id === data.step);
  const current = data.current;
  const attempt = current?.attempt ?? null;
  const leaseLeft = secondsUntil(attempt?.leaseExpiresAt ?? null, data.serverTime);
  const reservationLeft = secondsUntil(current?.assignment.reservationExpiresAt ?? null, data.serverTime);
  const lastEventAge = current?.lastEventAt ? Math.round((Date.parse(data.serverTime) - Date.parse(current.lastEventAt)) / 1000) : null;
  const live = Boolean(attempt?.leaseAlive);
  const canExtend = Boolean(current && ['reserved', 'retry_required'].includes(current.assignment.status) && (reservationLeft ?? 0) > 0);

  return <div className={styles.stack}>
    <section className={styles.panel} data-testid="participant-progress">
      <header className={styles.header}>
        <div>
          <h2>Tiến độ hiện tại</h2>
          <p><strong>{data.participant.name}</strong> · {data.participant.email} · lần chạy thứ {data.completedRuns + (data.step === 'completed' ? 0 : 1)} · đã hoàn tất {data.completedRuns} lần {data.participant.isTest && <span className={styles.testBadge}>TEST</span>}</p>
        </div>
        <span className={styles.refresh}><Icon name="refresh" size={13} /> tự cập nhật mỗi {POLL_MS / 1000}s</span>
      </header>
      <ol className={styles.steps}>
        {STEPS.map((step, index) => <li key={step.id} className={index < stepIndex ? styles.done : index === stepIndex ? styles.now : ''} data-testid={index === stepIndex ? 'current-step' : undefined}>{step.label}</li>)}
      </ol>
      {error && <p className={styles.error}>Không cập nhật được: {error}</p>}
    </section>

    <section className={styles.panel} data-testid="live-session">
      <header className={styles.header}>
        <h2>Phiên đang diễn ra</h2>
        {attempt && <span className={live ? styles.liveOn : styles.liveOff}>{live ? '● Đang kết nối' : '● Mất kết nối'}</span>}
      </header>
      {!current ? <p>Không có lần chạy nào đang diễn ra.</p> : <>
        <dl className={styles.grid}>
          <div><dt>Combination</dt><dd>{current.assignment.combinationTitle || current.assignment.combinationId}</dd></div>
          <div><dt>Trạng thái suất</dt><dd>{RUN_STATUS[current.assignment.status] ?? current.assignment.status}{current.assignment.selectorVersion === 'admin-manual-v1' ? ' (admin cấp)' : ''}</dd></div>
          <div><dt>Hạn giữ suất</dt><dd>{attempt ? 'đã bắt đầu' : formatSeconds(reservationLeft)}</dd></div>
          <div><dt>Attempt</dt><dd>{attempt ? `#${attempt.attemptNumber} · ${attempt.status} · ${attempt.sourceMode === 'zip' ? 'tải về' : 'streaming'}` : 'chưa bắt đầu'}</dd></div>
          <div><dt>Đang xem</dt><dd data-testid="live-playback">{current.playback ? `Video ${current.playback.videoSequence != null ? current.playback.videoSequence + 1 : '?'}/${current.assignment.videoCount} · ${current.playback.videoTitle ?? current.playback.videoId} · ${current.playback.mediaTime.toFixed(0)}s` : '—'}</dd></div>
          <div><dt>Lease còn</dt><dd>{attempt ? formatSeconds(leaseLeft) : '—'}</dd></div>
          <div><dt>Event gần nhất</dt><dd>{lastEventAge == null ? '—' : `${lastEventAge}s trước`}</dd></div>
          <div><dt>Cảnh báo</dt><dd data-testid="live-warnings">{current.warnings}{current.warningActive ? ' · ⚠ đang cảnh báo' : ''}{current.playbackReverts ? ` · ${current.playbackReverts} lần tự hoàn tác video` : ''}</dd></div>
        </dl>
        {current.recentEvents.length > 0 && <div className={styles.tableWrap}><table><thead><tr><th>#</th><th>Event</th><th>Lúc</th><th>Payload</th></tr></thead><tbody>
          {current.recentEvents.map((event) => <tr key={event.sequence}><td>{event.sequence}</td><td>{event.eventType}</td><td>{time(event.receivedAt)}</td><td><code>{JSON.stringify(event.payload)}</code></td></tr>)}
        </tbody></table></div>}
      </>}
    </section>

    <section className={styles.panel} data-testid="participant-actions">
      <h2>Thao tác admin</h2>
      <div className={styles.actions}>
        <button type="button" className={styles.danger} disabled={busy || !current} data-testid="action-reset"
          onClick={() => void act({ action: 'reset' }, `Reset lần chạy hiện tại của ${data.participant.email}? Attempt đang chạy sẽ bị huỷ và telemetry của nó bị xoá; suất được trả lại. Consent, pre-study và các lần đã hoàn tất được giữ.`)}>
          Reset lần chạy hiện tại
        </button>
        <button type="button" className={styles.button} disabled={busy || !canExtend} data-testid="action-extend"
          onClick={() => void act({ action: 'extend', seconds: 1800 })}>Gia hạn giữ suất +30 phút</button>
        <label className={styles.toggle}>
          <input type="checkbox" checked={data.participant.isTest} disabled={busy} data-testid="action-mark-test"
            onChange={(event) => void act({ action: 'mark-test', isTest: event.target.checked })} />
          Dữ liệu test (loại khỏi export mặc định)
        </label>
      </div>
      <div className={styles.actions}>
        <select className={styles.select} value={combinationId} onChange={(event) => setCombinationId(event.target.value)} aria-label="Combination cấp cho participant" data-testid="assign-combination">
          <option value="">Chọn combination để cấp…</option>
          {combinations.map((item) => {
            const free = item.targetQuota - item.completedCount - item.heldCount;
            return <option key={item.id} value={item.id} disabled={!item.enabled}>{item.title} · còn {Math.max(0, free)}/{item.targetQuota} suất{item.enabled ? '' : ' · đang tắt'}</option>;
          })}
        </select>
        <button type="button" className={styles.button} disabled={busy || !combinationId || Boolean(attempt && live)} data-testid="action-assign"
          onClick={() => void act({ action: 'assign', combinationId }, 'Cấp combination này? Suất đang giữ (nếu có) sẽ được trả lại.')}>
          Cấp combination
        </button>
      </div>
      {attempt && live && <p className={styles.hint}>Đang có phiên xem: hãy reset trước khi cấp combination khác.</p>}
      {message && <p className={styles.message} data-testid="action-message">{message}</p>}
    </section>

    <section className={styles.panel}>
      <h2>Các lần chạy</h2>
      {data.runs.length === 0 ? <p>Chưa có lần chạy nào.</p> : <div className={styles.tableWrap}><table><thead><tr><th>Nhận lúc</th><th>Combination</th><th>Trạng thái</th><th>Phân bổ</th><th>Attempts</th><th>Kết quả attempt cuối</th><th>Dev</th></tr></thead><tbody>
        {data.runs.map((run) => <tr key={run.assignmentId}>
          <td>{time(run.assignedAt)}</td><td>{run.combinationTitle || run.combinationId}</td>
          <td>{RUN_STATUS[run.status] ?? run.status}{run.releaseReason ? ` (${run.releaseReason})` : ''}</td>
          <td>{run.selectorVersion}</td><td>{run.attemptCount}</td>
          <td>{run.lastAttemptStatus ?? '—'}{run.invalidationReason ? ` · ${run.invalidationReason}` : ''}</td>
          <td>{run.devPerspective ? <span className={styles.testBadge}>{run.devPerspective === 'developer' ? 'Dev · nhà phát triển' : run.devPerspective === 'participant' ? 'Dev · participant' : 'Dev'}</span> : '—'}</td>
        </tr>)}
      </tbody></table></div>}
    </section>
  </div>;
}
