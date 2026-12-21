# Verifiche anticipate di BIL-T05

Questo file contiene gli esiti anticipati dei punti da verificare di BIL-T05 nell'area 05: i segni [VERIFICA] su contestazioni, fatture e periodi di Stripe, e l'affermazione su `pg-boss` per la coda `singleton` di `billing.sync`.

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di docs/due-postazioni.md).
- **Versioni controllate:** `stripe` non è ancora installato nel progetto: la versione la fissa BIL-T01 in `src/server/billing/stripe-client.ts`. I punti 1, 2, 3, 5 e 6 sono controllati su `stripe` 23.2.0 (pacchetto npm e sorgente al tag `v23.2.0`), che fissa la versione API `2026-11-18.endive`; il punto 2 anche sui tipi di 17.7.0, 20.4.0 e 22.6.0, il punto 3 anche sulla 18.0.0. Documentazione Stripe (docs.stripe.com) letta il 24/11/2026. Il punto 4 è controllato su `pg-boss` 12.38.2 (installata, fissata in `package.json`) e 12.39.0 (pacchetto npm e sorgente al tag).
- **Come si usano:** il piano di BIL-T05 riporta gli esiti nella specifica e li ricontrolla sulla versione che installa; le correzioni proposte qui non sono ancora nella specifica.

## Riepilogo

| # | Punto | Riga | Esito | Per la specifica |
|---|---|---|---|---|
| 1 | Richiesta di informazioni che diventa contestazione | 05, 50 | Nessun nuovo `charge.dispute.created`: la stessa Dispute passa a `needs_response` con `charge.dispute.updated`. Vale il ripiego, con un elenco chiuso di stati | da correggere |
| 2 | Data di chiusura di una contestazione vinta | 05, 50 | `status_transitions` non esiste: vale il `created` dell'evento `charge.dispute.closed`. Resta incerta la vittoria tardiva | da correggere |
| 3 | Fattura di un PaymentIntent o di una charge | 05, 80 | Regge: `invoice` non c'è più su PaymentIntent e Charge, si passa da `invoicePayments.list` | nota |
| 4 | Coda `singleton` di `billing.sync` con `singletonKey` | 05, 120 | Regge su 12.38.2 e 12.39.0 per lo stato `active` nel database; per i gestori in esecuzione serve una condizione | nota |
| 5 | Fine del periodo letta dalle voci | 05, 124 | Regge: `current_period_end` sta solo sulle voci | nota |
| 6 | Stato del pagamento dell'ultima fattura | 05, 124 e 179 | Regge: si passa da `invoice.payments`, con `expand` di al massimo quattro livelli | nota |

## Punti

### 1. Richiesta di informazioni che diventa contestazione <!-- 05:50#1 -->

**Domanda** (05, riga 50: «[VERIFICA: se una richiesta di informazioni che diventa contestazione vera produce un nuovo `charge.dispute.created` nella versione API fissata; altrimenti abbonare anche `charge.dispute.updated` e trattare il passaggio a uno stato non `warning_*` come una creazione]»). Una richiesta di informazioni è una Dispute con `status` `warning_needs_response` o `warning_under_review`. Quando diventa una contestazione vera, Stripe invia un nuovo `charge.dispute.created` oppure solo un `charge.dispute.updated`? Nel secondo caso bisogna abbonare anche `charge.dispute.updated` e trattare il passaggio, in `billing.sync`, come la creazione di una contestazione (BIL-018: `failed_at`, `dispute_id`, avviso ad `ADMIN_ALERT_EMAIL`).

**Esito.** Nessun nuovo `charge.dispute.created`. Resta la stessa Dispute, con lo stesso id e lo stesso `created`, che è la data della richiesta. Il suo `status` passa da `warning_needs_response` o `warning_under_review` a `needs_response`. Stripe invia:

- `charge.dispute.updated`, con lo stato di prima in `data.previous_attributes.status` (campo presente solo negli eventi `*.updated`);
- `charge.dispute.funds_withdrawn`, quando preleva i fondi.

Lo scrive in modo esplicito la pagina Stripe «Testing use cases», riga «Inquiry lost»; le altre fonti sono coerenti. Vale quindi il ripiego scritto nella [VERIFICA], con due precisazioni:

- *«Stato non `warning_*`» è troppo largo.* Comprende anche `prevented`, che esiste dalla `2025-08-27.basil` e compare solo con la prevenzione delle contestazioni attivata. Indica una contestazione bloccata, o risolta con un rimborso, prima di diventare uno storno. Non riceve mai `charge.dispute.closed`, che arriva solo con `lost`, `warning_closed` e `won`: resterebbe aperta per sempre in `open_disputes`. Serve un elenco chiuso di stati di contestazione vera: `needs_response`, `under_review`, `appeal_needs_response`, `appeal_under_review`, `won`, `lost`.
- *Creazione da escalation.* `failed_at` è il `created` dell'evento, non `dispute.created`, che è la data della richiesta. Lo stato si legge dall'istantanea dell'evento riletto (`data.object.status`, `data.previous_attributes.status`), non dalla Dispute riletta per id, che dà lo stato attuale.

Altre cose lette:

- Stati della Dispute nell'SDK 23.2.0. Richiesta: `warning_needs_response`, `warning_under_review`, `warning_closed`. Contestazione: `needs_response`, `under_review`, `won`, `lost`. Solo con gli appelli attivati: `appeal_needs_response`, `appeal_under_review`. Infine `prevented`.
- Il progetto accetta carta e addebito SEPA (05, riga 162). Le richieste riguardano solo le carte, soprattutto American Express e Discover: Visa e Mastercard non le usano più.
- *Caso non documentato.* Una richiesta Discover senza risposta può diventare una contestazione non contestabile, che Stripe chiude subito `lost`. Non è scritto se in quel caso arrivi `charge.dispute.updated` oppure solo `charge.dispute.closed`.
- Con un'altra versione API arrivano gli stessi eventi: la versione decide solo la forma di `data.object` e di `previous_attributes`. Cambiano gli stati nei tipi. Gli stati `appeal_*` ci sono solo dalla `2026-10-28.endive`, ma la pagina sugli appelli ammette `evidence.appeal` con qualunque versione GA: con gli appelli attivi potrebbero comparire anche prima. `prevented` esiste dalla `2025-08-27.basil` (nei tipi dalla 19.0.0), `warning_closed` dalla `2015-02-10`.

**Prove.**

- https://docs.stripe.com/testing-use-cases (letta in .md e in HTML), tabella dei casi di prova. Riga «Charge inquiry opened»: «no funds are withdrawn unless we elevate an inquiry to a dispute […] Stripe fires a `charge.dispute.created` event» (esempio in `warning_needs_response`). Riga «Inquiry won»: «Stripe updates the existing `Dispute` object, and sends a `charge.dispute.closed` event» (`warning_closed`). Riga «Inquiry lost»: «When you lose an inquiry, it escalates to a dispute. When it escalates to a dispute, its status changes with a `charge.dispute.updated` event, and funds are withdrawn in a `charge.dispute.funds_withdrawn` event» (esempio in `needs_response`).
- https://docs.stripe.com/api/disputes/object, `status`: «warning_closed: An inquiry closed without becoming a formal dispute»; «prevented: A dispute that was prevented from becoming a formal chargeback»; «needs_response: A dispute that requires a response».
- https://docs.stripe.com/testing, «Disputes and early fraud warnings» ed «Evidence»: carta «Inquiry | 4000000000001976» e `pm_card_createDisputeInquiry`; «If you respond using the API, pass the value from the table as uncategorized_text»; «`escalate_inquiry_evidence` | Escalates the inquiry to a chargeback. This transitions the inquiry to a full dispute and debits your account for the amount of the dispute and related fees».
- https://docs.stripe.com/disputes/how-disputes-work: «American Express and Discover use inquiries most often, while Mastercard and Visa no longer use them»; «`warning_closed`: The inquiry has been open for 120 days without escalation to a chargeback»; «Stripe closes these disputes as lost when it notifies you […] Inquiries for Discover cards can turn into unchallengeable disputes if you don't submit evidence for the inquiry».
- https://docs.stripe.com/disputes/responding, «Inquiries»: «If an inquiry escalates to a chargeback, you must submit a new response to the dispute».
- https://docs.stripe.com/payments/klarna/disputes: «Use the charge.dispute.funds_withdrawn event to track when an inquiry dispute escalates to a chargeback dispute»; «The Status parameter indicates the dispute type».
- https://docs.stripe.com/disputes/arbitration: «When you enable appeals, Dispute objects can have appeal-specific status values»; «Continue listening for charge.dispute.updated events to track lifecycle changes. When the dispute reaches a terminal won or lost status, Stripe sends a charge.dispute.closed event»; «You can provide the evidence.appeal parameter when making a request using any GA API version».
- https://docs.stripe.com/disputes/withdrawing: «They can't withdraw an early fraud warning or an inquiry, which don't have any financial impact».
- https://docs.stripe.com/api/events/types: `charge.dispute.closed` «Occurs when a dispute is closed and the dispute status changes to `lost`, `warning_closed`, or `won`»; `charge.dispute.updated` «Occurs when the dispute is updated (usually with evidence)»; `charge.dispute.funds_withdrawn` «Occurs when funds are removed from your account due to a dispute».
- https://docs.stripe.com/changelog/basil/2025-08-27/add-preventions-to-dispute («Adds a new `prevented` status»); https://docs.stripe.com/changelog/endive/2026-10-28/evidence-submission-appeal-dispute-decisions («adds the appeal_needs_response and appeal_under_review enum values»; «Listen for charge.dispute.updated events to track appeal status changes»); https://docs.stripe.com/disputes/prevention-preview.
- `stripe@23.2.0:cjs/apiVersion.js:5`: `ApiVersion = '2026-11-18.endive'`.
- `stripe@23.2.0:cjs/resources/Disputes.d.ts:54` (`created`), `:95-97` (`status`), `:250` (`type Status` con `appeal_needs_response`, `appeal_under_review`, `lost`, `needs_response`, `prevented`, `under_review`, `warning_closed`, `warning_needs_response`, `warning_under_review`, `won`), `:462` (`CaseType`: `block`, `chargeback`, `compliance`, `inquiry`, `resolution`). Nella 23.2.0 la cartella `types/` non c'è.
- `stripe@23.2.0:cjs/resources/Events.d.ts:64` (`previous_attributes`: «only included in events of type `*.updated`»), `:542`, `:555` e `:581` (descrizioni di `closed`, `created` e `funds_withdrawn`), `:594-603` (`ChargeDisputeUpdatedEvent`, con `previous_attributes?: Partial<Dispute>`).
- `stripe@23.2.0:cjs/resources/WebhookEndpoints.d.ts:125` e `:161`: `EnabledEvent` comprende `charge.dispute.updated` e `charge.dispute.funds_withdrawn`.
- `stripe@23.2.0:CHANGELOG.md:95` (23.1.0, API `2026-10-28.endive`: nuovi valori `appeal_needs_response` e `appeal_under_review`) e `:1056` (19.0.0, API `2025-09-30.clover`: nuovo valore `prevented`).
- Sorgente su GitHub al tag `v23.2.0`, riletto dal verificatore: `stripe@23.2.0:src/resources/Disputes.ts:370-381` (`Status`) e `:672-679` (`Card.CaseType`); `src/resources/Events.ts:95-98` (`previous_attributes`).
- Specifica: 05 riga 162 («Metodi di pagamento: carta e addebito SEPA»); 02 riga 153 (`open_disputes` conta oggi solo gli eventi `charge.dispute.created`).

**Verifica indipendente.** Incerto, e risolto così. Il verificatore ha trovato vere tutte le citazioni e giusto l'elenco degli stati. Ha giudicato non provata la conclusione centrale: nessuna delle pagine citate dalla prima risposta diceva che all'escalation arriva `charge.dispute.updated`, né che non arriva un nuovo `charge.dispute.created`. Proponeva una prova nella sandbox Stripe. La risoluzione ha trovato la fonte primaria che mancava: la riga «Inquiry lost» di docs.stripe.com/testing-use-cases, letta in .md e in HTML. Ha riletto le altre fonti (citazioni vere) e ha dato esito risolto. Ha accolto dal verificatore la nota sugli appelli con versioni API più vecchie, e ha aggiunto la lettura dello stato dall'istantanea dell'evento e il caso Discover → `lost`. Una frase che il verificatore attribuiva alla pagina sulle contestazioni di Connect («Stripe doesn't withdraw funds for inquiries») non è stata ritrovata lì; lo stesso concetto lo scrivono testing-use-cases e withdrawing. La prova nella sandbox resta una conferma facoltativa. La vittoria tardiva `lost` → `won`, sollevata dal verificatore, è nel punto 2.

**Per la specifica.** Da correggere: BIL-018 e i punti collegati, in 05, 02 e 07 (le righe sono in «Resta da fare»). Testo proposto, come nota d'esito sotto BIL-018 e come correzione dei punti collegati:

> Esito [VERIFICA] (stripe 23.2.0, API `2026-11-18.endive`; documentazione Stripe letta il 24/11/2026). Una richiesta di informazioni che diventa contestazione vera **non** produce un nuovo `charge.dispute.created`. È la stessa Dispute, con lo stesso id e lo stesso `created` (la data della richiesta), che passa da `warning_*` a `needs_response`. Stripe invia:
> - `charge.dispute.updated`, con lo stato di prima in `data.previous_attributes.status`;
> - `charge.dispute.funds_withdrawn`, quando preleva i fondi.
>
> Fonte: docs.stripe.com/testing-use-cases, riga «Inquiry lost»: «its status changes with a `charge.dispute.updated` event, and funds are withdrawn in a `charge.dispute.funds_withdrawn` event». Vale quindi il ripiego.
>
> Correzione di BIL-018 e dei punti collegati:
> - «Eventi da abbonare» (§Endpoint): si aggiunge `charge.dispute.updated`. La procedura di registrazione dell'endpoint di BIL-T02 usa questo elenco. «Eventi senza cliente» e il controllo `customer_mismatch` coprono già `charge.dispute.*`.
> - È **creazione di una contestazione vera**:
>   - (a) un `charge.dispute.created` il cui `data.object.status`, nell'evento riletto con `stripe.events.retrieve`, è di contestazione vera;
>   - (b) un `charge.dispute.updated` con `data.previous_attributes.status` che comincia con `warning_` e `data.object.status` di contestazione vera;
>   - lo stato si legge dall'istantanea dell'evento, non dalla Dispute riletta per id, che dà lo stato attuale. Altrimenti un `charge.dispute.created` di una richiesta, elaborato dopo l'escalation, sembrerebbe una contestazione vera con la data della richiesta.
> - Ogni altro `charge.dispute.updated` (prove, passaggio a `under_review`, appelli, richieste ancora aperte) si chiude elaborato senza `failed_at`, `paid_at`, `dispute_id` né avviso.
> - Stati di contestazione vera, con un elenco chiuso al posto di «non `warning_*`»:
>   - `needs_response`, `under_review`;
>   - `appeal_needs_response`, `appeal_under_review`: solo con gli appelli attivati nelle impostazioni delle contestazioni;
>   - `won`, `lost`: Stripe chiude `lost` appena aperte le contestazioni non contestabili.
> - Non contano:
>   - `warning_needs_response`, `warning_under_review`, `warning_closed`;
>   - `prevented`: contestazione bloccata o risolta con un rimborso dalla prevenzione delle contestazioni, solo se attivata. Non riceve mai `charge.dispute.closed`, quindi resterebbe aperta per sempre in `open_disputes`.
> - Per ogni creazione:
>   - `failed_at` = `created` dell'evento. Per (a) coincide in pratica con `dispute.created`. Per (b) `dispute.created` è la data della richiesta, che può precedere un pagamento riuscito successivo e nascondere la contestazione a BIL-014;
>   - `dispute_id` = id della Dispute;
>   - l'avviso ad `ADMIN_ALERT_EMAIL` parte una sola volta per `dispute_id`.
> - Da allineare:
>   - §Tabelle: `stripe_events.dispute_id` anche per (b);
>   - passo 0 di `billing.sync`: `failed_at` e `dispute_id` anche per (b);
>   - passo 6: l'avviso si accoda per ogni creazione, non per ogni `charge.dispute.created`;
>   - `open_disputes` di `admin_shop_summary` (area 02) e ADM-006 (area 07): `dispute_id` distinti degli eventi `charge.dispute.created` o `charge.dispute.updated` con `dispute_id` non nullo, senza un `charge.dispute.closed` con lo stesso `dispute_id`.
> - Test di BIL-018 (BIL-T05) e di ADM-006 (ADM-T03):
>   - richiesta con `charge.dispute.created` in `warning_needs_response`, poi `charge.dispute.updated` con `previous_attributes.status = 'warning_needs_response'` e stato `needs_response` → `payment_failed`, `failed_at` = `created` del secondo evento, un solo avviso, `open_disputes` = 1;
>   - `charge.dispute.updated` da `needs_response` a `under_review` → nessun dato;
>   - Dispute `prevented` → nessun cambio di stato, `open_disputes` = 0.
>
> Caso non documentato, da decidere nel piano di BIL-T05. Una richiesta Discover senza risposta può diventare una contestazione non contestabile, chiusa subito `lost`, e non è scritto se arrivi `charge.dispute.updated`. Due difese possibili:
> - un `charge.dispute.closed` con `lost` per un `dispute_id` senza creazione registrata vale anche come creazione (`failed_at` = `created` dell'evento, avviso);
> - oppure si abbona `charge.dispute.funds_withdrawn`, che Stripe indica anche per l'escalation, e lo si tratta come creazione solo se il `dispute_id` non ne ha già una (con ogni probabilità arriva anche per le contestazioni dirette).
>
> Con un'altra versione API gli eventi sono gli stessi. Prima di `2026-10-28.endive` gli stati `appeal_*` non sono nei tipi dell'SDK.

**Resta da fare nel compito.** Nel piano di BIL-T05:

- riportare la correzione nella specifica. In 05: BIL-018 (riga 50) e la sua accettazione (riga 52), §Tabelle (riga 80), «Eventi da abbonare» (riga 113), passo 0 (riga 122), passo 6 (riga 128), test di BIL-T05 (riga 179). In 02: `open_disputes` (riga 153). In 07: ADM-006 (righe 21 e 58), per ADM-T03;
- scegliere la difesa per il caso non documentato (richiesta Discover che diventa `lost`): `charge.dispute.closed` `lost` senza creazione registrata, oppure `charge.dispute.funds_withdrawn` deduplicato per `dispute_id`;
- la voce «Eventi da abbonare» (riga 113) va corretta prima, nel piano di BIL-T02. BIL-T02 viene prima di BIL-T05 nella corsia di joo e scrive, nella sua sezione di `infra/README.md`, la procedura di registrazione degli endpoint con l'elenco completo degli eventi: così le sandbox dei server si registrano subito con `charge.dispute.updated`. Il rimando per quel piano è in `docs/verifiche-anticipate/bil-t02.md`. Se invece la correzione entrasse solo con BIL-T05, l'utente dovrebbe aggiungere l'evento agli endpoint già registrati (sandbox dei server, poi produzione), e la sezione di BIL-T02 in `infra/README.md`, che non è fra le eccezioni pianificate di BIL-T05 («Proprietà dei file» di `docs/due-postazioni.md`), andrebbe ritoccata solo d'accordo con l'utente.

Facoltativo, quando ci sono le chiavi di test, una prova nella sandbox Stripe:

1. creare una richiesta con la carta 4000000000001976 oppure con `pm_card_createDisputeInquiry`;
2. chiamare `stripe.disputes.update(id, { evidence: { uncategorized_text: 'escalate_inquiry_evidence' } })`;
3. leggere gli eventi con `stripe.events.list({ type: 'charge.dispute.*' })`.

Annotare se l'id della Dispute resta lo stesso, quali eventi arrivano, `previous_attributes.status` e `payment_method_details.card.case_type`.

### 2. Data di chiusura di una contestazione vinta <!-- 05:50#2 -->

**Domanda** (05, riga 50: «alla data di chiusura della contestazione (da `dispute.status_transitions` o, in mancanza, `created` dell'evento [VERIFICA: campo nella versione API fissata])»). Da quale campo si ricava la data di chiusura di una contestazione chiusa `won`, da usare come `paid_at` dell'evento `charge.dispute.closed` (BIL-018)? La Dispute ha `status_transitions` o un altro campo con quella data, oppure si usa il `created` dell'evento?

**Esito.** La Dispute non ha `status_transitions`, né `closed_at`, né un altro campo con la data di chiusura. In stripe 23.2.0 i suoi campi sono `id`, `object`, `amount`, `balance_transactions`, `charge`, `created`, `currency`, `enhanced_eligibility_types`, `evidence`, `evidence_details`, `intended_submission_method`, `is_charge_refundable`, `livemode`, `metadata`, `network_reason_code`, `payment_intent`, `payment_method_details`, `reason`, `status`. È così anche nel riferimento API attuale e nei tipi di 17.7.0, 20.4.0 e 22.6.0: nessuna versione recente ha avuto il campo.

Vale il ripiego della specifica:

- la data di chiusura di una contestazione `won` è il `created` dell'evento `charge.dispute.closed` riletto. L'evento nasce al cambio di stato: Stripe lo invia quando l'emittente della carta comunica la decisione;
- `dispute.created` è la data di apertura e non va usata;
- un'alternativa non necessaria: il `created` della transazione di saldo di reintegro (importo positivo) in `dispute.balance_transactions`.

Una versione API diversa non cambia l'esito.

*Resta incerta la vittoria tardiva.* Una contestazione chiusa `lost` può diventare `won` più tardi. Nessuna fonte dice quale evento arrivi in quel caso, e quindi da quale `created` leggere la data (vedi «Resta da fare»).

**Prove.**

- `stripe@23.2.0:cjs/resources/Disputes.d.ts:30-98`: interfaccia Dispute, ultimo campo `status` alla riga 97; nessun `status_transitions` né `closed_at`.
- https://docs.stripe.com/api/disputes/object: elenco degli attributi; `status_transitions` e `closed_at` con 0 occorrenze.
- `stripe@17.7.0:types/Disputes.d.ts`, `stripe@20.4.0:types/Disputes.d.ts`, `stripe@22.6.0:cjs/resources/Disputes.d.ts`: nessuna occorrenza dei due nomi.
- `stripe@23.2.0:cjs/resources/Events.d.ts:36-38` (`created`: «Time at which the object was created. Measured in seconds since the Unix epoch») e `:541-546` (`ChargeDisputeClosedEvent`: «Occurs when a dispute is closed and the dispute status changes to `lost`, `warning_closed`, or `won`»).
- https://docs.stripe.com/disputes/responding, «Check the dispute status»: «When the card issuer informs Stripe of its decision, Stripe notifies you by email, sends a `charge.dispute.closed` event, and updates the status in the Dashboard and the `Dispute` object».
- Sorgente su GitHub, riletto dal verificatore: `stripe@23.2.0:src/resources/Disputes.ts:84-167` (stessi campi; `balance_transactions`: «List of balance transactions that show funds withdrawn and reinstated to your Stripe account as a result of this dispute»); `src/resources/Events.ts:61-64` e `:1216-1219`; ricerca di `status_transitions` e `closed_at` con 0 occorrenze ai tag `v23.2.0`, `v22.6.0`, `v17.7.0` e `v20.4.0`.
- Vittoria tardiva: https://docs.stripe.com/disputes/how-disputes-work, «Late-win disputes» («the status can change from lost to won»); `stripe@23.2.0:src/resources/Events.ts:1248` (`charge.dispute.funds_reinstated`: «Occurs when funds are reinstated to your account after a dispute is closed»).

**Verifica indipendente.** Confermato, per una strada diversa: sorgente su GitHub ai tag `v23.2.0` e `v22.6.0` (`src/resources/Disputes.ts`) e `v17.7.0` e `v20.4.0` (`types/Disputes.d.ts`), più il riferimento API attuale. `network_reason_code` compare solo nei tipi, come campo facoltativo. Il verificatore giudica la correzione giusta e utile: il testo attuale nomina come fonte principale un campo che non esiste. L'alternativa con `balance_transactions` è corretta ma non serve. Resta aperto solo il caso della vittoria tardiva `lost` → `won`.

**Per la specifica.** Da correggere, in BIL-018 (riga 50). Sostituire «alla data di chiusura della contestazione (da `dispute.status_transitions` o, in mancanza, `created` dell'evento [VERIFICA: campo nella versione API fissata])» con:

> alla data di chiusura della contestazione, cioè il `created` dell'evento `charge.dispute.closed` riletto con `stripe.events.retrieve` (lo stesso valore di `created_at_stripe`)

Poi aggiungere la nota d'esito:

> Esito [VERIFICA] (stripe 23.2.0, API `2026-11-18.endive`): la Dispute non ha `status_transitions` né un altro campo con la data di chiusura. I suoi campi sono `id`, `amount`, `balance_transactions`, `charge`, `created`, `currency`, `enhanced_eligibility_types`, `evidence`, `evidence_details`, `intended_submission_method`, `is_charge_refundable`, `livemode`, `metadata`, `network_reason_code`, `payment_intent`, `payment_method_details`, `reason`, `status`. È così anche nei tipi delle versioni 17.7.0, 20.4.0 e 22.6.0 dell'SDK. `dispute.created` è la data di apertura e non si usa. Alternativa non necessaria: il `created` della transazione di saldo di reintegro (importo positivo) in `dispute.balance_transactions`.

**Resta da fare nel compito.** Nel piano di BIL-T05:

- correggere la specifica come sopra;
- scrivere il test di BIL-018 con `paid_at` uguale al `created` dell'evento `charge.dispute.closed` (`won`);
- decidere la vittoria tardiva `lost` → `won`, che resta incerta. Esiste (how-disputes-work, «Late-win disputes»), ma nessuna fonte dice se arrivi `charge.dispute.updated`, un nuovo `charge.dispute.closed` oppure `charge.dispute.funds_reinstated`. Riconoscerla da `previous_attributes.status = 'lost'` (possibile solo se si abbona `charge.dispute.updated`, punto 1) è un'ipotesi, e la pagina dei dati di prova di Stripe non ha un valore per simularla. Le strade indicate dal verificatore: gestirla su più eventi, oppure lasciarla a mano con un avviso.

### 3. Fattura di un PaymentIntent o di una charge <!-- 05:80#1 -->

**Domanda** (05, riga 80: «[VERIFICA: con le versioni API dal 2025 il collegamento tra PaymentIntent e fattura passa da `invoice.payments`: `payment_intent.invoice` non esiste più, e dalla versione `2025-03-31.basil` è stato tolto anche `charge.invoice`, usato per `charge.refunded`; … da verificare sulla versione API fissata nel client]»). Come si ricava la fattura di un PaymentIntent (eventi `payment_intent.*`) e di una charge (eventi `charge.*`, compresi `charge.refunded` e le contestazioni, e `refund.*` tramite `refund.charge`), per scrivere `stripe_events.invoice_id`? Esistono ancora `payment_intent.invoice` e `charge.invoice`, oppure si passa da `stripe.invoicePayments.list({ payment: { type: 'payment_intent', payment_intent } })` e si prende `data[0].invoice`?

**Esito.** Regge. Con `2026-11-18.endive` (stripe 23.2.0) PaymentIntent e Charge non hanno il campo `invoice`: è stato tolto con `2025-03-31.basil`. Anche Invoice ha perso `payment_intent` e `charge`. Il collegamento passa dall'oggetto InvoicePayment.

- `stripe.invoicePayments.list` accetta questi filtri: `payment: { type: 'payment_intent' | 'payment_record', payment_intent?, payment_record? }`, `invoice`, `status` (`open`, `paid` o `canceled`), `created`.
- Ogni elemento ha `invoice`: un id se non è espanso; nei tipi vale `string | Invoice | DeletedInvoice`.
- La guida Stripe per basil e versioni successive («Handle refund, dispute, and early fraud warning events») dà quattro passi. 1) Il PaymentIntent si prende da `charge.payment_intent` o da `dispute.payment_intent`; se è nullo, si rilegge la charge. 2) Si chiama `invoicePayments.list` con `payment.type=payment_intent`, `payment.payment_intent` e `status=paid`. 3) Un PaymentIntent può essere collegato a più fatture: si scorrono tutte le pagine. 4) Per ogni fattura si controlla `parent.type === 'subscription_details'`.

Dedotto:

- `data[0].invoice` funziona nei flussi della piattaforma, dove c'è un PaymentIntent per ogni fattura di abbonamento. Conviene però seguire la procedura Stripe: tutte le pagine e controllo di `parent`.
- Per `payment_intent.processing` e `payment_intent.payment_failed` il pagamento di fattura è ancora `open`, non `paid`: lì il filtro `status: 'paid'` non va messo.
- Per `refund.*` il Refund ha anche `payment_intent` diretto.
- Una charge senza PaymentIntent (charge diretta legacy) non si può risolvere: il filtro accetta solo `payment_intent` e `payment_record`.

Con un'altra versione: prima di basil (fino a `2025-02-24.acacia`) esistono `charge.invoice` e `payment_intent.invoice` e non esiste InvoicePayment. Da basil a endive questo punto non cambia; si aggiungono solo `payment_record` nel filtro (`2025-10-29.clover`) e il filtro `created` (`2025-11-17.clover`).

**Prove.**

- `stripe@23.2.0:CHANGELOG.md:1280` (18.0.0, API `2025-03-31.basil`): «Remove support for `invoice` on `Charge` and `PaymentIntent`».
- `stripe@23.2.0:cjs/resources/Charges.d.ts:45-231` (interfaccia Charge, senza `invoice`) e `:153-155` («ID of the PaymentIntent associated with this charge, if one exists»: `payment_intent: string | PaymentIntent | null`); `stripe@23.2.0:cjs/resources/PaymentIntents.d.ts:148-346` (interfaccia PaymentIntent, senza `invoice`).
- `stripe@23.2.0:cjs/resources/InvoicePayments.d.ts:44-46` («The invoice that was paid»: `invoice: string | Invoice | DeletedInvoice`) e `:124-140` (`Payment` con `payment_intent?`, `payment_record?` e `type`; `Status` `canceled`, `open`, `paid`; `Type` `payment_intent`, `payment_record`).
- `stripe@23.2.0:cjs/resources/Refunds.d.ts:113`: `payment_intent` del Refund.
- https://docs.stripe.com/billing/subscriptions/webhooks, «Handle refund, dispute, and early fraud warning events» → «API version 2025-03-31.basil or later», passi 1-4: «Use the List all payments for an invoice endpoint with payment.type set to payment_intent, payment.payment_intent set to the PaymentIntent ID, and status set to paid. […] A PaymentIntent can be associated with multiple invoices, so this endpoint might return more than one InvoicePayment. Paginate through all results while has_more is true»; «verify parent.type is subscription_details»; «If the Charge also has no payment_intent (for example, a legacy direct charge), this procedure doesn't apply».
- https://docs.stripe.com/changelog/basil/2025-03-31/add-support-for-multiple-partial-payments-on-invoices, «Why is this a breaking change?»: «Removed the `payment_intent`, `charge`, `paid`, and `paid_out_of_band` fields from the `Invoice` object. Removed the `invoice` field from the PaymentIntent and Charge objects».
- https://docs.stripe.com/api/invoice-payment/list (esempio con `Stripe-Version: 2026-11-18.endive`), parametro `status`: «open: The payment is incomplete and isn't credited to the invoice. More fine-grained information available on the payment intent. paid: The payment is complete and has been credited to the invoice».
- Sorgente su GitHub, riletto dal verificatore: `stripe@23.2.0:src/apiVersion.ts` (`ApiVersion = '2026-11-18.endive'`); `src/resources/InvoicePayments.ts:73` (`invoice`), `:99` (`charge?: string | Charge`, tipo `charge`), `:143-191` (parametri della lista); `src/resources/Invoices.ts:1337` (`parent: Invoice.Parent | null`) e `:2356` (`'quote_details' | 'subscription_details'`); `CHANGELOG.md:985-986` (`payment_record`, 19.2.0, `2025-10-29.clover`) e `:937` (`created`, 20.0.0, `2025-11-17.clover`); `stripe@18.0.0:types/InvoicePaymentsResource.d.ts` (solo `expand`, `invoice`, `payment` con `type: 'payment_intent'`, `status`).

**Verifica indipendente.** Confermato. Il verificatore ha riletto su fonti diverse: il sorgente TypeScript al tag `v23.2.0` su GitHub e le pagine .md di docs.stripe.com; poi ha riscontrato le righe citate nel pacchetto npm 23.2.0, che corrispondono. Tutto ciò che la risposta dà come letto è vero, compresi i quattro passi della guida e la storia dei filtri. Le deduzioni sono coerenti con le definizioni di `status` nel riferimento API. Precisazioni non bloccanti:

- l'oggetto InvoicePayment conosce anche `payment.type = 'charge'` (charge senza PaymentIntent), ma il filtro della lista no: la conclusione non cambia;
- il passo 4 della guida richiede la fattura, riletta oppure con `expand: ['data.invoice']`, per controllare `parent.type`: anche questo va nel client finto dei test.

Ha segnalato una voce mancante fra le cose da fare: riportare lo stesso esito alla riga 101 (BIL-T11), che ripete lo stesso [VERIFICA].

**Per la specifica.** Nota d'esito nel [VERIFICA] di §Tabelle (riga 80). L'ipotesi della specifica regge; il testo la precisa:

> Esito [VERIFICA] (stripe 23.2.0, API `2026-11-18.endive`, controllato il 24/11/2026): i campi `payment_intent.invoice` e `charge.invoice` non esistono. Sono stati tolti con `2025-03-31.basil` e mancano dai tipi PaymentIntent e Charge.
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

**Resta da fare nel compito.** Nel piano di BIL-T05 (e di BIL-T11 per i rimborsi):

- riportare l'esito nella specifica, anche alla riga 101 (BIL-T11), che ripete lo stesso [VERIFICA] (voce aggiunta dal verificatore);
- ricontrollare i tipi sulla versione di `stripe` che il piano installerà, se diversa da 23.2.0;
- decidere come trattare un PaymentIntent collegato a più fatture: il testo proposto dice di registrare un errore, ma la scelta resta al piano.

Nei test serve un client Stripe finto che risponda a `invoicePayments.list` e che dia la fattura (riletta o con `expand: ['data.invoice']`) per il controllo di `parent.type`.

### 4. Coda `singleton` di `billing.sync` con `singletonKey` <!-- 05:120c1 -->

**Domanda** (05, riga 120: «al massimo un lavoro attivo per cliente, gli altri restano in coda e nessun invio viene scartato (verificato in pg-boss 12.38: `singleton` limita i lavori attivi per `singletonKey` senza scartare gli invii)». È un'affermazione scritta per una versione, senza segno [VERIFICA]). Una coda con politica `singleton`, con lavori inviati con `singletonKey = customerId`, tiene al massimo un lavoro `billing.sync` attivo per cliente e lascia in coda gli invii successivi senza scartarli? La riga parla di 12.38; `package.json` fissa 12.38.2. BIL-006, che prova la politica di `billing.sync`, si chiude in BIL-T05.

**Esito.** Sì, su 12.38.2 (installata) e su 12.39.0.

- *Indice.* Per la politica `singleton` l'unico indice unico è `job_i2` su `(name, COALESCE(singleton_key, ''))` con `state = 'active' AND policy = 'singleton'`: al massimo un lavoro attivo per coda e chiave, cioè per cliente.
- *Invio.* `send()` inserisce in `created` (predefinito della colonna) con `ON CONFLICT DO NOTHING`. Con la sola `singletonKey` nessun indice unico lo rifiuta: `job_i1`, `job_i3`, `job_i6` e `job_i8` valgono per altre politiche; `job_i4` solo con `singleton_on` (`singletonSeconds`); `job_i13` solo per le righe inserite da `upsert()`. `send()` restituisce `null` solo in due casi: un id già presente nella stessa coda (chiave primaria `(name, id)`), oppure un conflitto su `job_i4` (`singletonSeconds`, `sendThrottled`, `sendDebounced`; quest'ultimo prima riprova sullo slot successivo).
- *`upsert()`.* Non restituisce `null`. Con `singletonKey` prima modifica il lavoro più recente non ancora attivo con la stessa chiave, e ne inserisce uno nuovo solo se non lo trova. Quindi fonde gli invii invece di aggiungerli: per esempio sovrascriverebbe i dati `{ customerId, force: true }` accodati da `billing.sweep` (05, riga 151). Va evitato per questo.
- *`singletonKey`.* Non è un'opzione della coda (`Queue` e `QueueOptions` non la hanno): si passa a ogni `send()`.
- *Prelievo.* `fetchNextJob` salta le chiavi che hanno già un lavoro `active`, con un `NOT EXISTS` letto dal vivo (così dalla 12.37.1). Con `batchSize` maggiore di 1 prende al massimo un lavoro per chiave. Se due prelievi concorrenti scelgono la stessa chiave, `job_i2` ne fa fallire uno con `23505`, che vale come prelievo vuoto: il lavoro resta in coda.
- La documentazione e i test del repository lo confermano. I test non sono nel pacchetto npm, che contiene solo `LICENSE`, `README.md`, `dist` e `package.json`.

Condizioni, dedotte dal codice:

- *La garanzia riguarda lo stato `active` nel database, non i gestori in esecuzione.* Un gestore che supera `expireInSeconds` (predefinito 900 s) vede il lavoro fallito (va in retry) e `job.signal` interrotto, ma se ignora il segnale continua a girare. Il suo worker non preleva altro finché quel gestore non torna; un altro worker sì, se c'è `localConcurrency` maggiore di 1 o un secondo processo. Con i predefiniti di `work()` (`batchSize` 1, `localConcurrency` 1) e un solo processo worker la sovrapposizione non avviene.
- *Worker ucciso.* Il lavoro resta `active` fino alla scadenza (`started_on + expire_seconds`). La scadenza la rileva solo il passaggio di monitoraggio di un'istanza con `supervise: true`: nel progetto è solo il worker, perché l'app ha `supervise: false`. Se il worker è già ripartito, la chiave si libera fino a 15 minuti dopo il prelievo, più un passaggio; se riparte più tardi, al primo passaggio dopo il riavvio. Nel frattempo gli invii per quel cliente restano in coda, senza essere scartati.
- *Arresto ordinato.* Il progetto usa `stop({ graceful: true, timeout: 8000 })`: aspetta i gestori fino a 8 s, poi `failWip()` fallisce i lavori ancora attivi e libera la chiave. Se `docker stop` uccide prima il processo, vale il caso del worker ucciso.
- Senza `singletonKey` tutti i lavori condividono la chiave vuota.
- Un lavoro rimasto in coda senza mai partire lo cancella la manutenzione dopo `retentionSeconds` (predefinito 14 giorni, `keep_until`).

Fra 12.38.2 e 12.39.0 restano invariati `job_i2`, la sonda del prelievo, `job_i13`, `send()` e `upsert()`; `dist/boss.js` è identico. Cambiano due cose: con `batchSize` maggiore di 1 il lavoro di ogni chiave si sceglie per priorità e data di creazione (prima in ordine non definito, #1005); `insertJobs` inserisce in ordine di `singletonKey`, contro gli stalli (#1015), cosa che non riguarda `singleton` senza `singletonSeconds`.

**Prove.**

- `pg-boss@12.38.2:dist/plans.js:1241-1243` (`createIndexJobPolicySingleton`): `CREATE UNIQUE INDEX job_i2 ON ${schema}.job (name, COALESCE(singleton_key, '')) WHERE state = '${JOB_STATES.active}' AND policy = '${QUEUE_POLICIES.singleton}'`.
- `pg-boss@12.38.2:dist/plans.js:853` (`state … not null default 'created'`), `:2812-2913` (`insertJobs`, con `ON CONFLICT DO NOTHING`), `:1228` (chiave primaria `(name, id)`), `:1248` (`job_i4 … WHERE state <> 'cancelled' AND singleton_on IS NOT NULL`), `:1317-1324` (`job_i13`: «upsert_by_key is set only on those inserts, so send() keeps its own policy's rules»).
- `pg-boss@12.38.2:dist/manager.js:1516-1554` (`#createJob`, usato da `send()`: l'id se l'inserimento dà una riga, altrimenti `null`), `:1525` (`send()` chiama `insertJobs` senza `upsertByKey`), `:1602-1633` e `:1616` (`#upsert`: prima `updateJob`, poi `insertJobs` con `upsertByKey`); `dist/plans.js:3848-3878` (`updateJob`: il lavoro più recente con `job.state < 'active'`, `LIMIT 1`).
- `pg-boss@12.38.2:dist/types.d.ts:693-699` (`JobOptions` con `singletonKey`, `singletonSeconds`, `singletonNextSlot`), `:625` e `:879` (`QueueOptions` e `Queue`, senza `singletonKey`).
- `pg-boss@12.38.2:dist/plans.js:2466-2478` (`fetchNextJob`: «Skips a key whose active slot is taken […] Read live: queue stats can be one monitor interval old or more»), `:2368`, `:2511` e `:2563` (`singleton_rn = 1` con `batchSize` maggiore di 1); `dist/manager.js:1900-1906` («The only fetch error we tolerate is a unique-constraint violation (SQLSTATE 23505) […] treat that as an empty fetch»).
- `pg-boss@12.38.2:dist/manager.js:36-37` («this worker fetches nothing until it returns. Stop the handler on job.signal»), `:776-781` («The timeout only stops the wait for a handler, not the handler»), `:1165` (`batchSize = 1`, `localConcurrency = 1`).
- `pg-boss@12.38.2:dist/boss.js:150-152` e `:403`, `dist/plans.js:2957-2960` (i lavori attivi scaduti li fallisce solo un'istanza con `supervise`); `dist/index.js:272`, `:319` e `:356` (`stop()`: timeout predefinito 30000, poi `failWip()`).
- https://github.com/timgit/pg-boss/blob/12.38.2/docs/api/queues.md riga 40 («Only allows 1 job to be active, unlimited queued. Can be extended with `singletonKey`»), uguale al tag 12.39.0.
- https://github.com/timgit/pg-boss/blob/12.38.2/docs/api/jobs.md righe 312 (`upsert()`: prima `update()`, poi `insert()`), 316 («A `send()` or `insert()` with the same key still adds a job of its own wherever the queue policy allows several queued jobs per key (`standard`, `singleton` and `key_strict_fifo`)») e 371 (i conflitti possibili), uguali al tag 12.39.0.
- https://github.com/timgit/pg-boss/blob/12.38.2/test/queuePolicyTest.ts righe 81-106 (un lavoro con la chiave già attiva non si preleva finché l'altro non è completato) e 262-282 (`send()` con la chiave già attiva restituisce un id).
- Note di rilascio https://github.com/timgit/pg-boss/releases/tag/12.37.1 («`fetch()` now checks whether the key has an active job when it fetches, and no longer reads the cached list») e https://github.com/timgit/pg-boss/releases/tag/12.39.0; differenze fra i pacchetti npm 12.38.2 e 12.39.0 (`dist/plans.js`, `dist/manager.js`, `dist/boss.js`).
- Progetto: `src/server/jobs/queues.ts:20-21` (`billing.sync` `singleton`), `src/server/jobs/boss.ts:11` (app: `supervise: false`) e `:19` (worker: `supervise: true`), `src/worker.ts:22` e `:63` (`stop({ graceful: true, timeout: WORKER_STOP_TIMEOUT_MS })`, 8000). I test di oggi controllano solo la politica alla creazione: `tests/unit/server/jobs/queues.test.ts:70-72`, `tests/integration/app/pgboss-fresh.test.ts:104-106`.

**Verifica indipendente.** Smentito su un dettaglio, e risolto così. Il verificatore ha letto il sorgente TypeScript ai tag 12.38.2 e 12.39.0, i test e la documentazione del repository, le note di rilascio e le differenze fra i pacchetti npm; poi ha ricontrollato le righe citate del pacchetto installato: tutte giuste. Ha confermato la sostanza e la tenuta dell'affermazione. Ha smentito una frase della prima risposta, ripresa nel testo proposto: «`send()` restituisce `null` … con `upsert()` (`job_i13`)». `job_i13` vale solo per le righe inserite da `upsert()`, quindi `send()` non ci va in conflitto; `upsert()` fa prima un aggiornamento e fonde gli invii. La risoluzione ha riletto il pacchetto installato (`dist/manager.js:1525`, `:1554` e `:1616`) e gli ha dato ragione: risposta e testo proposto sono corretti di conseguenza. Ha accolto anche le altre precisazioni: i test citati sono del repository, non del pacchetto npm; un lavoro rimasto attivo lo fa scadere solo un'istanza con `supervise: true`; con l'arresto ordinato la chiave si libera dopo al massimo 8 s, non subito. Le scelte di progetto (`job.signal`, `localConcurrency` 1, un solo processo) sono scritte come condizione della garanzia, da decidere nel piano.

**Per la specifica.** Nota, dopo la frase della riga 120. L'affermazione regge; il testo proposto aggiunge le condizioni:

> Ricontrollato (24/11/2026; pg-boss 12.38.2 installato e 12.39.0; dal codice del pacchetto, dalla documentazione e dai test del repository timgit/pg-boss al tag 12.38.2): confermato.
> - La politica `singleton` crea l'indice unico parziale `job_i2` su `(name, COALESCE(singleton_key, ''))`, solo per `state = 'active'`.
> - `singletonKey` non è un'opzione di `createQueue()`: si passa a ogni `send()`.
> - Gli invii entrano in `created` con `ON CONFLICT DO NOTHING` e `job_i2` non li tocca: `send()` restituisce sempre un id.
> - Il prelievo salta le chiavi che hanno già un lavoro attivo, con un controllo dal vivo (dalla 12.37.1). Un prelievo concorrente che perde su `job_i2` vale come prelievo vuoto, e il lavoro resta in coda.
>
> Condizioni:
> - Gli invii a `billing.sync` (e a `invoicing.sdi`) usano solo `singletonKey`.
> - Mai `singletonSeconds`, `sendThrottled`, `sendDebounced` o un `id` fisso: possono far restituire `null` a `send()`.
> - Mai `upsert()`: con la stessa `singletonKey` modifica il lavoro già in coda invece di aggiungerne uno.
> - Senza `singletonKey` tutti i lavori condividono la chiave vuota.
>
> La garanzia riguarda lo stato `active` nel database, non i gestori in esecuzione:
> - Un gestore che supera `expireInSeconds` (predefinito 900 s) ha il lavoro fallito e `job.signal` interrotto. Se ignora il segnale continua a girare.
> - Il suo worker non preleva altro finché quel gestore non torna. Un altro worker sì (`localConcurrency` > 1, o un secondo processo).
> - «Mai in parallelo» vale quindi anche per i gestori solo a una di due condizioni: il gestore si ferma su `job.signal` e finisce entro `expireInSeconds`, oppure la coda la serve un solo worker in un solo processo (`localConcurrency` 1, il predefinito). La scelta la fa il piano di BIL-T05.
>
> Interruzioni del worker:
> - Un worker ucciso lascia il lavoro attivo fino alla scadenza. La rileva il passaggio di monitoraggio del worker (`supervise: true`) quando torna in esecuzione: fino a 15 minuti dal prelievo più un passaggio. Nel frattempo gli invii per quel cliente restano in coda.
> - L'arresto ordinato (`stop({ graceful: true, timeout: 8000 })`) aspetta il gestore fino a 8 s, poi fallisce il lavoro e libera la chiave.

**Resta da fare nel compito.** Nel piano di BIL-T05:

- aggiungere a BIL-006 una prova di comportamento, da eseguire nella gabbia: due `send('billing.sync', …, { singletonKey: X })` restituiscono entrambi un id; `fetch` ne prende uno solo; il secondo diventa prelevabile solo dopo il completamento del primo. Oggi i test controllano solo la politica alla creazione;
- decidere e scrivere la condizione sui gestori in esecuzione: il gestore rispetta `job.signal` e finisce entro `expireInSeconds`, oppure il worker usa `localConcurrency` 1 in un solo processo;
- allineare a quella condizione 05 riga 151 (`billing.sweep`, «mai in parallelo con un'altra sincronizzazione dello stesso cliente») e la nota (8) di FON-T10 (01, riga 175);
- se il piano installa una versione diversa da 12.38.2, ricontrollare `job_i2`, la sonda di `fetchNextJob` e `#createJob`.

Nel piano di BIL-T11 (BIL-016): la stessa prova di comportamento per `invoicing.sdi`.

### 5. Fine del periodo letta dalle voci <!-- 05:124#1 -->

**Domanda** (05, riga 124: «Le date del periodo si leggono dalle voci (`items.data[].current_period_end`) [VERIFICA: dalle versioni API 2025 non stanno più sull'abbonamento]»). Nella versione API fissata, la fine del periodo corrente (da salvare in `subscriptions.current_period_end`) sta ancora sull'oggetto Subscription oppure solo sulle sue voci?

**Esito.** Regge: la data sta solo sulle voci. In stripe 23.2.0 Subscription non ha `current_period_start` né `current_period_end`. SubscriptionItem li ha come campi obbligatori (`current_period_end: number`, «The end time of this subscription item's current billing period»). Il cambiamento è della `2025-03-31.basil`. Il riferimento API attuale (`2026-11-18.endive`) documenta `current_period_end` solo sulle voci.

Dedotto:

- Con prezzi tutti mensili (piano e moduli) le voci hanno lo stesso periodo. Periodi diversi sono possibili solo con intervalli misti, che esistono solo in modalità `flexible` (predefinita per i nuovi abbonamenti dalla `2025-09-30.clover`).
- Il campo `billed_until` delle voci (dalla `2026-05-27.dahlia`) riguarda solo la prefatturazione (`billing_schedules`), che non si usa.

Con una versione precedente a basil il campo starebbe sull'abbonamento; da basil a endive non cambia.

**Prove.**

- `stripe@23.2.0:CHANGELOG.md:1298` e `:1354` (18.0.0, API `2025-03-31.basil`): «Remove support for `current_period_end` and `current_period_start` on `Subscription`»; «Add support for `current_period_end` and `current_period_start` on `SubscriptionItem`».
- `stripe@23.2.0:cjs/resources/SubscriptionItems.d.ts:51-58`: «The end time of this subscription item's current billing period» (`current_period_end: number`) e «The start time of this subscription item's current billing period» (`current_period_start: number`).
- `stripe@23.2.0:cjs/resources/Subscriptions.d.ts:94-292` (interfaccia Subscription, nessun `current_period_*`) e `:197-204` (`items: ApiList<SubscriptionItem>`; `latest_invoice: string | Invoice | null`).
- https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end: «`current_period_start` and `current_period_end` fields are no longer available on the subscription resource. […] access the subscription item's billing periods directly using items.data.current_period_end and items.data.current_period_start fields».
- https://docs.stripe.com/billing/subscriptions/billing-mode: «It also unlocks new capabilities such as mixed intervals on the same subscription. These improvements are only available in flexible billing mode»; «For API version 2025-09-30.clover and later, the default is flexible».
- Riletti dal verificatore: sorgente su GitHub `stripe@23.2.0:src/resources/Subscriptions.ts:1170-1411` (nessun `current_period_*`) e `src/resources/SubscriptionItems.ts:465-488` (`billed_until?: number`, `current_period_end`, `current_period_start`); `CHANGELOG.md:573` (22.2.0, `2026-05-27.dahlia`: `billed_until` su SubscriptionItem); https://docs.stripe.com/api/subscription_items/object; https://docs.stripe.com/changelog/dahlia/2026-05-27/subscription-item-billed-until-includable («Previously, it was included by default»); https://docs.stripe.com/billing/subscriptions/pause («The current_period_end updates to the time you paused the subscription»).
- Specifica: 05 riga 109 (prezzi `plan_<code>_monthly`).

**Verifica indipendente.** Confermato, sul sorgente TypeScript al tag `v23.2.0` e sul riferimento API attuale. Il listino usa prezzi mensili, quindi la deduzione regge. Precisazioni non bloccanti:

- `billed_until` compare nei tipi dalla 22.2.0 (`2026-05-27.dahlia`), insieme a `billing_schedules`. In quella versione il campo è diventato «includable» (prima era restituito di default) ed è un dato di prefatturazione. La conclusione resta.
- Un esempio della guida «Mixed interval subscriptions» (variante API) mostra ancora `current_period_start` e `current_period_end` al primo livello dell'abbonamento. È un esempio non allineato: fanno fede il riferimento API, il changelog e i tipi.
- Con un abbonamento in pausa Stripe tronca il `current_period_end` delle voci alla data della pausa. Qui non pesa, perché `paused` porta a `suspended`.
- Il predefinito `flexible` vale per gli abbonamenti creati via API; per quelli creati dal Dashboard vale l'impostazione del Dashboard.

**Per la specifica.** Nota, dopo il [VERIFICA] del passo 2 (riga 124):

> Esito [VERIFICA] (stripe 23.2.0, API `2026-11-18.endive`): confermato. L'oggetto Subscription non ha `current_period_start` né `current_period_end`: sono stati tolti con `2025-03-31.basil`. Ogni voce li ha come campi obbligatori (`items.data[].current_period_end`, timestamp in secondi).
>
> `subscriptions.current_period_end` si legge dalla voce di piano, riconosciuta dal prodotto (BIL-001). Le voci con prezzi mensili hanno lo stesso periodo. Periodi diversi fra le voci sono possibili solo con intervalli misti (modalità di fatturazione `flexible`, predefinita dal `2025-09-30.clover`), che il listino non usa.
>
> Il campo `billed_until` delle voci (dalla `2026-05-27.dahlia`) riguarda la prefatturazione (`billing_schedules`), che non si usa.

**Resta da fare nel compito.** Annotare l'esito nella specifica durante il piano di BIL-T05. Ricontrollare i tipi se il piano installa una versione di `stripe` diversa da 23.2.0.

### 6. Stato del pagamento dell'ultima fattura <!-- 05:124#2 05:179#1 -->

**Domanda** (05, riga 124: «legge lo stato del pagamento dell'ultima fattura [VERIFICA: nella versione API fissata il collegamento fattura → PaymentIntent; dalle versioni 2025 il campo `invoice.payment_intent` è sostituito da `invoice.payments`]»; la stessa domanda alla riga 179, nella riga del compito: «lavori `billing.sync` (con [VERIFICA] sul collegamento fattura → pagamento)»). Come si legge lo stato del pagamento dell'ultima fattura di un abbonamento, che serve all'ingresso `processing` e ai fallimenti di `computeBillingState`? Il collegamento fattura → PaymentIntent passa ancora da `invoice.payment_intent` oppure da `invoice.payments`?

**Esito.** Regge: si passa da `invoice.payments`. Con `2026-11-18.endive` (stripe 23.2.0) Invoice non ha `payment_intent`, `charge` né `paid`: tolti con `2025-03-31.basil`.

- Invoice ha `payments?: ApiList<InvoicePayment>`. Il riferimento API lo dà come «includable»: non arriva di default e va chiesto con `expand`. Il changelog di basil indica `expand[]=payments` e, per arrivare al PaymentIntent, `expand[]=payments.data.payment.payment_intent`.
- InvoicePayment ha `status` (`open`, `paid` o `canceled`; `open` vuol dire «The payment is incomplete and isn't credited to the invoice. More fine-grained information available on the payment intent»), `is_default` (il pagamento predefinito, creato da Stripe alla finalizzazione) e `payment.payment_intent`.
- Con i metodi di pagamento a elaborazione lunga l'abbonamento diventa subito `active` e il PaymentIntent può restare `processing` finché il pagamento non riesce.
- Le espansioni hanno al massimo quattro livelli.

Dedotto:

- Serve una seconda chiamata, partendo dall'id `latest_invoice`. Dall'abbonamento, `latest_invoice.payments.data.payment.payment_intent` sarebbe di cinque livelli: non è ammesso.
- Le chiamate possibili: `invoices.retrieve(id, { expand: ['payments.data.payment.payment_intent'] })`, oppure `invoicePayments.list({ invoice: id, expand: ['data.payment.payment_intent'] })`.
- `processing` vale quando c'è un InvoicePayment `open` di tipo `payment_intent` con PaymentIntent `processing`.
- Un tentativo fallito lascia la fattura `open` e il PaymentIntent in `requires_payment_method`, con `last_payment_error`.

Con una versione precedente a basil si sarebbe letto `invoice.payment_intent`; da basil a endive non cambia.

**Prove.**

- `stripe@23.2.0:CHANGELOG.md:1290` (18.0.0, API `2025-03-31.basil`): «Remove support for `application_fee_amount`, `charge`, `paid_out_of_band`, `paid`, `payment_intent`, […] on `Invoice`».
- `stripe@23.2.0:cjs/resources/Invoices.d.ts:351-354` («Payments for this invoice»: `payments?: ApiList<InvoicePayment>`); l'interfaccia Invoice (righe 127-438) non ha `payment_intent`.
- https://docs.stripe.com/api/invoices/object, attributo `payments`: «includable (not returned by default; request it with the expand request parameter)».
- https://docs.stripe.com/changelog/basil/2025-03-31/add-support-for-multiple-partial-payments-on-invoices: «You can inspect invoice.payments when interacting with the Invoice object by expanding the payments property»; «Expand payments.data.payment.payment_intent when retrieving the invoice».
- `stripe@23.2.0:cjs/resources/InvoicePayments.d.ts:47-50` («Stripe automatically creates a default InvoicePayment when the invoice is finalized, and keeps it synchronized with the invoice's `amount_remaining`»: `is_default`) e `:56-59` («The status of the payment, one of `open`, `paid`, or `canceled`»).
- https://docs.stripe.com/billing/subscriptions/overview, «Initial payment succeeded»: «For payment methods with longer processing periods, subscriptions are immediately activated. In these cases, the status of the PaymentIntent might be `processing` for an `active` subscription until the payment succeeds». Nella tabella dei casi, «Fails because of a card error»: PaymentIntent `requires_payment_method`, fattura `open`.
- https://docs.stripe.com/expand, «Expanding multiple levels»: «Expansions have a maximum depth of four levels. Meaning that an `expand` string can contain no more than four properties».
- Sorgente su GitHub, riletto dal verificatore: `stripe@23.2.0:src/resources/Invoices.ts:1065-1450` (niente `payment_intent`, `charge`, `paid`) e `:1341-1344` (`payments`); `src/resources/InvoicePayments.ts:13` («there is an includable payments property containing the first handful of those items»), `:76-78` (`is_default`), `:87-90` (`status`), `:117-127` (`status_transitions` con `canceled_at` e `paid_at`).
- Fonte secondaria, citata dal verificatore: https://github.com/najathakram/routeflow/pull/4150, una pull request pubblica di un altro progetto. Riporta che Stripe, in modalità test, rifiuta `latest_invoice.payments.data.payment.payment_intent` con «You cannot expand more than 4 levels of a property» e accetta `payments.data.payment.payment_intent` su `invoices.retrieve`.

**Verifica indipendente.** Confermato. Il verificatore ha ritrovato nel sorgente e nella documentazione tutto quanto letto, compresi `status_transitions.paid_at`, il limite dei quattro livelli e il caso `processing` con abbonamento `active`. Precisazioni:

- Lo stesso changelog di basil nomina «latest_invoice.payments.data.payment.payment_intent.client_secret» come percorso usato in passato. È un percorso di campi, non un'espansione ammessa.
- `invoice.payments` espanso porta solo «the first handful» dei pagamenti. Per la lista completa serve `invoicePayments.list` con paginazione; per una fattura di abbonamento di norma c'è il solo pagamento predefinito.

Ha segnalato una voce mancante fra le cose da fare: il client Stripe finto dei test deve rifiutare le espansioni oltre quattro livelli. Altrimenti un percorso di cinque livelli passa i test e fallisce contro Stripe: è proprio l'errore della pull request citata.

**Per la specifica.** Nota, dopo il [VERIFICA] del passo 2 (riga 124). Lo stesso esito chiude anche il [VERIFICA] della riga 179, che pone la stessa domanda:

> Esito [VERIFICA] (stripe 23.2.0, API `2026-11-18.endive`): `invoice.payment_intent` non esiste, e nemmeno `invoice.charge` e `invoice.paid` (tolti con `2025-03-31.basil`). Il collegamento è `invoice.payments`, una lista di InvoicePayment che non arriva di default: è un campo «includable» e va chiesto con `expand`.
>
> Al passo 2, partendo dall'id `latest_invoice` dell'abbonamento scelto, si usa una di queste chiamate:
> - `stripe.invoices.retrieve(id, { expand: ['payments.data.payment.payment_intent'] })`, che usa quattro livelli, il massimo consentito;
> - `stripe.invoicePayments.list({ invoice: id, expand: ['data.payment.payment_intent'] })`.
>
> Dall'abbonamento `latest_invoice.payments.data.payment.payment_intent` sarebbe di cinque livelli e Stripe lo rifiuta.
>
> Lettura dello stato:
> - `processing` vale quando la fattura è `open` e ha un pagamento di fattura con `status: 'open'`, `payment.type === 'payment_intent'` e PaymentIntent `status === 'processing'`. È il caso dell'addebito SEPA in corso: l'abbonamento resta `active` finché il pagamento non riesce.
> - Il pagamento predefinito (`is_default: true`) lo crea Stripe alla finalizzazione della fattura.
> - A pagamento riuscito l'InvoicePayment diventa `paid`, con `status_transitions.paid_at`.
> - Un tentativo fallito lascia la fattura `open` e il PaymentIntent in `requires_payment_method`, con `last_payment_error`.

**Resta da fare nel compito.** Nel piano di BIL-T05:

- annotare l'esito alla riga 124 e chiudere con lo stesso esito il [VERIFICA] della riga 179;
- scegliere la chiamata: `invoices.retrieve` con `expand`, oppure `invoicePayments.list`;
- ricontrollare i tipi sulla versione installata;
- far rifiutare al client Stripe finto dei test le espansioni oltre quattro livelli (voce aggiunta dal verificatore).

Facoltativo: una prova nella sandbox Stripe con un addebito SEPA di prova, per vedere il PaymentIntent `processing` e l'InvoicePayment `open`.

## Altre scoperte

- **Pausa automatica dopo un pagamento fallito (05, riga 140).** Dalla `2026-09-30.endive` il Dashboard ha un'opzione che mette in pausa un abbonamento dopo un pagamento fallito (Billing → Revenue recovery → Retries), solo per gli abbonamenti in modalità `flexible`. Dopo la pausa lo stato è `paused`, e la riga 3 della tabella di `computeBillingState` (`sub.status ∈ {unpaid, paused}` → `suspended`) sospende subito il negozio: con l'opzione «after the first payment attempt fails» attiva, un solo rinnovo fallito lo sospenderebbe senza tolleranza. L'opzione va tenuta spenta (procedura del Dashboard di BIL-T02), oppure distinta con `status_details.paused.subscription.type` (`first_payment_failure` o `final_payment_failure`). Confermata dal verificatore. Prove: https://docs.stripe.com/changelog/endive/2026-09-30/pause-on-payment-failure («After the first payment attempt fails on a renewal invoice»; «returns first_payment_failure or final_payment_failure»); https://docs.stripe.com/billing/revenue-recovery/smart-retries/pause-on-payment-failure («Billing > Revenue recovery > Retries»); https://docs.stripe.com/billing/subscriptions/pause («The subscription status changes to paused»).
- **Prevenzione e appelli nel Dashboard (BIL-018).** `prevented` compare solo con la prevenzione delle contestazioni attivata, gli stati `appeal_*` solo con gli appelli attivati. Il percorso di un appello è `under_review` → `appeal_needs_response` → `appeal_under_review` → `won` o `lost`, con `charge.dispute.closed` alla fine. Nella procedura del Dashboard di BIL-T02 conviene lasciare spenti prevenzione e appelli, oppure gestirli in modo esplicito come nel punto 1. Il verificatore ha confermato `prevented`, il percorso degli appelli e la vittoria tardiva (punto 2). Prove: https://docs.stripe.com/disputes/arbitration; https://docs.stripe.com/changelog/basil/2025-08-27/add-preventions-to-dispute; https://docs.stripe.com/disputes/how-disputes-work.
- **Il Refund ha `customer`, la Dispute no (05, righe 80, 113 e 115).** Dalla `2026-07-29.dahlia`, quindi anche in `2026-11-18.endive`, il Refund ha `customer`, `customer_account` e `payment_method`, oltre a `payment_intent`. La specifica dice invece che il Refund non ha `customer`. Con la versione fissata il webhook (`data.object.customer ?? null`) riceverà di norma il cliente anche per `refund.*`; la rilettura della charge resta solo per il caso nullo. La Dispute invece continua a non avere `customer` (elenco dei campi nel punto 2): il percorso di BIL-018 con la rilettura della charge resta valido. Il ramo `refund.*` di «Eventi senza cliente» è di BIL-T11 (05, riga 183); la nota va in BIL-T05 e BIL-T11 e nei test degli eventi senza cliente. Non ricontrollata dal verificatore. Prove: `stripe@23.2.0:cjs/resources/Refunds.d.ts:80-83` (`customer: string | Customer | DeletedCustomer | null;`); https://docs.stripe.com/changelog/dahlia/2026-07-29/adds-customer-and-payment-method-details-to-the-refunds-api.
- **`autoPagingToArray` vuole `{ limit }` (05, riga 122).** In stripe 23.2.0 `autoPagingToArray` senza `{ limit }` (al massimo 10 000) lancia un errore. La riga 122 lo nomina per l'elenco dei rimborsi, che è di BIL-T11: conviene scrivere `autoPagingToArray({ limit: … })` oppure `for await`. Vale anche per ogni lista che BIL-T05 scorresse per intero con quel metodo, come `invoicePayments.list` del punto 3. Non ricontrollata dal verificatore. Prova: `stripe@23.2.0:cjs/autoPagination.js:295-300`.
- **Dove stanno i tipi di `stripe`.** Dalla 22.0.0 la cartella `types/` non c'è più (la 21.0.0 l'aveva ancora): i tipi stanno in `node_modules/stripe/cjs/resources/*.d.ts` e in `esm/resources/`. Serve quando il piano ricontrolla i tipi sulla versione installata. Confermata dal verificatore, sul pacchetto npm e su GitHub.
- **Il resto della riga 120 regge su `pg-boss` 12.38.2.** `createQueue` su una coda esistente non fa nulla (`create_queue` con `ON CONFLICT DO NOTHING`, `pg-boss@12.38.2:dist/plans.js:1074`). `updateQueue` rifiuta il cambio di politica («queue policy cannot be changed after creation», `pg-boss@12.38.2:dist/manager.js:2477-2478`). `getQueue()` restituisce `policy`, `retryLimit` e `retryBackoff`, che usa `ensureQueues`. Confermata dal verificatore.
- **Versione minima di `pg-boss`: 12.37.1.** Il comportamento del punto 4 senza blocchi richiede almeno la 12.37.1. Prima, il prelievo leggeva la lista in cache `singletons_active` e poteva tenere bloccata una chiave fino al passaggio di monitoraggio successivo. Il progetto è fissato a 12.38.2. Confermata dal verificatore. Prova: https://github.com/timgit/pg-boss/releases/tag/12.37.1 («Fix: a `singleton` or `stately` queue could stop fetching while none of its jobs were active»).
- **Se il piano passa a `pg-boss` 12.39.0.** Per il punto 4 l'esito non cambia (vedi il punto). Lo schema sale alla versione 47 (colonna `sent_on` in `pgboss.schedule`, `migrationStore.js`): la migrazione la fa `start()` della prima istanza che parte, app o worker, tutte e due con `migrate` attivo per impostazione predefinita. La dashboard di `pg-boss` deve passare alla 1.14.0. Novità: `drain()`, `getSubscriptions()`, `expireInSeconds` fino a 14 giorni. Confermata dal verificatore. Prove: note di rilascio di 12.39.0 (voci #1005, #1015 e #1007) e differenze fra i pacchetti npm.
- **Pianificazione di `billing.events.retry` ogni 5 minuti.** La correzione del cambio d'ora delle pianificazioni cron in 12.39.0 (#1007) non la tocca. Il difetto, presente dalla 12.38.1, riguardava solo le espressioni con più minuti su un sottoinsieme di ore. In 12.38.2 le espressioni che nominano tutte le 24 ore passano normalmente: così ogni 5 minuti, ogni ora e al minuto 20 di ogni ora; gli orari giornalieri fissi si inviano una volta sola. Confermata dal verificatore, che ha controllato anche che nessun orario giornaliero del progetto cada nell'ora ripetuta 02:00-02:59 di `Europe/Rome`. Prova: `pg-boss@12.38.2:dist/timekeeper.js:92-96` (`previousOccurrence`, `everyHour`).
- **Già nei punti.** Il limite di quattro livelli per le espansioni è nel punto 6. La riga 101 (BIL-T11), che ripete il [VERIFICA] della riga 80, è nel punto 3. Il «mai in parallelo» dei gestori in esecuzione (05, riga 151; nota (8) di FON-T10) è nel punto 4.
