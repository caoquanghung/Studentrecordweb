import { adminDriveVideos } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';

export async function GET(request: Request) {
  // The request origin is sent to Drive as Referer, which the restricted API key requires.
  return runApi(request, 'combinations:manage', false, (context) => adminDriveVideos(context, new URL(request.url).origin));
}
