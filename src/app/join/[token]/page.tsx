import { Suspense } from 'react';
import { JoinStudy } from '@/components/study/JoinStudy';

async function JoinContent({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <JoinStudy token={token} />;
}

/** Shareable invitation link (BR-2.6). The proxy requires sign-in first, then returns here. */
export default function JoinPage(props: { params: Promise<{ token: string }> }) {
  return <Suspense fallback={<main style={{ padding: '2rem' }}>Đang kiểm tra link tham gia…</main>}>
    <JoinContent {...props} />
  </Suspense>;
}
