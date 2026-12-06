-- Repeat runs: one participant (email) may do the study several times (owner decision
-- 2026-12-06, revising C-04 / BR-13.4).
--
-- 1. form_responses.run_index = how many runs the participant had completed when the form was
--    saved. Each run has its own pre-study, so the pre-study unique index moves from
--    (participant, kind, version) to (participant, kind, version, run_index). Existing rows get 0,
--    which is correct because nobody could complete more than one run before this change.
-- 2. reserve_study_assignment no longer returns an existing completed assignment, so a participant
--    whose last run completed receives a new assignment. Signature unchanged; the body is the 0003
--    version with only the existing-assignment lookup changed.
--
-- Deployment: the code deployed before this change saves the pre-study with
-- ON CONFLICT (participant_id, form_kind, form_version), which needs the old index. Apply this
-- migration and deploy the matching code back to back; between the two, saving a pre-study fails.
--
-- Rollback (only while no participant has a second pre-study or a second completed run):
--   re-run reserve_study_assignment from 0003_retry_grace.sql;
--   DROP INDEX IF EXISTS form_responses_pre_run_unique;
--   CREATE UNIQUE INDEX form_responses_pre_unique ON form_responses(participant_id, form_kind, form_version)
--     WHERE form_kind = 'pre_study';
--   ALTER TABLE form_responses DROP COLUMN IF EXISTS run_index;

ALTER TABLE form_responses
    ADD COLUMN run_index INTEGER NOT NULL DEFAULT 0 CHECK (run_index >= 0);

DROP INDEX IF EXISTS form_responses_pre_unique;
CREATE UNIQUE INDEX form_responses_pre_run_unique
  ON form_responses(participant_id, form_kind, form_version, run_index)
  WHERE form_kind = 'pre_study';

CREATE OR REPLACE FUNCTION reserve_study_assignment(
    p_participant_id UUID,
    p_combination_id UUID,
    p_combination_version INTEGER,
    p_selector_version TEXT,
    p_selector_metadata JSONB,
    p_duration_seconds INTEGER
) RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    v_now TIMESTAMPTZ;
    v_existing assignments%ROWTYPE;
    v_combination combinations%ROWTYPE;
    v_completed INTEGER;
    v_held INTEGER;
    v_created assignments%ROWTYPE;
    v_policy JSONB;
    v_deadline TIMESTAMPTZ;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_participant_id::text, 0));
    -- 0006: a completed assignment no longer ends participation; only a current one is reused.
    SELECT * INTO v_existing FROM assignments
      WHERE participant_id = p_participant_id
        AND status IN ('reserved', 'active', 'retry_required')
      ORDER BY assigned_at DESC LIMIT 1;

    v_now := clock_timestamp();
    IF v_existing.status = 'active' THEN
      IF EXISTS (SELECT 1 FROM attempts t WHERE t.assignment_id = v_existing.id
        AND t.status IN ('watching', 'post_study', 'completing')
        AND t.lease_expires_at > v_now) THEN
        RETURN jsonb_build_object('assignment', to_jsonb(v_existing), 'existing', TRUE);
      END IF;
      SELECT policy_snapshot INTO v_policy FROM attempts WHERE assignment_id = v_existing.id
        AND status IN ('watching', 'post_study', 'completing')
        ORDER BY attempt_number DESC LIMIT 1;
      DELETE FROM telemetry_events WHERE attempt_id IN (
        SELECT id FROM attempts WHERE assignment_id = v_existing.id
          AND status IN ('watching', 'post_study', 'completing')
      );
      UPDATE attempts SET status = 'invalid', invalidated_at = v_now,
        invalidation_reason = 'connection_timeout', purge_status = 'completed',
        current_video_sequence = 0, last_accepted_sequence = 0
        WHERE assignment_id = v_existing.id
          AND status IN ('watching', 'post_study', 'completing');
      v_deadline := study_retry_deadline(v_existing.reservation_expires_at, v_now,
        v_existing.retry_extensions, v_policy);
      UPDATE assignments SET status = CASE WHEN v_deadline > v_now
          THEN 'retry_required' ELSE 'released' END,
        retry_extensions = retry_extensions + CASE WHEN v_deadline > reservation_expires_at THEN 1 ELSE 0 END,
        reservation_expires_at = v_deadline,
        released_at = CASE WHEN v_deadline <= v_now THEN v_now ELSE released_at END,
        release_reason = CASE WHEN v_deadline <= v_now
          THEN 'attempt_invalid_after_deadline' ELSE release_reason END,
        state_version = state_version + 1
        WHERE id = v_existing.id RETURNING * INTO v_existing;
    END IF;

    SELECT * INTO v_combination FROM combinations WHERE id = p_combination_id FOR UPDATE;
    IF NOT FOUND OR NOT v_combination.enabled OR v_combination.current_version <> p_combination_version THEN
      RETURN jsonb_build_object('error', 'COMBINATION_UNAVAILABLE');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM combination_videos
      WHERE combination_id = p_combination_id AND combination_version = p_combination_version
    ) THEN
      RETURN jsonb_build_object('error', 'COMBINATION_NOT_READY');
    END IF;

    IF v_existing.id IS NOT NULL THEN
      IF v_existing.status = 'active'
         OR v_existing.reservation_expires_at > v_now THEN
        RETURN jsonb_build_object('assignment', to_jsonb(v_existing), 'existing', TRUE);
      END IF;
      UPDATE assignments SET status = 'released', released_at = v_now,
        release_reason = 'reservation_expired', state_version = state_version + 1
        WHERE id = v_existing.id;
    END IF;

    SELECT COUNT(*)::INTEGER INTO v_completed FROM assignments
      WHERE combination_id = p_combination_id AND status = 'completed';
    SELECT COUNT(*)::INTEGER INTO v_held FROM assignments a
      WHERE a.combination_id = p_combination_id
        AND (
          (a.status IN ('reserved', 'retry_required') AND a.reservation_expires_at > v_now)
          OR (a.status = 'active' AND (
            a.reservation_expires_at > v_now OR EXISTS (
              SELECT 1 FROM attempts t WHERE t.assignment_id = a.id
                AND t.status IN ('watching', 'post_study', 'completing')
                AND t.lease_expires_at > v_now
            )
          ))
        );
    IF v_completed + v_held >= v_combination.target_quota THEN
      RETURN jsonb_build_object('error', 'NO_CAPACITY');
    END IF;

    INSERT INTO assignments (
      participant_id, combination_id, combination_version, selector_version,
      selector_metadata, assigned_at, reservation_expires_at
    ) VALUES (
      p_participant_id, p_combination_id, p_combination_version, p_selector_version,
      COALESCE(p_selector_metadata, '{}'::jsonb), v_now,
      v_now + make_interval(secs => p_duration_seconds)
    ) RETURNING * INTO v_created;
    RETURN jsonb_build_object('assignment', to_jsonb(v_created), 'existing', FALSE);
END;
$$;
