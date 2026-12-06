import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/validation.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

class StudyError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function requireObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StudyError(422, 'INVALID_REQUEST', 'A JSON object is required.');
  }
  return value;
}

function requireUuid(value) {
  if (typeof value !== 'string') throw new StudyError(422, 'INVALID_REQUEST', 'UUID required.');
  return value;
}

const exported = { exports: {} };
vm.runInNewContext(source, {
  module: exported,
  exports: exported.exports,
  TextEncoder,
  Set,
  Number,
  Date,
  require(name) {
    if (name === '@/lib/study/errors') return { StudyError, requireObject, requireUuid };
    if (name === '@/lib/study/invitation-links') return { isWellFormedInvitationToken: (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) };
    if (name === '@/lib/study/counterbalance') return { MIN_DESIGN_VIDEOS: 2, MAX_DESIGN_VIDEOS: 5, MAX_EXPECTED_PARTICIPANTS: 100_000 };
    if (name === '@/lib/study/media-source') return { isDriveFileId: (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(value) };
    throw new Error(`Unexpected dependency: ${name}`);
  },
});

const { acknowledgedSequence, postStudyAnswers, preStudyAnswers } = exported.exports;

test('normalizes the complete pre-study contract and rejects missing selector inputs', () => {
  const complete = {
    age: '21', gender: 'prefer-not', education: 'undergraduate', major: ' HCI ',
    familiarity: '3', priorStudy: 'course', videoFrequency: 'weekly',
    languageComfort: '4', supportNeeds: 'Nghe nhìn bình thường',
  };
  const valid = preStudyAnswers(complete);
  assert.equal(valid.age, 21);
  assert.equal(valid.familiarity, 3);
  assert.equal(valid.major, 'HCI');
  assert.throws(
    () => preStudyAnswers({ age: 21, education: 'undergraduate' }),
    (cause) => cause.code === 'INVALID_FORM_RESPONSE',
  );
  // C-20 (pre-v2): every question is required, text needs at least 2 characters after trimming.
  for (const [field, value] of [['gender', ''], ['gender', undefined], ['major', ' '], ['major', 'x'], ['priorStudy', undefined], ['supportNeeds', '']]) {
    assert.throws(
      () => preStudyAnswers({ ...complete, [field]: value }),
      (cause) => cause.code === 'INVALID_FORM_RESPONSE',
      `${field}=${JSON.stringify(value)} must be rejected`,
    );
  }
  assert.equal(preStudyAnswers({ ...complete, major: ' Ab ' }).major, 'Ab');
});

test('requires every post-study scale and bounds free text', () => {
  const base = {
    understanding: '5', mentalDemand: '4', effort: '5', focusEase: '3',
    visualClarity: '6', audioClarity: '6', satisfaction: '5', pace: 'about-right',
    technicalProblem: 'no', distraction: 'no', helped: 'Ví dụ minh hoạ', improve: 'Âm thanh nhỏ',
  };
  assert.equal(postStudyAnswers(base).satisfaction, 5);
  // C-20 (post-v2): the open questions are required and need real text.
  for (const field of ['helped', 'improve']) {
    for (const value of ['', '   ', 'x', undefined]) {
      assert.throws(() => postStudyAnswers({ ...base, [field]: value }), (cause) => cause.code === 'INVALID_FORM_RESPONSE');
    }
  }
  assert.throws(
    () => postStudyAnswers({ ...base, audioClarity: '8' }),
    (cause) => cause.code === 'INVALID_FORM_RESPONSE',
  );
  assert.throws(
    () => postStudyAnswers({ ...base, helped: 'x'.repeat(1001) }),
    (cause) => cause.code === 'INVALID_FORM_RESPONSE',
  );
});

test('completion acknowledgments must be positive safe integers', () => {
  assert.equal(acknowledgedSequence(7), 7);
  for (const value of [0, -1, 1.5, '7', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => acknowledgedSequence(value), (cause) => cause.code === 'INVALID_ACKNOWLEDGMENT');
  }
});

test('playback checkpoints must carry a video UUID and a finite, non-negative media time', () => {
  const { telemetryEvents } = exported.exports;
  const checkpoint = (payload) => [{
    eventId: '00000000-0000-4000-8000-0000000000c1', sequence: 1, eventType: 'playback_checkpoint',
    clientWallTime: new Date().toISOString(), clientMonotonicMs: 10, payload,
  }];
  const videoId = '11111111-1111-4111-8111-111111111101';
  assert.equal(telemetryEvents(checkpoint({ videoId, mediaTime: 12.5 })).length, 1);
  for (const payload of [{ mediaTime: 1 }, { videoId, mediaTime: -1 }, { videoId, mediaTime: '3' }, { videoId }]) {
    assert.throws(() => telemetryEvents(checkpoint(payload)), (cause) => cause.code === 'INVALID_EVENT' || cause.code === 'INVALID_REQUEST');
  }
});

test('invitation tokens must be well formed', () => {
  const { invitationToken } = exported.exports;
  const token = 'A'.repeat(43);
  assert.equal(invitationToken(token), token);
  for (const value of ['', 'A'.repeat(42), null, 7]) {
    assert.throws(() => invitationToken(value), (cause) => cause.code === 'INVITATION_LINK_INVALID' && cause.status === 404);
  }
});

test('invitation link input: optional label, future expiry, and a 1–100000 use limit', () => {
  const { invitationLinkInput } = exported.exports;
  const now = new Date('2026-12-02T10:00:00Z');
  assert.deepEqual(JSON.parse(JSON.stringify(invitationLinkInput({}, now))), { label: '', expiresAt: null, maxUses: null });
  assert.deepEqual(
    JSON.parse(JSON.stringify(invitationLinkInput({ label: '  HCI class ', expiresAt: '2026-12-03T00:00:00Z', maxUses: '25' }, now))),
    { label: 'HCI class', expiresAt: '2026-12-03T00:00:00.000Z', maxUses: 25 },
  );
  assert.equal(invitationLinkInput({ maxUses: 100000 }, now).maxUses, 100000);
  for (const body of [
    { label: 'x'.repeat(121) }, { label: 5 },
    { expiresAt: '2026-12-02T10:00:00Z' }, { expiresAt: 'tomorrow' },
    { maxUses: 0 }, { maxUses: 1.5 }, { maxUses: 100001 }, { maxUses: 'ten' },
  ]) {
    assert.throws(() => invitationLinkInput(body, now), (cause) => cause.code === 'INVALID_INVITATION_LINK', JSON.stringify(body));
  }
});
