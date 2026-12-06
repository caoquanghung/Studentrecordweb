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

const packageSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/package-descriptor.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

function loadPackageDescriptor() {
  const exported = { exports: {} };
  vm.runInNewContext(packageSource, { module: exported, exports: exported.exports, Number, Math, Array });
  return exported.exports;
}

const counterbalanceSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/counterbalance.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

function loadCounterbalance() {
  const exported = { exports: {} };
  vm.runInNewContext(counterbalanceSource, { module: exported, exports: exported.exports, crypto, TextEncoder, Uint8Array, Array, String, Math, Number });
  return exported.exports;
}

const reservationSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/reservation-policy.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

function loadReservationPolicy() {
  const exported = { exports: {} };
  vm.runInNewContext(reservationSource, { module: exported, exports: exported.exports, Math, Number, Date });
  return exported.exports;
}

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

const adminRolesSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/admin-roles.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

const adminParticipantsSource = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/admin-participants.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

function loadAdminParticipants() {
  const exported = { exports: {} };
  vm.runInNewContext(adminParticipantsSource, { module: exported, exports: exported.exports, Number, String });
  return exported.exports;
}

function loadAdminRoles() {
  const exported = { exports: {} };
  vm.runInNewContext(adminRolesSource, { module: exported, exports: exported.exports });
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
        return { devPolicyFields: () => ({}), getStudyConfig: () => ({
          reservationDurationSeconds: 60,
          retryGraceSeconds: 600,
          retryGraceLimit: 3,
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
      if (name === '@/lib/study/admin-roles') return loadAdminRoles();
      if (name === '@/lib/study/admin-participants') return loadAdminParticipants();
      if (name === '@/lib/study/assignment-selector') return loadSelector();
      if (name === '@/lib/study/viewing-coverage') return loadCoverage();
      if (name === '@/lib/study/invitation-links') return loadLinks();
      if (name === '@/lib/study/reservation-policy') return loadReservationPolicy();
      if (name === '@/lib/study/package-descriptor') return loadPackageDescriptor();
      if (name === '@/lib/study/counterbalance') return loadCounterbalance();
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
  const descriptor = api.demoPackage(email);
  api.demoReadiness(email, 'zip', { packageId: descriptor.packageId, videoCount: descriptor.videos.length });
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

test('invalidation extends the reservation by the grace period, capped at the reservation duration, at most 3 times', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  const assignment = api.demoAssign(email);
  const original = Date.parse(assignment.reservationExpiresAt);
  const deadlines = [];
  for (let round = 1; round <= 4; round += 1) {
    api.demoReadiness(email, 'stream', {});
    const attempt = api.demoStart(email, 'stream');
    const invalid = api.demoInvalidate(email, attempt.id, attempt.controlVersion, 'page-hidden');
    assert.equal(invalid.retryEligible, true);
    assert.equal(invalid.assignment.status, 'retry_required');
    deadlines.push(Date.parse(invalid.assignment.reservationExpiresAt));
  }
  // The fixture's reservation lasts 60 s, so each extension is capped at "now + 60 s":
  // the deadline grows for three invalidations and then stays put.
  for (let index = 0; index < 3; index += 1) {
    assert.ok(deadlines[index] >= original, `round ${index + 1} never shortens`);
    assert.ok(deadlines[index] - Date.now() <= 60_000 + 1000, `round ${index + 1} stays within the cap`);
  }
  assert.equal(deadlines[3], deadlines[2], 'the fourth invalidation gets no extension');
});

test('local package descriptor v2 carries exact sizes and chunk digests; readiness checks its evidence', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  assert.throws(() => api.demoPackage(email), expectCode('ASSIGNMENT_REQUIRED'));
  api.demoAssign(email);
  const descriptor = api.demoPackage(email);
  assert.equal(descriptor.schemaVersion, 2);
  assert.equal(descriptor.videos.length, 2);
  assert.deepEqual(descriptor.videos.map((video) => video.sequence), [0, 1]);
  assert.equal(descriptor.totalBytes, 2 * 1_128_375);
  for (const video of descriptor.videos) {
    assert.match(video.url, /^https:\/\//);
    assert.equal(video.integrity.algorithm, 'sha256-chunks-v1');
    assert.equal(video.integrity.orderedChunkDigests.length, 1);
  }
  assert.equal('manifest' in descriptor, false);
  assert.throws(
    () => api.demoReadiness(email, 'zip', { packageId: 'another-package', videoCount: 2 }),
    expectCode('READINESS_EVIDENCE_INVALID'),
  );
  assert.throws(
    () => api.demoReadiness(email, 'zip', { packageId: descriptor.packageId, videoCount: 1 }),
    expectCode('READINESS_EVIDENCE_INVALID'),
  );
  assert.equal(api.demoReadiness(email, 'zip', { packageId: descriptor.packageId, videoCount: 2 }).status, 'passed');
});

test('a generated counterbalanced design is assigned like any combination and packaged with MD5 integrity', async () => {
  const api = fixture();
  const folder = api.demoDriveVideos();
  assert.equal(folder.videos.length, 4);
  const [a, b, c] = folder.videos.map((video) => video.fileId);
  await assert.rejects(() => api.demoGenerateDesign({ fileIds: [a], expectedParticipants: 6, title: 'Set' }), expectCode('INVALID_DESIGN'));
  await assert.rejects(() => api.demoGenerateDesign({ fileIds: [a, 'unknown-file-id'], expectedParticipants: 6, title: 'Set' }), expectCode('INVALID_DESIGN'));
  const before = api.demoAdminCombinations().filter((item) => item.enabled).length;
  const design = await api.demoGenerateDesign({ fileIds: [a, b, c], expectedParticipants: 13, title: 'Set' });
  assert.equal(design.groupCount, 6);
  assert.equal(design.quotaPerGroup, 3);
  const combinations = api.demoAdminCombinations();
  assert.equal(combinations.filter((item) => item.enabled).length, before + 6, 'existing combinations stay enabled');
  const generated = combinations.filter((item) => design.combinationIds.includes(item.id));
  assert.deepEqual(generated.map((item) => item.title.split(': ')[1]), ['A→B→C', 'A→C→B', 'B→A→C', 'B→C→A', 'C→A→B', 'C→B→A']);
  assert.equal(new Set(generated.flatMap((item) => item.videos.map((video) => video.id))).size, 3, 'one video ID per Drive file');

  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  const assignment = api.demoAssign(email);
  assert.ok(design.combinationIds.includes(assignment.combinationId), 'least-assigned prefers the empty generated groups');
  const descriptor = api.demoPackage(email);
  assert.equal(descriptor.videos.length, 3);
  assert.ok(descriptor.videos.every((video) => video.integrity.algorithm === 'md5' && video.integrity.md5 === 'a2b96faeb02581770a4736f61bd3b6b7'));
  assert.equal(api.demoAdminExport().counterbalanceDesigns.length, 1);
});

/** Runs one full demo attempt on the participant's current assignment, whatever its playlist. */
function completeCurrentRun(api, email) {
  api.demoReadiness(email, 'stream', {});
  const attempt = api.demoStart(email, 'stream');
  const videos = api.demoStatus(email, 'student').combination.videos;
  let sequence = 1;
  const events = [];
  for (const video of videos) {
    const watchedEvents = watched(video.id, video.sequence, sequence);
    events.push(...watchedEvents);
    sequence += watchedEvents.length;
  }
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, events);
  api.demoSavePostStudy(email, { understanding: 6 }, true);
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, [event('post-study', sequence, 'post_study_submitted')]);
  return api.demoComplete(email, attempt.id, attempt.controlVersion, sequence);
}

test('a completed participant starts another run only after answering a new pre-study', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  const first = api.demoAssign(email);
  assert.equal(completeCurrentRun(api, email).completed, true);

  let status = api.demoStatus(email, 'student');
  assert.equal(status.completed, true);
  assert.equal(status.completedRuns, 1);
  assert.equal(status.preStudySubmitted, false, 'the first run pre-study does not count for the next run');
  assert.throws(() => api.demoAssign(email), expectCode('PRE_STUDY_REQUIRED'));

  api.demoSavePreStudy(email, { age: 22 });
  assert.equal(api.demoStatus(email, 'student').preStudySubmitted, true);
  const second = api.demoAssign(email);
  assert.notEqual(second.id, first.id);
  assert.equal(second.status, 'reserved');
  assert.equal(api.demoAssign(email).id, second.id, 'repeating the request reuses the current assignment');
  status = api.demoStatus(email, 'student');
  assert.equal(status.completed, false);
  assert.equal(status.postStudySubmitted, false);

  assert.equal(completeCurrentRun(api, email).completed, true);
  assert.equal(api.demoStatus(email, 'student').completedRuns, 2);
});

test('an admin joins without an invitation while a student still needs one', () => {
  const api = fixture();
  const admin = api.demoStatus('owner.admin@example.com', 'admin');
  assert.equal(admin.invited, true);
  assert.ok(admin.participantId);
  api.demoSaveConsent('owner.admin@example.com', true);
  api.demoSavePreStudy('owner.admin@example.com', { age: 30 });
  assert.equal(api.demoAssign('owner.admin@example.com').status, 'reserved');

  const student = api.demoStatus('uninvited.student@example.com', 'student');
  assert.equal(student.invited, false);
  assert.throws(() => api.demoBootstrap('uninvited.student@example.com', 'student'), expectCode('INVITATION_REQUIRED'));
});

test('admins grant and remove the admin role by email, never their own or the built-in one', () => {
  const api = fixture();
  const actor = 'researcher.demo@example.com';
  let admins = api.demoGrantAdmin(actor, 'helper@example.com');
  assert.deepEqual(JSON.parse(JSON.stringify(admins.map((row) => row.email))), ['helper@example.com', actor]);
  assert.equal(admins.find((row) => row.email === actor).isSelf, true);
  assert.equal(api.demoGrantAdmin(actor, 'helper@example.com').length, 2, 'granting twice is a no-op');

  assert.throws(() => api.demoRevokeAdmin(actor, actor), expectCode('ADMIN_SELF_REVOKE'));
  assert.throws(() => api.demoRevokeAdmin('helper@example.com', actor), expectCode('ADMIN_ROLE_FROM_CLERK'));
  assert.throws(() => api.demoRevokeAdmin(actor, 'nobody@example.com'), expectCode('ADMIN_NOT_FOUND'));

  admins = api.demoRevokeAdmin(actor, 'helper@example.com');
  assert.deepEqual(JSON.parse(JSON.stringify(admins.map((row) => row.email))), [actor]);
});

test('admin reset ends the current run, frees its slot and keeps consent and the pre-study', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  api.demoAssign(email);
  api.demoReadiness(email, 'stream', {});
  const attempt = api.demoStart(email, 'stream');
  const id = api.demoStatus(email, 'student').participantId;
  const combinationId = api.demoStatus(email, 'student').combination.id;
  const held = () => api.demoAdminCombinations().find((item) => item.id === combinationId).heldCount;
  const heldBefore = held();
  let live = api.demoAdminParticipantLive(id);
  assert.equal(live.step, 'watching');
  assert.equal(live.current.attempt.id, attempt.id);

  api.demoAdminParticipantAction(id, { action: 'reset' }, 1800);
  live = api.demoAdminParticipantLive(id);
  assert.equal(live.current, null);
  assert.equal(live.step, 'pre_study', 'the pre-study of this run is kept');
  assert.equal(held(), heldBefore - 1);
  assert.throws(() => api.demoHeartbeat(email, attempt.id, attempt.controlVersion), expectCode('ATTEMPT_INVALID'));
  assert.throws(() => api.demoAdminParticipantAction(id, { action: 'reset' }, 1800), expectCode('NO_CURRENT_RUN'));
  assert.equal(api.demoAssign(email).status, 'reserved', 'the participant can take a new playlist without a new pre-study');
});

test('admin assignment respects live attempts, the current pre-study and quota', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  const id = api.demoStatus(email, 'student').participantId;
  const [first, second] = api.demoAdminCombinations();
  assert.throws(() => api.demoAdminParticipantAction(id, { action: 'assign', combinationId: first.id }, 1800), expectCode('PRE_STUDY_REQUIRED'));
  api.demoSavePreStudy(email, { age: 21 });

  api.demoAdminParticipantAction(id, { action: 'assign', combinationId: second.id }, 1800);
  assert.equal(api.demoStatus(email, 'student').combination.id, second.id);
  api.demoAdminParticipantAction(id, { action: 'assign', combinationId: first.id }, 1800);
  assert.equal(api.demoStatus(email, 'student').combination.id, first.id, 'the previous reservation is released');

  api.demoReadiness(email, 'stream', {});
  api.demoStart(email, 'stream');
  assert.throws(() => api.demoAdminParticipantAction(id, { action: 'assign', combinationId: second.id }, 1800), expectCode('ATTEMPT_ACTIVE'));
  assert.throws(() => api.demoAdminParticipantAction(id, { action: 'extend', seconds: 600 }, 1800), expectCode('NO_RESERVATION'));
});

test('admin assignment refuses a full combination and extension moves the deadline', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  const id = api.demoStatus(email, 'student').participantId;
  const full = api.demoAdminCombinations()[0];
  api.demoAdminUpdateCombination(full.id, { targetQuota: full.completedCount + full.heldCount });
  assert.throws(() => api.demoAdminParticipantAction(id, { action: 'assign', combinationId: full.id }, 1800), expectCode('NO_CAPACITY'));

  api.demoAssign(email);
  const before = Date.parse(api.demoStatus(email, 'student').assignment.reservationExpiresAt);
  api.demoAdminParticipantAction(id, { action: 'extend', seconds: 600 }, 1800);
  assert.equal(Date.parse(api.demoStatus(email, 'student').assignment.reservationExpiresAt) - before, 600_000);
});

test('participants marked as test data leave the export unless requested', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  api.demoSaveConsent(email, true);
  const id = api.demoStatus(email, 'student').participantId;
  api.demoAdminParticipantAction(id, { action: 'mark-test', isTest: true }, 1800);
  assert.equal(api.demoAdminParticipantLive(id).participant.isTest, true);
  assert.equal(api.demoAdminExport().participants.some((row) => row.id === id), false);
  assert.equal(api.demoAdminExport(true).participants.find((row) => row.id === id).isTest, true);
});

test('the consent name becomes the participant name admins see', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  const id = api.demoStatus(email, 'student').participantId;
  assert.equal(api.demoAdminParticipantLive(id).participant.name, 'Student Demo');
  api.demoSaveConsent(email, true, 'Nguyễn Minh Anh');
  assert.equal(api.demoAdminParticipantLive(id).participant.name, 'Nguyễn Minh Anh');
  assert.equal(api.demoAdminParticipants().find((row) => row.id === id).typedName, 'Nguyễn Minh Anh');
});

/** Starts an attempt and records checkpoints that skip almost all of every video (a seek to the end). */
function skipThroughPlaylist(api, email, perspective) {
  api.demoSaveConsent(email, true);
  api.demoSavePreStudy(email, { age: 21 });
  api.demoAssign(email);
  api.demoReadiness(email, 'stream', {});
  const attempt = api.demoStart(email, 'stream', perspective);
  const videos = api.demoStatus(email, 'admin').combination.videos;
  let sequence = 1;
  const events = [];
  for (const video of videos) {
    events.push(event(`${video.id}-a`, sequence++, 'playback_checkpoint', { videoId: video.id, mediaTime: 0 }));
    events.push(event(`${video.id}-b`, sequence++, 'playback_checkpoint', { videoId: video.id, mediaTime: video.durationSeconds + 60 }));
    events.push(event(`${video.id}-end`, sequence++, 'video_ended', { videoId: video.id, videoSequence: video.sequence }));
  }
  return { attempt, events };
}

test('the developer perspective skips viewing coverage and marks the participant as test data', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  const { attempt, events } = skipThroughPlaylist(api, email, 'developer');
  assert.equal(api.demoStatus(email, 'admin').policy.devPerspective, 'developer');
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, events);
  api.demoAssertViewingCoverage(email, attempt.id);
  const id = api.demoStatus(email, 'admin').participantId;
  assert.equal(api.demoAdminParticipantLive(id).participant.isTest, true);
  assert.equal(api.demoAdminParticipantLive(id).runs[0].devPerspective, 'developer');
});

test('the participant perspective keeps the real coverage check', () => {
  const api = fixture();
  const email = 'student.demo@example.com';
  const { attempt, events } = skipThroughPlaylist(api, email, 'participant');
  assert.equal(api.demoStatus(email, 'admin').policy.devPerspective, 'participant');
  api.demoAppendEvents(email, attempt.id, attempt.controlVersion, events.slice(0, 2));
  assert.throws(() => api.demoAssertViewingCoverage(email, attempt.id), expectCode('VIEWING_COVERAGE_INCOMPLETE'));
  const id = api.demoStatus(email, 'admin').participantId;
  assert.equal(api.demoAdminParticipantLive(id).participant.isTest, false);
});
