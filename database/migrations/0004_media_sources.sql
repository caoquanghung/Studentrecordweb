-- Media sources by provider (media package contract v2, document/media-package-contract.md).
--
-- A video is either a direct URL (`url`, the previous behavior: storage_url holds it) or a
-- Google Drive file (`gdrive`: media_file_id holds the file ID and the server builds the URL
-- with GOOGLE_DRIVE_API_KEY at request time, so no key or URL is stored).
--
-- Expand-only and compatible with the code deployed before it: existing rows become
-- provider `url` and keep storage_url; gdrive rows only appear after the new import script
-- runs, which requires the new code. Safe to apply before deploying.
--
-- Rollback (only while no gdrive rows exist):
--   ALTER TABLE combination_videos DROP CONSTRAINT IF EXISTS combination_videos_media_source_check;
--   ALTER TABLE combination_videos DROP COLUMN IF EXISTS media_file_id;
--   ALTER TABLE combination_videos DROP COLUMN IF EXISTS media_provider;
--   ALTER TABLE combination_videos ALTER COLUMN storage_url SET NOT NULL;

ALTER TABLE combination_videos
    ADD COLUMN media_provider TEXT NOT NULL DEFAULT 'url' CHECK (media_provider IN ('url', 'gdrive')),
    ADD COLUMN media_file_id TEXT,
    ALTER COLUMN storage_url DROP NOT NULL;

ALTER TABLE combination_videos
    ADD CONSTRAINT combination_videos_media_source_check CHECK (
      (media_provider = 'url' AND storage_url IS NOT NULL AND media_file_id IS NULL)
      OR (media_provider = 'gdrive' AND media_file_id ~ '^[A-Za-z0-9_-]{10,200}$')
    );
