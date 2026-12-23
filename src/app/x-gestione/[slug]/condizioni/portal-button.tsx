'use client';
// Il pulsante del portale dei pagamenti di Stripe sulla pagina /n/<slug>/condizioni (05 BIL-003; 08 OPS-048; OPS-T11,
// piano rivisto): solo per il titolare di un negozio che ha già un cliente Stripe. Il portale resta aperto anche senza
// le condizioni accettate, così chi non vuole accettarle può disdire, cambiare carta e scaricare le ricevute. Manda un
// POST JSON a /n/<slug>/api/billing/portal (la route ricontrolla accesso e permesso) e porta il browser sull'indirizzo
// ricevuto; un errore mostra il messaggio della risposta in un elemento role="alert".
import { useState } from 'react';

const FALLBACK = 'Operazione non riuscita: riprova tra qualche minuto.';

export function PortalButton({ slug }: { slug: string }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function openPortal() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/n/${slug}/api/billing/portal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const body = (await response.json().catch(() => ({}))) as { url?: unknown; message?: unknown };
      if (response.status === 200 && typeof body.url === 'string') {
        window.location.assign(body.url);
        return;
      }
      setError(typeof body.message === 'string' ? body.message : FALLBACK);
    } catch {
      setError(FALLBACK);
    }
    setBusy(false);
  }

  return (
    <div>
      <button type="button" onClick={() => void openPortal()} disabled={busy}>
        Disdici o gestisci il pagamento
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </div>
  );
}
