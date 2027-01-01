# Verifiche anticipate di MOD-T03

Il file raccoglie i dettagli di MOD-T03 che dipendono dalla versione installata di Next.js e di React, controllati in anticipo. La specifica del compito (04, righe 8-18 e 63-74) non ha punti segnati [VERIFICA]: questi sono i punti in cui il comportamento della libreria decide come si scrive il codice. «03», «04» e «08» indicano i file di `specs/`; i percorsi `docs/…` sono relativi a `node_modules/next/dist/docs/01-app/` (la documentazione che Next.js installa con il pacchetto), quelli `dist/…` a `node_modules/next/dist/`.

- **Quando:** 04/12/2026, su yoo, senza compito aperto («Quando aspetti» di `docs/due-postazioni.md`).
- **Versioni controllate:** `next` 16.4.6, `react` 19.3.1 (quelle di `main` a questa data). Fonti: la documentazione installata e il codice compilato; le frasi «dal codice» indicano un comportamento letto nel codice e non scritto nella documentazione.
- **Come si usano:** il piano di MOD-T03 riporta gli esiti nella specifica e li ricontrolla sulla versione installata in quel momento; le proposte qui sotto non sono ancora nella specifica. Alcune toccano compiti di joo che vengono prima (ACC-T05, MOD-T01): vanno girate a joo prima dei suoi piani.

## Riepilogo

| # | Punto | Esito | Per la specifica |
|---|---|---|---|
| 1 | Rispondere 403 da pagine, route e azioni | `forbidden()` è ancora sperimentale e vuole `experimental.authInterrupts`, oggi spento; nelle route dà un 403 senza corpo | da decidere in ACC-T05 (joo), poi nota in 04 |
| 2 | Lo `slug` dentro un'azione server | Next non passa i parametri alle azioni; ogni fonte dello slug è scelta dal client | nota in 03 e 04 |
| 3 | «Cache per richiesta» di `hasModule` | `cache()` di React funziona solo nelle pagine, non nelle route né nelle azioni | da correggere in 04 |
| 4 | Errori interni di Next nei wrapper | `unstable_rethrow`, nessun nome stabile | nota |
| 5 | Tipi dei wrapper | parametri come `Promise`; il controllo dei tipi delle route passa da `next typegen` | nota |
| 6 | Forme di `'use server'` per il test di architettura | elenco delle forme; le azioni fuori da `src/app` sfuggono alla scansione | da correggere in 03 e 04 |
| 7 | Menu nel layout dopo un'attivazione | il layout non si riesegue da solo; `revalidatePath` vuole il percorso interno | nota per BIL-T06 |
| 8 | Il «modulo di prova» del test di MOD-003 | un manifest di prova nel registro finirebbe in `modules` di produzione | da decidere con joo (MOD-T01) |

## Punti

### 1. Rispondere 403 da pagine, route e azioni

**Domanda.** MOD-003 vuole un 403 (con `access_denied` nel registro) quando il ruolo non è in `manifest.roles`, e MOD-004 un 403 `MODULE_INACTIVE` dalle API di scrittura. Come si risponde 403 da una pagina, da una route e da un'azione server in Next 16.4.6?

**Esito.**
- **`forbidden()` è ancora sperimentale.** `docs/03-api-reference/04-functions/forbidden.md` riga 4: `version: experimental`; si accende con `experimental: { authInterrupts: true }` in `next.config.ts`. Senza, `forbidden()` lancia un errore normale («is experimental and only allowed…», `dist/client/components/forbidden.js` righe 25-27). La variabile interna `__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS` la imposta Next dalla configurazione, sia in sviluppo sia nella costruzione (`dist/build/define-env.js` riga 169). **Oggi `next.config.ts` non la accende**: contiene solo `output: 'standalone'` e `agentRules: false`.
- **Pagina.** Con il flag, la risposta è 403 solo se lo streaming non è ancora partito: un `loading.tsx` o un `<Suspense>` sopra la chiamata lo fa partire, e allora resta 200 con un meta `noindex` (`forbidden.md` righe 185-187). Si mostra il `forbidden.tsx` più vicino; un `forbidden()` lanciato dal `layout.tsx` di `[slug]` va al confine del segmento padre; senza nessun `forbidden.tsx` c'è quello predefinito di Next («This page could not be accessed.»). Non si può chiamare nel layout radice.
- **Route.** Il client riceve 403 **con il corpo vuoto** (`dist/server/route-modules/app-route/module.js` righe 259-263: `new Response(null, { status })`). Per i codici JSON della specifica (`MODULE_INACTIVE`, il codice di ACC-010) il wrapper delle route deve costruire da sé la risposta, senza `forbidden()`.
- **Azione server.** Chiamata da JavaScript: HTTP 403 e la promessa dell'azione rifiutata. Dal codice: un modulo inviato senza JavaScript ottiene invece la pagina «non trovata» con 404 (`dist/server/app-render/app-render.js` righe 1791-1794; non documentato).
- **Nei test unitari** (Vitest) la definizione di Next non c'è: `forbidden()` lancia l'errore normale, a meno che il test imposti la variabile o simuli `next/navigation`.

**Per la specifica.** Il modo in cui le pagine del gestionale rispondono 403 lo decide ACC-T05 (joo), che per primo applica ACC-010 alle pagine; MOD-T03 lo riusa per il caso del ruolo. Se la scelta è `forbidden()`, la riga `experimental: { authInterrupts: true }` va in `next.config.ts`, che è di joo (tabella «Proprietà dei file»): la aggiunge ACC-T05. Le route dei moduli rispondono con un JSON costruito dal wrapper (403 e codice), mai con `forbidden()`. Una nota in 04 §Funzioni lo scrive per `moduleRoute`.

### 2. Lo `slug` dentro un'azione server

**Domanda.** `moduleAction(code, action)` chiama `requireShopAccess(slug)`, e 03 (passo 1) dice che lo slug si legge «dal percorso». Un'azione server riceve i parametri del percorso?

**Esito.** No. Next esegue l'azione con i soli argomenti mandati dal client (`dist/server/app-render/action-handler.js` riga 954). I modi documentati per portarle un valore:
- **Valore catturato** da una funzione definita dentro un Server Component: Next lo cifra (`docs/02-guides/data-security.md` righe 480-528), ma la documentazione avverte di non contare sulla sola cifratura; dal codice, la cifratura non è legata alla sessione, quindi un valore catturato si può riusare.
- **`.bind(null, slug)`** (`docs/02-guides/forms.md` righe 74-127): dal codice di React gli argomenti legati viaggiano in chiaro e il client li può cambiare. Un campo nascosto del modulo «will not be encoded» (`forms.md` riga 126).
- **Intestazioni:** il client manda la richiesta POST all'indirizzo che vede il browser, `/n/<slug>/…`, e il proxy la riscrive come una pagina (`src/proxy.ts`, righe 174-180). `next-url` arriva solo con le route intercettate; `referer` dipende dalla politica del browser.

In ogni caso lo slug è scelto dal client. Va bene, perché `requireShopAccess(slug)` lo autorizza sulla sessione (membership attiva), purché il wrapper usi **lo stesso** slug per l'accesso, il ruolo, il modulo e il contesto passato all'azione. La documentazione lo dice in generale: ogni azione è un punto d'ingresso non fidato, raggiungibile con un POST diretto (`docs/02-guides/server-actions.md` righe 78 e 87-91).

**Per la specifica.** Una nota in 03 (passo 1) e in 04 (`moduleAction`): nelle azioni server lo slug arriva come argomento esplicito (per esempio il primo dell'azione restituita dal wrapper, legato con `.bind` dalla pagina), non dal percorso; il wrapper lo autorizza con `requireShopAccess` e non ne legge un secondo altrove. Per le azioni che non sono dei moduli vale lo stesso, e lo decide ACC-T05.

### 3. «Cache per richiesta» di `hasModule`

**Domanda.** 04 §Funzioni: `hasModule(ctx, code)` «legge le righe in `withShop` (cache per richiesta)». La `cache()` di React basta?

**Esito.** Solo nelle pagine. `docs/02-guides/authentication.md` riga 1181: «Server Actions and Route Handlers are not part of a render pass, so the wrapper does nothing and every call runs the function». Dal codice di React 19.3.1: senza una richiesta di rendering attiva, `cache` chiama ogni volta la funzione. Lo stesso vale nel proxy. In più, con un oggetto come argomento la chiave è l'oggetto stesso: `hasModule(ctx, …)` ricorderebbe solo per la stessa istanza di `ctx`.

**Per la specifica.** «Cache per richiesta» diventa «le righe del negozio si leggono una volta per contesto»: il wrapper le legge una volta e le conserva sul contesto che passa all'handler (per esempio una `WeakMap` con chiave il `ctx`), e così vale nelle pagine, nelle route e nelle azioni. `cache()` di React resta possibile solo per il menu nel layout e nelle pagine.

### 4. Errori interni di Next nei wrapper

**Esito.** Il nome è `unstable_rethrow` da `next/navigation`, senza un equivalente stabile (`dist/client/components/navigation.react-server.d.ts` riga 7; `docs/03-api-reference/04-functions/unstable_rethrow.md`). Rilancia `redirect`, `notFound`, `forbidden`, `unauthorized`, l'uscita verso il rendering sul client, `DynamicServerError` e gli errori del prerendering, anche dentro `error.cause` (`dist/client/components/unstable-rethrow.js` righe 16-22).

**Per la specifica.** Nessuna correzione: i wrapper catturano solo i propri errori (`ModuleInactiveError` e quello del ruolo) e lasciano passare tutto il resto, oppure chiamano `unstable_rethrow(error)` come prima istruzione del `catch`. `redirect()` va fuori dal `try` (`redirect.md` righe 51-53).

### 5. Tipi dei wrapper

**Esito.**
- I parametri sono `Promise`: l'accesso sincrono è stato tolto in Next 16 (`docs/02-guides/upgrading/version-16.md` righe 263-269).
- `pnpm typecheck` esegue `next typegen && tsc --noEmit`. `next typegen` scrive `.next/types/validator.ts`, che controlla le esportazioni di ogni `route.ts`. Ogni metodo deve essere una funzione `(request: NextRequest, context: { params: Promise<…> }) => Response | Promise<Response> | void`. Quindi `export const GET = moduleRoute('x', handler)` passa se `moduleRoute` restituisce una funzione di quella forma, senza un terzo parametro obbligatorio. Questa è una lettura dei tipi, non una prova compilata.
- Per `page.tsx` il controllo è largo (`& any`), quindi una pagina avvolta passa.
- I tipi globali `PageProps<'/…'>`, `LayoutProps<'/…'>` e `RouteContext<'/…'>` usano i percorsi interni (`/x-gestione/[slug]/…`), non quelli pubblici `/n/<slug>/…`.

**Per la specifica.** Nessuna correzione; nota per il piano.

### 6. Forme di `'use server'` per il test di architettura

**Esito** (`docs/03-api-reference/01-directives/index.md` e `use-server.md`). Il test deve riconoscere:
- **Direttiva in cima al file:** è la prima istruzione, prima degli import, con apici semplici o doppi. In quel file ogni esportazione asincrona è un'azione, in tutte le forme:
  - `export async function f`;
  - `export const f = async () => {}` oppure `async function () {}`;
  - `export default async function`;
  - `export { f }` di una funzione locale.
  Le funzioni non esportate non sono azioni. Dal codice, un'esportazione come `export const f = moduleAction(…)` è ammessa: la costruzione controlla solo che sia una funzione. Non è provato con una build.
- **Direttiva in cima a una funzione asincrona** dentro codice del server: anche annidata in una pagina o in un layout, anche scritta direttamente nel JSX (`action={async () => { 'use server' … }}`). Qui la chiamata della pagina a `requireShopAccess` **non** vale per l'azione: la chiamata deve stare dentro il corpo dell'azione, perché il POST dell'azione non riesegue la pagina.
- **Forme vietate da Next:** `'use server'` dentro un file `'use client'` e dentro i metodi di una classe.
- **Azione avvolta:** avvolgere un'azione scritta in linea con una funzione qualsiasi dà una funzione normale, non un'azione. Il wrapper va usato come esportazione di un file `'use server'`, oppure chiamato dentro il corpo dell'azione. È una deduzione dal codice.
- **Azioni importate:** un Client Component può importare le azioni di un file `'use server'` che sta fuori da `src/app`, per esempio `src/modules/<code>/actions.ts`. Una scansione limitata a `src/app/x-gestione/[slug]/` non le vede.

**Per la specifica.** In 03 (§`requireShopAccess`) e 04 (MOD-003): il test di architettura scansiona, oltre a `src/app/x-gestione/[slug]/`, anche i file `'use server'` di `src/modules/` (e in generale di `src/`, tranne quelli di `x-admin/` con `requireAdmin`). La forma in linea va controllata sul corpo della funzione, non sul file. La correzione tocca il test di ACC-T05 (joo), che lo crea; MOD-T03 lo estende.

### 7. Menu nel layout dopo un'attivazione

**Esito.** Un layout non si riesegue nella navigazione (`docs/03-api-reference/03-file-conventions/layout.md` righe 154 e 240). Un menu filtrato nel layout si aggiorna solo se l'azione che attiva il modulo chiede un nuovo rendering: `refresh()` (solo nelle azioni), `revalidatePath`, un cookie cambiato o `redirect` (`server-actions.md` righe 43-48). Con la riscrittura del proxy, `revalidatePath` vuole il percorso **interno**, per esempio `revalidatePath('/x-gestione/[slug]', 'layout')` (`revalidatePath.md` righe 28-29 e 55-57). I `redirect` vanno sempre ai percorsi pubblici `/n/<slug>/…`, mai a `/x-gestione/…`, che il proxy rifiuta con 404.

**Correzione (01/01/2027, `specs/11-grafica.md`).** Il solo `redirect` non basta. In due app di prova con la stessa versione di Next una volta il menu è rimasto quello di prima, l'altra si è aggiornato solo perché Next ha ripiegato su un caricamento intero. `refresh()` chiamato prima di `redirect()` lo ha aggiornato sempre: è quello che fa GRA-T02.

**Per la specifica.** Nota per BIL-T06 (joo), che attiva i moduli: il ritorno da Stripe Checkout è una navigazione completa, quindi il menu si aggiorna da sé. Un'attivazione senza Checkout (prova o regalo dal pannello amministratore) avviene su un altro host, quindi non tocca il layout di chi la fa.

### 8. Il «modulo di prova» del test di MOD-003

**Domanda.** MOD-T03 chiede «un modulo di prova il cui manifest non elenca `accountant` in `roles`». Dove sta?

**Esito.** Non è un punto di libreria. Il registro (`src/modules/registry.ts`, MOD-T01) importa tutti i manifest, e `src/migrate.ts` li sincronizza nella tabella `modules` a ogni esecuzione (MOD-001). Un manifest di prova nel registro finirebbe quindi anche in `modules` di produzione.

**Per la specifica.** Va deciso con joo prima del piano di MOD-T01. Le due strade:
- il test usa un manifest vero di fase 0 i cui `roles` escludono `accountant`: lo fissa MOD-T01;
- il registro accetta, solo nei test, un elenco di manifest dato dal test. Nell'e2e serve allora anche la riga in `modules`, scritta dal test con il client del proprietario.

Con la prima strada MOD-T03 non tocca il registro.

## Che cosa MOD-T03 aspetta da joo

- **ACC-T05:**
  - `requireShopAccess` e il tipo di contesto con `role`;
  - il test `tests/architecture/access-boundary.test.ts`;
  - il modo in cui le pagine rispondono 403 (punto 1);
  - lo slug nelle azioni (punto 2);
  - l'estensione della scansione fuori da `src/app` (punto 6).
- **ACC-T06:** l'aiuto unico per creare i titolari dei test, con le condizioni accettate (`docs/due-postazioni.md`, eccezione di OPS-T11).
- **MOD-T01:** `ModuleManifest`, il registro e i `roles` dei manifest di fase 0 (punto 8).
- **MOD-T02:** la tabella `shop_modules` e le sue righe nelle fixture di NEG-T05, che l'e2e di MOD-004 usa per avere un modulo attivo, scaduto e mai attivato.
- **`src/config/platform.ts`:** contiene già `suspendedWritableModules: ['cassa']` e `moduleTrialDays: 14` (MOD-006 e MOD-007).
