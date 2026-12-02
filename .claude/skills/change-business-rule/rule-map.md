# Rule map: where each business rule lives

Maps the groups in `document/business-rules.md` to the code that enforces them. Line numbers drift, so search by the symbol named here. Verify with `grep` before editing; if this map is wrong, fix it in the same change.

Legend: **C** client, **S** server TypeScript, **SQL** PostgreSQL function or constraint, **D** demo store, **T** tests.

| Group | Rules | Files and symbols |
| --- | --- | --- |
| 1 Roles and access | BR-1.x | S `src/lib/auth.ts` (`configuredIdentity`, `getSessionContext`, `requirePermission`), S `src/lib/auth/roles.ts`, S `src/proxy.ts` (`isPublicRoute`, admin redirect), S `src/lib/study/http.ts` (`enforceSameOrigin`), S `src/lib/study/route.ts` (`runApi`, `runSessionApi`). T `authorization.test.mjs`, `http-policy.test.mjs` |
| 2 Invitations | BR-2.x | S `repository.ts` (`bootstrap`, `adminCreateInvitation`), S `src/app/api/admin/invitations/route.ts`, S `validation.ts` (`emailAddress`), D `demoBootstrap`, `demoAdminCreateInvitation`, C `src/components/admin/AdminView.tsx`, C `StudyFlow.tsx` (not-invited screen) |
| 3 Consent | BR-3.x | S `src/app/api/study/consent/route.ts` (confirmations and name length), S `repository.ts` (`saveConsent`), SQL `start_study_attempt` (consent check), `study_config.consent_version`, D `demoSaveConsent`, C `StudyFlow.tsx` (`Consent`) |
| 4 Pre-study | BR-4.x | S `validation.ts` (`preStudyAnswers`), S `repository.ts` (`savePreStudy`, prerequisite in `requestAssignment`), SQL `start_study_attempt`, `study_config.pre_study_version`, D `demoSavePreStudy`, C `StudyFlow.tsx` (`PreStudy`). T `form-validation.test.mjs` |
| 5 Assignment and reservation | BR-5.x | S `assignment-selector.ts` (`leastAssignedSelector`, `selectorForMode`), S `repository.ts` (`eligibleCombinationSnapshots`, `requestAssignment`, `MAX_SELECTION_ROUNDS`, `dbCombination` held count), SQL `reserve_study_assignment`, unique indexes `assignments_one_current_per_participant` and `attempts_one_active_per_assignment`, S `config.ts` (`reservationDurationSeconds`, `assignmentMode`), D `demoAssign`, C `StudyFlow.tsx` (`AssignmentView`, `Countdown`). T `assignment-selector.test.mjs`, `config.test.mjs`, `database-races.test.mjs` |
| 6 Preparation and readiness | BR-6.x | C `readiness-client.ts` (`checkStreamingReadiness`, `checkRemainingVideosReachable`), C `zip-client.ts` (`prepareZipPackage`, `prepareDirectPackage`, `restorePreparedPackage`, limits at the top of the file), C `public/workers/chunk-digest.js` + S/C `chunk-digests.ts` (keep in sync), S `repository.ts` (`saveReadiness` re-validation), S `config.ts` (readiness settings), SQL `start_study_attempt` (readiness TTL), D `demoReadiness`, C `StudyFlow.tsx` (`Preparation`), C `StudyRuntime.tsx` (`refreshReadiness`). T `chunk-digests.test.mjs` |
| 7 Starting an attempt | BR-7.x | SQL `start_study_attempt`, S `repository.ts` (`startAttempt`, `policySnapshot`), C `StudyRuntime.tsx` (`start`, window-size and fullscreen checks), D `demoStart` |
| 8 Strict period | BR-8.x | C `StudyRuntime.tsx` (event listeners, `invalidate`, `bufferingStarted`, heartbeat effect, `pagehide`), S `repository.ts` (`heartbeat`, `reconcileParticipantState`), S `config.ts` (heartbeat, timeout, buffering, startup), D `demoHeartbeat`, `expire` |
| 9 Invalidation consequences | BR-9.x | SQL `invalidate_study_attempt` (purge, `retry_required` vs `released`), S `repository.ts` (`invalidateAttempt`), C `telemetry-client.ts` (`purgeTelemetryQueue`), D `demoInvalidate`. T `server-demo-store.test.mjs` |
| 10 Telemetry | BR-10.x | S `validation.ts` (`telemetryEvents`, allowed types, batch limits), S `repository.ts` (`appendEvents` SQL: watermark, conflict detection), C `telemetry-client.ts`, C `StudyRuntime.tsx` (`record`, `checkpoint`), D `demoAppendEvents`. T `telemetry-queue.test.mjs` |
| 11 Opening post-study | BR-11.x | S `viewing-coverage.ts`, S `repository.ts` (`assertViewingCoverage`, `confirmViewingComplete`, post-study transition inside `appendEvents`), S `src/app/api/study/attempts/[id]/video-complete/route.ts`, C `StudyRuntime.tsx` (`ended`), D `demoAssertViewingCoverage`. T `viewing-coverage.test.mjs` |
| 12 Post-study | BR-12.x | S `validation.ts` (`postStudyAnswers`), S `repository.ts` (`savePostStudy`), `study_config.post_study_version`, C `PostStudyForm.tsx`, C `StudyRuntime.tsx` (`submitPostStudy`), D `demoSavePostStudy` |
| 13 Completion | BR-13.x | SQL `complete_study_attempt`, S `repository.ts` (`completeAttempt` + coverage), S `config.ts` (`minimumPlaybackRatio`), C `StudyRuntime.tsx` (`submitPostStudy`, `finishCompleted`), D `demoComplete` |
| 14 Cleanup | BR-14.x | S `repository.ts` (`cleanup`, `reconcileParticipantState`), S `src/app/api/internal/study-cleanup/route.ts`, external cron-job.org job (`note/config.md` §7) |
| 15 Administration | BR-15.x | S `repository.ts` (`adminCreateCombination`, `adminUpdateCombination`, `adminParticipants`, `adminOverview`, `adminParticipant`, `adminExport`, `recordAdminAudit`), S `src/app/api/admin/**`, S `export.ts`, C `src/components/admin/*`, D `demoAdmin*` |
| 16 Configuration | — | S `config.ts`, `getStatus` (`policy`), `startAttempt` (`policySnapshot`), `src/types/study.ts` (`StudyStatus.policy`), D `demoStatus` policy, `demo-client.ts` policy, T `config.test.mjs`, docs `note/config.md` §6 |

## Cross-cutting files that almost every rule change touches

- `src/lib/study/error-messages.ts`: Vietnamese text for each error code.
- `src/types/study.ts`: shared types.
- `document/business-rules.md`, `document/implementation-status.md`: the docs for the rule.
- `src/lib/study/demo-store.ts`: the demo counterpart of the server.
