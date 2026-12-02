'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Server-anchored countdown to a reservation deadline. The offset between the server time of the
 * last status response and the browser clock is applied, so a wrong local clock does not matter.
 */
export function Countdown({ expiresAt, serverTime, onExpire, className }: {
  expiresAt: string;
  serverTime: string;
  onExpire?: () => void;
  className?: string;
}) {
  const [remaining, setRemaining] = useState(Math.max(0, Date.parse(expiresAt) - Date.parse(serverTime)));
  const expiredRef = useRef(false);
  useEffect(() => {
    expiredRef.current = false;
    const clockOffset = Date.parse(serverTime) - Date.now();
    const timer = window.setInterval(() => {
      const next = Math.max(0, Date.parse(expiresAt) - Date.now() - clockOffset);
      setRemaining(next);
      if (next === 0 && !expiredRef.current) {
        expiredRef.current = true;
        window.clearInterval(timer);
        onExpire?.();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, onExpire, serverTime]);
  const totalSeconds = Math.ceil(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const seconds = (totalSeconds % 60).toString().padStart(2, '0');
  return <span className={className} aria-live="polite">{minutes}:{seconds}</span>;
}
