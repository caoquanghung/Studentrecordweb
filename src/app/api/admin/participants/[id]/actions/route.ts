import { parseParticipantAction } from '@/lib/study/admin-participants';
import { StudyError, requireUuid } from '@/lib/study/errors';
import { jsonBody } from '@/lib/study/http';
import { adminParticipantAction } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';

/** Reset the current run, assign a combination, extend the reservation or mark as test (BR-15.13–15.15). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return runApi(request, 'participants:manage', true, async (context) => {
    const { id } = await params;
    const action = parseParticipantAction(await jsonBody(request));
    if ('error' in action) throw new StudyError(422, action.error, 'Invalid participant action.');
    return adminParticipantAction(context, requireUuid(id, 'participantId'), action);
  });
}
