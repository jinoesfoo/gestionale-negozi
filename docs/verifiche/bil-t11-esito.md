# BIL-T11 — Esito della prova manuale nel sandbox di Openapi

Esito dei passi di `docs/verifiche/bil-t11.md`, scritto da Claude sotto dettatura dell'utente, che lancia i passi nel
suo terminale con lo script usa e getta preparato in fase codice (fuori dal progetto) e incolla le uscite, che non
contengono il token.

- Data: 15/12/2026.
- OAS di Openapi letta quel giorno: API «SDI» 1.2.1 (`https://console.openapi.com/oas/en/sdi.openapi.json`).
- Indirizzo: `https://test.sdi.openapi.it` (sandbox).

## Prima di cominciare

- Account Openapi aperto come privato: la partita IVA si apre a gennaio 2027, e la console la chiede solo per un
  account con partita IVA.
- Token del sandbox creato nella console, «Autenticazione» › «Lista Token Sandbox» › «Nuovo token», con il solo
  servizio «Fatturazione Elettronica SDI» e scadenza 15/01/2027. Sta nel gestore di password e in un file di ambiente
  dell'utente fuori dal progetto, insieme al codice fiscale dell'utente (`SDI_SANDBOX_TAX_CODE`), che lo script usa solo
  nel sandbox, non stampa e non va in git.
- Dati dell'emittente in `src/config/platform.ts`: persona fisica, partita IVA e codice fiscale provvisori (undici zeri)
  fino a gennaio 2027; nello script il codice fiscale vero prende il posto di quello provvisorio.
- Configurazione dell'azienda nel sandbox (`POST /business_registry_configurations`), con il codice fiscale come
  `fiscal_id`, un'email di servizio, `apply_signature` e `apply_legal_storage` spenti: risposta 200.
- Domande all'assistenza di Openapi (trasmissione dal sandbox, durata del download): fatte, risposte sotto.

## Passi

| # | Esito |
|---|---|
| 1 | Primo tentativo: `http_403`. Con la diagnosi (la stessa fattura mandata senza l'adattatore, per leggere la risposta): `GET /business_registry_configurations` e `GET /invoices` 200 (il token ha i permessi), `POST /invoices` 403 con `{"message":"Missing configuration for fiscal Id: 00000000000","error":389}`. Openapi riconosce il cedente dall'`IdFiscaleIVA` della fattura, che deve essere il `fiscal_id` di una configurazione dell'azienda: in produzione la configurazione va fatta con la partita IVA, la stessa di `invoicing.issuer.vatNumber`. Nel sandbox, senza partita IVA, lo script mette il codice fiscale anche nell'`IdFiscaleIVA`. Il 403 con l'errore 389 non è fra le risposte documentate dalla OAS. Secondo tentativo, con il codice fiscale: emessa, uuid `01a27aa5-f2de-709f-8cd2-583cdd58fc05`, numero 900002 del 15/12/2026 (il 900001 l'ha consumato il primo tentativo, solo nello script). Nessun 400 o 422: il FatturaPA di `fatturapa.ts` è accettato |
| 2 | Subito dopo l'emissione: `marking` `"sent"` (nessun `waiting` visto), `sdi_file_name` `IT10442360961ACB26_00IMc.xml` (il nome del file lo dà l'intermediario che trasmette, con la sua partita IVA, non quella del cedente); `getStatus` dell'adattatore: `{ status: 'sent', reason: null }` |
| 3 | `POST /simulate/customer-notification` con `{ uuid, notification: "RC" }`: 200. Dopo 10 secondi ancora `sent`; dopo circa 3 minuti `marking` `"delivered"`, e `getStatus` dell'adattatore `{ status: 'accepted', reason: null }`. Il sandbox aggiorna lo stato in ritardo, non subito |
| 4 | Emessa, uuid `01a27aaa-ad45-7137-8690-955d8b689f7e`, numero 900003; simulazione NS: 200. Dopo circa un quarto d'ora `marking` `"rejected"` → `rejected` con il motivo `rejected` (dettagli sotto la tabella) |
| 5 | `findByIdempotencyKey` con l'id di riga e il numero 900002: trova il documento del passo 1 (stesso uuid); con il numero 9000021 nessun documento; il `payload` contiene l'id della riga (`ID-RIGA`) |
| 6 | Nota di credito TD04 collegata alla fattura del passo 1: emessa, uuid `01a27ab0-c92d-759e-8915-d92454b5a527`, numero 900004 |
| 7 | `downloadDocument`: `application/pdf`, nome `IT10442360961ACB26_00IMc.pdf` (da `sdi_file_name`), 24754 byte, inizia con `%PDF-`; è la copia di cortesia della fattura (cedente, cessionario, TD01 900002 del 15-12-2026, le due causali, le due righe con `N2.2`, `ID-RIGA`, bollo 2,00, totale 80,00). XML con `Accept: application/xml`: `application/xml`, 2959 byte, il FatturaPA inviato (FPR12, RF19, TD01, `BolloVirtuale` SI, `ImportoBollo` 2.00, `ImportoTotaleDocumento` 80.00, `ID-RIGA`), con `IdTrasmittente` e `ProgressivoInvio` sostituiti da quelli dell'intermediario |
| 8 | Fattura con una riga da 49,00 € e una ripartizione da −24,00 €: emessa, uuid `01a27ab0-edd5-7b05-8722-5ab40d922a01`, numero 900005. Le righe negative sono accettate: la decisione 10 resta com'è |
| 9 | Fattura con la descrizione «Modulo «Città» da 10 € al mese, più è»: emessa, uuid `01a27ab0-f8d8-71e2-9fdd-1cc52e408f4e`, numero 900006. Nel PDF (`IT10442360961ACB26_00IMs.pdf`) la descrizione è «Modulo «Città» da 10 euro al mese, più è»: «€» è diventato «euro», le lettere accentate e le virgolette «» sono rimaste |
| 10 | Credito del sandbox messo a 0 € dall'utente nella console («Preferenze» › «Sandbox», «Credito attuale della Sandbox 0 €»). Un primo tentativo (fattura 900007) era partito con il credito già rimesso a 100 €, e non conta. Con il credito a 0 €: fattura 900008 emessa (uuid `01a27b5b-8548-7e08-bde7-411096105b91`), e la stessa fattura mandata senza l'adattatore risponde 200 `{"message":"Created 1  invoice","success":true}`. Il sandbox non controlla il credito per l'API «SDI», quindi il 402 (errore 611) non si può provare lì: resta coperto dai test dell'adattatore (`http_402`) e si vede in produzione, dove `infra/README.md` («Dashboard Stripe», BIL-T11, punto 4) dice che cosa fare |

Seguito del passo 4: più di 5 minuti dopo la simulazione NS la fattura 900003 era ancora `sent` (la fattura 900005, senza simulazioni, anche, com'è giusto); riletta dopo il passo 10, circa un quarto d'ora dopo la simulazione: `marking` `"rejected"`, e `getStatus` dell'adattatore `{ status: 'rejected', reason: 'rejected' }`. Lo scarto arriva come la ricevuta, con un ritardo più lungo.

## Che cosa cambia rispetto alla specifica

- Openapi riconosce il cedente dall'`IdFiscaleIVA` della fattura: la configurazione dell'azienda (`fiscal_id`) va fatta con la partita IVA di `invoicing.issuer.vatNumber`. Una configurazione diversa dà 403 con l'errore 389 «Missing configuration for fiscal Id», non documentato nella OAS: per l'adattatore è `http_403`, la riga va in `error` e la segnala il resoconto delle 8:00. Scritto in `infra/README.md`, «Dashboard Stripe», BIL-T11.
- Il sandbox aggiorna lo stato dopo una notifica simulata con qualche minuto di ritardo (fino a un quarto d'ora per lo scarto): per `invoicing.pollStatus`, che gira ogni ora, non cambia nulla.
- L'intermediario sostituisce `IdTrasmittente` e `ProgressivoInvio`, e dà il nome al file (`sdi_file_name`): il nome del PDF scaricato viene da lì, come previsto dalla decisione 15.

## Risposte dell'assistenza di Openapi

Risposta del 16/12/2026 (dalla sezione «Supporto» della console), riportata dall'utente:

- **Prima delle risposte:** per una nuova integrazione Openapi consiglia «Invoice» (`invoice.openapi.com`), «il servizio principale su cui Openapi concentra lo sviluppo per la fatturazione elettronica italiana», mentre `sdi.openapi.it` è «il servizio storico in via di dismissione». Su Invoice manca solo la conservazione a norma italiana, che c'è su `sdi.openapi.it`. Integrazione: `POST /IT-configurations`, invio del FatturaPA in XML su `POST /IT-invoices`, codice destinatario `PIC7CPS`. Nessuna data di dismissione indicata.
- **1, trasmissione dal sandbox:** no. Nel sandbox lo SDI non è reale: i documenti di `POST /invoices` non vengono mai trasmessi allo SDI reale e non cambiano stato da soli; gli esiti si provano con `POST /simulate/customer-notification` (e le fatture passive con `POST /simulate/supplier-invoice`). Coerente con i passi 3 e 4.
- **2, durata del download:** su `sdi.openapi.it` non c'è una durata garantita di disponibilità dei documenti via API: Openapi consiglia di scaricare e salvare fatture e notifiche nel proprio gestionale. Con la conservazione a norma attiva sulla configurazione, i documenti conservati restano 10 anni sulla piattaforma di conservazione, consultabili ed esportabili con le sue credenziali, non via API. Su Invoice le fatture inviate e ricevute restano consultabili via API per 3 mesi.
- **3, account privato e partita IVA:** dal punto di vista dell'API, con la partita IVA si crea la configurazione con `POST /business_registry_configurations` (su Invoice `POST /IT-configurations`), con la partita IVA e un'email dedicata. Sul passaggio dell'account da privato a partita IVA nessuna risposta diretta.
- **4, Oauth V2:** domanda aggiunta dopo; risposta da annotare.

Domande inviate:

1. Il sandbox trasmette mai allo SDI?
2. Per quanto tempo un documento resta scaricabile via API?
3. Un account aperto come privato si può trasformare in uno con partita IVA, o ne serve uno nuovo?
4. La console chiede di aderire al programma di accesso anticipato per «Oauth V2» entro il 31/12/2026, altrimenti la disattiva: i token creati dalla console («Autenticazione») e usati con l'API «Fatturazione Elettronica SDI» continuano a funzionare senza Oauth V2? (Il gestionale non chiama Oauth V2; l'utente non ha aderito.)

# Seconda prova: Openapi «Invoice»

Prova della lista riscritta di `docs/verifiche/bil-t11.md`, dopo il piano rivisto del 16/12/2026 (05, note di BIL-T11),
con lo script usa e getta riscritto per Invoice. Data: 17/12/2026. OAS «Invoice» 1.9.1, letta il 16/12/2026.
Indirizzo: `https://test.invoice.openapi.com` (sandbox).

## Prima di cominciare

- Token nuovo del sandbox con il solo servizio «Invoice», nel gestore di password e nel file di ambiente dell'utente
  (con `SDI_API_URL=https://test.invoice.openapi.com` e il codice fiscale dell'utente, che resta fuori da git). Il token
  della prima prova, con il servizio «Fatturazione Elettronica SDI», si cancella dopo il passo 1.
- L'email di servizio della configurazione è, nel sandbox, la casella personale dell'utente; per la produzione serve
  una casella dedicata alla piattaforma (`infra/README.md`, «Dashboard Stripe», BIL-T11, punto 2).

## Passi

| # | Esito |
|---|---|
| 1 | `POST /IT-configurations` con il codice fiscale come `fiscal_id`, il nome, l'email di servizio e `customer_invoice: true`: 200. `GET /IT-configurations/<fiscal_id>`: 200, `customer_invoice` vero. Codice fiscale ed email già usati il giorno prima dalla configurazione dell'API «SDI» non hanno dato conflitti |
| 2 | Fattura TD01 da 80 € (78 € più «Bollo in fattura» da 2 €) con l'adattatore: emessa, id `6b2319a8bb746b1f74065dd5`, numero 910001 del 17/12/2026. Nessun 400, 403 o 422: Invoice accetta il FatturaPA di `fatturapa.ts` |
| 3 | Subito dopo l'emissione: `state` `"NEW"`, `sdi_status` `"BOOKED"`, `sdi_filename` `"IT12485671007_4ZLC.xml"` (il nome lo dà l'intermediario); `getStatus` `sent`. Dopo 2 minuti: `"SENT"`, `"SENT"` → `sent`. Dopo circa 12 minuti, senza simulazioni: `"DONE"`, `"DELIVERED"` → `{ status: 'accepted', reason: null }`; lo stesso per la nota di credito del passo 5 (`IT12485671007_4ZLD.xml`). Esito del [VERIFICA]: nel sandbox di Invoice una fattura emessa arriva da sola a `DONE` (consegnata) in pochi minuti; lo scarto non si simula, e `rejected` resta coperto dai test dell'adattatore |
| 4 | `findByIdempotencyKey` con l'id di riga e il numero 910001: trova il documento del passo 2 (stesso id), confermato dall'`ID-RIGA` del suo XML; con 9100011 nessun documento |
| 5 | Nota di credito TD04 collegata alla fattura del passo 2: emessa, id `6b231a8435d6a6bc73027469`, numero 910002 |
| 6 | Con l'adattatore (`Accept` e `Content-Type` insieme): PDF di 33006 byte che inizia con `%PDF-1.4` ed è la copia di cortesia della fattura (TD01 910001 del 17/12/2026, totale 80,00, bollo 2,00); XML di 3621 byte, il FatturaPA inviato (FPR12, TD01, 910001, RF19, `BolloVirtuale` SI, totale 80.00, `N2.2`, `ID-RIGA` con l'id della riga). Con una sola intestazione: solo `Accept: application/pdf` → 200 in JSON (il documento, non il PDF); solo `Content-Type: application/pdf` → il PDF; solo `Accept: application/xml` → 200, `application/xml; charset=utf-8`, 2930 byte, un XML diverso da quello inviato; solo `Content-Type: application/xml` → l'XML inviato, 3621 byte. Esito del [VERIFICA]: conta `Content-Type`, come dice la OAS; l'adattatore manda le due intestazioni e riceve i documenti giusti |
| 7 | Con la stessa funzione del lavoro orario (`saveDocumentFiles`) e l'emulatore S3 locale: `platform/invoices/2026/97041a80-eff8-4743-b4f2-47a0b6c0c86c.pdf` (33006 byte, `application/pdf`) e `.xml` (3621 byte, `application/xml`), riletti con `getObject`. L'XML è uguale byte per byte a quello del passo 6; il PDF ha la stessa dimensione ma byte diversi: Invoice rigenera il PDF a ogni richiesta (per esempio con la data di creazione), quindi il confronto byte per byte vale solo per l'XML |
| 8 | Fattura con una riga da 49,00 € e una ripartizione da −24,00 €: emessa, id `6b231a90bb746b1f74065dd6`, numero 910003. Le righe negative sono accettate anche da Invoice |
| 9 | Fattura con «Modulo «Città» da 10 € al mese, più è»: emessa, id `6b231a9235d6a6bc7302746a`, numero 910004; nel PDF la descrizione è «Modulo «Città» da 10 euro al mese, più è» |
| 10 | Credito del sandbox messo a 0 € dall'utente nella console: fattura emessa lo stesso (id `6b231e3235d6a6bc7302746b`, numero 910005). Il sandbox di Invoice non controlla il credito, come quello dell'API «SDI»: il 402 non si prova lì, resta coperto dai test dell'adattatore (`http_402`, con il messaggio sul credito) e si vede in produzione |

Tutti i passi della lista sono fatti: le emissioni, la ricerca, gli stati fino a `accepted`, il download e il salvataggio nell'archivio funzionano con il sandbox di Invoice. Resta da annotare, se arriva, la risposta dell'assistenza sulla domanda 4 della prima parte (Oauth V2).

## Configurazione con i dati provvisori (revisione di BIL-T11, punto 2; 17/12/2026)

I server emettono con i dati provvisori di `src/config/platform.ts` (partita IVA e codice fiscale di undici zeri). Prova
nel sandbox di Invoice con lo script (passi `azienda-provvisoria` ed `emissione-provvisoria`, un'altra email di servizio):

- `POST /IT-configurations` con `fiscal_id` `00000000000`: 422, `{"message":"This fiscal_id already exists","error":112}`.
  L'identificativo è unico su tutta la piattaforma di Openapi e un altro utente lo ha già registrato: la configurazione
  provvisoria non si può creare.
- Emissione con l'emittente così com'è (`IdFiscaleIVA` di zeri): l'adattatore risponde `not_found`, cioè Openapi
  risponde 404 a `POST /IT-invoices`, perché nell'account non c'è una configurazione con quell'identificativo.

Esito: fino alla partita IVA vera (gennaio 2027) i server non possono emettere nel sandbox con i dati provvisori; ogni
emissione finirebbe in `error`. Le scelte che seguono sono nella specifica (05, note di BIL-T11).

Limite noto del server di test fino alla partita IVA (settima revisione, 17/12/2026): con il fornitore finto, dopo
ogni rilascio le fatture emesse prima restano «Inviata» e il controllo orario ne scrive l'errore `not_found` nel
registro; nessun effetto in produzione (05, note di BIL-T11).
