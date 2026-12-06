# Student Web — Agent Persistent Memory

This file is the persistent memory for agents working on **Student Web**. It records the current phase, decisions, environment state, known gotchas, and next steps. The spec-versus-code matrix lives in [document/implementation-status.md](document/implementation-status.md). Keep this file short and link to that matrix rather than copying it.

Last updated: 2026-12-06 (developer debug mode on branch `feat/dev-mode`, not merged).

---

## 1. Project Snapshot

- **Purpose:** participant and administrator website for a remote HCI user study. Invited participants watch an assigned playlist ("combination") of recorded lectures and answer pre-study and post-study questionnaires, while the site collects telemetry.
- **Sibling project:** `../recordweb` is the teacher recording app. It is an independent git repository, with its own Vercel project and database. Student Web only reads processed media through versioned metadata and never depends on Record Web tables.
- **Stack:** Next.js 16.4.5 (App Router; read `node_modules/next/dist/docs/` before writing code), React 19.3, TypeScript, Clerk 7.9, Neon PostgreSQL through `@neondatabase/serverless` (HTTP driver), and `idb-keyval`. The ZIP libraries were removed with the ZIP flow. Styling uses vanilla CSS and CSS Modules.
- **Repository:** GitHub `caoquanghung/Studentrecordweb` (**public**: never commit secrets), branch `main`. Every `.env*` file is git-ignored, including `.env.example` (untracked since 2026-12-01). The variable list lives in `note/config.md` §3.
- **Hosting:** Vercel project `studentweb` (team `coannoacs-projects`, Hobby plan) at <https://studentweb-ruddy.vercel.app>, backed by the Neon database `studentweb-db`.
- **Languages:** English for code, comments, tests, and documents. Participant- and admin-facing UI copy is Vietnamese.

## 2. Document Authority

Resolve conflicts in this order:

1. [document/student-web-specification.md](document/student-web-specification.md) v1.3 (2026-12-02: C-01 revised for invitation links): product and protocol source of truth. Owner decisions C-01…C-19 are **confirmed**; everything labelled **Proposed** still needs review.
2. [document/student-web-technical-design.md](document/student-web-technical-design.md) v0.2: implementation design.
3. [document/implementation-status.md](document/implementation-status.md): what the code actually does. Update it whenever a row's status changes.
   - [document/business-rules.md](document/business-rules.md): the enforced rules (BR-x.y), grouped by workflow stage. Update it whenever a rule changes.
4. [note/config.md](note/config.md): deployment, environment state and resource identifiers.

Historical inputs: `../docs/project_specification.md` (original brief, outside this repo). The raw requirement notes, the v0.1 use-case specification and its diagram were removed on 2026-12-06 as superseded (still in git history).

The v0.1 use-case specification contradicted the spec in the following ways. Do not reintroduce its behavior:

- **ZIP and the speed gate:** v0.1 says ZIP cannot bypass the speed gate. v1.2 allows ZIP without streaming-level bandwidth (C-15, C-16).
- **Resume:** v0.1 resumes from checkpoints. v1.2 never resumes; every interruption requires a full replay (C-10).
- **Visibility changes:** v0.1 tolerates them. v1.2 invalidates immediately on tab switch, minimize, reload, or fullscreen exit (C-09).
- **Rewards:** v0.1 includes reward QR, payment, and thank-you emails. v1.2 defers them (C-19).

## 3. Key Invariants & Decisions

1. **Concurrency in the database:** quota, start, invalidation, purge, and completion are PostgreSQL functions in [database/migrations/0001_initial_study.sql](database/migrations/0001_initial_study.sql), each invoked by one query. Never replace them with process-local locks. Never hold a transaction open while waiting for a participant.
2. **Reservations are persisted state:** the 30-minute reservation (`STUDY_RESERVATION_DURATION_SECONDS=1800`) is a deadline to *start*. Refreshing, downloading the local package, or retrying never extends it. A valid run that started before the deadline may finish after it.
3. **Strict period:** it runs from Start Study through successful post-study submission. Any interruption invalidates the attempt, deletes its viewing telemetry, and requires a full replay. Consent, pre-study, and saved post-study answers are preserved.
4. **Stale writes:** late events for an invalid attempt are rejected and can never recreate purged telemetry.
5. **Fail closed:** production requires Clerk, the database, and `STUDY_ASSIGNMENT_MODE=configured`. The development stub is rejected in production builds.
6. **Media placement:** large media never goes through PostgreSQL or JSON bodies. The media module hands over a manifest per [document/media-package-contract.md](document/media-package-contract.md) (owner-agreed 2026-12-02). The DB stores provider plus Drive file ID or URL, never a keyed URL; the server builds Drive URLs with `GOOGLE_DRIVE_API_KEY`. The local package is a one-time download into OPFS by `public/workers/package-download.js` (no ZIP, no Blob fallback; C-15 and C-16 revised, spec v1.4).
7a. **Counterbalanced designs (owner decision 2026-12-02, revises C-03/C-05):** admins generate full counterbalanced designs from the Drive media folder (`GOOGLE_DRIVE_MEDIA_FOLDER_ID`): k picked videos (2–5) give k! enabled combinations, quota ⌈M/k!⌉, integrity = Drive MD5 (no download at generation). Generation never disables other combinations; the admin does that manually. Logic in `src/lib/study/counterbalance.ts`. Verified 2026-12-02: listing a public Drive folder with the restricted API key works (files inherit the folder's link sharing), and downloaded bytes match Drive's MD5. Owner how-to: [document/drive-media-guide.md](document/drive-media-guide.md).
7. **Assignment algorithm (owner decision 2026-12-01):** `least-assigned-v1` picks the eligible combination with the fewest completed + held runs (ties: fewer completed, then lowest ID). It lives behind the `CombinationSelector` interface in [src/lib/study/assignment-selector.ts](src/lib/study/assignment-selector.ts); `requestAssignment` only gathers snapshots and reserves, with up to 10 re-selection rounds. Swap algorithms there, never inside the quota SQL. Balancing is best effort under concurrency; quota is exact. Selectors must not copy pre-study answers into `selector_metadata`.
8. **Admin provisioning:** an admin is identified by a signed Clerk claim `appRole: "admin"` or by `app_users.role = 'admin'`. There is no public admin signup. Admins opening `/` are redirected to `/admin`; `/?preview=participant` shows the participant view.
9. **Migrations:** `0001_initial_study` is applied to the hosted database and must not be edited. Add new ordered migrations, and never auto-migrate an unknown database.

## 4. Environment & Configuration State

| Item | State (2026-12-02) |
| --- | --- |
| Vercel deployment | Deployed (Hobby), Git-triggered from `main`. Latest: 2026-12-02, commit `336f954`. |
| Neon `studentweb-db` | Schemas `0001`, `0002` and `0003` applied and verified. `.env.local` points at the **same** database as Production. |
| Clerk | Configured. Vercel has both Clerk keys (secret: Production; publishable: all environments), and the hosted `/sign-in` renders Clerk. `.env.local` also has keys. Preview has no Clerk secret key. `note/config.md` matches. |
| First admin | Provisioned: one `app_users` row has role `admin` (checked 2026-12-02). |
| Cleanup scheduler | cron-job.org job `studentweb cleanup` calls `/api/internal/study-cleanup` every minute (verified `200`). `CRON_SECRET` is Sensitive (unreadable); rotating it means updating Vercel, redeploying, and updating the job header. |
| Test content | One Record Web combination (2 videos, 23 s), disabled, quota 0. |
| Demo mode | Non-production only, used when Clerk or the database is unconfigured. State is in memory and lost on restart. |

## 5. Current State & Progress

- [x] Participant lifecycle: invitation gate, consent, pre-study, atomic reservation, cloud and local-package readiness, strict fullscreen playback, heartbeat/lease, invalidation with purge, post-study, and idempotent completion.
- [x] Admin: invitations, combinations and quota, participant list and detail, CSV/JSON export, audit log.
- [x] Deployment, database migration, and test-content import script.
- [x] Unit tests (9 files, 36 tests, passing 2026-12-01) and 2 demo-mode E2E tests (last recorded run).
- [x] Assignment selector interface and the owner's `least-assigned-v1` algorithm (deployed 2026-12-02).
- [ ] Post-study draft autosave and reuse after a retry.
- [x] Developer debug mode ([document/dev-mode.md](document/dev-mode.md)): per-rule bypass of client invalidation triggers, debug panel, form autofill for agents (branch `feat/dev-mode`, 2026-12-06). Server checks unchanged.
- [x] Local package: worker download into OPFS with resume and per-chunk verification, restore after reload, cleanup (branch `feat/local-package-download`, not merged; migration 0004 not applied to production).
- [ ] Consent Decline action; assent and guardian flow (awaiting owner R-05).
- [ ] Questionnaire fields aligned with Appendices B/C.
- [ ] Admin: resend/revoke, consent visibility, pagination, identity export.
- [ ] Database race tests run against an isolated database (only 2 of the planned scenarios exist).
- [ ] Authenticated end-to-end cloud and local-package runs on real media; Drive load test with a real lecture over 100 MB.

Full detail: [document/implementation-status.md](document/implementation-status.md).

## 6. Known Gotchas

- **Drive throttling (2026-12-02):** after about 50 `alt=media` requests from one IP, Google returned 403 with an HTML "automated queries" page while metadata still worked. A private Drive file returns 200 with an HTML sign-in page. Browsers cannot read Drive's `Content-Range`. `drive.usercontent.google.com` is blocked (403) for cross-site browser requests. Drive exposes MD5 but no SHA-256.
- **`storage.persist()` in Firefox** prompts the user and settles only after they answer; never await it before work starts.
- **Playwright WebKit** does not run on this macOS 14 machine (`Unknown setting: PushAPIEnabled`), so Safari behavior is unverified. Firefox and Chromium are installed for Playwright.
- **`study_config` columns:** the timing and assignment-mode columns are unused at runtime; environment variables govern them. Only the consent and form version columns are read.
- **Idempotency keys:** the `idempotency_keys` table exists but is unused, and client `idempotencyKey` fields are ignored. Duplicate safety comes from state checks.
- **Failed invitation delivery:** an invitation in `send_failed` cannot bootstrap, even though the email is authorized.
- **Invalidation reasons are retained:** they are stored and exported (for example `page-hidden`, `window-blurred`). Retention is still owner review item R-02.
- **Demo E2E vs `.env.local`:** since `.env.local` gained Clerk keys, `npm run test:e2e` hangs (the dev server goes through Clerk instead of demo mode). Empty values in `process.env` win over `.env.local`, so run demo mode with `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY= CLERK_SECRET_KEY= DATABASE_URL=`; the Playwright config does not do this yet.
- **Local runs hit production:** `.env.local` points at the production database and does not set `STUDY_ASSIGNMENT_MODE`, so a plain `npm run dev` writes real data and uses the development stub selector. Use a Neon branch and `STUDY_ASSIGNMENT_MODE=configured` for realistic tests.
- **Hot path identity:** heartbeat and telemetry routes use `runSessionApi` / `getSessionContext` (session only). Do not move them back to `runApi`: that path calls Clerk `users.getUser` and writes `app_users`/`invitations`/`participants` on every request, which risks Clerk rate limits with many concurrent participants.
- **Readiness TTL:** server readiness evidence lasts 120 s; `StudyRuntime.start()` refreshes it after entering fullscreen. Demo mode ignores the TTL, so demo runs cannot reveal TTL regressions.
- **Testing unload in demo E2E:** demo identity comes from the `x-studentweb-demo-email` header that Playwright injects; `keepalive` requests sent while a page unloads do not carry it (and Playwright does not report them). Test unload invalidation with the default `student.demo@example.com` identity.
- **Web Workers and Turbopack:** `new Worker(new URL('./x.ts', import.meta.url))` is emitted as a raw `.ts` asset, not compiled. Workers live as self-contained JS in `public/workers/` (see `package-download.js`, tested in Node with an in-memory file system).
- **Demo fixture durations:** the demo videos (MDN `flower.mp4`) are 5.055 s long, so fixtures declare 5 s. With the viewing coverage check, declared durations must match the media or completion fails.
- **Invitation links verified (2026-12-02):** manual end-to-end test with real Clerk on the Neon branch `test-invitation-links` (expires 2026-12-09) passed. Production was migrated to 0002 and deployed on 2026-12-02.
- **Retry grace (2026-12-02):** migration `0003_retry_grace.sql` is applied to production (dry run in a rolled-back transaction first, no Neon-branch test); it was generated from the 0001 function bodies, so any later change to those three functions must start from 0003, not 0001.
- **Any database the app runs against needs migration 0002:** the code queries `invitations.source` and `invitation_links` (production already has it; a new Neon branch inherits it from `main`). Clerk sign-up must be public, or link users cannot create accounts.
- **Demo status for uninvited users** returns `invited: false` (like production) instead of throwing; the join and not-invited screens depend on it.
- **Dev mode guard (2026-12-06):** `STUDENTWEB_DEV_MODE=true` throws in production builds and Vercel Production, and with any `DATABASE_URL` unless `STUDENTWEB_DEV_DATABASE_HOST` repeats its host. The owner's shell exports `DATABASE_URL`, which overrides `.env.local`; unset it (`env -u DATABASE_URL`) for demo-mode runs. Demo mode invites only `student.demo@example.com`, so header-injected emails see the not-invited screen.
- **Dev mode on production data (owner decision 2026-12-06):** the owner chose to run dev mode locally against the production Student Web database instead of a Neon branch. The confirmation lives in the git-ignored `.env.development.local` (loaded by `next dev` only). Dev runs write real rows: assignments and completions count toward quota and `least-assigned-v1` balancing, and they appear in admin lists and exports. They are marked `attempts.policy_snapshot.devMode = true` and form `timing.devAutofill = true`. Clean or exclude them before real data collection. The shell `DATABASE_URL` seen in Claude sessions points at another branch of the same Neon project (`ep-plain-paper…`), which makes the guard refuse to start.
- **Repeat runs, admin participation, admin debug mode (owner 2026-12-06):** C-04 revised. A participant may do the study again after completing; each run has its own pre-study (`form_responses.run_index` = completed runs at save time) and a new assignment; consent is kept. Admins participate without an invitation (self-issued invitation, `source = 'admin'`). `STUDENTWEB_ADMIN_DEV_MODE=true` gives admins the debug mode in production. Migration `0006_repeat_runs.sql` must be applied right before or after deploying the code: the old code's pre-study `ON CONFLICT` needs the index 0006 drops. `getStatus().completed` means only "latest assignment completed".
- **Admin grants (owner 2026-12-06, BR-1.10):** admins add/remove admins by email at `/admin/admins`. `configuredIdentity` and `proxy.ts` read table `admin_grants` (migration 0007), so 0007 must be applied before that code is deployed or every authenticated request fails. Migrations 0006, 0007 and 0008 were applied to production on 2026-12-06; `main` at `12aac5b` is deployed. `STUDENTWEB_ADMIN_DEV_MODE` is not yet set on Vercel (owner to add it in the dashboard and redeploy).
- **Admin participant tools (owner 2026-12-06, BR-15.13–15.16):** live progress view, sessions page, reset current run, manual assignment (quota enforced), +30 min extension, `participants.is_test` (exports exclude test participants by default), audit page. Migration 0008 adds three SQL functions and `is_test`; the new code reads `is_test`, so 0008 (and 0007) must be applied before deploying.
- **Dev-mode test perspectives (owner 2026-12-06, BR-1.11):** Start requires choosing participant (real rules) or developer (client bypass + server skips coverage and the playback ratio via `policy_snapshot`). Developer runs auto-mark the participant `is_test` but still count toward quota (excluding them is deferred: needs SQL).
- **Session UX decisions (owner 2026-12-06, spec C-09 revised, C-13 clarified, C-20 new; plan in `document/plans/study-session-ux.md`, untracked):** all questions required, no preselected answers, real text (≥ 2 chars), radio scales, forms `pre-v2`/`post-v2` (migration 0009); first incident per group (focus/Space switch, fullscreen, offline) gets a grace period (5 s, offline 15 s) with warning, tab-title flash and beep, second incident invalidates; unintended pause/seek/rate is silently reverted (only developer-perspective admins control playback); also C2 pre-start checklist, C4 specific invalid reason, C5 early device check, C6 session progress, C7 accessibility.
- **Session UX implementation (2026-12-06, branch `feat/session-ux`):** migration `0009_form_v2.sql` (forms pre-v2/post-v2) must be applied before deploying, or v1 answers keep counting while the client sends v2 shapes. The warning flow lives in `violation-policy.ts` (pure) + `StudyRuntime.tsx`; e2e specs must wait for `ready-checklist` before ticking it, and wait for "Bạn vẫn giữ suất" (server response) before ending a test that invalidates. The manual macOS/Windows focus matrix is still owed.
- **Preview deployments:** they have no database connection by design. Do not point database race tests at the production-connected database.

## 7. Immediate Next Steps

1. Test an email invitation and an invitation link end to end on the hosted site.
2. Create an isolated test database and run `npm run test:db`.
3. Enable a combination with real content and test an assignment and a full playback end to end.
4. Implement post-study draft autosave and prefill (spec §8.4, A-16).
5. Obtain owner decisions on R-01…R-11 (consent and assent, form wording, lecture topics, thresholds, retention) before collecting real data.
