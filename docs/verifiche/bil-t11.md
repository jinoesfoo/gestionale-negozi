# BIL-T11 — Prova manuale nel sandbox del fornitore SDI (Openapi «Invoice»)

Lista di controllo della prova manuale di BIL-T11 (05, riga del compito: «una prova manuale sul sandbox del fornitore
(compreso il download di un documento, per il [VERIFICA] sul formato) annotata in `docs/verifiche/bil-t11.md`»; piano
rivisto di BIL-T11 del 16/12/2026, decisioni R1, R2, R3, R4 e R8). Riscritta in fase test dopo il piano rivisto: la
prima prova, sull'API «SDI» (`sdi.openapi.it`), è nella prima parte di `docs/verifiche/bil-t11-esito.md`, e le sue
scoperte valgono ancora dove non dipendono dall'API (FatturaPA accettato, riga negativa, «€», configurazione per
partita IVA). Dopo la fase test la lista non cambia. Si esegue in fase codice, quando l'adattatore su Invoice esiste;
l'esito si annota in una seconda parte di `docs/verifiche/bil-t11-esito.md` (lo scrive l'utente, o Claude sotto sua
dettatura).

**Chi fa cosa.** Nella console di Openapi agisce l'utente: account, sandbox, credito e token sono suoi, e il token è un
segreto. Il token non passa mai in chat, in git, nei file del progetto né nei comandi: sta solo in un file di ambiente
dell'utente fuori dal progetto, mai letto da Claude, insieme al codice fiscale dell'utente che fa da identificativo
dell'azienda nel sandbox fino alla partita IVA (gennaio 2027). Claude prepara lo script usa e getta e i comandi, e
legge le uscite, che non contengono il token né il codice fiscale.

**Prima di cominciare** (passi dell'utente, con l'aiuto di `infra/README.md`, sottosezione «BIL-T11» di «Dashboard
Stripe»):

- token nuovo del sandbox con il servizio di Invoice (console, «Autenticazione» › «Lista Token Sandbox» › «+ Nuovo
  token»), nel gestore di password e nel file di ambiente dell'utente con `SDI_API_URL=https://test.invoice.openapi.com`;
- per il passo 7, le variabili `S3_*` dell'emulatore locale dell'archivio (quelle che l'utente ha già nei suoi file di
  ambiente locali), passate allo script con un secondo `--env-file`.

## Passi ed esiti attesi

| # | Passo | Esito atteso |
|---|---|---|
| 1 | Configurazione dell'azienda: `POST /IT-configurations` con `fiscal_id` (nel sandbox il codice fiscale dell'utente), `name`, un'email di servizio e `customer_invoice: true`; poi `GET /IT-configurations/{fiscal_id}` | Risposta 200; la configurazione letta ha `customer_invoice` vero |
| 2 | Con `SDI_PROVIDER=openapi`, `SDI_API_URL=https://test.invoice.openapi.com` e il token del sandbox, emettere con l'adattatore (`issueInvoice`) una fattura TD01 da 80 € (riga di 78 € e «Bollo in fattura» da 2 €) | Risposta 200 con un `id`; nessun 400, 403 o 422: il FatturaPA di `fatturapa.ts` è accettato anche da Invoice |
| 3 | Leggere il documento (`getStatus`, cioè `GET /IT-invoices/{id}`) più volte, per almeno 15 minuti | La sequenza reale di `state` e di `details.sdi_status` (la OAS dice da `BOOKED` a `SENT` entro 60 secondi): annotarla; ogni `state` visto è fra quelli di `statusFromState`. [VERIFICA: se nel sandbox la fattura arriva da sola a `DONE`; altrimenti annotare che `accepted` e `rejected` si provano solo con i test dell'adattatore] |
| 4 | `findByIdempotencyKey` con l'id di riga e il numero del documento del passo 2; poi con lo stesso numero con una cifra in più | Con il numero esatto trova il documento del passo 2, confermato dall'`ID-RIGA` nel suo XML; con l'altro numero `null` |
| 5 | Emettere una nota di credito TD04 collegata alla fattura del passo 2 (`DatiFattureCollegate`) | Risposta 200 con un `id` |
| 6 | Scaricare il documento del passo 2 con `downloadDocument` nei due formati, PDF e XML (l'adattatore manda `Accept` e `Content-Type`); poi, a mano, le stesse due richieste con una sola delle due intestazioni | PDF che inizia con `%PDF-` ed è la copia di cortesia della fattura; XML che è il FatturaPA inviato. [VERIFICA: quale delle due intestazioni il sandbox guarda davvero: annotarlo] |
| 7 | Salvare PDF e XML del documento del passo 2 nell'archivio locale (l'emulatore S3) con la stessa funzione di salvataggio di `invoicing.pollStatus`, poi rileggerli dall'archivio | Due file in `platform/invoices/<anno>/<id della riga>.pdf` e `.xml`, con i tipi `application/pdf` e `application/xml` e lo stesso contenuto scaricato al passo 6 |
| 8 | Emettere una fattura con una riga di ripartizione negativa (per esempio −24,00 €) e totale positivo | Accettata (annotare); se Invoice la rifiuta, la decisione 10 vuole le ripartizioni compensate in una riga unica: si torna alla fase test |
| 9 | Emettere una fattura con una descrizione che contiene «€» e una lettera accentata, e scaricarne il PDF | Accettata; nel PDF «€» è diventato «euro» e la lettera accentata è rimasta |
| 10 | Con il credito del sandbox a zero, se la console lo permette, un'emissione | `InvoicingProviderError` `http_402` con il messaggio sul credito; altrimenti annotare che il caso non si può provare nel sandbox (con l'API «SDI» il sandbox non controllava il credito) |

## Cosa si annota nell'esito

- Data, versione della OAS «Invoice» letta quel giorno, esito di ogni passo, la sequenza di `state` e `sdi_status` vista,
  e l'esito dei due [VERIFICA] (passi 3 e 6).
- La risposta dell'assistenza alla domanda su «Oauth V2» (i token della console funzionano senza aderire al programma
  di accesso anticipato?), se arriva.
- Ogni differenza fra quello che fa il sandbox e quello che dicono la specifica o la OAS: va anche nella specifica (05,
  note di BIL-T11), e se cambia un requisito si torna al piano.
