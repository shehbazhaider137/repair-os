import type { ReactNode } from 'react';
import './globals.css';
import { PublicTheme } from '@/components/public/PublicTheme';
import { htmlLang } from './root-meta';

/** The <html> document of the public status page (s/[token]): the same CSS and theme as the app, no app providers. */
export function PublicDocument({ lang, children }: { lang: string; children: ReactNode }) {
  return (
    <html lang={htmlLang(lang)}>
      <body>
        <PublicTheme>{children}</PublicTheme>
      </body>
    </html>
  );
}
