'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { StudyApiError, studyClient } from '@/lib/study/client';
import { useFormTiming } from '@/lib/study/form-timing';
import { ChoiceField, RequiredLegend, ScaleField, TextField, useQuestionForm, type QuestionSpec } from './QuestionFields';
import { checkStreamingReadiness } from '@/lib/study/readiness-client';
import { DEV_CONSENT_NAME, DEV_PRE_STUDY_ANSWERS, devTiming } from '@/lib/study/dev-mode';
import {
  hasPreparedPackage,
  prepareLocalPackage,
  restorePreparedPackage,
  storedPackageBytes,
  supportsLocalPackage,
  type LocalPackageProgress,
} from '@/lib/study/local-package';
import type { SourceMode, StudyPackageDescriptor, StudyStatus } from '@/types/study';
import { ParticipantShell, StudyPanel, participantStyles } from './ParticipantShell';
import { Countdown } from './Countdown';
import styles from './StudyFlow.module.css';

type PreStep = 'introduction' | 'consent' | 'pre-study' | 'assignment' | 'preparation';

function initialStep(status: StudyStatus): PreStep {
  // A completed assignment ends that run; the next run starts again from the pre-study.
  if (status.assignment && !['released', 'completed'].includes(status.assignment.status)) return 'preparation';
  if (status.preStudySubmitted) return 'assignment';
  if (status.consented) return 'pre-study';
  return 'introduction';
}

function formatDuration(seconds: number) {
  const minutes = Math.round(seconds / 60);
  return minutes > 0 ? `${minutes} phút` : `${seconds} giây`;
}

function Introduction({ next }: { next: () => void }) {
  return <StudyPanel eyebrow="Trước khi bắt đầu" title="Chào mừng bạn đến với nghiên cứu" description="Bạn sẽ xem một playlist bài giảng được hệ thống phân bổ và trả lời hai bảng câu hỏi ngắn. Hãy đọc kỹ quy trình trước khi tiếp tục.">
    <div className={styles.stack}>
      <div className={styles.introGrid}>
        <article className={styles.infoCard}><span className={styles.infoIcon}><Icon name="list" /></span><h2>Một playlist duy nhất</h2><p>Bạn được phân bổ một tổ hợp bài giảng dựa trên câu trả lời trước study.</p></article>
        <article className={styles.infoCard}><span className={styles.infoIcon}><Icon name="clock" /></span><h2>Liên tục, không gián đoạn</h2><p>Sau khi bấm Bắt đầu study, bạn cần ở lại trang cho đến khi hoàn tất.</p></article>
        <article className={styles.infoCard}><span className={styles.infoIcon}><Icon name="shield" /></span><h2>Dữ liệu nghiên cứu</h2><p>Website ghi nhận tiến trình phát, trạng thái trang và câu trả lời đã mô tả.</p></article>
      </div>
      <div className={participantStyles.notice}><Icon name="warning" /><div><strong>Chưa có ràng buộc ở bước này</strong>Bạn có thể rời trang trước khi bấm Bắt đầu study. Sau khi nhận playlist, website sẽ hiển thị thời hạn giữ suất do server cấp.</div></div>
      <div className={participantStyles.actions}><button className={participantStyles.primary} type="button" onClick={next}>Đọc thông tin đồng thuận <Icon name="chevron" size={17} /></button></div>
    </div>
  </StudyPanel>;
}

function Consent({ submitting, onSubmit, back }: { submitting: boolean; onSubmit: (name: string, timing: Record<string, unknown>) => void; back: () => void }) {
  const [checks, setChecks] = useState([false, false, false, false]);
  const [name, setName] = useState('');
  const formTiming = useFormTiming();
  const ready = checks.every(Boolean) && name.trim().length >= 2;
  const labels = [
    'Tôi đã đọc hoặc được giải thích về hoạt động và dữ liệu được thu thập.',
    'Tôi hiểu quy tắc xem liên tục và điều gì xảy ra khi phiên bị gián đoạn.',
    'Tôi hiểu việc tham gia là tự nguyện và biết cách liên hệ nhóm nghiên cứu.',
    'Tôi đồng ý tham gia và cho phép sử dụng dữ liệu theo nội dung đã mô tả.',
  ];
  return <StudyPanel eyebrow="Đồng thuận tham gia" title="Thông tin nghiên cứu" description="Nội dung dưới đây là bản nháp theo đặc tả. Nhóm nghiên cứu cần thay các trường liên hệ và chính sách lưu trữ trước khi thu thập dữ liệu thật.">
    <div className={styles.stack}>
      <div className={styles.reading} tabIndex={0}>
        <h2>Mục đích</h2><p>Nghiên cứu tìm hiểu trải nghiệm học từ các bài giảng được ghi hình. Những người tham gia khác nhau có thể nhận playlist khác nhau.</p>
        <h2>Bạn sẽ làm gì?</h2><p>Trả lời khảo sát đầu, chuẩn bị video, xem toàn bộ playlist ở tốc độ 1× và trả lời khảo sát cuối.</p>
        <h2>Quy tắc xem</h2><ul><li>Không tạm dừng, tua, bỏ qua hoặc đổi tốc độ.</li><li>Không chuyển tab, thu nhỏ, tải lại hoặc rời khỏi chế độ toàn màn hình.</li><li>Nếu gián đoạn, phiên xem không hợp lệ và bạn cần xem lại từ đầu.</li></ul>
        <h2>Dữ liệu được thu thập</h2><p>Câu trả lời và thời gian form, playlist được phân bổ, sự kiện phát video, trạng thái hiển thị/tập trung, lỗi mạng và thông tin trình duyệt tối thiểu. Website không ghi camera, microphone hoặc màn hình của bạn.</p>
        <h2>Tính tự nguyện</h2><p>Bạn có thể từ chối hoặc dừng bất kỳ lúc nào. Việc dừng sẽ làm phiên hiện tại không hợp lệ nhưng không buộc bạn phải tiếp tục.</p>
      </div>
      <div className={styles.checks}>{labels.map((label, index) => <label className={styles.check} key={label}><input type="checkbox" checked={checks[index]} onChange={(event) => setChecks((current) => current.map((value, item) => item === index ? event.target.checked : value))} /><span>{label}</span></label>)}</div>
      <div className={styles.field}><label htmlFor="participant-name">Họ tên xác nhận <span className={styles.required}>*</span></label><input id="participant-name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" /><span className={styles.hint}>Tên được lưu cùng phiên bản biểu mẫu đồng thuận.</span></div>
      <div className={participantStyles.actions}><button className={participantStyles.secondary} type="button" onClick={back}>Quay lại</button><button className={participantStyles.primary} type="button" disabled={!ready || submitting} onClick={() => onSubmit(name, formTiming())}>{submitting ? 'Đang lưu…' : 'Đồng ý và tiếp tục'}</button></div>
    </div>
  </StudyPanel>;
}

const PRE_STUDY_QUESTIONS: readonly QuestionSpec[] = [
  { name: 'age', kind: 'integer', min: 6, max: 120 },
  { name: 'gender', kind: 'choice' },
  { name: 'education', kind: 'choice' },
  { name: 'major', kind: 'text' },
  { name: 'familiarity', kind: 'choice' },
  { name: 'priorStudy', kind: 'choice' },
  { name: 'videoFrequency', kind: 'choice' },
  { name: 'languageComfort', kind: 'choice' },
  { name: 'supportNeeds', kind: 'text' },
];

/** Pre-study v2 (spec C-20): every question required, nothing preselected, scales as radio rows. */
function PreStudy({ submitting, onSubmit }: { submitting: boolean; onSubmit: (answers: Record<string, unknown>, timing: Record<string, unknown>) => void }) {
  const formTiming = useFormTiming();
  const form = useQuestionForm(PRE_STUDY_QUESTIONS);
  const field = (name: string) => ({ name, value: form.values[name] ?? '', error: form.errors[name], onChange: (value: string) => form.set(name, value) });
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const answers = form.validate();
    if (answers) onSubmit(answers, formTiming());
  }
  return <StudyPanel eyebrow="Pre-study" title="Một vài thông tin về bạn" description="Câu trả lời có thể được thuật toán phân bổ playlist sử dụng. Chúng tôi không dùng câu trả lời tự đánh giá như một bài kiểm tra kiến thức.">
    <form className={styles.form} onSubmit={submit} noValidate>
      <RequiredLegend answered={form.answered} total={form.total} />
      <section className={styles.section}><h2>Thông tin chung</h2><div className={styles.fieldGrid}>
        <TextField {...field('age')} label="Tuổi" type="number" min={6} max={120} />
        <ChoiceField {...field('gender')} label="Giới tính" options={[
          { value: 'woman', label: 'Nữ' }, { value: 'man', label: 'Nam' }, { value: 'non-binary', label: 'Phi nhị nguyên' },
          { value: 'self-describe', label: 'Tự mô tả' }, { value: 'prefer-not', label: 'Không muốn trả lời' },
        ]} />
        <ChoiceField {...field('education')} label="Trình độ học vấn hiện tại" options={[
          { value: 'primary', label: 'Tiểu học' }, { value: 'lower-secondary', label: 'THCS' }, { value: 'upper-secondary', label: 'THPT' },
          { value: 'college', label: 'Cao đẳng / nghề' }, { value: 'undergraduate', label: 'Đại học' },
          { value: 'postgraduate', label: 'Sau đại học' }, { value: 'other', label: 'Khác' },
        ]} />
        <TextField {...field('major')} label="Ngành hoặc lĩnh vực học" maxLength={120} hint="Ví dụ: Khoa học máy tính, lớp 11 chuyên Toán." />
      </div></section>
      <section className={styles.section}><h2>Kinh nghiệm học tập</h2><div className={styles.fieldGrid}>
        <div className={styles.fieldFull}><ScaleField {...field('familiarity')} label="Mức độ quen thuộc với chủ đề bài giảng" min={1} max={5} lowLabel="Hoàn toàn chưa quen" highLabel="Rất quen thuộc" /></div>
        <ChoiceField {...field('priorStudy')} label="Bạn đã học chủ đề này trước đây?" options={[
          { value: 'no', label: 'Chưa' }, { value: 'self-study', label: 'Tự học' }, { value: 'course', label: 'Trong môn học' },
          { value: 'work', label: 'Kinh nghiệm thực tế' },
        ]} />
        <ChoiceField {...field('videoFrequency')} label="Tần suất học qua video" options={[
          { value: 'never', label: 'Không bao giờ' }, { value: 'monthly', label: 'Hàng tháng' }, { value: 'weekly', label: 'Hàng tuần' },
          { value: 'several-weekly', label: 'Nhiều lần mỗi tuần' }, { value: 'daily', label: 'Gần như mỗi ngày' },
        ]} />
        <div className={styles.fieldFull}><ScaleField {...field('languageComfort')} label="Mức thoải mái với ngôn ngữ bài giảng" min={1} max={5} lowLabel="Rất khó theo" highLabel="Rất thoải mái" /></div>
        <div className={styles.fieldFull}><TextField {...field('supportNeeds')} multiline maxLength={500} label="Điều gì về nghe, nhìn, ngôn ngữ hoặc quy tắc xem mà nhóm nghiên cứu nên biết?" hint="Không cần cung cấp chẩn đoán y tế. Nếu không có gì đặc biệt, hãy mô tả ngắn điều kiện của bạn (ví dụ: nghe nhìn bình thường, dùng tai nghe)." /></div>
      </div></section>
      <div className={participantStyles.actions}><button className={participantStyles.primary} type="submit" disabled={submitting} data-testid="pre-study-submit">{submitting ? 'Đang lưu…' : 'Lưu và phân bổ playlist'}</button></div>
    </form>
  </StudyPanel>;
}

function AssignmentView({ status, busy, onAssign }: { status: StudyStatus; busy: boolean; onAssign: () => void }) {
  return <StudyPanel eyebrow="Phân bổ playlist" title="Sẵn sàng nhận tổ hợp bài giảng" description="Hệ thống sẽ gọi thuật toán phân bổ và giữ một suất trong quota. Bản phát triển hiện sử dụng bộ chọn mẫu được đánh dấu rõ.">
    <div className={styles.emptyState}><span className={styles.infoIcon}><Icon name="database" /></span><h2>Dữ liệu pre-study đã được lưu</h2><p>Bạn không cần điền lại pre-study nếu suất hết hạn. Hệ thống sẽ chạy lại thuật toán để chọn một combination phù hợp còn chỗ.</p>{status.mode === 'demo' && <div className={`${participantStyles.notice}`}><Icon name="warning" /><div><strong>Development selector</strong>Chế độ demo chọn combination đầu tiên còn quota; đây chưa phải thuật toán nghiên cứu chính thức.</div></div>}<button className={participantStyles.primary} type="button" disabled={busy} onClick={onAssign}>{busy ? 'Đang phân bổ…' : 'Nhận playlist của tôi'}</button></div>
  </StudyPanel>;
}

const LOCAL_ALREADY_PREPARED = 'Video đã được tải về và xác minh trên trình duyệt này; không cần tải lại. Hệ thống sẽ xác nhận lại khi bạn bấm Bắt đầu study.';

function megabytes(bytes: number) {
  return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`;
}

/** C5: the strict period needs a laptop-sized window with fullscreen and a precise pointer. */
function deviceProblem(): string | null {
  if (typeof window === 'undefined') return null;
  const touchOnly = window.matchMedia?.('(pointer: coarse)').matches && !window.matchMedia?.('(any-pointer: fine)').matches;
  if (touchOnly) return 'Study cần laptop hoặc máy tính có chuột/touchpad; điện thoại và máy tính bảng không được hỗ trợ.';
  if (!document.fullscreenEnabled) return 'Trình duyệt này không cho phép chế độ toàn màn hình. Hãy dùng Chrome, Edge, Firefox hoặc Safari bản mới.';
  if (window.innerWidth < 800 || window.innerHeight < 550) {
    return `Cửa sổ trình duyệt đang quá nhỏ (${window.innerWidth}×${window.innerHeight}). Hãy phóng to cửa sổ tối thiểu 800×550.`;
  }
  return null;
}

/** Re-evaluates the device check on resize so a participant can fix the window size in place. */
function useDeviceProblem() {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setProblem(deviceProblem());
    const frame = window.requestAnimationFrame(update);
    window.addEventListener('resize', update);
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener('resize', update); };
  }, []);
  return problem;
}

function Preparation({ status, refresh }: { status: StudyStatus; refresh: () => Promise<void> }) {
  const device = useDeviceProblem();
  // Dev mode keeps going on a small or headless browser, where the runtime bypasses apply.
  const deviceBlocks = Boolean(device) && !status.policy?.devMode;
  // A package verified earlier (in this tab, or stored in OPFS before a reload) stays usable.
  const [localPrepared, setLocalPrepared] = useState(() => Boolean(status.combination
    && hasPreparedPackage(status.participantId ?? '', status.combination.id, status.combination.version)));
  const [localSupported] = useState(() => supportsLocalPackage());
  const [source, setSource] = useState<SourceMode>(localPrepared ? 'zip' : 'stream');
  const [ready, setReady] = useState(localPrepared);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(localPrepared ? LOCAL_ALREADY_PREPARED : '');
  const [descriptor, setDescriptor] = useState<StudyPackageDescriptor | null>(null);
  const [packageUnavailable, setPackageUnavailable] = useState('');
  const [storedBytes, setStoredBytes] = useState(0);
  const [progress, setProgress] = useState<LocalPackageProgress | null>(null);
  /** True while a complete stored package is re-verified on disk (no download). */
  const [verifying, setVerifying] = useState(false);
  const [audioTested, setAudioTested] = useState(false);
  const [audioConfirmed, setAudioConfirmed] = useState(false);
  const [audioMessage, setAudioMessage] = useState('');
  const downloadRef = useRef<AbortController | null>(null);
  const combination = status.combination;
  const assignment = status.assignment;
  const expire = useCallback(() => { void refresh(); }, [refresh]);
  const participantId = status.participantId ?? '';
  const combinationId = combination?.id;
  const combinationVersion = combination?.version;
  /**
   * Downloads the package, or resumes it. When every file is already stored, the worker only
   * re-hashes the chunks on disk and sends no request, so stored data is never downloaded again.
   */
  const prepareLocal = useCallback(async (packageDescriptor: StudyPackageDescriptor, alreadyStored: number) => {
    const controller = new AbortController();
    downloadRef.current = controller;
    const verifyOnly = alreadyStored >= packageDescriptor.totalBytes;
    setBusy(true); setReady(false); setVerifying(verifyOnly);
    setMessage(verifyOnly ? 'Video đã có sẵn trên trình duyệt này; đang kiểm tra lại, không cần tải lại…' : '');
    try {
      setProgress({ bytes: alreadyStored, totalBytes: packageDescriptor.totalBytes, videoNumber: 1, videoCount: packageDescriptor.videos.length });
      const evidence = await prepareLocalPackage(packageDescriptor, { onProgress: setProgress, signal: controller.signal });
      await studyClient.readiness('zip', true, { ...evidence });
      setLocalPrepared(true);
      setSource('zip');
      setReady(true);
      setStoredBytes(evidence.storedBytes);
      setMessage(verifyOnly
        ? `Đã dùng lại ${evidence.videoCount} video lưu trên trình duyệt này (${megabytes(evidence.storedBytes)}) sau khi kiểm tra lại; không tải lại.`
        : `Đã tải và xác minh ${evidence.videoCount} video (${megabytes(evidence.storedBytes)}). Video sẽ phát từ trình duyệt này.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể tải video về trình duyệt.');
      setStoredBytes(await storedPackageBytes(packageDescriptor).catch(() => 0));
    } finally {
      downloadRef.current = null;
      setBusy(false); setProgress(null); setVerifying(false);
    }
  }, []);
  // Reuse before download: restore the package recorded as complete; otherwise, if every file is
  // still stored (for example the completion record was lost), verify it on disk automatically.
  useEffect(() => {
    if (!assignment || !combinationId || combinationVersion == null) return;
    let current = true;
    void (async () => {
      const restored = hasPreparedPackage(participantId, combinationId, combinationVersion)
        || await restorePreparedPackage(participantId, combinationId, combinationVersion).catch(() => false);
      if (!current) return;
      if (restored) {
        setLocalPrepared(true);
        setSource('zip');
        setReady(true);
        setMessage(LOCAL_ALREADY_PREPARED);
      }
      let value: StudyPackageDescriptor;
      try {
        value = await studyClient.package();
      } catch (error) {
        if (!current) return;
        setDescriptor(null);
        setPackageUnavailable(error instanceof StudyApiError && error.code === 'PACKAGE_UNAVAILABLE' ? error.message : '');
        return;
      }
      if (!current) return;
      setDescriptor(value);
      setPackageUnavailable('');
      if (restored) { setStoredBytes(value.totalBytes); return; }
      const stored = await storedPackageBytes(value).catch(() => 0);
      if (!current) return;
      setStoredBytes(stored);
      if (stored >= value.totalBytes) await prepareLocal(value, stored);
    })();
    return () => { current = false; };
  }, [assignment, participantId, combinationId, combinationVersion, prepareLocal]);
  useEffect(() => () => downloadRef.current?.abort(), []);
  if (!combination || !assignment) return null;
  const totalDuration = combination.videos.reduce((sum, video) => sum + video.durationSeconds, 0);
  async function runStreamingReadiness() {
    setBusy(true); setMessage('');
    try {
      if (!combination) throw new Error('Combination không còn khả dụng.');
      const metrics = await checkStreamingReadiness(combination, status.policy);
      await studyClient.readiness('stream', true, metrics);
      setReady(true);
      setMessage(`Streaming sẵn sàng (${metrics.downloadMbps.toFixed(1)} Mbps; yêu cầu ${metrics.requiredMbps.toFixed(1)} Mbps).`);
    }
    catch (error) { setReady(false); setMessage(error instanceof Error ? error.message : 'Không thể kiểm tra.'); }
    finally { setBusy(false); }
  }
  async function downloadLocalPackage() {
    try {
      const packageDescriptor = descriptor ?? await studyClient.package();
      setDescriptor(packageDescriptor);
      await prepareLocal(packageDescriptor, storedBytes);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Không thể tải video về trình duyệt.');
    }
  }
  async function playAudioTest() {
    setAudioMessage('');
    setAudioTested(false);
    setAudioConfirmed(false);
    try {
      const AudioContextClass = window.AudioContext
        ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) throw new Error('Trình duyệt không hỗ trợ kiểm tra âm thanh Web Audio.');
      const audioContext = new AudioContextClass();
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = 523.25;
      gain.gain.value = 0.08;
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.onended = () => { void audioContext.close(); };
      await audioContext.resume();
      oscillator.start();
      oscillator.stop(audioContext.currentTime + 0.7);
      setAudioTested(true);
      setAudioMessage('Âm thử đã phát. Hãy điều chỉnh âm lượng hệ thống nếu cần rồi xác nhận bên dưới.');
    } catch (error) {
      setAudioMessage(error instanceof Error ? error.message : 'Không thể phát âm thử.');
    }
  }
  const canContinue = ready && audioConfirmed && !deviceBlocks;
  return <StudyPanel eyebrow="Chuẩn bị nội dung" title="Playlist của bạn đã được giữ chỗ" description="Chuẩn bị toàn bộ điều kiện trước khi bắt đầu. Việc tải video không kéo dài thời hạn giữ suất.">
    <div className={styles.stack}>
      <div className={styles.assignment}>
        <article className={styles.playlist}><h2>{combination.title}</h2><p>{combination.description}</p><ul className={styles.videoList}>{combination.videos.map((video) => <li className={styles.videoItem} key={video.id}><span className={styles.videoNumber}>{video.sequence}</span><strong>{video.title}</strong><time>{formatDuration(video.durationSeconds)}</time></li>)}</ul></article>
        <aside className={styles.reservation}><span>Suất còn hiệu lực</span><Countdown key={assignment.id} className={styles.countdown} expiresAt={assignment.reservationExpiresAt} serverTime={status.serverTime} onExpire={expire} /><p>{combination.videos.length} video · khoảng {formatDuration(totalDuration)}. Hết giờ, hệ thống sẽ nhả suất và phân bổ lại khi bạn quay lại.</p></aside>
      </div>
      <div><span className={styles.legend}>Chọn nguồn phát</span><div className={styles.sourceGrid}>
        <button type="button" className={`${styles.sourceCard} ${source === 'stream' ? styles.sourceCardActive : ''}`} onClick={() => { setSource('stream'); setReady(false); setMessage(''); }}><span className={styles.sourceIcon}><Icon name="wifi" /></span><h2>Streaming từ cloud</h2><p>Video tải dần trong lúc xem. Phù hợp khi đường truyền ổn định.</p><small>Kiểm tra mạng trước khi bắt đầu</small></button>
        <button type="button" className={`${styles.sourceCard} ${source === 'zip' ? styles.sourceCardActive : ''}`} onClick={() => { setSource('zip'); setReady(localPrepared); setMessage(localPrepared ? LOCAL_ALREADY_PREPARED : ''); }}><span className={styles.sourceIcon}><Icon name="archive" /></span><h2>Tải về trình duyệt</h2><p>Tải toàn bộ video một lần vào bộ nhớ của trình duyệt này rồi phát từ máy; vẫn cần Internet để gửi log.</p><small>Có thể dùng ngay cả khi mạng tốt</small></button>
      </div></div>
      <div className={styles.readiness}>
        <div className={styles.readinessRow}><span>Trạng thái nguồn</span><strong className={ready ? styles.statusOk : styles.statusWait}>{ready ? 'Sẵn sàng' : 'Chưa kiểm tra'}</strong></div>
        {message && <div className={participantStyles.notice} aria-live="polite"><Icon name={ready ? 'check' : 'warning'} /><span>{message}</span></div>}
        {source === 'zip' && <>
          {packageUnavailable
            ? <p className={styles.hint}>{packageUnavailable}</p>
            : !localSupported
              ? <p className={styles.hint}>Trình duyệt này không hỗ trợ lưu video. Hãy dùng bản mới của Chrome, Edge, Firefox hoặc Safari, hoặc chọn streaming.</p>
              : <p className={styles.hint}>{descriptor ? `Dung lượng: ${megabytes(descriptor.totalBytes)}. ` : ''}Video chỉ tải một lần và được giữ trên trình duyệt này, kể cả khi tải lại trang, cho đến khi bạn hoàn tất study. Nếu mạng bị ngắt, phần đã tải được giữ lại để tải tiếp.</p>}
          {progress && <div className={styles.downloadProgress} aria-live="polite"><progress max={progress.totalBytes} value={progress.bytes} /><span>{verifying ? 'Đang kiểm tra video đã lưu' : 'Đang tải video'} {progress.videoNumber}/{progress.videoCount} · {megabytes(progress.bytes)} / {megabytes(progress.totalBytes)}</span></div>}
          {!localPrepared && localSupported && !packageUnavailable && <div className={participantStyles.actions}>
            {busy
              ? <button className={participantStyles.secondary} type="button" onClick={() => downloadRef.current?.abort()}>Dừng tải</button>
              : <button className={participantStyles.primary} type="button" disabled={!descriptor} onClick={() => void downloadLocalPackage()}>{descriptor && storedBytes >= descriptor.totalBytes ? 'Kiểm tra video đã lưu' : storedBytes > 0 ? `Tiếp tục tải (đã có ${megabytes(storedBytes)})` : 'Tải video về trình duyệt'}</button>}
          </div>}
        </>}
        {source === 'stream' && <button className={participantStyles.secondary} type="button" disabled={busy} onClick={() => void runStreamingReadiness()}>{busy ? 'Đang kiểm tra…' : 'Kiểm tra khả năng streaming'}</button>}
      </div>
      <div className={styles.readiness}>
        <div className={styles.readinessRow}><span>Kiểm tra âm thanh</span><strong className={audioConfirmed ? styles.statusOk : styles.statusWait}>{audioConfirmed ? 'Đã xác nhận' : 'Chưa xác nhận'}</strong></div>
        <button className={participantStyles.secondary} type="button" onClick={() => void playAudioTest()}>Phát âm thử</button>
        {audioMessage && <p className={styles.hint} aria-live="polite">{audioMessage}</p>}
        <label className={styles.audioCheck}><input type="checkbox" disabled={!audioTested} checked={audioConfirmed} onChange={(event) => setAudioConfirmed(event.target.checked)} /><span>Tôi nghe rõ âm thử ở mức âm lượng phù hợp.</span></label>
      </div>
      <div className={participantStyles.notice}><Icon name="shield" /><div><strong>Khi nào quy tắc nghiêm ngặt bắt đầu?</strong>Chỉ sau khi bạn vào màn hình study và bấm “Bắt đầu study”. Hãy hoàn tất kiểm tra âm thanh, đóng ứng dụng gây xao nhãng và cắm sạc trước đó.</div></div>
      {device && <div className={`${participantStyles.notice} ${participantStyles.error}`} role="alert" data-testid="device-problem"><Icon name="warning" /><span>{device}{status.policy?.devMode ? ' (Dev mode: vẫn cho tiếp tục.)' : ''}</span></div>}
      <div className={participantStyles.actions}><Link className={participantStyles.primary} aria-disabled={!canContinue} tabIndex={canContinue ? 0 : -1} href={canContinue ? `/study/run?source=${source}` : '#'} onClick={(event) => { if (!canContinue) event.preventDefault(); }}>Tiếp tục đến màn hình study <Icon name="chevron" size={17} /></Link></div>
    </div>
  </StudyPanel>;
}

/** Admins land on /admin unless they explicitly open the participant preview (`/?preview=participant`). */
function shouldRedirectToAdmin(status: StudyStatus) {
  return status.role === 'admin'
    && new URLSearchParams(window.location.search).get('preview') !== 'participant';
}

export function StudyFlow() {
  const router = useRouter();
  const [status, setStatus] = useState<StudyStatus | null>(null);
  const [step, setStep] = useState<PreStep>('introduction');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** The participant chose to start another run from the completion screen (owner 2026-12-06). */
  const [repeating, setRepeating] = useState(false);
  const refresh = useCallback(async () => {
    const next = await studyClient.status();
    setStatus(next);
    setStep(initialStep(next));
  }, []);
  useEffect(() => {
    let current = true;
    studyClient.status().then((next) => {
      if (!current) return;
      if (shouldRedirectToAdmin(next)) {
        router.replace('/admin');
        return;
      }
      setStatus(next);
      setStep(initialStep(next));
    }).catch((cause) => {
      if (current) setError(cause instanceof Error ? cause.message : 'Không thể tải trạng thái study.');
    });
    return () => { current = false; };
  }, [router]);
  const mode = status?.mode;
  if (error && !status) return <ParticipantShell currentStep="introduction"><StudyPanel eyebrow="Không thể tiếp tục" title="Có lỗi khi tải study" description={error}><div className={participantStyles.actions}><button className={participantStyles.secondary} onClick={() => window.location.reload()}>Thử lại</button></div></StudyPanel></ParticipantShell>;
  if (!status) return <ParticipantShell currentStep="introduction"><div className={participantStyles.loading}><div><div className={participantStyles.spinner} /><p>Đang kiểm tra lời mời và tiến trình…</p></div></div></ParticipantShell>;
  if (!status.invited) return <ParticipantShell currentStep="introduction" mode={mode}><StudyPanel eyebrow="Quyền truy cập" title="Tài khoản này chưa được mời" description="Bạn cần lời mời qua email hoặc link tham gia từ nhóm nghiên cứu. Nếu bạn có link tham gia, hãy mở lại đúng link đó; nếu được mời qua email, hãy đăng nhập bằng đúng email trong thư mời."><div className={participantStyles.actions}><Link className={participantStyles.secondary} href="/sign-in">Đổi tài khoản</Link></div></StudyPanel></ParticipantShell>;
  async function perform(action: () => Promise<StudyStatus>, after?: (next: StudyStatus) => void) { setBusy(true); setError(''); try { const next = await action(); setStatus(next); after?.(next); } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không thể hoàn tất yêu cầu.'); } finally { setBusy(false); } }
  /** Dev mode: submit sample consent and pre-study answers through the normal APIs, then reserve. */
  async function devSkipToPreparation(current: StudyStatus) {
    setBusy(true);
    setError('');
    try {
      let next = current;
      if (!next.consented) {
        next = await studyClient.consent({ name: DEV_CONSENT_NAME, consentVersion: 'draft-v1', confirmations: [1,2,3,4], timing: devTiming() });
      }
      if (!next.preStudySubmitted) next = await studyClient.preStudy({ ...DEV_PRE_STUDY_ANSWERS }, devTiming());
      if (!next.assignment || ['released', 'completed'].includes(next.assignment.status)) next = await studyClient.assignment();
      setStatus(next);
      setStep(initialStep(next));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể hoàn tất yêu cầu.');
    } finally {
      setBusy(false);
    }
  }
  // After a completed run, show the thank-you screen until the participant starts another run.
  // A new run's pre-study (submitted after the completion) means that run is already under way.
  if (status.completed && !status.preStudySubmitted && !repeating) {
    const runs = status.completedRuns;
    return <ParticipantShell currentStep="preparation" mode={mode}><StudyPanel eyebrow="Đã hoàn tất" title="Cảm ơn bạn đã tham gia" description="Câu trả lời và dữ liệu study bắt buộc đã được lưu thành công.">
      {error && <div className={`${participantStyles.notice} ${participantStyles.error}`}><Icon name="warning" /><span>{error}</span></div>}
      <div className={`${participantStyles.notice} ${participantStyles.success}`}><Icon name="check" /><span>{runs > 1 ? `Bạn đã hoàn tất ${runs} lần. ` : ''}Bạn có thể đóng trang này, hoặc làm study thêm một lần với playlist mới.</span></div>
      <div className={participantStyles.actions}>
        {status.policy?.devMode && <button className={participantStyles.secondary} type="button" data-testid="dev-skip-to-preparation" disabled={busy} onClick={() => { setRepeating(true); void devSkipToPreparation(status); }}>Dev: làm lại và bỏ qua tới bước chuẩn bị</button>}
        <button className={participantStyles.primary} type="button" data-testid="repeat-study" disabled={busy} onClick={() => { setRepeating(true); setError(''); setStep(status.consented ? 'pre-study' : 'introduction'); }}>Làm lại study</button>
      </div>
    </StudyPanel></ParticipantShell>;
  }
  return <ParticipantShell currentStep={step} mode={mode}>{error && <div className={`${participantStyles.notice} ${participantStyles.error}`}><Icon name="warning" /><span>{error}</span></div>}
    {status.policy?.devMode && step !== 'preparation' && <div className={participantStyles.notice} data-testid="dev-quick-start"><Icon name="warning" /><div><strong>Dev mode</strong>Điền mẫu consent và pre-study (đánh dấu devAutofill), rồi nhận playlist. Góc nhìn kiểm thử (participant hoặc nhà phát triển) được chọn ở màn hình bắt đầu study.<div className={participantStyles.actions}><button className={participantStyles.secondary} type="button" data-testid="dev-skip-to-preparation" disabled={busy} onClick={() => void devSkipToPreparation(status)}>Dev: bỏ qua tới bước chuẩn bị</button></div></div></div>}
    {step === 'introduction' && <Introduction next={() => setStep('consent')} />}
    {step === 'consent' && <Consent submitting={busy} back={() => setStep('introduction')} onSubmit={(name, timing) => void perform(() => studyClient.consent({ name, consentVersion: 'draft-v1', confirmations: [1,2,3,4], timing }), () => setStep('pre-study'))} />}
    {step === 'pre-study' && <PreStudy submitting={busy} onSubmit={(answers, timing) => void perform(() => studyClient.preStudy(answers, timing), () => setStep('assignment'))} />}
    {step === 'assignment' && <AssignmentView status={status} busy={busy} onAssign={() => void perform(studyClient.assignment, () => setStep('preparation'))} />}
    {step === 'preparation' && <Preparation status={status} refresh={refresh} />}
  </ParticipantShell>;
}
