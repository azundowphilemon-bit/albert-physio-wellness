'use client';

import { usePathname } from 'next/navigation';

/**
 * Renders the minimal global footer ONLY on pages that do not render their own
 * full site footer (`/` and `/about`), preventing duplicate footer landmarks.
 */
export default function ConditionalFooter() {
  const pathname = usePathname();
  if (pathname === '/' || pathname === '/about') {
    return null;
  }

  return (
    <footer>
      &copy; {new Date().getFullYear()} ACOOR - Africa Clinic of Osteopathy and Rehabilitation.
    </footer>
  );
}
