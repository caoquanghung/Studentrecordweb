'use client';

import { useState } from 'react';
import { DEV_POST_STUDY_ANSWERS, devTiming } from '@/lib/study/dev-mode';
import { useFormTiming } from '@/lib/study/form-timing';
import { participantStyles } from './ParticipantShell';
import { ChoiceField, RequiredLegend, ScaleField, TextField, useQuestionForm, type QuestionSpec } from './QuestionFields';
import styles from './StudyRuntime.module.css';

const SCALED = [
  ['understanding', 'Bạn cảm thấy mình hiểu nội dung bài giảng ở mức nào?', 'Hoàn toàn không hiểu', 'Hiểu rất rõ'],
  ['mentalDemand', 'Việc theo dõi bài giảng đòi hỏi tinh thần ở mức nào?', 'Không đòi hỏi', 'Rất đòi hỏi'],
  ['effort', 'Bạn đã nỗ lực hiểu nội dung ở mức nào?', 'Rất ít', 'Rất nhiều'],
  ['focusEase', 'Việc giữ tập trung dễ đến mức nào?', 'Rất khó', 'Rất dễ'],
  ['visualClarity', 'Phần trình bày hình ảnh rõ ràng đến mức nào?', 'Hoàn toàn không rõ', 'Rất rõ'],
  ['audioClarity', 'Âm thanh rõ ràng đến mức nào?', 'Hoàn toàn không rõ', 'Rất rõ'],
  ['satisfaction', 'Mức độ hài lòng chung với trải nghiệm này?', 'Rất không hài lòng', 'Rất hài lòng'],
] as const;

const POST_STUDY_QUESTIONS: readonly QuestionSpec[] = [
  ...SCALED.map(([name]) => ({ name, kind: 'choice' as const })),
  { name: 'pace', kind: 'choice' },
  { name: 'technicalProblem', kind: 'choice' },
  { name: 'distraction', kind: 'choice' },
  { name: 'helped', kind: 'text' },
  { name: 'improve', kind: 'text' },
];

/** Post-study v2 (spec C-20): every question required, nothing preselected, scales as radio rows. */
export function PostStudyForm({ busy, devMode = false, onSubmit }: { busy: boolean; devMode?: boolean; onSubmit: (answers: Record<string, unknown>, timing: Record<string, unknown>) => void }) {
  const [savedLabel, setSavedLabel] = useState('Chưa gửi');
  const formTiming = useFormTiming();
  const form = useQuestionForm(POST_STUDY_QUESTIONS);
  const field = (name: string) => ({ name, value: form.values[name] ?? '', error: form.errors[name], onChange: (value: string) => form.set(name, value) });
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const answers = form.validate();
    if (!answers) {
      setSavedLabel('Còn câu chưa trả lời');
      return;
    }
    setSavedLabel('Đang gửi…');
    onSubmit(answers, formTiming());
  }
  /** Dev mode: submit sample answers through the normal validated path (marked `devAutofill`). */
  function submitSample() {
    setSavedLabel('Đang gửi câu trả lời mẫu…');
    form.fill(DEV_POST_STUDY_ANSWERS);
    onSubmit({ ...DEV_POST_STUDY_ANSWERS }, devTiming(formTiming()));
  }
  return <form className={styles.postForm} onSubmit={submit} noValidate>
    {devMode && <div className={styles.postActions}><small>Dev mode: bỏ qua phần điền khảo sát.</small><button className={participantStyles.secondary} type="button" data-testid="dev-post-study-autofill" disabled={busy} onClick={submitSample}>Dev: gửi câu trả lời mẫu</button></div>}
    <RequiredLegend answered={form.answered} total={form.total} />
    {SCALED.map(([name, question, low, high]) => <ScaleField key={name} {...field(name)} label={question} min={1} max={7} lowLabel={low} highLabel={high} />)}
    <ChoiceField {...field('pace')} label="Nhịp độ bài giảng phù hợp thế nào?" options={[
      { value: 'much-too-slow', label: 'Quá chậm' }, { value: 'slightly-slow', label: 'Hơi chậm' }, { value: 'about-right', label: 'Vừa phải' },
      { value: 'slightly-fast', label: 'Hơi nhanh' }, { value: 'much-too-fast', label: 'Quá nhanh' },
    ]} />
    <ChoiceField {...field('technicalProblem')} label="Bạn có gặp vấn đề kỹ thuật trong lần thực hiện này?" options={[
      { value: 'no', label: 'Không' }, { value: 'yes', label: 'Có' }, { value: 'unsure', label: 'Không chắc' },
    ]} />
    <ChoiceField {...field('distraction')} label="Có điều gì ngoài study làm bạn xao nhãng?" options={[
      { value: 'no', label: 'Không' }, { value: 'yes', label: 'Có' }, { value: 'prefer-not', label: 'Không muốn trả lời' },
    ]} />
    <TextField {...field('helped')} multiline maxLength={1000} label="Điều gì giúp bạn hiểu nội dung?" />
    <TextField {...field('improve')} multiline maxLength={1000} label="Điều gì khó theo dõi hoặc cần cải thiện?" />
    <div className={styles.postActions}><small aria-live="polite">{busy ? 'Đang đồng bộ câu trả lời và telemetry…' : savedLabel}</small><button className={participantStyles.primary} type="submit" disabled={busy} data-testid="post-study-submit">{busy ? 'Đang hoàn tất…' : 'Gửi và hoàn tất study'}</button></div>
  </form>;
}
