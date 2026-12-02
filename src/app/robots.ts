import type { MetadataRoute } from 'next';

/** The site serves invited study participants only; ask every crawler to stay out (BR-1.8). */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', disallow: '/' } };
}
