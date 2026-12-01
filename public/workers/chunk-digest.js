/*
 * Student Web package hashing worker (sha256-chunks-v1).
 *
 * Served as a static file rather than bundled: the app's bundler copies `new URL()` worker
 * sources as raw assets. Keep this file self-contained and in sync with
 * src/lib/study/chunk-digests.ts (tests/unit/chunk-digests.test.mjs runs both on the same input).
 *
 * In:  { id, blob, chunkSizeBytes, orderedDigests }
 * Out: { id, mismatchedChunk } (-1 when every chunk matches) or { id, error }
 */
'use strict';

async function sha256Hex(data) {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

async function firstMismatchedChunk(blob, chunkSizeBytes, orderedDigests) {
  if (Math.ceil(blob.size / chunkSizeBytes) !== orderedDigests.length) return 0;
  for (let index = 0; index < orderedDigests.length; index += 1) {
    const chunk = await blob.slice(index * chunkSizeBytes, Math.min(blob.size, (index + 1) * chunkSizeBytes)).arrayBuffer();
    if (await sha256Hex(chunk) !== String(orderedDigests[index]).toLowerCase()) return index;
  }
  return -1;
}

self.onmessage = (event) => {
  const { id, blob, chunkSizeBytes, orderedDigests } = event.data;
  firstMismatchedChunk(blob, chunkSizeBytes, orderedDigests).then(
    (mismatchedChunk) => self.postMessage({ id, mismatchedChunk }),
    (cause) => self.postMessage({ id, error: cause && cause.message ? cause.message : String(cause) }),
  );
};
