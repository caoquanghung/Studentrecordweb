-- Admin participant tools (BR-15.13–15.16, owner decision 2026-12-06).
--
-- 1. participants.is_test marks test participants; exports leave them out by default.
-- 2. admin_reset_participant_run: ends the participant's current run. Any live attempt is
--    invalidated with its telemetry purged (as invalidate_study_attempt does), and the current
--    assignment is released, so its quota slot is free at once. Consent, forms (including the
--    current run's pre-study) and completed runs are kept.
-- 3. admin_assign_combination: gives the participant a chosen combination. Refused while an
--    attempt is live; otherwise the current assignment is released and a new one is reserved
--    through reserve_study_assignment (quota enforced, selector_version 'admin-manual-v1').
--    Release and reservation commit together or not at all.
-- 4. admin_extend_reservation: moves an unexpired reservation deadline later.
--
-- Lock order matches the lifecycle functions: participant advisory lock, then combination,
-- assignment and attempt rows. Additive only: code deployed before this migration is unaffected.
--
-- Rollback:
--   DROP FUNCTION IF EXISTS admin_extend_reservation(UUID, INTEGER);
--   DROP FUNCTION IF EXISTS admin_assign_combination(UUID, UUID, INTEGER, TEXT, INTEGER);
--   DROP FUNCTION IF EXISTS admin_reset_participant_run(UUID, TEXT);
--   ALTER TABLE participants DROP COLUMN IF EXISTS is_test;

ALTER TABLE participants ADD COLUMN is_test BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION admin_reset_participant_run(
    p_participant_id UUID,
    p_reason TEXT
) RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    v_assignment assignments%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_invalidated UUID[];
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_participant_id::text, 0));
    SELECT a.* INTO v_assignment FROM assignments a
      JOIN combinations c ON c.id = a.combination_id
      WHERE a.participant_id = p_participant_id
        AND a.status IN ('reserved', 'active', 'retry_required')
      ORDER BY a.assigned_at DESC LIMIT 1
      FOR UPDATE OF c, a;
    IF v_assignment.id IS NULL THEN RETURN jsonb_build_object('error', 'NO_CURRENT_RUN'); END IF;
    PERFORM 1 FROM attempts WHERE assignment_id = v_assignment.id
      AND status IN ('watching', 'post_study', 'completing') FOR UPDATE;
    v_now := clock_timestamp();

    -- Same purge as invalidate_study_attempt (BR-9.1): late events of an invalid attempt are rejected.
    DELETE FROM telemetry_events WHERE attempt_id IN (
      SELECT id FROM attempts WHERE assignment_id = v_assignment.id
        AND status IN ('watching', 'post_study', 'completing'));
    WITH invalidated AS (
      UPDATE attempts SET status = 'invalid', invalidated_at = v_now,
        invalidation_reason = LEFT(COALESCE(p_reason, 'admin_reset'), 80), purge_status = 'completed',
        current_video_sequence = 0, last_accepted_sequence = 0
      WHERE assignment_id = v_assignment.id AND status IN ('watching', 'post_study', 'completing')
      RETURNING id
    ) SELECT COALESCE(array_agg(id), '{}') INTO v_invalidated FROM invalidated;

    UPDATE assignments SET status = 'released', released_at = v_now,
      release_reason = LEFT(COALESCE(p_reason, 'admin_reset'), 80), state_version = state_version + 1
      WHERE id = v_assignment.id;
    RETURN jsonb_build_object('assignmentId', v_assignment.id, 'invalidatedAttemptIds', to_jsonb(v_invalidated));
END;
$$;

CREATE OR REPLACE FUNCTION admin_assign_combination(
    p_participant_id UUID,
    p_combination_id UUID,
    p_combination_version INTEGER,
    p_actor TEXT,
    p_duration_seconds INTEGER
) RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    v_now TIMESTAMPTZ;
    v_result JSONB;
    v_reset JSONB;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_participant_id::text, 0));
    v_now := clock_timestamp();
    IF EXISTS (SELECT 1 FROM attempts t JOIN assignments a ON a.id = t.assignment_id
      WHERE a.participant_id = p_participant_id
        AND t.status IN ('watching', 'post_study', 'completing') AND t.lease_expires_at > v_now) THEN
      RETURN jsonb_build_object('error', 'ATTEMPT_ACTIVE');
    END IF;
    -- The current run's pre-study (form_responses.run_index = completed runs, migration 0006).
    IF NOT EXISTS (SELECT 1 FROM form_responses f JOIN study_config sc ON sc.id = 'default'
      WHERE f.participant_id = p_participant_id AND f.form_kind = 'pre_study'
        AND f.form_version = sc.pre_study_version AND f.status = 'submitted'
        AND f.run_index = (SELECT COUNT(*) FROM assignments
          WHERE participant_id = p_participant_id AND status = 'completed')) THEN
      RETURN jsonb_build_object('error', 'PRE_STUDY_REQUIRED');
    END IF;

    BEGIN
      IF EXISTS (SELECT 1 FROM assignments WHERE participant_id = p_participant_id
        AND status IN ('reserved', 'active', 'retry_required')) THEN
        v_reset := admin_reset_participant_run(p_participant_id, 'admin_reassigned');
      END IF;
      v_result := reserve_study_assignment(p_participant_id, p_combination_id, p_combination_version,
        'admin-manual-v1', jsonb_build_object('assignedBy', p_actor, 'assignedAt', v_now), p_duration_seconds);
      IF v_result ? 'error' THEN
        -- Undo the release as well: the participant keeps the previous assignment.
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = v_result->>'error';
      END IF;
    EXCEPTION WHEN raise_exception THEN
      RETURN jsonb_build_object('error', SQLERRM);
    END;
    RETURN v_result || jsonb_build_object('released', v_reset);
END;
$$;

CREATE OR REPLACE FUNCTION admin_extend_reservation(
    p_participant_id UUID,
    p_seconds INTEGER
) RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    v_assignment assignments%ROWTYPE;
BEGIN
    IF p_seconds IS NULL OR p_seconds <= 0 OR p_seconds > 86400 THEN
      RETURN jsonb_build_object('error', 'INVALID_EXTENSION');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(p_participant_id::text, 0));
    SELECT a.* INTO v_assignment FROM assignments a
      JOIN combinations c ON c.id = a.combination_id
      WHERE a.participant_id = p_participant_id AND a.status IN ('reserved', 'retry_required')
      ORDER BY a.assigned_at DESC LIMIT 1
      FOR UPDATE OF c, a;
    -- Only an unexpired reservation: an expired one no longer holds quota, and extending it would
    -- take a slot back without a capacity check.
    IF v_assignment.id IS NULL OR v_assignment.reservation_expires_at <= clock_timestamp() THEN
      RETURN jsonb_build_object('error', 'NO_RESERVATION');
    END IF;
    UPDATE assignments SET reservation_expires_at = reservation_expires_at + make_interval(secs => p_seconds),
      state_version = state_version + 1
      WHERE id = v_assignment.id RETURNING * INTO v_assignment;
    RETURN jsonb_build_object('assignment', to_jsonb(v_assignment));
END;
$$;
