// Sentry nel browser (08 OPS-012 e §Sentry; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», Browser).
// Next.js esegue questo file nel browser prima del codice dell'app. Legge i meta del layout radice e, se ci sono,
// avvia @sentry/nextjs con le opzioni del browser; senza meta non avvia nulla (sviluppo, e2e, DSN segnaposto). Se il
// documento è ancora in caricamento e i meta non ci sono ancora, aspetta DOMContentLoaded e riprova una volta.
import { captureRouterTransitionStart, init } from '@sentry/nextjs';
import { browserSentryOptions, readBrowserSentryConfig } from '@/lib/sentry-browser';

function startSentry(): boolean {
  const config = readBrowserSentryConfig(document);
  if (config === null) return false;
  init(browserSentryOptions(config));
  return true;
}

if (!startSentry() && document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void startSentry(), { once: true });
}

// Sentry lo chiede per non avvisare in build; con le tracce spente non fa nulla.
export const onRouterTransitionStart = captureRouterTransitionStart;
