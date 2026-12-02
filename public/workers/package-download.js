/*
 * Student Web local package download worker (media package contract v2 §D).
 *
 * Downloads one video into OPFS through a FileSystemSyncAccessHandle (Chrome, Edge,
 * Firefox, Safari), verifying `sha256-chunks-v1` digests as chunks complete. Memory is
 * bounded by one chunk. A download resumes from the last verified chunk: the bytes already
 * on disk are re-hashed first, so stored progress is never trusted.
 *
 * Served as a static file rather than bundled (the app's bundler copies `new URL()` worker
 * sources as raw assets). Keep it self-contained; tests/unit/package-download-worker.test.mjs
 * runs it against an in-memory file system and fake responses.
 *
 * In:  { type: 'download', id, job: { directoryName, fileName, url, mimeType, sizeBytes,
 *        chunkSizeBytes, orderedChunkDigests } }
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

async function download(job, signal, post) {
  const access = await openFile(job);
  let chunkStart = 0;
  try {
    let offset = await verifiedPrefix(access, job);
    post({ type: 'progress', bytes: offset });
    if (offset === job.sizeBytes) {
      access.flush();
      return;
    }
    let response;
    try {
      response = await fetch(job.url, {
        headers: offset > 0 ? { Range: `bytes=${offset}-` } : {},
        cache: 'no-store',
        signal,
      });
    } catch (cause) {
      if (signal.aborted) throw new DownloadError('ABORTED', 'Download stopped.');
      throw new DownloadError('NETWORK', cause && cause.message ? cause.message : String(cause));
    }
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
      let result;
      try {
        result = await reader.read();
      } catch (cause) {
        if (signal.aborted) throw new DownloadError('ABORTED', 'Download stopped.');
        throw new DownloadError('NETWORK', cause && cause.message ? cause.message : String(cause));
      }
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
