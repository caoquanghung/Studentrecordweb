import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/viewing-coverage.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const exported = { exports: {} };
vm.runInNewContext(source, { module: exported, exports: exported.exports, Number, Math });
const { verifyViewingCoverage } = exported.exports;

const videos = [
  { videoId: 'a', sequence: 0, durationSeconds: 60 },
  { videoId: 'b', sequence: 1, durationSeconds: 30 },
];

/** One checkpoint per second of media time, as the runtime records them. */
function run(videoId, from, to, startSequence, step = 1) {
  const items = [];
  for (let time = from, sequence = startSequence; time <= to; time += step, sequence += 1) {
    items.push({ sequence, videoId, mediaTime: time });
  }
  return items;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test('contiguous checkpoints across every video pass', () => {
  const checkpoints = [...run('a', 0, 60, 1), ...run('b', 0, 30, 100)];
  assert.deepEqual(plain(verifyViewingCoverage(videos, checkpoints, 5)), { ok: true });
});

test('a video without checkpoints fails', () => {
  const result = verifyViewingCoverage(videos, run('a', 0, 60, 1), 5);
  assert.deepEqual(plain(result), { ok: false, videoId: 'b', problem: 'no-checkpoints', mediaTime: 0 });
});

test('a jump forward larger than the allowed gap fails', () => {
  const checkpoints = [...run('a', 0, 20, 1), ...run('a', 40, 60, 30), ...run('b', 0, 30, 100)];
  const result = verifyViewingCoverage(videos, checkpoints, 5);
  assert.equal(result.problem, 'gap');
  assert.equal(result.mediaTime, 40);
});

test('starting late, rewinding, or stopping short fails', () => {
  assert.equal(verifyViewingCoverage(videos, [...run('a', 10, 60, 1), ...run('b', 0, 30, 100)], 5).problem, 'late-start');
  const rewind = [...run('a', 0, 30, 1), { sequence: 40, videoId: 'a', mediaTime: 10 }, ...run('a', 11, 60, 41), ...run('b', 0, 30, 100)];
  assert.equal(verifyViewingCoverage(videos, rewind, 5).problem, 'rewind');
  assert.equal(verifyViewingCoverage(videos, [...run('a', 0, 50, 1), ...run('b', 0, 30, 100)], 5).problem, 'short');
});

test('the end tolerance absorbs sampling and declared-duration drift', () => {
  // Last checkpoint 4 s before the declared end is inside a 5 s gap allowance.
  const checkpoints = [...run('a', 0, 56, 1), ...run('b', 0, 26, 100)];
  assert.equal(verifyViewingCoverage(videos, checkpoints, 5).ok, true);
});

test('checkpoints are ordered by telemetry sequence, not by arrival order', () => {
  const checkpoints = [...run('b', 0, 30, 100), ...run('a', 0, 60, 1)].reverse();
  assert.equal(verifyViewingCoverage(videos, checkpoints, 5).ok, true);
});
