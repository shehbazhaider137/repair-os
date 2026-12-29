import type { Metadata, Viewport } from 'next';

/*
 * Metadata, viewport and <html lang> shared by every root layout. No CSS or client components here, so the lean
 * public document (public-document.tsx) can use them without pulling in the staff app's providers.
 */

export const rootMetadata: Metadata = {
  title: { default: 'RepairOS', template: '%s · RepairOS' },
  description: 'Repair shop management: tickets, customers, inventory and POS.',
};

export const rootViewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

/** A BCP 47 tag ("en-GB") for <html lang>; anything unexpected falls back to "en". */
export function htmlLang(locale: string | null | undefined): string {
  return locale && /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale) ? locale : 'en';
}
