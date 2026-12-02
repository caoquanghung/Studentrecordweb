import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = ts.transpileModule(
  readFileSync(new URL('../../src/lib/study/invitation-links.ts', import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const exported = { exports: {} };
vm.runInNewContext(source, {
  module: exported, exports: exported.exports, crypto, TextEncoder, Uint8Array, Array, String, Date, btoa,
});
const {
  generateInvitationToken, hashInvitationToken, invitationLinkRejection, invitationLinkStatus, isWellFormedInvitationToken,
} = exported.exports;

const now = new Date('2026-12-02T10:00:00.000Z');
const link = (overrides = {}) => ({ revokedAt: null, expiresAt: null, maxUses: null, useCount: 0, ...overrides });

test('generated tokens are 43-character base64url values and unique', () => {
  const tokens = new Set(Array.from({ length: 200 }, () => generateInvitationToken()));
  assert.equal(tokens.size, 200);
  for (const token of tokens) assert.equal(isWellFormedInvitationToken(token), true, token);
});

test('malformed tokens are rejected before any lookup', () => {
  for (const value of ['', 'short', 'a'.repeat(42), 'a'.repeat(44), `${'a'.repeat(42)}+`, null, 42, undefined]) {
    assert.equal(isWellFormedInvitationToken(value), false, String(value));
  }
});

test('the stored hash is the SHA-256 hex digest of the token', async () => {
  const token = generateInvitationToken();
  assert.equal(await hashInvitationToken(token), createHash('sha256').update(token).digest('hex'));
});

test('an unrestricted link stays usable', () => {
  assert.equal(invitationLinkRejection(link(), now), null);
  assert.equal(invitationLinkStatus(link({ useCount: 10_000 }), now), 'active');
});

test('expiry is exclusive at the exact server instant', () => {
  assert.equal(invitationLinkRejection(link({ expiresAt: '2026-12-02T10:00:00.001Z' }), now), null);
  assert.equal(invitationLinkRejection(link({ expiresAt: '2026-12-02T10:00:00.000Z' }), now), 'INVITATION_LINK_EXPIRED');
});

test('the use limit allows exactly maxUses joins', () => {
  assert.equal(invitationLinkRejection(link({ maxUses: 3, useCount: 2 }), now), null);
  assert.equal(invitationLinkRejection(link({ maxUses: 3, useCount: 3 }), now), 'INVITATION_LINK_EXHAUSTED');
});

test('revocation wins over expiry and exhaustion, expiry over exhaustion', () => {
  const everything = link({ revokedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-01T00:00:00Z', maxUses: 1, useCount: 1 });
  assert.equal(invitationLinkRejection(everything, now), 'INVITATION_LINK_REVOKED');
  assert.equal(invitationLinkStatus({ ...everything, revokedAt: null }, now), 'expired');
});
