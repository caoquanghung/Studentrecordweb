import assert from 'node:assert/strict';
import test from 'node:test';
import { adminRevokeRejection } from '../../src/lib/study/admin-roles.ts';

const base = {
  actorEmail: 'owner@example.com',
  targetEmail: 'helper@example.com',
  targetIsAdmin: true,
  targetHasGrant: true,
  targetClerkAdmin: false,
};

test('an admin may remove another admin granted from the UI', () => {
  assert.equal(adminRevokeRejection(base), null);
  assert.equal(adminRevokeRejection({ ...base, targetIsAdmin: false }), null, 'a pending grant can be withdrawn');
  assert.equal(adminRevokeRejection({ ...base, targetHasGrant: false }), null, 'a database-role admin can be demoted');
});

test('nobody removes their own role, a Clerk-claim role, or a non-admin', () => {
  assert.equal(adminRevokeRejection({ ...base, targetEmail: base.actorEmail }), 'ADMIN_SELF_REVOKE');
  assert.equal(adminRevokeRejection({ ...base, targetClerkAdmin: true }), 'ADMIN_ROLE_FROM_CLERK');
  assert.equal(adminRevokeRejection({ ...base, targetIsAdmin: false, targetHasGrant: false }), 'ADMIN_NOT_FOUND');
  // Self-revocation is refused first, even for a Clerk-claim admin.
  assert.equal(adminRevokeRejection({ ...base, targetEmail: base.actorEmail, targetClerkAdmin: true }), 'ADMIN_SELF_REVOKE');
});
