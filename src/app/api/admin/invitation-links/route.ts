import { jsonBody } from '@/lib/study/http';
import { adminCreateInvitationLink, adminInvitationLinks } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';
import { invitationLinkInput } from '@/lib/study/validation';

export async function GET(request: Request) {
  return runApi(request, 'invitations:manage', false, adminInvitationLinks);
}

/** Returns the new link with its token; the token is not retrievable later (only its hash is stored). */
export async function POST(request: Request) {
  return runApi(request, 'invitations:manage', true, async (context) => (
    adminCreateInvitationLink(context, invitationLinkInput(await jsonBody(request)))
  ));
}
