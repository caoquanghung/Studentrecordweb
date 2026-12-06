import { requireUuid } from '@/lib/study/errors';
import { adminParticipantLive } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';

/** Progress and the live session of one participant; the admin page polls it (BR-15.13). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return runApi(request, 'study-data:read', false, async (context) => {
    const { id } = await params;
    return adminParticipantLive(context, requireUuid(id, 'participantId'));
  });
}
