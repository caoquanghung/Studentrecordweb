import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/reservation-policy.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const exported = { exports: {} };
vm.runInNewContext(source, { module: exported, exports: exported.exports, Math, Number, Date });
const { retryDeadline } = exported.exports;

// Reserved at minute 0 with the original 30-minute deadline.
const at = (minutes) => new Date(Date.UTC(2026, 11, 2, 10, 0, 0) + minutes * 60_000);
const policy = { retryGraceSeconds: 600, retryGraceLimit: 3, reservationDurationSeconds: 1800 };
const minutesOf = (result) => (result.deadline.getTime() - at(0).getTime()) / 60_000;

test('invalidated before the deadline: +10 minutes', () => {
  const result = retryDeadline(at(30), at(28), 0, policy);
  assert.equal(minutesOf(result), 40);
  assert.equal(result.extended, true);
});

test('invalidated after the deadline but within 10 minutes: retry until old deadline + 10', () => {
  assert.equal(minutesOf(retryDeadline(at(30), at(35), 0, policy)), 40);
  // At minute 41 the extended deadline (40) is already past, so the caller releases the slot.
  assert.ok(retryDeadline(at(30), at(41), 0, policy).deadline <= at(41));
});

test('remaining time never exceeds the reservation duration', () => {
  // Invalidated at minute 3: min(40, 3 + 30) = 33.
  assert.equal(minutesOf(retryDeadline(at(30), at(3), 0, policy)), 33);
  // Exactly at the cap boundary: min(40, 10 + 30) = 40.
  assert.equal(minutesOf(retryDeadline(at(30), at(10), 0, policy)), 40);
});

test('the deadline never moves earlier', () => {
  const result = retryDeadline(at(30), at(0), 0, { ...policy, reservationDurationSeconds: 60 });
  assert.equal(minutesOf(result), 30);
  assert.equal(result.extended, false);
});

test('at most retryGraceLimit extensions per assignment', () => {
  assert.equal(minutesOf(retryDeadline(at(50), at(49), 2, policy)), 60);
  const exhausted = retryDeadline(at(60), at(59), 3, policy);
  assert.equal(minutesOf(exhausted), 60);
  assert.equal(exhausted.extended, false);
});

test('attempts started under the old rule (no snapshot keys) or with grace 0 keep the deadline', () => {
  assert.equal(minutesOf(retryDeadline(at(30), at(28), 0, {})), 30);
  assert.equal(minutesOf(retryDeadline(at(30), at(28), 0, { ...policy, retryGraceSeconds: 0 })), 30);
  assert.equal(minutesOf(retryDeadline(at(30), at(28), 0, { ...policy, retryGraceLimit: 0 })), 30);
});
