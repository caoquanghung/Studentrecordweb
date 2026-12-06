-- Admin management from the admin UI (BR-1.10, owner decision 2026-12-06).
--
-- admin_grants lists the emails an admin has granted the admin role. A granted email becomes
-- admin on its next authenticated request (configuredIdentity), even if it has never signed in;
-- an existing account is promoted immediately by the grant itself. Revoking deletes the grant and
-- demotes app_users.role. Admins whose role comes from the Clerk claim are managed in Clerk.
--
-- Additive: code deployed before this change never reads the table, so the migration is safe to
-- apply first. The code that reads it fails without it, so apply this before deploying that code.
--
-- Rollback (admins promoted through a grant keep app_users.role = 'admin'):
--   DROP TABLE IF EXISTS admin_grants;

CREATE TABLE admin_grants (
    normalized_email TEXT PRIMARY KEY CHECK (normalized_email = lower(btrim(normalized_email)) AND normalized_email <> ''),
    granted_by VARCHAR(128) REFERENCES app_users(id) ON DELETE SET NULL,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
