import { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/siteUrl';

export default function robots(): MetadataRoute.Robots {
  const siteUrl = getSiteUrl();
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/admin', '/it-admin', '/dashboard', '/api/'],
    },
    sitemap: `${siteUrl}/sitemap.xml`,
  };
}
