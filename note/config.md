# Student Web Configuration Guide

Updated: 2026-12-02 (Asia/Ho_Chi_Minh), after deploying `main` at commit `336f954`.

This guide describes the existing deployment and the configuration still needed. The status below reflects the setup verified on this date. Resource identifiers are listed in [Section 1.1](#11-resources). (It replaces the former `note/vercel-deployment.md`.)

## 1. Current status

| Area | Status | Configuration |
| --- | --- | --- |
| Website URL | Done | <https://studentweb-ruddy.vercel.app> |
| Vercel project | Done | `studentweb`, team `coannoacs-projects`, Hobby plan |
| Git connection | Done | <https://github.com/caoquanghung/Studentrecordweb>; repository root `./` |
| Build settings | Done | Next.js, Node `24.x`, `npm ci`, `npm run build`, default output directory |
| Deployment | Done | Git-triggered from `main` on push. Latest: 2026-12-02, commit `336f954` (assignment selector, study runtime fixes, invitation links, search-engine exclusion) |
| Neon | Done | Separate Free resource `studentweb-db`, connected to Production and Development |
| Database schema | Partial | `0001_initial_study`, `0002_invitation_links` and `0003_retry_grace` (2026-12-02) applied and verified. `0004_media_sources` and `0005_counterbalanced_designs` applied to production on 2026-12-02 after a rolled-back dry run |
| Application URL variable | Done | `NEXT_PUBLIC_APP_URL=https://studentweb-ruddy.vercel.app` in Production |
| Test videos | Prepared | Two Record Web composites imported into a disabled playlist with quota `0` |
| Clerk | Done | Both keys are set in Vercel: the secret key for Production, the publishable key for all environments. The hosted `/sign-in` page renders Clerk. Local `.env.local` also has keys. |
| First administrator | Done | One `app_users` row has role `admin` (checked 2026-12-02). Add more admins as described in Section 2.3 |
| Scheduled cleanup | Done | cron-job.org job `studentweb cleanup` calls the endpoint every minute; first runs returned `200` (2026-12-01). See Section 7. |
| Assignment algorithm | Done | `least-assigned-v1`, deployed 2026-12-02. No combination is enabled yet, so assignment returns `NO_CAPACITY`. See Section 5 |
| Invitation links | Done | Deployed 2026-12-02. Needs Google sign-in and public sign-up in Clerk (Section 2.2) |
| Real study content/forms | Pending before data collection | Approve final media, consent and questionnaire versions |

The next steps toward real data collection are an enabled combination with processed study media and approved forms (Section 4 and the last checklist items).

### 1.1 Resources

| Resource | Identifier |
| --- | --- |
| Vercel dashboard | <https://vercel.com/coannoacs-projects/studentweb>; the local directory is linked through the ignored `.vercel/project.json` |
| Neon database | `studentweb-db`, Free plan through the Vercel Marketplace, resource ID `store_vS2TFDptWQHUHWgy`: <https://vercel.com/coannoacs-projects/~/stores/integration/store_vS2TFDptWQHUHWgy>. The integration manages `DATABASE_URL` and related variables for Production and Development; its Neon Auth variables are unused (the app uses Clerk). |
| Local connection files | `.env.local` (synchronized from Vercel Development, same database as Production) and `.env.neon.local` (provisioning snapshot); both git-ignored |
| Deploy inputs | `.vercelignore` excludes `.env*`, `note/`, `document/`, `tests/`, test output and build caches from deployments |

No database or Clerk credentials were copied from Record Web, and the Record Web project was not changed.

## 2. Clerk configuration

Clerk is configured (see Section 1). This section remains as the reference procedure for rotating keys, adding keys to another environment, or moving to a Clerk production instance.

### 2.1 Choose the Clerk application and environment

Choose either a separate Clerk application for Student Web or explicitly reuse Record Web's application. No Record Web Clerk keys have been copied into Student Web.

For the currently selected `*.vercel.app` URL, use a Clerk **development instance** and its matching `pk_test_...` / `sk_test_...` keys for testing. Clerk documents hosted preview domains as a development-key option. [Clerk environments](https://clerk.com/docs/guides/development/managing-environments).

Clerk's production-instance setup requires a domain you own and DNS records you can configure; `*.vercel.app` does not meet that requirement. Using the Vercel URL remains the owner's current testing choice. A later Clerk production rollout will need the corresponding domain setup. [Clerk on Vercel](https://clerk.com/docs/guides/development/deployment/vercel).

Vercel's **Production deployment environment**, Next.js `NODE_ENV=production`, and a **Clerk production instance** are separate concepts. Do not enable Student Web demo identity or change `NODE_ENV` to make hosted authentication work.

### 2.2 Add the keys and redirect configuration

1. In Clerk Dashboard, select the intended application and instance. Enable email sign-in and email verification. For invitation links (spec v1.3), also enable **Google** as a social connection so participants can sign in with Gmail, and keep **sign-up mode public** (not *Restricted*): a restricted instance only lets emails with a Clerk invitation create accounts, which blocks link participants.
2. Copy both API keys from that same instance.
3. In [Vercel project settings](https://vercel.com/coannoacs-projects/studentweb/settings/environment-variables), add the variables below to the intended environment.
4. Configure the matching site/redirect settings in Clerk for the selected instance.
5. Redeploy Student Web after adding or changing keys. The publishable key is used during the Next.js build. [Clerk deployment guidance](https://clerk.com/docs/guides/development/deployment/production).

```env
# Hosted testing on the current Vercel URL; replace the key placeholders.
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_REPLACE_WITH_YOUR_KEY
CLERK_SECRET_KEY=sk_test_REPLACE_WITH_YOUR_KEY
NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in
NEXT_PUBLIC_APP_URL=https://studentweb-ruddy.vercel.app

# Keep these values on the hosted deployment.
STUDENTWEB_DEMO_MODE=false
STUDY_ASSIGNMENT_MODE=configured
```

Configure local keys in the existing ignored `studentweb/.env.local`. Use `NEXT_PUBLIC_APP_URL=http://localhost:3000` locally. Preserve the existing Neon variables; do not overwrite this file with `.env.example` now that it contains a real connection.

The server requires a verified **primary email address**. Student participation also requires an invitation in Student Web's own database; sharing Clerk identity with Record Web does not automatically grant study access.

### 2.3 Create the first administrator

The simplest initial path is the Student Web database role:

1. Sign in using the intended administrator's verified email.
2. Visit the app so its authenticated API request creates the `app_users` row. An uninvited account can reach this identity step without being admitted as a participant.
3. In the **Student Web** Neon SQL editor, find that account:

```sql
SELECT id, email, role
FROM app_users
WHERE normalized_email = 'admin@example.com';
```

4. Replace both placeholders below with the verified values, then update that exact account. Expect one returned row.

```sql
UPDATE app_users
SET role = 'admin', updated_at = NOW()
WHERE id = 'user_REPLACE_WITH_THE_CLERK_USER_ID'
  AND normalized_email = 'admin@example.com'
RETURNING id, email, role;
```

5. Refresh the app and open `/admin`.

An alternative is a trusted signed session claim. The role parser accepts `appRole` at the top level or under `metadata`, `publicMetadata`, or `public_metadata`. Setting Clerk public metadata alone is insufficient unless the value is included in the session token. A minimal Clerk session customization is:

```json
{
  "appRole": "{{user.public_metadata.appRole}}"
}
```

Then set the intended user's public metadata to `{"appRole":"admin"}` and refresh the session. Configure this under session-token customization, not merely a separate unused JWT template. [Clerk session-token customization](https://clerk.com/docs/guides/sessions/customize-session-tokens).

If Clerk is shared with Record Web, prefer the Student Web database role for the first administrator: Record Web uses its own `user`/`developer` role values. Do not replace shared role metadata just to grant Student Web administration.

## 3. Environment variables and where they belong

Vercel settings and `.env.local` are separate configuration stores. Editing the local file does not update the hosted deployment.

| Variable | Current hosted state | What to do |
| --- | --- | --- |
| `DATABASE_URL` | Managed by Neon in Production and Development | Keep the existing Student Web connection |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Set, all environments | Keep; redeploy after any change because it is read at build time |
| `CLERK_SECRET_KEY` | Set, Production only | Keep server-only; add the matching secret to Preview before using authenticated preview deployments |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL` | `/sign-in`, Production and Preview | Keep |
| `NEXT_PUBLIC_APP_URL` | Current Vercel URL, Production | Keep; use localhost for local development |
| `STUDENTWEB_DEMO_MODE` | `false`, Production and Preview | Keep for hosted operation |
| `STUDY_ASSIGNMENT_MODE` | `configured`, Production and Preview | Keep; this does not implement the selector |
| `STUDY_RESERVATION_DURATION_SECONDS` | `1800`, Production and Preview | Change only when the protocol changes |
| `CRON_SECRET` | Sensitive random secret, Production and Preview; rotated 2026-12-01 | Keep in sync with the cron-job.org job header |
| `STUDENTWEB_ADMIN_DEV_MODE` | Not set yet; set `true` on Production to give admins the debug mode (BR-1.9) | Remove and redeploy to turn it off |
| `STUDENTWEB_DEV_MODE` / `STUDENTWEB_DEV_DATABASE_HOST` | Unset everywhere hosted | Local `next dev` only, against an isolated Neon branch ([dev-mode.md](../document/dev-mode.md)); production refuses it |

Other policy variables currently use code defaults unless explicitly configured. Their values are listed in Section 6. `NEXT_PUBLIC_*` values are public; database credentials, Clerk secret keys and scheduler secrets must never use that prefix.

The sample also contains `STUDENTWEB_DEMO_ROLE`, which only selects a local demo identity and cannot provision a real administrator. `NEXT_PUBLIC_CLERK_AFTER_SIGN_IN_URL` is retained in the sample but is not required by this guide; verify the intended return route during the sign-in check.

### Environment separation

- **Production:** deployed at the fixed Vercel URL, with the dedicated Neon database already connected. It is currently a testing deployment with Clerk configured and assignment still pending.
- **Development:** `.env.local` was synchronized from Vercel Development. It currently connects to the same new Neon resource as Production. Treat local mutations as writes to that database; create a separate development branch when data isolation is needed.
- **Preview:** intentionally has no database connection. Connect an isolated Neon branch/database before running database-backed preview deployments, then add the Clerk secret key (Preview currently has only the publishable key) and an app URL.
- **Database tests:** use an isolated `STUDENTWEB_TEST_DATABASE_URL`. Do not reuse the production-connected database for the destructive fixture lifecycle in the race tests.

Neon also supplied Neon Auth variables. Those do not replace the Clerk keys required by this application.

## 4. Video and combination setup

The current test package is already imported:

| Field | Value |
| --- | --- |
| Combination | `Record Web playback test` |
| Combination ID | `841b5e3a-bc7d-888d-8854-50a3c85ded82` |
| Package ID | `recordweb-test-841b5e3abc7d588d-v1` |
| Content | Two existing Record Web composite MP4 videos |
| Total duration | `23.4664` seconds |
| State | Disabled, target quota `0` |
| Verified | Exact byte ranges, MIME, CORS, file sizes, chunk hashes and manifest digest |

Video URLs remain references to Record Web's existing Blob objects. The source database and recording sharing flags were not changed. Student Web does not need a Blob write token to read these current media URLs, and no Record Web database/storage credentials should be deployed with Student Web.

The playlist remains disabled while assignment is deferred. Raising its quota or enabling it alone will not bypass the assignment placeholder. Browser decoding, strict playback and local-package end-to-end verification still need a valid authenticated test flow.

When adding more test content, see [the import helper](../scripts/import-recordweb-test-combination.mjs). It verifies selected recordings without writing by default; `--apply` imports a disabled immutable package into Student Web. It supports up to five videos, each at most 32 MiB, for smoke tests.

For real study content, the media module delivers a manifest following the [media package contract](../document/media-package-contract.md). Videos on Google Drive must be shared as "Anyone with the link → Viewer". Import each content version with:

```bash
# Dry run: downloads and verifies every video, writes nothing.
node --env-file=.env.local scripts/import-media-combination.mjs --manifest <manifest.json> --key-file ~/.studentweb-drive-key
# Write (the script prints the target database first; check it):
node --env-file=.env.local scripts/import-media-combination.mjs --manifest <manifest.json> --key-file ~/.studentweb-drive-key --apply
```

`.env.local` points at production. Use another env file to target a Neon branch. The script needs migration `0004_media_sources` on the target. New combinations are created disabled with quota `0`. A version that already exists with different content is refused; publish a new `contentVersion` instead. Keep the source videos available for as long as their assigned content versions are in use.

### Google Drive API key

Drive videos are delivered through `https://www.googleapis.com/drive/v3/files/{fileId}?alt=media&key=…`. The key reaches the browser, so it must be restricted:

1. In Google Cloud Console, enable the Google Drive API for the project.
2. Under **Credentials**, set the key's **Application restrictions** to *Websites* with `https://studentweb-ruddy.vercel.app/*` (plus `http://localhost:*/*` for local tests). Set its **API restrictions** to Google Drive API only.
3. Set `GOOGLE_DRIVE_API_KEY` on Vercel Production (`vercel env add GOOGLE_DRIVE_API_KEY production --sensitive`) and redeploy. Locally, keep the key in a file outside the repository (for example `~/.studentweb-drive-key`, mode 600) rather than in tracked files.

Without the key, any participant assigned a Drive video gets `MEDIA_NOT_CONFIGURED`, and admins cannot enable such a combination. Known risk (2026-12-02): Google throttled `alt=media` downloads from one IP after about 50 requests in a short time. Load-test with real lectures before the study, especially if participants share one network.

### Counterbalanced designs from a Drive folder

Step-by-step owner guide, including self-checks and troubleshooting: [document/drive-media-guide.md](../document/drive-media-guide.md).

The admin generator (Combinations page, BR-15.8–15.12) reads videos from one Drive folder:

1. Create a Drive folder for study media and share it as **Anyone with the link → Viewer**.
2. Copy the folder ID (the part after `/folders/` in its link) into `GOOGLE_DRIVE_MEDIA_FOLDER_ID` on Vercel Production and redeploy. Locally, export it before `npm run dev`.
3. Upload MP4/WebM lectures into the folder. Wait until Drive has processed them (the list shows "Sẵn sàng").
4. On `/admin/combinations`, load the list, tick k videos (2–5) in the order A, B, C…, enter the expected participants M, check the preview (K = k! groups, quota ⌈M/K⌉), and create.
5. Disable older combinations manually if only the new design should receive participants.

Generation needs migration `0005_counterbalanced_designs`, `GOOGLE_DRIVE_API_KEY` and the folder ID. It reads metadata only; nothing is downloaded.

## 5. Assignment

Keep:

```env
STUDY_ASSIGNMENT_MODE=configured
```

In that mode `requestAssignment` in [repository.ts](../src/lib/study/repository.ts) uses the owner-approved `least-assigned-v1` selector ([assignment-selector.ts](../src/lib/study/assignment-selector.ts), decided 2026-12-01): among enabled combinations with content and a free slot, it picks the one with the fewest completed plus currently held runs. Quota is still enforced atomically by `reserve_study_assignment`. Each assignment records `selector_version = 'least-assigned-v1'` and the selection result in `selector_metadata`.

A combination receives participants only when an admin enables it and its quota is above its completed plus held count. The current test playlist is disabled with quota `0`, so it is never assigned.

Do not use `development-stub` as a hosted workaround: production builds reject it, including Vercel Preview builds. That mode picks the first eligible combination by ID and is for local development only.

## 6. Study policy settings

These are implemented defaults in [config.ts](../src/lib/study/config.ts), except the client-visible local package setting in [local-package.ts](../src/lib/study/local-package.ts).

| Setting | Default | Purpose |
| --- | --- | --- |
| `STUDY_RESERVATION_DURATION_SECONDS` | `1800` | Confirmed 30-minute pre-start slot reservation; also the cap on remaining time after a retry grace |
| `STUDY_RETRY_GRACE_SECONDS` | `600` | Added to the reservation deadline when an attempt is invalidated (`0` disables) |
| `STUDY_RETRY_GRACE_LIMIT` | `3` | Maximum grace extensions per assignment (`0` disables) |
| `STUDY_HEARTBEAT_INTERVAL_SECONDS` | `5` | Active heartbeat cadence |
| `STUDY_CONNECTION_TIMEOUT_SECONDS` | `20` | Server lease expiry after lost contact |
| `STUDY_TELEMETRY_FLUSH_SECONDS` | `5` | Queued event synchronization cadence |
| `STUDY_PLAYBACK_SAMPLE_SECONDS` | `1` | Playback checkpoint interval |
| `STUDY_MAX_BUFFERING_SECONDS` | `5` | Maximum continuous mid-playback buffering before invalidation |
| `STUDY_MAX_STARTUP_SECONDS` | `15` | Maximum wait for a video's first frames before invalidation |
| `STUDY_MAX_COVERAGE_GAP_SECONDS` | `5` | Largest forward jump between playback checkpoints still counted as contiguous viewing; must exceed `STUDY_PLAYBACK_SAMPLE_SECONDS` |
| `STUDY_READINESS_TTL_SECONDS` | `120` | Preparation result lifetime |
| `STUDY_READINESS_SAMPLE_BYTES` | `1048576` | Representative network probe size |
| `STUDY_READINESS_TIMEOUT_SECONDS` | `15` | Network probe timeout |
| `STUDY_STREAM_BITRATE_MARGIN` | `1.5` | Media bitrate safety multiplier |
| `STUDY_MIN_STREAM_MBPS` | `2` | Minimum server-side streaming admission floor |
| `STUDY_MIN_PLAYBACK_RATIO` | `0.9` | Completion elapsed-time plausibility lower bound |
| `NEXT_PUBLIC_STUDY_MAX_LOCAL_PACKAGE_BYTES` | `4294967296` | OPFS local-package cap: 4 GiB |
| `GOOGLE_DRIVE_API_KEY` | unset | Builds Drive media URLs (§4); required once any `gdrive` video is used |
| `GOOGLE_DRIVE_MEDIA_FOLDER_ID` | unset | Drive folder listed by the counterbalanced design generator (§4) |

The 30-minute reservation is confirmed; remaining thresholds need calibration with actual study media. Connection timeout must exceed heartbeat interval. Playback ratio must be greater than `0` and no greater than `1`.

The existing stored reservation deadline is not extended by a config change, refresh, local package download or retry. Change the environment setting for future reservations rather than editing the `study_config` table and assuming it drives runtime timing; the current runtime reads these policies from environment variables.

There is no in-memory fallback: the local package needs OPFS with sync access handles (current Chrome, Edge, Firefox, Safari). `NEXT_PUBLIC_*` changes require a rebuild/redeploy.

## 7. Scheduled cleanup

**Current setup (2026-12-01):** a [cron-job.org](https://cron-job.org) job named `studentweb cleanup` sends the request below every minute (time zone Asia/Ho_Chi_Minh, failure notifications on). Its first two runs returned `200`. A request without the secret or with a wrong secret returns `401`.

Because `CRON_SECRET` is stored as Sensitive, Vercel cannot show its value again. To rotate it: generate a new value, run `vercel env update CRON_SECRET -e production --sensitive`, redeploy, and update the `Authorization` header of the cron-job.org job (in its web UI or through its API). Until both sides match, cleanup calls return `401`.

The rest of this section describes the requirements for any replacement scheduler.

The current [vercel.json](../vercel.json) has no cron declaration. A one-minute legacy Vercel cron is incompatible with the current Hobby plan, which permits daily cron execution. [Vercel cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing).

Choose an external scheduler that can make an HTTPS request every minute and send:

```text
Method: GET
URL: https://studentweb-ruddy.vercel.app/api/internal/study-cleanup
Header: Authorization: Bearer <the existing CRON_SECRET>
```

Use the secret stored on the Student Web Vercel project. Do not put the secret in the URL or this document. If a new secret is generated, update Vercel and the scheduler together, then redeploy.

After configuring the scheduler, verify that the correct secret receives `200` with the cleanup result and a missing/incorrect secret receives `401`. Last verified 2026-12-01.

Request-time reconciliation already enforces deadlines and lease validity. Scheduled cleanup is still needed to process abandoned sessions while the app receives no traffic. Adding an environment variable alone does not schedule a job.

## 8. Invitations and study forms

After the administrator is provisioned, open `/admin/invitations`, invite a test email, check its delivery result and sign in with that exact verified primary email. Invitation delivery currently uses Clerk's invitation API and `NEXT_PUBLIC_APP_URL` for its redirect.

Before collecting real research data, approve the consent/questionnaire content, study contact, institution, retention/sharing policy, withdrawal procedure and any applicable assent/guardian workflow described in [the specification](../document/student-web-specification.md). The form copy is still a draft.

Consent and questionnaire version identifiers are stored in the database's `study_config` row; there are no implemented `CONSENT_VERSION` environment variables. Update the displayed form and persisted version together when publishing an approved revision.

## 9. Deploy and verify

The project is already linked locally. Run commands from `studentweb`:

```bash
npx tsc --noEmit
npm run lint
npm run test:unit
STUDY_ASSIGNMENT_MODE=configured npm run build
npm run test:e2e
```

The build command above supplies the required mode for the local production build. Vercel uses its already-configured environment value. To deploy the current local source:

```bash
npx vercel deploy --prod --scope coannoacs-projects --project studentweb
```

CLI deployment can upload the current worktree. Git-triggered deployments use the committed/pushed GitHub revision. The initial deployment used local source; do not assume every local implementation change is already on GitHub.

After changing Vercel environment variables, redeploy. Confirm the deployment is Ready, open the fixed website URL, verify Clerk sign-in, provision the admin and test an invitation. Full assignment/playback/post-study testing remains pending the deferred assignment integration.

Migrations `0001` to `0005` are applied to production (0004 and 0005 on 2026-12-02). For a future schema change, verify the target, add a new ordered migration, test it on a Neon branch first, and use:

```bash
npm run db:status
npm run db:migrate
npm run db:verify
```

Do not edit the applied `0001_initial_study` migration or run migrations automatically during every Vercel build.

For guarded database race tests, configure an isolated migrated database through `.env.test`:

```env
STUDENTWEB_TEST_DATABASE_URL=postgresql://REPLACE_WITH_AN_ISOLATED_TEST_CONNECTION
STUDENTWEB_ALLOW_DB_TESTS=true
```

Then run `npm run test:db`.

## 10. Remaining work checklist

- [x] Select the Clerk application/instance and add matching keys for hosted testing.
- [x] Complete a real sign-in (two accounts exist in `app_users`).
- [x] Provision the first Student Web administrator.
- [ ] Verify invitation delivery and invited-email authorization.
- [x] Configure and verify the external cleanup scheduler (cron-job.org, every minute).
- [x] Supply the assignment selector (`least-assigned-v1`, deployed 2026-12-02).
- [x] Invitation links, verified with real Clerk on a Neon branch and deployed 2026-12-02.
- [ ] Run authenticated cloud playback and local-package playback through completion/invalidation.
- [ ] Approve final study forms/media and calibrate thresholds before data collection.

For an enabled test run, first add an isolated database to Preview or test locally against a Neon branch; never run race tests against production.

## 11. Checklist before real data collection

Since 2026-12-06 testing runs against the production database (owner decision), so test data and debug settings must be cleared before the first real participant.

- [ ] **Turn off admin debug mode:** delete `STUDENTWEB_ADMIN_DEV_MODE` in Vercel (Production), then **Redeploy**. Vercel reads variables only at deploy time.
- [ ] **Clean up test data.** Test runs (dev mode, admin runs) are stored in production and **count toward quota**. Find them by:
  - `attempts.policy_snapshot->>'devMode' = 'true'` (attempts started in debug mode);
  - `form_responses.timing->>'devAutofill' = 'true'` (autofilled forms);
  - invitations with `source = 'admin'` and `invited_by = accepted_by` (admins who joined without an invitation).

  Either mark those participants as **test** on their detail page (exports then leave them out, but quota still counts them), or delete them before the start date so quota is exact. A deletion is irreversible: export first.
- [ ] **Local dev mode:** `.env.development.local` enables dev mode against the production database, so every local `npm run dev` writes production rows. Delete the file, or point it at an isolated Neon branch (dev-mode.md §2).
- [ ] **No relaxed thresholds on Vercel:** `STUDY_MAX_COVERAGE_GAP_SECONDS` and `STUDY_MIN_PLAYBACK_RATIO` are independent of dev mode and relax viewing checks for everyone. They must stay unset (defaults 5 s and 0.9) or at their calibrated values.
- [ ] **Admin participation:** admins can still do the study without an invitation (BR-1.5). Mark any admin who does as a test participant.
- [ ] **Quota baseline:** on `/admin/combinations`, check that `completed + held` is 0 (or the intended value) for every enabled combination after cleanup.
