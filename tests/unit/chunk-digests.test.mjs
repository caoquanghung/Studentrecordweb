import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/chunk-digests.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const exported = { exports: {} };
vm.runInNewContext(source, { module: exported, exports: exported.exports, crypto, Uint8Array, Math });
const { firstMismatchedChunk, sha256Hex } = exported.exports;

const bytes = Buffer.from(Array.from({ length: 10_000 }, (_, index) => index % 251));
const chunkSize = 4096;
const digests = [0, 1, 2].map((index) => createHash('sha256')
  .update(bytes.subarray(index * chunkSize, Math.min(bytes.length, (index + 1) * chunkSize))).digest('hex'));

test('sha256Hex matches Node crypto', async () => {
  assert.equal(await sha256Hex(new Uint8Array(bytes)), createHash('sha256').update(bytes).digest('hex'));
});

test('every chunk matching returns -1, including the shorter final chunk', async () => {
  assert.equal(await firstMismatchedChunk(new Blob([bytes]), chunkSize, digests), -1);
  assert.equal(await firstMismatchedChunk(new Blob([bytes]), chunkSize, digests.map((value) => value.toUpperCase())), -1);
});

test('reports the first altered chunk and treats a wrong chunk count as chunk 0', async () => {
  const altered = Buffer.from(bytes);
  altered[5000] ^= 0xff;
  assert.equal(await firstMismatchedChunk(new Blob([altered]), chunkSize, digests), 1);
  assert.equal(await firstMismatchedChunk(new Blob([bytes.subarray(0, 8000)]), chunkSize, digests), 0);
});

test('the static hashing worker gives the same answers as chunk-digests.ts', async () => {
  const workerSource = readFileSync(new URL('../../public/workers/chunk-digest.js', import.meta.url), 'utf8');
  const posted = [];
  const scope = { postMessage: (message) => posted.push(message) };
  scope.self = scope;
  vm.runInNewContext(workerSource, { self: scope, crypto, Uint8Array, Math, Array, String });
  const ask = (blob, orderedDigests) => new Promise((resolve) => {
    const id = posted.length + 1;
    scope.postMessage = (message) => { posted.push(message); resolve(message); };
    scope.onmessage({ data: { id, blob, chunkSizeBytes: chunkSize, orderedDigests } });
  });
  const altered = Buffer.from(bytes);
  altered[5000] ^= 0xff;
  for (const [blob, expected] of [[new Blob([bytes]), -1], [new Blob([altered]), 1], [new Blob([bytes.subarray(0, 8000)]), 0]]) {
    const reply = await ask(blob, digests);
    assert.equal(reply.mismatchedChunk, expected);
    assert.equal(reply.mismatchedChunk, await firstMismatchedChunk(blob, chunkSize, digests));
  }
});
