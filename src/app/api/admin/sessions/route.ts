import { adminSessions } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';

/** Participants preparing or in a live attempt (BR-15.14). */
export async function GET(request: Request) {
  return runApi(request, 'study-data:read', false, adminSessions);
}
