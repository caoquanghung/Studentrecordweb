import 'server-only';

import { auth, clerkClient } from '@clerk/nextjs/server';
import { getDb, isDbConfigured } from '@/lib/db';
import { getStudyConfig, isClerkConfigured } from '@/lib/study/config';
import { StudyError } from '@/lib/study/errors';
import { hasPermission, permissionsForRole, roleFromClaims, type AppPermission } from '@/lib/auth/roles';
import type { AppRole } from '@/types/study';

export interface AuthContext {
  userId: string;
  email: string;
  role: AppRole;
  permissions: readonly AppPermission[];
  demo: boolean;
}

function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

async function configuredIdentity(): Promise<AuthContext> {
  const session = await auth();
  if (!session.userId) throw new StudyError(401, 'UNAUTHENTICATED', 'Sign in to continue.');

  const client = await clerkClient();
  const user = await client.users.getUser(session.userId);
  const primaryAddress = user.primaryEmailAddress
    ?? user.emailAddresses.find((email) => email.id === user.primaryEmailAddressId);
  if (!primaryAddress || primaryAddress.verification?.status !== 'verified') {
    throw new StudyError(403, 'VERIFIED_EMAIL_REQUIRED', 'A verified primary email address is required.');
  }
  const primary = primaryAddress.emailAddress;

  let role = roleFromClaims(session.sessionClaims);
  if (isDbConfigured) {
    const sql = getDb();
    // Admin through the database role or a grant from the admin UI (BR-1.10, migration 0007);
    // a grant also promotes an account that signs in for the first time.
    const rows = await sql`SELECT
        COALESCE((SELECT role = 'admin' FROM app_users WHERE id = ${session.userId}), FALSE)
        OR EXISTS (SELECT 1 FROM admin_grants WHERE normalized_email = ${normalizeEmail(primary)}) AS is_admin;`;
    if (rows[0]?.is_admin) role = 'admin';
    await sql`INSERT INTO app_users (id, email, normalized_email, role)
      VALUES (${session.userId}, ${normalizeEmail(primary)}, ${normalizeEmail(primary)}, ${role})
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email,
        normalized_email = EXCLUDED.normalized_email,
        role = CASE WHEN app_users.role = 'admin' THEN 'admin' ELSE EXCLUDED.role END,
        updated_at = NOW();`;
  }

  return {
    userId: session.userId,
    email: normalizeEmail(primary),
    role,
    permissions: permissionsForRole(role),
    demo: false,
  };
}

function demoIdentity(request: Request): AuthContext {
  const requestedRole = request.headers.get('x-studentweb-demo-role')
    ?? request.headers.get('cookie')?.match(/(?:^|;\s*)studentweb-demo-role=(admin|student)/)?.[1]
    ?? (new URL(request.url).pathname.startsWith('/api/admin/') ? 'admin' : process.env.STUDENTWEB_DEMO_ROLE);
  const role: AppRole = requestedRole === 'admin' ? 'admin' : 'student';
  const requestedEmail = request.headers.get('x-studentweb-demo-email');
  const email = normalizeEmail(requestedEmail || (role === 'admin' ? 'researcher.demo@example.com' : 'student.demo@example.com'));
  return {
    userId: role === 'admin' ? 'demo-admin' : 'demo-student',
    email,
    role,
    permissions: permissionsForRole(role),
    demo: true,
  };
}

export async function getAuthContext(request: Request): Promise<AuthContext> {
  const config = getStudyConfig();
  if (config.demoMode && (!isClerkConfigured() || !isDbConfigured)) return demoIdentity(request);
  if (!isClerkConfigured()) throw new StudyError(503, 'AUTH_NOT_CONFIGURED', 'Authentication is not configured.');
  return configuredIdentity();
}

/** Identity for high-frequency attempt calls; see `getSessionContext`. */
export interface SessionContext {
  userId: string;
  /** Empty outside demo mode: the hot path never loads the Clerk user. */
  email: string;
  demo: boolean;
}

/**
 * Lightweight identity for heartbeat and telemetry, which every active
 * participant calls every few seconds. It reads only the signed Clerk session:
 * no Clerk Backend API call and no database writes, so it cannot hit Clerk rate
 * limits. Invitation and verified-email checks already ran when the attempt was
 * started; the attempt queries enforce ownership through `participants.user_id`.
 */
export async function getSessionContext(request: Request): Promise<SessionContext> {
  const config = getStudyConfig();
  if (config.demoMode && (!isClerkConfigured() || !isDbConfigured)) {
    const demo = demoIdentity(request);
    return { userId: demo.userId, email: demo.email, demo: true };
  }
  if (!isClerkConfigured()) throw new StudyError(503, 'AUTH_NOT_CONFIGURED', 'Authentication is not configured.');
  const session = await auth();
  if (!session.userId) throw new StudyError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
  return { userId: session.userId, email: '', demo: false };
}

export async function requirePermission(request: Request, permission: AppPermission) {
  const context = await getAuthContext(request);
  if (!hasPermission(context.role, permission)) {
    throw new StudyError(403, 'FORBIDDEN', 'You do not have permission to perform this action.');
  }
  return context;
}

/** Whether the Clerk user carries the admin claim (`publicMetadata.appRole`), which only Clerk can remove. */
export async function clerkUserIsAdmin(userId: string) {
  const client = await clerkClient();
  const user = await client.users.getUser(userId);
  return roleFromClaims({ publicMetadata: user.publicMetadata }) === 'admin';
}
