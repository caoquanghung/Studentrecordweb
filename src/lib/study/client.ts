'use client';

import type { SourceMode, StudyPackageDescriptor, StudyStatus, TelemetryEvent } from '@/types/study';
import { studyErrorMessage } from './error-messages';

export class StudyApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }

  /** Network failures, server errors and rate limits may succeed on retry; 4xx business errors will not. */
  get transient() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...options,
      headers: options.body
        ? { 'content-type': 'application/json', ...options.headers }
        : options.headers,
      cache: 'no-store',
    });
  } catch {
    throw new StudyApiError(0, 'NETWORK_ERROR', studyErrorMessage('NETWORK_ERROR'));
  }

  const body = await response.json().catch(() => ({})) as {
    data?: T;
    error?: string;
    code?: string;
  };
  if (!response.ok) {
    const code = body.code ?? (response.status >= 500 ? 'INTERNAL_ERROR' : `HTTP_${response.status}`);
    // The English server text stays in the browser console for support; participants see Vietnamese.
    if (body.error) console.warn(`Study API ${code}: ${body.error}`);
    throw new StudyApiError(response.status, code, studyErrorMessage(code));
  }
  return (body.data ?? body) as T;
}

export const studyClient = {
  status: () => request<StudyStatus>('/api/study/status'),
  package: () => request<StudyPackageDescriptor>('/api/study/package'),
  consent: (payload: Record<string, unknown>) => request<StudyStatus>('/api/study/consent', { method: 'POST', body: JSON.stringify(payload) }),
  preStudy: (answers: Record<string, unknown>, timing: Record<string, unknown> = {}) => request<StudyStatus>('/api/study/pre-study', { method: 'PUT', body: JSON.stringify({ answers, timing }) }),
  join: (token: string) => request<StudyStatus>('/api/study/join', { method: 'POST', body: JSON.stringify({ token }) }),
  assignment: () => request<StudyStatus>('/api/study/assignment', { method: 'POST', body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }) }),
  readiness: (sourceMode: SourceMode, ready = true, metrics: Record<string, unknown> = {}) => request<{ ready: boolean; sourceMode: SourceMode }>('/api/study/readiness', { method: 'POST', body: JSON.stringify({ sourceMode, ready, metrics }) }),
  start: (sourceMode: SourceMode, testPerspective?: 'participant' | 'developer' | null) => request<StudyStatus>('/api/study/attempts', { method: 'POST', body: JSON.stringify({ sourceMode, testPerspective: testPerspective ?? undefined, idempotencyKey: crypto.randomUUID() }) }),
  heartbeat: (attemptId: string, controlVersion: number) => request<unknown>(`/api/study/attempts/${attemptId}/heartbeat`, { method: 'POST', body: JSON.stringify({ controlVersion }) }),
  events: (attemptId: string, controlVersion: number, events: TelemetryEvent[]) => request<{ acceptedThrough: number }>(`/api/study/attempts/${attemptId}/events`, { method: 'POST', body: JSON.stringify({ controlVersion, events }) }),
  videoComplete: (attemptId: string, controlVersion: number) => request<StudyStatus>(`/api/study/attempts/${attemptId}/video-complete`, { method: 'POST', body: JSON.stringify({ controlVersion }) }),
  // keepalive lets the request finish even when it is sent while the page is unloading.
  invalidate: (attemptId: string, controlVersion: number, reason: string) => request<StudyStatus>(`/api/study/attempts/${attemptId}/invalidate`, { method: 'POST', keepalive: true, body: JSON.stringify({ controlVersion, reason }) }),
  postStudy: (attemptId: string, controlVersion: number, answers: Record<string, unknown>, submitted: boolean, timing: Record<string, unknown> = {}) => request<StudyStatus>('/api/study/post-study', { method: 'PUT', body: JSON.stringify({ attemptId, controlVersion, answers, submitted, timing }) }),
  complete: (attemptId: string, controlVersion: number, acknowledgedSequence: number) => request<StudyStatus>(`/api/study/attempts/${attemptId}/complete`, { method: 'POST', body: JSON.stringify({ controlVersion, acknowledgedSequence, idempotencyKey: crypto.randomUUID() }) }),
};
