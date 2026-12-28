const DEFAULT_SITE_URL = 'https://acoor-clinic.vercel.app';

/**
 * Returns the canonical public site origin (without a trailing slash).
 * Configure NEXT_PUBLIC_SITE_URL in your hosting dashboard (e.g. Hostinger,
 * Vercel, Render) to switch domains without changing any source code.
 */
export function getSiteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (
        parsed.protocol === 'https:' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1'
      ) {
        return parsed.origin;
      }
    } catch {
      // Ignore malformed NEXT_PUBLIC_SITE_URL and fall back safely
    }
  }
  return DEFAULT_SITE_URL;
}
