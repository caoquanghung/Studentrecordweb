# Student Web — Business Rules (as implemented)

As of: 2026-12-02, branch `feat/counterbalanced-combinations` (spec v1.5). Production runs `main`, which still has the ZIP flow until this branch is merged.

This file lists the rules the code enforces today, grouped by workflow stage. It describes **current behavior**, not the target. The product source of truth is the [specification v1.5](student-web-specification.md). The media interface is the [media package contract](media-package-contract.md). Where the code deviates from it or a rule is still missing, see [implementation-status.md](implementation-status.md).

Each rule gives its basis:

| Basis | Meaning |
| --- | --- |
| **C-xx** | Confirmed owner decision in spec §2. |
| **Owner 2026-12-01** | Owner decision recorded after spec v1.2. |
| **Proposed** | Spec text marked *Proposed*, implemented but still subject to owner review. |
| **Default** | Engineering default chosen in code; not in the spec. Values are configurable unless noted. |

"Server" means the rule is enforced in server code or PostgreSQL. "Client" means the browser enforces it; the server cannot verify it independently.

---

## 1. Roles and access

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-1.1 | There are two roles: `student` and `admin`. A student may only participate. An admin may manage invitations and combinations and read and export study data. | C-01, C-18 | Server: [roles.ts](../src/lib/auth/roles.ts) |
| BR-1.2 | A user is an admin only through a signed Clerk session claim `appRole: "admin"`, the database row `app_users.role = 'admin'`, or an admin grant for their email (BR-1.10). Client-supplied values never grant admin. There is no admin self-signup. | Spec §5.1; owner 2026-12-06 | Server: [auth.ts](../src/lib/auth.ts) `configuredIdentity`, [proxy.ts](../src/proxy.ts) `isAdmin` |
| BR-1.3 | Every account must have a **verified primary email** in Clerk. Otherwise requests fail with `VERIFIED_EMAIL_REQUIRED`. | C-01 | Server |
| BR-1.4 | Every page except `/sign-in`, `/privacy`, `/robots.txt` and the cleanup endpoint requires a signed-in session. Invitation-link pages (`/join/<token>`) also require sign-in first. | Default | Server: [proxy.ts](../src/proxy.ts) |
| BR-1.5 | An admin opening `/` is redirected to `/admin`. `/?preview=participant` shows the participant flow. An admin with **no invitation at all** may participate: the first participant action creates a self-issued invitation (`source = 'admin'`, `invited_by = accepted_by` = the admin) and a participant record. A revoked invitation for the admin's email still blocks. | Owner 2026-12-06 | Server: `bootstrap`, `getStatus` (`invited`); D `demoBootstrap` |
| BR-1.6 | Mutating requests must come from the same origin; other origins get `CROSS_ORIGIN_REQUEST`. | Default | Server: [http.ts](../src/lib/study/http.ts) |
| BR-1.7 | Heartbeat and telemetry requests authenticate from the signed session only, with no Clerk API call and no database writes. Ownership is still enforced through `participants.user_id`. | Default | Server: `getSessionContext` |
| BR-1.8 | The site must not be indexed: `robots.txt` disallows every crawler, every response carries `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet`, and pages carry a `noindex` robots meta tag. `/join/*` responses send `Referrer-Policy: no-referrer` so link tokens do not leak. | Owner 2026-12-02 (spec §5.1) | Server: [robots.ts](../src/app/robots.ts), [next.config.ts](../next.config.ts), [layout.tsx](../src/app/layout.tsx) |
| BR-1.9 | **Admin debug mode** (owner 2026-12-06): with `STUDENTWEB_ADMIN_DEV_MODE=true`, users whose server-verified role is admin get the developer debug mode ([dev-mode.md](dev-mode.md)), also in production. Participants never receive it. Attempts started with it are marked `policy_snapshot.devMode = true`. Server checks are unchanged. | Owner 2026-12-06 | Server: `devModeFor`, `devPolicyFields` in [config.ts](../src/lib/study/config.ts) |
| BR-1.10 | **Admin management** (owner 2026-12-06): on **Quản trị viên** (`/admin/admins`), an admin grants the admin role by email (trimmed, lowercased) and sees every admin and pending grant. A grant is stored in `admin_grants` (migration 0007): an existing account is promoted at once, an email that never signed in becomes admin on its first authenticated request. Removing deletes the grant and sets `app_users.role` back to `student`. Refused: removing yourself (`ADMIN_SELF_REVOKE`), removing a role that comes from the Clerk claim (`ADMIN_ROLE_FROM_CLERK`, remove it in Clerk), removing a non-admin (`ADMIN_NOT_FOUND`). Both actions are written to the audit log. Permission `admins:manage`. | Owner 2026-12-06 | Server: `adminAdmins`, `adminGrantAdmin`, `adminRevokeAdmin`, pure [admin-roles.ts](../src/lib/study/admin-roles.ts); route `api/admin/admins`; D `demoAdmins`, `demoGrantAdmin`, `demoRevokeAdmin`; C `AdminsPanel` in [AdminView.tsx](../src/components/admin/AdminView.tsx) |
| BR-1.11 | **Dev-mode test perspectives** (owner 2026-12-06): before Start, a dev-mode user must choose a perspective; Start stays disabled until then, and the choice is fixed for the attempt by its `policy_snapshot.devPerspective`.<br>• **participant**: every rule applies as for a real participant (no client bypass, full server checks).<br>• **developer**: ticked client rules (BR-8.2, BR-8.3) are only logged, and the server skips viewing coverage (BR-11.2) and the playback-time ratio (BR-13.1, snapshot ratio 0.000001) for that attempt. The participant is marked as test data at Start (BR-15.15). Completed developer runs still count toward quota.<br>The server ignores the perspective for users without dev mode, so a real participant cannot request `developer`. | Owner 2026-12-06 | Pure `resolvePerspective`, `bypassAllowed` in [dev-mode.ts](../src/lib/study/dev-mode.ts); `startAttempt`, `assertViewingCoverage`; C `StudyRuntime.tsx`, `DevPanel.tsx`; D `demoStart`, `demoAssertViewingCoverage` |

## 2. Invitations

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-2.1 | A participant needs an invitation: either an admin invites their email, or they redeem a valid invitation link while signed in (BR-2.6). Emails are compared trimmed and lowercased. Admins are the exception (BR-1.5). | C-01 (revised 2026-12-02); owner 2026-12-06 | Server |
| BR-2.2 | Signing in with an invited email (or redeeming a link) accepts the invitation and creates the participant record (pID). Neither an invitation nor a link reserves a combination. | Spec §4 | Server: `bootstrap` |
| BR-2.3 | Only invitations in status `pending` or `accepted` admit a participant. An invitation in `send_failed` currently blocks participation even though the email is authorized (known defect). | — | Server |
| BR-2.4 | Inviting an email that already has a successfully sent invitation does nothing; there is no resend. Re-inviting a `revoked` or `send_failed` email resets it to `pending` and retries delivery. | Default | Server |
| BR-2.5 | Delivery uses the Clerk invitations API and redirects to `NEXT_PUBLIC_APP_URL/sign-in`. A delivery failure marks the invitation `send_failed`. Both outcomes are written to the admin audit log. | Default | Server |
| BR-2.6 | **Invitation links.** A signed-in user with a verified email who opens `/join/<token>` for a valid link receives an invitation (`source = link`) and becomes a participant. Any verified email is accepted; there is no domain restriction. | C-01 (revised 2026-12-02) | Server: `redeem_invitation_link` (SQL), `redeemInvitationLink`; client [JoinStudy.tsx](../src/components/study/JoinStudy.tsx) |
| BR-2.7 | Admins create links with an optional label (≤ 120 characters), an optional future expiry and an optional use limit (1–100000). The token is 32 random bytes; only its SHA-256 hash is stored, so the link URL is shown once at creation. | Owner 2026-12-02 | Server: [invitation-links.ts](../src/lib/study/invitation-links.ts), `invitationLinkInput` |
| BR-2.8 | A link admits no **new** participant once it is revoked, expired (server time, expiry instant exclusive) or used `max_uses` times, checked in that order. Concurrent redemptions are serialized by a row lock, so the use limit is never exceeded. | Owner 2026-12-02 | Server: SQL `redeem_invitation_link` (mirrored in `invitationLinkRejection`) |
| BR-2.9 | Redeeming with an email that already has an invitation (admin or earlier link) returns that invitation unchanged and consumes no use. So reopening a link works even after it expired or was revoked, and an admin decision on that email stays in force. | Owner 2026-12-02 | Server: SQL |
| BR-2.10 | Revocation is permanent and only stops new joins; participants who already joined keep their access and data. | Owner 2026-12-02 | Server |

## 3. Consent

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-3.1 | Consent requires all four confirmations and a typed name of 2 to 160 characters. | Spec A.2 | Server: consent route |
| BR-3.2 | Consent is stored against the current `study_config.consent_version`. Raising that version requires every participant to consent again. The version sent by the client is ignored. | Spec §5.2 | Server |
| BR-3.3 | Pre-study, assignment and Start all require accepted consent for the current version. | Spec §4 | Server |
| BR-3.4 | There is no Decline action, no assent workflow and no guardian-permission workflow yet. | R-05 pending | — |

## 4. Pre-study questionnaire

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-4.1 | Pre-study can be saved only after consent. It is stored against `study_config.pre_study_version`. | C-07 | Server |
| BR-4.2 | Field rules (pre-v2, C-20): every question is required and nothing is preselected:<br>• age: integer 6–120<br>• gender: one of the listed options ("prefer not to say" is an option)<br>• education, priorStudy, videoFrequency: one option each<br>• familiarity, languageComfort: 1–5, shown as radio rows<br>• major (≤ 120) and supportNeeds (≤ 500): text with at least 2 characters after trimming<br>The form marks every question with `*`, shows how many are answered, and scrolls to the first missing one. | C-20 (2026-12-06) | Client [QuestionFields.tsx](../src/components/study/QuestionFields.tsx); server `preStudyAnswers` |
| BR-4.3 | Each run has its own pre-study (owner 2026-12-06): a form belongs to run index = the participant's completed runs when it was saved (`form_responses.run_index`, migration 0006). Within a run, pre-study answers survive reservation expiry: a participant whose reservation lapses gets a new assignment without repeating pre-study. | C-07; owner 2026-12-06 | Server: `savePreStudy`, `getStatus`, `requestAssignment`; D `hasCurrentPreStudy` |
| BR-4.4 | Resubmitting pre-study within the same run overwrites that run's answers, even while an assignment is held. Earlier runs' answers are never changed. The spec's proposed lock is not implemented. | — | Server |
| BR-4.5 | Assignment requires a submitted pre-study of the current version **for the current run** (`PRE_STUDY_REQUIRED`). The assignment records the pre-study it used in `selector_metadata.preStudyResponseId`. | Spec §4; owner 2026-12-06 | Server |

## 5. Assignment and reservation

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-5.1 | A participant has at most one current assignment and at most one active attempt. | C-04 | Server: unique indexes |
| BR-5.2 | A combination is **eligible** when it is enabled, its current content version has at least one video, and it has a free slot. | Spec §6.3, §7.1 | Server |
| BR-5.3 | Quota formula:<br>• `held` = unexpired `reserved` or `retry_required` assignments + `active` assignments whose reservation is unexpired or whose attempt still holds a valid lease<br>• free slot ⇔ `completed + held < target_quota`<br>• expired reservations stop counting immediately by server time, even before cleanup runs | Spec §6.3 | Server: SQL |
| BR-5.4 | Selection uses **least-assigned-v1**: the eligible combination with the fewest `completed + held` wins. Ties go to fewer completed, then the lowest combination ID. | Owner 2026-12-01 | Server: [assignment-selector.ts](../src/lib/study/assignment-selector.ts) |
| BR-5.5 | Quota is rechecked atomically when the reservation is committed (`reserve_study_assignment`, with row locks). Two participants racing for the last slot cannot both get it. Balancing is best effort; quota is exact. | Spec §6.3 | Server: SQL |
| BR-5.6 | If the chosen combination fills or changes before the commit, selection reruns on fresh data, up to 10 rounds, and then returns `NO_CAPACITY`. | Spec §6.3 | Server |
| BR-5.7 | A repeated request returns the existing assignment instead of consuming another slot. A completed participant always gets back their completed assignment. | Spec §6.3 | Server: SQL |
| BR-5.8 | A reservation is a deadline to **start**: `STUDY_RESERVATION_DURATION_SECONDS` (1800 s = 30 min). The deadline is stored on the assignment. Refreshing, preparing or retrying never extends it; only an invalid attempt can (BR-9.6). The countdown is shown on the preparation screen and the final confirmation screen, where Start is disabled once it reaches zero. | C-06; owner 2026-12-02 | Server; client [Countdown.tsx](../src/components/study/Countdown.tsx) |
| BR-5.9 | A reservation that expires without a start is released. Coming back later runs selection again, which may pick a different combination. | C-06, C-07 | Server |
| BR-5.10 | Each assignment stores `selector_version` and the selection result in `selector_metadata`. Questionnaire answers are never stored there. | Spec §6.4 | Server |
| BR-5.11 | In production, `STUDY_ASSIGNMENT_MODE` must be `configured`. The first-eligible development stub cannot be used there. | Spec §6.4 | Server: [config.ts](../src/lib/study/config.ts) |

## 6. Preparation and readiness

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-6.1 | Before Start, the participant chooses a source: **cloud streaming** or a **local package** (the videos downloaded once into browser storage; source mode `zip` in data). Both are always offered, even on a good connection. A failed streaming check never blocks the local package. | C-15, C-16 (revised 2026-12-02) | Client/Server |
| BR-6.2 | Streaming readiness passes only when all of these hold:<br>• the browser can play every video's `mimeType` (exact codecs if the MIME type includes them)<br>• ≥ 64 KiB of the first video is downloaded<br>• measured throughput ≥ max(`STUDY_MIN_STREAM_MBPS` (2), highest video bitrate × `STUDY_STREAM_BITRATE_MARGIN` (1.5))<br>• every later video answers a range request | Spec §7.2; thresholds Proposed/Default | Client measures; server rechecks the evidence |
| BR-6.3 | Local package readiness passes when the package ID and video count match the assignment. On the client, every file has also passed the exact-size check, its integrity: every `sha256-chunks-v1` chunk digest (checked while downloading), or the whole-file `md5` from Drive (checked at the end; a mismatch restarts the file once) and the decode/duration check; duration may differ by at most max(2 s, 2 %). A response that is not the expected video type (for example Drive's HTML sign-in page) is rejected. A playlist whose videos lack exact sizes or chunk digests has no local package (`PACKAGE_UNAVAILABLE`); streaming remains available. | Spec §7.3, contract §C–D | Client verifies; server checks the evidence |
| BR-6.4 | The local package is downloaded on the preparation page, one video at a time, by a worker that writes to OPFS through sync access handles (current Chrome, Edge, Firefox and Safari); memory use is bounded by one chunk. An interrupted download keeps verified chunks and resumes with an HTTP range request: network errors are retried automatically up to 5 times per video with backoff, a failed chunk digest once; storage throttling (HTTP 429, or Drive's 403 quota or "automated queries" responses) stops with advice to wait or use streaming. The package must fit `NEXT_PUBLIC_STUDY_MAX_LOCAL_PACKAGE_BYTES` and the browser's free storage. There is no ZIP download, ZIP import, or in-memory fallback. | Default; contract §D | Client |
| BR-6.5 | A verified local package survives page reloads and invalid attempts in the same browser and is reused, never downloaded again: a package recorded as complete is restored after a size check; if every file is still stored but the record is missing, Preparation re-verifies the chunk digests on disk automatically, without network requests. Only one package is kept: starting a download deletes packages of other participants or content versions. It is deleted after completion. Streaming does not fill the local package. | Default | Client |
| BR-6.6 | Readiness evidence expires after `STUDY_READINESS_TTL_SECONDS` (120 s). It is renewed automatically when the participant presses Start. | Default | Server + client |
| BR-6.7 | An audio test and an explicit confirmation are required before moving on to the study screen. | Proposed (§7.4) | Client |
| BR-6.8 | Downloading the local package does not extend the reservation (BR-5.8). | C-06 | Server |
| BR-6.9 | Video URLs are built by the server from the stored source: `url` videos use their stored URL; `gdrive` videos use the Drive API download URL with `GOOGLE_DRIVE_API_KEY`. If any video of an assigned, not yet completed playlist has no buildable URL, status and package requests fail closed with `MEDIA_NOT_CONFIGURED`, and such a combination cannot be enabled. | Default; contract §C | Server |

## 7. Starting an attempt

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-7.1 | Start requires all of these:<br>• an unexpired reservation (or a `retry_required` assignment still before its deadline)<br>• current consent<br>• submitted pre-study<br>• passed, unexpired readiness for the chosen source and content version | Spec §8, C-06 | Server: `start_study_attempt` |
| BR-7.2 | The browser window must be at least 800 × 550 and support fullscreen. Start enters fullscreen before contacting the server. | Default / Proposed (§8.1) | Client |
| BR-7.3 | Each start creates a new attempt with an increasing attempt number. Its control version blocks stale tabs. The connection lease is `STUDY_CONNECTION_TIMEOUT_SECONDS` (20 s). | Spec §8 | Server |
| BR-7.4 | The **strict period** runs from Start until post-study is successfully submitted. | C-08 | Client + server |
| BR-7.5 | A valid run that started before the deadline may finish after it. | Proposed (§6.2) | Server |

## 8. Strict period: playback and invalidation

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-8.1 | Videos play automatically in the assigned order at 1×. The participant has no pause, seek, skip, speed, picture-in-picture or download controls. An unintended pause, seek or speed change (media keys, headphones removed, arrow keys) is reverted at once (play again, return to the last normal position, back to 1×) and logged as `playback_reverted`, without a warning or invalidation; only a failed revert invalidates [`unexpected-pause`, `seeking-detected`, `rate-changed`]. Only a developer-perspective admin controls playback (BR-1.11). | C-13 (clarified 2026-12-06) | Client `handlePause`, `handleSeeking`, `handleRateChange` |
| BR-8.2 | **Grace period** (C-09 revised 2026-12-06). Incidents fall into groups: **focus** (hidden page [`page-hidden`], window blur [`window-blurred`], focus lost found by a 500 ms `document.hasFocus()` poll, e.g. a macOS Space switch [`focus-lost`]), **fullscreen** [`fullscreen-exited`] and **network** (browser offline [`connection-lost`]).<br>• The first incident in a group pauses the video and shows a warning with a countdown of `STUDY_VIOLATION_GRACE_SECONDS` (5 s; network: `STUDY_NETWORK_GRACE_SECONDS`, 15 s), a flashing tab title and up to 3 quiet beeps while the page is not visible. Recovering in time resumes playback; events of the same action join the open incident.<br>• A second incident in the same group invalidates at once [`<reason>-repeat`]; not recovering in time invalidates [`not-recovered-<groups>`].<br>• `STUDY_VIOLATION_WARNINGS_PER_GROUP` (1; 0 restores immediate invalidation) sets the warning budget. The values are frozen per attempt in `policy_snapshot`.<br>• Leaving the page [`page-unloaded`] and reload [`page-reloaded`] still invalidate at once; media errors invalidate [`media-error`]. | C-09 (revised 2026-12-06) | Pure [violation-policy.ts](../src/lib/study/violation-policy.ts); client `StudyRuntime.tsx` |
| BR-8.3 | A stall in the middle of playback longer than `STUDY_MAX_BUFFERING_SECONDS` (5 s) invalidates [`buffering-timeout`]. Waiting for a video's first frames longer than `STUDY_MAX_STARTUP_SECONDS` (15 s) invalidates [`startup-timeout`]. | Proposed (§7.4) / Default | Client |
| BR-8.4 | Heartbeats run every `STUDY_HEARTBEAT_INTERVAL_SECONDS` (5 s) and renew the server lease. A failed heartbeat is retried. The client invalidates only when:<br>• the server rejects the attempt [`heartbeat-rejected`], or<br>• no heartbeat has succeeded for a full lease [`connection-lost`] | Spec §8.2 | Client + server |
| BR-8.5 | If the server stops hearing from a client, the attempt becomes invalid when its lease expires [`connection_timeout`]. This is applied on the participant's next request or by the cleanup job. | Spec §8.2 | Server |
| BR-8.6 | The "Leave site?" warning by itself does not invalidate. Actually leaving does, and the request is sent so that it outlives the page. | Default | Client |
| BR-8.7 | Partial viewing never resumes. Every retry starts from the first video with a new attempt and empty viewing telemetry. | C-10 | Client + server |
| BR-8.8 | **Before Start** (2026-12-06): the preparation page blocks a touch-only device, a browser without fullscreen or a window smaller than 800×550, and re-checks on resize (dev mode only warns) (C5). The confirmation screen requires a four-item checklist: Focus / Do Not Disturb on, distracting apps closed and audio checked, power connected, no other screen or desktop (C2). During playback the top bar shows the video number and the remaining minutes (C6). The invalid-attempt screen explains the reason in Vietnamese (C4). | Owner 2026-12-06 | Client `StudyFlow.tsx` (`deviceProblem`), `StudyRuntime.tsx` (`READY_CHECKLIST`, `invalidReasonMessage`) |

## 9. Consequences of invalidation

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-9.1 | The attempt's viewing telemetry is deleted at once, on the server and from the local queue. | C-11, Spec §8.3 | Server: `invalidate_study_attempt` |
| BR-9.2 | The participant, invitation, consent, pre-study and any saved post-study answers are preserved. | C-11 | Server |
| BR-9.3 | Late events for an invalid attempt are rejected and can never recreate deleted telemetry. | Spec §8.3 | Server |
| BR-9.4 | After the deadline update of BR-9.6: while the deadline is still in the future, the assignment becomes `retry_required` (same combination). Otherwise it is released, and the participant must be reassigned. | C-12 (revised 2026-12-02), Spec §6.2 | Server |
| BR-9.5 | The attempt row keeps its status, timestamp and a coarse reason code. Admins can see the code and it is exported. Whether to keep it at all is still under review. | Proposed; R-02 pending | Server |
| BR-9.6 | **Retry grace.** Each invalid attempt moves the deadline to max(deadline, min(deadline + `STUDY_RETRY_GRACE_SECONDS` (600), invalidation time + `STUDY_RESERVATION_DURATION_SECONDS` (1800))), at most `STUDY_RETRY_GRACE_LIMIT` (3) times per assignment (`assignments.retry_extensions`). This applies to every invalidation path, including lease timeouts. The values come from the attempt's `policy_snapshot`, so attempts started before 2026-12-02 keep the original deadline. The invalid-attempt screen shows the remaining retry time. | Owner 2026-12-02 (C-12 revised) | Server: SQL `study_retry_deadline` (migration 0003), mirrored in [reservation-policy.ts](../src/lib/study/reservation-policy.ts) |

## 10. Telemetry

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-10.1 | Accepted event types: `attempt_started`, `playing`, `playback_checkpoint`, `buffering_started`, `buffering_ended`, `video_ended`, `post_study_submitted`, and since 2026-12-06 `rule_warning` (`groups`, `reasons`), `rule_recovered` (`groups`, `recoveredAfterMs`) and `playback_reverted` (`kind`: pause, seek or rate). | Spec §9.2; C-09, C-13 (2026-12-06) | Server: validation |
| BR-10.2 | Every event has a unique ID and a per-attempt sequence. Reusing an ID or sequence with different content is rejected (`EVENT_CONFLICT`). An identical retry is a no-op. | Spec §9.2 | Server |
| BR-10.3 | Batches hold at most 100 events and 256 KiB. Events are accepted only while the attempt is active, its lease is valid and the control version matches. | Default | Server |
| BR-10.4 | The server acknowledges a contiguous watermark (`acceptedThrough`). The client keeps unacknowledged events in IndexedDB and retries them. | Spec §9.2 | Client + server |
| BR-10.5 | A `playback_checkpoint` (`videoId`, `mediaTime` ≥ 0) is recorded every `STUDY_PLAYBACK_SAMPLE_SECONDS` (1 s) of media time. These checkpoints are the viewing-coverage evidence (BR-11.2). | Default | Client; server validates the shape |
| BR-10.6 | No keystrokes, screen, camera, microphone or Clerk tokens are collected. The device summary (viewport, screen, language, user agent, time zone) travels in `attempt_started`. | Spec §9.2 | Client |

## 11. Opening post-study (verified viewing)

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-11.1 | Post-study opens only when the server has a `video_ended` for every assigned video, in increasing order and with no unexpected video. | C-14 | Server: SQL in `appendEvents` |
| BR-11.2 | **Viewing coverage.** For every video, the checkpoints must:<br>• start within `STUDY_MAX_COVERAGE_GAP_SECONDS` (5 s) of 0<br>• never move back by more than 0.25 s<br>• never jump forward by more than the gap<br>• end within max(gap, 2 % of the declared duration) of that duration<br>Otherwise the result is `VIEWING_COVERAGE_INCOMPLETE` and the attempt is invalidated [`coverage-incomplete`]. | Spec §7.4, §10.3 | Server: [viewing-coverage.ts](../src/lib/study/viewing-coverage.ts) |
| BR-11.3 | Before leaving playback, the client sends the whole telemetry queue, retrying transient failures for about 15 s. If it still fails, the attempt is invalidated [`telemetry-sync-failed`]. | Default | Client |
| BR-11.4 | Declared video durations must match the real media. Otherwise coverage, and therefore completion, fails. | Consequence of BR-11.2 | Data |

## 12. Post-study questionnaire

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-12.1 | Post-study can be saved only while the attempt is in `post_study` with a valid lease and a matching control version (`POST_STUDY_LOCKED` otherwise). | C-14 | Server |
| BR-12.2 | Field rules (post-v2, C-20): every question is required and nothing is preselected:<br>• seven 1–7 scales, shown as radio rows<br>• pace: 5 options<br>• technicalProblem, distraction: 3 options each<br>• helped and improve: text ≤ 1000 with at least 2 characters after trimming (no "none" shortcut) | C-20 (2026-12-06) | Client `PostStudyForm.tsx`; server `postStudyAnswers` |
| BR-12.3 | Each participant has one post-study record per form version and assignment. Saving again overwrites it and links it to the latest attempt. | Default | Server |
| BR-12.4 | The strict rules stay in force while answering (BR-8.2). | C-08 | Client |
| BR-12.5 | The server accepts drafts, but the client currently submits only the final answers. A preserved draft is not reopened after a retry. | Proposed (§8.4), not implemented | — |

## 13. Completion

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-13.1 | Completion requires all of these:<br>• the attempt is in `post_study` with a valid lease and a matching control version<br>• viewing coverage passes (BR-11.2)<br>• a `video_ended` for every video, in order<br>• client monotonic elapsed time **and** server wall-clock elapsed time are each ≥ total duration × `STUDY_MIN_PLAYBACK_RATIO` (0.9)<br>• a submitted post-study for this assignment and attempt<br>• a `post_study_submitted` event<br>• the acknowledged sequence equals the highest stored sequence (`SYNC_PENDING` otherwise) | Spec §10 | Server: `complete_study_attempt` + repository |
| BR-13.2 | Completion is atomic and idempotent. The attempt and assignment become `completed` in one transaction, and the slot counts toward quota exactly once. A repeated request returns the existing result. | Spec §10 | Server: SQL |
| BR-13.3 | Completion and invalidation are serialized by row locks, so only one of them wins. | Spec §10 | Server: SQL |
| BR-13.4 | **Repeat runs** (owner 2026-12-06, revising C-04): after a completed run, the same participant (email) may start another run, any number of times. The completion screen offers **Làm lại study**; the next run starts at the pre-study (consent is kept), then receives a new assignment chosen by the normal selector (it may repeat a playlist). Every completed run counts toward its combination's quota. Earlier runs, forms and telemetry are kept. | Owner 2026-12-06 | SQL `reserve_study_assignment` (migration 0006 no longer returns a completed assignment); client `StudyFlow.tsx`; D `demoAssign` |
| BR-13.5 | The client leaves strict mode only after the server confirms completion. If the confirmation is lost, it checks the server status and finishes. | A-20 | Client |

## 14. Background cleanup

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-14.1 | Every minute an external scheduler (cron-job.org) calls `/api/internal/study-cleanup` with `Authorization: Bearer <CRON_SECRET>`. A missing or wrong secret gets `401`. | Default | Server |
| BR-14.2 | Each run invalidates up to 100 attempts whose lease has expired [`connection_timeout`] and releases up to 100 expired reservations. | Spec §6.2, §8.2 | Server |
| BR-14.3 | The same reconciliation also runs on each request for that participant's own records, so correctness does not depend on the scheduler. | Default | Server |

## 15. Administration

| ID | Rule | Basis | Where |
| --- | --- | --- | --- |
| BR-15.1 | Admins can create combinations with a title (≤ 180 characters), a description (≤ 1000) and a non-negative quota. New combinations are **disabled** placeholders with no videos. | Spec §7.1, R-09 | Server |
| BR-15.2 | A combination with no videos in its current version cannot be enabled (`COMBINATION_NOT_READY`). Videos come from the counterbalanced generator (BR-15.8), from [import-media-combination.mjs](../scripts/import-media-combination.mjs) (media package contract §B), or from the older Record Web test import; there is no upload UI. | Spec §7.1 | Server |
| BR-15.3 | A quota cannot go below `completed + held` (`QUOTA_BELOW_CURRENT_USAGE`). This check counts every `active` assignment regardless of lease. | Proposed (§6.3) | Server |
| BR-15.4 | Disabling a combination stops new assignments without changing the content of existing ones. Assignments are pinned to a content version. | Spec §7.1 | Server |
| BR-15.5 | Invitations, combination changes and exports are written to the admin audit log. | Spec §11.3 | Server |
| BR-15.6 | Exports (CSV/JSON) identify participants only by pID plus `invitation_source` (`admin` or `link`). They include assignments, attempts, forms, telemetry, combinations and versions. Consents and readiness results are not exported. The email-to-pID mapping is visible only in the live admin pages. | Spec §11.3; owner 2026-12-02 | Server: [export.ts](../src/lib/study/export.ts) |
| BR-15.7 | In CSV exports, cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with `'` so spreadsheets do not run them as formulas. | Spec §11.3 | Server |
| BR-15.8 | On the combinations page, "Tải danh sách video từ Drive" lists the videos directly inside `GOOGLE_DRIVE_MEDIA_FOLDER_ID` (not trashed, sorted by name) with duration, size and readiness. Only MP4/WebM files for which Drive reports size, MD5 and duration can be picked. Missing configuration gives `DRIVE_NOT_CONFIGURED`. | Owner 2026-12-02; contract §A2 | Server: [drive.ts](../src/lib/study/drive.ts); client [CounterbalancePanel.tsx](../src/components/admin/CounterbalancePanel.tsx) |
| BR-15.9 | The admin picks k videos (2 ≤ k ≤ 5; pick order gives labels A, B, …) and enters the expected participants M (1–100 000). The design has **K = f(k) = k!** groups, one per ordering in lexicographic order (A→B→C, A→C→B, …), each with quota **⌈M / K⌉**. The page previews k, K, quota, total capacity, viewing time per participant and every ordering, and warns when M < K (some orderings get nobody) or K does not divide M (groups differ by one). | Owner 2026-12-02 (revises C-03) | Pure: [counterbalance.ts](../src/lib/study/counterbalance.ts); server rechecks |
| BR-15.10 | "Tạo K combination" re-reads the folder, rejects videos that left it or are not ready (`INVALID_DESIGN`, `DRIVE_VIDEO_NOT_READY`), and creates in one transaction a `counterbalance_designs` row and K **enabled** combinations titled `<design> · G<n>: A→C→B`, each with one content version of k `gdrive` videos carrying Drive's MD5 as integrity. | Owner 2026-12-02 | Server: SQL migration 0005 |
| BR-15.11 | Generation never changes other combinations. Combinations that were already enabled stay in assignment until an admin disables them; the panel warns how many are enabled. Least-assigned selection (BR-5.4) spreads participants evenly over the enabled groups. | Owner 2026-12-02 | Server |
| BR-15.12 | A Drive file has the same `videoId` in every group and design (UUID derived from `gdrive:<fileId>`). Designs are exported (`counterbalanceDesigns`) with their label-to-file mapping; each generated combination records `design_id`, `design_group` and `design_order`. Generation is written to the audit log. | Default | Server |
| BR-15.13 | **Participant progress and live session** (owner 2026-12-06): the participant detail page shows the current step (invited → consent → pre-study → playlist → watching → post-study → completed), the run number, every run with its result, and the current session: attempt, video and media time from the latest checkpoint, lease left, last event and the 20 newest events. It polls every 3 s; latency is about one telemetry flush (5 s). | Owner 2026-12-06 | Server: `adminParticipantLive`, pure [admin-participants.ts](../src/lib/study/admin-participants.ts) (`progressStep`, `latestPlayback`); C [AdminParticipantLive.tsx](../src/components/admin/AdminParticipantLive.tsx) |
| BR-15.14 | **Active sessions** (`/admin/sessions`): participants holding an unexpired reservation (preparing) or in a live attempt (watching, post-study), refreshed every 5 s. | Owner 2026-12-06 | Server: `adminSessions` |
| BR-15.15 | **Admin actions on a participant** (permission `participants:manage`, each audited):<br>• **Reset the current run**: the live attempt is invalidated (`admin_reset`, telemetry purged as in BR-9.1) and the current assignment released (quota slot freed). Consent, the run's pre-study and completed runs are kept, so the participant can take a new playlist without a new pre-study.<br>• **Assign a combination**: refused while an attempt is live (`ATTEMPT_ACTIVE`) or without the current run's pre-study (`PRE_STUDY_REQUIRED`); otherwise the current assignment is released and the chosen combination reserved with quota enforced (`NO_CAPACITY`), `selector_version = 'admin-manual-v1'`. Release and reservation commit together.<br>• **Extend the reservation** (+30 min): only an unexpired `reserved`/`retry_required` reservation (`NO_RESERVATION`); an admin exception to BR-5.8.<br>• **Mark as test data** (`participants.is_test`): exports leave test participants out unless `includeTest=1`. Test runs still count toward quota. | Owner 2026-12-06 | SQL `admin_reset_participant_run`, `admin_assign_combination`, `admin_extend_reservation` (migration 0008); Server `adminParticipantAction`, `adminExport`; D `demoAdminParticipantAction` |
| BR-15.16 | **Audit log** (`/admin/audit`): the 300 newest admin actions with actor, target and details. | Owner 2026-12-06 | Server: `adminAuditLog` |
| BR-15.17 | **Participant names for admins** (owner 2026-12-06): the participant list, the active sessions page and the participant detail show a name: the one typed in the consent step (`consents.typed_name`; the pre-study form has no name field), otherwise one derived from the email's local part. Each row has an edit icon that opens the participant detail. Names appear only in admin views, never in exports. | Owner 2026-12-06 | Pure `participantDisplayName` in [admin-participants.ts](../src/lib/study/admin-participants.ts); `adminParticipants`, `adminSessions`, `adminParticipantLive`; C `ParticipantCell`, `EditLink` in [AdminView.tsx](../src/components/admin/AdminView.tsx) |

## 16. Configuration values

Set by environment variable. Defaults are in [config.ts](../src/lib/study/config.ts). Changing a value affects new reservations and attempts only; values already stored are not rewritten.

| Variable | Default | Rule |
| --- | --- | --- |
| `STUDY_RESERVATION_DURATION_SECONDS` | 1800 | BR-5.8 (confirmed 30 minutes, C-06); also the cap of BR-9.6 |
| `STUDY_RETRY_GRACE_SECONDS` | 600 (0 disables) | BR-9.6 |
| `STUDY_RETRY_GRACE_LIMIT` | 3 (0 disables) | BR-9.6 |
| `STUDY_HEARTBEAT_INTERVAL_SECONDS` | 5 | BR-8.4 |
| `STUDY_CONNECTION_TIMEOUT_SECONDS` | 20 (must exceed the heartbeat interval) | BR-7.3, BR-8.4, BR-8.5 |
| `STUDY_TELEMETRY_FLUSH_SECONDS` | 5 | BR-10.4 |
| `STUDY_PLAYBACK_SAMPLE_SECONDS` | 1 | BR-10.5 |
| `STUDY_MAX_BUFFERING_SECONDS` | 5 | BR-8.3 |
| `STUDY_MAX_STARTUP_SECONDS` | 15 | BR-8.3 |
| `STUDY_VIOLATION_GRACE_SECONDS` | 5 | BR-8.2 (focus and fullscreen) |
| `STUDY_NETWORK_GRACE_SECONDS` | 15 | BR-8.2 (network) |
| `STUDY_VIOLATION_WARNINGS_PER_GROUP` | 1 (0 = invalidate at once) | BR-8.2 |
| `STUDY_MAX_COVERAGE_GAP_SECONDS` | 5 (must exceed the sample interval) | BR-11.2 |
| `STUDY_READINESS_TTL_SECONDS` | 120 | BR-6.6 |
| `STUDY_READINESS_SAMPLE_BYTES` / `_TIMEOUT_SECONDS` | 1 MiB / 15 | BR-6.2 |
| `STUDY_STREAM_BITRATE_MARGIN` / `STUDY_MIN_STREAM_MBPS` | 1.5 / 2 | BR-6.2 |
| `STUDY_MIN_PLAYBACK_RATIO` | 0.9 | BR-13.1 |
| `STUDY_ASSIGNMENT_MODE` | `development-stub` (production requires `configured`) | BR-5.4, BR-5.11 |
| `NEXT_PUBLIC_STUDY_MAX_LOCAL_PACKAGE_BYTES` | 4 GiB | BR-6.4 |
| `GOOGLE_DRIVE_API_KEY` | unset (required once any `gdrive` video is used) | BR-6.9 |
| `GOOGLE_DRIVE_MEDIA_FOLDER_ID` | unset (required for the design generator) | BR-15.8 |
| `STUDENTWEB_ADMIN_DEV_MODE` | unset | BR-1.9: debug mode for admins only; allowed in production |
| `STUDENTWEB_DEV_MODE` / `STUDENTWEB_DEV_DATABASE_HOST` | unset (refused in production) | Developer debug mode, not a study rule: see [dev-mode.md](dev-mode.md). It can bypass the client triggers of BR-8.2/BR-8.3 and autofill forms; server rules are unchanged. |

Thresholds other than the 30-minute reservation still need calibration with real study media.

## 17. Maintaining this file

When a change adds, removes or alters a rule above, update the rule here and the matching row in [implementation-status.md](implementation-status.md) in the same change. Keep rule IDs stable; mark a removed rule as removed rather than reusing its ID.
