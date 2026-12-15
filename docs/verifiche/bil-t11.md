# BIL-T11 — Prova manuale nel sandbox del fornitore SDI (Openapi)

Lista di controllo della prova manuale di BIL-T11 (05, riga del compito: «una prova manuale sul sandbox del fornitore
(compreso il download di un documento, per il [VERIFICA] sul formato) annotata in `docs/verifiche/bil-t11.md`»; note
del piano di BIL-T11, decisioni 1, 4, 5, 9, 10 e 15, e «Prova manuale»). Scritta in fase test; dopo la fase test non
cambia. Si esegue in fase codice, quando l'adattatore esiste; l'esito si annota in `docs/verifiche/bil-t11-esito.md`
(lo scrive l'utente, o Claude sotto sua dettatura).

**Chi fa cosa.** Nel pannello di Openapi agisce l'utente: account, sandbox, configurazione dell'azienda, credito e
token sono suoi, e il token è un segreto. Il token non passa mai in chat, in git, nei file del progetto né nei
comandi: sta solo nel file di ambiente locale che l'utente scrive (`.env.worker` o un file di ambiente usa e getta, mai
letto da Claude). Claude prepara i comandi e legge le uscite, che non contengono il token.

**Prima di cominciare** (passi dell'utente, con l'aiuto della guida in `infra/README.md`, sottosezione «BIL-T11» di
«Dashboard Stripe»):

- account Openapi aperto; sandbox attivato dalla console (Preferences → Sandbox) con il «sandbox credit»;
- configurazione dell'azienda nel sandbox (`POST /business_registry_configurations`) con la P.IVA della piattaforma
  e un'email di servizio (unica su tutta la piattaforma e non modificabile);
- token del sandbox con gli scope di invio, lettura e download delle fatture;
- dati veri dell'emittente in `invoicing.issuer` di `src/config/platform.ts` (decisione 8), dati dall'utente;
- risposta dell'assistenza di Openapi alle due domande: il sandbox trasmette mai allo SDI? Per quanto tempo un
  documento resta scaricabile via API (e vale il limite di 2 anni dell'archivio di A-Cube)?

## Passi ed esiti attesi

| # | Passo | Esito atteso |
|---|---|---|
| 1 | Con `SDI_PROVIDER=openapi`, `SDI_API_URL=https://test.sdi.openapi.it` e il token del sandbox, emettere con l'adattatore (`issueInvoice`) una fattura TD01 di prova da 80 € (riga di 78 € e «Bollo in fattura» da 2 €), con la P.IVA di prova che Openapi indica per il sandbox come cliente | Risposta 200 con un `uuid`; nessun errore 400 o 422 sul tracciato: lo schema FatturaPA generato da `fatturapa.ts` è accettato |
| 2 | Leggere il documento (`getStatus`, cioè `GET /invoices/{uuid}`) più volte, a qualche minuto di distanza | La sequenza reale di `marking` (per esempio `waiting`, poi `sent`): annotarla; ogni valore visto è fra quelli di `statusFromMarking` |
| 3 | Simulare la ricevuta di consegna (`POST /simulate/{type}` con RC sul documento del passo 1), poi `getStatus` | `marking` `delivered` → `accepted` |
| 4 | Emettere una seconda fattura e simulare lo scarto (NS), poi `getStatus` | `marking` `rejected` → `rejected` con il motivo |
| 5 | `findByIdempotencyKey` con l'id di riga e il numero del documento del passo 1; poi con un numero che contiene quello del passo 1 (per esempio lo stesso numero con una cifra in più) | La ricerca per `invoiceNumber` trova il documento del passo 1 e solo con il numero esatto; il `payload` contiene l'id della riga scritto in `AltriDatiGestionali` (`ID-RIGA`) |
| 6 | Emettere una nota di credito TD04 collegata alla fattura del passo 1 (`DatiFattureCollegate`) | Risposta 200 con un `uuid` |
| 7 | Scaricare il documento del passo 1 con `downloadDocument` (PDF) e, a mano, l'XML (`GET /invoices_download/{uuid}` con `Accept: application/xml`) | Il PDF si apre ed è la copia di cortesia della fattura; il nome del file viene da `sdi_file_name`; l'XML è il FatturaPA inviato |
| 8 | Emettere una fattura con una riga di ripartizione negativa (per esempio −24,00 €) e totale positivo | Accettata (annotare); se il fornitore la rifiuta, la decisione 10 vuole le ripartizioni compensate in una riga unica: si torna alla fase test |
| 9 | Emettere una fattura con una descrizione che contiene «€» e una lettera accentata | Accettata; nel PDF «€» è diventato «euro» e la lettera accentata è rimasta |
| 10 | Con il credito del sandbox a zero, se la console lo permette, un'emissione | InvoicingProviderError `http_402` con il messaggio sul credito; altrimenti annotare che il caso non si può provare nel sandbox |

## Cosa si annota nell'esito

- Data, versione della OAS di Openapi letta quel giorno, esito di ogni passo e la sequenza di `marking` vista.
- Le risposte dell'assistenza alle due domande (trasmissione dal sandbox, durata del download).
- Ogni differenza fra quello che fa il sandbox e quello che dicono la specifica o le verifiche anticipate: va anche
  nella specifica (05, note del piano di BIL-T11), e se cambia un requisito si torna al piano.
