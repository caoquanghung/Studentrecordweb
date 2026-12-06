/**
 * Admin management rules (BR-1.10). Pure: no imports, so the repository, the demo store and unit
 * tests share them.
 */

export type AdminRevokeRejection = 'ADMIN_SELF_REVOKE' | 'ADMIN_ROLE_FROM_CLERK' | 'ADMIN_NOT_FOUND';

/**
 * Why an admin may not remove `targetEmail`, or null when the revocation may proceed.
 * - Nobody removes their own role, so the caller always keeps at least one admin (themselves).
 * - A role granted by the Clerk claim (`publicMetadata.appRole`) cannot be removed here.
 * - The target must currently be an admin or hold a pending grant.
 */
export function adminRevokeRejection(input: {
  actorEmail: string;
  targetEmail: string;
  targetIsAdmin: boolean;
  targetHasGrant: boolean;
  targetClerkAdmin: boolean;
}): AdminRevokeRejection | null {
  if (input.targetEmail === input.actorEmail) return 'ADMIN_SELF_REVOKE';
  if (!input.targetIsAdmin && !input.targetHasGrant) return 'ADMIN_NOT_FOUND';
  if (input.targetClerkAdmin) return 'ADMIN_ROLE_FROM_CLERK';
  return null;
}

export interface AdminListEntry {
  email: string;
  /** `active`: the account exists and is admin. `pending`: granted, not signed in (or not promoted) yet. */
  status: 'active' | 'pending';
  grantedAt: string | null;
  grantedBy: string | null;
  isSelf: boolean;
}
