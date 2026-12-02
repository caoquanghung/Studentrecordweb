import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/demo-store.ts', import.meta.url), 'utf8'),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  },
).outputText;

class StudyError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const selectorSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/assignment-selector.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

const coverageSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/viewing-coverage.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

const linksSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/invitation-links.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

function loadLinks() {
  const exported = { exports: {} };
  vm.runInNewContext(linksSource, { module: exported, exports: exported.exports, Date, crypto, TextEncoder, Uint8Array, Array, String, btoa });
  return exported.exports;
}

function loadCoverage() {
  const exported = { exports: {} };
  vm.runInNewContext(coverageSource, { module: exported, exports: exported.exports, Number, Math });
  return exported.exports;
}

function loadSelector() {
  const exported = { exports: {} };
  vm.runInNewContext(selectorSource, { module: exported, exports: exported.exports });
  return exported.exports;
}

function fixture() {
  const exported = { exports: {} };
  vm.runInNewContext(source, {
    module: exported,
    exports: exported.exports,
    structuredClone,
    crypto,
    Date,
    require(name) {
      if (name === '@/lib/study/config') {
        return { getStudyConfig: () => ({
          reservationDurationSeconds: 60,
          heartbeatIntervalSeconds: 5,
          connectionTimeoutSeconds: 20,
          telemetryFlushSeconds: 5,
          playbackSampleSeconds: 1,
          maxBufferingSeconds: 5,
          readinessTtlSeconds: 120,
          readinessSampleBytes: 1_048_576,
          readinessTimeoutSeconds: 15,
          streamBitrateMargin: 1.5,
          minimumStreamMbps: 2,
        }) };
      }
      if (name === '@/lib/study/errors') return { StudyError };
      if (name === '@/lib/study/assignment-selector') return loadSelector();
      if (name === '@/lib/study/viewing-coverage') return loadCoverage();
      if (name === '@/lib/study/invitation-links') return loadLinks();
      throw new Error(`Unexpected dependency: ${name}`);
    },
  });
  return exported.exports;
}

function expectCode(code) {
  return (cause) => cause instanceof Error && cause.code === code;
}

function event(eventId, sequence, eventType, payload = {}) {
  return {
    eventId, sequence, eventType, payload,
    clientWallTime: new Date().toISOString(),
    clientMonotonicMs: sequence * 1000,
  };
}

test('enforces invitation, consent, pre-study, assignment, and readiness in order', () => {
  const api = fixture();
  const invited = 'student.demo@example.com';

  assert.throws(() => api.demoBootstrap('not-invited@example.com'), expectCode('INVITATION_REQUIRED'));
  assert.throws(() => api.demoSavePreStudy(invited, { age: 20 }), expectCode('CONSENT_REQUIRED'));
  assert.throws(() => api.demoAssign(invited), expectCode('PRE_STUDY_REQUIRED'));

  api.demoSaveConsent(invited, true);
  api.demoSavePreStudy(invited, { age: 20, familiarity: 3 });
  const assignment = api.demoAssign(invited);
  assert.throws(() => api.demoStart(invited, 'stream'), expectCode('READINESS_REQUIRED'));

  api.demoReadiness(invited, 'stream', { downloadMbps: 25 });
  const attempt = api.demoStart(invited, 'stream');
  assert.equal(attempt.assignmentId, assignment.id);
  assert.equal(attempt.status, 'watching');
  assert.equal(api.demoStart(invited, 'stream').id, attempt.id, 'duplicate start returns the active attempt');
});

test('deduplicates event IDs and sequences before moving to post-study', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  api.demoAssign(email);
  api.demoReadiness(email, 'zip', { packageId: 'fixture' });
  const attempt = api.demoStart(email, 'zip');

  const first = event('event-1', 1, 'video_ended', {
    videoId: '11111111-1111-4111-8111-111111111101', videoSequence: 0,
  });
  const duplicateSequence = event('event-2', 1, 'video_progress', { mediaTime: 10 });
  assert.throws(
    () => api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [first, first, duplicateSequence]),
    expectCode('EVENT_CONFLICT'),
  );
  let result = api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [first]);
  assert.equal(result.acceptedThrough, 1);
  assert.equal(result.attempt.status, 'watching');

  result = api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [
    event('event-3', 2, 'video_ended', {
      videoId: '11111111-1111-4111-8111-111111111102', videoSequence: 1,
    }),
  ]);
  assert.equal(result.acceptedThrough, 2);
  assert.equal(result.attempt.status, 'post_study');
  assert.equal(api.demoAdminParticipant('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa').telemetry.length, 2);
});

test('invalidating purges attempt telemetry but preserves questionnaires and retry ownership', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  const assignment = api.demoAssign(email);
  api.demoReadiness(email, 'stream', {});
  const attempt = api.demoStart(email, 'stream');
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [
    event('event-1', 1, 'video_progress', { mediaTime: 3 }),
    event('video-0', 2, 'video_ended', {
      videoId: '11111111-1111-4111-8111-111111111101', videoSequence: 0,
    }),
    event('video-1', 3, 'video_ended', {
      videoId: '11111111-1111-4111-8111-111111111102', videoSequence: 1,
    }),
  ]);
  api.demoSavePostStudy(email, { understanding: 5 }, false);

  const invalid = api.demoInvalidate(email, attempt.id, attempt.controlVersion, 'hidden');
  const detail = api.demoAdminParticipant('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(invalid.retryEligible, true);
  assert.equal(invalid.assignment.id, assignment.id);
  assert.equal(invalid.assignment.status, 'retry_required');
  assert.deepEqual(JSON.parse(JSON.stringify(detail.telemetry)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(detail.preStudy)), { age: 21 });
  assert.deepEqual(JSON.parse(JSON.stringify(detail.postStudy)), { understanding: 5 });

  assert.throws(
    () => api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [event('late', 2, 'video_progress')]),
    expectCode('ATTEMPT_INVALID'),
  );
});

/** Checkpoints every second over a 5 s fixture video, then its video_ended event. */
function watched(videoId, videoSequence, firstSequence) {
  const events = [0, 1, 2, 3, 4, 5].map((mediaTime, index) => event(
    `${videoId}-cp-${mediaTime}`, firstSequence + index, 'playback_checkpoint', { videoId, mediaTime },
  ));
  events.push(event(`${videoId}-end`, firstSequence + 6, 'video_ended', { videoId, videoSequence }));
  return events;
}

test('completes once only after all fixture videos and post-study are present', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  api.demoAssign(email);
  api.demoReadiness(email, 'stream', {});
  const attempt = api.demoStart(email, 'stream');
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [
    ...watched('11111111-1111-4111-8111-111111111101', 0, 1),
    ...watched('11111111-1111-4111-8111-111111111102', 1, 8),
  ]);
  assert.throws(() => api.demoComplete(email, attempt.id, attempt.controlVersion, 14), expectCode('POST_STUDY_REQUIRED'));
  api.demoSavePostStudy(email, { understanding: 6 }, true);
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [
    event('post-study', 15, 'post_study_submitted'),
  ]);

  assert.throws(() => api.demoComplete(email, attempt.id, attempt.controlVersion, 14), expectCode('SYNC_PENDING'));
  const completed = api.demoComplete(email, attempt.id, attempt.controlVersion, 15);
  assert.equal(completed.completed, true);
  assert.equal(completed.attempt.status, 'completed');
  assert.equal(completed.assignment.status, 'completed');
  assert.equal(api.demoComplete(email, attempt.id, attempt.controlVersion, 15).completed, true);
});

test('refuses completion when checkpoints do not cover every video', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  api.demoAssign(email);
  api.demoReadiness(email, 'stream', {});
  const attempt = api.demoStart(email, 'stream');
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [
    ...watched('11111111-1111-4111-8111-111111111101', 0, 1),
    event('skip-end', 8, 'video_ended', { videoId: '11111111-1111-4111-8111-111111111102', videoSequence: 1 }),
  ]);
  assert.throws(() => api.demoAssertViewingCoverage(email, attempt.id), expectCode('VIEWING_COVERAGE_INCOMPLETE'));
  api.demoSavePostStudy(email, { understanding: 6 }, true);
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [event('post-study', 9, 'post_study_submitted')]);
  assert.throws(() => api.demoComplete(email, attempt.id, attempt.controlVersion, 9), expectCode('VIEWING_COVERAGE_INCOMPLETE'));
});

test('an invitation link admits new accounts, is idempotent, and enforces its limits', () => {
  const api = fixture();
  const hash = 'a'.repeat(64);
  const link = api.demoAdminCreateInvitationLink({ label: 'class', expiresAt: null, maxUses: 1 }, hash);
  assert.equal(link.status, 'active');
  assert.throws(() => api.demoBootstrap('newcomer@example.com'), expectCode('INVITATION_REQUIRED'));

  const invitation = api.demoRedeemInvitationLink('Newcomer@Example.com', hash);
  assert.equal(invitation.source, 'link');
  assert.equal(api.demoBootstrap('newcomer@example.com').email, 'newcomer@example.com');
  // Reopening the link returns the same invitation and consumes no further use.
  api.demoRedeemInvitationLink('newcomer@example.com', hash);
  assert.equal(api.demoAdminInvitationLinks()[0].useCount, 1);
  assert.equal(api.demoAdminInvitationLinks()[0].status, 'exhausted');

  assert.throws(() => api.demoRedeemInvitationLink('second@example.com', hash), expectCode('INVITATION_LINK_EXHAUSTED'));
  assert.throws(() => api.demoRedeemInvitationLink('second@example.com', 'b'.repeat(64)), expectCode('INVITATION_LINK_INVALID'));
  // An email an admin already invited keeps its invitation and uses nothing.
  api.demoRedeemInvitationLink('student.demo@example.com', hash);
  assert.equal(api.demoAdminInvitationLinks()[0].useCount, 1);
});

test('revoked and expired links refuse new participants; export records the join source', () => {
  const api = fixture();
  const revoked = api.demoAdminCreateInvitationLink({ label: '', expiresAt: null, maxUses: null }, 'c'.repeat(64));
  api.demoAdminRevokeInvitationLink(revoked.id);
  assert.throws(() => api.demoRedeemInvitationLink('late@example.com', 'c'.repeat(64)), expectCode('INVITATION_LINK_REVOKED'));
  api.demoAdminCreateInvitationLink({ label: '', expiresAt: '2000-01-01T00:00:00.000Z', maxUses: null }, 'd'.repeat(64));
  assert.throws(() => api.demoRedeemInvitationLink('late@example.com', 'd'.repeat(64)), expectCode('INVITATION_LINK_EXPIRED'));
  assert.throws(() => api.demoAdminRevokeInvitationLink('00000000-0000-4000-8000-00000000ffff'), expectCode('INVITATION_LINK_NOT_FOUND'));

  api.demoAdminCreateInvitationLink({ label: '', expiresAt: null, maxUses: null }, 'e'.repeat(64));
  api.demoRedeemInvitationLink('joined@example.com', 'e'.repeat(64));
  api.demoBootstrap('joined@example.com');
  api.demoBootstrap('student.demo@example.com');
  const sources = Object.fromEntries(api.demoAdminParticipants().map((row) => [row.email, row.invitationSource]));
  assert.equal(sources['joined@example.com'], 'link');
  assert.equal(sources['student.demo@example.com'], 'admin');
  assert.deepEqual(JSON.parse(JSON.stringify(api.demoAdminExport().participants.map((row) => row.invitationSource).sort())), ['admin', 'link']);
});
