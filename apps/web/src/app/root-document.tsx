import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';
import { htmlLang, rootMetadata, rootViewport } from './root-meta';

/*
 * The <html> document of the staff app ((main)/layout.tsx), the unsubscribe page (u/[token]) and the 404. The
 * public status page (s/[token]) is a separate root layout, so it can set <html lang> from the shop's locale, and
 * uses the lighter public-document.tsx (theme only, no app providers).
 */

export { htmlLang, rootMetadata, rootViewport };

export function RootDocument({ lang, children }: { lang: string; children: ReactNode }) {
  return (
    <html lang={htmlLang(lang)}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
