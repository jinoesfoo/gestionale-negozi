# Verifiche anticipate di BIL-T11

Il file raccoglie gli esiti dei punti da verificare di BIL-T11 controllati in anticipo (fornitore SDI, dicitura del regime e bollo, conservazione a norma, rimborsi Stripe), con le prove, il giudizio della verifica indipendente e le correzioni proposte; «00», «01», «05», «07», «08» e «09» indicano i file di `specs/` con quel numero.

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di docs/due-postazioni.md).
- **Versioni controllate:** Openapi, API «SDI», OAS 1.2.1 (riletta il 24/11/2026), con le OAS OAuth v1 1.0.0 e v2 2.1.1 e il DPA v4.0 del 30/09/2026; A-Cube, API Italy, OpenAPI 1.22.5; Fatture in Cloud, API v2, OpenAPI 2.1.8 (tag `v2.1.8` di `openapi-fattureincloud`); Agenzia delle Entrate: specifiche tecniche SDI v1.10 del 20/11/2026 (con lo schema FatturaPA 1.2.4), schema FatturaPA 1.2.2, guida alla compilazione v1.9 (5/3/2024), guide «La fattura elettronica e i servizi gratuiti» (dicembre 2025) e «L'imposta di bollo sulle fatture elettroniche» (giugno 2026); Stripe: `stripe` 23.2.0 (pacchetto npm e sorgente al tag `v23.2.0`), versione API `2026-11-18.endive`. Nel progetto `stripe` non è ancora installato: la versione la fissa BIL-T01.
- **Come si usano:** il piano di BIL-T11 riporta gli esiti nella specifica e li ricontrolla sulla versione che installa; le correzioni proposte qui non sono ancora nella specifica.

## Riepilogo

| # | Punto | Riga | Esito | Per la specifica |
|---|---|---|---|---|
| 1 | Scelta del fornitore SDI | 05, 88 e 183; 00, 21 | Consigliato Openapi, API «SDI»; la scelta spetta all'utente | nota |
| 2 | Sandbox per la prova di BIL-T11 e per C06 | 05, 173 | Openapi ha un sandbox gratuito con le notifiche simulate; da confermare che non trasmetta allo SDI | nota |
| 3 | Idempotenza e ricerca del documento già emesso | 05, 87 | Nessun fornitore ha chiavi di idempotenza; con Openapi si cerca per numero del documento, che `sdi_invoices` non ha | da correggere |
| 4 | Righe negative delle ripartizioni | 05, 87 | Ammesse dal tracciato; nessun fornitore le documenta: prova nel sandbox e domanda all'assistenza | nota |
| 5 | Download del documento: formati e durata | 05, 87 e 183 | PDF di cortesia, HTML, XML e file trasmesso; durata non documentata | nota |
| 6 | Numerazione del documento riemesso | 07, 35 | Il numero lo sceglie la piattaforma; preferibili stesso numero e stessa data entro 5 giorni; decide il commercialista | da correggere |
| 7 | Dicitura del forfettario e bollo | 05, 73 | Per il commercialista: la dicitura della guida AdE è diversa, dal 2027 cambia la norma, il bollo ha tre casi | nota |
| 8 | Conservazione a norma | 05, 84 | Per il commercialista: con Openapi è facoltativa e a pagamento; c'è il servizio gratuito dell'Agenzia | nota |
| 9 | Fattura della charge rimborsata | 05, 101 (e 80) | Confermato: `charge.invoice` non esiste; si passa da `invoicePayments.list` | nota |
| 10 | Rimborsi della charge con `refunds.list` | 05, 44 e 113 | Confermato su `2026-11-18.endive` | nota |

## Punti

### 1. Scelta del fornitore SDI <!-- 05:88#1 05:183#1 00:21#1 -->

**Domanda** (05, riga 88: «`providers/<fornitore>.ts` [VERIFICA: scelta tra Fatture in Cloud, Openapi, A-Cube in base a prezzo, API di stato e ambiente sandbox]»; la stessa domanda sta in 05, riga 183, nella riga di BIL-T11: «fornitore reale (dopo il [VERIFICA] sulla scelta, annotato qui)», e in 00, riga 21: «candidati Fatture in Cloud, Openapi, A-Cube [VERIFICA: scelta]»). Quale fornitore SDI usare dietro `InvoicingProvider`, fra Fatture in Cloud, Openapi e A-Cube? I criteri sono il prezzo, l'API di stato dei documenti (per `getStatus`: inviato, accettato, scartato) e l'ambiente sandbox.

**Esito.** Risolto con riserva: la scelta spetta all'utente. Il consiglio è Openapi, API «SDI» (OAS 1.2.1; produzione `https://sdi.openapi.it`, sandbox `https://test.sdi.openapi.it`). Non l'API «Invoice» dello stesso fornitore: è in Early Access e non ha la conservazione a norma. La specifica regge in parte: le tre variabili `SDI_*` bastano con Openapi, non con A-Cube (servono email e password) né con Fatture in Cloud (servono token e id dell'azienda).

*Prezzo* (IVA esclusa; per Openapi lo dice il piè di pagina di openapi.com, non il listino).
- Openapi: 0,070 € a documento con il wallet («Prezzo Base»). Il «Miglior prezzo» di 0,022 € vale solo con un abbonamento annuale da 250.000 documenti. Gli abbonamenti di `POST /invoices` partono da 5.000 documenti l'anno a 0,06 € (300 €/anno); poi 20.000 a 0,045 €, 50.000 a 0,03 €, 100.000 a 0,025 €.
- Ai volumi della piattaforma (da 1.200 a 3.600 documenti l'anno) il wallet costa meno: l'abbonamento conviene solo oltre circa 4.300 documenti l'anno. Costo annuo: 84 € con 100 documenti al mese, 252 € con 300.
- Con la conservazione a norma: 0,105 € a documento, senza abbonamenti, più 30 €/anno per partita IVA dal 1/1/2027 (gratuito fino al 31/12/2026; si addebita quando si attiva `apply_legal_storage`). Costo annuo: 156 € con 100 documenti al mese, 408 € con 300.
- La piattaforma è in forfettario e non detrae l'IVA: con ogni fornitore il costo effettivo è più alto del 22%.
- Fatture in Cloud: piani annuali con un tetto di documenti attivi più passivi. Forfettari e Standard 100 l'anno, Premium 400 (252 €), Premium Plus 800 (348 €), Complete 3.000 (612 €). Già 100 documenti al mese richiedono Complete.
- A-Cube: prezzi dell'API solo su richiesta. Il listino pubblico dell'app per Stripe (da 19,90 €/mese per 50 documenti) non è l'API e non è stato verificato.

*API di stato.*
- Openapi e A-Cube usano il campo `marking`. Per le fatture B2B i valori sono `waiting`, `quarantena`, `sent`, `rejected`, `delivered`, `not-delivered` e `invoice-error`. `delivered-pa`, `accepted-pa`, `rejected-pa` e `deadline-terms` valgono solo per la PA.
- La OAS di Openapi non elenca i valori e non nomina `sent`. Per gli altri usa gli stessi nomi di A-Cube, che trasmette le sue fatture: `sent` va previsto e controllato nel sandbox.
- Corrispondenza proposta con `getStatus`:
  - `waiting`, `quarantena` e `sent` → `'sent'`;
  - `delivered` e `not-delivered` → `'accepted'`;
  - `rejected` → `'rejected'`;
  - valori della PA, che la piattaforma non usa: `delivered-pa`, `accepted-pa` e `deadline-terms` → `'accepted'`; `rejected-pa` → `'rejected'`.
- `invoice-error` non rientra nei tre valori. Arriva quando A-Cube rinuncia, dopo 14 tentativi in circa 4 giorni: la fattura non è mai arrivata allo SDI. Si decide nel piano. Un valore non previsto va segnalato, non tradotto in silenzio in uno dei tre.
- Fatture in Cloud: `ei_status` (v2.1.8) non ha un valore per la consegna B2B. Dopo la consegna il documento resta probabilmente `sent`, e `invoicing.pollStatus` lo interrogherebbe per sempre, con un limite di 40.000 richieste al mese.

*Sandbox* (dettagli al punto 2).
- Openapi: gratuito, con un token separato da quello di produzione e la simulazione delle notifiche NS, RC, MC, NE, DT e AT.
- A-Cube: gratuito e senza invio allo SDI.
- Fatture in Cloud: nessuno. `dry_run` richiede la fatturazione elettronica attiva, che la prova gratuita esclude.

*Altri criteri che contano per `InvoicingProvider`.*
- Idempotenza: nessuno ha una chiave (punto 3).
- Righe negative: nessuno le documenta (punto 4).
- Download: Openapi e A-Cube danno PDF di cortesia, XML e file trasmesso nel corpo della risposta; Fatture in Cloud l'XML, e il PDF solo con un link temporaneo (punto 5).
- Numerazione: con Openapi numera la piattaforma (punto 6). A-Cube ha anche una numerazione automatica: `POST /numbering-sequences` e `getNumero(<nome>)` nel campo `Numero`; il contatore riparte ogni anno e avanza solo con un invio riuscito. Fatture in Cloud numera da sé.
- Conservazione: facoltativa e a pagamento in Openapi, inclusa per 10 anni in Fatture in Cloud, a contratto in A-Cube; in alternativa c'è il servizio gratuito dell'Agenzia (punto 8).
- DPA e dati: Openapi ha un DPA pubblico (v4.0), unico per tutti i servizi, con l'infrastruttura primaria su Google Cloud in Belgio; fra i sub-responsabili ci sono A-Cube S.r.l. e Mcloud Ltd (Regno Unito). Fatture in Cloud: AWS in Irlanda. A-Cube: dati non pubblici.
- Autenticazione: Openapi usa un token Bearer che dura al massimo 1 anno. La scadenza si allunga senza cambiare il valore (OAuth v1 con `PUT` o `PATCH /token/{token}`, OAuth v2 con il refresh token), ma resta un passo da fare ogni anno. Fatture in Cloud: token manuale senza scadenza, più l'id dell'azienda. A-Cube: email e password, con un JWT di 24 ore.

*Da sapere su Openapi.*
- Trasmette tramite A-Cube. La P.IVA di A-Cube, 10442360961, compare nell'XML d'esempio di `POST /invoices` e delle sue varianti, negli esempi delle callback e in quello di `GET /invoices_download`. Il nome `IT10442360961ACB24_005EY.xml` segue lo schema dei nomi dei file di A-Cube.
- L'email della configurazione dell'azienda (`BusinessRegistryConfiguration`) è unica su tutta la piattaforma e non si può modificare: il `PATCH` accetta solo `apply_legal_storage`. Serve una casella di servizio.
- Il credito è prepagato. Senza credito `POST /invoices` risponde 402 (errore 611). A credito zero la configurazione viene sospesa; dopo la ricarica si riattiva con `PATCH /business_registry_configurations/{fiscal_id}/activate`. La ricarica automatica si può attivare solo con la carta di credito.
- Con la conservazione attiva si può usare solo l'endpoint di conservazione (`/invoices_legal_storage`). Se a gennaio il canone non si rinnova per mancanza di credito, quegli endpoint rispondono 402 (errore 390) e le emissioni si fermano fino alla ricarica e al `PATCH`.
- I testi FatturaPA ammettono solo caratteri Basic Latin e Latin-1: «€» non passa, e la FAQ di Openapi chiede di scrivere «euro». Vale con ogni fornitore: le descrizioni delle righe Stripe, che di solito contengono il prezzo con «€», vanno ripulite dall'adattatore. `Causale` è ripetibile, 200 caratteri ciascuna.
- Rischi: documentazione incoerente in alcuni punti (per esempio il percorso della simulazione, punto 2); recensioni negative sull'assistenza (Trustpilot 1,9/5 su 75 recensioni, soprattutto su altri servizi: PEC, firme, visure); possibile migrazione futura verso l'API «Invoice», non annunciata.

*Alternative.*
- A-Cube diretto: tecnicamente il migliore (sandbox senza SDI, bozze con 409 che impediscono un secondo invio, webhook firmati, FatturaPA anche in JSON, numerazione automatica, un intermediario in meno). Però prezzo, DPA, luogo dei dati e durata della conservazione si sanno solo su richiesta, e servono email e password. È da preferire se il preventivo è paragonabile e A-Cube fornisce DPA e sub-responsabili in UE. Cambiare adattatore costa poco: il contenuto FatturaPA è lo stesso.
- Fatture in Cloud: ha senso per un gestionale completo (numera da sé, conservazione inclusa, forfettario già configurato, interfaccia per titolare e commercialista). In cambio: niente sandbox (la prova manuale di BIL-T11 e C06 vanno riscritte), stato incerto dopo la consegna, tetti annui di documenti, emissione in due chiamate.

*Decide l'utente:* il fornitore (`SDI_PROVIDER`); se chiedere prima un preventivo ad A-Cube; la conservazione, con il commercialista (punto 8); una casella di servizio per l'email della configurazione; la ricarica automatica con la carta.

**Prove.**
- `https://console.openapi.com/oas/en/sdi.openapi.json`, OAS 1.2.1 (riletta il 24/11/2026, anche in `/oas/it/`):
  - `servers`: `https://sdi.openapi.it` «Production» e `https://test.sdi.openapi.it` «Sandbox»;
  - `Invoice-read.marking`: «The marking represents the current status of the invoice.», senza elenco dei valori e senza `sent`;
  - descrizione di `POST /simulate/{type}`: NS → `rejected`; RC → `delivered` (B2B) o `delivered-pa`; MC → `not-delivered`; NE → `accepted-pa` o `rejected-pa`; DT → `deadline-terms`; AT → `not-delivered`; esempio di callback da `quarantena` (dopo `waiting`) a `invoice-error`;
  - `info.description`: «for your fiscal_id and your email. Both are unique across the whole platform… use the real VAT number of the company and a dedicated email for each company»; «From 1 January 2027 legal storage costs €30 per year for each fiscal_id»; «endpoints with legal storage answer 402 with error 390»; «If you receive a callback but you have no credit left on your wallet, your account will be temporarily suspended… PATCH request to /business_registry_configurations/{fiscal_id}/activate»;
  - `POST /invoices`, risposta 402 «Insufficient Credit in Wallet» con `"error": 611`; schema `BusinessRegistryConfiguration-patch`: «Today only apply_legal_storage; apply_signature cannot be changed (delete the configuration and create it again)»;
  - 10442360961 negli esempi XML di `POST /invoices`, `/invoices_signature`, `/invoices_legal_storage` e `/invoices_signature_legal_storage`, nelle callback e in `GET /invoices_download`; nessuna occorrenza negli esempi di `GET /invoices`.
- `https://console.openapi.com/it/apis/sdi/pricing` (24/11/2026): «Per Prezzo Base si intende il costo di una semplice richiesta effettuata utilizzando il Wallet … Miglior prezzo corrisponde al più basso ottenibile tramite gli Abbonamenti»; `POST /invoices` 0.070 e 0.022; `POST /invoices_legal_storage` 0.105 e 0.105; `GET /invoices_download` 0.001.
- `https://console.openapi.com/it/apis/sdi/subscription`, sorgente HTML del selettore dell'abbonamento di `POST invoices`: `data-prices-year="[0.06,0.045,0.03,0.025,0.022]"`, `data-slider-year-ticks="[5000,20000,50000,100000,250000]"`.
- `https://openapi.com/faq/payments-and-subscription`: «All prices are net of any VAT, stamp duty, registration fees, or other taxes that may be due.»; «You can also enable Auto Top-Up … (available only for credit card top-ups)».
- `https://console.openapi.com/it/apis/sdi/faq`: «ATTENZIONE: Dopo aver completato la configurazione si potrà utilizzare esclusivamente l'endpoint dell'opzione impostata»; «Posso modificare l'email inserita in fase di configurazione (business_registry_configuration)? No»; «Nella descrizione della fattura deve essere inserita la parola "euro"»; riattivazione con `PATCH /business_registry_configurations/{fiscal_id}/activate`.
- `https://openapi.com/faq/usage`: «The Sandbox is a free testing environment»; «You can create two types of tokens: one for the Sandbox environment (for testing purposes) and one for the production environment».
- `https://console.openapi.com/oas/en/oauth.openapi.json` (v1 1.0.0: ttl «up to one year», `/token/{token}` con `PUT` e `PATCH`) e `https://console.openapi.com/oas/en/oauthv2.openapi.json` (v2 2.1.1: ttl «Max 1 year», refreshToken «Is used to extend the token's TTL»).
- API «Invoice» di Openapi: `invoice.openapi.json` 1.9.1, conservazione «NOT yet available»; `console.openapi.com/apis/invoice`: «Early Access Program».
- DPA di Openapi, `https://static.openapi.com/documents/GDPR_OPENAPI.pdf` (redirezione da `GDPR_OPENAPI_V1-4.pdf`), letto con pdftotext: «Version / Release No.: 4.0»; «Version / Release Date: 30-09-2026»; «europe-west1-b” zone (Belgium, Europe)»; «A-Cube S.r.l. 10442360961»; «Mcloud Ltd GB226312538».
- A-Cube, piè di pagina di `https://www.acubeapi.com/`: «P.IVA IT10442360961»; `https://www.acubeapi.com/prodotti/api-e-invoicing-italia`: «Caratteristiche tecniche, prezzi, piani personalizzati… compila il form per essere ricontattato».
- A-Cube, `https://docs.acubeapi.com/documentation/italy/gov-it/connect-your-erp/outcomes` (24/11/2026), tabella dei valori di `marking`: «sent SdI received the invoice and is checking it»; «delivered SdI delivered the invoice to your customer ( delivered-pa for public administrations)»; «not-delivered SdI could not deliver the invoice to your customer»; «invoice-error A-Cube could not send the invoice to SdI after all the retries».
- A-Cube, `https://docs.acubeapi.com/documentation/italy/gov-it/invoices/sending-invoice`: «A-Cube will try again the sending 14 times for about 4 days (with an interval of 300s and backoff rate 1.6)»; «IT10442360961ACB<YEAR>_<SEQUENCE>.xml The static part of the filename is the A-Cube's VAT number».
- A-Cube, `https://docs.acubeapi.com/documentation/italy/gov-it/invoices/autonumbering` e OAS `https://docs.acubeapi.com/openapi/gov-it-api.json` 1.22.5: `POST /numbering-sequences`; «getNumero(SequenceName)»; «Counter increments automatically for every invoice successfully sent»; contatore azzerato a inizio anno; `/invoices/draft/{uuid}/send` con risposta 409; server `api-sandbox.acubeapi.com`; pagina «Authentication» (`common.api.acubeapi.com/login`, «JWT token that lasts 24 hours»); pagina «Webhooks» («Verify the signature»).
- Fatture in Cloud, `https://github.com/fattureincloud/openapi-fattureincloud/blob/v2.1.8/models/schemas/IssuedDocument.yaml`, righe 479-504, `ei_status`: «sent - The invoice was sent; processing - The SDI is delivering the invoice to the customer; discarded; not_delivered; accepted - The customer accepted the invoice; rejected; no_response; manual_accepted; manual_rejected», nessun valore per la consegna B2B. Limiti dell'API: 40.000 richieste al mese per coppia azienda-app. Token manuale: «will never expire», con `company_id` obbligatorio.
- Fatture in Cloud, `https://developers.fattureincloud.it/docs/guides/e-invoice-management`: «To use the options.dry_run flag, e-invoicing must be active for your account, even if the invoice will not be sent to the SDI»; `https://www.fattureincloud.it/costo/`: nella prova gratuita «Tutte le funzioni della licenza Premium Plus … eccetto la multiutenza e la fatturazione elettronica»; limiti annui 100, 100, 400, 800, 3000, «somma di documenti attivi e passivi»; Premium 21 €/mese, Premium Plus 29 €/mese, Complete 51 €/mese.
- Specifiche tecniche SDI v1.10, `https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10`, XSD: `<xs:element name="Causale" type="String200LatinType" minOccurs="0" maxOccurs="unbounded" />`, pattern `[\p{IsBasicLatin}\p{IsLatin-1Supplement}]{1,200}`.
- Trustpilot, `it.trustpilot.com/review/openapi.it`: 1,9/5 su 75 recensioni, soprattutto su PEC, firme e visure.

**Verifica indipendente.** Smentito su alcuni dettagli, e risolto così. Il verificatore ha riletto le fonti primarie e conferma la raccomandazione e quasi tutti i dati. Ha trovato sbagliato l'elenco dei valori di `marking` della ricerca: mancava `sent`, che sarebbe rimasto senza corrispondenza in `getStatus`. Ha corretto anche altri dettagli:
- `deadline-terms` vale solo per la PA;
- l'email unica è quella della configurazione dell'azienda, non quella dell'account;
- mancava il rischio della sospensione a credito zero;
- il token si allunga senza cambiare valore, e il passo annuale può stare nella sottosezione «BIL-T11» di «File di ambiente dei server» in `infra/README.md`, senza toccare quella di OPS-T11 (yoo) in «Rotazione dei segreti»;
- la P.IVA di A-Cube non sta negli esempi di `GET /invoices`, ma in quelli di `POST /invoices`, delle callback e del download;
- nel DPA c'è anche Mcloud Ltd, fuori dall'UE: per OPS-043 va chiesto quali sub-responsabili valgono per il servizio SDI;
- la frase su `dry_run` sta nella guida «E-Invoice management», non nelle FAQ, e «available only on paid plans» non risulta (il punto regge comunque, perché la prova gratuita esclude la fatturazione elettronica).

La risoluzione ha riletto le fonti e ha accolto queste correzioni. Ha precisato quella sul prezzo: il «miglior prezzo» di 0,022 € esiste, ma vale da 250.000 documenti l'anno, quindi ai volumi della piattaforma i costi calcolati sono quelli reali e non un massimo; «IVA esclusa» sta sul sito di Openapi, non nel listino. Ha aggiunto tre fatti: la numerazione automatica di A-Cube, l'endpoint obbligato con la conservazione e il limite ai caratteri Latin-1. Restano non verificati il listino dell'app Stripe di A-Cube e la frase «oltre si tratta col commerciale» di Fatture in Cloud, che sulla pagina dei prezzi non compare.

**Per la specifica.** Nota da aggiungere in 05, riga 88, con la scelta dell'utente; la scelta si annota anche nella riga di BIL-T11 (05, riga 183: «annotato qui») e in 00 §1, riga 21 (riga «Fattura elettronica»). Testo proposto:

> Esito del [VERIFICA] sulla scelta del fornitore, anticipato il 24/11/2026 (dettagli in `docs/verifiche-anticipate/bil-t11.md`).
>
> Sono stati confrontati Fatture in Cloud (API v2, OpenAPI 2.1.8), Openapi (API «SDI», OAS 1.2.1) e A-Cube (OpenAPI 1.22.5) su prezzo, API di stato, sandbox, idempotenza, righe negative, download, numerazione e conservazione.
>
> Consigliato Openapi, API «SDI»:
> - prezzo: 0,07 € a documento con il wallet, IVA esclusa; gli abbonamenti partono da 5.000 documenti l'anno a 0,06 € e convengono solo oltre circa 4.300 documenti l'anno; con la conservazione 0,105 € a documento, più 30 €/anno per partita IVA dal 2027;
> - stato nel campo `marking`: `waiting`, `quarantena` e `sent` → `'sent'`; `delivered` e `not-delivered` → `'accepted'`; `rejected` → `'rejected'`; `invoice-error` si decide nel piano; un valore non previsto si segnala;
> - sandbox gratuito, con la simulazione delle notifiche NS, RC, MC, NE, DT e AT;
> - DPA pubblico (v4.0), con l'infrastruttura primaria in Belgio; trasmette tramite A-Cube, che è un suo sub-responsabile; fra i sub-responsabili c'è anche Mcloud Ltd, nel Regno Unito: per OPS-043 si chiede quali valgono per il servizio SDI.
>
> Configurazione:
> - `SDI_PROVIDER` indica l'adattatore `openapi`;
> - `SDI_API_URL` è l'indirizzo base dell'API: `https://sdi.openapi.it` in produzione, `https://test.sdi.openapi.it` (sandbox) sul server di test e nel collaudo;
> - `SDI_API_KEY` è un token Bearer con gli scope di invio, lettura, download e notifiche, uno per il sandbox e uno per la produzione. Dura al massimo 1 anno e la scadenza si allunga ogni anno: il passo va nella sottosezione «BIL-T11» di «File di ambiente dei server» in `infra/README.md`;
> - l'email della configurazione dell'azienda è unica sulla piattaforma e non si può modificare: si usa una casella di servizio;
> - ricarica automatica del wallet, solo con la carta: a credito zero la configurazione viene sospesa e va riattivata con `PATCH …/activate`;
> - con la conservazione attiva l'adattatore usa `/invoices_legal_storage`.
>
> Con Openapi la numerazione la fa la piattaforma: `findByIdempotencyKey` cerca con il filtro `invoiceNumber`, e `sdi_invoices` deve avere il numero del documento (serve anche alla riemissione di 07 ADM-014). I testi della fattura ammettono solo caratteri Latin-1: «€» si scrive «euro».
>
> In riserva:
> - A-Cube diretto: prezzo e DPA solo su richiesta; ha bozze con 409, webhook firmati e numerazione automatica;
> - Fatture in Cloud: niente sandbox, nessuno stato di consegna B2B, tetti annui di documenti.
>
> Scelta dell'utente: … (data). La stessa nota va in 00 §1, riga «Fattura elettronica».

**Resta da fare nel compito.**
- L'utente sceglie il fornitore, eventualmente dopo un preventivo di A-Cube con DPA e sub-responsabili, e sceglie la conservazione con il commercialista (punto 8).
- Nel piano di BIL-T11:
  - annotare la scelta in 05 (righe 88 e 183) e in 00 §1 (riga 21);
  - decidere come trattare `invoice-error`: come `'rejected'` con il messaggio, così il pannello offre «riemetti», oppure con un quarto valore di `getStatus`;
  - aggiungere a `sdi_invoices` il numero del documento, progressivo per anno, con una migrazione di joo, insieme ai punti 3 e 6;
  - far cercare a `findByIdempotencyKey` con `invoiceNumber`;
  - far ripulire all'adattatore i caratteri non Latin-1, a partire da «€»;
  - scegliere l'endpoint secondo la conservazione;
  - scrivere il passo annuale del token in `infra/README.md`, sottosezione «BIL-T11» di «File di ambiente dei server».
- Chiedere a Openapi quali sub-responsabili valgono per il servizio SDI (per OPS-043).
- Aprire l'account: prima il sandbox, poi la produzione, con DPA, email di servizio e ricarica automatica con la carta.
- Prova manuale nel sandbox (`docs/verifiche/bil-t11.md`): la sequenza reale dei `marking` (`waiting` → `sent` → `delivered`, compreso `sent`), il download nei vari formati e una descrizione con «€».

### 2. Sandbox per la prova di BIL-T11 e per il collaudo C06 <!-- 05:173#1 -->

**Domanda** (05, riga 173: «Il fornitore SDI in test e nel collaudo usa il suo ambiente sandbox [VERIFICA: disponibilità per il fornitore scelto]»). Il fornitore scelto ha un ambiente di prova, senza trasmissione reale allo SDI? Serve alla prova manuale di BIL-T11 e al collaudo C06 (09, riga 14: «la fattura SDI verificata a mano nel sandbox»).

**Esito.** Risolto con riserva. La specifica regge con Openapi e con A-Cube, non con Fatture in Cloud.
- Openapi: sì, ed è gratuito.
  - Ambiente: `https://test.sdi.openapi.it`, uno dei due server della OAS.
  - Token: dai server OAuth di test, `test.oauth.openapi.it` (v1) o `test.oauth.openapi.com` (v2).
  - Attivazione dalla console: Preferences → scheda Sandbox. Lì si inseriscono i dati del cliente e si assegna il «sandbox credit», gratuito; poi si crea il token sandbox con gli scope.
  - Simulazioni: `POST /simulate/{type}` vale solo nel sandbox. Simula le notifiche NS, RC, MC, NE, DT e AT: imposta `marking` e invia la callback `customer-notification`. Simula anche le fatture passive e la ricevuta di conservazione; la conservazione vera nel sandbox non si attiva.
- Limiti di Openapi:
  - la documentazione non dice in modo esplicito che il sandbox non trasmette allo SDI; le notifiche simulate lo fanno pensare, ma va confermato con l'assistenza;
  - la FAQ e il listino indicano il percorso `/simulate-supplier-invoice`, la OAS `/simulate/{type}`;
  - «Responses in the sandbox environment are by way of example and may not be complete».
- A-Cube: sì, gratuito. È un ambiente separato, `https://api-sandbox.acubeapi.com`, che lavora senza lo SDI. Le notifiche si simulano con `POST /simulate/customer-notification/{NS|RC|MC|NE|DT|AT}/{uuid}`.
- Fatture in Cloud: no. C'è solo `options.dry_run` di `e_invoice/send`, che richiede la fatturazione elettronica attiva, esclusa dalla prova gratuita; gli stati SDI non si simulano. Andrebbero riscritti la prova manuale di BIL-T11 e C06.
- Con Openapi, sul server di test e nel collaudo si usano indirizzo e token del sandbox. Per C06 la verifica a mano si fa con `GET /invoices/{uuid}` e con il download, simulando la RC per vedere il passaggio ad `accepted`. Il passaggio alla produzione (09, riga 39: «passaggio del fornitore SDI dal sandbox alla produzione») cambia indirizzo e token in `app.env` e `worker.env`.

**Prove.**
- `https://console.openapi.com/oas/en/sdi.openapi.json`, OAS 1.2.1 (riletta il 24/11/2026): server «Sandbox» `https://test.sdi.openapi.it`; `POST /simulate/{type}`: «This service in valid only in Sandbox ... Customer Notification Simulation: Allows the simulation of customer notifications with various types (NS, RC, MC, NE, DT, AT)», oltre a supplier-invoice e legal-storage-receipt; `info.description`: «legal storage cannot be activated in Sandbox… no real preservation takes place». Nessuna frase della OAS dice che il sandbox non trasmette allo SDI.
- Server OAuth di test: `test.oauth.openapi.it` (`oauth.openapi.json` 1.0.0) e `test.oauth.openapi.com` (`oauthv2.openapi.json` 2.1.1).
- `https://console.openapi.com/support`: Preferences → Sandbox; «Test requests are completely free of charge, but you must set up 'sandbox credit'»; «Responses in the sandbox environment are by way of example and may not be complete».
- `https://console.openapi.com/apis/sdi/faq` e listino: «POST /simulate-supplier-invoice».
- A-Cube: OAS 1.22.5, server `api-sandbox.acubeapi.com`; `https://docs.acubeapi.com/documentation/italy/gov-it/sandbox/introduction`: «without interacting with the SDI»; pagina «Simulate customer invoice»: «In sandbox environment it will not sent to SDI»; pagina «Simulate customer notification»: `POST /simulate/customer-notification/<Notification type>/<Invoice uuid>`, tipi «NS RC MC NE DT AT»; pagina del prodotto: «Sandbox gratuita inclusa».
- Fatture in Cloud: `SendEInvoiceRequest.options.dry_run`: «If set to true the e-invoice will not be sent to the SDI»; guida «E-Invoice management»: «e-invoicing must be active for your account, even if the invoice will not be sent to the SDI»; `https://www.fattureincloud.it/costo/`: «Durante la prova gratuita non è possibile attivare il servizio di fatturazione elettronica».
- Progetto: 09, riga 14 (C06) e riga 39 (passaggio alla produzione); 01, riga 117 (le variabili `SDI_*` stanno in `app.env` e `worker.env`).

**Verifica indipendente.** Confermato in tutte le parti. Il verificatore precisa che la frase di A-Cube «In sandbox environment it will not sent to SDI» sta nella pagina «Simulate customer invoice». Aggiunge due cose da fare:
- prima del primo invio nel sandbox servono la configurazione dell'azienda per la partita IVA della piattaforma (`POST /business_registry_configurations`, primo passo del «Get started» della OAS; partita IVA ed email sono uniche su tutta la piattaforma) e il sandbox credit assegnato dalla console;
- per i dati fiscali dei negozi di prova del collaudo va chiesto a Openapi quali partite IVA di prova accetta il sandbox: la pagina di supporto dice che per alcune API ce ne sono di apposite.

**Per la specifica.** Nota da aggiungere in 05, riga 173. Testo proposto:

> Esito del [VERIFICA] (24/11/2026).
> - Openapi ha un sandbox gratuito, all'indirizzo `https://test.sdi.openapi.it` (in `SDI_API_URL`), con il token creato su `test.oauth.openapi.com` o dalla scheda Sandbox della console.
> - Simula le notifiche SDI con `POST /simulate/{type}`: NS, RC, MC, NE, DT e AT.
> - Che non trasmetta mai allo SDI va confermato con l'assistenza prima del primo uso.
>
> Sul server di test e nel collaudo (C06) si usano indirizzo e token del sandbox. Il passaggio alla produzione (09, «Passaggio alle chiavi reali») cambia `SDI_API_URL` e `SDI_API_KEY` in `app.env` e `worker.env`.
>
> Gli altri due: A-Cube ha un sandbox separato, senza SDI; Fatture in Cloud non ha un sandbox, solo `dry_run` con un piano a pagamento.

**Resta da fare nel compito.**
- Preparare il sandbox: configurazione dell'azienda (`POST /business_registry_configurations`), sandbox credit dalla console, token sandbox.
- Confermare con l'assistenza che il sandbox non trasmette allo SDI, e qual è il percorso esatto della simulazione.
- Chiedere a Openapi quali partite IVA di prova accetta il sandbox, per i negozi di prova del collaudo.
- Annotare in 09 (C06, riga 14, e passaggio alla produzione, riga 39) che il server di test e il collaudo usano l'indirizzo e un token del sandbox. Il valore del token non si scrive: lo mette l'utente nei file di ambiente.

### 3. Idempotenza e ricerca del documento già emesso <!-- 05:87#1 -->

**Domanda** (05, riga 87: «se il fornitore non ha chiavi di idempotenza, l'adattatore la scrive come riferimento esterno del documento e `findByIdempotencyKey` cerca per quel riferimento [VERIFICA: supporto della chiave o del riferimento esterno e ricerca per chiave nel fornitore scelto]»). Il fornitore accetta una chiave di idempotenza quando emette una fattura o una nota di credito? Se no, si può salvare un riferimento esterno sul documento e cercare per quel riferimento? Serve a `findByIdempotencyKey` (la chiave è l'id della riga di `sdi_invoices`) per ritrovare il documento dopo un errore fra l'emissione e il commit.

**Esito.** Risolto con riserva. La specifica regge in parte: nessuno dei tre fornitori ha chiavi di idempotenza, e con Openapi e A-Cube un riferimento scritto nel documento non si può cercare.
- Openapi: `POST /invoices` non ha parametri né intestazioni; il corpo è solo il file FatturaPA (`application/xml`). Non c'è un campo per un riferimento esterno ricercabile.
- L'id della riga si può scrivere nel documento, per esempio in `AltriDatiGestionali` di una riga (`TipoDato` fino a 10 caratteri, `RiferimentoTesto` fino a 60; l'uuid ne ha 36). Ma `GET /invoices` non filtra per quel campo. Filtra per `invoiceNumber`, `invoiceDate[...]`, `createdAt[...]`, mittente e destinatario, `marking` e `type`, con al massimo 30 elementi per pagina. Ogni elemento porta il contenuto del documento (`payload`).
- Ripiego per Openapi:
  - numero e data del documento li assegna la piattaforma quando inserisce la riga, prima della chiamata, e si riusano a ogni tentativo;
  - `findByIdempotencyKey` cerca con `GET /invoices?invoiceNumber=<numero>&type=0` nell'anno della data, conferma l'id della riga nel `payload` e ignora i documenti `rejected`.
- La OAS di Openapi non documenta una numerazione automatica: il numero serve in ogni caso, ed è anche l'unica chiave di ricerca.
- Rete di sicurezza dello SDI: scarta con 00404 «Fattura duplicata» un documento con stesso cedente, anno e numero di uno già trasmesso e non scartato (per le note di credito TD04 il controllo tiene conto anche del tipo di documento). Un secondo invio per errore non diventa quindi una seconda fattura valida, anche se resta un documento scartato e pagato presso il fornitore.
- Da provare nel sandbox: che `invoiceNumber` cerchi il valore esatto e che il `payload` riporti `AltriDatiGestionali`.
- A-Cube: stessa situazione, con il filtro `invoice_number`. In più c'è il flusso a bozze: `POST /invoices/draft` crea senza inviare, e `POST /invoices/draft/{uuid}/send` risponde 409 se la bozza è già partita, quindi l'invio avviene al più una volta. Però l'uuid va salvato prima dell'invio, mentre oggi il passo 4 salva `provider_id` dopo; e non è documentato se l'uuid della bozza resta quello della fattura inviata.
- Fatture in Cloud: è il ripiego più vicino al testo della specifica. L'id della riga va nel campo interno `subject`, che non si stampa nel PDF, e si cerca con `GET /c/{company_id}/issued_documents?type=…&q=any_subject = '<uuid>'`. Però l'emissione è in due chiamate non atomiche (creazione, poi `e_invoice/send`): `findByIdempotencyKey` deve leggere `ei_status`, e un documento trovato `not_sent` va inviato, non ricreato.

**Prove.**
- `https://console.openapi.com/oas/en/sdi.openapi.json`, OAS 1.2.1 (riletta il 24/11/2026): `POST /invoices` senza parametri, `requestBody` solo `application/xml`, risposta 200 con `data.uuid`; `GET /invoices` con `createdAt[...]`, `signed`, `downloaded`, `toPa`, `type` («0… the user is the sender»), `sender`, `recipient`, `invoiceDate[...]`, `invoiceNumber`, `sender.*`, `recipient.*`, `marking`, `page` e `itemsPerPage` (massimo 30); `Invoice-read` con `payload`, `sdi_file_name` e `marking`; nessuna occorrenza di `getNumero`, «numbering» o «numerazione».
- Cercando «idempot»: nessuna occorrenza nelle OpenAPI di Openapi 1.2.1, A-Cube 1.22.5 e Fatture in Cloud 2.1.8.
- Specifiche tecniche SDI v1.10, «Verifiche di unicità della fattura», pp. 125-126: «qualora i dati ... identificativo cedente/prestatore, anno della data fattura, numero fattura coincidano con quelli di una fattura precedentemente trasmessa e per la quale non sia stata inviata al soggetto trasmittente una ricevuta di scarto, il documento viene rifiutato» (00404 «Fattura duplicata»); per le TD04 «la verifica tiene conto anche della tipologia di documento». Nello schema 1.2.4 incluso: `TipoDato` String10Type, `RiferimentoTesto` String60LatinType.
- Schema FatturaPA 1.2.2, `https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.2.2/Schema_del_file_xml_FatturaPA_v1.2.2.xsd`: `AltriDatiGestionali`, con `TipoDato` fino a 10 caratteri e `RiferimentoTesto` fino a 60.
- A-Cube, `https://docs.acubeapi.com/openapi/gov-it-api.json` 1.22.5 (riletta il 24/11/2026): `POST /invoices/draft`: «The invoice will not be sent to the SDI until it is explicitly requested»; `POST /invoices/draft/{uuid}/send`, risposta 409: «Invoice not in draft state or cannot be sent to the SDI yet»; `GET /invoices` con il filtro `invoice_number`.
- Fatture in Cloud: `IssuedDocument.yaml`, `subject` «[not shown on the PDF]»; `https://developers.fattureincloud.it/docs/basics/filter-results/queries/`: i campi filtrabili di `listIssuedDocuments` comprendono `any_subject`, non `subject` né `ei_status`; `openapi.yaml`: `/issued_documents` e `/issued_documents/{document_id}/e_invoice/send` sono percorsi separati.
- Specifica 05, riga 82: le colonne di `sdi_invoices` non comprendono né numero né data del documento.

**Verifica indipendente.** Confermato. Il verificatore ha visto la prova di tutte le affermazioni e giudica la correzione giusta e necessaria: con Openapi `Numero` e `Data` li scrive la piattaforma nell'XML, quindi il numero serve comunque. Aggiunge note per il piano:
- il contatore è un dato della piattaforma senza `shop_id`, scritto da una transazione `withShop` come `app_worker`: servono una funzione o permessi propri nell'elenco consentito (migrazione di joo);
- il contatore si usa anche nella riemissione (punto 6);
- la nuova firma di `findByIdempotencyKey` richiede di adeguare il fornitore finto e il test di BIL-016;
- le lunghezze di `AltriDatiGestionali` sono uguali nello schema 1.2.4 incluso nelle specifiche SDI v1.10.

**Per la specifica.** Da correggere, in 05: riga 87 (interfaccia e [VERIFICA]) e riga 82 (colonne di `sdi_invoices`). Testo proposto:

> Esito del [VERIFICA] (24/11/2026): nessuno dei tre fornitori ha chiavi di idempotenza. Con Openapi (e con A-Cube) un riferimento scritto nel documento non si può cercare: si cerca per numero del documento.
>
> Correzione proposta per il piano di BIL-T11:
> 1. `sdi_invoices` riceve `document_number` (text NOT NULL) e `document_date` (date NOT NULL). Si scrivono all'inserimento della riga insieme a importo e bollo e non si aggiornano mai (anche nel trigger `append_only_guard`). Li fornisce un contatore annuo senza buchi, aggiornato nella stessa transazione; serie e formato li decide il commercialista. `issued_invoices_archive` li copia.
> 2. L'adattatore scrive l'id della riga in `AltriDatiGestionali`, e la firma diventa `findByIdempotencyKey(idempotencyKey, { documentNumber, documentDate })`. La funzione cerca con `GET /invoices?invoiceNumber=…&type=0`, conferma l'id nel `payload` e ignora i documenti `rejected`.
> 3. Ogni nuovo tentativo riusa numero e data della riga. Così un invio doppio viene scartato dallo SDI con 00404, invece di diventare una seconda fattura.

**Resta da fare nel compito.**
- Nel sandbox: provare che `GET /invoices?invoiceNumber=` restituisca solo il valore esatto e che il `payload` riporti `AltriDatiGestionali`.
- Nel piano di BIL-T11: scrivere la correzione (colonne, contatore, firma dell'interfaccia, test), con le note del verificatore: funzione o permessi del contatore nell'elenco consentito, uso nella riemissione, fornitore finto e test di BIL-016.
- Se la scelta cade su Fatture in Cloud: provare `subject` con `any_subject` sull'account di prova.

### 4. Righe negative delle ripartizioni proporzionali <!-- 05:87#2 -->

**Domanda** (05, riga 87: «le ripartizioni proporzionali sono righe della fattura, anche negative, e la fattura SDI le riporta così; … [VERIFICA: trattamento delle righe negative dal fornitore scelto; in alternativa compensarle in una riga unica]»). Il fornitore accetta righe con importo negativo, cioè le ripartizioni proporzionali che Stripe aggiunge dopo un cambio di piano, e le trasmette così allo SDI? Se no, le righe negative si compensano in una riga unica.

**Esito.** Non risolvibile ora. La specifica regge in parte: nessuno dei tre fornitori dice se accetta righe negative. Lo si saprà con una prova nel sandbox e una domanda all'assistenza.
- È certo che il tracciato FatturaPA ammette importi negativi. Il pattern di `PrezzoUnitario` e `PrezzoTotale` comincia con un segno meno facoltativo; lo stesso vale per `ImponibileImporto` e `ImportoTotaleDocumento`.
- Sui valori lo SDI fa solo controlli aritmetici, nessuno sul segno:
  - 00423 se `PrezzoTotale` non vale `PrezzoUnitario` × `Quantita`, con tolleranza di ±1 centesimo;
  - 00422 se `ImponibileImporto` non vale la somma dei `PrezzoTotale` per ogni aliquota IVA, con tolleranza di ±1 euro.
- Con il forfettario tutte le righe hanno `AliquotaIVA` 0.00 e `Natura` N2.2. Una riga negativa si somma quindi nell'unico riepilogo, che resta positivo quando la fattura Stripe ha totale positivo (la specifica esclude già i totali ≤ 0).
- Fornitori:
  - Openapi trasmette il FatturaPA che riceve, ma prima lo controlla con regole proprie non pubblicate (errori 400);
  - A-Cube tratta gli importi come stringhe senza vincoli sul segno; nel sandbox c'è `POST /invoices/validate`;
  - Fatture in Cloud ha `net_price` numerico senza minimo, ma il server ricalcola i totali e il comportamento non è documentato.
- Il sandbox non passa dallo SDI: prova che il fornitore accetta la riga, non che lo SDI la consegna. La conferma definitiva arriva dall'assistenza o dal primo invio reale. Senza conferma prima del lancio resta l'alternativa della specifica: compensare le ripartizioni in una riga unica.

**Prove.**
- Specifiche tecniche SDI v1.10, schema 1.2.4 incluso (pattern uguali alla 1.2.2): `Amount8DecimalType` (`PrezzoUnitario`, `PrezzoTotale`) e `Amount2DecimalType` (`ImponibileImporto`, `ImportoTotaleDocumento`) hanno un pattern che comincia con un segno meno facoltativo (`[-]?`), seguito da 1-11 cifre e da 2-8 o 2 decimali.
- Stesse specifiche, codice 00422 (pp. 118-119): «il valore dell'elemento <ImponibileImporto> deve essere uguale, per ogni valore distinto di aliquota IVA, al risultato» della somma dei `PrezzoTotale`, «è ammessa la tolleranza di ±1 euro»; codice 00423 (p. 119): «(PrezzoUnitario ± ScontoMaggiorazione) * Quantita… ±1 centesimo di euro». Cercando «negativ» e «segno» non si trova nessun controllo sul segno degli importi.
- Schema FatturaPA 1.2.2 (indirizzo al punto 3): stessi tipi, con il segno meno facoltativo.
- Guida AdE «La fattura elettronica e i servizi gratuiti», dicembre 2025, p. 12: «Aliquota Iva» con «0%» e «Natura» con «Non soggette - altri casi»; guida alla compilazione v1.9 (5/3/2024), p. 33: «Il codice N2.2 deve essere adoperato anche dall'operatore in regime forfettario».
- Openapi, OAS 1.2.1: `DettaglioLinee`, con `prezzo_unitario` e `prezzo_totale` «type: string» senza pattern; esempio di errore 400: «fattura_elettronica_header.dati_trasmissione.codice_destinatario: This value should not be blank».
- A-Cube, OAS 1.22.5: `prezzo_unitario` e `prezzo_totale` di tipo string; `POST /invoices/validate`: «Validate an invoice without sending it to the government channel».
- Fatture in Cloud, `https://github.com/fattureincloud/openapi-fattureincloud/blob/master/models/schemas/IssuedDocumentItemsListItem.yaml`: `net_price` «type: number» senza `minimum`.

**Verifica indipendente.** Confermato. Il verificatore giudica giusti lo stato, la prova nel sandbox e il ripiego della riga unica. Precisa che 00422 confronta `ImponibileImporto` per ogni aliquota IVA, non per natura: per il forfettario, con tutte le righe a 0.00, non cambia nulla. La precisazione è già nel testo proposto qui sotto.

**Per la specifica.** Nota da aggiungere in 05, riga 87. Testo proposto:

> Esito parziale del [VERIFICA] (24/11/2026).
> - Il tracciato FatturaPA 1.2.2 ammette righe negative.
> - Lo SDI controlla solo la coerenza aritmetica: 00423 sulla riga; 00422 sul riepilogo per aliquota IVA, con tolleranza di ±1 €.
> - Nessuno dei tre fornitori documenta il proprio comportamento.
>
> Nella prova manuale di BIL-T11 (`docs/verifiche/bil-t11.md`) si invia nel sandbox una fattura con una riga di ripartizione negativa e totale positivo, e se ne annota l'esito. In parallelo si chiede conferma all'assistenza del fornitore scelto.
>
> Senza conferma, l'adattatore compensa le ripartizioni in una riga unica, che è l'alternativa già prevista.

**Resta da fare nel compito.**
- Prova nel sandbox con una riga negativa e totale positivo; con A-Cube anche `POST /invoices/validate`.
- Domanda all'assistenza del fornitore scelto.
- Esito annotato in 05 e in `docs/verifiche/bil-t11.md`.
- Nel piano, scelta fra righe separate e riga unica.

### 5. Download del documento: formati e durata <!-- 05:87#3 05:183#2 -->

**Domanda** (05, riga 87: «`downloadDocument` restituisce il documento emesso così come lo conserva il fornitore … [VERIFICA: formato disponibile presso il fornitore (PDF di cortesia, XML FatturaPA o entrambi) e per quanto tempo resta scaricabile]»; la stessa domanda sta in 05, riga 183, nella riga di BIL-T11: «compreso il download di un documento, per il [VERIFICA] sul formato»). In quale formato l'API del fornitore rende scaricabile un documento emesso, e per quanto tempo? Serve a `downloadDocument` per la route di download della pagina `/n/<slug>/fatture`, perché la piattaforma non conserva una copia del documento.

**Esito.** Risolto con riserva. La specifica regge in parte: i formati ci sono, la durata non è documentata.
- Openapi: `GET /invoices_download/{uuid}`, con il formato scelto da `Accept`:
  - `application/pdf`: copia di cortesia impaginata;
  - `text/html`: la stessa impaginazione in HTML;
  - `application/xml`: XML FatturaPA;
  - `application/octet-stream`: il file trasmesso, p7m se firmato, altrimenti XML.
- Il file arriva nel corpo della risposta, senza URL temporanei. Errori: 404 per un uuid sbagliato, 454 per un formato non supportato. Il nome del file si costruisce da `sdi_file_name` di `GET /invoices/{uuid}`. Ogni download costa 0,001 €.
- Durata con Openapi: non documentata. Il DPA prevede la cancellazione o la restituzione dei dati entro 30 giorni dalla fine del contratto. I documenti in conservazione a norma non si scaricano via API: si consultano solo dal portale del conservatore.
- A-Cube: stessi formati con `GET /invoices/{uuid}` e `Accept`; il tema del PDF si sceglie con `X-PrintTheme`. Il suo archivio tiene i documenti 2 anni come impostazione predefinita, e non è conservazione a norma: dopo 2 anni il download non è garantito. Che il periodo si possa estendere a contratto è una deduzione da «default».
- Fatture in Cloud:
  - l'XML si scarica con `GET …/e_invoice/xml`, nel corpo della risposta;
  - il PDF passa solo dal campo `url` del documento, un link temporaneo che smette di funzionare 7 giorni dopo la lettura: servono due richieste, e l'host del link non è documentato;
  - né il p7m né le ricevute SDI sono scaricabili;
  - i documenti restano disponibili finché l'account è attivo; dopo la cessazione i dati sono esportabili per 12 mesi; le fatture in conservazione restano consultabili 10 anni dal portale TS Digital.
- Per la pagina `/n/<slug>/fatture` il formato giusto è il PDF di cortesia; anche il fornitore finto restituisce un PDF (05, riga 88). L'XML ha valore fiscale, ma il negozio lo riceve comunque dallo SDI (codice destinatario, PEC o cassetto fiscale). Siccome la piattaforma non salva copie, la durata del download dipende dal fornitore: 2 anni con A-Cube, da chiedere con Openapi.

**Prove.**
- `https://console.openapi.com/oas/en/sdi.openapi.json`, OAS 1.2.1, `GET /invoices_download/{uuid}` (riletta il 24/11/2026): «application/xml, you get the XML format - text/html, you get the invoice formatted with the chosen stylesheet ... - application/pdf, same as HTML but as a PDF file - application/octet-stream, get the raw file (P7M or XML format)»; risposte 200 (quattro content type), 404 «Not Found wrong uuid», 454 «Unsupported Media Type»; `Invoice-read.sdi_file_name`; `info.description`: «They are not downloadable via API: via API you can download the invoices and SDI notifications (GET /invoices_download/{uuid}, GET /invoices_notifications/{uuid})».
- `https://console.openapi.com/it/apis/sdi/pricing`: `GET /invoices_download` 0,001 € a chiamata.
- DPA v4.0 di Openapi (`https://static.openapi.com/documents/GDPR_OPENAPI.pdf`): «Openapi will delete or return the personal data within 30 days».
- A-Cube: OAS 1.22.5, `GET /invoices/{uuid}` con gli stessi `Accept` e con `X-PrintTheme` (standard, assosoftware, acube); `https://docs.acubeapi.com/documentation/italy/gov-it/invoices/`: «this storage has a retention period, default 2 years, and does not constitute the legal preservation»; FAQ della conservazione, `https://docs.acubeapi.com/documentation/italy/gov-it/legal-storage/faq`: «the preserved invoices and notifications cannot be downloaded via API».
- Fatture in Cloud: `openapi.yaml` v2.1.8, sotto `e_invoice` solo `send`, `xml_verify`, `xml` («Downloads the e-invoice in XML format») ed `error_reason`, e il campo `url` è «[Temporary]»; `https://developers.fattureincloud.it/blog/url-expiration/`: dal 10/09/2025 gli URL «will stop working after 7 days from their retrieval»; condizioni generali, 20.2: copia dei dati «per un periodo di 12 (dodici) mesi dalla data di cessazione»; FAQ: «rimarranno in conservazione sostitutiva per 10 anni».
- Specifica 05, riga 88: il fornitore finto restituisce «un PDF fittizio».

**Verifica indipendente.** Confermato. Note del verificatore: la frase di A-Cube sui 2 anni sta nella pagina delle fatture (`/documentation/italy/gov-it/invoices/`), non nelle FAQ della conservazione, che dicono invece che i documenti conservati non si scaricano via API; «salvo un'estensione a contratto» è una deduzione; alla domanda a Openapi sulla durata va aggiunto se, trasmettendo tramite A-Cube, vale anche per i suoi documenti il limite predefinito di 2 anni dell'archivio di A-Cube.

**Per la specifica.** Nota da aggiungere in 05, riga 87; l'esito della prova va nella riga di BIL-T11 (riga 183) e in `docs/verifiche/bil-t11.md`. Testo proposto:

> Esito del [VERIFICA] (24/11/2026) per Openapi.
> - `downloadDocument` chiama `GET /invoices_download/{providerId}` con `Accept: application/pdf`, cioè la copia di cortesia: `contentType` vale `application/pdf`, `filename` si ricava da `sdi_file_name` con estensione `.pdf`. Costa 0,001 € a chiamata.
> - Sono disponibili anche l'XML FatturaPA (`application/xml`) e il file trasmesso (`application/octet-stream`, p7m o XML).
> - Il documento viene dall'archivio operativo del fornitore, non dalla conservazione a norma, che via API non si scarica.
> - La durata non è documentata [da chiedere a Openapi]. Nel piano si decide che cosa risponde la route quando il fornitore non ha più il documento, e se salvarne una copia.
> - Prova del download nel sandbox in `docs/verifiche/bil-t11.md`.

**Resta da fare nel compito.**
- Chiedere al fornitore scelto per quanto tempo un documento resta scaricabile via API, e se si può estendere; con Openapi, anche se vale il limite predefinito di 2 anni dell'archivio di A-Cube.
- Provare nel sandbox il download del PDF e dell'XML.
- Nel piano: risposta della route per un documento non più disponibile, e decisione se salvarne una copia.

### 6. Numerazione del documento riemesso dopo uno scarto <!-- 07:35#1 -->

**Domanda** (07, riga 35, in ADM-014: «[VERIFICA in BIL-T11: numerazione del documento riemesso presso il fornitore scelto]»). Il pulsante «riemetti» crea una nuova riga `sdi_invoices`, con nuovo id e nuova chiave di idempotenza, per la stessa fattura Stripe o lo stesso rimborso. Il fornitore assegna un nuovo numero o riusa quello del documento scartato? La chiamata di emissione deve indicare qualcosa di particolare?

**Esito.** Risolto con riserva. La specifica regge in parte: la riemissione funziona, ma il numero del documento non c'è ancora (punto 3).
- Con Openapi il numero non lo assegna il fornitore. La piattaforma scrive `Numero` e `Data` nel FatturaPA, dove sono obbligatori, e il fornitore li trasmette così come sono. La riemissione è un nuovo `POST /invoices` con numero e data scelti dalla piattaforma, senza parametri particolari.
- Non è documentato se Openapi rifiuti da sé un numero già usato da un documento scartato. Lo SDI non lo rifiuta: il controllo di unicità (cedente, anno, numero) scarta i doppioni solo se il documento precedente non ha avuto una ricevuta di scarto. Dopo la riemissione `GET /invoices?invoiceNumber=` restituisce due documenti, lo scartato e il nuovo, che si distinguono con `marking`.
- Regole dell'Agenzia (Circolare 13/E del 2/7/2018, §1.6):
  - il file scartato «si considera non emessa»;
  - la fattura va «preferibilmente emessa (ossia nuovamente inviata tramite SdI entro cinque giorni dalla notifica di scarto) con la data ed il numero del documento originario»;
  - in alternativa: (a) nuovo numero e nuova data, collegati alla fattura scartata, che si storna con una variazione contabile interna, senza nota di credito allo SDI; (b) una numerazione specifica in un registro sezionale, per esempio «1/R».
- La Risposta AdE n. 103/2024 aggiunge che lo scarto non pregiudica la tempestività se la correzione avviene nei cinque giorni.
- Conseguenze per la specifica: la riga nuova deve poter riusare numero e data della riga `rejected`, o prenderne di nuovi, secondo la scelta del commercialista. Servono quindi `document_number` e `document_date` su `sdi_invoices` (punto 3). La via preferita (stesso numero e stessa data) vale entro 5 giorni dalla notifica di scarto; dopo restano le alternative (a) e (b).
- A-Cube: il numero lo assegna la piattaforma, oppure la numerazione automatica `getNumero(<sequenza>)`, che avanza solo con gli invii riusciti e riparte da 1 a inizio anno; non è documentato che cosa fa con gli scarti. `PUT /invoices/{uuid}/resend` non ha corpo: ritrasmette lo stesso contenuto senza correzioni, quindi per ADM-014 serve un nuovo `POST`.
- Fatture in Cloud: numera da sé; un documento nuovo senza `number` prende il numero successivo e la data del giorno. Si possono passare `number` e `numeration` (il sezionale, per esempio «/R»). Il suo percorso naturale è modificare il documento scartato e reinviarlo con lo stesso numero, diverso dal modello «riga nuova» di ADM-014. Non è documentato se accetti un documento nuovo con lo stesso numero di uno scartato.

**Prove.**
- Circolare AdE 13/E del 2/7/2018, §1.6 «Modalità di inoltro di una fattura scartata», pp. 10-12 (PDF su `https://www.dirittobancario.it/wp-content/uploads/sites/default/files/allegati/circolare_agenzia_delle_entrate_2_luglio_2018_n._13-e.pdf`, letto con pdftotext): «si considera non emessa»; «vada preferibilmente emessa (ossia nuovamente inviata tramite SdI entro cinque giorni dalla notifica di scarto) con la data ed il numero del documento originario»; «a) l'emissione di una fattura con nuovo numero e data… collegamento alla precedente fattura scartata… stornata con variazione contabile interna»; «b)… numerazioni quali “1/R” o “1/S”… apposito registro sezionale».
- Risposta AdE n. 103/2024, `https://www.agenziaentrate.gov.it/portale/documents/20143/6101204/Risposta+n.+103_2024.pdf/0ba65758-2c84-667e-f90e-c22b8508898d`: la fattura «nuovamente inviata nei cinque giorni successivi con medesimo numero e data… si ha per tempestivamente emessa».
- Specifiche tecniche SDI v1.10, pp. 125-126: rifiuto 00404 solo per una fattura «precedentemente trasmessa e per la quale non sia stata inviata al soggetto trasmittente una ricevuta di scarto».
- Openapi, OAS 1.2.1: nessuna occorrenza di `getNumero`, «numbering» o «numerazione».
- A-Cube: `https://docs.acubeapi.com/documentation/italy/gov-it/invoices/autonumbering`: «getNumero(SequenceName)», «Counter increments automatically for every invoice successfully sent», «Counter resets to 1 at the start of the year»; OAS 1.22.5: `PUT /invoices/{uuid}/resend` senza corpo, «Resend a rejected invoice to SDI. Creates a new invoice and returns its UUID».
- Fatture in Cloud: `IssuedDocument.yaml`: `number` «[If not specified, next number is used]», `numeration` (esempio «/A»), `date` «[defaults to today's date]»; FAQ: «Possono essere invece completamente modificati solamente se vengono scartati».

**Verifica indipendente.** Confermato. Il verificatore ha riletto la Circolare dal PDF e conferma quanto riportato, insieme alla Risposta 103/2024, al controllo 00404, all'assenza di numerazione automatica in Openapi e ai dati di A-Cube e Fatture in Cloud. Giudica la correzione coerente e necessaria, perché il numero non esiste ancora nella specifica. Una sfumatura: il limite dei 5 giorni vale per la via preferita (stesso numero e stessa data); dopo restano le alternative (a) e (b), come dice il testo proposto.

**Per la specifica.** Da correggere, in 05 §Fattura elettronica (riemissione al passo 2 di `invoicing.sdi`, riga 96) e in 07, riga 35 (ADM-014). Testo proposto:

> Esito del [VERIFICA] (24/11/2026), con Openapi: il numero lo decide la piattaforma. La riemissione è un nuovo invio con numero e data scritti nel FatturaPA, senza parametri particolari.
>
> Regola proposta, da confermare con il commercialista:
> - la riga riemessa copia `document_number` e `document_date` della riga `rejected` più recente dello stesso documento. È la via preferita dalla Circolare 13/E/2018 §1.6, entro 5 giorni dalla notifica di scarto, e lo SDI la accetta perché il documento precedente ha la ricevuta di scarto;
> - in alternativa, se il commercialista lo preferisce o i 5 giorni sono passati: nuovo numero del contatore, oppure un sezionale «/R», con il collegamento alla fattura scartata nella `Causale`.
>
> In ADM-014, l'avviso di scarto e il pulsante «riemetti» indicano il termine dei 5 giorni. `findByIdempotencyKey` ignora i documenti `rejected` con lo stesso numero.

**Resta da fare nel compito.**
- Il commercialista decide la regola: stesso numero e stessa data entro 5 giorni, nuovo numero, oppure sezionale (domanda 7 del punto 7).
- Chiedere a Openapi se accetta un numero già usato da un documento scartato.
- Prova nel sandbox con uno scarto NS simulato; il controllo 00404 dello SDI nel sandbox non si riproduce.
- Correzione in 05 e in 07 (ADM-014) nel piano di BIL-T11. La vista del pannello con il pulsante «riemetti» è di ADM-T03.

### 7. Dicitura del forfettario e imposta di bollo <!-- 05:73#1 -->

**Domanda** (05, riga 73: «la dicitura in fattura (`platform_config.invoicing.regime`, es. "Operazione senza applicazione dell'IVA ai sensi dell'art. 1, commi 54-89, L. 190/2014") è configurabile [VERIFICA con il commercialista: testo esatto e gestione del bollo]»). Con il commercialista: (a) qual è il testo esatto della dicitura del forfettario nelle fatture che la piattaforma emette ai negozi? (b) Come si gestisce il bollo virtuale (soglia di 77,47 € e importo di 2 € di `platform_config`, indicazione nella fattura SDI)?

**Esito.** Non risolvibile ora: la risposta spetta al commercialista. La specifica regge in parte. Qui ci sono i fatti raccolti per lui e le domande da fargli.

*Dicitura.*
- La guida AdE di dicembre 2025 (pp. 12-13) indica:
  - `RegimeFiscale` «Regime forfettario (art.1, c.54-89, L. 190/2014)», cioè RF19;
  - in ogni riga `AliquotaIVA` 0% e `Natura` «Non soggette - altri casi», cioè N2.2 (lo conferma la guida alla compilazione v1.9);
  - nella `Causale` la dicitura obbligatoria «Operazione effettuata in regime forfettario ai sensi dell'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni».
- Quella dicitura è lunga 138 caratteri. L'esempio della specifica (riga 73, e il valore in `src/config/platform.ts`, riga 40) è diverso e ne ha 85.
- `Causale` ammette 200 caratteri ed è ripetibile: la dicitura e il numero Stripe possono stare in due `Causale` distinte. `RiferimentoNormativo` ammette 100 caratteri: la dicitura non ci sta.
- Se il forfettario è un professionista serve anche la causale sulla ritenuta («… ai sensi dell'articolo 1, comma 67 …»), con i dati della cassa previdenziale.

*Dal 1° gennaio 2027.*
- Nelle specifiche SDI v1.10 del 20/11/2026, RF19 diventa «Regime forfetario (Artt. 232-243, D.Lgs. 117/2026)». Il nuovo RF21 («art. 86 del Decreto Legislativo n. 117 del 3 luglio 2017») è il regime del terzo settore e non riguarda la piattaforma.
- Il D.Lgs. 19 giugno 2026, n. 117 (GU n. 152 del 3/7/2026, S.O. n. 26), testo unico delle imposte sui redditi, contiene il Capo XXI «Regime forfetario» (artt. 232-243). La sua applicazione dal 2027 e l'abrogazione dei commi 54-89 risultano da fonti secondarie (artt. 376-377).
- L'IVA passa al testo unico IVA (D.Lgs. 10/2026); secondo una fonte secondaria, il suo art. 157 rinvia al capo sul forfetario.
- Il codice RF19 resta. Il testo della dicitura per le fatture dal 2027 lo deve dare il commercialista.

*Bollo* (guida AdE sul bollo di giugno 2026, salvo dove indicato).
- Sulle fatture per operazioni non soggette a IVA oltre 77,47 € si paga un bollo di 2 € (DPR 642/1972), anche su quelle dei forfettari. In fattura si compila `DatiBollo` con `BolloVirtuale` = «SI» (art. 6 DM 17/6/2014).
- `ImportoBollo` non conta: ogni fattura con `BolloVirtuale` SI vale 2 €.
- La guida sulla fattura (dicembre 2025, p. 13) dice che, con il bollo, «nel valore dell'importo totale del documento devono essere ricompresi anche i 2 euro dell'imposta di bollo».
- Ogni trimestre l'Agenzia prepara due elenchi: l'elenco A, con le fatture con `BolloVirtuale` SI, che non si modifica; l'elenco B, con le fatture senza indicazione ma soggette al bollo, che si modifica entro la fine del mese successivo al trimestre (per il 2° trimestre entro il 10 settembre).
- L'importo dovuto compare entro il 15 del secondo mese dopo il trimestre; per il 2° trimestre entro il 20 settembre. Si paga dal portale con addebito sull'IBAN, oppure con F24: codici tributo 2521-2524 per i quattro trimestri, 2525 per le sanzioni, 2526 per gli interessi.
- Scadenze: 31 maggio, 30 settembre, 30 novembre, 28 febbraio (29 negli anni bisestili). Se il 1° trimestre non supera 5.000 € si può pagare entro il 30 settembre; se 1° e 2° insieme non superano 5.000 €, entro il 30 novembre.
- Il trimestre è quello della data di consegna (RC) o di messa a disposizione (MC).
- Per un versamento omesso o tardivo l'Agenzia manda una comunicazione via PEC, con la sanzione dell'art. 13, c. 1, D.Lgs. 471/1997 ridotta a un terzo.
- Il bollo che un forfettario riaddebita al cliente è ricavo o compenso e concorre al reddito forfetario (Risposta AdE n. 428/2022, letta nel riassunto di FiscoOggi).

*Tre casi per il bollo.* La specifica prevede la «riga di bollo» (BIL-016; il criterio «una fattura da 80 € ha la riga di bollo» è alla riga 45) e mostra l'importo «bollo compreso» (§Endpoint, riga 111), ma Stripe incassa solo il prezzo.
- (a) Bollo in aggiunta al prezzo: fattura da 82 € contro 80 € incassati con Stripe. Va deciso come Stripe incassa i 2 €.
- (b) Bollo compreso nel prezzo: 78 € di servizio più 2 € di bollo fanno 80 €, cioè l'importo incassato. È ciò che fa l'app Stripe di A-Cube: il totale del documento non cambia; si tolgono 2,00 dalla prima riga esente e si aggiunge la riga «Bollo in fattura» di 2,00 (aliquota 0, natura N2.2). La riga di bollo di BIL-016 e l'importo «bollo compreso» restano coerenti.
- (c) Bollo a carico della piattaforma, senza riga: solo `DatiBollo`. Va chiesto se è ammesso, visto che la guida vuole i 2 € nel totale del documento. In questo caso si rivedono BIL-016 e §Endpoint.
- Per un forfettario, (b) e (c) danno lo stesso ricavo, 80 €.

BIL-017 (riga 47) non contiene esempi di dicitura: dice solo che dicitura e riferimento normativo stanno in `platform_config.invoicing.regime`. Cambia solo se il commercialista vuole due valori distinti, uno per la `Causale` e uno per `RiferimentoNormativo`.

*Domande per il commercialista.*
1. Qual è il testo esatto della dicitura per le fatture del 2026 e per quelle dal 1/1/2027 (D.Lgs. 117/2026, artt. 232-243, e/o testo unico IVA)? Va nella `Causale`, in `RiferimentoNormativo` o in entrambi?
2. L'attività della piattaforma è d'impresa o professionale? Se è professionale servono la causale sulla ritenuta e la rivalsa della cassa previdenziale, che cambiano le righe della fattura e il prezzo.
3. Il bollo segue il caso (a), (b) o (c)? Con (a): come lo incassa Stripe, e con quale natura si espone la riga (N1 o N2.2)? Con (c): è ammesso un totale del documento senza i 2 €?
4. Sulla soglia di 77,47 €: si confronta con il totale senza bollo e con le ripartizioni negative già sommate? Con (b), si confronta con il prezzo prima o dopo lo scorporo dei 2 €? (Conta per i prezzi fra 77,48 e 79,47 €; l'app di A-Cube la confronta prima.) Il bollo vale anche per le note di credito oltre 77,47 €?
5. Il versamento trimestrale e il controllo degli elenchi A e B li fa lui?
6. La data del documento è quella del pagamento Stripe o quella di emissione? Come si rispetta il termine di 12 giorni per l'emissione se il fornitore resta in errore per giorni?
7. La numerazione è unica per fatture e note di credito? Serve una serie a parte per i documenti riemessi dopo uno scarto (punto 6)?

**Prove.**
- Guida AdE «La fattura elettronica e i servizi gratuiti», dicembre 2025 (`https://www.agenziaentrate.gov.it/portale/documents/d/guest/la_fattura_elettronica`), pp. 12-13, letta con pdftotext: «Regime forfettario (art.1, c.54-89, L. 190/2014)»; «“Aliquota Iva” con “0%” e il campo “Natura” con “Non soggette - altri casi”»; «“Operazione effettuata in regime forfettario ai sensi dell'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni”»; causale per i professionisti «ai sensi dell'articolo 1, comma 67»; «valorizzare il campo “Bollo virtuale” con “Sì”. In questo caso, nel valore dell'importo totale del documento devono essere ricompresi anche i 2 euro dell'imposta di bollo.»
- Conteggio con `wc -m`: 138 caratteri la dicitura della guida, 85 quella della specifica.
- Specifiche tecniche SDI v1.10 (`https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10`): storia delle versioni, p. 12: «1.10 20/11/2026 Introdotti riferimenti normativi relativi al D.Lgs 10/2026. Aggiunto nuovo regime fiscale RF21 per forfetari. Modificati i riferimenti normativi per i regimi RF13 e RF19.»; codici `RegimeFiscale`, pp. 69-70: «RF19 Regime forfetario (Artt. 232-243, D.Lgs. 117/2026)», «RF21 Regime forfetario di cui all'art. 86 del Decreto Legislativo n. 117 del 3 luglio 2017»; «ImportoTotaleDocumento: importo totale del documento comprensivo di imposta a debito del cessionario/committente»; schema 1.2.4: `Causale` String200LatinType con `maxOccurs="unbounded"`, `RiferimentoNormativo` String100LatinType, `BolloVirtualeType` «SI».
- Normattiva, `https://www.normattiva.it/eli/id/2026/07/03/26G00131/ORIGINAL`: «DECRETO LEGISLATIVO 19 giugno 2026, n. 117», testo unico delle disposizioni legislative in materia di imposte sui redditi, GU n. 152 del 03-07-2026, Suppl. Ordinario n. 26; Capo XXI «Regime forfetario» (artt. 232-243).
- Fonte secondaria, `https://leggeinchiaro.it/regime-forfettario-testo-unico-redditi-2027/` (aggiornata il 24/10/2026): gli artt. 232-243 si applicano dal 1° gennaio 2027 (art. 377); l'art. 157 del testo unico IVA rinvia al capo sul forfetario.
- Guida alla compilazione v1.9, `https://www.agenziaentrate.gov.it/portale/documents/20143/451259/Guida_compilazione-FE-Esterometro-V1.9_2024-03-05.pdf`, p. 33: «Il codice N2.2 deve essere adoperato anche dall'operatore in regime forfettario o di vantaggio …».
- Guida AdE «L'imposta di bollo sulle fatture elettroniche», giugno 2026 (`https://www.agenziaentrate.gov.it/portale/documents/d/guest/l-imposta_di_bollo_sulle_fatture_elettronichegiugno2026`): riquadro ATTENZIONE, p. 4: «Il contenuto del campo “Importo bollo” (2.1.1.6.2) … non è rilevante … viene determinato un importo dovuto di 2 euro»; tabella delle scadenze (2° trimestre: 15 luglio, 10 settembre, 20 settembre, 30 settembre); «(*) Se l'importo dovuto per il primo trimestre non supera 5.000 euro, il versamento può essere eseguito entro il 30 settembre»; «entro il giorno 15 del secondo mese successivo alla chiusura del trimestre. Per il secondo trimestre, tale data slitta al 20 settembre.»; pp. 12-13: codici tributo 2521-2524, 2525 e 2526, e «la sanzione prevista dall'articolo 13, comma 1, del decreto legislativo n. 471/1997, ridotta a un terzo».
- FiscoOggi sulla Risposta AdE n. 428 del 12/8/2022 (fonte secondaria), `https://www.fiscooggi.it/portale/-/il-riaddebito-del-bollo-al-cliente-%C3%A8-parte-integrante-del-compenso`: il bollo addebitato in fattura al cliente è ricavo o compenso e concorre alla determinazione forfettaria del reddito.
- A-Cube, FAQ dell'app per Stripe, `https://docs.acubeapi.com/documentation/connectors/stripe/faq` («How do I add the EUR 2.00 stamp duty (bollo) to an invoice?»): «Applying the stamp duty does not affect the document total. In the XML, the system: inserts the "DatiBollo" block with BolloVirtuale = SI and ImportoBollo = 2.00 …; subtracts 2.00 from the amount of the first exempt line on the invoice; adds a "Bollo in fattura" line of 2.00 (VAT rate 0.00, nature N2.2) … an item line of 98.00 plus a "Bollo in fattura" line of 2.00»; soglia: «If the total of all lines with a VAT category of exempt/excluded/non-taxable (N2.1, N2.2, N3.5, N3.6, N4) exceeds €77.47».
- A-Cube, OAS 1.22.5: «RF19 Regime forfettario (art.1, c.54-89, L. 190/2014)», cioè ancora la descrizione precedente.
- Specifica 05: riga 45 («una fattura da 80 € ha la riga di bollo, una da 50 € no»); riga 47 (BIL-017: «la dicitura e il riferimento normativo stanno in `platform_config.invoicing.regime`», senza esempi); riga 73 (l'esempio); riga 111 («importo (bollo compreso)»).
- `src/config/platform.ts`, righe 39-44: il commento «[VERIFICA con il commercialista, 05]», `regime: "Operazione senza applicazione dell'IVA ai sensi dell'art. 1, commi 54-89, L. 190/2014"`, `bolloThresholdCents: 7747`, `bolloCents: 200`.

**Verifica indipendente.** Smentito sulla nota proposta, e risolto così. Il verificatore conferma tutti i fatti: testo e lunghezza della dicitura, limiti di `Causale` e `RiferimentoNormativo`, causale dei professionisti, N2.2, RF19 nelle specifiche v1.10 (con RF21 per il terzo settore), D.Lgs. 117/2026 e regole del bollo. Conferma anche che il testo per il 2027 va riscritto. Ha smentito la nota proposta dalla ricerca perché presentava solo due casi del bollo: mancava il bollo compreso nel prezzo, il caso (b), usato dall'app Stripe di A-Cube, con cui la riga di bollo di BIL-016 e l'importo «bollo compreso» restano coerenti. Ha corretto anche due dettagli: BIL-017 (riga 47) non contiene esempi di dicitura; per il 2° trimestre l'importo dovuto compare entro il 20 settembre, non entro il 15. La risoluzione ha riletto le fonti primarie e ha accolto le correzioni. Ha aggiunto la frase della guida AdE sui 2 € compresi nel totale del documento, che rende dubbio il caso (c), e la domanda sulla soglia nel caso (b). La decisione resta al commercialista.

**Per la specifica.** Nota da aggiungere in 05, riga 73. Testo proposto:

> Nota per il [VERIFICA con il commercialista] (24/11/2026; dettagli in `docs/verifiche-anticipate/bil-t11.md`).
>
> Dicitura:
> - La guida AdE (dicembre 2025, pp. 12-13) indica RF19 e N2.2, e nella Causale la dicitura «Operazione effettuata in regime forfettario ai sensi dell'articolo 1, commi da 54 a 89, della Legge n. 190/2014 e successive modificazioni».
> - La dicitura è di 138 caratteri: sta nella Causale (200 caratteri, ripetibile, separata dalla Causale con il numero Stripe), non in RiferimentoNormativo (100). L'esempio di questa riga è diverso.
> - Dal 1/1/2027 il regime è negli artt. 232-243 del D.Lgs. 117/2026. Nelle specifiche SDI v1.10, RF19 è «Regime forfetario (Artt. 232-243, D.Lgs. 117/2026)». Il testo di `platform_config.invoicing.regime` per le fatture dal 2027 lo dà il commercialista.
>
> Bollo:
> - Ogni fattura oltre la soglia ha BolloVirtuale = SI. L'Agenzia conta 2 € a fattura e li fa versare per trimestre, con gli elenchi A e B del portale.
> - Secondo la guida AdE, con il bollo i 2 € vanno compresi nel totale del documento.
> - Con il commercialista si sceglie fra tre casi:
>   - (a) bollo in aggiunta al prezzo: fattura da 82 € su 80 € incassati; va deciso come Stripe incassa i 2 €;
>   - (b) bollo compreso nel prezzo, 78 + 2 = 80 €, come fa l'app Stripe di A-Cube: BIL-016 e §Endpoint restano come sono;
>   - (c) bollo a carico della piattaforma, senza riga: va prima verificato che sia ammesso, poi si rivedono BIL-016 e §Endpoint.

**Resta da fare nel compito.**
- Incontro con il commercialista, con le sette domande qui sopra: la 3 sui tre casi del bollo, la 4 anche sulla soglia nel caso (b).
- Annotare l'esito:
  - in 05: riga 73 e criterio della riga di bollo di BIL-016 (riga 45); BIL-017 (riga 47) solo se servono due valori distinti;
  - nel commento e nel valore di `src/config/platform.ts` (righe 39-40), che l'upsert di NEG-T01 scrive in `platform_config`.
- Il testo per il 2027 va in `platform_config` prima delle prime fatture del 2027.
- Se si sceglie (a): nel piano di BIL-T11 correggere BIL-016 e `billing.sync` (incasso dei 2 € con Stripe).
- Se si sceglie (c): rivedere BIL-016 e §Endpoint.

### 8. Conservazione a norma delle fatture emesse <!-- 05:84#1 -->

**Domanda** (05, riga 84: «La copia con valore legale resta la conservazione a norma presso il fornitore SDI [VERIFICA con il commercialista: servizio di conservazione incluso nel fornitore scelto, sua durata, e se basta da sola]»; un segno simile sta in 08, riga 119, per OPS-047). Con il commercialista: il fornitore scelto include la conservazione a norma delle fatture e delle note di credito che la piattaforma emette ai negozi? Per quanto tempo, visto che la piattaforma come emittente ha l'obbligo decennale? Basta da sola, con `issued_invoices_archive` come semplice copia di riscontro?

**Esito.** Non risolvibile ora: la risposta spetta al commercialista. La specifica regge in parte: con Openapi, il fornitore consigliato, la conservazione non è inclusa.

*Obbligo e regole.*
- Chi emette e chi riceve una fattura elettronica deve conservarla a norma (art. 39 DPR 633/1972; guida AdE di dicembre 2025, p. 22). La conservazione a norma è un processo regolato dal CAD, non la semplice copia del file.
- Dal 1/1/2027 la disciplina IVA passa al testo unico (D.Lgs. 10/2026): i riferimenti normativi cambiano.
- Termine: il DM 17 giugno 2014, art. 3, rinvia all'art. 7, c. 4-ter, DL 357/1994, cioè entro tre mesi dal termine di presentazione della dichiarazione dei redditi. Da confermare: in questa ricerca non è stato riletto.
- Durata: 10 anni dall'ultima registrazione (art. 2220 c.c.) e comunque fino alla definizione degli accertamenti (art. 22 DPR 600/1973). La specifica usa 10 anni (`platform.issuedInvoicesRetentionYears`).
- L'art. 1, c. 6-bis, D.Lgs. 127/2015 dice che gli obblighi di conservazione «si intendono soddisfatti» per le fatture trasmesse tramite SDI e memorizzate dall'Agenzia (fonte secondaria). Nella prassi serve aderire al servizio di conservazione dell'Agenzia: la sola consultazione non basta.

*Servizio gratuito dell'Agenzia delle Entrate.*
- Adesione dal portale «Fatture e Corrispettivi» → «Fatturazione elettronica e Conservazione» → «Accedi alla sezione conservazione», dopo la presa visione del Manuale e dell'Accordo di servizio.
- Conserva tutte le fatture elettroniche, comprese le note di variazione, emesse e ricevute tramite SDI, dal giorno dopo l'adesione. Si può indicare una data retroattiva, non anteriore al 1° gennaio del secondo anno precedente l'adesione.
- Secondo fonti secondarie dura 15 anni e l'accordo è triennale, da rinnovare. Va verificato sull'Accordo, nell'area riservata.

*Fornitori.*
- Openapi: conservazione facoltativa. Si attiva con `apply_legal_storage` e l'invio su `POST /invoices_legal_storage`. Dura 10 anni. Costa 0,105 € a documento invece di 0,07 €, più 30 €/anno per partita IVA dal 1/1/2027. Se il credito non basta la conservazione si disattiva; i documenti già conservati restano. Il conservatore è un terzo, non indicato, e i documenti si consultano solo dal suo portale. Con la conservazione attiva si usa solo l'endpoint di conservazione (punto 1).
- Fatture in Cloud: inclusa in tutti i piani, 10 anni, tramite TS Digital. Resta accessibile 10 anni anche senza rinnovo, ma solo per le fatture inviate o ricevute tramite Fatture in Cloud: gli XML importati non vanno in conservazione.
- A-Cube: tramite Intesi Group, che dichiara l'iscrizione al marketplace AgID e al catalogo ACN. Inclusione e costo dipendono dal contratto; la durata non è pubblicata; `apply_legal_storage` è nullo se non lo si imposta.

*Domande per il commercialista.*
1. Per le fatture e le note di credito della piattaforma basta da sola la conservazione a norma del fornitore? Oppure è meglio il servizio gratuito dell'Agenzia, che renderebbe superflua quella a pagamento di Openapi? O tutte e due?
2. Se si usa l'Agenzia: aderisce il titolare, o lui come intermediario delegato? L'adesione va fatta prima della prima fattura o con data retroattiva? Chi rinnova l'accordo alla scadenza?
3. Bastano 10 anni dall'emissione, o va garantita fino alla definizione degli accertamenti? Come si gestisce un cambio di fornitore (esportazione dei pacchetti di archiviazione)?
4. Vanno conservate anche le ricevute SDI (RC, NS, MC) e i file scartati?
5. `issued_invoices_archive` è una copia di riscontro per 10 anni dei documenti dei negozi cancellati, senza il file. Basta così, o deve avere anche numero e data del documento, che oggi non ha?

**Prove.**
- Guida AdE «La fattura elettronica e i servizi gratuiti», dicembre 2025 (indirizzo al punto 7), letta con pdftotext: p. 22: «Per legge (art. 39 del Dpr n. 633/1972) sia chi emette sia chi riceve una fattura elettronica è obbligato a conservarla a norma»; «L'Agenzia delle entrate mette tuttavia a disposizione, gratuitamente, un servizio di conservazione a norma per tutte le fatture elettroniche emesse e ricevute»; pp. 29-30: «Accedi alla sezione conservazione»; «Manuale del servizio di Conservazione… Accordo di servizio»; «La data antecedente per il recupero di fatture già transitate per SdI non può essere inferiore al primo gennaio del secondo anno precedente a quello dell'adesione»; «Se non viene indicata una data retroattiva, verranno portate in conservazione tutte le fatture inviate a SdI a partire dal giorno successivo alla data di adesione»; «La consultazione non deve essere confusa con la conservazione».
- Fonte secondaria, `https://www.agendadigitale.eu/documenti/fatture-elettroniche-lagenzia-delle-entrate-le-conserva-per-15-anni/` (accordo di servizio, art. 4): conservazione per 15 anni; accordo triennale da rinnovare.
- Fonte secondaria, Il Sole 24 Ore, `https://ntplusfisco.ilsole24ore.com/art/per-far-valere-credito-serviranno-anche-registri-AEyvLkeE`: per l'art. 1, c. 6-bis, D.Lgs. 127/2015 gli obblighi di conservazione «si intendono soddisfatti per tutte le fatture elettroniche nonché per tutti i documenti informatici trasmessi attraverso il Sistema d'interscambio (Sdi) e memorizzati dalle Entrate».
- Openapi, OAS 1.2.1, `info.description`: «documents are preserved for 10 years»; «They are not downloadable via API»; «From 1 January 2027 legal storage costs €30 per year for each fiscal_id»; «If your credit is not enough, legal storage is disabled»; «402 with error 390»; «Documents already preserved remain available»; «a third party software». Listino: 0,105 € per `/invoices_legal_storage`. FAQ (`https://console.openapi.com/apis/sdi/faq`): conservazione di 10 anni «as required by Italian law», a 0,035 € (la differenza fra 0,105 e 0,070 €).
- Fatture in Cloud, FAQ (`https://www.fattureincloud.it/faq/`): «la conservazione sostitutiva delle fatture è compresa e garantita per 10 anni a norma di legge»; «Avrai sempre accesso alle vecchie fatture che rimarranno in conservazione sostitutiva per 10 anni»; gli XML importati «non verranno poste in conservazione sostitutiva».
- A-Cube, `https://docs.acubeapi.com/documentation/italy/gov-it/legal-storage/` e FAQ della conservazione: Intesi Group, «our certified partner for legal preservation» («Intesi/ewitness»); `apply_legal_storage`: «The default value is null». Da ricerche web: Intesi Group dichiara l'iscrizione al marketplace AgID e al catalogo ACN.
- Testo unico IVA (D.Lgs. 10/2026) in applicazione dal 1/1/2027: fonti secondarie concordi (art. 171).
- `src/config/platform.ts`, riga 37: `issuedInvoicesRetentionYears: 10`.

**Verifica indipendente.** Confermato. I fatti stanno sulle fonti primarie. Le parti che la ricerca segna come secondarie o da confermare restano tali: art. 1, c. 6-bis, D.Lgs. 127/2015; termine del DM 17/6/2014; 15 anni e accordo triennale. Il verificatore precisa il testo proposto: «dalla data di adesione» va letto come «dal giorno successivo all'adesione, oppure da una data retroattiva non anteriore al 1° gennaio del secondo anno precedente». La precisazione è già nel testo qui sotto.

**Per la specifica.** Nota da aggiungere in 05, riga 84 (e in 08, riga 119, per OPS-047). Testo proposto:

> Nota per il [VERIFICA con il commercialista] (24/11/2026).
>
> Con Openapi la conservazione a norma non è inclusa:
> - si attiva con `apply_legal_storage` e l'invio su `/invoices_legal_storage`;
> - costa 0,105 € a documento invece di 0,07 €, più 30 €/anno dal 2027;
> - dura 10 anni, e i documenti si consultano solo dal portale del conservatore.
>
> Alternativa gratuita: il servizio di conservazione dell'Agenzia delle Entrate nel portale «Fatture e Corrispettivi». Conserva tutte le fatture emesse e ricevute tramite SDI dal giorno successivo all'adesione, oppure da una data retroattiva non anteriore al 1° gennaio del secondo anno precedente; dura 15 anni secondo l'Accordo di servizio, da verificare.
>
> Il commercialista sceglie quale usare, o tutte e due, e dice se basta da sola. La scelta si annota qui e in 08 OPS-047 (nota in `docs/legale/`, OPS-T11). Se si usa la conservazione del fornitore, l'adattatore invia su `/invoices_legal_storage` e la configurazione iniziale imposta `apply_legal_storage: true`.

**Resta da fare nel compito.**
- Incontro con il commercialista, con le cinque domande qui sopra.
- In base all'esito, prima della prima fattura reale: attivare la conservazione del fornitore, oppure aderire al servizio dell'Agenzia.
- Annotare l'esito in 05 e in 08 (OPS-047, riga 119). La nota in `docs/legale/` è di OPS-T11, che è di yoo.

### 9. Fattura della charge rimborsata: `invoicePayments.list` <!-- 05:101#1 05:80#1 -->

**Domanda** (05, riga 101: «la fattura della charge rimborsata si ricava come descritto in §Tabelle per `stripe_events.invoice_id`: `charge.invoice` non esiste più dalla versione API `2025-03-31.basil`, si passa da `charge.payment_intent` e `invoicePayments.list(…)` [VERIFICA sulla versione API fissata]»; è la stessa domanda di 05, riga 80: «[VERIFICA: con le versioni API dal 2025 il collegamento tra PaymentIntent e fattura passa da `invoice.payments` …]», che appartiene a BIL-T05). Nella versione API fissata nel client, come si ricava la fattura di una charge rimborsata (`charge.refunded` e `refund.*`), che serve a collegare la nota di credito alla fattura già emessa? Esistono ancora `charge.invoice` e `payment_intent.invoice`?

**Esito.** Risolto. La specifica regge. Con `stripe` 23.2.0 e la versione API `2026-11-18.endive`:
- I tipi `PaymentIntent` e `Charge` non hanno il campo `invoice`: è stato tolto con `2025-03-31.basil`. Anche `Invoice` ha perso `payment_intent`, `charge` e `paid`. Il collegamento passa dall'oggetto `InvoicePayment`.
- `stripe.invoicePayments.list` accetta questi filtri: `payment: { type: 'payment_intent' | 'payment_record', payment_intent?, payment_record? }`, `invoice`, `status` (`open`, `paid` o `canceled`) e `created`. Ogni elemento ha `invoice`: un id se non è espanso; nei tipi vale `string | Invoice | DeletedInvoice`.
- La guida di Stripe per basil e versioni successive («Handle refund, dispute, and early fraud warning events») dà questi passi:
  1. il PaymentIntent si prende da `charge.payment_intent`, oppure da `dispute.payment_intent`; se è nullo si rilegge la charge;
  2. si chiama `invoicePayments.list` con `payment.type=payment_intent`, `payment.payment_intent` e `status=paid`;
  3. un PaymentIntent può essere collegato a più fatture: si scorrono tutte le pagine;
  4. per ogni fattura si controlla `parent.type === 'subscription_details'`; per farlo la fattura va riletta, oppure espansa con `expand: ['data.invoice']`.
- Dedotto:
  - `data[0].invoice` funziona nei flussi della piattaforma, dove c'è un PaymentIntent per ogni fattura di abbonamento; conviene però seguire la procedura di Stripe (tutte le pagine e controllo di `parent`);
  - per `payment_intent.processing` e `payment_intent.payment_failed` il pagamento di fattura è ancora `open`, non `paid`: lì il filtro `status: 'paid'` non va messo;
  - per `refund.*` il Refund ha anche `payment_intent` diretto;
  - una charge senza PaymentIntent (charge diretta legacy) non si può risolvere: il filtro accetta solo `payment_intent` e `payment_record`.
- Con un'altra versione: prima di basil (fino a `2025-02-24.acacia`) esistono `charge.invoice` e `payment_intent.invoice` e non esiste `InvoicePayment`. Da basil a endive questo punto non cambia: si aggiungono solo `payment_record` nel filtro (`2025-10-29.clover`) e il filtro `created` (`2025-11-17.clover`).

**Prove.**
- `stripe@23.2.0:CHANGELOG.md`, riga 1280 (sezione 18.0.0 del 2025-04-01, API `2025-03-31.basil`): «Remove support for `invoice` on `Charge` and `PaymentIntent`»; riga 1290 (`Invoice`); riga 1312: «Add support for new resource `InvoicePayment`»; righe 985-986 (`payment_record`, 19.2.0, `2025-10-29.clover`); riga 937 (`created`, 20.0.0, `2025-11-17.clover`).
- `stripe@23.2.0:cjs/resources/Charges.d.ts`: interfaccia `Charge` alle righe 45-231, senza `invoice`; righe 153-155: «ID of the PaymentIntent associated with this charge, if one exists. payment_intent: string | PaymentIntent | null;».
- `stripe@23.2.0:cjs/resources/PaymentIntents.d.ts`: interfaccia `PaymentIntent` alle righe 148-346, senza `invoice`.
- `stripe@23.2.0:cjs/resources/InvoicePayments.d.ts`, righe 44-46: «The invoice that was paid. invoice: string | Invoice | DeletedInvoice;»; righe 124-140: `interface Payment { payment_intent?: string; payment_record?: string; type: Payment.Type; }`, `type Status = 'canceled' | 'open' | 'paid'`, `type Type = 'payment_intent' | 'payment_record'`.
- `stripe@23.2.0:cjs/resources/Refunds.d.ts`, riga 113: `payment_intent` del Refund.
- Sorgente al tag `v23.2.0` su GitHub, riletto dal verificatore: `src/apiVersion.ts` («export const ApiVersion = '2026-11-18.endive'»); `src/resources/Charges.ts` (interfaccia alle righe 119-347 senza `invoice`; riga 253 `payment_intent`); `src/resources/PaymentIntents.ts` (righe 302-545 senza `invoice`); `src/resources/Invoices.ts` (righe 1065-1450 senza `payment_intent`, `charge` e `paid`; riga 1337 `parent: Invoice.Parent | null`; riga 2356 `'quote_details' | 'subscription_details'`); `src/resources/InvoicePayments.ts` (riga 73 `invoice`; riga 99 `charge?: string | Charge`, per il tipo `'charge'`; righe 143-191 `InvoicePaymentListParams` con `created`, `expand`, `invoice`, `payment` e `status`).
- Sorgente al tag `v18.0.0`, `types/InvoicePaymentsResource.d.ts`: solo `expand`, `invoice`, `payment { payment_intent, type: 'payment_intent' }` e `status`.
- `https://docs.stripe.com/billing/subscriptions/webhooks`, «Handle refund, dispute, and early fraud warning events» → «API version 2025-03-31.basil or later», passi 1-4: «Use the List all payments for an invoice endpoint with payment.type set to payment_intent, payment.payment_intent set to the PaymentIntent ID, and status set to paid»; «A PaymentIntent can be associated with multiple invoices, so this endpoint might return more than one InvoicePayment. Paginate through all results while has_more is true»; «verify parent.type is subscription_details»; «If the Charge also has no payment_intent (for example, a legacy direct charge), this procedure doesn't apply».
- `https://docs.stripe.com/changelog/basil/2025-03-31/add-support-for-multiple-partial-payments-on-invoices`: «Removed the `payment_intent`, `charge`, `paid`, and `paid_out_of_band` fields from the `Invoice` object. Removed the `invoice` field from the PaymentIntent and Charge objects.»
- `https://docs.stripe.com/api/invoice-payment/list` (esempio con `Stripe-Version: 2026-11-18.endive`), parametro `status`: «open: The payment is incomplete and isn't credited to the invoice. More fine-grained information available on the payment intent. paid: The payment is complete and has been credited to the invoice.»

**Verifica indipendente.** Confermato. Il verificatore ha rifatto la lettura su fonti diverse (sorgente TypeScript al tag `v23.2.0` e pagine `.md` di docs.stripe.com), poi ha riscontrato le righe citate nel pacchetto npm 23.2.0: corrispondono. Precisazioni non bloccanti:
- l'oggetto `InvoicePayment` conosce anche `payment.type = 'charge'` (charge senza PaymentIntent), ma il filtro della lista no: la conclusione non cambia;
- il passo 4 della guida richiede la fattura, riletta o espansa con `expand: ['data.invoice']`, per controllare `parent.type`: anche questo va nel client finto dei test.

Il verificatore ha notato anche che lo stesso esito va riportato alla riga 101, cioè in questo punto.

**Per la specifica.** Nota da aggiungere in 05, riga 101 (e alla riga 80, che è di BIL-T05). Testo proposto:

> Esito [VERIFICA] (stripe 23.2.0, API 2026-11-18.endive, controllato il 24/11/2026): i campi `payment_intent.invoice` e `charge.invoice` non esistono. Sono stati tolti con 2025-03-31.basil e mancano dai tipi PaymentIntent e Charge.
>
> La fattura si ricava con `stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent: pi } })`. Il PaymentIntent `pi` si prende così:
> - per `payment_intent.*`: `payment_intent.id`;
> - per `charge.refunded`: `charge.payment_intent`;
> - per `charge.dispute.*`: `dispute.payment_intent`, oppure, se nullo, `charge.payment_intent` della charge riletta;
> - per `refund.*`: `refund.payment_intent`, oppure `charge.payment_intent` della charge di `refund.charge`.
>
> Regole:
> - Per rimborsi e contestazioni si aggiunge `status: 'paid'`, come nella procedura Stripe «API version 2025-03-31.basil or later».
> - Per `payment_intent.processing` e `payment_intent.payment_failed` il pagamento di fattura è ancora `open`: lì il filtro `paid` non si mette.
> - Un PaymentIntent può essere collegato a più fatture. Si scorrono tutte le pagine e si tiene la fattura (`invoice`, un id se non espanso; tipo `string | Invoice | DeletedInvoice`) con `parent.type === 'subscription_details'`.
> - Se le fatture di abbonamento sono più di una, si registra un errore; non si prende `data[0]` alla cieca.
> - Elenco vuoto, o charge senza `payment_intent`: `invoice_id` resta nullo, e per un rimborso non si emette nessuna nota di credito.
>
> Con una versione API precedente a basil esisterebbero `charge.invoice` e `payment_intent.invoice`. Da basil a endive il collegamento è lo stesso.

**Resta da fare nel compito.**
- Riportare l'esito in 05, riga 101; anche alla riga 80, se BIL-T05 non l'ha già fatto.
- Ricontrollare i tipi sulla versione di `stripe` che il progetto avrà installato (la fissa BIL-T01), se diversa da 23.2.0.
- Decidere come trattare un PaymentIntent collegato a più fatture.
- Nei test dei rimborsi di BIL-016: un client Stripe finto che risponda a `invoicePayments.list` e alla rilettura (o all'espansione) della fattura per `parent.type`.

### 10. Rimborsi di una charge con `refunds.list` <!-- 05:44c1 05:113c1 -->

**Domanda** (05, riga 44, in BIL-016: «l'evento non porta l'id del rimborso (`Charge.refunds` non è più espanso dalla versione API 2022-11-15), quindi a ogni `charge.refunded` il worker elenca i rimborsi della charge con `stripe.refunds.list({ charge })` (tutte le pagine)»; la stessa affermazione sta in 05, riga 113, fra gli eventi da abbonare). È un'affermazione legata a una versione, senza segno [VERIFICA]. Nella versione API fissata `Charge` non espande più `refunds`, quindi `charge.refunded` non porta l'id del rimborso e i rimborsi si elencano con `stripe.refunds.list({ charge })`, su tutte le pagine?

**Esito.** Risolto. La specifica regge su `2026-11-18.endive`, come su ogni versione dal 2022-11-15.
- Dal 2022-11-15 `Charge` non espande più i rimborsi, e Stripe sconsiglia di espanderli a mano. Nel riferimento API `refunds` è «nullable, includable (not returned by default…)»; nei tipi 23.2.0 è `refunds?: ApiList<Refund> | null`.
- L'oggetto dell'evento `charge.refunded` è la Charge. La descrizione dell'evento dice: «Listen to `refund.created` for information about the refund».
- `stripe.refunds.list` accetta `charge`, `payment_intent` e `created`.
- Per leggere tutte le pagine:
  - `for await (const r of stripe.refunds.list({ charge, limit: 100 }))`: qui `limit` è la dimensione della pagina;
  - `autoPagingToArray({ limit })`: `limit` è obbligatorio (al massimo 10.000) e senza lancia un errore; ma qui è il numero massimo di elementi raccolti, e se è più basso del numero dei rimborsi l'elenco si tronca senza errore.
- Gli stati del Refund sono `pending`, `requires_action`, `succeeded`, `failed` e `canceled`: solo `succeeded` produce la nota di credito.
- In alternativa si potrebbe abbonare `refund.created`, che porta il Refund con il suo id.

**Prove.**
- `https://docs.stripe.com/changelog/2022-11-15/deprecates-charges-auto-expand`: «The `Charge` object no longer auto-expands refunds. While you can manually expand refunds, Stripe recommends against it for performance reasons.»
- `https://docs.stripe.com/api/charges/object`, attributo `refunds`: «refunds (object, nullable, includable (not returned by default; request it with the expand request parameter)) A list of refunds that have been applied to the charge.»
- `stripe@23.2.0:cjs/resources/Charges.d.ts`, righe 185-188: `refunds?: ApiList<Refund> | null;` (sorgente al tag `v23.2.0`: `src/resources/Charges.ts`, riga 295).
- `stripe@23.2.0:cjs/resources/Events.d.ts`, righe 658-662: «Occurs whenever a charge is refunded, including partial refunds. Listen to `refund.created` for information about the refund.» (sorgente: `src/resources/Events.ts`, righe 1360-1363).
- `stripe@23.2.0:cjs/resources/Refunds.d.ts`, righe 135-138 (stati del Refund) e 547-564 (`RefundListParams` con `charge`, `created` e `payment_intent`); sorgente: `src/resources/Refunds.ts`, righe 214-217 e 743-763.
- `stripe@23.2.0:cjs/autoPagination.js`, righe 295-300: «You must pass a `limit` option to autoPagingToArray, e.g., `autoPagingToArray({limit: 1000});`.»; «You cannot specify a limit of more than 10,000 items to fetch in `autoPagingToArray`»; sorgente `src/autoPagination.ts`, righe 490-507: `if (items.length >= limit) { return false; }`.

**Verifica indipendente.** Confermato sulla 23.2.0 e sulla documentazione. Il verificatore aggiunge una precisazione importante, già nell'esito: in `autoPagingToArray` il `limit` è il tetto degli elementi raccolti, non la dimensione della pagina. Segnala anche, fra le cose da fare di BIL-T11, la gestione dei rimborsi che falliscono dopo la nota di credito (vedi «Altre scoperte»).

**Per la specifica.** Nota da aggiungere in 05, righe 44 e 113. Testo proposto:

> Controllato su stripe 23.2.0 / API 2026-11-18.endive: confermato.
> - `Charge.refunds` è un campo «includable»: non arriva senza `expand`, che Stripe sconsiglia.
> - L'evento `charge.refunded` porta la charge senza l'id del rimborso. Stripe dice: «Listen to `refund.created` for information about the refund».
> - `stripe.refunds.list({ charge })` esiste.
>
> Per leggere tutte le pagine: `for await (const r of stripe.refunds.list({ charge, limit: 100 }))`, oppure `autoPagingToArray({ limit })`, che richiede `limit` (al massimo 10.000). In `autoPagingToArray` il `limit` è il numero massimo di rimborsi raccolti: un valore più basso del numero dei rimborsi tronca l'elenco senza errore.
>
> Gli stati del Refund sono `pending`, `requires_action`, `succeeded`, `failed` e `canceled`: solo `succeeded` produce la nota di credito.

**Resta da fare nel compito.**
- Annotare l'esito in 05 (righe 44 e 113): nella sostanza non c'è niente da cambiare.
- Alla riga 122 (passo 0 di `billing.sync`: «`autoPagingToArray` o `has_more`») scrivere `for await`, oppure `autoPagingToArray({ limit })` con un tetto sicuramente alto.
- Ricontrollare se il progetto installa una versione diversa di `stripe`.
- Gestire i rimborsi che falliscono dopo la nota di credito (vedi «Altre scoperte»).

## Altre scoperte

Stripe:

- **Il Refund ha `customer` dalla versione `2026-07-29.dahlia`.** Nella versione fissata, `2026-11-18.endive`, il Refund ha `customer`, `customer_account` e `payment_method`, oltre a `payment_intent`; `customer` può essere nullo. La specifica dice il contrario alle righe 80 (`stripe_events_set_customer` per `refund.*`), 113, 115 e 123; la riga 110 legge `event.data.object.customer ?? null`. Con la versione fissata il webhook riceverà di norma il cliente anche per `refund.*`, e la rilettura della charge resta solo per il caso nullo. La Dispute invece continua a non avere `customer`. Riguarda BIL-T11 (eventi `refund.updated` e `refund.failed`, «Eventi senza cliente») e BIL-T05: va annotato nella specifica e tenuto presente nei test degli eventi senza cliente, come quello di BIL-T11 su un `refund.updated` registrato con cliente nullo. Prove: `stripe@23.2.0:cjs/resources/Refunds.d.ts`, righe 80-83 (`customer: string | Customer | DeletedCustomer | null;`); sorgente al tag `v23.2.0`, `src/resources/Refunds.ts`, righe 143-151 (`customer`, `customer_account`) e 182-190 (`payment_intent`, `payment_method`); `CHANGELOG.md`, righe 441-442 (22.4.0, versione `2026-07-29.dahlia`): «Add support for `customer_account` and `customer` on `Refund`»; `https://docs.stripe.com/changelog/dahlia/2026-07-29/adds-customer-and-payment-method-details-to-the-refunds-api`; `stripe@23.2.0:cjs/resources/Disputes.d.ts`, righe 30-98, senza `customer`.
- **Rimborsi che falliscono dopo `succeeded`** (BIL-016). Un rimborso con carta può passare da `succeeded` a `failed`, con l'evento `refund.failed`; un annullamento lo porta a `canceled` («cancellations are a type of refund failure»). Secondo la guida dei rimborsi, un rimborso fallito torna sul saldo con un processo che può durare fino a 30 giorni. Un rimborso con carta si può annullare per poco tempo: in produzione Stripe parla di «a short but nonspecific period of time», e i 30 minuti valgono solo negli ambienti di test. La specifica emette la nota di credito appena il rimborso è `succeeded` e chiude `refund.failed` senza fare nulla (righe 44 e 122): una nota già inviata allo SDI resterebbe senza rimborso. Nel piano di BIL-T11 serve almeno un avviso all'amministratore quando `refund.failed`, o un `refund.updated` con `canceled`, riguarda un `refund_id` già in `sdi_invoices`. Per i test: la carta di prova 4000000000005126 (`pm_card_refundFail`) parte `succeeded` e dopo qualche minuto passa a `failed`, con `refund.failed`; la 4000000000007726 (`pm_card_pendingRefund`) passa da `pending` a `succeeded`, con `refund.updated`. Prove: `https://docs.stripe.com/refunds` («This process can take up to 30 days from the post date»; «As cancellations are a type of refund failure»); `https://docs.stripe.com/testing`, «Simulate an asynchronous refund» («its status begins as succeeded. After a few minutes, its status transitions to failed and sends a refund.failed event»; «In live mode, you can cancel a card refund within a short but nonspecific period of time. Testing environments simulate that period by allowing you to cancel a card refund within 30 minutes»).
- **Dove stanno i tipi di `stripe`.** In 23.2.0, come dalla 22.0.0, la cartella `types/` non esiste più (la 21.0.0 l'aveva ancora): i tipi stanno in `node_modules/stripe/cjs/resources/*.d.ts` e in `esm/resources/`. Serve a ricontrollare i punti 9 e 10 sulla versione che il progetto installerà. Prove: pacchetti npm e repository GitHub di `stripe-node` alle versioni 21.0.0, 22.0.0 e 23.2.0 (controllo confermato dal verificatore).
- **`autoPagingToArray` alla riga 122.** Vedi il punto 10: `{ limit }` è obbligatorio ed è un tetto agli elementi raccolti.

Fornitore SDI:

- **Numero e data del documento servono anche altrove** (punti 3 e 6). `sdi_invoices` non li ha (05, riga 82), e servono con qualunque fornitore anche: nella nota di credito, in `DatiFattureCollegate`, con numero e data della fattura originale (in Fatture in Cloud `ei_data.invoice_number` e `invoice_date`); nell'elenco di `/n/<slug>/fatture`; in `issued_invoices_archive` (05, riga 84), perché una richiesta dell'amministrazione finanziaria cerca per numero. La migrazione la fa joo in BIL-T11.
- **Le variabili d'ambiente dipendono dal fornitore** (01, riga 117; `src/config/env.ts`, file condiviso fra le postazioni). Le tre `SDI_*` bastano solo con Openapi. Con Fatture in Cloud serve anche l'id dell'azienda (`/c/{company_id}/…`). Con A-Cube servono email e password, e il login sta su `common.api.acubeapi.com`, un host diverso dall'indirizzo dell'API. Il token di Openapi dura al massimo 1 anno e serve un passo annuale: la scoperta lo metteva nella procedura di rotazione dei segreti (sottosezione di OPS-T11, di yoo); il verificatore propone la sottosezione «BIL-T11» di «File di ambiente dei server» in `infra/README.md` (righe 1658-1660: «_Da scrivere in BIL-T11:_ variabili del fornitore SDI.»). Prove: punto 1 (pagina «Authentication» di A-Cube, token e `company_id` di Fatture in Cloud, OAS OAuth di Openapi).
- **`getStatus` ha tre esiti, i fornitori di più** (punto 1). Con Openapi e A-Cube, `invoice-error` indica un documento mai arrivato allo SDI dopo circa 4 giorni di tentativi in `quarantena`: senza una regola la riga resterebbe `sent` per sempre. Con Fatture in Cloud restano scoperti `error` e lo stato `sent` dopo la consegna. Va decisa una mappatura, per esempio `invoice-error` → `rejected` con il messaggio, oppure va aggiunto un quarto esito. Con `rejected` l'amministratore vede il caso e può riemettere con lo stesso numero, che lo SDI non ha mai registrato.
- **Credito prepagato di Openapi** (punto 1). Senza credito `POST /invoices` risponde 402 (errore 611); se il canone della conservazione non è pagato, la conservazione si disattiva e gli endpoint con la conservazione rispondono 402 (errore 390). Le righe finiscono in `error` e la segnalazione giornaliera le riporta. Servono la ricarica automatica, solo con la carta, e un messaggio leggibile per il 402 nell'avviso.
- **Sub-responsabili e DPA secondo il fornitore** (OPS-043 e OPS-047). Openapi: Openapi S.p.A., Roma, dati su Google Cloud in Belgio; fra i sub-responsabili A-Cube S.r.l. (Milano), che trasmette le fatture, e Mcloud Ltd (Regno Unito). Fatture in Cloud: TeamSystem S.p.A., Pesaro, AWS in Irlanda. A-Cube diretto: dati non pubblici. Le prove che Openapi trasmette tramite A-Cube stanno negli esempi XML di `POST /invoices`, nelle callback e nell'esempio di `GET /invoices_download`, non negli esempi di `GET /invoices` come diceva la scoperta (correzione del verificatore). Prove: punto 1.
- **Dal 1/1/2027 cambiano le norme di riferimento** (punto 7). Entrano in applicazione il testo unico IVA (D.Lgs. 10/2026) e il testo unico delle imposte sui redditi (D.Lgs. 117/2026, con il forfetario negli artt. 232-243). Si aggiornano l'esempio della riga 73 e il valore e il commento di `invoicing.regime` in `src/config/platform.ts`; BIL-017 non ha esempi da aggiornare (correzione del verificatore alla scoperta). L'enum di A-Cube 1.22.5 ha ancora la descrizione precedente di RF19; il codice resta valido. Prove: punto 7.
- **Il FatturaPA lo genera la piattaforma.** Con Openapi la OAS ammette solo `application/xml` per `POST /invoices`; secondo la ricerca la pagina di documentazione cita anche JSON: da provare nel sandbox. A-Cube accetta anche JSON. Un'eventuale libreria per l'XML è una dipendenza di produzione nuova, da motivare nella specifica (00 §1). Prove: OAS di Openapi 1.2.1, `POST /invoices` (punto 3); OAS di A-Cube 1.22.5, `POST /invoices` in JSON e in XML.
- **Già trattate nei punti.** Bollo e importo incassato da Stripe (punto 7); termine di 5 giorni per riemettere con lo stesso numero, da indicare nell'avviso di scarto ad `ADMIN_ALERT_EMAIL` e sul pulsante «riemetti» di ADM-014 (punto 6); servizio gratuito di conservazione dell'Agenzia, che può sostituire quella a pagamento del fornitore (punto 8).
