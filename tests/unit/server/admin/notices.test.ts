import { describe, expect, it } from 'vitest';
import { adminNotice } from '@/server/admin/notices';

// I messaggi degli esiti delle azioni del pannello (07 ADM-005, ADM-012, ADM-014; ADM-T03, note (9), (10), (11) del
// piano e (b), (g) della fase test, 17/12/2026), funzione pura di src/server/admin/notices.ts. Ogni azione server, dopo
// requireAdmin(), rimanda alla sua pagina con il parametro `esito=<codice>`; la pagina passa il valore ad
// adminNotice(codice) e la vista mostra il messaggio in un elemento role="status" (kind 'ok') o role="alert" (kind
// 'error'). adminNotice dà { kind, text } per i codici dell'elenco qui sotto, null per ogni altro valore (mancante,
// sconosciuto, il nome di una proprietà di Object, scritto con altre maiuscole). Fissati in fase test, con l'esito di
// ciascuna funzione di src/server/admin/ da cui nascono:
// - riusciti (kind 'ok'): modulo-dato (grantModule), modulo-tolto (revokeModule), piano-cambiato (changePlanFromPanel),
//   chiuso (closeShopFromPanel), riaperto (reopenShopFromPanel), invito-reinviato (resendOwnerInvite),
//   tentativo-accodato (requestSdiInvoice 'retry'), riemissione-accodata (requestSdiInvoice 'reissue');
// - non riusciti (kind 'error'), uno per codice d'errore: email-non-accodata (chiusura, riapertura o reinvio riusciti,
//   ma l'email non si è accodata: emailsQueued 0 con titolari attivi, o emailQueued falso; l'azione resta fatta),
//   negozio-non-trovato (SHOP_NOT_FOUND), negozio-chiuso (SHOP_CLOSED), modulo-non-valido (errore 'module' di
//   checkModuleGrantInput), scadenza-non-valida (errore 'endsOn'), richiesta-non-valida (errore 'source',
//   INVALID_REQUEST, o un modulo inviato senza i campi attesi), modulo-attivo (MODULE_ACTIVE), prova-usata
//   (TRIAL_USED, con la frase della nota (3) del piano), niente-da-togliere (NOTHING_TO_REVOKE), motivo-non-valido
//   (checkCloseReason, INVALID_REASON), gia-chiuso (ALREADY_CLOSED), non-riapribile (NOT_REOPENABLE),
//   senza-abbonamento (NO_SUBSCRIPTION), stesso-piano (SAME_PLAN), prezzo-non-configurato (PRICE_NOT_CONFIGURED),
//   stripe-non-configurato (BILLING_NOT_CONFIGURED), stripe-non-raggiungibile (STRIPE_UNAVAILABLE),
//   fattura-non-trovata (NOT_FOUND), stato-cambiato (WRONG_STATUS), gia-riemessa (ALREADY_REISSUED),
//   coda-non-disponibile (QUEUE_UNAVAILABLE), titolare-attivo (OWNER_ACTIVE), nessun-invito (NO_OWNER_INVITE).
// Ogni codice ha un testo suo, in italiano, senza valori. In fase test il modulo non esiste: il file fallisce al
// caricamento.

const OK_CODES = [
  'modulo-dato',
  'modulo-tolto',
  'piano-cambiato',
  'chiuso',
  'riaperto',
  'invito-reinviato',
  'tentativo-accodato',
  'riemissione-accodata',
];

const ERROR_CODES = [
  'email-non-accodata',
  'negozio-non-trovato',
  'negozio-chiuso',
  'modulo-non-valido',
  'scadenza-non-valida',
  'richiesta-non-valida',
  'modulo-attivo',
  'prova-usata',
  'niente-da-togliere',
  'motivo-non-valido',
  'gia-chiuso',
  'non-riapribile',
  'senza-abbonamento',
  'stesso-piano',
  'prezzo-non-configurato',
  'stripe-non-configurato',
  'stripe-non-raggiungibile',
  'fattura-non-trovata',
  'stato-cambiato',
  'gia-riemessa',
  'coda-non-disponibile',
  'titolare-attivo',
  'nessun-invito',
];

/** Il testo del messaggio di un codice dell'elenco. */
function textOf(code: string): string {
  const notice = adminNotice(code);
  expect(notice, code).not.toBeNull();
  return notice!.text;
}

describe('adminNotice', () => {
  it.each(OK_CODES)('ADM-005 ADM-012 ADM-014: l’esito riuscito %s ha un messaggio di tipo ok', (code) => {
    expect(adminNotice(code)).toEqual({ kind: 'ok', text: expect.stringMatching(/\S/) });
  });

  it.each(ERROR_CODES)('ADM-005 ADM-012 ADM-014: l’esito non riuscito %s ha un messaggio di tipo error', (code) => {
    expect(adminNotice(code)).toEqual({ kind: 'error', text: expect.stringMatching(/\S/) });
  });

  it('ADM-005 ADM-012 ADM-014: ogni esito ha un testo suo, senza valori vuoti né marcatori HTML', () => {
    const texts = [...OK_CODES, ...ERROR_CODES].map(textOf);
    expect(new Set(texts).size).toBe(texts.length);
    for (const text of texts) {
      expect(text).not.toMatch(/\b(undefined|null|NaN)\b/);
      expect(text).not.toMatch(/<[a-z/][^>]*>/i);
    }
  });

  it('ADM-005: una seconda prova dello stesso modulo dice «Questo negozio ha già usato la prova di questo modulo»', () => {
    expect(textOf('prova-usata')).toContain('Questo negozio ha già usato la prova di questo modulo');
  });

  it('ADM-012: il motivo non valido ricorda che servono almeno 10 caratteri', () => {
    expect(textOf('motivo-non-valido')).toMatch(/\b10\b/);
  });

  it('ADM-012: un’azione fatta con l’email non accodata lo dice', () => {
    expect(textOf('email-non-accodata')).toMatch(/email/i);
  });

  it('ADM-005 ADM-012: gli errori di Stripe nominano Stripe', () => {
    expect(textOf('stripe-non-configurato')).toMatch(/Stripe/);
    expect(textOf('stripe-non-raggiungibile')).toMatch(/Stripe/);
  });

  it.each([
    ['mancante', undefined],
    ['vuoto', ''],
    ['sconosciuto', 'esito-inventato'],
    ['con altre maiuscole', 'CHIUSO'],
    ['il nome di una proprietà di Object', 'toString'],
    ['il prototipo', '__proto__'],
  ])('ADM-005 ADM-012 ADM-014: un esito %s non ha messaggio (null)', (_label, code) => {
    expect(adminNotice(code)).toBeNull();
  });
});
