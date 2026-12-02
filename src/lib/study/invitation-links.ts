/**
 * Shareable invitation links (BR-2.6–2.10): anyone holding a link may sign in and join.
 *
 * Only a SHA-256 hash of the token is stored, so a link is shown once, at creation.
 * The redemption rules here mirror `redeem_invitation_link` in
 * database/migrations/0002_invitation_links.sql; keep both in sync. Uses only Web Crypto
 * globals, so it runs on the server, in the demo store and in unit tests.
 */

/** 32 random bytes, base64url without padding. */
export const INVITATION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface InvitationLinkState {
  revokedAt: string | null;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
}

export type InvitationLinkRejection =
  | 'INVITATION_LINK_REVOKED'
  | 'INVITATION_LINK_EXPIRED'
  | 'INVITATION_LINK_EXHAUSTED';

export type InvitationLinkStatus = 'active' | 'revoked' | 'expired' | 'exhausted';

export function isWellFormedInvitationToken(value: unknown): value is string {
  return typeof value === 'string' && INVITATION_TOKEN_PATTERN.test(value);
}

export function generateInvitationToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function hashInvitationToken(token: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
}

/**
 * Why a new participant cannot join through this link, or null when they can.
 * Checked in this order: revoked, expired (server time), use limit reached.
 */
export function invitationLinkRejection(link: InvitationLinkState, now: Date): InvitationLinkRejection | null {
  if (link.revokedAt) return 'INVITATION_LINK_REVOKED';
  if (link.expiresAt && Date.parse(link.expiresAt) <= now.getTime()) return 'INVITATION_LINK_EXPIRED';
  if (link.maxUses != null && link.useCount >= link.maxUses) return 'INVITATION_LINK_EXHAUSTED';
  return null;
}

export function invitationLinkStatus(link: InvitationLinkState, now: Date): InvitationLinkStatus {
  const rejection = invitationLinkRejection(link, now);
  if (rejection === 'INVITATION_LINK_REVOKED') return 'revoked';
  if (rejection === 'INVITATION_LINK_EXPIRED') return 'expired';
  if (rejection === 'INVITATION_LINK_EXHAUSTED') return 'exhausted';
  return 'active';
}
