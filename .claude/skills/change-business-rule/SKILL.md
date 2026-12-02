---
name: change-business-rule
description: Change, add, or remove a Student Web business rule end to end — discovery and impact analysis, design, implementation across client/server/SQL/demo, tests, rollout, and verification. Use whenever the user wants to alter how the study behaves, such as quotas, reservation deadlines, assignment/selection, readiness thresholds, invalidation triggers, liveness/heartbeat, telemetry, viewing coverage, completion requirements, consent or questionnaire fields, invitations, admin limits, exports, or any rule listed in document/business-rules.md (BR-x.y), even if they don't say "business rule".
---

# Change a Student Web business rule

A rule in this repo is rarely in one place. The same rule can live in the browser, in TypeScript on the server, in a PostgreSQL function, in the demo store, in tests, and in three documents. Changing one copy and missing another causes contradictions: the client allows what the server rejects, the demo passes while production fails, or the docs describe old behavior. This skill makes you find every copy, decide how the change takes effect over time, and verify it.

Work through the six phases in order. **Do not edit code before Phase 2 ends with the user confirming the change plan.**

Before starting, read `AGENTS.md` and `MEMORY.md` (repo root). They hold hard constraints and known pitfalls that override defaults here.

## Phase 1 — Discovery and impact analysis

### 1.1 Pin down the new rule

Restate the rule precisely and get the user to confirm anything ambiguous:

- **Condition**: when it applies, to whom (participant, admin, a combination, an attempt), and with what exceptions.
- **Effective time**: immediately for everyone, only for new reservations, only for new attempts, or only after a new form or consent version. See [Effective time](#effective-time-in-this-repo).
- **Basis**: look up the current rule in `document/business-rules.md` and its **basis** column.
  - **C-xx** means a confirmed owner decision in the spec. Changing it overrides the owner, so make the user confirm explicitly and say that `document/student-web-specification.md` must be updated.
  - **Proposed** means the spec allows review. Changing it is fine, but record the decision.
  - **Default** means an engineering choice; change it freely.
  - A rule with no BR entry is new: give it the next free ID in its group.

### 1.2 Find every place the rule lives

Start from [rule-map.md](rule-map.md), which maps each BR group to its files. Then search to confirm, because the map can drift:

```bash
grep -rn "<error code | config name | field | status>" src database tests public scripts
```

For each rule, check every layer below and write down what you find, including "not present":

| Layer | Where |
| --- | --- |
| UI and client enforcement | `src/components/study/*`, `src/components/admin/*`, `src/lib/study/*-client.ts`, `public/workers/*` |
| Input validation | `src/lib/study/validation.ts`, `src/app/api/**/route.ts` |
| Server logic | `src/lib/study/repository.ts`, `assignment-selector.ts`, `viewing-coverage.ts`, `auth.ts`, `proxy.ts` |
| SQL functions, constraints, indexes | `database/migrations/0001_initial_study.sql` (`reserve_study_assignment`, `start_study_attempt`, `invalidate_study_attempt`, `complete_study_attempt`) |
| Demo implementation | `src/lib/study/demo-store.ts` (server demo) and `demo-client.ts` (test-only) |
| Configuration | `src/lib/study/config.ts`, the `policy` object in `getStatus`, `policySnapshot` in `startAttempt`, `src/types/study.ts` |
| Contracts | error codes (`StudyError`), `src/lib/study/error-messages.ts`, `src/types/study.ts`, API payloads |
| Background work | `cleanup()` in `repository.ts` (cron-job.org calls it every minute), `reconcileParticipantState` |
| Reports and exports | `adminExport`, `src/lib/study/export.ts`, admin pages |
| Tests | `tests/unit/*`, `tests/e2e/*`, `tests/integration/database-races.test.mjs` |
| Docs | `document/business-rules.md`, `document/implementation-status.md`, `note/config.md`, `MEMORY.md`, possibly the spec and technical design |

### 1.3 Decide what happens to existing data

List each kind of existing record the rule touches and pick a treatment:

| Existing state | Typical treatment |
| --- | --- |
| Completed assignments and attempts | Never rewrite. They are research data and already counted in quota. |
| Exported data | Cannot be recalled; note the change date so analysts can split cohorts. |
| Active attempts (participant watching now) | Keep the rule they started with: read it from `attempts.policy_snapshot`. |
| Held reservations | Keep their stored deadline (`reservation_expires_at`), unless the user explicitly wants a backfill. |
| Saved consent and forms | Keep them. A new version invalidates them only if the version changes (`study_config`). |
| Invalid attempts | Telemetry is already deleted; only the status and reason remain. |

If a backfill is needed, it must be a new migration or a script with a dry-run mode and a written rollback. Never run it against the hosted database on your own.

## Phase 2 — Design

### 2.1 Choose where the rule lives

- **The value changes often** (thresholds, durations, ratios): make it an environment variable in `config.ts` with a default and validation. Expose it to the client through `policy` and freeze it per attempt through `policySnapshot` when an in-flight attempt must keep the old value.
- **The logic changes**: change the code. Put pure logic in a small module with no imports (like `viewing-coverage.ts` or `assignment-selector.ts`). Then the repository, the demo store and unit tests all share one implementation.
- **The rule guards concurrency or quota** (who gets a slot, when an attempt starts, is invalidated or completes): it belongs in PostgreSQL. Never move it into process memory or a TypeScript check-then-act sequence.
- **Strategy-style choices** (selection algorithm): add an implementation behind the existing interface (for example a new `CombinationSelector` with its own `algorithmVersion`) instead of editing the current one in place.
- **Client-only checks** are convenience, not enforcement. If a rule must hold, the server or SQL must check it too.

### 2.2 Effective time in this repo

| Mechanism | Use it when |
| --- | --- |
| `attempts.policy_snapshot` | Attempt-level thresholds must stay fixed for an attempt already running. Add the new key to `policySnapshot` and read it with a fallback to the config value. |
| `assignments.reservation_expires_at` | Reservation deadlines are stored per assignment, so a new duration applies only to new reservations. |
| `study_config.consent_version` / `pre_study_version` / `post_study_version` | Form or consent content changes. Bump the version to require new answers. |
| `assignments.selector_version` + `selector_metadata` | Assignment algorithm changes. Every assignment records which algorithm chose it. |
| `combination_versions` | Playlist content changes. Assignments are pinned to a content version. |
| An env-var mode (like `STUDY_ASSIGNMENT_MODE`) | You need a switch to turn the new behavior on or off without a code deploy. That still needs a redeploy, and there is no percentage rollout. |

If the rule must start at a specific date, store an effective timestamp in configuration or data and compare it with **server time** (`clock_timestamp()` in SQL), never browser time.

### 2.3 Database and migration plan (only if SQL changes)

- Never edit `database/migrations/0001_initial_study.sql`; it is applied to production. Add `database/migrations/000N_<name>.sql`.
- Prefer `CREATE OR REPLACE FUNCTION` with an **unchanged signature**, so code already deployed keeps working during rollout. If the signature must change, add a new function and remove the old one in a later migration (expand, then contract).
- Constraints and columns: add nullable columns or columns with defaults first; tighten `CHECK`/`NOT NULL` only after existing rows satisfy them.
- Write the rollback: the previous function body, or `DROP` statements for new objects.
- Never run `npm run db:migrate` against the hosted database yourself. Give the user the commands and target-verification steps from `note/config.md`.

### 2.4 Contract changes

- **New or changed error code**: throw it with `StudyError` on the server, add a Vietnamese message with a next action to `error-messages.ts`, and decide whether the client must react to it specifically (see the `VIEWING_COVERAGE_INCOMPLETE` handling in `StudyRuntime.tsx`).
- **New invalidation reason code**: add it to the reason list in `implementation-status.md`. Reason retention is still owner review item R-02.
- **New status or payload field**: update `src/types/study.ts`, the repository, the demo store and every client consumer.
- Participant-facing UI copy is Vietnamese; code, comments and docs are English.

### 2.5 Write the change plan and get confirmation

Fill in [change-plan-template.md](change-plan-template.md) and show it to the user. It lists every file to change, the legacy-data treatment, the migration (if any), the tests, the rollout order and the rollback. **Wait for the user's confirmation before Phase 3**, unless the user already said to proceed without review.

## Phase 3 — Implementation

Change every layer from the plan in one change set:

1. Shared pure logic first (new module or the existing pure module), then `repository.ts`, then **the same rule in `demo-store.ts`**. Demo mode is the main local and E2E test environment, so it must match production behavior.
2. Validation (`validation.ts`) and route handlers. Keep routes thin: parse, validate, call the repository.
3. Configuration end to end: `config.ts` → `policy` in `getStatus` → `policySnapshot` in `startAttempt` → `src/types/study.ts` → `demo-store.ts` `demoStatus` policy → `demo-client.ts` policy.
4. Client: UI in `StudyFlow.tsx` / `StudyRuntime.tsx` / admin components, plus client helpers. Never let the client be the only guard.
5. SQL: a new migration file, if planned.
6. Docs: update the affected BR rows in `document/business-rules.md` (keep IDs stable; mark removed rules as removed), the matching rows in `document/implementation-status.md`, and `note/config.md` §6 for configuration. Update `MEMORY.md` if the change is a decision or a pitfall. Update the spec only when the user confirmed a change to a C-xx decision.

## Phase 4 — Testing

Run all of these and report the actual results:

```bash
npx tsc --noEmit
npm run lint
npm run test:unit
STUDY_ASSIGNMENT_MODE=configured npm run build
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY= CLERK_SECRET_KEY= DATABASE_URL= npm run test:e2e
```

- **New-rule and edge-case unit tests.** Test boundaries (exactly at the threshold, ±1), invalid input, permission checks and every new branch. Unit tests transpile a `.ts` file and run it in `vm` with mocked imports; copy the harness from an existing test such as `tests/unit/viewing-coverage.test.mjs`. If a module gains an import, add it to the `require` mock of every test that loads that module (for example `tests/unit/server-demo-store.test.mjs`).
- **Regression.** The whole unit suite and the existing E2E must still pass. If an existing test encodes the old rule, change it deliberately and say so; never loosen a test just to make it pass.
- **Legacy data.** Add a test for a record created under the old rule: an attempt whose `policy_snapshot` lacks the new key, a reservation with an old deadline, a form saved under the old version.
- **Browser behavior.** For anything in `StudyRuntime.tsx` or the preparation step, run a temporary Playwright spec in demo mode, then delete it. Known traps:
  - Each Playwright test gets a fresh browser context, so IndexedDB and OPFS are empty.
  - The demo identity comes from the `x-studentweb-demo-email` header, which `keepalive` requests sent during unload do not carry; test unload with the default `student.demo@example.com`.
  - Demo fixture video durations must match the real media (5 s).
- **SQL and concurrency rules.** Add or extend `tests/integration/database-races.test.mjs` and run `npm run test:db` only against an isolated database (`STUDENTWEB_TEST_DATABASE_URL` in `.env.test`, for example a Neon branch). Never point it at the database in `.env.local`, which is production.

## Phase 5 — Rollout

There is no staging environment or percentage rollout. Production is the Vercel project `studentweb`, and Preview deployments have no database. Use this order:

1. **Database first** (if any): the user applies the migration to a Neon branch, verifies it, then applies it to production with `npm run db:status` / `db:migrate` / `db:verify`. The migration must be compatible with the code currently deployed.
2. **Configuration**: set or change environment variables on Vercel. They take effect only after a redeploy.
3. **Code**: merge and deploy. `NEXT_PUBLIC_*` values are inlined at build time.
4. **Cleanup** (later, separate change): drop obsolete functions, columns or config once the new rule is stable.

Prefer a release window with no participant in an active attempt. If that is impossible, rely on `policy_snapshot` so running attempts keep the old rule. Do not push or deploy unless the user asks.

## Phase 6 — Monitoring and verification

After release, tell the user what to watch and how to roll back:

- **Errors**: Vercel function logs for `INTERNAL_ERROR` and new error codes; cron-job.org failure emails for the cleanup job.
- **Business signals**: the admin participant pages and the export. Look for a spike in one invalidation reason, quota counts (`completed + held` per combination), stuck `retry_required` assignments, and completions rejected with `VIEWING_INCOMPLETE`, `VIEWING_COVERAGE_INCOMPLETE` or `SYNC_PENDING`.
- **Rollback**: redeploy the previous Vercel deployment, restore the previous environment value, or apply a migration with the previous function body. Then review the records created during the transition window. Their `policy_snapshot`, `selector_version` and form versions show which rule produced them.

## Common pitfalls in this repo

- **Rule in several layers, one updated.** Client check vs server check vs SQL function vs demo store: update all of them, or remove the extra copies on purpose.
- **Forgetting effective time.** A config change silently alters attempts already in flight unless it goes through `policy_snapshot`; a form change mixes cohorts unless its version is bumped.
- **Quota and lifecycle logic outside SQL.** A TypeScript read-then-write is a race; keep it in the locked SQL function.
- **Overloading the hot path.** Heartbeat and telemetry routes use `runSessionApi`; adding Clerk calls or database writes there risks rate limits for every active participant.
- **Breaking research data.** Never rewrite completed records or delete consent and forms. Telemetry of invalid attempts must stay deleted.
- **Undocumented change.** If `business-rules.md` and `implementation-status.md` do not match the code, the next person will reintroduce the old rule.
