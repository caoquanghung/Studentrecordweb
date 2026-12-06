import { StudyError, requireObject, requireUuid } from '@/lib/study/errors';
import { isWellFormedInvitationToken } from '@/lib/study/invitation-links';
import { MAX_DESIGN_VIDEOS, MAX_EXPECTED_PARTICIPANTS, MIN_DESIGN_VIDEOS } from '@/lib/study/counterbalance';
import { isDriveFileId } from '@/lib/study/media-source';
import type { InvitationLinkInput, SourceMode, TelemetryEvent } from '@/types/study';

export function emailAddress(value: unknown) {
  if (typeof value !== 'string' || value.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) {
    throw new StudyError(422, 'INVALID_EMAIL', 'Enter a valid email address.');
  }
  return value.trim();
}

export function invitationToken(value: unknown) {
  if (!isWellFormedInvitationToken(value)) {
    throw new StudyError(404, 'INVITATION_LINK_INVALID', 'The invitation link is not valid.');
  }
  return value;
}

const MAX_INVITATION_LINK_USES = 100_000;

/** Optional label, optional future expiry, optional positive use limit (BR-2.7). */
export function invitationLinkInput(value: unknown, now = new Date()): InvitationLinkInput {
  const body = requireObject(value);
  const invalid = (message: string) => new StudyError(422, 'INVALID_INVITATION_LINK', message);
  if (body.label != null && typeof body.label !== 'string') throw invalid('Label must be text.');
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (label.length > 120) throw invalid('Label is too long.');
  let expiresAt: string | null = null;
  if (body.expiresAt != null && body.expiresAt !== '') {
    const time = typeof body.expiresAt === 'string' ? Date.parse(body.expiresAt) : Number.NaN;
    if (!Number.isFinite(time) || time <= now.getTime()) throw invalid('Expiry must be a future date and time.');
    expiresAt = new Date(time).toISOString();
  }
  let maxUses: number | null = null;
  if (body.maxUses != null && body.maxUses !== '') {
    const uses = Number(body.maxUses);
    if (!Number.isSafeInteger(uses) || uses < 1 || uses > MAX_INVITATION_LINK_USES) {
      throw invalid(`Use limit must be a whole number from 1 to ${MAX_INVITATION_LINK_USES}.`);
    }
    maxUses = uses;
  }
  return { label, expiresAt, maxUses };
}

export function sourceMode(value: unknown): SourceMode {
  if (value !== 'stream' && value !== 'zip') throw new StudyError(422, 'INVALID_SOURCE_MODE', 'Source mode must be stream or zip.');
  return value;
}

/** Optional dev-mode test perspective sent with Start; the server honours it only for dev-mode users. */
export function testPerspective(value: unknown): 'participant' | 'developer' | null {
  if (value == null) return null;
  if (value !== 'participant' && value !== 'developer') {
    throw new StudyError(422, 'INVALID_TEST_PERSPECTIVE', 'Test perspective must be participant or developer.');
  }
  return value;
}

export function controlVersion(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) throw new StudyError(422, 'INVALID_CONTROL_VERSION', 'A valid control version is required.');
  return Number(value);
}

export function acknowledgedSequence(value: unknown) {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new StudyError(422, 'INVALID_ACKNOWLEDGMENT', 'A positive acknowledged telemetry sequence is required.');
  }
  return Number(value);
}

function enumValue(value: unknown, allowed: readonly string[], field: string) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new StudyError(422, 'INVALID_FORM_RESPONSE', `${field} has an unsupported value.`);
  }
  return value;
}


/** Minimum length of a required text answer after trimming (C-20: real content, no "none" shortcut). */
export const MIN_TEXT_ANSWER_LENGTH = 2;

/** Required free-text answer: trimmed length between MIN_TEXT_ANSWER_LENGTH and `maximum`. */
function requiredText(value: unknown, maximum: number, field: string) {
  if (typeof value !== 'string' || value.trim().length < MIN_TEXT_ANSWER_LENGTH) {
    throw new StudyError(422, 'INVALID_FORM_RESPONSE', `${field} is required.`);
  }
  if (value.length > maximum) throw new StudyError(422, 'INVALID_FORM_RESPONSE', `${field} is too long.`);
  return value.trim();
}

function integerChoice(value: unknown, minimum: number, maximum: number, field: string) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new StudyError(422, 'INVALID_FORM_RESPONSE', `${field} is outside the supported range.`);
  }
  return parsed;
}

export function preStudyAnswers(value: unknown) {
  // C-20 (pre-v2): every question is required.
  const answers = requireObject(value);
  return {
    age: integerChoice(answers.age, 6, 120, 'age'),
    gender: enumValue(answers.gender, ['woman', 'man', 'non-binary', 'self-describe', 'prefer-not'], 'gender'),
    education: enumValue(answers.education, [
      'primary', 'lower-secondary', 'upper-secondary', 'college', 'undergraduate', 'postgraduate', 'other',
    ], 'education'),
    major: requiredText(answers.major, 120, 'major'),
    familiarity: integerChoice(answers.familiarity, 1, 5, 'familiarity'),
    priorStudy: enumValue(answers.priorStudy, ['no', 'self-study', 'course', 'work'], 'priorStudy'),
    videoFrequency: enumValue(answers.videoFrequency, ['never', 'monthly', 'weekly', 'several-weekly', 'daily'], 'videoFrequency'),
    languageComfort: integerChoice(answers.languageComfort, 1, 5, 'languageComfort'),
    supportNeeds: requiredText(answers.supportNeeds, 500, 'supportNeeds'),
  };
}

export function postStudyAnswers(value: unknown) {
  const answers = requireObject(value);
  const scaled = ['understanding', 'mentalDemand', 'effort', 'focusEase', 'visualClarity', 'audioClarity', 'satisfaction'];
  const normalized: Record<string, unknown> = {};
  for (const field of scaled) normalized[field] = integerChoice(answers[field], 1, 7, field);
  normalized.pace = enumValue(answers.pace, [
    'much-too-slow', 'slightly-slow', 'about-right', 'slightly-fast', 'much-too-fast',
  ], 'pace');
  normalized.technicalProblem = enumValue(answers.technicalProblem, ['no', 'yes', 'unsure'], 'technicalProblem');
  normalized.distraction = enumValue(answers.distraction, ['no', 'yes', 'prefer-not'], 'distraction');
  // C-20 (post-v2): the open questions are required too.
  normalized.helped = requiredText(answers.helped, 1000, 'helped');
  normalized.improve = requiredText(answers.improve, 1000, 'improve');
  return normalized;
}

export function telemetryEvents(value: unknown): TelemetryEvent[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) {
    throw new StudyError(422, 'INVALID_EVENT_BATCH', 'Send between 1 and 100 telemetry events.');
  }
  const bytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
  if (bytes > 262_144) throw new StudyError(413, 'EVENT_BATCH_TOO_LARGE', 'The telemetry batch is too large.');
  const allowedEventTypes = new Set([
    'attempt_started',
    'buffering_ended',
    'buffering_started',
    'playback_checkpoint',
    'playing',
    'post_study_submitted',
    'video_ended',
    // C-09 revised / C-13 clarified (2026-12-06): warnings, recoveries and reverted playback changes.
    'rule_warning',
    'rule_recovered',
    'playback_reverted',
  ]);
  const events = value.map((entry) => {
    const item = requireObject(entry);
    const eventId = requireUuid(item.eventId, 'eventId');
    if (!Number.isSafeInteger(item.sequence) || Number(item.sequence) <= 0) throw new StudyError(422, 'INVALID_EVENT', 'Event sequence must be a positive integer.');
    if (typeof item.eventType !== 'string' || !allowedEventTypes.has(item.eventType)) {
      throw new StudyError(422, 'INVALID_EVENT', 'Event type is not supported.');
    }
    if (typeof item.clientWallTime !== 'string' || !Number.isFinite(Date.parse(item.clientWallTime))) throw new StudyError(422, 'INVALID_EVENT', 'Event time is invalid.');
    if (typeof item.clientMonotonicMs !== 'number' || !Number.isFinite(item.clientMonotonicMs) || item.clientMonotonicMs < 0) throw new StudyError(422, 'INVALID_EVENT', 'Event duration is invalid.');
    const payload = requireObject(item.payload ?? {});
    if (item.eventType === 'video_ended') {
      requireUuid(payload.videoId, 'videoId');
      if (!Number.isSafeInteger(payload.videoSequence) || Number(payload.videoSequence) < 0) {
        throw new StudyError(422, 'INVALID_EVENT', 'Video sequence is invalid.');
      }
    }
    // Checkpoints are the evidence for contiguous viewing coverage, so their shape is strict.
    if (item.eventType === 'playback_checkpoint') {
      requireUuid(payload.videoId, 'videoId');
      if (typeof payload.mediaTime !== 'number' || !Number.isFinite(payload.mediaTime) || payload.mediaTime < 0) {
        throw new StudyError(422, 'INVALID_EVENT', 'Checkpoint media time is invalid.');
      }
    }
    return {
      eventId, sequence: Number(item.sequence), eventType: item.eventType,
      clientWallTime: item.clientWallTime, clientMonotonicMs: item.clientMonotonicMs, payload,
    } satisfies TelemetryEvent;
  });
  const eventIds = new Set<string>();
  const sequences = new Set<number>();
  for (const event of events) {
    if (eventIds.has(event.eventId) || sequences.has(event.sequence)) {
      throw new StudyError(422, 'DUPLICATE_EVENT', 'Event IDs and sequences must be unique within a batch.');
    }
    eventIds.add(event.eventId);
    sequences.add(event.sequence);
  }
  return events;
}

/**
 * Admin input for a counterbalanced design (BR-15.9): 2–5 distinct Drive file IDs in label
 * order (A, B, …), the expected number of participants, and an optional title.
 */
export function counterbalancedDesignInput(value: unknown) {
  const body = requireObject(value);
  const fileIds = Array.isArray(body.fileIds) ? body.fileIds : [];
  if (fileIds.length < MIN_DESIGN_VIDEOS || fileIds.length > MAX_DESIGN_VIDEOS
    || !fileIds.every(isDriveFileId) || new Set(fileIds).size !== fileIds.length) {
    throw new StudyError(422, 'INVALID_DESIGN', `Pick ${MIN_DESIGN_VIDEOS}–${MAX_DESIGN_VIDEOS} distinct videos.`);
  }
  const expectedParticipants = Number(body.expectedParticipants);
  if (!Number.isSafeInteger(expectedParticipants) || expectedParticipants < 1
    || expectedParticipants > MAX_EXPECTED_PARTICIPANTS) {
    throw new StudyError(422, 'INVALID_DESIGN', 'Enter the expected number of participants.');
  }
  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 120) : 'Counterbalanced';
  return { fileIds: fileIds as string[], expectedParticipants, title };
}
