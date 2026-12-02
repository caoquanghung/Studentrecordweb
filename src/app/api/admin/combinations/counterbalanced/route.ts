import { jsonBody } from '@/lib/study/http';
import { adminGenerateCounterbalancedDesign } from '@/lib/study/repository';
import { runApi } from '@/lib/study/route';
import { counterbalancedDesignInput } from '@/lib/study/validation';

export async function POST(request: Request) {
  return runApi(request, 'combinations:manage', true, async (context) => adminGenerateCounterbalancedDesign(
    context,
    counterbalancedDesignInput(await jsonBody(request)),
    new URL(request.url).origin,
  ));
}
