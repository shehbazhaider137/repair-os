'use client';

import { Theme } from '@astryxdesign/core/theme';
import type { ReactNode } from 'react';
import { defaultThemeSlug, themes } from '../../../astryx-themes';

/**
 * The only provider the public status page needs (Sprint 9): the Astryx theme. The staff app's `Providers` (React
 * Query client, Next link adapter, service-busy notice) are not used by this page, and leaving them out keeps them
 * out of its per-request render and its client bundle. Links on the page are tel:/WhatsApp, plain anchors.
 */
export function PublicTheme({ children }: { children: ReactNode }) {
  return <Theme theme={themes[defaultThemeSlug]}>{children}</Theme>;
}
