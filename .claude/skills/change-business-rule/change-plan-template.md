# Change plan: <short rule name>

Fill this in during Phases 1–2 and show it to the user before editing code. Keep it in the conversation; do not commit it.

## 1. Rule

- **Rule ID(s):** BR-x.y (or "new: BR-x.z")
- **Current rule:** <quote from document/business-rules.md>
- **New rule:** <precise condition, scope, exceptions>
- **Basis of the current rule:** C-xx / Proposed / Default. If C-xx: user confirmed overriding the owner decision? yes/no
- **Effective time:** immediately / new reservations / new attempts / new form version / from <server timestamp>
- **Mechanism:** policy_snapshot / stored deadline / study_config version / selector_version / env-var mode / timestamp

## 2. Where the rule lives (before → after)

| Layer | File and symbol | Change |
| --- | --- | --- |
| Client UI | | |
| Client helper | | |
| Validation / route | | |
| Server logic | | |
| SQL | | new migration `000N_...` or "none" |
| Demo store | | |
| Config and policy | | |
| Contracts (error codes, types, messages) | | |
| Cleanup / exports / admin | | |
| Docs | business-rules.md, implementation-status.md, note/config.md, MEMORY.md, spec? | |

## 3. Existing data

| Records | Count or "unknown" | Treatment | Reason |
| --- | --- | --- | --- |
| Completed | | keep | research data |
| Active attempts | | | |
| Held reservations | | | |
| Forms and consent | | | |

Backfill: none / script `<path>` with dry run and rollback.

## 4. Tests

- New and edge cases:
- Regression suites: unit, lint, typecheck, build, demo E2E
- Legacy-data cases:
- Browser check (temporary Playwright spec): yes/no
- Database race test on an isolated database: yes/no

## 5. Rollout and rollback

1. Migration (who applies it, where it is verified first):
2. Environment variables to set on Vercel:
3. Deploy:
4. Later cleanup:

- **Rollback:**
- **What to monitor after release:**

## 6. Open questions for the user
