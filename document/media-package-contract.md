# Media package contract (v2)

Status: agreed by the owner on 2026-12-02; counterbalanced generation and MD5 integrity added the same day. This contract is the interface between the media module (which stores the processed lecture videos) and Student Web (which assigns, delivers, and plays them). It replaces the v1 ZIP manifest.

Each item is tagged with its source:
- **[Confirmed]** is an owner decision.
- **[Measured]** comes from the 2026-12-02 Google Drive spike.
- **[Default]** is an engineering choice that can still change.

Overview:

```
media module ──(A) media manifest──▶ import script ──(B) stored rows──▶ PostgreSQL
                                                                         │
browser ◀──(C) GET /api/study/package──── Student Web server ◀───────────┘
   │
   └─(D) videos downloaded once into OPFS (browser storage), played from there
```

## A. Media manifest (media module → Student Web)

The media module delivers one JSON file per combination content version. It contains **no URLs and no secrets**: each video is identified by its storage provider and file ID.

```json
{
  "schemaVersion": 2,
  "combinationId": "6f1c2d3e-4b5a-4c6d-8e7f-001122334455",
  "contentVersion": 1,
  "packageId": "hci-lectures-set-a-v1",
  "title": "Foundations of HCI — set A",
  "description": "Two lectures, about 25 minutes.",
  "videos": [
    {
      "videoId": "0a1b2c3d-1111-4222-8333-444455556666",
      "sequence": 0,
      "title": "Introduction to HCI",
      "source": { "provider": "gdrive", "fileId": "1AbCdEfGhIjKlMnOpQrStUvWxYz012345" },
      "mimeType": "video/mp4",
      "durationSeconds": 612.4
    }
  ]
}
```

| Field | Rule |
| --- | --- |
| `schemaVersion` | Must be `2`. |
| `combinationId` | UUID. It is the same across all content versions of one combination. |
| `contentVersion` | Integer ≥ 1. A published version is **immutable**: any change to videos, order, or files needs a new version. [Confirmed, spec §7.1] |
| `packageId` | `^[A-Za-z0-9._-]{1,120}$`, unique per (combination, version). The browser uses it to recognise a package it already downloaded. |
| `title`, `description` | Optional. Used only when the import creates a new combination. |
| `videos[]` | 1–50 entries. `sequence` runs 0…n−1 with no gaps, and that is the playback order. `videoId` is a UUID, unique within the manifest. |
| `source` | `{ "provider": "gdrive", "fileId": "…" }` (file ID matches `^[A-Za-z0-9_-]{10,200}$`), or `{ "provider": "url", "url": "https://…" }` for non-Drive storage (development and test fixtures). |
| `mimeType` | `video/mp4` or `video/webm`. A `codecs` parameter is allowed, for example `video/mp4; codecs="avc1.640028, mp4a.40.2"`. |
| `durationSeconds` | Optional when Drive has already processed the video (`videoMediaMetadata`). When both are present they must agree within max(2 s, 2 %). It is required for `provider: "url"`. |

The manifest does **not** carry sizes or hashes. The import script reads them from storage itself (section B).

### Storage requirements for each video

These are measured on Google Drive [Measured]:

1. Share the file as **"Anyone with the link" → Viewer**. A private file returns HTTP 200 with an HTML sign-in page instead of the video, and the import rejects it.
2. Upload the file as a plain video. Do not convert it to a Google Docs type.
3. MP4 files should be **faststart** (the `moov` box before `mdat`) so that streaming can start before the whole file has downloaded. [Default recommendation]
4. Keep each file under 4 GiB, and the whole package under `NEXT_PUBLIC_STUDY_MAX_LOCAL_PACKAGE_BYTES` (default 4 GiB). [Default]

## A2. Media folder (counterbalanced designs)

Generated designs (spec §7.1, BR-15.8–15.12) take their videos from **one Drive folder**, configured as `GOOGLE_DRIVE_MEDIA_FOLDER_ID` on the server.

- The folder must be shared as "Anyone with the link → Viewer". Files inside it inherit that sharing.
- Add MP4 or WebM files directly to the folder. Subfolders are not scanned.
- Drive needs a few minutes after an upload to report the duration. The admin list shows such videos as "Drive đang xử lý", and they cannot be picked until then.
- No manifest is needed. The generator reads each video's ID, name, size, MD5 and duration from Drive, and the file name without its extension becomes the video title.
- The same Drive file always gets the same `videoId` (a SHA-256-based UUID of `gdrive:<fileId>`) in every group and every design, so analysis can join on it.

## B. What Student Web stores (import script)

`scripts/import-media-combination.mjs` reads a manifest and validates it. It then **downloads each video once on the server** and computes:

- `sizeBytes`, the exact byte count, compared with Drive's `size`;
- `md5`, compared with Drive's `md5Checksum`, which proves that the bytes are the stored file;
- `integrity`, using `sha256-chunks-v1` with `chunkSizeBytes = 8 MiB`: the SHA-256 of every consecutive 8 MiB chunk. The last chunk may be shorter. [Default]

Drive exposes no SHA-256 for its files [Measured], so Student Web computes the chunk digests itself. Hashing per chunk lets the browser verify a download as it arrives, and resume from the last verified chunk.

Generated designs store `integrity: { "algorithm": "md5", "md5": "<Drive md5Checksum>" }` instead, so generation needs no download (owner decision 2026-12-02). The trade-off: a corrupted file is detected only at the end and is downloaded again in full.

The import makes no change unless you pass `--apply`. With `--apply` it writes:

| Table | Values |
| --- | --- |
| `combinations` | Created disabled, with `target_quota = 0`, if the combination is new. An existing combination is never modified. |
| `combination_versions` | `package_id`, `manifest` (the normalized manifest including sizes and integrity), `manifest_sha256`, `total_duration_seconds`. |
| `combination_videos` | `media_provider` (`gdrive` or `url`), `media_file_id` (Drive) or `storage_url` (url), `mime_type`, `duration_seconds`, `size_bytes`, `integrity`. |

Storage URLs for Drive are **not** stored. The server builds them on request (section C), so rotating the API key needs no re-import. If the same combination and version already exist with different content, the import fails instead of overwriting.

## C. What the browser receives

### Playback URL

For `gdrive`, the server builds the URL below. `GOOGLE_DRIVE_API_KEY` is a server environment variable.

```
https://www.googleapis.com/drive/v3/files/{fileId}?alt=media&key={GOOGLE_DRIVE_API_KEY}
```

What this URL does [Measured]:
- It answers `Range` requests with `206`.
- It sends CORS headers for the page origin.
- It plays and seeks inside `<video>`.
- It works with `fetch`.

The key reaches the browser. That is acceptable only because the key has two restrictions:
- **websites:** the production origin and `http://localhost:*`;
- **APIs:** Google Drive API only.

A request without a referrer, or from another origin, gets `403`. **Never use an unrestricted key.** If any assigned video is on Drive and the key is missing, the server fails closed with `MEDIA_NOT_CONFIGURED`.

Do not use `drive.usercontent.google.com` or `drive.google.com/uc` links. Cross-site browser requests to them get `403`, and files over 100 MB show a virus-scan page [Measured].

### `GET /api/study/package` (participant with an active assignment)

```json
{
  "schemaVersion": 2,
  "participantId": "P-0042",
  "packageId": "hci-lectures-set-a-v1",
  "combinationId": "6f1c2d3e-4b5a-4c6d-8e7f-001122334455",
  "contentVersion": 1,
  "totalBytes": 734003200,
  "videos": [
    {
      "videoId": "0a1b2c3d-1111-4222-8333-444455556666",
      "sequence": 0,
      "title": "Introduction to HCI",
      "url": "https://www.googleapis.com/drive/v3/files/…?alt=media&key=…",
      "mimeType": "video/mp4",
      "durationSeconds": 612.4,
      "sizeBytes": 367001600,
      "integrity": {
        "algorithm": "sha256-chunks-v1",
        "chunkSizeBytes": 8388608,
        "orderedChunkDigests": ["9f86d0…", "…"]
      }
      // or, for generated designs: "integrity": { "algorithm": "md5", "md5": "a2b96fae…" }
    }
  ]
}
```

- Videos are sorted by `sequence`.
- The server returns `409 PACKAGE_UNAVAILABLE` if a video has no `sizeBytes` or no valid integrity (`sha256-chunks-v1` or `md5`). Streaming still works in that case.
- v1 fields (`manifest`, `manifestSha256`, `relativePath`) are gone.

## D. Browser storage (local package)

**Mode name.** The local package is source mode `zip` in the database and API. The name is kept so that existing records and constraints stay valid. Participants see it as "Tải về trình duyệt".

**Download.**
- One dedicated worker (`public/workers/package-download.js`) downloads one video at a time.
- It writes through `FileSystemSyncAccessHandle`, which current Chrome, Edge, Firefox, and Safari support.
- Memory use is bounded by one chunk. A video is never held in memory as a whole.

**Layout in OPFS:**
```
studentweb-packages/
  p-<first 32 hex of SHA-256("participantId:combinationId:v<contentVersion>")>/
    <sequence>-<videoId>.<mp4|webm>
```

**Index in IndexedDB**, key `studentweb-local-package`. Only one package is kept at a time.

```json
{
  "schemaVersion": 2,
  "key": "P-0042:6f1c…:v1",
  "packageId": "hci-lectures-set-a-v1",
  "directoryName": "p-3a7b…",
  "totalBytes": 734003200,
  "videos": [{ "videoId": "…", "sequence": 0, "fileName": "0-….mp4", "mimeType": "video/mp4", "sizeBytes": 367001600, "durationSeconds": 612.4 }],
  "completedAt": "2026-12-02T12:00:00.000Z"
}
```

`completedAt` is `null` until every video has been downloaded, verified, and has passed the decode/duration check.

**Integrity and resume** [Default]:

1. **Before each request**, the worker re-hashes the chunks already on disk and truncates the file to the last chunk that matches. Saved progress is never trusted.
2. **Each request** is `Range: bytes=<verified bytes>-`:
   - A `206` continues the file.
   - A `200` means the server ignored the range, so the file restarts from byte 0.
   - Browsers cannot read `Content-Range` from Drive [Measured], so the worker relies on the status, `Content-Length`, and the manifest `sizeBytes`.
3. **The response is rejected** when its `Content-Type` is not the expected video type (or `application/octet-stream`). This catches Drive's HTML sign-in page.
4. **Each chunk is hashed as it completes.** On a mismatch the file is truncated back to the start of that chunk. Network errors are retried automatically, resuming each time.
   - **`md5` videos:** the worker re-hashes the stored bytes, resumes after them, and compares the whole-file MD5 at the end. On a mismatch it deletes the file and downloads it again once.
5. **After all files**, each file must have exactly `sizeBytes`, decode in a `<video>` element, and report a duration within max(2 s, 2 %).

**Lifetime.**
- The package survives reloads and invalid attempts in the same browser.
- It is deleted after completion.
- Directories of other packages are deleted when a new package starts.
- Downloading never extends the reservation (BR-6.8).

**Readiness evidence** for `POST /api/study/readiness`: `{ "packageId", "videoCount", "storedBytes" }`. The server checks the package ID and video count against the assignment.

## Changing the contract

- Add optional fields freely. Anything that changes meaning (new required fields, other hash algorithms, other providers) bumps `schemaVersion`. Student Web must accept the new version before the media module produces it.
- New storage providers are added in `src/lib/study/media-source.ts` (server-side URL resolution) and the import script. The browser only ever sees `url`.
- **Open risk: Drive throttling.**
  - **Observed** [Measured, 2026-12-02]: after about 50 media requests from one IP in a short time, Google answered `alt=media` with `403` and an HTML "automated queries" page. Metadata requests still worked. Participants who share one network, such as a lab or a campus NAT, could trigger this.
  - **Unverified, third-party reports:** Drive can lock a heavily downloaded file for about 24 hours ("download quota exceeded").
  - **What Student Web does:** the browser reports both cases as `RATE_LIMITED`, keeps the verified part of the download, and suggests streaming.
  - **Before the real study:** load-test with real lectures larger than 100 MB, simulating the expected number of concurrent participants. If throttling appears, switch the provider (for example to Cloudflare R2 or S3). Only sections A and B change. Sections C and D stay the same, because the browser only ever sees a `url`.
