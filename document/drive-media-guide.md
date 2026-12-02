# Guide: Google Drive media and counterbalanced combinations

This guide is for the study owner or admin. It covers how to:

- set up Google Drive as the video source;
- check that the setup works;
- turn the videos into a counterbalanced design.

Background: [media package contract](media-package-contract.md) §A2 and §C, and business rules BR-6.9 and BR-15.8–15.12.

Never paste the API key into chat, commits or tracked files. The repository is public. The IDs below are placeholders.

## 1. One-time setup: the API key

1. Open [Google Cloud Console](https://console.cloud.google.com) and create a project, for example `studentweb-media`.
2. Go to **APIs & Services → Library**, open **Google Drive API**, and click **Enable**.
3. Go to **APIs & Services → Credentials → Create credentials → API key**. Open the new key and set two restrictions:
   - **Application restrictions → Websites:** `https://studentweb-ruddy.vercel.app/*`. For local testing, also add `http://localhost:4173/*`.
   - **API restrictions → Restrict key:** Google Drive API only.
4. Save the key in a local file outside the repository. Type or paste the key at the hidden prompt:
   ```bash
   read -rs KEY && printf %s "$KEY" > ~/.studentweb-drive-key && chmod 600 ~/.studentweb-drive-key && unset KEY
   ```
5. Production: run `vercel env add GOOGLE_DRIVE_API_KEY production --sensitive` and paste the key at the prompt. Then redeploy.

The key reaches participants' browsers. The two restrictions are what make that acceptable. A request without an allowed referrer gets `403`.

## 2. One-time setup: the media folder

1. In Google Drive, create a folder, for example `studentweb-media`.
2. Right-click the folder → **Share** → **General access: Anyone with the link → Viewer**. Files you add later inherit this sharing.
3. Copy the **folder ID**. In the folder's link, it is the part after `/folders/`:
   `https://drive.google.com/drive/folders/`**`1AbCdEfGhIjKlMnOpQrStUvWxYz012345`**
4. Production: run `vercel env add GOOGLE_DRIVE_MEDIA_FOLDER_ID production`, paste the ID, and redeploy. The folder ID is not a secret, but anyone who has it can watch the videos.

## 3. Adding videos

- Upload **MP4** (or WebM) files **directly** into the folder. Subfolders are not scanned.
- The file name, without its extension, becomes the video title that participants see.
- Drive needs a few minutes after an upload to read a video's duration. Until then the admin list shows **"Drive đang xử lý"** and the video cannot be picked.
- Recommended: make MP4 files *faststart*, so streaming can start before the whole file is downloaded:
  ```bash
  ffmpeg -i input.mp4 -c copy -movflags +faststart output.mp4
  ```
- Do not replace or edit a file that a design already uses. Its MD5 would change and participants' downloads would fail verification. Upload a new file and generate a new design instead.

## 4. Check the setup yourself (optional)

These are the same two read-only checks the app relies on. Run them in a terminal and replace the placeholder IDs with your own.

**a) List the folder the way the admin page does.** The response should be HTTP 200 and list each video with `size`, `md5Checksum` and `durationMillis`:
```bash
FOLDER_ID=1AbCdEfGhIjKlMnOpQrStUvWxYz012345
curl -s -G "https://www.googleapis.com/drive/v3/files" \
  --data-urlencode "q='$FOLDER_ID' in parents and trashed = false and mimeType contains 'video/'" \
  --data-urlencode "fields=files(id,name,size,md5Checksum,videoMediaMetadata(durationMillis))" \
  --data-urlencode "key=$(cat ~/.studentweb-drive-key)" \
  -H "Referer: http://localhost:4173/"
```

**b) Download one video the way a participant's browser does, and compare its MD5.** Take `FILE_ID` and `md5Checksum` from the listing above:
```bash
FILE_ID=1AbCdEfGhIjKlMnOpQrStUvWxYz067890
curl -s -o /tmp/drive-check.mp4 -H "Referer: http://localhost:4173/" \
  "https://www.googleapis.com/drive/v3/files/$FILE_ID?alt=media&key=$(cat ~/.studentweb-drive-key)"
file /tmp/drive-check.mp4   # should mention MP4/ISO Media, not HTML
md5 -q /tmp/drive-check.mp4 # should equal md5Checksum from step a
rm /tmp/drive-check.mp4
```

The key appears briefly in the process list while `curl` runs. That is acceptable on your own machine. Do not run these commands on a shared server.

## 5. Generate a counterbalanced design

Prerequisites:
- migrations `0004_media_sources` and `0005_counterbalanced_designs` are applied to the target database;
- `GOOGLE_DRIVE_API_KEY` and `GOOGLE_DRIVE_MEDIA_FOLDER_ID` are set on the target.

Then:
1. Open `/admin/combinations` and click **Tải danh sách video từ Drive**.
2. Tick **k** videos (2–5). The order you tick them gives the labels A, B, C, …
3. Enter **M**, the expected number of participants. The preview shows:
   - **K = k!** groups and the quota per group **⌈M / K⌉**;
   - the viewing time per participant;
   - every ordering (G1: A→B→C, G2: A→C→B, …).

   For equal groups, choose M as a multiple of K:

   | k | K = k! | Balanced M values |
   | --- | --- | --- |
   | 2 | 2 | 2, 4, 6, … |
   | 3 | 6 | 6, 12, 18, … |
   | 4 | 24 | 24, 48, … |
   | 5 | 120 | 120, 240, … |
4. Click **Tạo K combination** and confirm. The K combinations are created **enabled**.
5. Other combinations are **not** changed. If only the new design should receive participants, click **Tạm ngưng** on each older combination.

Generation reads Drive metadata only, so it finishes in seconds. Participants' browsers later verify each downloaded video against Drive's MD5.

## 6. Test locally against a Neon branch (not production)

`.env.local` points at production. To test, create a Neon branch and save its connection string to a local file:
```bash
read -rs URL && printf 'DATABASE_URL=%s\n' "$URL" > ~/.studentweb-test-drive.env && chmod 600 ~/.studentweb-test-drive.env && unset URL
```

Apply migrations to the branch, never to production by accident. `npm run db:migrate` needs `psql` and reads `.env.local`. Point it at the branch explicitly:
```bash
DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' ~/.studentweb-test-drive.env)" node scripts/db-migrate.mjs status
DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' ~/.studentweb-test-drive.env)" node scripts/db-migrate.mjs migrate
```

Run the app on port 4173, the port allowed by the key:
```bash
export DATABASE_URL="$(sed -n 's/^DATABASE_URL=//p' ~/.studentweb-test-drive.env)"
export GOOGLE_DRIVE_API_KEY="$(cat ~/.studentweb-drive-key)"
export GOOGLE_DRIVE_MEDIA_FOLDER_ID=1AbCdEfGhIjKlMnOpQrStUvWxYz012345
export STUDY_ASSIGNMENT_MODE=configured
npm run dev -- --port 4173
```

## 7. Troubleshooting

| What you see | Cause | Fix |
| --- | --- | --- |
| "Chưa cấu hình Google Drive…" (`DRIVE_NOT_CONFIGURED`) | `GOOGLE_DRIVE_API_KEY` or `GOOGLE_DRIVE_MEDIA_FOLDER_ID` is missing on the server | Set both, then restart (local) or redeploy (Vercel) |
| "Không tìm thấy thư mục hoặc video trên Drive" (`DRIVE_FILE_NOT_FOUND`) | Wrong folder ID, or the folder is not shared | Check the ID and set **Anyone with the link → Viewer** |
| "Không đọc được Google Drive" (`DRIVE_UNAVAILABLE`); check 4a says `Requests from referer … are blocked` | The key does not allow this origin, or the Drive API is not enabled | Add the origin (for example `http://localhost:4173/*`) to the key's website restrictions; enable the Drive API |
| A video stays "Drive đang xử lý" | Drive has not read the duration yet, or the file is not a real video | Wait a few minutes; re-export the file as MP4 if it never becomes ready |
| "Định dạng chưa hỗ trợ" | The file is not MP4 or WebM | Convert it to MP4 (H.264/AAC) |
| Check 4b returns HTML; participants see "trả về dữ liệu không phải video" | The file is private | Share the folder (or the file) as **Anyone with the link** |
| Participants see "Kho video đang giới hạn lượt tải" | Google is throttling downloads (`403` "automated queries" or "download quota exceeded") | Wait, or let participants use streaming; load-test before the real study (contract, "Open risk") |
| Admin cannot enable a combination: `MEDIA_NOT_CONFIGURED` | The server has no `GOOGLE_DRIVE_API_KEY` | Set the key and redeploy |

## 8. Alternative: import with a manifest

Use this for a playlist that is not a counterbalanced design, for example a fixed order you choose by hand. Write a manifest (contract §A) and run [import-media-combination.mjs](../scripts/import-media-combination.mjs). Commands are in [note/config.md](../note/config.md) §4. That path downloads every video once and stores SHA-256 chunk digests.
