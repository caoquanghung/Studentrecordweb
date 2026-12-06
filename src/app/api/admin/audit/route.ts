import { adminAuditLog } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';

/** Recent admin actions (BR-15.16). */
export async function GET(request: Request) {
  return runApi(request, 'study-data:read', false, adminAuditLog);
}
