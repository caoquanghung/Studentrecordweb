-- Questionnaire version 2 (spec C-20, owner decision 2026-12-06).
--
-- Every pre-study and post-study question becomes required, preselected answers are removed, text
-- answers need real content and rating scales become radio rows. The version bump keeps answers
-- given under v1 (which could carry preselected defaults) apart from v2 answers in analysis.
--
-- Effect: a participant who saved a v1 pre-study but has not completed a run must answer the v2
-- pre-study before the next assignment; completed runs keep their v1 forms. Post-study answers are
-- matched by version at completion, so a run in post-study when this is applied needs the v2 form.
--
-- Rollback: UPDATE study_config SET pre_study_version = 'pre-v1', post_study_version = 'post-v1' WHERE id = 'default';

UPDATE study_config SET pre_study_version = 'pre-v2', post_study_version = 'post-v2', updated_at = NOW()
  WHERE id = 'default';
