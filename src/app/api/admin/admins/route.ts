import { requireObject } from '@/lib/study/errors';
import { jsonBody } from '@/lib/study/http';
import { adminAdmins, adminGrantAdmin, adminRevokeAdmin } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';
import { emailAddress } from '@/lib/study/validation';

export async function GET(request: Request) {
  return runApi(request, 'admins:manage', false, adminAdmins);
}

/** Grants the admin role to `{ email }` (BR-1.10). */
export async function POST(request: Request) {
  return runApi(request, 'admins:manage', true, async (context) => {
    const body = requireObject(await jsonBody(request));
    return adminGrantAdmin(context, emailAddress(body.email).toLowerCase());
  });
}

/** Removes the admin role from `{ email }` (BR-1.10). */
export async function DELETE(request: Request) {
  return runApi(request, 'admins:manage', true, async (context) => {
    const body = requireObject(await jsonBody(request));
    return adminRevokeAdmin(context, emailAddress(body.email).toLowerCase());
  });
}
