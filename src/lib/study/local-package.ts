'use client';

/**
 * Local package: the assigned videos downloaded once into browser storage (OPFS) and played
 * from there (media package contract v2 §D, BR-6.3–6.5). Downloads run in
 * public/workers/package-download.js, which writes through sync access handles, verifies
 * chunk digests as it goes and resumes interrupted files from the last verified chunk.
 */

import { del, get, set } from 'idb-keyval';
import type { StudyPackageDescriptor, StudyPackageVideo } from '@/types/study';

const INDEX_KEY = 'studentweb-local-package';
/** Index of the retired ZIP flow; removed on sight. */
const LEGACY_INDEX_KEY = 'studentweb-prepared-package';
const PACKAGES_DIRECTORY = 'studentweb-packages';
const WORKER_URL = '/workers/package-download.js';
const MAX_PACKAGE_BYTES = (() => {
  const configured = Number(process.env.NEXT_PUBLIC_STUDY_MAX_LOCAL_PACKAGE_BYTES ?? 4_294_967_296);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 4_294_967_296;
})();
const SUPPORTED_MIME_TYPES = new Set(['video/mp4', 'video/webm']);
/** Automatic resumes per video after network errors (the participant can also press resume). */
const MAX_NETWORK_RETRIES = 5;
/** A chunk that fails its digest is refetched once before the download stops. */
const MAX_INTEGRITY_RETRIES = 1;

interface LocalPackageIndex {
  schemaVersion: 2;
  key: string;
  packageId: string;
  directoryName: string;
  totalBytes: number;
  videos: Array<{
    videoId: string;
    sequence: number;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    durationSeconds: number;
  }>;
  /** Set once every file is downloaded, verified and decodable. */
  completedAt: string | null;
}

interface PreparedPackage {
  key: string;
  packageId: string;
  urls: Map<string, string>;
  storedBytes: number;
}

export interface LocalPackageEvidence {
  packageId: string;
  videoCount: number;
  storedBytes: number;
}

export interface LocalPackageProgress {
  /** Verified bytes across the whole package. */
  bytes: number;
  totalBytes: number;
  /** 1-based index of the video being downloaded. */
  videoNumber: number;
  videoCount: number;
}

type WorkerReply =
  | { id: number; type: 'progress'; bytes: number }
  | { id: number; type: 'done' }
  | { id: number; type: 'error'; code: string; message: string; status?: number };

class PackageDownloadError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

let prepared: PreparedPackage | null = null;

export function packageKey(participantId: string, combinationId: string, contentVersion: number) {
  return `${participantId}:${combinationId}:v${contentVersion}`;
}

async function directoryNameFor(key: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return `p-${Array.from(new Uint8Array(digest).slice(0, 16), (value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function baseMimeType(mimeType: string) {
  return mimeType.split(';')[0].trim().toLowerCase();
}

function fileNameFor(video: StudyPackageVideo) {
  const extension = baseMimeType(video.mimeType) === 'video/webm' ? 'webm' : 'mp4';
  return `${video.sequence}-${video.videoId.replace(/[^A-Za-z0-9-]/g, '_')}.${extension}`;
}

function megabytes(bytes: number) {
  return `${(bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0)} MB`;
}

async function packagesDirectory() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(PACKAGES_DIRECTORY, { create: true });
}

/** Deletes every package directory except `keep` (other participants, versions, or the old ZIP flow). */
async function removeOtherDirectories(keep: string | null) {
  const packages = await packagesDirectory();
  const names: string[] = [];
  for await (const name of (packages as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
  await Promise.all(names.filter((name) => name !== keep)
    .map((name) => packages.removeEntry(name, { recursive: true }).catch(() => undefined)));
}

async function readIndex() {
  await del(LEGACY_INDEX_KEY).catch(() => undefined);
  const index = await get<LocalPackageIndex>(INDEX_KEY).catch(() => undefined);
  return index?.schemaVersion === 2 ? index : null;
}

/** True when this browser can download a local package (OPFS + workers; sync handles are checked in the worker). */
export function supportsLocalPackage() {
  return typeof window !== 'undefined' && typeof Worker !== 'undefined'
    && Boolean(navigator.storage?.getDirectory);
}

function validateDescriptor(descriptor: StudyPackageDescriptor) {
  if (descriptor.schemaVersion !== 2 || !descriptor.videos.length) {
    throw new Error('Thông tin gói video không hợp lệ. Hãy tải lại trang.');
  }
  descriptor.videos.forEach((video, index) => {
    if (index > 0 && video.sequence <= descriptor.videos[index - 1].sequence) {
      throw new Error('Thứ tự video trong gói không hợp lệ.');
    }
    if (!SUPPORTED_MIME_TYPES.has(baseMimeType(video.mimeType))) {
      throw new Error(`Định dạng ${video.mimeType} chưa được hỗ trợ.`);
    }
    if (video.mimeType.includes('codecs') && typeof MediaSource !== 'undefined'
      && !MediaSource.isTypeSupported(video.mimeType) && !document.createElement('video').canPlayType(video.mimeType)) {
      throw new Error(`Trình duyệt này không phát được định dạng ${video.mimeType}.`);
    }
  });
  if (descriptor.totalBytes > MAX_PACKAGE_BYTES) {
    throw new Error(`Gói video (${megabytes(descriptor.totalBytes)}) vượt giới hạn lưu trữ cục bộ đã cấu hình.`);
  }
}

async function storedFileSize(directoryName: string, fileName: string) {
  try {
    const packages = await packagesDirectory();
    const directory = await packages.getDirectoryHandle(directoryName);
    return (await (await directory.getFileHandle(fileName)).getFile()).size;
  } catch {
    return 0;
  }
}

/**
 * Bytes of this package already in browser storage (not yet re-verified), so the UI can offer
 * to resume. Returns 0 for another participant's or version's package.
 */
export async function storedPackageBytes(descriptor: StudyPackageDescriptor) {
  if (!supportsLocalPackage()) return 0;
  const directoryName = await directoryNameFor(packageKey(descriptor.participantId, descriptor.combinationId, descriptor.contentVersion));
  let total = 0;
  for (const video of descriptor.videos) {
    total += Math.min(video.sizeBytes, await storedFileSize(directoryName, fileNameFor(video)));
  }
  return total;
}

function errorMessage(code: string, status: number | undefined, video: StudyPackageVideo) {
  switch (code) {
    case 'NETWORK':
      return `Mất kết nối khi tải "${video.title}". Phần đã tải được giữ lại; hãy bấm Tiếp tục tải.`;
    case 'RATE_LIMITED':
      return `Kho video đang giới hạn lượt tải "${video.title}". Phần đã tải được giữ lại; hãy đợi vài phút rồi bấm Tiếp tục tải, hoặc dùng streaming.`;
    case 'INTEGRITY':
      return `Dữ liệu "${video.title}" bị lỗi khi tải. Hãy bấm Tiếp tục tải; nếu vẫn lỗi, hãy dùng streaming.`;
    case 'RESPONSE_INVALID':
      return status === 403 || status === 404
        ? `Không truy cập được video "${video.title}" trên kho lưu trữ. Vui lòng báo nhóm nghiên cứu.`
        : `Kho lưu trữ trả về dữ liệu không phải video cho "${video.title}". Vui lòng báo nhóm nghiên cứu.`;
    case 'QUOTA':
      return 'Thiết bị không còn đủ dung lượng cho trình duyệt. Hãy giải phóng ổ đĩa rồi bấm Tiếp tục tải.';
    case 'BUSY':
      return 'Video đang được tải ở một tab khác. Hãy đóng tab đó rồi thử lại.';
    case 'UNSUPPORTED':
      return 'Trình duyệt này không hỗ trợ lưu video. Hãy cập nhật Chrome, Edge, Firefox hoặc Safari, hoặc dùng streaming.';
    case 'ABORTED':
      return 'Đã dừng tải. Phần đã tải được giữ lại; bấm Tiếp tục tải khi sẵn sàng.';
    default:
      return `Không thể tải "${video.title}". Hãy bấm Tiếp tục tải.`;
  }
}

/** Runs one download in the worker; resolves when the file is complete and verified. */
function runJob(
  worker: Worker,
  id: number,
  job: Record<string, unknown>,
  signal: AbortSignal | undefined,
  onBytes: (bytes: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => worker.postMessage({ type: 'abort', id });
    const cleanup = () => {
      worker.removeEventListener('message', listener);
      worker.removeEventListener('error', crash);
      signal?.removeEventListener('abort', abort);
    };
    const listener = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data;
      if (reply.id !== id) return;
      if (reply.type === 'progress') { onBytes(reply.bytes); return; }
      cleanup();
      if (reply.type === 'done') resolve();
      else reject(Object.assign(new PackageDownloadError(reply.code, reply.message), { status: reply.status }));
    };
    const crash = () => { cleanup(); reject(new PackageDownloadError('UNSUPPORTED', 'Download worker failed.')); };
    worker.addEventListener('message', listener);
    worker.addEventListener('error', crash);
    signal?.addEventListener('abort', abort, { once: true });
    worker.postMessage({ type: 'download', id, job });
  });
}

function wait(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(resolve, milliseconds);
    signal?.addEventListener('abort', () => {
      window.clearTimeout(timer);
      reject(new PackageDownloadError('ABORTED', 'Download stopped.'));
    }, { once: true });
  });
}

/** Checks that a stored file decodes and has the expected duration, within max(2 s, 2 %). */
async function verifyPlayable(url: string, video: StudyPackageVideo) {
  const element = document.createElement('video');
  element.preload = 'metadata';
  element.muted = true;
  await new Promise<void>((resolve, reject) => {
    let timeout = 0;
    const finish = (error?: Error) => {
      window.clearTimeout(timeout);
      element.onloadedmetadata = null;
      element.onerror = null;
      element.removeAttribute('src');
      element.load();
      if (error) reject(error); else resolve();
    };
    timeout = window.setTimeout(() => finish(new Error(`Không thể đọc video "${video.title}" đã tải.`)), 15_000);
    element.onloadedmetadata = () => {
      const tolerance = Math.max(2, video.durationSeconds * 0.02);
      if (!Number.isFinite(element.duration) || Math.abs(element.duration - video.durationSeconds) > tolerance) {
        finish(new Error(`Thời lượng video "${video.title}" không khớp thông tin playlist. Vui lòng báo nhóm nghiên cứu.`));
      } else {
        finish();
      }
    };
    element.onerror = () => finish(new Error(`Trình duyệt không giải mã được video "${video.title}". Hãy dùng streaming hoặc trình duyệt khác.`));
    element.src = url;
    element.load();
  });
}

function revoke(value: PreparedPackage | null) {
  value?.urls.forEach((url) => URL.revokeObjectURL(url));
}

/**
 * Downloads (or resumes) the assigned package into browser storage, verifies it and makes it
 * playable. Resolves with readiness evidence for `POST /api/study/readiness` (source mode `zip`).
 */
export async function prepareLocalPackage(
  descriptor: StudyPackageDescriptor,
  options: { onProgress?: (progress: LocalPackageProgress) => void; signal?: AbortSignal } = {},
): Promise<LocalPackageEvidence> {
  if (!supportsLocalPackage()) throw new Error(errorMessage('UNSUPPORTED', undefined, descriptor.videos[0]));
  validateDescriptor(descriptor);
  const key = packageKey(descriptor.participantId, descriptor.combinationId, descriptor.contentVersion);
  const directoryName = await directoryNameFor(key);
  const existing = await readIndex();
  if (existing && existing.key !== key) await del(INDEX_KEY).catch(() => undefined);
  await removeOtherDirectories(directoryName).catch(() => undefined);

  const alreadyStored = await storedPackageBytes(descriptor);
  const estimate = await navigator.storage.estimate?.().catch(() => null);
  if (estimate?.quota != null && estimate.usage != null
    && estimate.quota - estimate.usage < (descriptor.totalBytes - alreadyStored) * 1.05) {
    throw new Error(`Trình duyệt chỉ còn khoảng ${megabytes(Math.max(0, estimate.quota - estimate.usage))} dung lượng, cần ${megabytes(descriptor.totalBytes - alreadyStored)}. Hãy giải phóng ổ đĩa rồi thử lại.`);
  }
  // Not awaited: Firefox asks the user and settles only after they answer, which would stall the download.
  void navigator.storage.persist?.().catch(() => false);

  const index: LocalPackageIndex = {
    schemaVersion: 2,
    key,
    packageId: descriptor.packageId,
    directoryName,
    totalBytes: descriptor.totalBytes,
    videos: descriptor.videos.map((video) => ({
      videoId: video.videoId, sequence: video.sequence, fileName: fileNameFor(video),
      mimeType: video.mimeType, sizeBytes: video.sizeBytes, durationSeconds: video.durationSeconds,
    })),
    completedAt: null,
  };
  await set(INDEX_KEY, index);

  const worker = new Worker(WORKER_URL);
  let jobId = 0;
  try {
    let before = 0;
    for (let position = 0; position < descriptor.videos.length; position += 1) {
      const video = descriptor.videos[position];
      const report = (bytes: number) => options.onProgress?.({
        bytes: before + bytes, totalBytes: descriptor.totalBytes,
        videoNumber: position + 1, videoCount: descriptor.videos.length,
      });
      let networkRetries = 0;
      let integrityRetries = 0;
      for (;;) {
        try {
          await runJob(worker, ++jobId, {
            directoryName, fileName: fileNameFor(video), url: video.url, mimeType: video.mimeType,
            sizeBytes: video.sizeBytes, chunkSizeBytes: video.integrity.chunkSizeBytes,
            orderedChunkDigests: video.integrity.orderedChunkDigests,
          }, options.signal, report);
          break;
        } catch (cause) {
          const code = cause instanceof PackageDownloadError ? cause.code : 'UNKNOWN';
          const status = (cause as { status?: number }).status;
          if (code === 'NETWORK' && networkRetries < MAX_NETWORK_RETRIES) {
            networkRetries += 1;
            await wait(1_000 * 2 ** (networkRetries - 1), options.signal);
            continue;
          }
          if (code === 'INTEGRITY' && integrityRetries < MAX_INTEGRITY_RETRIES) {
            integrityRetries += 1;
            continue;
          }
          throw new Error(errorMessage(code, status, video));
        }
      }
      before += video.sizeBytes;
    }
  } finally {
    worker.terminate();
  }

  const packages = await packagesDirectory();
  const directory = await packages.getDirectoryHandle(directoryName);
  const urls = new Map<string, string>();
  try {
    for (const video of descriptor.videos) {
      const handle = await directory.getFileHandle(fileNameFor(video));
      const file = await handle.getFile();
      if (file.size !== video.sizeBytes) throw new Error(`Video "${video.title}" lưu chưa đủ dữ liệu. Hãy bấm Tiếp tục tải.`);
      const url = URL.createObjectURL(file.slice(0, file.size, video.mimeType));
      urls.set(video.videoId, url);
      try {
        await verifyPlayable(url, video);
      } catch (cause) {
        // A verified but undecodable file would fail again; drop it so the next try refetches.
        await directory.removeEntry(fileNameFor(video)).catch(() => undefined);
        throw cause;
      }
    }
  } catch (cause) {
    urls.forEach((url) => URL.revokeObjectURL(url));
    throw cause;
  }
  revoke(prepared);
  prepared = { key, packageId: descriptor.packageId, urls, storedBytes: descriptor.totalBytes };
  await set(INDEX_KEY, { ...index, completedAt: new Date().toISOString() }).catch(() => undefined);
  return { packageId: descriptor.packageId, videoCount: urls.size, storedBytes: descriptor.totalBytes };
}

/**
 * Restores a package completed in an earlier page load of this browser, so a reload or an
 * invalid attempt does not force a new download (BR-6.5). Returns whether it is ready.
 */
export async function restorePreparedPackage(participantId: string, combinationId: string, version: number) {
  const key = packageKey(participantId, combinationId, version);
  if (prepared?.key === key) return true;
  if (!supportsLocalPackage()) return false;
  const index = await readIndex();
  if (!index || index.key !== key || !index.completedAt) return false;
  const urls = new Map<string, string>();
  try {
    const packages = await packagesDirectory();
    const directory = await packages.getDirectoryHandle(index.directoryName);
    for (const video of index.videos) {
      const file = await (await directory.getFileHandle(video.fileName)).getFile();
      if (file.size !== video.sizeBytes) throw new Error('Stored package file changed size.');
      urls.set(video.videoId, URL.createObjectURL(file.slice(0, file.size, video.mimeType)));
    }
  } catch {
    urls.forEach((url) => URL.revokeObjectURL(url));
    // Keep the files: the next preparation re-verifies them chunk by chunk and resumes.
    await set(INDEX_KEY, { ...index, completedAt: null }).catch(() => undefined);
    return false;
  }
  revoke(prepared);
  prepared = { key, packageId: index.packageId, urls, storedBytes: index.totalBytes };
  return true;
}

/** Releases the package and deletes every stored package file (after completion, BR-6.5). */
export function clearPreparedPackage() {
  revoke(prepared);
  prepared = null;
  void del(INDEX_KEY).catch(() => undefined);
  if (supportsLocalPackage()) {
    void navigator.storage.getDirectory()
      .then((root) => root.removeEntry(PACKAGES_DIRECTORY, { recursive: true }))
      .catch(() => undefined);
  }
}

export function hasPreparedPackage(participantId: string, combinationId: string, version: number) {
  return prepared?.key === packageKey(participantId, combinationId, version);
}

export function getPreparedVideoUrl(participantId: string, combinationId: string, version: number, videoId: string) {
  if (prepared?.key !== packageKey(participantId, combinationId, version)) return null;
  return prepared.urls.get(videoId) ?? null;
}

/** Readiness evidence for the verified package, so readiness can be renewed without a new download. */
export function preparedPackageEvidence(participantId: string, combinationId: string, version: number): LocalPackageEvidence | null {
  if (!prepared || prepared.key !== packageKey(participantId, combinationId, version)) return null;
  return { packageId: prepared.packageId, videoCount: prepared.urls.size, storedBytes: prepared.storedBytes };
}
