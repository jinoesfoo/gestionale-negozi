import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { browserSentryMeta } from '@/lib/sentry-config';

// I meta di Sentry per il browser (08 OPS-012; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Browser):
// DSN, ambiente e versione letti all'ora della richiesta (connection()), così il pacchetto del browser non contiene il
// DSN e un'unica immagine serve test e prod. Con il segnaposto di SENTRY_DSN non si scrive nessun meta.
export default async function RootLayout({ children }: { children: ReactNode }) {
  await connection();
  const sentryMeta = browserSentryMeta(process.env);
  return (
    <html lang="it">
      <head>
        {sentryMeta.map((meta) => (
          <meta key={meta.name} name={meta.name} content={meta.content} />
        ))}
      </head>
      <body>{children}</body>
    </html>
  );
}
