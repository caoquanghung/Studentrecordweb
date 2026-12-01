/**
 * `sha256-chunks-v1` package integrity: SHA-256 of each fixed-size chunk of a file.
 * Pure (Web Crypto + Blob only) so the same code runs in the hashing Web Worker, on the
 * main thread as a fallback, and in Node unit tests.
 */

export async function sha256Hex(data: ArrayBuffer | ArrayBufferView) {
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

/** Returns the index of the first chunk whose digest differs, or -1 when every chunk matches. */
export async function firstMismatchedChunk(blob: Blob, chunkSizeBytes: number, orderedDigests: readonly string[]) {
  // A chunk-count mismatch means the size is wrong; report it as the first chunk.
  if (Math.ceil(blob.size / chunkSizeBytes) !== orderedDigests.length) return 0;
  for (let index = 0; index < orderedDigests.length; index += 1) {
    const chunk = await blob.slice(index * chunkSizeBytes, Math.min(blob.size, (index + 1) * chunkSizeBytes)).arrayBuffer();
    if (await sha256Hex(chunk) !== orderedDigests[index].toLowerCase()) return index;
  }
  return -1;
}
