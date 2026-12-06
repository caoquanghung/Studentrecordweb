import { adminExport } from '@/lib/study/repository';
import { requirePermission } from '@/lib/auth';
import { studyErrorResponse } from '@/lib/study/errors';
import { studyExportCsv } from '@/lib/study/export';
import { connection } from 'next/server';

export async function GET(request: Request) {
  await connection();
  try {
    const context = await requirePermission(request, 'study-data:export');
    const params = new URL(request.url).searchParams;
    // Participants marked as test data are excluded unless explicitly requested (BR-15.15).
    const data = await adminExport(context, params.get('includeTest') === '1') as Record<string, unknown>;
    const format = params.get('format');
    if (format === 'csv') {
      return new Response(studyExportCsv(data), {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': `attachment; filename="student-study-export-${new Date().toISOString().slice(0, 10)}.csv"`,
          'cache-control': 'private, no-store',
        },
      });
    }
    return Response.json({ data }, { headers: { 'cache-control': 'private, no-store' } });
  } catch (cause) {
    return studyErrorResponse(cause);
  }
}
