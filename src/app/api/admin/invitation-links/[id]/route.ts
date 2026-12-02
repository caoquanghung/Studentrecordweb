import { requireObject, requireUuid, StudyError } from '@/lib/study/errors';
import { jsonBody } from '@/lib/study/http';
import { adminRevokeInvitationLink } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';

/** Revokes a link: `{ "revoked": true }`. Revocation is permanent; create a new link instead of reopening. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return runApi(request, 'invitations:manage', true, async (context) => {
    const { id } = await params;
    const body = requireObject(await jsonBody(request));
    if (body.revoked !== true) throw new StudyError(422, 'INVALID_INVITATION_LINK', 'Only revocation is supported.');
    return adminRevokeInvitationLink(context, requireUuid(id, 'linkId'));
  });
}
