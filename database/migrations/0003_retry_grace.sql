-- Retry grace after an invalid attempt (BR-9.4, BR-9.6; owner decision 2026-12-02 revising C-12).
--
-- On invalidation the reservation deadline becomes
--   GREATEST(old, LEAST(old + retryGraceSeconds, now + reservationDurationSeconds))
-- at most retryGraceLimit times per assignment (counted in assignments.retry_extensions).
-- The values come from the invalidated attempt's policy_snapshot, so attempts started by code
-- deployed before this change (no such keys) keep the original deadline: the migration is safe
-- to apply before deploying the new code. Signatures are unchanged.
--
-- The three functions below are copies of 0001_initial_study.sql with only the retry decision
-- changed. Rollback: re-run those three function bodies from 0001, then
--   DROP FUNCTION IF EXISTS study_retry_deadline(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, JSONB);
--   ALTER TABLE assignments DROP COLUMN IF EXISTS retry_extensions;

ALTER TABLE assignments
    ADD COLUMN retry_extensions INTEGER NOT NULL DEFAULT 0 CHECK (retry_extensions >= 0);

-- Mirrors retryDeadline() in src/lib/study/reservation-policy.ts; keep both in sync.
CREATE OR REPLACE FUNCTION study_retry_deadline(
    p_deadline TIMESTAMPTZ,
    p_now TIMESTAMPTZ,
    p_extensions_used INTEGER,
    p_policy JSONB
) RETURNS TIMESTAMPTZ LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN COALESCE(NULLIF(p_policy->>'retryGraceSeconds', '')::INTEGER, 0) <= 0
      OR p_extensions_used >= COALESCE(NULLIF(p_policy->>'retryGraceLimit', '')::INTEGER, 0)
    THEN p_deadline
    ELSE GREATEST(p_deadline, LEAST(
      p_deadline + make_interval(secs => (p_policy->>'retryGraceSeconds')::INTEGER),
      p_now + make_interval(secs => COALESCE(NULLIF(p_policy->>'reservationDurationSeconds', '')::INTEGER, 1800))
    ))
  END;
$$;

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
    SELECT * INTO v_existing FROM assignments
      WHERE participant_id = p_participant_id
        AND status IN ('reserved', 'active', 'retry_required', 'completed')
      ORDER BY assigned_at DESC LIMIT 1;

    IF v_existing.status = 'completed' THEN
      RETURN jsonb_build_object('assignment', to_jsonb(v_existing), 'existing', TRUE);
    END IF;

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

CREATE OR REPLACE FUNCTION start_study_attempt(
    p_participant_id UUID,
    p_assignment_id UUID,
    p_source_mode TEXT,
    p_timeout_seconds INTEGER,
    p_policy_snapshot JSONB
) RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    v_assignment assignments%ROWTYPE;
    v_attempt attempts%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_number INTEGER;
    v_consent_version TEXT;
    v_pre_version TEXT;
    v_policy JSONB;
    v_deadline TIMESTAMPTZ;
    v_timed_out INTEGER;
BEGIN
    SELECT a.* INTO v_assignment FROM assignments a
      JOIN combinations c ON c.id = a.combination_id
      WHERE a.id = p_assignment_id AND a.participant_id = p_participant_id
      FOR UPDATE OF c, a;
    v_now := clock_timestamp();
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'ASSIGNMENT_NOT_FOUND'); END IF;
    IF v_assignment.status = 'completed' THEN RETURN jsonb_build_object('error', 'ALREADY_COMPLETED'); END IF;
    SELECT * INTO v_attempt FROM attempts WHERE assignment_id = p_assignment_id
      AND status IN ('watching', 'post_study', 'completing')
      AND lease_expires_at > v_now LIMIT 1;
    IF v_attempt.id IS NOT NULL THEN
      RETURN jsonb_build_object('attempt', to_jsonb(v_attempt), 'existing', TRUE);
    END IF;
    SELECT policy_snapshot INTO v_policy FROM attempts WHERE assignment_id = p_assignment_id
      AND status IN ('watching', 'post_study', 'completing') AND lease_expires_at <= v_now
      ORDER BY attempt_number DESC LIMIT 1;
    DELETE FROM telemetry_events WHERE attempt_id IN (
      SELECT id FROM attempts WHERE assignment_id = p_assignment_id
        AND status IN ('watching', 'post_study', 'completing')
        AND lease_expires_at <= v_now
    );
    UPDATE attempts SET status = 'invalid', invalidated_at = v_now,
      invalidation_reason = 'connection_timeout', purge_status = 'completed',
      current_video_sequence = 0, last_accepted_sequence = 0
      WHERE assignment_id = p_assignment_id
        AND status IN ('watching', 'post_study', 'completing')
        AND lease_expires_at <= v_now;
    GET DIAGNOSTICS v_timed_out = ROW_COUNT;
    -- A timed-out attempt is an invalidation too: apply the same retry grace before the deadline check.
    IF v_timed_out > 0 AND v_assignment.status <> 'released' THEN
      v_deadline := study_retry_deadline(v_assignment.reservation_expires_at, v_now,
        v_assignment.retry_extensions, v_policy);
      UPDATE assignments SET
        retry_extensions = retry_extensions + CASE WHEN v_deadline > reservation_expires_at THEN 1 ELSE 0 END,
        reservation_expires_at = v_deadline,
        status = CASE WHEN v_deadline > v_now THEN 'retry_required' ELSE status END,
        state_version = state_version + 1
        WHERE id = v_assignment.id RETURNING * INTO v_assignment;
    END IF;
    IF v_assignment.status = 'released' OR v_assignment.reservation_expires_at <= v_now THEN
      UPDATE assignments SET status = 'released', released_at = v_now,
        release_reason = 'reservation_expired', state_version = state_version + 1
        WHERE id = v_assignment.id AND status <> 'released';
      RETURN jsonb_build_object('error', 'RESERVATION_EXPIRED');
    END IF;
    SELECT consent_version, pre_study_version INTO v_consent_version, v_pre_version FROM study_config WHERE id = 'default';
    IF NOT EXISTS (SELECT 1 FROM consents WHERE participant_id = p_participant_id AND version = v_consent_version AND accepted) THEN
      RETURN jsonb_build_object('error', 'CONSENT_REQUIRED');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM form_responses WHERE participant_id = p_participant_id
      AND form_kind = 'pre_study' AND form_version = v_pre_version AND status = 'submitted') THEN
      RETURN jsonb_build_object('error', 'PRE_STUDY_REQUIRED');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM readiness_results WHERE assignment_id = p_assignment_id
      AND source_mode = p_source_mode AND combination_version = v_assignment.combination_version
      AND status = 'passed' AND expires_at > v_now) THEN
      RETURN jsonb_build_object('error', 'READINESS_REQUIRED');
    END IF;
    SELECT COALESCE(MAX(attempt_number), 0) + 1 INTO v_number FROM attempts WHERE assignment_id = p_assignment_id;
    INSERT INTO attempts (
      assignment_id, attempt_number, control_version, source_mode, lease_expires_at, started_at, policy_snapshot
    ) VALUES (
      p_assignment_id, v_number, v_number, p_source_mode,
      v_now + make_interval(secs => p_timeout_seconds), v_now, COALESCE(p_policy_snapshot, '{}'::jsonb)
    ) RETURNING * INTO v_attempt;
    UPDATE assignments SET status = 'active', state_version = state_version + 1 WHERE id = p_assignment_id;
    RETURN jsonb_build_object('attempt', to_jsonb(v_attempt), 'existing', FALSE);
END;
$$;

CREATE OR REPLACE FUNCTION invalidate_study_attempt(
    p_participant_id UUID,
    p_attempt_id UUID,
    p_control_version BIGINT,
    p_reason TEXT
) RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    v_assignment assignments%ROWTYPE;
    v_attempt attempts%ROWTYPE;
    v_now TIMESTAMPTZ;
    v_next_status TEXT;
    v_deadline TIMESTAMPTZ;
BEGIN
    SELECT a.* INTO v_assignment FROM assignments a
      JOIN attempts t ON t.assignment_id = a.id
      JOIN combinations c ON c.id = a.combination_id
      WHERE t.id = p_attempt_id AND a.participant_id = p_participant_id
      FOR UPDATE OF c, a, t;
    v_now := clock_timestamp();
    IF v_assignment.id IS NULL THEN RETURN jsonb_build_object('error', 'ATTEMPT_NOT_FOUND'); END IF;
    SELECT * INTO v_attempt FROM attempts WHERE id = p_attempt_id;
    IF v_attempt.id IS NULL THEN RETURN jsonb_build_object('error', 'ATTEMPT_NOT_FOUND'); END IF;
    IF v_attempt.status = 'completed' THEN RETURN jsonb_build_object('error', 'ALREADY_COMPLETED'); END IF;
    IF v_attempt.status = 'invalid' THEN
      RETURN jsonb_build_object('attempt', to_jsonb(v_attempt), 'retryEligible', v_assignment.status = 'retry_required');
    END IF;
    IF v_attempt.control_version <> p_control_version THEN RETURN jsonb_build_object('error', 'STALE_CONTROL'); END IF;
    DELETE FROM telemetry_events WHERE attempt_id = p_attempt_id;
    UPDATE attempts SET status = 'invalid', invalidated_at = v_now,
      invalidation_reason = LEFT(COALESCE(p_reason, 'interrupted'), 80), purge_status = 'completed',
      current_video_sequence = 0, last_accepted_sequence = 0
      WHERE id = p_attempt_id RETURNING * INTO v_attempt;
    v_deadline := study_retry_deadline(v_assignment.reservation_expires_at, v_now,
      v_assignment.retry_extensions, v_attempt.policy_snapshot);
    v_next_status := CASE WHEN v_deadline > v_now THEN 'retry_required' ELSE 'released' END;
    UPDATE assignments SET status = v_next_status,
      retry_extensions = retry_extensions + CASE WHEN v_deadline > v_assignment.reservation_expires_at THEN 1 ELSE 0 END,
      reservation_expires_at = v_deadline,
      released_at = CASE WHEN v_next_status = 'released' THEN v_now ELSE released_at END,
      release_reason = CASE WHEN v_next_status = 'released' THEN 'attempt_invalid_after_deadline' ELSE release_reason END,
      state_version = state_version + 1 WHERE id = v_assignment.id;
    RETURN jsonb_build_object('attempt', to_jsonb(v_attempt), 'retryEligible', v_next_status = 'retry_required',
      'reservationExpiresAt', v_deadline);
END;
$$;
