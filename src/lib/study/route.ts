import type { AuthContext, SessionContext } from '@/lib/auth';
import { connection } from 'next/server';
import { getSessionContext, requirePermission } from '@/lib/auth';
import type { AppPermission } from '@/lib/auth/roles';
import { studyErrorResponse } from '@/lib/study/errors';
import { apiOk, enforceSameOrigin } from '@/lib/study/http';

export async function runApi<T>(
  request: Request,
  permission: AppPermission,
  mutation: boolean,
  operation: (context: AuthContext) => Promise<T>,
) {
  await connection();
  try {
    if (mutation) enforceSameOrigin(request);
    const context = await requirePermission(request, permission);
    return apiOk(await operation(context));
  } catch (cause) {
    return studyErrorResponse(cause);
  }
}

/** Same-origin mutation using the session-only identity (heartbeat, telemetry). */
export async function runSessionApi<T>(
  request: Request,
  operation: (context: SessionContext) => Promise<T>,
) {
  await connection();
  try {
    enforceSameOrigin(request);
    return apiOk(await operation(await getSessionContext(request)));
  } catch (cause) {
    return studyErrorResponse(cause);
  }
}
