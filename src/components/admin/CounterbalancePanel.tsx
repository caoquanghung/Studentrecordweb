'use client';

import { useMemo, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { MAX_DESIGN_VIDEOS, MIN_DESIGN_VIDEOS, planCounterbalancedDesign, videoLabel } from '@/lib/study/counterbalance';
import { studyErrorMessage } from '@/lib/study/error-messages';
import styles from './AdminView.module.css';

interface DriveVideoRow {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  durationSeconds: number | null;
  ready: boolean;
  issue: 'UNSUPPORTED_TYPE' | 'PROCESSING' | null;
}

interface GeneratedDesign { designId: string; groupCount: number; quotaPerGroup: number; combinationIds: string[] }

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  const body = await response.json().catch(() => ({})) as { data?: T; error?: string; code?: string };
  if (!response.ok) {
    if (body.error) console.warn(`Admin API ${body.code ?? response.status}: ${body.error}`);
    throw new Error(body.code ? studyErrorMessage(body.code) : body.error ?? 'Yêu cầu không thành công.');
  }
  return (body.data ?? body) as T;
}

function minutes(seconds: number) {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function megabytes(bytes: number | null) {
  return bytes == null ? '—' : `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/**
 * Full counterbalanced design generator (BR-15.8–15.12): pick k videos from the Drive media
 * folder (pick order gives labels A, B, …), enter the expected participants M, preview the
 * k! groups and quota ⌈M / k!⌉, then create them. Other combinations are not touched.
 */
export function CounterbalancePanel({ otherEnabled, onCreated }: { otherEnabled: number; onCreated: () => void }) {
  const [videos, setVideos] = useState<DriveVideoRow[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [participants, setParticipants] = useState('24');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const expected = Number(participants);
  const planned = useMemo(() => planCounterbalancedDesign(picked.length, expected), [picked.length, expected]);
  const pickedVideos = picked.map((fileId) => videos?.find((video) => video.fileId === fileId)).filter(Boolean) as DriveVideoRow[];
  const totalSeconds = pickedVideos.reduce((sum, video) => sum + (video.durationSeconds ?? 0), 0);

  async function loadVideos() {
    setBusy(true); setMessage('');
    try {
      const result = await request<{ folderId: string; videos: DriveVideoRow[] }>('/api/admin/drive-videos');
      setVideos(result.videos);
      setPicked((current) => current.filter((fileId) => result.videos.some((video) => video.fileId === fileId && video.ready)));
      if (!result.videos.length) setMessage('Thư mục Drive chưa có video nào.');
    } catch (cause) { setMessage((cause as Error).message); }
    finally { setBusy(false); }
  }

  function toggle(fileId: string) {
    setPicked((current) => current.includes(fileId)
      ? current.filter((value) => value !== fileId)
      : current.length >= MAX_DESIGN_VIDEOS ? current : [...current, fileId]);
  }

  async function create() {
    if (!planned.ok) return;
    const plan = planned.plan;
    const confirmed = window.confirm(`Tạo ${plan.groupCount} combination (mỗi nhóm quota ${plan.quotaPerGroup}) và bật chúng ngay?`
      + (otherEnabled ? `\n\nCòn ${otherEnabled} combination khác đang bật; chúng vẫn được phân bổ cho đến khi bạn tạm ngưng.` : ''));
    if (!confirmed) return;
    setBusy(true); setMessage('');
    try {
      const result = await request<GeneratedDesign>('/api/admin/combinations/counterbalanced', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fileIds: picked, expectedParticipants: expected, title: title.trim() || undefined }),
      });
      setMessage(`Đã tạo ${result.groupCount} combination, mỗi nhóm quota ${result.quotaPerGroup}.`);
      setPicked([]);
      onCreated();
    } catch (cause) { setMessage((cause as Error).message); }
    finally { setBusy(false); }
  }

  return <section className={styles.panel}>
    <div className={styles.panelHeader}>
      <div><h2>Tạo combination counterbalanced từ Drive</h2><p>Chọn {MIN_DESIGN_VIDEOS}–{MAX_DESIGN_VIDEOS} video theo thứ tự A, B, C…; hệ thống tạo k! nhóm, mỗi nhóm là một thứ tự xem khác nhau.</p></div>
      <div className={styles.toolbar}><button className={styles.button} type="button" disabled={busy} onClick={() => void loadVideos()}><Icon name="refresh" size={15} /> {videos ? 'Tải lại danh sách' : 'Tải danh sách video từ Drive'}</button></div>
    </div>
    {message && <p className={styles.message}>{message}</p>}
    {videos && <>
      <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Chọn</th><th>Nhãn</th><th>Video</th><th>Thời lượng</th><th>Dung lượng</th><th>Trạng thái</th></tr></thead><tbody>
        {videos.map((video) => {
          const index = picked.indexOf(video.fileId);
          return <tr key={video.fileId}>
            <td><input type="checkbox" aria-label={`Chọn ${video.name}`} checked={index >= 0} disabled={!video.ready || busy || (index < 0 && picked.length >= MAX_DESIGN_VIDEOS)} onChange={() => toggle(video.fileId)} /></td>
            <td><strong>{index >= 0 ? videoLabel(index) : ''}</strong></td>
            <td><strong>{video.name}</strong><br /><span className={styles.muted}>{video.fileId}</span></td>
            <td>{video.durationSeconds == null ? '—' : minutes(video.durationSeconds)}</td>
            <td>{megabytes(video.sizeBytes)}</td>
            <td>{video.ready ? 'Sẵn sàng' : video.issue === 'UNSUPPORTED_TYPE' ? 'Định dạng chưa hỗ trợ (cần MP4/WebM)' : 'Drive đang xử lý'}</td>
          </tr>;
        })}
      </tbody></table></div>
      <div className={styles.panelHeader}>
        <div className={styles.toolbar}>
          <input className={styles.input} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Tên thiết kế (tùy chọn)" aria-label="Tên thiết kế" />
          <label className={styles.muted}>Số người tham gia dự kiến (M) <input className={styles.select} type="number" min="1" value={participants} onChange={(event) => setParticipants(event.target.value)} aria-label="Số người tham gia dự kiến" /></label>
        </div>
        <button className={styles.primary} type="button" disabled={busy || !planned.ok} onClick={() => void create()}>{planned.ok ? `Tạo ${planned.plan.groupCount} combination` : 'Tạo combination'}</button>
      </div>
      <div className={styles.designPreview} aria-live="polite">
        {!planned.ok
          ? <p className={styles.muted}>{planned.error === 'VIDEO_COUNT_OUT_OF_RANGE' ? `Đã chọn ${picked.length} video; cần ${MIN_DESIGN_VIDEOS}–${MAX_DESIGN_VIDEOS}.` : 'Nhập số người tham gia dự kiến (số nguyên dương).'}</p>
          : <>
            <p><strong>k = {planned.plan.videoCount}</strong> video mỗi người · <strong>K = {planned.plan.videoCount}! = {planned.plan.groupCount}</strong> nhóm · quota mỗi nhóm <strong>⌈{planned.plan.expectedParticipants}/{planned.plan.groupCount}⌉ = {planned.plan.quotaPerGroup}</strong> · tổng {planned.plan.totalCapacity} suất · mỗi người xem khoảng {minutes(totalSeconds)}.</p>
            {planned.plan.warnings.includes('FEWER_PARTICIPANTS_THAN_GROUPS') && <p className={styles.message}>M ({planned.plan.expectedParticipants}) nhỏ hơn số nhóm ({planned.plan.groupCount}): sẽ có thứ tự không ai xem, thiết kế không còn cân bằng hoàn toàn.</p>}
            {planned.plan.warnings.includes('UNEVEN_GROUPS') && <p className={styles.message}>M không chia hết cho {planned.plan.groupCount}: các nhóm sẽ lệch nhau tối đa 1 người. Nên chọn M là bội số của {planned.plan.groupCount}.</p>}
            {otherEnabled > 0 && <p className={styles.message}>Đang có {otherEnabled} combination khác được bật. Chúng vẫn được phân bổ song song cho đến khi bạn bấm “Tạm ngưng”.</p>}
            <p className={styles.muted}>{planned.plan.groups.map((group) => `G${group.group}: ${group.labels.join('→')}`).join(' · ')}</p>
          </>}
      </div>
    </>}
  </section>;
}
