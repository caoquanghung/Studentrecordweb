# Student Web — Implementation Status

Audit date: 2026-12-01  
Code baseline: branch `feat/counterbalanced-combinations` (2026-12-02, stacked on `feat/local-package-download`, not yet merged; `main` at `7f3369a` is deployed). First audited at `adcd125` on 2026-12-01 and updated with every change since.  
Compared against: [specification v1.5](student-web-specification.md), [technical design v0.2](student-web-technical-design.md), [README](../README.md), [configuration notes](../note/config.md).

## 1. Purpose

The specification and the technical design describe the target behavior. This file records how far the code matches that target. Read it before treating a spec or design statement as already implemented.

Status labels:

| Label | Meaning |
| --- | --- |
| **Done** | Implemented as specified. |
| **Partial** | Implemented with a narrower scope or a deviation listed in the notes. |
| **Missing** | Specified or designed, with no corresponding code. |
| **Undocumented** | Implemented behavior that the frontier documents do not describe. |
| **Deferred** | Explicitly postponed by the owner (spec C-19 / §3.2). Not a defect. |

When code changes the status of a row, update this file in the same change.

## 2. Summary

The core participant lifecycle and the database concurrency model are implemented and match the specification closely:

- invitation gate
- consent
- pre-study
- atomic reservation
- readiness checks
- strict playback
- invalidation with telemetry purge
- post-study
- one-time completion

The main gaps are:

1. The client does not use post-study drafts (§5.6).
2. Several technical-design client techniques are absent (§5.4, §5.5).
3. Admin features are narrower than spec §11 (§6).
4. The questionnaires deviate from Appendices B/C (§5.3).
5. Most of the planned race and browser tests do not exist (§8).

Rows marked **Undocumented** and section 7 list implemented behavior that the documents do not yet describe. Section 9 lists the document corrections that follow.

## 3. Area overview

| Area | Status | Main gaps |
| --- | --- | --- |
| Identity, roles, invitations | Partial | No resend/revoke; `send_failed` blocks sign-in |
| Consent and age/permission | Partial | No Decline action, assent, or guardian route |
| Pre-study / post-study forms | Partial | Field deviations; no draft autosave or reuse |
| Assignment and reservation | Partial | Idempotency keys unused |
| Readiness and media preparation | Partial | Startup buffer not measured; Drive delivery not load-tested (per-IP throttling observed) |
| Strict attempt and liveness | Done | No second-tab coordination; no Stop Study action |
| Telemetry and purge | Done | Narrow event catalog; purge always synchronous |
| Completion | Done | — |
| Admin and export | Partial | Consent not visible or exported; no pagination or polling; no identity export |
| Cleanup | Done | Runs every minute via an external cron-job.org scheduler (since 2026-12-01) |
| Verification | Partial | 2 DB race tests, 2 demo-mode E2E tests |

## 4. Assignment and reservation

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| Atomic reservation with quota recheck at commit | Spec §6.3, TD §6.2 | Done | `reserve_study_assignment` in [0001_initial_study.sql:225](../database/migrations/0001_initial_study.sql#L225): it takes a participant advisory lock, locks the combination row with `FOR UPDATE`, and counts held slots using server time. |
| One current assignment / one active attempt per participant | Spec §6.3 | Done | Partial unique indexes `assignments_one_current_per_participant` and `attempts_one_active_per_assignment`. |
| Configurable reservation duration, deadline stored per assignment | Spec §6.1, C-06 | Done | `STUDY_RESERVATION_DURATION_SECONDS`. The assignment stores the deadline but not the effective duration or config version. |
| Deadline behaviors (expire, retry within deadline, release after deadline, long valid run) | Spec §6.2 | Done | Implemented in the SQL lifecycle functions and in `reconcileParticipantState` ([repository.ts:129](../src/lib/study/repository.ts#L129)). |
| Retry grace after an invalid attempt | Spec §6.2, C-12 (rev. 2026-12-02) | Done | Migration [0003](../database/migrations/0003_retry_grace.sql) adds `assignments.retry_extensions` and `study_retry_deadline()`, and replaces `invalidate_study_attempt`, `reserve_study_assignment` and `start_study_attempt` (same signatures) so every invalidation path moves the deadline to min(deadline + grace, now + reservation duration), at most `STUDY_RETRY_GRACE_LIMIT` times. Values come from `policy_snapshot`, so earlier attempts keep the original deadline. The demo store mirrors it with current config. Migration 0003 was applied to production on 2026-12-02 after a rolled-back dry run that exercised all three functions; its integration test (`database-races.test.mjs`) has not run against an isolated database. |
| Reservation countdown before Start and after invalidation | Spec §6.2 | Done | [Countdown.tsx](../src/components/study/Countdown.tsx) is shared by the preparation screen, the final confirmation screen (Start disabled at zero) and the invalid-attempt screen (remaining retry time, or a released-slot notice). |
| Replaceable `selectCombination(...)` interface separate from quota enforcement | Spec §6.4 | Done | `CombinationSelector` in [assignment-selector.ts](../src/lib/study/assignment-selector.ts). `requestAssignment` ([repository.ts:266](../src/lib/study/repository.ts#L266)) passes the participant ID, the submitted pre-study answers and eligible combination snapshots, then reserves through `reserve_study_assignment`. Deviation from the spec signature: quota statistics travel inside each snapshot (`completedCount`, `heldCount`, `targetQuota`), and `algorithmVersion` is a property of the selector rather than an input. The algorithm version is stored in `assignments.selector_version` and the selection result in `selector_metadata` (no questionnaire answers). |
| Owner's assignment algorithm | Spec §6.4 | Done | Owner decision 2026-12-01: `least-assigned-v1` ([assignment-selector.ts:55](../src/lib/study/assignment-selector.ts#L55)) picks the eligible combination with the fewest completed plus held runs; ties prefer fewer completed runs, then the lowest ID. Used when `STUDY_ASSIGNMENT_MODE=configured` and in demo mode. Balancing is best effort under concurrency (simultaneous requests may pick the same combination); quota stays exact. |
| Assignment screen copy | — | Partial | The assignment step ([StudyFlow.tsx](../src/components/study/StudyFlow.tsx), `AssignmentView`) still says the development selector picks the first combination with quota, which no longer matches `least-assigned-v1`. Carried over from the 2026-12-01 session review (since removed; all its other items are recorded in this file). |
| Production mode fails closed | Spec §6.4 | Done | Production builds reject `development-stub` ([config.ts](../src/lib/study/config.ts)); that mode uses the first-eligible-by-ID stub (`development-stub-v1`) for local development only. `ALGORITHM_NOT_CONFIGURED` is no longer returned now that a selector exists. |
| Bounded retry when a candidate fills | Spec §6.3 | Done | Up to 10 rounds. Each round re-reads fresh snapshots and excludes combinations that returned `NO_CAPACITY`, `COMBINATION_UNAVAILABLE` or `COMBINATION_NOT_READY`; then returns `NO_CAPACITY`. |
| Idempotency keys with request digest | TD §6.3, §13 | **Missing** | The `idempotency_keys` table ([0001_initial_study.sql:205](../database/migrations/0001_initial_study.sql#L205)) is never read or written. The client sends `idempotencyKey`, but the server ignores it. Duplicate requests are made safe by state checks only. |
| Quota reduction protection | Spec §6.3 | Done | `adminUpdateCombination` rejects a quota below completed + held. Note that it counts every `active` assignment, regardless of lease. |
| Admin-created combinations are disabled placeholders until real content exists | Spec §7.1, R-09 | Done | Enabling a combination with zero videos returns `COMBINATION_NOT_READY`. |

## 5. Participant workflow

### 5.1 Identity and invitations

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| Clerk sign-in with a verified primary email | Spec §5.1, C-01 | Done | [auth.ts](../src/lib/auth.ts). |
| Invitation membership enforced server-side | Spec §5.1, A-01 | Done | `bootstrap` returns `INVITATION_REQUIRED` for uninvited students. |
| Shareable invitation links | Spec §5.1, §11.1, C-01 (rev. 2026-12-02) | Done | Admins create, list and revoke links in the Invitations page ([AdminView.tsx](../src/components/admin/AdminView.tsx), `/api/admin/invitation-links`). Participants open `/join/<token>`, sign in, and `POST /api/study/join` calls `redeem_invitation_link` (migration [0002](../database/migrations/0002_invitation_links.sql)), then `bootstrap` creates the pID. Token hash only; optional expiry and use limit; revocation. Participants and exports record `invitation_source`. **Requires migration 0002 on the target database before deploying this code** (applied to production 2026-12-02), and public Clerk sign-up (not Restricted mode). Manually verified on 2026-12-02 with real Clerk (Google sign-in) against an isolated Neon branch with migration 0002: create, join, use count, revoke, use limit and the uninvited screen behaved as specified. The use-limit race test exists in `database-races.test.mjs` but has not been run against an isolated database. |
| Search-engine exclusion | Spec §5.1 | Done | `robots.txt` (`src/app/robots.ts`, public in the proxy), `X-Robots-Tag` on every response and `Referrer-Policy: no-referrer` on `/join/*` (`next.config.ts`), `noindex` metadata in the root layout. |
| Admin role only from trusted claim or DB row | Spec §5.1 | Done | [roles.ts](../src/lib/auth/roles.ts) and `app_users.role`; client values never grant admin. |
| Invitation delivery adapter (`InvitationEmailProvider`) | TD §5.1 | Partial | Delivery calls the Clerk invitations API directly (`adminCreateInvitation`, [repository.ts:575](../src/lib/study/repository.ts#L575)). There is no provider abstraction. |
| Resend and revoke invitations | Spec §11.1 (Proposed) | **Missing** | Once `delivery_status = 'sent'`, a repeated invite returns early without resending. The `revoked` state exists in the schema, but no operation sets it. |
| Authorized email whose delivery failed can still participate | Spec §5.1 | **Partial (defect)** | `bootstrap` accepts only `pending`/`accepted` invitations, so an invitation in `send_failed` blocks sign-in even though the email is authorized. |

### 5.2 Consent and age/permission

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| Four confirmations plus typed name, recorded with the consent version | Spec A.2 | Done | Both the client and the server require all four confirmations. The version comes from `study_config.consent_version`. The client also sends `consentVersion: 'draft-v1'` ([StudyFlow.tsx:293](../src/components/study/StudyFlow.tsx#L293)), which the server ignores. |
| Decline and Leave action | Spec A.2 | **Missing** | The consent screen only has a Back button. |
| Younger-participant assent, guardian permission status, age routing | Spec §5.2, A.3, R-05 | **Missing** | No schema or UI. This awaits owner approval (R-05). |
| Consent copy | Spec A.1 | Partial | A shortened Vietnamese draft is inlined in [StudyFlow.tsx:66](../src/components/study/StudyFlow.tsx#L66). Contacts, retention, and withdrawal placeholders are not shown. |

### 5.3 Questionnaires

The pre-study and post-study forms are hard-coded in JSX and in [validation.ts](../src/lib/study/validation.ts). Spec §9.1 and TD §10.2 call for structured, server-configured definitions. That is **Missing**.

| Item | Appendix | Status | Deviation |
| --- | --- | --- | --- |
| PRE-01 age | B | Partial | Integer 6–120, required. No "Prefer not to say". |
| PRE-02 gender | B | Partial | Optional (spec: required, with prefer-not option). No self-describe text field. |
| PRE-03 education | B | Partial | No "Prefer not to say". |
| PRE-04 major | B | Done | Free text ≤ 120 characters. |
| PRE-05 topic familiarity | B | Partial | One generic question, not repeated per topic ID. The topic list is still owner input. |
| PRE-06 prior study | B | Partial | Single-select instead of multi-select. No "Other". |
| PRE-07 video frequency | B | Partial | Missing "Less than monthly". |
| PRE-08 language comfort | B | Done | 1–5 scale. Does not display the actual lecture language. |
| PRE-09 support needs | B | Done | ≤ 500 characters. |
| POST-01…08 | C | Done | Scales and options match. |
| POST-09 / POST-10 explanation text | C | **Missing** | Only the choice is captured, not the optional ≤ 500-character explanation. |
| POST-11 / POST-12 | C | Done | ≤ 1,000 characters. |
| Form timing (openedAt, submittedAt, wall elapsed, visible active) | B, C | Done | [form-timing.ts](../src/lib/study/form-timing.ts). There is no section-level timing and no draft-save timestamps. |

### 5.4 Preparation, readiness, and the local package

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| Cloud streaming readiness from asset bitrate × margin | Spec §7.2, TD §7.3 | Partial | Measures throughput on one range of the first video, then sends a 1-byte range request to every later video and fails if any is unreachable ([readiness-client.ts](../src/lib/study/readiness-client.ts)). `canPlayType` receives the full `mimeType`, which may carry a codecs parameter (for example `video/mp4; codecs="avc1.640028, mp4a.40.2"`) for an exact codec check; with a bare container type it only checks the container. The startup buffer is not measured. |
| Readiness refreshed at Start Study | — | **Undocumented** | Readiness evidence expires after `STUDY_READINESS_TTL_SECONDS` (120 s), so Start re-submits it after entering fullscreen: streaming re-runs the probe; the local package re-posts the evidence of the package already verified (`preparedPackageEvidence`). Preparation shows a package verified earlier as ready instead of downloading again. Demo mode never enforces the TTL. |
| Server revalidation of readiness evidence | — | **Undocumented** | `saveReadiness` ([repository.ts](../src/lib/study/repository.ts)) recomputes the required Mbps. It also requires `testedVideoId` to be the first video and the sample to be ≥ 64 KiB. It also requires `reachableVideoCount` to equal the playlist length. For the local package (source mode `zip`), it requires a matching `packageId` and video count; the demo store applies the same check. |
| A failed stream check still allows the local package; good network also allows it | C-15, C-16 | Done | Both modes are always selectable. |
| Audio test before Start Study | Spec §7.4 | Done | Web Audio tone plus explicit confirmation. |
| Media package contract v2 | Spec §7.1, §7.3; [contract](media-package-contract.md) | Done | `GET /api/study/package` returns the v2 descriptor ([package-descriptor.ts](../src/lib/study/package-descriptor.ts)): sorted videos with URL, exact size and `sha256-chunks-v1` integrity. Missing sizes or digests give `PACKAGE_UNAVAILABLE`. v1 fields (`manifest`, `manifestSha256`, `relativePath`) are gone. |
| Media sources by provider (`url`, `gdrive`) | Contract §B–C | Done | Migration [0004_media_sources.sql](../database/migrations/0004_media_sources.sql) adds `media_provider` and `media_file_id`. The server builds URLs per request ([media-source.ts](../src/lib/study/media-source.ts)); Drive URLs use `GOOGLE_DRIVE_API_KEY`, and missing configuration fails closed with `MEDIA_NOT_CONFIGURED`. Migration 0004 is applied to production (2026-12-02). |
| Media import | Contract §B | Done | [import-media-combination.mjs](../scripts/import-media-combination.mjs) validates a manifest, downloads each video once, checks size and MD5 against Drive, content type, CORS and duration, computes 8 MiB chunk digests, warns about non-faststart MP4, and writes only with `--apply`. Verified with a URL source; the Drive download path was blocked by Google's per-IP throttling during testing (see §7). |
| Local package download into OPFS | Spec §7.3, TD §8 | Done | One button, "Tải video về trình duyệt", with progress, stop and resume ([local-package.ts](../src/lib/study/local-package.ts)). A static worker ([package-download.js](../public/workers/package-download.js)) writes through sync access handles, verifies each chunk as it arrives, re-hashes stored chunks before resuming with `Range`, and rejects non-video responses. Verified in demo mode on Chromium and Firefox (download, automatic retry after a network error, rejection of an HTML page, restore after reload). WebKit could not run on this macOS 14 machine, so Safari is unverified. ZIP download/import and their libraries were removed. |
| Prepared package survives reload / is cleaned up | TD §8.2, §11 | Done (OPFS) | An IndexedDB record (`studentweb-local-package`) marks the OPFS package complete; Preparation and the runtime restore it after a reload or an invalid attempt (`restorePreparedPackage`). Starting a download deletes other package directories and the retired ZIP-era index; completion deletes all package files. When the record is missing but every file is still stored, Preparation re-verifies the files on disk automatically and reuses them without a network request (e2e-tested). |
| Local package limits as configuration | TD §14 | Partial | Only `NEXT_PUBLIC_STUDY_MAX_LOCAL_PACKAGE_BYTES` is configurable. These are code constants: 5 automatic network retries per video, 1 integrity retry, chunk size 64 KiB–64 MiB (imports use 8 MiB), and duration tolerance max(2 s, 2 %). |

### 5.5 Strict attempt and playback

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| Retry after an invalid attempt from the study page | C-12, BR-9.4 | Done | Fixed 2026-12-02: the study page used to show the invalid screen for good once the latest attempt was invalid, even while the assignment was `retry_required`. It now opens the Start screen with a notice, and the invalid screen offers "Xem lại từ đầu". Starting an attempt also deletes leftover telemetry queues of earlier attempts (`purgeOtherTelemetryQueues`). Covered by an e2e test. |
| Server-authorized start, fresh attempt/control version, deadline check | Spec §8, TD §6.4 | Done | `start_study_attempt` ([0001_initial_study.sql:327](../database/migrations/0001_initial_study.sql#L327)). |
| Fullscreen required for playback and post-study | Spec §8.1 | Done | [StudyRuntime.tsx](../src/components/study/StudyRuntime.tsx). |
| Invalidate on hidden page, window blur, fullscreen exit, reload/unload, pause, seek, rate change, media error, prolonged buffering | C-09, C-13, §7.4 | Done | `beforeunload` only shows the browser warning. `pagehide` (and the other signals) start the invalidation request synchronously with `fetch` `keepalive`, so it outlives the page; answering "Stay" no longer revokes the attempt. A reload into an active attempt invalidates it. |
| Invalidate on the browser `offline` event | — | **Undocumented** | Invalidates immediately ([StudyRuntime.tsx:184](../src/components/study/StudyRuntime.tsx#L184)) rather than waiting for the lease timeout. |
| Minimum window size 800 × 550 | — | **Undocumented** | Checked at Start Study ([StudyRuntime.tsx:266](../src/components/study/StudyRuntime.tsx#L266)). |
| Heartbeat and lease | Spec §8.2 | Done | Transport and server errors are retried. The client invalidates only on a `409` rejection (`heartbeat-rejected`) or when no heartbeat has succeeded for `connectionTimeoutSeconds` (`connection-lost`). Heartbeat and telemetry use a session-only identity (`getSessionContext`, `runSessionApi`): no Clerk Backend API call and no database writes per request; ownership is enforced through `participants.user_id`. |
| Startup grace and next-video preload | Spec §7.4 | **Undocumented** | A `waiting` event before a video's first `playing` uses `STUDY_MAX_STARTUP_SECONDS` (default 15, reason `startup-timeout`); mid-playback stalls keep `STUDY_MAX_BUFFERING_SECONDS`. The next video is buffered in a hidden element from 30 s before the current one ends and reused (same React key) when playback advances. The first video is not preloaded before Start. |
| Sequential auto-advance at 1×, no controls | C-13 | Done | — |
| `requestVideoFrameCallback` sampling | TD §7.4 | Missing | Uses `timeupdate` only. |
| Second-tab coordination (`BroadcastChannel`) | TD §9 | Missing | The database still prevents a second active attempt. |
| Local invalidation marker | TD §9 | Missing | — |
| Stop Study action | Spec §8.1 | Missing | Participants can only stop by leaving, which invalidates. |

### 5.6 Telemetry, purge, and post-study

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| End-of-run synchronization retries | Spec §8.2 | **Undocumented** | When the last video ends and when post-study is submitted, the client drains the whole queue (`flushAllTelemetry`, 100 events per batch) and retries transient failures (network, 5xx, 429) with backoff for about 15 s before invalidating (`telemetry-sync-failed`). Post-study save and completion are retried the same way; if completion fails, the client checks `status` and finishes when the server already completed the attempt. |
| Participant error messages | — | **Undocumented** | `client.ts` maps server error codes to Vietnamese messages with a next action ([error-messages.ts](../src/lib/study/error-messages.ts)); English server text goes to the console only. Admin pages still show server text. |
| IndexedDB queue, batched flush, contiguous acknowledgment | TD §10.1 | Done | [telemetry-client.ts](../src/lib/study/telemetry-client.ts). The queue is keyed by attempt ID, not by account. Queues are not cleared on account change (TD §8.4). |
| Server ingestion locked against invalidation; conflicting reuse rejected | TD §10.3 | Done | `appendEvents` ([repository.ts:395](../src/lib/study/repository.ts#L395)) locks the attempt row with `FOR UPDATE`. |
| Event catalog | Spec §9.2 | Partial | Only 7 event types are accepted ([validation.ts:92](../src/lib/study/validation.ts#L92)): `attempt_started`, `playing`, `playback_checkpoint`, `buffering_started`, `buffering_ended`, `video_ended`, `post_study_submitted`. The device summary travels in the `attempt_started` payload (viewport, screen, language, user agent, time zone). Media errors and focus/visibility intervals are not recorded as events, because they invalidate the attempt immediately. Synchronization retry counters are not recorded. |
| Invalid-attempt purge, synchronous, stale events rejected | Spec §8.3 | Done | The purge-pending/batched path (spec §8.3) is not implemented; deletion is always synchronous. |
| Invalidation reason retention | Spec §8.3, R-02 | **Undocumented** | Free-text reason codes are stored in `attempts.invalidation_reason`, visible to admins and included in exports. Client codes: `page-hidden`, `window-blurred`, `fullscreen-exited`, `connection-lost`, `page-unloaded`, `page-reloaded`, `unexpected-pause`, `seeking-detected`, `rate-changed`, `media-error`, `buffering-timeout`, `startup-timeout`, `coverage-incomplete`, `heartbeat-rejected`, `start-failed`, `auto-advance-failed`, `telemetry-sync-failed`, `telemetry-queue-failed`. Server codes: `connection_timeout`. Spec R-02 still lists this as pending owner approval. |
| Post-study opens only after verified viewing | C-14 | Done | `appendEvents` moves the attempt to `post_study`; the `video-complete` route confirms it. |
| Post-study draft autosave | Spec §9.1 | **Missing** | The server accepts `submitted: false`, but the client only submits once. |
| Draft preserved across invalidation and reopened after replay | Spec §8.4, A-16 | **Missing** | Nothing prefills a preserved draft, and no endpoint returns it. |

### 5.7 Completion

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| Atomic, idempotent completion with telemetry watermark | Spec §10, TD §6.4 | Done | `complete_study_attempt` ([0001_initial_study.sql:438](../database/migrations/0001_initial_study.sql#L438)). |
| Viewing coverage check | Spec §7.4, §10.3 | Done | Before opening post-study (`video-complete`) and before completion, the server checks the `playback_checkpoint` events of each video ([viewing-coverage.ts](../src/lib/study/viewing-coverage.ts)): the first checkpoint is within `STUDY_MAX_COVERAGE_GAP_SECONDS` (default 5) of the start, media time never moves back by more than 0.25 s, no forward jump exceeds the gap, and the last checkpoint is within max(gap, 2 % of duration) of the declared duration. Failure returns `VIEWING_COVERAGE_INCOMPLETE`; the client invalidates with `coverage-incomplete`. Checkpoint payloads (`videoId`, `mediaTime`) are now validated. The check runs in the repository before `complete_study_attempt`, not inside the SQL function, so no migration was needed. |
| Completion proof rules | — | **Undocumented** | Completion requires all of the following: contiguous viewing coverage (row above); a `video_ended` event for every video, in increasing order by telemetry sequence; client monotonic elapsed time *and* server wall elapsed time each ≥ total duration × `STUDY_MIN_PLAYBACK_RATIO`; a `post_study_submitted` event; and the acknowledged sequence equal to the highest stored sequence. |
| Exit strict mode without a false violation | A-20 | Done | Disarms before exiting fullscreen. |

## 6. Admin and export

| Requirement | Source | Status | Notes |
| --- | --- | --- | --- |
| Invite, list invitations | C-18 | Done | — |
| Show whether an invitee signed in and completed pre-study | Spec §11.1 | Partial | Sign-in shows as `accepted`. `adminParticipants` computes `consented`/`pre_study_submitted`, but `adminOverview` drops them, so the UI does not show them. |
| Combination list, quota edit, enable/disable | C-18, §11.2 | Done | — |
| Held / completed / available counts | Spec §11.2 | Partial | Missing a missing-to-complete column and a last-updated timestamp. |
| Participant filter by state | Spec §11.3 | Partial | State and text search only; no filter by combination. The reservation deadline is shown on the detail page, not in the list. |
| Participant detail: answers, assignments, attempts, valid telemetry | Spec §11.3 | Partial | Consent records are **not** returned. |
| CSV/JSON export with metadata, formula neutralization, pID only | Spec §11.3 | Partial | [repository.ts:756](../src/lib/study/repository.ts#L756), [export.ts](../src/lib/study/export.ts). Export includes participants, assignments, attempts, forms, telemetry, and combination metadata. Consents and readiness results are **not** exported. |
| Separate email-mapping export | Spec §11.3 | Missing | The email mapping is only visible in the live admin pages. |
| Pagination, streamed export, admin polling | TD §12, §14 | Missing | Lists are capped with `LIMIT 500/1000`. Export is one JSON query. The admin page refreshes only manually. |
| Counterbalanced design generator | Spec §7.1, C-03 (rev.), BR-15.8–15.12 | Done | [CounterbalancePanel.tsx](../src/components/admin/CounterbalancePanel.tsx) lists the Drive media folder, previews k, K = k!, quota ⌈M/K⌉ and every ordering, and creates K enabled combinations through `POST /api/admin/combinations/counterbalanced` in one transaction (migration [0005](../database/migrations/0005_counterbalanced_designs.sql)). Integrity is Drive's whole-file MD5, verified by the download worker. Verified in demo E2E (generate 3 videos → 6 groups, assign, download with MD5). Verified on 2026-12-02 against a real shared Drive folder: `files.list` with the restricted API key returns the folder's videos with size, MD5 and duration for both the local and the production origin, and downloaded bytes match Drive's MD5. The admin UI against that folder is not yet tested end to end. Owner guide: [drive-media-guide.md](drive-media-guide.md). Migrations 0004 and 0005 are applied to production (2026-12-02). |
| Admin audit log | Spec §11.3 | Done | Invitations, combination changes, exports, design generation. |
| Admin landing and participant preview | — | **Undocumented** | Admins opening `/` are redirected to `/admin` ([proxy.ts:15](../src/proxy.ts#L15), [StudyFlow.tsx:254](../src/components/study/StudyFlow.tsx#L254)). `/?preview=participant` opens the participant view. Admins bypass the invitation check for their own account but cannot hold an assignment. |

## 7. Undocumented contracts and configuration

| Item | Where | Note |
| --- | --- | --- |
| `manifest_sha256` | [import-media-combination.mjs](../scripts/import-media-combination.mjs) | Now only an immutability check for re-imports: SHA-256 of the normalized v2 manifest the import stores. Browsers no longer verify it. |
| Google Drive per-IP throttling | 2026-12-02 test | After about 50 media requests from one IP in a short time, Drive answered `alt=media` with 403 and an HTML "automated queries" page while metadata still worked. Participants behind one NAT (a lab or campus network) could hit this. The worker reports it as `RATE_LIMITED`. Load-test before the real study. |
| `POST /api/study/attempts/:id/video-complete` | [route.ts](../src/app/api/study/attempts/%5Bid%5D/video-complete/route.ts) | Confirms the server moved the attempt to `post_study`. Missing from TD §13. |
| Sign-in route | `src/app/sign-in/[[...sign-in]]` | Catch-all route required by Clerk's `<SignIn />`. |
| `/privacy` public route | [proxy.ts:7](../src/proxy.ts#L7) | Allowlisted, but no page exists. |
| `study_config` timing columns | [0001_initial_study.sql:33](../database/migrations/0001_initial_study.sql#L33) | `reservation_duration_seconds`, `heartbeat_interval_seconds`, `connection_timeout_seconds` and `assignment_mode` are not read at runtime. Environment variables govern these. Only the form/consent version columns are used. Already stated in note/config.md. |
| Telemetry batch limits | [validation.ts](../src/lib/study/validation.ts) | 100 events and 256 KiB per batch are code constants, not the `STUDY_TELEMETRY_MAX_BATCH_*` variables listed in TD §14. |
| Repeat runs and admin participation | [0006_repeat_runs.sql](../database/migrations/0006_repeat_runs.sql), `bootstrap`, `savePreStudy`, `requestAssignment`, [StudyFlow.tsx](../src/components/study/StudyFlow.tsx) | Added 2026-12-06 (owner decision revising C-04; BR-1.5, BR-4.3–4.5, BR-13.4). Covered by `server-demo-store.test.mjs` and a temporary demo-mode browser run. Migration 0006 is **not applied to production yet**; no isolated-database race test was run for the changed `reserve_study_assignment`. |
| Questionnaires v2 and session warnings | [violation-policy.ts](../src/lib/study/violation-policy.ts), [QuestionFields.tsx](../src/components/study/QuestionFields.tsx), [0009_form_v2.sql](../database/migrations/0009_form_v2.sql), `StudyRuntime.tsx` | Added 2026-12-06 (C-09 revised, C-13 clarified, C-20; BR-4.2, BR-8.1, BR-8.2, BR-8.8, BR-10.1, BR-12.2). Covered by `violation-policy.test.mjs`, `form-validation.test.mjs`, the e2e suites and a temporary participant-view run (warning → fullscreen button → resume; repeat → invalid with reason; pause/seek/rate reverted; device check; post-study v2). **Not yet verified:** the manual macOS/Windows focus matrix (Space swipe, Ctrl+←/→, Mission Control, Cmd+Tab, Spotlight, notifications, second display; Alt+Tab, Win+D) in Chrome, Safari and Firefox; the beep and title flash in a real background tab. |
| Dev-mode test perspectives | [dev-mode.ts](../src/lib/study/dev-mode.ts), `startAttempt`, `assertViewingCoverage`, [StudyRuntime.tsx](../src/components/study/StudyRuntime.tsx), [DevPanel.tsx](../src/components/study/DevPanel.tsx) | Added 2026-12-06 (BR-1.11). No migration: the developer exceptions ride on `policy_snapshot`. Covered by `dev-mode.test.mjs`, `server-demo-store.test.mjs`, `dev-mode.spec.ts` and a temporary demo run (participant: Start locked, blur invalidates; developer: seek to end completes). The developer ratio path of `complete_study_attempt` was not run against Postgres. |
| Admin participant tools | [0008_admin_participant_tools.sql](../database/migrations/0008_admin_participant_tools.sql), [admin-participants.ts](../src/lib/study/admin-participants.ts), `/admin/sessions`, `/admin/audit`, participant detail | Added 2026-12-06 (BR-15.13–15.16): live progress, reset, manual assignment, reservation extension, test flag, audit log. Covered by `admin-participants.test.mjs`, `server-demo-store.test.mjs` and a temporary two-browser demo run. The SQL functions have no isolated-database race test. |
| Admin management by email | [0007_admin_grants.sql](../database/migrations/0007_admin_grants.sql), [admin-roles.ts](../src/lib/study/admin-roles.ts), `/admin/admins` | Added 2026-12-06 (BR-1.10). Covered by `admin-roles.test.mjs`, `server-demo-store.test.mjs` and a temporary demo-mode browser run. The Clerk-claim check on removal and the first-sign-in promotion were not exercised against real Clerk. |
| Admin debug mode | [config.ts](../src/lib/study/config.ts) (`devModeFor`) | Added 2026-12-06 (BR-1.9): `STUDENTWEB_ADMIN_DEV_MODE` gives admins the debug mode in production. Covered by `tests/unit/dev-mode.test.mjs` and the temporary browser run. |
| Developer debug mode | [dev-mode.md](dev-mode.md), [dev-mode.ts](../src/lib/study/dev-mode.ts), [DevPanel.tsx](../src/components/study/DevPanel.tsx) | Added 2026-12-06 (branch `feat/dev-mode`). `STUDENTWEB_DEV_MODE` (refused in production; with a database it requires `STUDENTWEB_DEV_DATABASE_HOST` to repeat the branch host). Per-rule bypass of the client triggers of BR-8.2/8.3, a debug panel and sample-answer autofill for consent, pre-study and post-study. Server checks are unchanged. Covered by `tests/unit/dev-mode.test.mjs` and `tests/e2e/dev-mode.spec.ts` (skipped unless `STUDENTWEB_DEV_MODE=true`; 3/3 passed on a demo-mode server, 2026-12-06). |
| Next.js options | [next.config.ts](../next.config.ts) | `cacheComponents`, `partialPrefetching` and `experimental.agentUpgrade` are enabled. |

## 8. Verification coverage

| Level | Planned (TD §15) | Present |
| --- | --- | --- |
| Unit | Policy, roles, validation, queue | Done: 15 files in `tests/unit/`, including the assignment selector, media sources, the package descriptor, the download worker (SHA-256 chunks and MD5) and counterbalancing. |
| PostgreSQL integration | Last slot, duplicate start, expiry vs start, completion vs invalidation, purge vs insert, stale control, post-study preservation, quota reduction | Partial: 2 tests in [database-races.test.mjs](../tests/integration/database-races.test.mjs) (quota/duplicate reservation; completion vs invalidation). They have **not been run** against an isolated database. |
| Browser E2E | Invited/uninvited, cloud and local-package playback, lifecycle violations, account change | Partial: 6 demo-mode tests in [study-flow.spec.ts](../tests/e2e/study-flow.spec.ts): local-package download, restore and reuse, retry after invalidation, and the counterbalanced generator. No authenticated or real-media run. |

## 9. Documents that need correction

- **Technical design implementation snapshot:** it lists OPFS and IndexedDB as done, which is accurate. It should also note that worker extraction, BroadcastChannel, and idempotency records are not implemented.
- **Technical design §13:** add `video-complete`.
- **Technical design §8 and §14:** replace the ZIP download/import design with the local package download (see the media package contract), and mark the batch and poll settings as code constants or not implemented.
- **Specification R-02:** record that the code currently retains and exports reason codes, pending approval.

The Clerk status in `note/config.md` was corrected on 2026-12-01. `note/vercel-deployment.md` was removed on 2026-12-02; `note/config.md` now holds its resource identifiers.
