# Verifiche anticipate di BIL-T02

BIL-T02 non ha punti [VERIFICA] propri. Questo file segnala al suo piano un esito anticipato di BIL-T05 che lo riguarda.

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di `docs/due-postazioni.md`).
- **Come si usa:** il piano di BIL-T02 legge il punto 1 di `docs/verifiche-anticipate/bil-t05.md` e riporta nella specifica la correzione di «Eventi da abbonare», se l'utente la approva.

## `charge.dispute.updated` fra gli eventi da abbonare

Il [VERIFICA] di BIL-018 (05, riga 50) si chiude con il ripiego previsto dalla specifica. Una richiesta di informazioni che diventa contestazione vera non produce un nuovo `charge.dispute.created`: la stessa Dispute passa da `warning_*` a `needs_response`, e Stripe manda `charge.dispute.updated` (docs.stripe.com/testing-use-cases, riga «Inquiry lost»). La correzione proposta aggiunge quindi `charge.dispute.updated` a «Eventi da abbonare» (05 §Endpoint, riga 113).

Perché conviene farlo in BIL-T02:
- BIL-T02 viene prima di BIL-T05 nella corsia di joo.
- BIL-T02 scrive, nella sua sezione di `infra/README.md`, la procedura con cui l'utente registra gli endpoint delle sandbox dei server, con l'elenco completo degli eventi di §Endpoint.
- Se la voce si corregge nel suo piano, gli endpoint nascono con l'evento giusto e non vanno ritoccati dopo, né sui server né in produzione.

Nel piano di BIL-T02 si controlla anche se la route del webhook ammette solo i tipi di evento elencati: in quel caso `charge.dispute.updated` va aggiunto anche lì.

Il resto della correzione resta a BIL-T05: come si riconosce la creazione di una contestazione vera, l'elenco chiuso degli stati, i dati dell'evento e i test.
