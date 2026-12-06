import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initialViolationState,
  invalidReasonMessage,
  onTick,
  onViolation,
  violationGroup,
} from '../../src/lib/study/violation-policy.ts';

const policy = { graceMs: 5000, networkGraceMs: 15000, warningsPerGroup: 1 };

test('reason codes map to their grace groups; playback and technical reasons have none', () => {
  assert.equal(violationGroup('page-hidden'), 'focus');
  assert.equal(violationGroup('window-blurred'), 'focus');
  assert.equal(violationGroup('focus-lost'), 'focus');
  assert.equal(violationGroup('fullscreen-exited'), 'fullscreen');
  assert.equal(violationGroup('connection-lost'), 'network');
  for (const reason of ['unexpected-pause', 'seeking-detected', 'rate-changed', 'buffering-timeout', 'page-unloaded', 'media-error']) {
    assert.equal(violationGroup(reason), null, reason);
  }
});

test('the first incident warns with the group grace period; recovery closes it', () => {
  let { state, effect } = onViolation(initialViolationState(), 'focus', 'window-blurred', 1000, policy);
  assert.equal(effect.kind, 'warn');
  assert.equal(effect.incident.deadline, 6000);
  assert.equal(onTick(state, 5999, false).effect.kind, 'none');
  const recovered = onTick(state, 3000, true);
  assert.equal(recovered.effect.kind, 'recovered');
  assert.equal(recovered.effect.recoveredAfterMs, 2000);
  assert.equal(recovered.state.incident, null);
  ({ state, effect } = onViolation(initialViolationState(), 'network', 'connection-lost', 0, policy));
  assert.equal(effect.incident.deadline, 15000, 'going offline gets 15 s (owner decision Q5)');
});

test('not recovering in time invalidates', () => {
  const { state } = onViolation(initialViolationState(), 'fullscreen', 'fullscreen-exited', 0, policy);
  const { effect } = onTick(state, 5000, false);
  assert.deepEqual({ ...effect }, { kind: 'invalidate', reason: 'not-recovered-fullscreen' });
});

test('a second incident in the same group invalidates; other groups still get their warning', () => {
  let { state } = onViolation(initialViolationState(), 'focus', 'window-blurred', 0, policy);
  ({ state } = onTick(state, 1000, true));
  const repeat = onViolation(state, 'focus', 'page-hidden', 2000, policy);
  assert.deepEqual({ ...repeat.effect }, { kind: 'invalidate', reason: 'page-hidden-repeat' });
  const other = onViolation(state, 'fullscreen', 'fullscreen-exited', 2000, policy);
  assert.equal(other.effect.kind, 'warn');
});

test('events of one action join the open incident instead of counting as repeats', () => {
  // Switching tabs: blur, then visibilitychange, then the fullscreen exit, all within one incident.
  let { state, effect } = onViolation(initialViolationState(), 'focus', 'window-blurred', 0, policy);
  assert.equal(effect.kind, 'warn');
  ({ state, effect } = onViolation(state, 'focus', 'page-hidden', 50, policy));
  assert.equal(effect.kind, 'join');
  ({ state, effect } = onViolation(state, 'fullscreen', 'fullscreen-exited', 80, policy));
  assert.equal(effect.kind, 'join');
  assert.deepEqual([...effect.incident.groups], ['focus', 'fullscreen']);
  assert.equal(effect.incident.deadline, 5080, 'the deadline covers the latest group');
  ({ state } = onTick(state, 3000, true));
  assert.equal(onViolation(state, 'fullscreen', 'fullscreen-exited', 4000, policy).effect.kind, 'invalidate');
  assert.equal(onViolation(state, 'focus', 'window-blurred', 4000, policy).effect.kind, 'invalidate');
  assert.equal(onViolation(state, 'network', 'connection-lost', 4000, policy).effect.kind, 'warn');
});

test('a zero warning budget invalidates at once (the previous strict behavior)', () => {
  const { effect } = onViolation(initialViolationState(), 'focus', 'window-blurred', 0, { ...policy, warningsPerGroup: 0 });
  assert.equal(effect.kind, 'invalidate');
});

test('the invalid screen explains the reason in Vietnamese', () => {
  assert.match(invalidReasonMessage('window-blurred-repeat'), /lần thứ hai/);
  assert.match(invalidReasonMessage('not-recovered-focus-fullscreen'), /không khắc phục kịp/);
  assert.match(invalidReasonMessage('fullscreen-exited'), /toàn màn hình/);
  assert.match(invalidReasonMessage('something-new'), /mã: something-new/);
  assert.match(invalidReasonMessage(null), /gián đoạn/);
});
