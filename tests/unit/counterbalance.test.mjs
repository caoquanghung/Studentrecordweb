import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function transpile(path) {
  return ts.transpileModule(
    readFileSync(new URL(`../../src/lib/study/${path}`, import.meta.url), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText;
}

function load(path, requireMock = () => { throw new Error('no imports expected'); }) {
  const exported = { exports: {} };
  vm.runInNewContext(transpile(path), {
    module: exported, exports: exported.exports, crypto, TextEncoder, Uint8Array, Array, String, Number, Math, Set, URL,
    require: requireMock,
  });
  return exported.exports;
}

const design = load('counterbalance.ts');
const plain = (value) => JSON.parse(JSON.stringify(value));

class StudyError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const validation = load('validation.ts', (name) => {
  if (name === '@/lib/study/errors') {
    return {
      StudyError,
      requireObject: (value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StudyError(422, 'INVALID_REQUEST', 'JSON object');
        return value;
      },
      requireUuid: (value) => value,
    };
  }
  if (name === '@/lib/study/invitation-links') return { isWellFormedInvitationToken: () => true };
  if (name === '@/lib/study/counterbalance') return design;
  if (name === '@/lib/study/media-source') return load('media-source.ts');
  throw new Error(`Unexpected dependency: ${name}`);
});

test('f(k) = k! orderings in lexicographic order, as in the counterbalanced design figure', () => {
  assert.deepEqual(plain(design.permutations(3).map((order) => order.map(design.videoLabel).join(''))),
    ['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA']);
  for (const k of [2, 3, 4, 5]) {
    const orders = design.permutations(k).map((order) => order.join(','));
    assert.equal(orders.length, design.factorial(k));
    assert.equal(new Set(orders).size, orders.length, `k=${k}: every ordering is distinct`);
  }
});

test('every video appears in every position equally often', () => {
  for (const k of [3, 4]) {
    const orders = design.permutations(k);
    for (let position = 0; position < k; position += 1) {
      const counts = Array(k).fill(0);
      for (const order of orders) counts[order[position]] += 1;
      assert.ok(counts.every((count) => count === design.factorial(k) / k), `k=${k}, position ${position}`);
    }
  }
});

test('the plan gives K = k! groups and a quota of ⌈M / K⌉', () => {
  const exact = design.planCounterbalancedDesign(3, 24).plan;
  assert.equal(exact.groupCount, 6);
  assert.equal(exact.quotaPerGroup, 4);
  assert.equal(exact.totalCapacity, 24);
  assert.deepEqual(plain(exact.warnings), []);
  assert.deepEqual(plain(exact.groups[1]), { group: 2, order: [0, 2, 1], labels: ['A', 'C', 'B'] });

  const uneven = design.planCounterbalancedDesign(3, 25).plan;
  assert.equal(uneven.quotaPerGroup, 5);
  assert.equal(uneven.totalCapacity, 30);
  assert.deepEqual(plain(uneven.warnings), ['UNEVEN_GROUPS']);

  const small = design.planCounterbalancedDesign(4, 10).plan;
  assert.equal(small.groupCount, 24);
  assert.equal(small.quotaPerGroup, 1);
  assert.deepEqual(plain(small.warnings), ['FEWER_PARTICIPANTS_THAN_GROUPS']);

  assert.equal(design.planCounterbalancedDesign(5, 120).plan.groupCount, 120);
  assert.equal(design.planCounterbalancedDesign(2, 1).plan.quotaPerGroup, 1);
});

test('k outside 2–5 and invalid M are rejected', () => {
  for (const k of [0, 1, 6, 2.5]) assert.equal(design.planCounterbalancedDesign(k, 10).error, 'VIDEO_COUNT_OUT_OF_RANGE');
  for (const m of [0, -1, 1.5, Number.NaN, 100_001]) assert.equal(design.planCounterbalancedDesign(3, m).error, 'EXPECTED_PARTICIPANTS_INVALID');
});

test('a Drive file gets the same version-8 video UUID in every design', async () => {
  const first = await design.stableVideoId('gdrive:abcdefghij123');
  assert.equal(first, await design.stableVideoId('gdrive:abcdefghij123'));
  assert.notEqual(first, await design.stableVideoId('gdrive:abcdefghij124'));
  assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('generated combinations follow the plan, share video IDs and carry MD5 integrity', () => {
  const videos = ['A', 'B', 'C'].map((label, index) => ({
    label, videoId: `video-${label}`, name: `${label}.mp4`, title: `Lecture ${label}`, provider: 'gdrive',
    fileId: `drive-file-${label}0000`, url: null, mimeType: 'video/mp4', sizeBytes: 1000 + index,
    durationSeconds: 60 * (index + 1), md5: 'a'.repeat(32),
  }));
  let next = 0;
  const combinations = design.buildDesignCombinations({
    designId: '12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Set A',
    plan: design.planCounterbalancedDesign(3, 12).plan, videos, newId: () => `combination-${(next += 1)}`,
  });
  assert.equal(combinations.length, 6);
  assert.equal(combinations[3].title, 'Set A · G4: B→C→A');
  assert.equal(combinations[3].packageId, 'cb-12345678-g4-v1');
  assert.deepEqual(plain(combinations[3].videos.map((video) => [video.videoId, video.sequence])),
    [['video-B', 0], ['video-C', 1], ['video-A', 2]]);
  assert.ok(combinations.every((combination) => combination.quota === 2 && combination.totalDurationSeconds === 360));
  assert.deepEqual(plain(combinations[0].manifest.videos[0].integrity), { algorithm: 'md5', md5: 'a'.repeat(32) });
  assert.deepEqual(plain(combinations[0].manifest.videos[0].source), { provider: 'gdrive', fileId: 'drive-file-A0000' });
  assert.equal(design.titleFromFileName('Bài giảng 1.mp4'), 'Bài giảng 1');
});

test('design input validation requires 2–5 distinct Drive IDs and a positive M', () => {
  const ok = validation.counterbalancedDesignInput({ fileIds: ['aaaaaaaaaa1', 'bbbbbbbbbb2'], expectedParticipants: 6, title: '  Set  ' });
  assert.deepEqual(plain(ok), { fileIds: ['aaaaaaaaaa1', 'bbbbbbbbbb2'], expectedParticipants: 6, title: 'Set' });
  assert.equal(validation.counterbalancedDesignInput({ fileIds: ['aaaaaaaaaa1', 'bbbbbbbbbb2'], expectedParticipants: 6 }).title, 'Counterbalanced');
  const bad = [
    { fileIds: ['aaaaaaaaaa1'], expectedParticipants: 6 },
    { fileIds: ['aaaaaaaaaa1', 'aaaaaaaaaa1'], expectedParticipants: 6 },
    { fileIds: ['aaaaaaaaaa1', '../etc/passwd'], expectedParticipants: 6 },
    { fileIds: Array.from({ length: 6 }, (_, index) => `aaaaaaaaaa${index}`), expectedParticipants: 6 },
    { fileIds: ['aaaaaaaaaa1', 'bbbbbbbbbb2'], expectedParticipants: 0 },
    { fileIds: ['aaaaaaaaaa1', 'bbbbbbbbbb2'], expectedParticipants: '6x' },
    { fileIds: 'aaaaaaaaaa1', expectedParticipants: 6 },
  ];
  for (const body of bad) {
    assert.throws(() => validation.counterbalancedDesignInput(body), (cause) => cause.code === 'INVALID_DESIGN', JSON.stringify(body));
  }
});
