import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Lecture Study', template: '%s · Lecture Study' },
  description: 'Website tham gia nghiên cứu HCI về trải nghiệm học qua bài giảng được ghi hình.',
  // Study-only site: no search indexing (BR-1.8). robots.txt and X-Robots-Tag say the same.
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const content = (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
  return process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
    ? <ClerkProvider>{content}</ClerkProvider>
    : content;
}
