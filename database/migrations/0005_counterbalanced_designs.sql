-- Counterbalanced designs (BR-15.8–15.12; owner decision 2026-12-02 revising C-03).
--
-- An admin picks k videos from the Drive media folder and the expected number of participants M.
-- One design row records that choice; it creates k! combinations, one per ordering of the
-- videos (`design_group` 1…k!, `design_order` such as ["A","C","B"]), each with quota ⌈M / k!⌉.
-- Generated combinations are ordinary combinations: assignment, quota and content versions
-- work as before.
--
-- Expand-only. Code deployed before it never reads these objects, so it is safe to apply first.
-- The code that generates designs and the export require it.
--
-- Rollback (only while no generated combination has assignments):
--   DROP INDEX IF EXISTS combinations_design_group_idx;
--   ALTER TABLE combinations DROP COLUMN IF EXISTS design_order,
--     DROP COLUMN IF EXISTS design_group, DROP COLUMN IF EXISTS design_id;
--   DROP TABLE IF EXISTS counterbalance_designs;

CREATE TABLE counterbalance_designs (
    id UUID PRIMARY KEY,
    title TEXT NOT NULL,
    video_count INTEGER NOT NULL CHECK (video_count BETWEEN 2 AND 5),
    group_count INTEGER NOT NULL CHECK (group_count > 0),
    expected_participants INTEGER NOT NULL CHECK (expected_participants > 0),
    quota_per_group INTEGER NOT NULL CHECK (quota_per_group > 0),
    -- [{ "label": "A", "videoId", "provider", "fileId", "name", "title", "mimeType",
    --    "sizeBytes", "durationSeconds", "md5" }, …] in label order.
    videos JSONB NOT NULL CHECK (jsonb_typeof(videos) = 'array'),
    created_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE combinations
    ADD COLUMN design_id UUID REFERENCES counterbalance_designs(id),
    ADD COLUMN design_group INTEGER CHECK (design_group IS NULL OR design_group > 0),
    ADD COLUMN design_order JSONB CHECK (design_order IS NULL OR jsonb_typeof(design_order) = 'array');

CREATE UNIQUE INDEX combinations_design_group_idx
    ON combinations(design_id, design_group) WHERE design_id IS NOT NULL;
