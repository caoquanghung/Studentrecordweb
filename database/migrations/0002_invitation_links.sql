-- Shareable invitation links (BR-2.6–2.10; supersedes the email-only part of owner decision C-01).
--
-- Additive and backward compatible: code deployed before this migration keeps working, because
-- the new invitation columns have defaults and nothing existing is altered.
--
-- Rollback (only if the feature is abandoned; revoking every link disables it without SQL):
--   DROP FUNCTION IF EXISTS redeem_invitation_link(TEXT, TEXT);
--   ALTER TABLE invitations DROP COLUMN IF EXISTS link_id, DROP COLUMN IF EXISTS source;
--   DROP TABLE IF EXISTS invitation_links;

CREATE TABLE invitation_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- SHA-256 of the token; the token itself is shown once and never stored.
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    label TEXT NOT NULL DEFAULT '' CHECK (char_length(label) <= 120),
    created_by VARCHAR(128) REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ,
    max_uses INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
    use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
    revoked_at TIMESTAMPTZ
);

ALTER TABLE invitations
    ADD COLUMN source TEXT NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'link')),
    ADD COLUMN link_id UUID REFERENCES invitation_links(id);

CREATE INDEX invitations_link_idx ON invitations(link_id) WHERE link_id IS NOT NULL;

-- Grants study access to a verified email through a link. The link row is locked, so
-- concurrent redemptions cannot exceed max_uses. An email that already has an invitation
-- (from an admin or an earlier link) gets it back unchanged and consumes no use, so
-- reopening a link is idempotent even after it expires. Mirrors
-- src/lib/study/invitation-links.ts (invitationLinkRejection).
CREATE OR REPLACE FUNCTION redeem_invitation_link(
    p_token_hash TEXT,
    p_normalized_email TEXT
) RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    v_link invitation_links%ROWTYPE;
    v_invitation invitations%ROWTYPE;
    v_now TIMESTAMPTZ;
BEGIN
    SELECT * INTO v_link FROM invitation_links WHERE token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'INVITATION_LINK_INVALID'); END IF;

    SELECT * INTO v_invitation FROM invitations WHERE normalized_email = p_normalized_email FOR UPDATE;
    IF FOUND THEN
      RETURN jsonb_build_object('invitation', to_jsonb(v_invitation), 'existing', TRUE);
    END IF;

    v_now := clock_timestamp();
    IF v_link.revoked_at IS NOT NULL THEN RETURN jsonb_build_object('error', 'INVITATION_LINK_REVOKED'); END IF;
    IF v_link.expires_at IS NOT NULL AND v_link.expires_at <= v_now THEN
      RETURN jsonb_build_object('error', 'INVITATION_LINK_EXPIRED');
    END IF;
    IF v_link.max_uses IS NOT NULL AND v_link.use_count >= v_link.max_uses THEN
      RETURN jsonb_build_object('error', 'INVITATION_LINK_EXHAUSTED');
    END IF;

    -- 'pending' so the existing bootstrap accepts it and creates the participant (pID).
    INSERT INTO invitations (email, normalized_email, status, delivery_status, source, link_id)
      VALUES (p_normalized_email, p_normalized_email, 'pending', 'link', 'link', v_link.id)
      RETURNING * INTO v_invitation;
    UPDATE invitation_links SET use_count = use_count + 1 WHERE id = v_link.id;
    RETURN jsonb_build_object('invitation', to_jsonb(v_invitation), 'existing', FALSE);
END;
$$;
