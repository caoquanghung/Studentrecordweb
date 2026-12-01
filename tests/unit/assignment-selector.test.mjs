import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/assignment-selector.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

const exported = { exports: {} };
vm.runInNewContext(source, { module: exported, exports: exported.exports });
const { leastAssignedSelector, developmentStubSelector, selectorForMode } = exported.exports;

function snapshot(combinationId, completedCount, heldCount, targetQuota = 10) {
  return { combinationId, version: 1, targetQuota, completedCount, heldCount };
}

function select(selector, snapshots, preStudyResponse = { age: 20 }) {
  return selector.select({ participantId: 'p-1', preStudyResponse, eligibleCombinationSnapshots: snapshots });
}

test('least-assigned picks the combination with the fewest completed plus held runs', () => {
  const result = select(leastAssignedSelector, [
    snapshot('a', 3, 1),
    snapshot('b', 1, 1),
    snapshot('c', 2, 2),
  ]);
  assert.equal(result.kind, 'selected');
  assert.equal(result.combinationId, 'b');
});

test('held reservations count toward usage', () => {
  const result = select(leastAssignedSelector, [snapshot('a', 0, 3), snapshot('b', 2, 0)]);
  assert.equal(result.combinationId, 'b');
});

test('ties prefer fewer completed runs, then the lowest ID', () => {
  assert.equal(select(leastAssignedSelector, [snapshot('a', 2, 0), snapshot('b', 1, 1)]).combinationId, 'b');
  assert.equal(select(leastAssignedSelector, [snapshot('d', 1, 1), snapshot('c', 1, 1)]).combinationId, 'c');
});

test('full combinations are skipped and none left yields no_eligible_combination', () => {
  assert.equal(select(leastAssignedSelector, [snapshot('a', 0, 2, 2), snapshot('b', 5, 0)]).combinationId, 'b');
  assert.deepEqual(
    { ...select(leastAssignedSelector, [snapshot('a', 1, 1, 2)]) },
    { kind: 'no_eligible_combination' },
  );
  assert.equal(select(leastAssignedSelector, []).kind, 'no_eligible_combination');
});

test('metadata records the selection without copying pre-study answers', () => {
  const result = select(leastAssignedSelector, [snapshot('a', 2, 1), snapshot('b', 4, 0)], { age: 31, major: 'secret' });
  assert.equal(JSON.stringify(result.metadata), JSON.stringify({
    strategy: 'least-assigned',
    candidateCount: 2,
    usageAtSelection: { completed: 2, held: 1 },
  }));
  assert.doesNotMatch(JSON.stringify(result.metadata), /secret|31/);
});

test('input snapshots are not reordered in place', () => {
  const snapshots = [snapshot('b', 3, 0), snapshot('a', 0, 0)];
  select(leastAssignedSelector, snapshots);
  assert.deepEqual(snapshots.map((item) => item.combinationId), ['b', 'a']);
});

test('mode mapping: configured uses least-assigned, development uses the stub', () => {
  assert.equal(selectorForMode('configured').algorithmVersion, 'least-assigned-v1');
  assert.equal(selectorForMode('development-stub').algorithmVersion, 'development-stub-v1');
  assert.equal(select(developmentStubSelector, [snapshot('b', 0, 0), snapshot('a', 9, 0)]).combinationId, 'a');
});
