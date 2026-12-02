import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

function load(path) {
  const source = ts.transpileModule(
    readFileSync(new URL(`../../src/lib/study/${path}`, import.meta.url), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
  ).outputText;
  const exported = { exports: {} };
  vm.runInNewContext(source, { module: exported, exports: exported.exports, URL, Number, Math, Array, encodeURIComponent });
  return exported.exports;
}

const media = load('media-source.ts');
const packages = load('package-descriptor.ts');

const FILE_ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';

test('gdrive sources resolve to the Drive API URL only with a configured key', () => {
  assert.equal(
    media.resolveMediaUrl({ provider: 'gdrive', fileId: FILE_ID }, { driveApiKey: 'key+/=' }),
    `https://www.googleapis.com/drive/v3/files/${FILE_ID}?alt=media&key=key%2B%2F%3D`,
  );
  assert.equal(media.resolveMediaUrl({ provider: 'gdrive', fileId: FILE_ID }, { driveApiKey: null }), null);
  assert.equal(media.resolveMediaUrl({ provider: 'gdrive', fileId: FILE_ID }, {}), null);
});

test('malformed Drive file IDs never reach a URL', () => {
  for (const fileId of ['short', '../etc/passwd', 'abc def ghij klm', `${FILE_ID}?x=1`, null, '']) {
    assert.equal(media.isDriveFileId(fileId), false, String(fileId));
    assert.equal(media.resolveMediaUrl({ provider: 'gdrive', fileId }, { driveApiKey: 'k' }), null);
  }
  assert.equal(media.isDriveFileId(FILE_ID), true);
});

test('url sources accept http(s) only; unknown providers fail closed', () => {
  assert.equal(media.resolveMediaUrl({ provider: 'url', url: 'https://cdn.example/a.mp4' }, {}), 'https://cdn.example/a.mp4');
  assert.equal(media.resolveMediaUrl({ provider: 'url', url: 'javascript:alert(1)' }, {}), null);
  assert.equal(media.resolveMediaUrl({ provider: 'url', url: 'not a url' }, {}), null);
  assert.equal(media.resolveMediaUrl({ provider: 'url', url: '' }, {}), null);
  assert.equal(media.resolveMediaUrl({ provider: 's3', url: 'https://x' }, {}), null);
  assert.equal(media.isMediaProvider('gdrive'), true);
  assert.equal(media.isMediaProvider('s3'), false);
});

function integrity(size, chunk = 8_388_608) {
  const digests = Array.from({ length: Math.ceil(size / chunk) }, (_, index) => createHash('sha256').update(String(index)).digest('hex'));
  return { algorithm: 'sha256-chunks-v1', chunkSizeBytes: chunk, orderedChunkDigests: digests };
}

function video(sequence, sizeBytes = 20_000_000, overrides = {}) {
  return {
    videoId: `video-${sequence}`, sequence, title: `Video ${sequence}`, url: `https://cdn.example/${sequence}.mp4`,
    mimeType: 'video/mp4', durationSeconds: 60, sizeBytes, integrity: integrity(sizeBytes), ...overrides,
  };
}

const base = { participantId: 'P-1', packageId: 'pkg-v1', combinationId: 'c-1', contentVersion: 3 };

test('the descriptor sorts videos, totals bytes and carries no v1 fields', () => {
  const descriptor = packages.buildPackageDescriptor({ ...base, videos: [video(1, 10), video(0, 20_000_000)] });
  assert.equal(descriptor.schemaVersion, 2);
  assert.deepEqual(Array.from(descriptor.videos, (item) => item.sequence), [0, 1]);
  assert.equal(descriptor.totalBytes, 20_000_010);
  assert.equal(descriptor.contentVersion, 3);
  assert.equal(descriptor.videos[0].integrity.orderedChunkDigests.length, 3);
  for (const key of ['manifest', 'manifestSha256', 'combination']) assert.equal(key in descriptor, false);
});

test('a video without exact size, URL or consistent integrity makes the package unavailable', () => {
  const broken = [
    video(0, null),
    video(0, 0),
    video(0, 1.5),
    video(0, 100, { url: '' }),
    video(0, 100, { integrity: null }),
    video(0, 100, { integrity: { ...integrity(100), algorithm: 'md5' } }),
    video(0, 20_000_000, { integrity: integrity(10) }),
    video(0, 100, { integrity: { ...integrity(100), chunkSizeBytes: 1024 } }),
    video(0, 100, { integrity: { ...integrity(100), orderedChunkDigests: ['xyz'] } }),
  ];
  for (const item of broken) {
    assert.equal(packages.buildPackageDescriptor({ ...base, videos: [video(1), item] }), null, JSON.stringify(item).slice(0, 80));
  }
  assert.equal(packages.buildPackageDescriptor({ ...base, videos: [] }), null);
  assert.equal(packages.buildPackageDescriptor({ ...base, packageId: '', videos: [video(0)] }), null);
});

test('legacy 4 MiB chunk integrity from earlier imports stays valid; digests are lower-cased', () => {
  const legacy = integrity(10_000_000, 4_194_304);
  legacy.orderedChunkDigests = legacy.orderedChunkDigests.map((digest) => digest.toUpperCase());
  const descriptor = packages.buildPackageDescriptor({ ...base, videos: [video(0, 10_000_000, { integrity: legacy })] });
  assert.equal(descriptor.videos[0].integrity.chunkSizeBytes, 4_194_304);
  assert.match(descriptor.videos[0].integrity.orderedChunkDigests[0], /^[0-9a-f]{64}$/);
});

test('whole-file MD5 integrity from Drive is accepted and normalized; malformed MD5 is not', () => {
  const md5 = { algorithm: 'md5', md5: 'A2B96FAEB02581770A4736F61BD3B6B7' };
  const descriptor = packages.buildPackageDescriptor({ ...base, videos: [video(0, 1_128_375, { integrity: md5 })] });
  assert.equal(JSON.stringify(descriptor.videos[0].integrity), JSON.stringify({ algorithm: 'md5', md5: 'a2b96faeb02581770a4736f61bd3b6b7' }));
  for (const bad of ['', 'xyz', 'a'.repeat(31), 'g'.repeat(32), null]) {
    assert.equal(packages.buildPackageDescriptor({ ...base, videos: [video(0, 100, { integrity: { algorithm: 'md5', md5: bad } })] }), null);
  }
});
