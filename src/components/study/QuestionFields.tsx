'use client';

import { useCallback, useState, type ReactNode } from 'react';
import styles from './QuestionFields.module.css';

/**
 * Questionnaire fields for the v2 forms (spec C-20): every question is required, nothing is
 * preselected, text answers need real content, and rating scales are radio rows.
 */

/** Same minimum as the server (validation.ts MIN_TEXT_ANSWER_LENGTH). */
export const MIN_TEXT_LENGTH = 2;

export type QuestionKind = 'choice' | 'text' | 'integer';

export interface QuestionSpec {
  name: string;
  kind: QuestionKind;
  /** Integer bounds for `integer` questions. */
  min?: number;
  max?: number;
}

function problem(spec: QuestionSpec, value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Câu này là bắt buộc.';
  if (spec.kind === 'text' && trimmed.length < MIN_TEXT_LENGTH) return `Hãy viết ít nhất ${MIN_TEXT_LENGTH} ký tự.`;
  if (spec.kind === 'integer') {
    const number = Number(trimmed);
    if (!Number.isInteger(number) || (spec.min != null && number < spec.min) || (spec.max != null && number > spec.max)) {
      return `Hãy nhập số nguyên từ ${spec.min} đến ${spec.max}.`;
    }
  }
  return null;
}

/** Controlled answers with per-question errors, progress, and focus on the first missing answer. */
export function useQuestionForm(specs: readonly QuestionSpec[]) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = useCallback((name: string, value: string) => {
    setValues((current) => ({ ...current, [name]: value }));
    setErrors((current) => {
      if (!current[name]) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });
  }, []);
  const answered = specs.filter((spec) => !problem(spec, values[spec.name] ?? '')).length;
  /** Returns the answers when complete; otherwise marks the gaps and focuses the first one. */
  const validate = useCallback(() => {
    const found: Record<string, string> = {};
    for (const spec of specs) {
      const message = problem(spec, values[spec.name] ?? '');
      if (message) found[spec.name] = message;
    }
    setErrors(found);
    const first = specs.find((spec) => found[spec.name]);
    if (first) {
      const element = document.querySelector<HTMLElement>(`[data-question="${first.name}"]`);
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      element?.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
      return null;
    }
    return Object.fromEntries(specs.map((spec) => [spec.name, (values[spec.name] ?? '').trim()]));
  }, [specs, values]);
  /** Fills every answer at once (dev-mode sample answers). */
  const fill = useCallback((answers: Record<string, string>) => { setValues({ ...answers }); setErrors({}); }, []);
  return { values, errors, set, validate, fill, answered, total: specs.length };
}

function Shell({ name, label, error, hint, children, labelFor }: {
  name: string; label: ReactNode; error?: string; hint?: string; children: ReactNode; labelFor?: string;
}) {
  const errorId = `${name}-error`;
  return <div className={`${styles.field} ${error ? styles.invalid : ''}`} data-question={name}>
    {labelFor
      ? <label className={styles.label} htmlFor={labelFor}>{label} <span className={styles.required} aria-hidden="true">*</span></label>
      : <span className={styles.label} id={`${name}-label`}>{label} <span className={styles.required} aria-hidden="true">*</span></span>}
    {children}
    {hint && !error && <span className={styles.hint}>{hint}</span>}
    {error && <span className={styles.error} id={errorId} role="alert">{error}</span>}
  </div>;
}

export function RequiredLegend({ answered, total }: { answered: number; total: number }) {
  const percent = total ? Math.round((answered / total) * 100) : 0;
  return <div className={styles.legend}>
    <span><span className={styles.required} aria-hidden="true">*</span> Tất cả câu hỏi đều bắt buộc.</span>
    <span className={styles.progress} aria-live="polite">Đã trả lời {answered}/{total} câu
      <span className={styles.progressTrack} aria-hidden="true"><span style={{ width: `${percent}%` }} /></span>
    </span>
  </div>;
}

export function ChoiceField({ name, label, options, value, error, onChange, hint }: {
  name: string; label: ReactNode; options: readonly { value: string; label: string }[];
  value: string; error?: string; onChange: (value: string) => void; hint?: string;
}) {
  return <Shell name={name} label={label} error={error} hint={hint} labelFor={name}>
    <select id={name} name={name} className={styles.control} value={value} required aria-invalid={Boolean(error)}
      aria-describedby={error ? `${name}-error` : undefined} onChange={(event) => onChange(event.target.value)}>
      <option value="" disabled>Chọn một phương án</option>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </Shell>;
}

export function ScaleField({ name, label, min, max, lowLabel, highLabel, value, error, onChange }: {
  name: string; label: ReactNode; min: number; max: number; lowLabel: string; highLabel: string;
  value: string; error?: string; onChange: (value: string) => void;
}) {
  const points = Array.from({ length: max - min + 1 }, (_, index) => String(min + index));
  return <Shell name={name} label={label} error={error}>
    <div role="radiogroup" aria-labelledby={`${name}-label`} aria-required="true" aria-invalid={Boolean(error)}
      aria-describedby={error ? `${name}-error` : undefined} className={styles.scale}>
      <span className={styles.scaleEnd}>{lowLabel}</span>
      <div className={styles.scalePoints}>
        {points.map((point) => <label key={point} className={`${styles.point} ${value === point ? styles.pointActive : ''}`}>
          <input type="radio" name={name} value={point} checked={value === point} onChange={() => onChange(point)} data-testid={`${name}-${point}`} />
          <span>{point}</span>
        </label>)}
      </div>
      <span className={styles.scaleEnd}>{highLabel}</span>
    </div>
  </Shell>;
}

export function TextField({ name, label, value, error, onChange, maxLength, multiline = false, hint, type = 'text', min, max }: {
  name: string; label: ReactNode; value: string; error?: string; onChange: (value: string) => void;
  maxLength?: number; multiline?: boolean; hint?: string; type?: 'text' | 'number'; min?: number; max?: number;
}) {
  const common = {
    id: name, name, value, required: true, className: styles.control, 'aria-invalid': Boolean(error),
    'aria-describedby': error ? `${name}-error` : undefined,
  };
  return <Shell name={name} label={label} error={error} hint={hint} labelFor={name}>
    {multiline
      ? <textarea {...common} rows={3} maxLength={maxLength} onChange={(event) => onChange(event.target.value)} />
      : <input {...common} type={type} min={min} max={max} maxLength={maxLength} inputMode={type === 'number' ? 'numeric' : undefined}
        onChange={(event) => onChange(event.target.value)} />}
  </Shell>;
}
