// Imports one combination content version from a media manifest
// (document/media-package-contract.md §A–B).
//
//   node --env-file=<env file> scripts/import-media-combination.mjs --manifest <file.json> [--apply]
//
// Environment: DATABASE_URL (required with --apply; used read-only otherwise to report conflicts),
// GOOGLE_DRIVE_API_KEY (or --key-file <path>) for gdrive sources, STUDENTWEB_ORIGIN (default
// https://studentweb-ruddy.vercel.app) sent as Origin/Referer, which the restricted key requires.
//
// Every video is downloaded once and checked: HTTP 200, video content type, CORS for the study
// origin, exact size and MD5 against Drive's metadata, duration. `sha256-chunks-v1` digests
// (8 MiB) are computed on the way. Without --apply nothing is written. New combinations are
// created disabled with quota 0; existing rows are never overwritten.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { neon } from '@neondatabase/serverless';

const CHUNK_SIZE = 8_388_608;
const MAX_VIDEO_BYTES = 4_294_967_296;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const PACKAGE_ID = /^[A-Za-z0-9._-]{1,120}$/;
const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const MIME_TYPES = new Set(['video/mp4', 'video/webm']);

let manifestPath;
let keyFile;
let apply = false;
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (argument === '--apply') apply = true;
  else if (argument === '--manifest') manifestPath = process.argv[++index];
  else if (argument === '--key-file') keyFile = process.argv[++index];
  else throw new Error(`Unknown argument: ${argument}`);
}
if (!manifestPath) throw new Error('Usage: --manifest <file.json> [--key-file <path>] [--apply]');

const origin = (process.env.STUDENTWEB_ORIGIN || 'https://studentweb-ruddy.vercel.app').replace(/\/+$/, '');
const apiKey = keyFile
  ? readFileSync(keyFile.replace(/^~/, homedir()), 'utf8').trim()
  : process.env.GOOGLE_DRIVE_API_KEY?.trim();
const redact = (value) => (apiKey ? String(value).split(apiKey).join('<API_KEY>') : String(value));
const baseType = (value) => String(value ?? '').split(';')[0].trim().toLowerCase();

function fail(message) {
  throw new Error(redact(message));
}

function validateManifest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('The manifest must be a JSON object.');
  if (value.schemaVersion !== 2) fail('schemaVersion must be 2.');
  if (!UUID.test(String(value.combinationId))) fail('combinationId must be a UUID.');
  if (!Number.isSafeInteger(value.contentVersion) || value.contentVersion < 1) fail('contentVersion must be an integer >= 1.');
  if (!PACKAGE_ID.test(String(value.packageId))) fail('packageId must match ^[A-Za-z0-9._-]{1,120}$.');
  if (!Array.isArray(value.videos) || value.videos.length < 1 || value.videos.length > 50) fail('videos must hold 1–50 entries.');
  const videos = [...value.videos].sort((left, right) => left.sequence - right.sequence);
  const ids = new Set();
  videos.forEach((video, index) => {
    const label = `videos[sequence ${video?.sequence}]`;
    if (video?.sequence !== index) fail('Video sequences must run 0…n−1 without gaps.');
    if (!UUID.test(String(video.videoId)) || ids.has(video.videoId)) fail(`${label}: videoId must be a unique UUID.`);
    ids.add(video.videoId);
    if (typeof video.title !== 'string' || !video.title.trim() || video.title.length > 200) fail(`${label}: title is required.`);
    if (!MIME_TYPES.has(baseType(video.mimeType))) fail(`${label}: mimeType must be video/mp4 or video/webm.`);
    if (video.durationSeconds != null && !(Number(video.durationSeconds) > 0)) fail(`${label}: durationSeconds must be positive.`);
    const source = video.source;
    if (source?.provider === 'gdrive') {
      if (!DRIVE_FILE_ID.test(String(source.fileId))) fail(`${label}: source.fileId is not a Drive file ID.`);
      if (!apiKey) fail('gdrive sources need GOOGLE_DRIVE_API_KEY or --key-file.');
    } else if (source?.provider === 'url') {
      let url;
      try { url = new URL(source.url); } catch { fail(`${label}: source.url is not a URL.`); }
      if (url.protocol !== 'https:') fail(`${label}: source.url must use https.`);
      if (video.durationSeconds == null) fail(`${label}: durationSeconds is required for url sources.`);
    } else {
      fail(`${label}: source.provider must be gdrive or url.`);
    }
  });
  return { ...value, videos };
}

async function driveMetadata(fileId) {
  const fields = 'id,name,mimeType,size,md5Checksum,trashed,videoMediaMetadata';
  const response = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=${fields}&supportsAllDrives=true&key=${encodeURIComponent(apiKey)}`,
    { headers: { Referer: `${origin}/` }, signal: AbortSignal.timeout(30_000) },
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok) fail(`Drive metadata for ${fileId}: HTTP ${response.status} ${body?.error?.message ?? ''}`);
  if (body.trashed) fail(`Drive file ${fileId} is in the trash.`);
  return body;
}

/** Records the order of top-level MP4 boxes seen in a stream, to check for faststart (moov before mdat). */
function mp4BoxTracker() {
  const order = [];
  let next = 0;
  let header = Buffer.alloc(0);
  return {
    order,
    /** `data` holds the stream bytes [offset, offset + data.length). */
    push(data, offset) {
      while (order.length < 32 && next !== Infinity) {
        const position = next + header.length;
        if (position >= offset + data.length) return;
        const start = position - offset;
        header = Buffer.concat([header, data.subarray(start, start + 16 - header.length)]);
        if (header.length < 16) return;
        let size = header.readUInt32BE(0);
        if (size === 1) size = Number(header.readBigUInt64BE(8));
        order.push(header.toString('latin1', 4, 8));
        header = Buffer.alloc(0);
        next = size >= 8 ? next + size : Infinity;
      }
    },
  };
}

async function fetchAndHash(url, expected) {
  const response = await fetch(url, {
    headers: { Origin: origin, Referer: `${origin}/` },
    redirect: 'follow',
    signal: AbortSignal.timeout(30 * 60_000),
  });
  const type = baseType(response.headers.get('content-type'));
  if (response.status !== 200 || !response.body) fail(`Download answered HTTP ${response.status}.`);
  if (type !== baseType(expected.mimeType) && type !== 'application/octet-stream') {
    await response.body.cancel();
    fail(`Download returned ${type || 'no content type'}, not ${baseType(expected.mimeType)} (is the file shared as "Anyone with the link"?).`);
  }
  const allowed = response.headers.get('access-control-allow-origin');
  if (allowed !== '*' && allowed !== origin) {
    await response.body.cancel();
    fail(`Storage does not allow the study origin ${origin} (Access-Control-Allow-Origin: ${allowed ?? 'missing'}).`);
  }
  const md5 = createHash('md5');
  const digests = [];
  const boxes = mp4BoxTracker();
  let chunk = createHash('sha256');
  let inChunk = 0;
  let total = 0;
  let lastLog = Date.now();
  for await (const data of response.body) {
    let piece = Buffer.from(data);
    if (baseType(expected.mimeType) === 'video/mp4') boxes.push(piece, total);
    md5.update(piece);
    total += piece.length;
    if (total > MAX_VIDEO_BYTES) fail('The file exceeds 4 GiB.');
    while (piece.length) {
      const take = Math.min(piece.length, CHUNK_SIZE - inChunk);
      chunk.update(piece.subarray(0, take));
      inChunk += take;
      piece = piece.subarray(take);
      if (inChunk === CHUNK_SIZE) {
        digests.push(chunk.digest('hex'));
        chunk = createHash('sha256');
        inChunk = 0;
      }
    }
    if (Date.now() - lastLog > 5_000) {
      lastLog = Date.now();
      process.stderr.write(`  … ${(total / 1_048_576).toFixed(0)} MB\n`);
    }
  }
  if (inChunk) digests.push(chunk.digest('hex'));
  return { sizeBytes: total, md5: md5.digest('hex'), digests, boxes: boxes.order };
}

async function importVideo(video) {
  const source = video.source;
  let url;
  let metadata = null;
  if (source.provider === 'gdrive') {
    metadata = await driveMetadata(source.fileId);
    if (String(metadata.mimeType).startsWith('application/vnd.google-apps')) fail(`Drive file ${source.fileId} is a Google Docs type, not a video.`);
    if (baseType(metadata.mimeType) !== baseType(video.mimeType)) {
      fail(`Drive file ${source.fileId} is ${metadata.mimeType}; the manifest says ${video.mimeType}.`);
    }
    url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(source.fileId)}?alt=media&key=${encodeURIComponent(apiKey)}`;
  } else {
    url = source.url;
  }
  const result = await fetchAndHash(url, video);
  if (metadata) {
    if (Number(metadata.size) !== result.sizeBytes) fail(`Drive reports ${metadata.size} bytes; downloaded ${result.sizeBytes}.`);
    if (metadata.md5Checksum && metadata.md5Checksum !== result.md5) fail('Downloaded bytes do not match Drive md5Checksum.');
  }
  const driveSeconds = Number(metadata?.videoMediaMetadata?.durationMillis) / 1000;
  const declared = video.durationSeconds == null ? null : Number(video.durationSeconds);
  if (declared && driveSeconds > 0 && Math.abs(declared - driveSeconds) > Math.max(2, declared * 0.02)) {
    fail(`durationSeconds ${declared} differs from Drive's ${driveSeconds}.`);
  }
  const durationSeconds = declared ?? (driveSeconds > 0 ? driveSeconds : null);
  if (!durationSeconds) fail('Drive has no duration for this video yet; add durationSeconds to the manifest.');
  const warnings = [];
  const moov = result.boxes.indexOf('moov');
  const mdat = result.boxes.indexOf('mdat');
  if (baseType(video.mimeType) === 'video/mp4' && mdat !== -1 && (moov === -1 || moov > mdat)) {
    warnings.push('not faststart (moov after mdat): streaming needs an extra range request to the end of the file before playback starts; re-mux with `ffmpeg -movflags +faststart` if possible');
  }
  return {
    row: {
      videoId: video.videoId,
      sequence: video.sequence,
      title: video.title.trim(),
      provider: source.provider,
      fileId: source.provider === 'gdrive' ? source.fileId : null,
      storageUrl: source.provider === 'url' ? source.url : null,
      mimeType: video.mimeType,
      durationSeconds,
      sizeBytes: result.sizeBytes,
      md5: result.md5,
      integrity: { algorithm: 'sha256-chunks-v1', chunkSizeBytes: CHUNK_SIZE, orderedChunkDigests: result.digests },
    },
    warnings,
  };
}

const manifest = validateManifest(JSON.parse(readFileSync(resolve(manifestPath), 'utf8')));
const rows = [];
for (const video of manifest.videos) {
  process.stderr.write(`Checking video ${video.sequence} (${video.source.provider})…\n`);
  try {
    const { row, warnings } = await importVideo(video);
    rows.push(row);
    for (const warning of warnings) process.stderr.write(`  warning: ${warning}\n`);
    process.stderr.write(`  ok: ${row.sizeBytes} bytes, ${row.durationSeconds}s, ${row.integrity.orderedChunkDigests.length} chunks\n`);
  } catch (cause) {
    fail(`Video ${video.sequence}: ${cause.message}`);
  }
}

const stored = {
  schemaVersion: 2,
  combinationId: manifest.combinationId,
  contentVersion: manifest.contentVersion,
  packageId: manifest.packageId,
  videos: rows.map((row) => ({
    videoId: row.videoId,
    sequence: row.sequence,
    title: row.title,
    source: row.provider === 'gdrive' ? { provider: 'gdrive', fileId: row.fileId } : { provider: 'url', url: row.storageUrl },
    mimeType: row.mimeType,
    durationSeconds: row.durationSeconds,
    sizeBytes: row.sizeBytes,
    md5: row.md5,
    integrity: row.integrity,
  })),
};
const manifestSha256 = createHash('sha256').update(JSON.stringify(stored)).digest('hex');
const totalDuration = rows.reduce((sum, row) => sum + row.durationSeconds, 0);
const totalBytes = rows.reduce((sum, row) => sum + row.sizeBytes, 0);

let existing = null;
let database = null;
if (process.env.DATABASE_URL) {
  const url = new URL(process.env.DATABASE_URL);
  database = `${url.hostname}${url.pathname}`;
  const sql = neon(process.env.DATABASE_URL);
  const column = await sql`SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'combination_videos' AND column_name = 'media_provider';`;
  if (!column[0]) fail(`Database ${database} lacks migration 0004_media_sources.sql; apply it first.`);
  const found = await sql`SELECT manifest_sha256 FROM combination_versions
    WHERE combination_id = ${manifest.combinationId}::uuid AND version = ${manifest.contentVersion};`;
  existing = found[0] ?? null;
  if (existing && existing.manifest_sha256 !== manifestSha256) {
    fail(`Combination ${manifest.combinationId} version ${manifest.contentVersion} already exists with different content; publish a new contentVersion.`);
  }
  if (apply && !existing) {
    process.stderr.write(`Writing to ${database}…\n`);
    await sql.transaction([
      sql`INSERT INTO combinations (id, title, description, enabled, target_quota, current_version)
        VALUES (${manifest.combinationId}::uuid, ${String(manifest.title ?? manifest.packageId).slice(0, 200)},
          ${String(manifest.description ?? '').slice(0, 2000)}, FALSE, 0, ${manifest.contentVersion})
        ON CONFLICT (id) DO NOTHING;`,
      sql`INSERT INTO combination_versions (combination_id, version, package_id, manifest, manifest_sha256, total_duration_seconds)
        VALUES (${manifest.combinationId}::uuid, ${manifest.contentVersion}, ${manifest.packageId},
          ${JSON.stringify(stored)}::jsonb, ${manifestSha256}, ${totalDuration})
        ON CONFLICT (combination_id, version) DO NOTHING;`,
      sql`INSERT INTO combination_videos (
          combination_id, combination_version, video_id, sequence, title, media_provider, media_file_id,
          storage_url, mime_type, duration_seconds, size_bytes, integrity
        ) SELECT ${manifest.combinationId}::uuid, ${manifest.contentVersion}, e."videoId", e.sequence, e.title,
          e.provider, e."fileId", e."storageUrl", e."mimeType", e."durationSeconds", e."sizeBytes", e.integrity
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS e(
          "videoId" UUID, sequence INTEGER, title TEXT, provider TEXT, "fileId" TEXT, "storageUrl" TEXT,
          "mimeType" TEXT, "durationSeconds" NUMERIC, "sizeBytes" BIGINT, integrity JSONB
        ) ON CONFLICT (combination_id, combination_version, sequence) DO NOTHING;`,
    ]);
    const check = await sql`SELECT cv.manifest_sha256, c.current_version,
        (SELECT COUNT(*)::integer FROM combination_videos v
          WHERE v.combination_id = cv.combination_id AND v.combination_version = cv.version) AS video_count
      FROM combination_versions cv JOIN combinations c ON c.id = cv.combination_id
      WHERE cv.combination_id = ${manifest.combinationId}::uuid AND cv.version = ${manifest.contentVersion};`;
    if (check[0]?.manifest_sha256 !== manifestSha256 || check[0]?.video_count !== rows.length) {
      fail('The stored content version does not match this import.');
    }
    existing = { current_version: check[0].current_version };
  }
} else if (apply) {
  fail('--apply needs DATABASE_URL.');
}

console.log(JSON.stringify({
  applied: apply && Boolean(database),
  database,
  alreadyImported: Boolean(existing) && !apply,
  combinationId: manifest.combinationId,
  contentVersion: manifest.contentVersion,
  packageId: manifest.packageId,
  videoCount: rows.length,
  totalBytes,
  totalDurationSeconds: totalDuration,
  manifestSha256,
  note: 'New combinations start disabled with quota 0. An existing combination keeps its current_version; switching versions is a separate admin decision.',
}, null, 2));
