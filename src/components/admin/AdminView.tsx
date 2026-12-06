'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/ui/Icon';
import { studyErrorMessage } from '@/lib/study/error-messages';
import { AdminShell } from './AdminShell';
import { CounterbalancePanel } from './CounterbalancePanel';
import styles from './AdminView.module.css';

export type AdminSection = 'overview' | 'invitations' | 'combinations' | 'participants' | 'exports' | 'admins' | 'sessions' | 'audit';

interface InvitationRow { id: string; email: string; status: string; deliveryStatus: string; source: string; createdAt: string | null; acceptedAt: string | null }
interface ParticipantRow { id: string; email: string; name: string; combination: string; status: string; sourceMode: string | null; invitationSource: string; isTest?: boolean; updatedAt: string }
interface CombinationRow { id: string; title: string; targetQuota: number; completedCount: number; heldCount: number; enabled: boolean; version: number; videoCount: number }
interface AdminData { mode: 'demo' | 'configured'; metrics: Record<string, number>; invitations: InvitationRow[]; participants: ParticipantRow[]; combinations: CombinationRow[] }

async function loadAdminData() {
  const response = await fetch('/api/admin/overview', { cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? 'Không thể tải dữ liệu quản trị.');
  return (body.data ?? body) as AdminData;
}

function Badge({ status }: { status: string }) {
  const variant = ['watching', 'active', 'post_study', 'completing'].includes(status) ? styles.active
    : ['completed', 'accepted'].includes(status) ? styles.complete
    : ['released', 'invalid', 'invited'].includes(status) ? '' : styles.waiting;
  const labels: Record<string, string> = { watching: 'Đang xem', active: 'Đang làm', post_study: 'Post-study', completing: 'Đang hoàn tất', invalid: 'Không hợp lệ', released: 'Đã trả suất', invited: 'Đã mời', consented: 'Đã đồng thuận', pre_study: 'Xong pre-study', completed: 'Hoàn tất', accepted: 'Đã tham gia', reserved: 'Đang giữ suất', retry_required: 'Cần làm lại', pending: 'Đang chờ', sent: 'Đã gửi', send_failed: 'Gửi lỗi', failed: 'Gửi lỗi', unconfigured: 'Chưa cấu hình', demo: 'Demo', link: 'Qua link', revoked: 'Đã thu hồi', expired: 'Hết hạn', exhausted: 'Hết lượt' };
  return <span className={`${styles.badge} ${variant}`}>{labels[status] ?? status}</span>;
}

export function AdminView({ section }: { section: AdminSection }) {
  const [data, setData] = useState<AdminData | null>(null);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [combinationTitle, setCombinationTitle] = useState('');
  const [combinationQuota, setCombinationQuota] = useState('10');
  const [busy, setBusy] = useState(false);
  useEffect(() => { void loadAdminData().then(setData).catch((cause) => setError((cause as Error).message)); }, []);
  const title = { overview: 'Tổng quan study', invitations: 'Quản lý lời mời', combinations: 'Combination và quota', participants: 'Người tham gia', exports: 'Xuất dữ liệu nghiên cứu', admins: 'Quản trị viên', sessions: 'Phiên đang hoạt động', audit: 'Audit log' }[section];
  const description = { overview: 'Theo dõi quota, tiến trình và tình trạng hiện tại của nghiên cứu.', invitations: 'Người tham gia vào study bằng lời mời qua email hoặc bằng link tham gia; cả hai đều phải đăng nhập bằng email đã xác minh.', combinations: 'Theo dõi nội dung, quota đã hoàn tất, suất đang giữ và khả năng tiếp nhận.', participants: 'Kiểm tra trạng thái phân bổ, phiên đang chạy và kết quả của từng participant.', exports: 'Tải dữ liệu đã được phép dưới dạng CSV hoặc JSON có phiên bản.', admins: 'Cấp hoặc gỡ quyền admin theo email. Email chưa từng đăng nhập sẽ thành admin ở lần đăng nhập đầu tiên.', sessions: 'Participant đang giữ suất, đang xem hoặc đang làm post-study. Tự cập nhật mỗi 5 giây.', audit: 'Lịch sử thao tác của admin: lời mời, combination, cấp/gỡ admin, reset, cấp suất, gia hạn, đánh dấu test.' }[section];
  const active = section === 'overview' ? '/admin' : `/admin/${section}`;
  async function invite() {
    if (!email.trim()) return;
    setBusy(true);
    try {
      const response = await fetch('/api/admin/invitations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, idempotencyKey: crypto.randomUUID() }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Không thể tạo lời mời.');
      setEmail('');
      setData(await loadAdminData());
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function createCombination() {
    const targetQuota = Number(combinationQuota);
    if (!combinationTitle.trim() || !Number.isSafeInteger(targetQuota) || targetQuota < 0) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/admin/combinations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: combinationTitle, targetQuota }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Không thể tạo combination.');
      setCombinationTitle('');
      setData(await loadAdminData());
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function patchCombination(id: string, patch: { targetQuota?: number; enabled?: boolean }) {
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/admin/combinations/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? 'Không thể cập nhật combination.');
      setData(await loadAdminData());
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  function exportData(format: 'csv' | 'json', includeTest = false) {
    const anchor = document.createElement('a');
    anchor.href = `/api/admin/exports?format=${format}${includeTest ? '&includeTest=1' : ''}`;
    anchor.download = `student-study-export.${format}`;
    anchor.click();
  }
  return <AdminShell active={active} title={title} description={description} mode={data?.mode} actions={<button className={styles.button} type="button" onClick={() => void loadAdminData().then(setData).catch((cause) => setError((cause as Error).message))}><Icon name="refresh" size={15} /> Làm mới</button>}>
    {error && <p className={styles.message}>{error}</p>}
    {!data && !error && <section className={styles.panel}><p className={styles.empty}>Đang tải dữ liệu quản trị…</p></section>}
    {data && section === 'overview' && <Overview data={data} />}
    {data && section === 'invitations' && <><section className={styles.panel}><div className={styles.panelHeader}><div><h2>Mời participant</h2><p>Lời mời không giữ trước quota.</p></div><div className={styles.toolbar}><input className={styles.input} type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="student@example.com" /><button className={styles.primary} type="button" disabled={busy || !email.trim()} onClick={() => void invite()}><Icon name="mail" size={15} />{busy ? 'Đang gửi…' : 'Gửi lời mời'}</button></div></div><InvitationTable rows={data.invitations} /></section><InvitationLinksPanel onChange={() => void loadAdminData().then(setData)} /></>}
    {data && section === 'combinations' && <><CounterbalancePanel otherEnabled={data.combinations.filter((row) => row.enabled).length} onCreated={() => void loadAdminData().then(setData)} /><section className={styles.panel}><div className={styles.panelHeader}><div><h2>Tạo combination placeholder</h2><p>Placeholder mới luôn bị tạm ngưng cho đến khi pipeline cung cấp version có video hợp lệ; quota được bảo vệ bởi server.</p></div><div className={styles.toolbar}><input className={styles.input} value={combinationTitle} onChange={(event) => setCombinationTitle(event.target.value)} placeholder="Tên combination" /><input className={styles.select} type="number" min="0" value={combinationQuota} onChange={(event) => setCombinationQuota(event.target.value)} aria-label="Target quota" /><button className={styles.primary} type="button" disabled={busy || !combinationTitle.trim()} onClick={() => void createCombination()}>Tạo</button></div></div></section><CombinationTable rows={data.combinations} busy={busy} onPatch={(id, patch) => void patchCombination(id, patch)} /></>}
    {data && section === 'participants' && <ParticipantTable rows={data.participants} />}
    {data && section === 'admins' && <AdminsPanel />}
    {data && section === 'sessions' && <SessionsPanel />}
    {data && section === 'audit' && <AuditPanel />}
    {data && section === 'exports' && <section className={styles.exportGrid}><article className={styles.exportCard}><Icon name="export" /><h2>CSV package</h2><p>Nhiều bảng dành cho phân tích: participant, assignment, questionnaire và telemetry hợp lệ. Dữ liệu nhận dạng được tách riêng.</p><button className={styles.primary} type="button" onClick={() => exportData('csv')}>Tải CSV package</button></article><article className={styles.exportCard}><Icon name="database" /><h2>JSON có cấu trúc</h2><p>Giữ quan hệ lồng nhau, phiên bản form/content/algorithm, timestamp và metadata của export.</p><button className={styles.primary} type="button" onClick={() => exportData('json')}>Tải JSON</button></article><article className={styles.exportCard}><Icon name="warning" /><h2>Gồm cả dữ liệu test</h2><p>Mặc định export bỏ các participant được đánh dấu test. Dùng các nút này khi cần kiểm tra dữ liệu test.</p><button className={styles.button} type="button" onClick={() => exportData('csv', true)}>CSV kèm test</button> <button className={styles.button} type="button" onClick={() => exportData('json', true)}>JSON kèm test</button></article></section>}
  </AdminShell>;
}

function Overview({ data }: { data: AdminData }) {
  const metrics = [['Đã mời', 'invited'], ['Giữ suất', 'reserved'], ['Đang xem', 'active'], ['Post-study', 'postStudy'], ['Hoàn tất', 'completed'], ['Còn trống', 'available']] as const;
  return <><section className={styles.metrics}>{metrics.map(([label, key]) => <article className={styles.metric} key={key}><span>{label}</span><strong>{data.metrics[key] ?? 0}</strong></article>)}</section><div className={styles.grid}><ParticipantTable rows={data.participants} compact /><CombinationTable rows={data.combinations} compact /></div></>;
}

function sourceLabel(source: string) { return source === 'link' ? 'Link tham gia' : 'Email'; }

function InvitationTable({ rows }: { rows: InvitationRow[] }) {
  return <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Email</th><th>Tham gia qua</th><th>Trạng thái</th><th>Tạo lúc</th><th>Đã tham gia</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.email}</strong></td><td>{sourceLabel(row.source)}</td><td><Badge status={row.status === 'accepted' ? 'accepted' : row.status === 'send_failed' ? 'send_failed' : row.deliveryStatus} /></td><td>{row.createdAt ? new Date(row.createdAt).toLocaleString('vi-VN') : '—'}</td><td>{row.acceptedAt ? new Date(row.acceptedAt).toLocaleString('vi-VN') : '—'}</td></tr>)}</tbody></table></div>;
}

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: 'all', label: 'Tất cả trạng thái' },
  { value: 'invited', label: 'Đã mời' },
  { value: 'consented', label: 'Đã đồng thuận' },
  { value: 'pre_study', label: 'Xong pre-study' },
  { value: 'reserved', label: 'Đang giữ suất' },
  { value: 'watching', label: 'Đang xem' },
  { value: 'post_study', label: 'Post-study' },
  { value: 'retry_required', label: 'Cần làm lại' },
  { value: 'released', label: 'Đã trả suất' },
  { value: 'completed', label: 'Hoàn tất' },
];

function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : (words[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

function sourceModeLabel(mode: string | null) {
  return mode === 'zip' ? 'Tải về' : mode === 'stream' ? 'Streaming' : '—';
}

/** Name, email and short pID of a participant; the full pID stays available on hover and in search. */
function ParticipantCell({ id, name, email, isTest }: { id: string; name: string; email: string; isTest?: boolean }) {
  return <div className={styles.person}>
    <span className={styles.avatar} aria-hidden="true">{initials(name)}</span>
    <div className={styles.personText}>
      <Link href={`/admin/participants/${id}`} className={styles.personName}>{name}</Link>
      {isTest && <span className={`${styles.badge} ${styles.waiting}`}>Test</span>}
      <span className={styles.muted}>{email}</span>
      <span className={styles.pid} title={id}>pID {id.slice(0, 8)}</span>
    </div>
  </div>;
}

/** Icon link to the participant detail page, where admins follow and manage the participant. */
function EditLink({ id, name }: { id: string; name: string }) {
  return <Link href={`/admin/participants/${id}`} className={styles.iconButton} aria-label={`Xem và quản lý ${name}`} title="Xem chi tiết và quản lý" data-testid={`edit-participant-${id}`}>
    <Icon name="edit" size={16} />
  </Link>;
}

function ParticipantTable({ rows, compact = false }: { rows: ParticipantRow[]; compact?: boolean }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = rows.filter((row) => (
    (status === 'all' || row.status === status)
    && (!normalizedQuery || [row.id, row.email, row.name].some((value) => value.toLowerCase().includes(normalizedQuery)))
  ));
  const visible = compact ? filtered.slice(0, 8) : filtered;
  return <section className={styles.panel}>
    <div className={styles.panelHeader}>
      <div><h2>{compact ? 'Participant gần đây' : 'Danh sách participant'}</h2><p>{visible.length} / {rows.length} người</p></div>
      {!compact && <div className={styles.toolbar}>
        <label className={styles.searchBox}><Icon name="search" size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm tên, email hoặc pID" aria-label="Tìm participant" /></label>
        <select className={styles.select} value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Lọc theo trạng thái">
          {STATUS_FILTERS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>}
    </div>
    {visible.length === 0 ? <p className={styles.empty}>Không có participant phù hợp.</p> : <div className={styles.tableWrap}><table className={styles.table}>
      <thead><tr><th>Participant</th><th>Combination</th><th>Trạng thái</th>{!compact && <><th>Tham gia qua</th><th>Nguồn phát</th><th>Cập nhật</th></>}<th className={styles.actionsHead}>Thao tác</th></tr></thead>
      <tbody>{visible.map((row) => <tr key={row.id}>
        <td><ParticipantCell id={row.id} name={row.name} email={row.email} isTest={row.isTest} /></td>
        <td>{row.combination}</td>
        <td><Badge status={row.status} /></td>
        {!compact && <><td>{sourceLabel(row.invitationSource)}</td><td>{sourceModeLabel(row.sourceMode)}</td><td className={styles.nowrap}>{new Date(row.updatedAt).toLocaleString('vi-VN')}</td></>}
        <td className={styles.actionsCell}><EditLink id={row.id} name={row.name} /></td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function CombinationTable({ rows, compact = false, busy = false, onPatch }: { rows: CombinationRow[]; compact?: boolean; busy?: boolean; onPatch?: (id: string, patch: { targetQuota?: number; enabled?: boolean }) => void }) {
  return <section className={styles.panel}><div className={styles.panelHeader}><div><h2>{compact ? 'Quota combinations' : 'Quản lý combinations'}</h2><p>Capacity được tính từ dữ liệu assignment hiện hành.</p></div></div><div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Combination</th><th>Quota</th><th>Đã hoàn tất</th><th>Đang giữ</th>{!compact && <><th>Target quota</th><th>Trạng thái</th></>}</tr></thead><tbody>{rows.map((row) => { const used = row.completedCount + row.heldCount; return <tr key={row.id}><td><strong>{row.title}</strong><br/><span className={styles.muted}>v{row.version} · {row.videoCount} video</span></td><td className={styles.capacity}><strong>{used} / {row.targetQuota}</strong><div className={styles.capacityTrack}><span style={{ width: `${Math.min(100, used / Math.max(1, row.targetQuota) * 100)}%` }} /></div></td><td>{row.completedCount}</td><td>{row.heldCount}</td>{!compact && <><td><input className={styles.select} type="number" min={used} defaultValue={row.targetQuota} disabled={busy} aria-label={`Quota ${row.title}`} onBlur={(event) => { const targetQuota = Number(event.target.value); if (Number.isSafeInteger(targetQuota) && targetQuota !== row.targetQuota) onPatch?.(row.id, { targetQuota }); }} /></td><td><button className={row.enabled ? styles.danger : styles.button} type="button" disabled={busy} onClick={() => onPatch?.(row.id, { enabled: !row.enabled })}>{row.enabled ? 'Tạm ngưng' : 'Kích hoạt'}</button></td></>}</tr>; })}</tbody></table></div></section>;
}

interface InvitationLinkRow { id: string; label: string; createdAt: string; expiresAt: string | null; maxUses: number | null; useCount: number; revokedAt: string | null; status: string }

async function adminRequest<T>(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: 'no-store', ...init, headers: init?.body ? { 'content-type': 'application/json' } : undefined });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? 'Không thể hoàn tất yêu cầu.');
  return (body.data ?? body) as T;
}

/** Shareable invitation links (BR-2.6–2.10). A link's URL is shown once: only its hash is stored. */
function InvitationLinksPanel({ onChange }: { onChange: () => void }) {
  const [links, setLinks] = useState<InvitationLinkRow[]>([]);
  const [label, setLabel] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [maxUses, setMaxUses] = useState('');
  const [created, setCreated] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const reload = useCallback(() => adminRequest<InvitationLinkRow[]>('/api/admin/invitation-links').then(setLinks), []);
  useEffect(() => { void reload().catch((cause) => setError((cause as Error).message)); }, [reload]);
  async function create() {
    setBusy(true); setError(''); setCopied(false);
    try {
      const result = await adminRequest<{ link: InvitationLinkRow; token: string }>('/api/admin/invitation-links', {
        method: 'POST',
        body: JSON.stringify({ label, expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null, maxUses: maxUses || null }),
      });
      setCreated(`${window.location.origin}/join/${result.token}`);
      setLabel(''); setExpiresAt(''); setMaxUses('');
      await reload();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true); setError('');
    try {
      await adminRequest(`/api/admin/invitation-links/${id}`, { method: 'PATCH', body: JSON.stringify({ revoked: true }) });
      await reload();
      onChange();
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  async function copy() {
    await navigator.clipboard.writeText(created).then(() => setCopied(true)).catch(() => setCopied(false));
  }
  return <section className={styles.panel}>
    <div className={styles.panelHeader}><div><h2>Link tham gia</h2><p>Ai có link và đăng nhập bằng email đã xác minh đều có thể tham gia. Link chỉ hiển thị một lần khi tạo.</p></div>
      <div className={styles.toolbar}>
        <input className={styles.input} value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} placeholder="Nhãn (vd: Lớp HCI 2026)" aria-label="Nhãn link" />
        <input className={styles.input} type="datetime-local" value={expiresAt} onChange={(event) => setExpiresAt(event.target.value)} aria-label="Hết hạn lúc (không bắt buộc)" />
        <input className={styles.select} type="number" min={1} value={maxUses} onChange={(event) => setMaxUses(event.target.value)} placeholder="Số lượt tối đa" aria-label="Số lượt tối đa (không bắt buộc)" />
        <button className={styles.primary} type="button" disabled={busy} onClick={() => void create()}><Icon name="mail" size={15} />Tạo link</button>
      </div>
    </div>
    {error && <p className={styles.muted} role="alert">{error}</p>}
    {created && <div className={styles.toolbar} role="status"><input className={styles.input} readOnly value={created} aria-label="Link tham gia vừa tạo" onFocus={(event) => event.target.select()} /><button className={styles.button} type="button" onClick={() => void copy()}>{copied ? 'Đã copy' : 'Copy link'}</button><span className={styles.muted}>Hãy lưu link ngay: sau khi rời trang sẽ không xem lại được.</span></div>}
    <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Nhãn</th><th>Trạng thái</th><th>Đã dùng</th><th>Hết hạn</th><th>Tạo lúc</th><th></th></tr></thead><tbody>{links.map((link) => <tr key={link.id}>
      <td><strong>{link.label || '—'}</strong></td>
      <td><Badge status={link.status} /></td>
      <td>{link.useCount}{link.maxUses != null ? ` / ${link.maxUses}` : ''}</td>
      <td>{link.expiresAt ? new Date(link.expiresAt).toLocaleString('vi-VN') : 'Không'}</td>
      <td>{new Date(link.createdAt).toLocaleString('vi-VN')}</td>
      <td>{link.status !== 'revoked' && <button className={styles.danger} type="button" disabled={busy} onClick={() => void revoke(link.id)}>Thu hồi</button>}</td>
    </tr>)}</tbody></table></div>
  </section>;
}

interface AdminRow { email: string; status: 'active' | 'pending'; grantedAt: string | null; grantedBy: string | null; isSelf: boolean }

async function adminsRequest(method: 'GET' | 'POST' | 'DELETE', email?: string) {
  const response = await fetch('/api/admin/admins', {
    method,
    cache: 'no-store',
    headers: email ? { 'content-type': 'application/json' } : undefined,
    body: email ? JSON.stringify({ email }) : undefined,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(adminErrorMessage(body.code, body.error));
  return (body.data ?? body) as AdminRow[];
}

function adminErrorMessage(code: string | undefined, fallback: string | undefined) {
  // Shared Vietnamese texts (error-messages.ts); unknown codes fall back to the server text.
  return code && code in ADMIN_ERROR_CODES ? studyErrorMessage(code) : fallback ?? 'Không thể cập nhật danh sách admin.';
}

const ADMIN_ERROR_CODES = { ADMIN_SELF_REVOKE: 1, ADMIN_ROLE_FROM_CLERK: 1, ADMIN_NOT_FOUND: 1, INVALID_EMAIL: 1 };

/** BR-1.10: grant or remove the admin role by email. */
function AdminsPanel() {
  const [rows, setRows] = useState<AdminRow[] | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const run = useCallback(async (operation: () => Promise<AdminRow[]>) => {
    setBusy(true); setMessage('');
    try { setRows(await operation()); } catch (cause) { setMessage((cause as Error).message); } finally { setBusy(false); }
  }, []);
  useEffect(() => { void adminsRequest('GET').then(setRows).catch((cause) => setMessage((cause as Error).message)); }, []);
  async function grant() {
    const value = email.trim();
    if (!value) return;
    await run(() => adminsRequest('POST', value));
    setEmail('');
  }
  async function revoke(row: AdminRow) {
    if (!window.confirm(`Gỡ quyền admin của ${row.email}?`)) return;
    await run(() => adminsRequest('DELETE', row.email));
  }
  return <section className={styles.panel}>
    <div className={styles.panelHeader}>
      <div><h2>Thêm admin</h2><p>Admin có toàn quyền: lời mời, combination, dữ liệu participant và xuất dữ liệu.</p></div>
      <form className={styles.toolbar} onSubmit={(event) => { event.preventDefault(); void grant(); }}>
        <input className={styles.input} type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="admin@example.com" aria-label="Email admin mới" data-testid="admin-grant-email" />
        <button className={styles.primary} type="submit" disabled={busy || !email.trim()} data-testid="admin-grant-submit"><Icon name="shield" size={15} />{busy ? 'Đang lưu…' : 'Thêm admin'}</button>
      </form>
    </div>
    {message && <p className={styles.message}>{message}</p>}
    {!rows ? <p className={styles.empty}>Đang tải danh sách admin…</p> : <div className={styles.tableWrap}><table className={styles.table} data-testid="admin-list">
      <thead><tr><th>Email</th><th>Trạng thái</th><th>Cấp bởi</th><th></th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.email}>
        <td>{row.email}{row.isSelf ? ' (bạn)' : ''}</td>
        <td><span className={`${styles.badge} ${row.status === 'active' ? styles.complete : styles.waiting}`}>{row.status === 'active' ? 'Đang là admin' : 'Chờ đăng nhập'}</span></td>
        <td>{row.grantedBy ?? '—'}</td>
        <td>{!row.isSelf && <button className={styles.button} type="button" disabled={busy} onClick={() => void revoke(row)} data-testid={`admin-revoke-${row.email}`}>Gỡ quyền</button>}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

interface SessionRow { participantId: string; email: string; name: string; isTest: boolean; phase: 'preparing' | 'watching' | 'post_study'; combinationTitle: string; videoCount: number; currentVideoSequence: number | null; sourceMode: string | null; reservationExpiresAt: string | null; leaseExpiresAt: string | null; lastEventAt: string | null }

const PHASE_LABELS: Record<SessionRow['phase'], string> = { preparing: 'Đang chuẩn bị', watching: 'Đang xem', post_study: 'Post-study' };

function ago(value: string | null) {
  if (!value) return '—';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(value)) / 1000));
  return seconds < 60 ? `${seconds}s trước` : `${Math.floor(seconds / 60)} phút trước`;
}

/** BR-15.14: participants preparing or in a live attempt, refreshed every 5 s. */
function SessionsPanel() {
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      fetch('/api/admin/sessions', { cache: 'no-store' })
        .then(async (response) => {
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body.error ?? 'Không thể tải phiên đang hoạt động.');
          if (current) { setRows((body.data ?? body) as SessionRow[]); setError(''); }
        })
        .catch((cause) => { if (current) setError((cause as Error).message); });
    };
    load();
    const timer = window.setInterval(load, 5000);
    return () => { current = false; window.clearInterval(timer); };
  }, []);
  return <section className={styles.panel} data-testid="sessions-panel">
    {error && <p className={styles.message}>{error}</p>}
    {!rows ? <p className={styles.empty}>Đang tải…</p> : rows.length === 0 ? <p className={styles.empty}>Hiện không có ai đang làm study.</p>
      : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Participant</th><th>Giai đoạn</th><th>Combination</th><th>Video</th><th>Nguồn</th><th>Event gần nhất</th><th className={styles.actionsHead}>Thao tác</th></tr></thead><tbody>
        {rows.map((row) => <tr key={row.participantId}>
          <td><ParticipantCell id={row.participantId} name={row.name} email={row.email} isTest={row.isTest} /></td>
          <td><span className={`${styles.badge} ${row.phase === 'preparing' ? styles.waiting : styles.active}`}>{PHASE_LABELS[row.phase]}</span></td>
          <td>{row.combinationTitle}</td>
          <td>{row.currentVideoSequence == null ? '—' : `${Math.min(row.currentVideoSequence + 1, row.videoCount)}/${row.videoCount}`}</td>
          <td>{row.sourceMode === 'zip' ? 'Tải về' : row.sourceMode === 'stream' ? 'Streaming' : '—'}</td>
          <td>{ago(row.lastEventAt)}</td>
          <td className={styles.actionsCell}><EditLink id={row.participantId} name={row.name} /></td>
        </tr>)}
      </tbody></table></div>}
  </section>;
}

interface AuditRow { id: string; action: string; actorEmail: string | null; targetType: string; targetId: string; metadata: Record<string, unknown>; createdAt: string | null }

const AUDIT_LABELS: Record<string, string> = {
  'participant.reset': 'Reset lần chạy', 'participant.assign': 'Cấp combination', 'participant.extend': 'Gia hạn giữ suất',
  'participant.mark-test': 'Đánh dấu test', 'admin.granted': 'Thêm admin', 'admin.revoked': 'Gỡ admin',
  'invitation_link.created': 'Tạo link mời', 'invitation_link.revoked': 'Thu hồi link mời', 'study_data.exported': 'Xuất dữ liệu',
};

/** BR-15.16: recent admin actions. */
function AuditPanel() {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch('/api/admin/audit', { cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error ?? 'Không thể tải audit log.');
        setRows((body.data ?? body) as AuditRow[]);
      })
      .catch((cause) => setError((cause as Error).message));
  }, []);
  return <section className={styles.panel} data-testid="audit-panel">
    {error && <p className={styles.message}>{error}</p>}
    {!rows ? <p className={styles.empty}>Đang tải…</p> : rows.length === 0 ? <p className={styles.empty}>Chưa có thao tác nào.</p>
      : <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Thời gian</th><th>Admin</th><th>Thao tác</th><th>Đối tượng</th><th>Chi tiết</th></tr></thead><tbody>
        {rows.map((row) => <tr key={row.id}>
          <td>{row.createdAt ? new Date(row.createdAt).toLocaleString('vi-VN') : '—'}</td>
          <td>{row.actorEmail ?? '—'}</td>
          <td>{AUDIT_LABELS[row.action] ?? row.action}</td>
          <td>{row.targetType === 'participant' ? <Link href={`/admin/participants/${row.targetId}`}>{row.targetId}</Link> : `${row.targetType}: ${row.targetId}`}</td>
          <td><code>{JSON.stringify(row.metadata)}</code></td>
        </tr>)}
      </tbody></table></div>}
  </section>;
}
