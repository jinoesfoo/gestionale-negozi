// Avvio dell'app (specs/01-fondamenta.md, §Variabili d'ambiente, FON-002).
// Next.js chiama register() una volta all'avvio del server: qui si valida l'ambiente dell'app e si creano le code dei
// lavori (FON-T10), non all'importazione dei moduli, così `next build` funziona senza segreti né database.
// La parte che usa le API di Node sta in instrumentation-node.ts, caricato solo nel runtime Node.js.
// Dopo l'avvio parte Sentry (08 OPS-012; OPS-T04, note del piano del 17/12/2026, «Scelte su Sentry», App), solo con un
// SENTRY_DSN vero. Con Turbopack la build non avvolge pagine e route: gli errori del server arrivano a Sentry da
// onRequestError, che Next.js chiama per ogni errore di una richiesta.
import type { Instrumentation } from 'next';

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // Durante `next build` non ci sono variabili: niente validazione né altre operazioni di avvio.
  if (process.env.NEXT_PHASE === 'phase-production-build') return;

  const { startApp } = await import('./instrumentation-node');
  await startApp();
  const { initServerSentry } = await import('./lib/sentry-server');
  initServerSentry(process.env);
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const { captureRequestError } = await import('@sentry/nextjs');
  captureRequestError(error, request, context);
};
