'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { studyClient } from '@/lib/study/client';
import { ParticipantShell, StudyPanel, participantStyles } from './ParticipantShell';

/**
 * Redeems a shareable invitation link for the signed-in account, then opens the study.
 * Redeeming again is harmless (the server returns the existing invitation), so React's
 * development double-effect and a reopened link are both safe.
 */
export function JoinStudy({ token }: { token: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    studyClient.join(token)
      // replace() also drops the token from the address bar and history.
      .then(() => { if (current) router.replace('/'); })
      .catch(async (cause: unknown) => {
        // Someone who already joined (for example before the link expired) may continue.
        const status = await studyClient.status().catch(() => null);
        if (!current) return;
        if (status?.invited) router.replace('/');
        else setError(cause instanceof Error ? cause.message : 'Không thể dùng link tham gia này.');
      });
    return () => { current = false; };
  }, [router, token]);
  if (!error) {
    return <ParticipantShell currentStep="introduction"><div className={participantStyles.loading}><div><div className={participantStyles.spinner} /><p>Đang kiểm tra link tham gia…</p></div></div></ParticipantShell>;
  }
  return <ParticipantShell currentStep="introduction"><StudyPanel eyebrow="Link tham gia" title="Không thể tham gia bằng link này" description={error}>
    <div className={participantStyles.notice}><Icon name="warning" /><span>Hãy liên hệ nhóm nghiên cứu để nhận link mới hoặc lời mời qua email.</span></div>
    <div className={participantStyles.actions}><Link className={participantStyles.secondary} href="/">Về trang chính</Link></div>
  </StudyPanel></ParticipantShell>;
}
