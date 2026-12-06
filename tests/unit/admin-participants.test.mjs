import assert from 'node:assert/strict';
import test from 'node:test';
import { latestPlayback, parseParticipantAction, participantDisplayName, progressStep } from '../../src/lib/study/admin-participants.ts';

const base = { consented: false, preStudyCurrentRun: false, completedRuns: 0, assignmentStatus: null, attemptStatus: null };

test('progress follows the participant through one run', () => {
  assert.equal(progressStep(base), 'invited');
  assert.equal(progressStep({ ...base, consented: true }), 'consented');
  assert.equal(progressStep({ ...base, consented: true, preStudyCurrentRun: true }), 'pre_study');
  assert.equal(progressStep({ ...base, consented: true, preStudyCurrentRun: true, assignmentStatus: 'reserved' }), 'assigned');
  assert.equal(progressStep({ ...base, assignmentStatus: 'active', attemptStatus: 'watching' }), 'watching');
  assert.equal(progressStep({ ...base, assignmentStatus: 'active', attemptStatus: 'completing' }), 'post_study');
  assert.equal(progressStep({ ...base, assignmentStatus: 'retry_required', attemptStatus: 'invalid' }), 'assigned');
});

test('a completed run shows as completed until the next run has its pre-study; a released slot falls back', () => {
  assert.equal(progressStep({ ...base, consented: true, completedRuns: 1, assignmentStatus: 'completed', attemptStatus: 'completed' }), 'completed');
  assert.equal(progressStep({ ...base, consented: true, preStudyCurrentRun: true, completedRuns: 1, assignmentStatus: 'completed' }), 'pre_study');
  assert.equal(progressStep({ ...base, consented: true, preStudyCurrentRun: true, assignmentStatus: 'released', attemptStatus: 'invalid' }), 'pre_study');
});

test('latest playback reads the newest well-formed checkpoint', () => {
  const events = [
    { sequence: 9, eventType: 'buffering_started', receivedAt: 't9', payload: { videoId: 'v2' } },
    { sequence: 8, eventType: 'playback_checkpoint', receivedAt: 't8', payload: { videoId: 'v2', mediaTime: 12.5 } },
    { sequence: 7, eventType: 'playback_checkpoint', receivedAt: 't7', payload: { videoId: 'v2', mediaTime: 11 } },
  ];
  assert.deepEqual(latestPlayback(events), { videoId: 'v2', mediaTime: 12.5, receivedAt: 't8' });
  assert.equal(latestPlayback([{ sequence: 1, eventType: 'playback_checkpoint', receivedAt: 't', payload: { mediaTime: 1 } }]), null);
  assert.equal(latestPlayback([]), null);
});

test('admin actions are validated before they reach the database', () => {
  assert.deepEqual(parseParticipantAction({ action: 'reset' }), { action: 'reset' });
  assert.deepEqual(parseParticipantAction({ action: 'extend' }), { action: 'extend', seconds: 1800 });
  assert.deepEqual(parseParticipantAction({ action: 'extend', seconds: 600 }), { action: 'extend', seconds: 600 });
  assert.deepEqual(parseParticipantAction({ action: 'extend', seconds: 0 }), { error: 'INVALID_EXTENSION' });
  assert.deepEqual(parseParticipantAction({ action: 'extend', seconds: 86401 }), { error: 'INVALID_EXTENSION' });
  const id = '11111111-1111-4111-8111-111111111111';
  assert.deepEqual(parseParticipantAction({ action: 'assign', combinationId: id.toUpperCase() }), { action: 'assign', combinationId: id });
  assert.deepEqual(parseParticipantAction({ action: 'assign', combinationId: 'x' }), { error: 'INVALID_COMBINATION' });
  assert.deepEqual(parseParticipantAction({ action: 'mark-test', isTest: true }), { action: 'mark-test', isTest: true });
  assert.deepEqual(parseParticipantAction({ action: 'mark-test', isTest: 'yes' }), { error: 'INVALID_REQUEST' });
  assert.deepEqual(parseParticipantAction({ action: 'delete-everything' }), { error: 'INVALID_ACTION' });
  assert.deepEqual(parseParticipantAction(null), { error: 'INVALID_REQUEST' });
});

test('admins see the consent name, else a name derived from the email', () => {
  assert.equal(participantDisplayName('a@b.c', '  Nguyễn   Minh Anh '), 'Nguyễn Minh Anh');
  assert.equal(participantDisplayName('nguyen.van_a+study@gmail.com', null), 'Nguyen Van A');
  assert.equal(participantDisplayName('caoquanghung1505@gmail.com', ''), 'Caoquanghung1505');
  assert.equal(participantDisplayName('cqhung2420@apcs.fitus.edu.vn'), 'Cqhung2420');
  assert.equal(participantDisplayName('...@x.y', null), '...@x.y');
});

test('warning counters read the attempt telemetry', async () => {
  const { warningSummary } = await import('../../src/lib/study/admin-participants.ts');
  assert.deepEqual(warningSummary([]), { warnings: 0, warningActive: false, playbackReverts: 0 });
  assert.deepEqual(warningSummary([
    { sequence: 5, eventType: 'rule_warning' }, { sequence: 7, eventType: 'rule_recovered' },
    { sequence: 9, eventType: 'playback_reverted' }, { sequence: 12, eventType: 'rule_warning' },
  ]), { warnings: 2, warningActive: true, playbackReverts: 1 });
});
