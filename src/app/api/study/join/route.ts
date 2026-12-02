import { requireObject } from '@/lib/study/errors';
import { jsonBody } from '@/lib/study/http';
import { getStatus, redeemInvitationLink } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';
import { invitationToken } from '@/lib/study/validation';

/** Joins the study through a shareable invitation link (BR-2.6); requires a signed-in, verified email. */
export async function POST(request: Request) {
  return runApi(request, 'study:participate', true, async (context) => {
    const body = requireObject(await jsonBody(request));
    await redeemInvitationLink(context, invitationToken(body.token));
    return getStatus(context);
  });
}
