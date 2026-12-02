/*
 * Student Web local package download worker (media package contract v2 §D).
 *
 * Downloads one video into OPFS through a FileSystemSyncAccessHandle (Chrome, Edge,
 * Firefox, Safari). Two integrity modes:
 * - `sha256-chunks-v1`: digests are verified as chunks complete; memory is bounded by one
 *   chunk; a download resumes from the last verified chunk (stored chunks are re-hashed first).
 * - `md5` (whole file, from Drive): stored bytes are re-hashed, the download resumes after
 *   them, and the final MD5 must match; on a mismatch the file restarts from byte 0.
 * Stored progress is never trusted without re-hashing.
 *
 * Served as a static file rather than bundled (the app's bundler copies `new URL()` worker
 * sources as raw assets). Keep it self-contained; tests/unit/package-download-worker.test.mjs
 * runs it against an in-memory file system and fake responses.
 *
 * In:  { type: 'download', id, job: { directoryName, fileName, url, mimeType, sizeBytes,
 *        integrity: { algorithm: 'sha256-chunks-v1', chunkSizeBytes, orderedChunkDigests }
 *                 | { algorithm: 'md5', md5 } } }
 *      { type: 'abort', id }
 * Out: { id, type: 'progress', bytes }   verified bytes of this file so far
 *      { id, type: 'done' }
 *      { id, type: 'error', code, message, status? }
 *      code: NETWORK (retry resumes) | RATE_LIMITED (storage throttling, e.g. Drive quota)
 *            | INTEGRITY | RESPONSE_INVALID | QUOTA (device storage) | BUSY | UNSUPPORTED
 *            | ABORTED | UNKNOWN
 */
'use strict';

const PACKAGES_DIRECTORY = 'studentweb-packages';
const PROGRESS_INTERVAL_MS = 200;
const controllers = new Map();

class DownloadError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function baseType(value) {
  return String(value || '').split(';')[0].trim().toLowerCase();
}

async function sha256Hex(data) {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

/* Incremental MD5 (RFC 1321). Web Crypto has no MD5, and no incremental digest at all. */
const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_CONSTANTS = Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 4294967296) | 0);

class Md5 {
  constructor() {
    this.state = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
    this.pending = new Uint8Array(64);
    this.pendingLength = 0;
    this.length = 0;
    this.words = new Int32Array(16);
  }

  block(bytes, offset) {
    const words = this.words;
    for (let index = 0; index < 16; index += 1) {
      const at = offset + index * 4;
      words[index] = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24);
    }
    let [a, b, c, d] = this.state;
    for (let index = 0; index < 64; index += 1) {
      let f;
      let g;
      if (index < 16) { f = (b & c) | (~b & d); g = index; }
      else if (index < 32) { f = (d & b) | (~d & c); g = (5 * index + 1) % 16; }
      else if (index < 48) { f = b ^ c ^ d; g = (3 * index + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * index) % 16; }
      f = (f + a + MD5_CONSTANTS[index] + words[g]) | 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((f << MD5_SHIFTS[index]) | (f >>> (32 - MD5_SHIFTS[index])))) | 0;
    }
    this.state = [(this.state[0] + a) | 0, (this.state[1] + b) | 0, (this.state[2] + c) | 0, (this.state[3] + d) | 0];
  }

  update(bytes) {
    this.length += bytes.length;
    let offset = 0;
    if (this.pendingLength) {
      const take = Math.min(64 - this.pendingLength, bytes.length);
      this.pending.set(bytes.subarray(0, take), this.pendingLength);
      this.pendingLength += take;
      offset = take;
      if (this.pendingLength < 64) return;
      this.block(this.pending, 0);
      this.pendingLength = 0;
    }
    for (; offset + 64 <= bytes.length; offset += 64) this.block(bytes, offset);
    this.pending.set(bytes.subarray(offset), 0);
    this.pendingLength = bytes.length - offset;
  }

  hex() {
    const bits = this.length * 8;
    const tail = new Uint8Array(this.pendingLength < 56 ? 64 : 128);
    tail.set(this.pending.subarray(0, this.pendingLength));
    tail[this.pendingLength] = 0x80;
    const view = new DataView(tail.buffer);
    view.setUint32(tail.length - 8, bits >>> 0, true);
    view.setUint32(tail.length - 4, Math.floor(bits / 4294967296), true);
    for (let offset = 0; offset < tail.length; offset += 64) this.block(tail, offset);
    return this.state.map((word) => [0, 8, 16, 24].map((shift) => ((word >>> shift) & 0xff).toString(16).padStart(2, '0')).join('')).join('');
  }
}

async function openFile(job) {
  if (!self.navigator || !navigator.storage || !navigator.storage.getDirectory) {
    throw new DownloadError('UNSUPPORTED', 'Origin private file system is unavailable.');
  }
  const root = await navigator.storage.getDirectory();
  const packages = await root.getDirectoryHandle(PACKAGES_DIRECTORY, { create: true });
  const directory = await packages.getDirectoryHandle(job.directoryName, { create: true });
  const handle = await directory.getFileHandle(job.fileName, { create: true });
  if (typeof handle.createSyncAccessHandle !== 'function') {
    throw new DownloadError('UNSUPPORTED', 'Synchronous file access is unavailable.');
  }
  try {
    return await handle.createSyncAccessHandle();
  } catch (cause) {
    if (cause && cause.name === 'NoModificationAllowedError') {
      throw new DownloadError('BUSY', 'The file is open in another tab.');
    }
    throw cause;
  }
}

/** Length of the leading run of chunks on disk that match their digests; truncates the rest. */
async function verifiedPrefix(access, job) {
  const size = access.getSize();
  if (size > job.sizeBytes) {
    access.truncate(0);
    return 0;
  }
  const buffer = new Uint8Array(Math.min(job.chunkSizeBytes, job.sizeBytes));
  let offset = 0;
  for (let index = 0; index < job.orderedChunkDigests.length; index += 1) {
    const end = Math.min(job.sizeBytes, offset + job.chunkSizeBytes);
    if (end > size) break;
    const view = buffer.subarray(0, end - offset);
    if (access.read(view, { at: offset }) !== view.length
      || await sha256Hex(view) !== job.orderedChunkDigests[index]) break;
    offset = end;
  }
  if (offset !== size) access.truncate(offset);
  return offset;
}

async function checkResponse(response, offset, job) {
  const status = response.status;
  if (status >= 500 || status === 416) {
    throw new DownloadError('NETWORK', `Storage answered HTTP ${status}.`, status);
  }
  if (status === 429) throw new DownloadError('RATE_LIMITED', 'Storage is throttling downloads.', status);
  if (status !== 200 && status !== 206) {
    // Drive reports rate limits and "download quota exceeded" as 403 with a JSON reason.
    const detail = status === 403 ? await response.text().catch(() => '') : '';
    // Google also answers 403 with an HTML "automated queries" page when it throttles an IP.
    if (/rateLimit|quotaExceeded|downloadQuota|automated queries|unusual traffic/i.test(detail)) {
      throw new DownloadError('RATE_LIMITED', 'Storage is throttling downloads.', status);
    }
    throw new DownloadError('RESPONSE_INVALID', `Storage answered HTTP ${status}.`, status);
  }
  const type = baseType(response.headers.get('content-type'));
  if (type !== baseType(job.mimeType) && type !== 'application/octet-stream') {
    // Drive answers a private file with 200 and an HTML sign-in page.
    throw new DownloadError('RESPONSE_INVALID', `Storage returned ${type || 'no content type'} instead of video.`, status);
  }
  // 200 means the range was ignored: the body is the whole file.
  const start = status === 200 ? 0 : offset;
  const length = response.headers.get('content-length');
  if (length !== null && Number(length) !== job.sizeBytes - start) {
    throw new DownloadError('RESPONSE_INVALID', 'Stored file size differs from the package manifest.', status);
  }
  if (!response.body) throw new DownloadError('RESPONSE_INVALID', 'Storage returned no body.', status);
  return start;
}

async function fetchFrom(job, offset, signal) {
  try {
    return await fetch(job.url, {
      headers: offset > 0 ? { Range: `bytes=${offset}-` } : {},
      cache: 'no-store',
      signal,
    });
  } catch (cause) {
    if (signal.aborted) throw new DownloadError('ABORTED', 'Download stopped.');
    throw new DownloadError('NETWORK', cause && cause.message ? cause.message : String(cause));
  }
}

async function readNext(reader, signal) {
  try {
    return await reader.read();
  } catch (cause) {
    if (signal.aborted) throw new DownloadError('ABORTED', 'Download stopped.');
    throw new DownloadError('NETWORK', cause && cause.message ? cause.message : String(cause));
  }
}

const HASH_READ_BYTES = 4_194_304;

/** Whole-file MD5 mode: re-hash stored bytes, append the rest, compare the final digest. */
async function downloadMd5(access, job, signal, post) {
  let size = access.getSize();
  if (size > job.sizeBytes) {
    access.truncate(0);
    size = 0;
  }
  let md5 = new Md5();
  const buffer = new Uint8Array(Math.min(HASH_READ_BYTES, Math.max(1, size)));
  for (let at = 0; at < size; at += buffer.length) {
    const view = buffer.subarray(0, Math.min(buffer.length, size - at));
    const read = access.read(view, { at });
    md5.update(view.subarray(0, read));
    if (read !== view.length) {
      access.truncate(at + read);
      size = at + read;
      break;
    }
  }
  let offset = size;
  post({ type: 'progress', bytes: offset });
  if (offset < job.sizeBytes) {
    const response = await fetchFrom(job, offset, signal);
    const start = await checkResponse(response, offset, job);
    if (start !== offset) {
      access.truncate(start);
      offset = start;
      md5 = new Md5();
    }
    const reader = response.body.getReader();
    let lastPost = 0;
    try {
      for (;;) {
        const result = await readNext(reader, signal);
        if (result.done) break;
        const data = result.value;
        if (offset + data.length > job.sizeBytes) {
          await reader.cancel().catch(() => undefined);
          throw new DownloadError('RESPONSE_INVALID', 'Storage sent more bytes than the package manifest declares.');
        }
        access.write(data, { at: offset });
        md5.update(data);
        offset += data.length;
        const now = Date.now();
        if (now - lastPost >= PROGRESS_INTERVAL_MS) {
          lastPost = now;
          post({ type: 'progress', bytes: offset });
        }
      }
    } finally {
      // Bytes already written stay on disk: the next attempt re-hashes and continues after them.
      access.flush();
    }
    if (offset !== job.sizeBytes) throw new DownloadError('NETWORK', 'The download ended early.');
  }
  if (md5.hex() !== String(job.integrity.md5).toLowerCase()) {
    access.truncate(0);
    access.flush();
    throw new DownloadError('INTEGRITY', 'The file does not match its MD5.');
  }
  access.flush();
  post({ type: 'progress', bytes: job.sizeBytes });
}

async function download(job, signal, post) {
  const integrity = job.integrity || {};
  if (integrity.algorithm === 'md5') {
    const handle = await openFile(job);
    try {
      return await downloadMd5(handle, job, signal, post);
    } finally {
      handle.close();
    }
  }
  if (integrity.algorithm === 'sha256-chunks-v1') {
    job = Object.assign({}, job, {
      chunkSizeBytes: integrity.chunkSizeBytes,
      orderedChunkDigests: integrity.orderedChunkDigests,
    });
  }
  const access = await openFile(job);
  let chunkStart = 0;
  try {
    let offset = await verifiedPrefix(access, job);
    post({ type: 'progress', bytes: offset });
    if (offset === job.sizeBytes) {
      access.flush();
      return;
    }
    const response = await fetchFrom(job, offset, signal);
    const start = await checkResponse(response, offset, job);
    if (start !== offset) {
      access.truncate(start);
      offset = start;
    }
    chunkStart = offset;
    let chunkIndex = offset / job.chunkSizeBytes;
    const buffer = new Uint8Array(Math.min(job.chunkSizeBytes, job.sizeBytes));
    let filled = 0;
    let lastPost = 0;
    const reader = response.body.getReader();
    for (;;) {
      const result = await readNext(reader, signal);
      if (result.done) break;
      let data = result.value;
      while (data.length) {
        const chunkEnd = Math.min(job.sizeBytes, chunkStart + job.chunkSizeBytes);
        const room = chunkEnd - chunkStart - filled;
        if (room <= 0) {
          await reader.cancel().catch(() => undefined);
          throw new DownloadError('RESPONSE_INVALID', 'Storage sent more bytes than the package manifest declares.');
        }
        const piece = data.subarray(0, room);
        buffer.set(piece, filled);
        access.write(piece, { at: chunkStart + filled });
        filled += piece.length;
        data = data.subarray(piece.length);
        if (chunkStart + filled === chunkEnd) {
          if (await sha256Hex(buffer.subarray(0, filled)) !== job.orderedChunkDigests[chunkIndex]) {
            await reader.cancel().catch(() => undefined);
            filled = 0;
            throw new DownloadError('INTEGRITY', `Chunk ${chunkIndex} does not match its digest.`);
          }
          chunkStart = chunkEnd;
          chunkIndex += 1;
          filled = 0;
        }
      }
      const now = Date.now();
      if (now - lastPost >= PROGRESS_INTERVAL_MS) {
        lastPost = now;
        post({ type: 'progress', bytes: chunkStart + filled });
      }
    }
    if (chunkStart !== job.sizeBytes) {
      throw new DownloadError('NETWORK', 'The download ended early.');
    }
    access.flush();
    post({ type: 'progress', bytes: job.sizeBytes });
  } catch (cause) {
    // Keep only verified chunks, so the next attempt resumes from a known-good boundary.
    try {
      if (chunkStart < access.getSize()) access.truncate(chunkStart);
      access.flush();
    } catch {
      // The handle may already be unusable; the next attempt re-verifies from disk anyway.
    }
    throw cause;
  } finally {
    access.close();
  }
}

function errorCode(cause) {
  if (cause && cause.code) return cause.code;
  if (cause && cause.name === 'QuotaExceededError') return 'QUOTA';
  return 'UNKNOWN';
}

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type === 'abort') {
    const controller = controllers.get(message.id);
    if (controller) controller.abort();
    return;
  }
  if (message.type !== 'download') return;
  const controller = new AbortController();
  controllers.set(message.id, controller);
  const post = (payload) => self.postMessage(Object.assign({ id: message.id }, payload));
  download(message.job, controller.signal, post).then(
    () => post({ type: 'done' }),
    (cause) => post({
      type: 'error',
      code: errorCode(cause),
      message: cause && cause.message ? cause.message : String(cause),
      status: cause && cause.status,
    }),
  ).finally(() => controllers.delete(message.id));
};
