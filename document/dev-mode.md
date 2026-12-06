# Student Web — Developer Debug Mode

Developer debug mode helps people and automated agents test the playback runtime without filling in forms or losing an attempt to every focus change. It is an engineering tool, not part of the study protocol, and it never runs in production.

## 1. What it changes

| Area | Behavior in dev mode |
| --- | --- |
| Consent and pre-study | The pre-study steps show **"Dev: bỏ qua tới bước chuẩn bị"** (`data-testid="dev-skip-to-preparation"`). It submits sample consent and pre-study answers through the normal validated APIs, then requests an assignment. |
| Post-study | The form shows **"Dev: gửi câu trả lời mẫu"** (`dev-post-study-autofill`). It submits sample answers through the normal completion path. |
| Client invalidation triggers | A debug panel (`dev-panel`) lets you bypass each client rule. A bypassed violation is logged in the panel and in the console instead of invalidating the attempt. |
| Debug panel | It can mute the videos (`devMute`). It shows the phase, attempt, video time, playback rate, lease left and telemetry sequence/ack/queue, plus a violation log. It also has pause, speed and seek controls (each needs its rule bypassed) and a **simulate** action that invalidates for real. |

Autofilled form records carry `timing.devAutofill = true`. Attempts started in dev mode carry `policy_snapshot.devMode = true`.

### Rules you can bypass

`page-hidden`, `window-blurred`, `fullscreen` (exit, and starting without fullscreen), `small-screen` (the 800×550 Start check), `unexpected-pause`, `seeking-detected`, `rate-changed`, `startup-timeout`, `buffering-timeout`, `offline`.

### Rules that are never relaxed

Server-side protections stay in force: lease expiry, control version, telemetry purge, stale-event rejection, viewing coverage (BR-11.2) and the completion checks (BR-13). Reload, page unload, a rejected or missing heartbeat, media errors and telemetry sync failures still invalidate. As a result:

- Seeking fails viewing coverage when it skips more than `STUDY_MAX_COVERAGE_GAP_SECONDS` (5 s by default), so the attempt is invalidated when the playlist ends. **"Tua tới cuối video"** (`dev-seek-end`) jumps to 1 s before the end so the video still reaches `ended` and the playlist advances; the panel says whether that skip passes coverage.
- To skip through a playlist and still complete, set on the dev branch only: `STUDY_MAX_COVERAGE_GAP_SECONDS=100000` and `STUDY_MIN_PLAYBACK_RATIO=0.01`. They are read into `policy_snapshot` at Start, so they apply to new attempts. They are not tied to dev mode: never set them in production.
- Faster playback passes only while wall time stays at least `STUDY_MIN_PLAYBACK_RATIO` × the playlist duration and checkpoints stay within the coverage gap. The panel shows the highest safe rate. To use higher rates on the dev branch, lower `STUDY_MIN_PLAYBACK_RATIO` (for example `0.1`).

### Test perspectives (owner 2026-12-06, BR-1.11)

Before **Bắt đầu study**, a dev-mode user must choose how to test; Start stays disabled until a choice is made, and the choice is fixed for the attempt (the server stores it in `policy_snapshot.devPerspective`):

| | Participant perspective | Developer perspective |
| --- | --- | --- |
| Client rules (BR-8.2, 8.3) | Same as a real participant: one warning per group, then invalidation; playback changes reverted | Ticked rules are only logged |
| Viewing coverage (BR-11.2) | Checked | Skipped for this attempt |
| Playback time ≥ 90 % (BR-13.1) | Checked | Skipped for this attempt |
| Pause, speed, seek, seek-to-end | Hidden | Available |
| Form autofill, mute, simulate violation | Available | Available |

Developer runs mark the participant as test data at Start. They still count toward quota, so clean them up before real collection (`note/config.md` §11). The perspective badge sits at the top of the DEV panel, and the participant detail page labels each run `Dev · participant` or `Dev · nhà phát triển`.

## 2. Enabling it

Dev mode works only under `next dev`. It fails closed: the server throws on every request when the guard is not met.

| Variable | Value |
| --- | --- |
| `STUDENTWEB_DEV_MODE` | `true` |
| `STUDENTWEB_DEV_DATABASE_HOST` | The host part of `DATABASE_URL` (for example `ep-xxx.region.aws.neon.tech`). Required whenever `DATABASE_URL` is set. It confirms that the connection is an isolated development branch. |

Dev mode is refused when `NODE_ENV=production` (any `next build`/`next start`) or `VERCEL_ENV=production`.

With no `DATABASE_URL` (or without Clerk), the app uses the in-memory demo store, and no host confirmation is needed.

### Using an isolated Neon branch

1. In Neon, create a branch from the Student Web database and copy its connection string.
2. Apply migrations to that branch by pointing `DATABASE_URL` at it and running `npm run db:status`, then `npm run db:migrate`. Check the host before migrating; never migrate an unknown database.
3. Put `DATABASE_URL`, `STUDENTWEB_DEV_MODE=true` and `STUDENTWEB_DEV_DATABASE_HOST=<branch host>` in a local env file that is not shared with production. A `DATABASE_URL` exported by your shell overrides `.env.local`.
4. Invite the tester accounts on that branch (admin → invitations or invitation links).

### Admin debug mode in production

`STUDENTWEB_ADMIN_DEV_MODE=true` (owner decision 2026-12-06, BR-1.9) gives the same debug mode to users whose server-verified role is admin, in any environment including Vercel Production. Participants never receive it. It needs no database confirmation, because admins work on the study database by design. Attempts started with it are marked `policy_snapshot.devMode = true`. Admins reach the participant flow at `/?preview=participant` and need no invitation (BR-1.5). Remove the variable and redeploy to turn it off.

## 3. For automated agents

- Choose the perspective with `devPerspective=participant|developer` on `/study/run` (saved in `localStorage`); Start is disabled until one is chosen.
- Preselect bypassed rules with the query parameter `devBypass` on `/study/run`: `all`, `none`, or a comma-separated list, for example `/study/run?source=stream&devBypass=window-blurred,page-hidden,fullscreen`. The choice is saved in `localStorage` and the panel checkboxes (`dev-bypass-<rule>`, `dev-bypass-all`, `dev-bypass-none`) can change it.
- Add `devMute=1` (or tick `dev-mute`) when the browser has no audio output. In Playwright-launched Chrome on the owner's machine (2026-12-06, sandboxed run), unmuted videos stayed at 0 s while muted ones played. Muting is a dev-mode convenience; participants always play with sound.
- The panel opens while a video plays and folds into a **DEV** button (`dev-panel-open`) on the other screens, so it never covers Start, the post-study form or the retry screen. Open it with `dev-panel-open` before reading its state there.
- Read state from `dev-phase`, `dev-media-time` and `dev-violation-log`.
- A typical run: open `/` → `dev-skip-to-preparation` → prepare a source (streaming check plus tone, or local download) → open `/study/run?source=…&devBypass=all` → tick the confirmation → **Bắt đầu study** → wait for `dev-post-study-autofill` → `/study/complete`.
- To test invalidation and retry, untick a rule and trigger it, or use `dev-simulate-reason` with `dev-simulate`.
