import 'server-only';

import { StudyError } from '@/lib/study/errors';
import { isDriveFileId } from '@/lib/study/media-source';

/**
 * Google Drive metadata for the admin design generator (BR-15.8–15.9). Server only: it uses
 * the restricted API key from the environment and sends the study origin as Referer, which the
 * key's website restriction requires. Only metadata is read here; videos are never downloaded.
 */

export interface DriveVideo {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  md5: string | null;
  durationSeconds: number | null;
  modifiedTime: string | null;
  /** Ready when Drive reports a supported type, an exact size, an MD5 and a duration. */
  ready: boolean;
  /** Why the video is not ready, for the admin list. */
  issue: 'UNSUPPORTED_TYPE' | 'PROCESSING' | null;
  parents: string[];
}

const FIELDS = 'id,name,mimeType,size,md5Checksum,videoMediaMetadata(durationMillis),modifiedTime,trashed,parents';
const SUPPORTED_TYPES = new Set(['video/mp4', 'video/webm']);

function toDriveVideo(file: Record<string, unknown>): DriveVideo {
  const mimeType = String(file.mimeType ?? '');
  const sizeBytes = file.size == null ? null : Number(file.size);
  const md5 = typeof file.md5Checksum === 'string' ? file.md5Checksum.toLowerCase() : null;
  const metadata = (file.videoMediaMetadata ?? {}) as Record<string, unknown>;
  const durationSeconds = Number(metadata.durationMillis) > 0 ? Number(metadata.durationMillis) / 1000 : null;
  const supported = SUPPORTED_TYPES.has(mimeType.split(';')[0].trim().toLowerCase());
  const complete = Number.isSafeInteger(sizeBytes) && Number(sizeBytes) > 0 && Boolean(md5) && durationSeconds !== null;
  return {
    fileId: String(file.id ?? ''),
    name: String(file.name ?? ''),
    mimeType,
    sizeBytes: Number.isSafeInteger(sizeBytes) ? sizeBytes : null,
    md5,
    durationSeconds,
    modifiedTime: typeof file.modifiedTime === 'string' ? file.modifiedTime : null,
    ready: supported && complete,
    issue: !supported ? 'UNSUPPORTED_TYPE' : complete ? null : 'PROCESSING',
    parents: Array.isArray(file.parents) ? file.parents.map(String) : [],
  };
}

async function driveRequest(path: string, params: Record<string, string>, apiKey: string, origin: string) {
  const query = new URLSearchParams({ ...params, key: apiKey, supportsAllDrives: 'true' });
  let response: Response;
  try {
    response = await fetch(`https://www.googleapis.com/drive/v3/${path}?${query}`, {
      headers: { Referer: `${origin}/` },
      cache: 'no-store',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new StudyError(502, 'DRIVE_UNAVAILABLE', 'Google Drive could not be reached.');
  }
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (response.status === 404) {
    throw new StudyError(404, 'DRIVE_FILE_NOT_FOUND', 'The Drive folder or file was not found or is not shared publicly.');
  }
  if (!response.ok) {
    const message = String((body.error as { message?: string } | undefined)?.message ?? `HTTP ${response.status}`);
    throw new StudyError(502, 'DRIVE_UNAVAILABLE', `Google Drive answered: ${message}`);
  }
  return body;
}

/** Videos directly inside the media folder (not trashed), sorted by name. */
export async function listDriveFolderVideos(folderId: string, apiKey: string, origin: string) {
  if (!isDriveFileId(folderId)) throw new StudyError(503, 'DRIVE_NOT_CONFIGURED', 'GOOGLE_DRIVE_MEDIA_FOLDER_ID is malformed.');
  const videos: DriveVideo[] = [];
  let pageToken = '';
  for (let page = 0; page < 20; page += 1) {
    const body = await driveRequest('files', {
      q: `'${folderId}' in parents and trashed = false and mimeType contains 'video/'`,
      fields: `nextPageToken,files(${FIELDS})`,
      pageSize: '200',
      orderBy: 'name',
      includeItemsFromAllDrives: 'true',
      ...(pageToken ? { pageToken } : {}),
    }, apiKey, origin);
    const files = Array.isArray(body.files) ? body.files as Record<string, unknown>[] : [];
    videos.push(...files.map(toDriveVideo));
    pageToken = typeof body.nextPageToken === 'string' ? body.nextPageToken : '';
    if (!pageToken) break;
  }
  return videos.sort((left, right) => left.name.localeCompare(right.name, 'vi'));
}

export async function driveVideoMetadata(fileId: string, apiKey: string, origin: string) {
  if (!isDriveFileId(fileId)) throw new StudyError(422, 'INVALID_DESIGN', 'A selected file ID is malformed.');
  const body = await driveRequest(`files/${encodeURIComponent(fileId)}`, { fields: FIELDS }, apiKey, origin);
  if (body.trashed === true) throw new StudyError(409, 'DRIVE_VIDEO_NOT_READY', `Drive file ${fileId} is in the trash.`);
  return toDriveVideo(body);
}
