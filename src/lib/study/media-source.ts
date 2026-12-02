/**
 * Media source resolution (media package contract v2, document/media-package-contract.md §C).
 *
 * The database stores where a video lives (provider + file ID or URL), never a Drive URL with
 * a key; the server builds the browser URL on request. Pure: no imports, so the repository,
 * the import script's checks and unit tests share it.
 */

export type MediaProvider = 'url' | 'gdrive';

export interface MediaSource {
  provider: MediaProvider;
  /** `url` provider: absolute https (or http for local development) URL. */
  url?: string | null;
  /** `gdrive` provider: the Drive file ID. */
  fileId?: string | null;
}

export const DRIVE_FILE_ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;

export function isMediaProvider(value: unknown): value is MediaProvider {
  return value === 'url' || value === 'gdrive';
}

export function isDriveFileId(value: unknown): value is string {
  return typeof value === 'string' && DRIVE_FILE_ID_PATTERN.test(value);
}

/** Drive API download URL. It answers Range requests and sends CORS headers (2026-12-02 spike). */
export function driveMediaUrl(fileId: string, apiKey: string) {
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(apiKey)}`;
}

/**
 * The URL the browser fetches for a video, or null when it cannot be built (unknown provider,
 * malformed source, or a Drive video without a configured API key). Callers fail closed on null.
 */
export function resolveMediaUrl(source: MediaSource, options: { driveApiKey?: string | null }) {
  if (source.provider === 'url') {
    if (typeof source.url !== 'string' || !source.url) return null;
    try {
      const url = new URL(source.url);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
    } catch {
      return null;
    }
  }
  if (source.provider === 'gdrive') {
    if (!isDriveFileId(source.fileId) || !options.driveApiKey) return null;
    return driveMediaUrl(source.fileId, options.driveApiKey);
  }
  return null;
}
