# Verifiche anticipate di ACC-T01

Questo file raccoglie gli esiti dei punti [VERIFICA] di ACC-T01 controllati in anticipo, con le prove e il giudizio di una verifica indipendente.

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di `docs/due-postazioni.md`).
- **Versioni controllate:** `better-auth`, `@better-auth/core` e `@better-auth/passkey` 1.7.27 (tarball npm e sorgente al tag `v1.7.27`), confrontate con 1.7.18, la versione citata dalla specifica, e con 1.7.28, uscita il 24/11/2026 e oggi `latest`; `better-call` 1.4.6 (1.4.5 con `better-auth` 1.7.18); `@better-auth/drizzle-adapter` 1.7.18 e 1.7.27; Chromium 159.0.8154.6 di `@playwright/test` 1.65.1; pnpm 12.18.0 del progetto. Nel progetto `better-auth` non è ancora installato.
- **Come si usano:** il piano di ACC-T01 riporta gli esiti nella specifica e li ricontrolla sulla versione che installa; le correzioni proposte qui non sono ancora nella specifica.

Le righe citate sono quelle di `specs/03-accesso-ruoli.md` (03) e di `specs/00-costituzione.md` (00) al 24/11/2026.

## Riepilogo

| # | Punto | Riga | Esito | Per la specifica |
|---|---|---|---|---|
| 1 | `baseURL` dinamico | 03, r. 94 | La forma dinamica esiste ed è quella della specifica; si risolve a ogni richiesta dall'header `Host` | nota |
| 2 | `disableSignUp` | 03, r. 97 | Blocca `/sign-up/email` e `auth.api.signUpEmail`, non l'adattatore interno: vale il ramo «altrimenti» | nota |
| 3 | Nomi dei cookie e prefisso `__Host-` | 03, r. 107 | Composizione del nome invariata; la configurazione prevista dà cookie `__Host-` con `Path=/` e senza `Domain` | nota |
| 4 | Cookie `__Host-` da `http://app.localhost:3000` | 03, r. 107 | Chromium li accetta e li rimanda su HTTP (letto nel sorgente, non provato dal vivo) | nota |
| 5 | Hook `session.create.before` | 03, r. 111 | Gira per ogni nuova sessione, rotazioni comprese; il ritorno `{ data }` è ammesso | nota |
| 6 | `tryGetCurrentAuthEndpointContext` | 03, r. 111 e 128 | Nome ed export giusti; fuori da un endpoint restituisce `undefined`, non `null` | da correggere |
| 7 | Plugin e `@better-auth/core` diretta | 00, r. 15 | Nomi e pacchetti come previsto; dipendenza diretta necessaria, alla stessa versione esatta; che resti una sola copia si controlla dopo l'installazione | nota |

## Punti

### 1. `baseURL` dinamico: forma e risoluzione per richiesta <!-- 1:94#1 -->

**Domanda** (03, riga 94: «[VERIFICA: forma dell'opzione in 1.7.x; in alternativa due istanze con `baseURL` statico scelte dall'host]»). L'opzione `baseURL` accetta la forma `{ allowedHosts: ['app.{{DOMINIO}}', 'admin.{{DOMINIO}}'], protocol: 'https' }`, e in sviluppo `['app.localhost:3000', 'admin.localhost:3000']` con `protocol: 'http'`? L'URL di base si sceglie fra quegli host in base all'host della richiesta, senza jolly? Se no, servono due istanze con `baseURL` statico. Indizio da chiudere: le righe 5 e 99 (plugin passkey) parlano di voci di `allowedHosts`.

**Esito.** Sì. In 1.7.27 la forma dinamica esiste ed è quella della specifica: le due istanze non servono. Su questo punto 1.7.18, 1.7.27 e 1.7.28 sono uguali.
- Tipi: `baseURL?: BaseURLConfig`, con `BaseURLConfig = string | DynamicBaseURLConfig` e `DynamicBaseURLConfig = { allowedHosts: string[]; fallback?: string; protocol?: 'http' | 'https' | 'auto' }`. Se manca, `protocol` vale `auto`. I valori della riga 94 sono validi così come sono.
- Richieste HTTP: `auth.handler` chiama `resolveRequestContext`, che clona il contesto per la richiesta con `baseURL` = `<protocollo>://<host>/api/auth` e `options.baseURL` = l'origine. Il router si costruisce sul clone.
- Chiamate `auth.api.*`: `resolveDynamicContext` vuole `request`, oppure `headers` con `host`, oppure un `fallback`. Senza nessuno dei tre risponde `APIError` 500 «Dynamic baseURL could not be resolved…».
- Scelta dell'host: `x-forwarded-host` conta solo con `advanced.trustedProxyHeaders: true`, che di predefinito è `false`; poi l'header `host`, validato; infine l'URL della richiesta.
- Confronto con `allowedHosts`: senza `*` o `?` è un'uguaglianza esatta, senza distinzione di maiuscole, porta compresa. Con `protocol` `'http'` o `'https'` lo schema è fisso.
- Errori: un host fuori elenco, senza `fallback`, dà `BetterAuthError`. Sul percorso HTTP esce come eccezione da `auth.handler` (dedotto: 500 del route handler); su `auth.api.*` diventa `APIError` 500. Un `allowedHosts` vuoto dà errore alla creazione del contesto.
- Dall'host deriva solo il `baseURL` della richiesta. `trustedOrigins` si ricalcola a ogni richiesta, ma da tutte le voci di `allowedHosts` (con lo schema di `protocol`) più quelle dichiarate: è lo stesso elenco su `app` e su `admin`. I cookie si ricreano per richiesta solo con `crossSubDomainCookies`, che il progetto non usa.
- `protocol` decide il prefisso `__Secure-` e l'attributo `Secure` dei cookie solo se `advanced.useSecureCookies` non è impostata. Con la configurazione della riga 107 (`useSecureCookies: false`, nomi `__Host-…` con `attributes: { secure: true }`) `protocol` non tocca i cookie, in nessun ambiente.
- Dietro Caddy: `reverse_proxy` inoltra `Host` invariato, e `header_up` non c'è né nello schema del Caddyfile di 06 né nel Caddyfile vero, su main da DOM-T02 (`infra/caddy/Caddyfile`). `trustedProxyHeaders` quindi non serve.
- `internalAdapter` non usa il `baseURL`.
- Indizio delle righe 5 e 99: il plugin passkey legge `ctx.options.baseURL.allowedHosts`, e questo è coerente con la forma dinamica. Però da `@better-auth/passkey` 1.7.21 (#12388) non c'è più il rifiuto all'avvio quando un jolly copre `rpID` senza `origin`: la frase delle righe 5 e 99 descrive 1.7.18. È un punto di ACC-T03.

**Prove.**
- `@better-auth/core@1.7.27:dist/types/init-options.d.mts` r. 107-147 e 492 (`DynamicBaseURLConfig`, `BaseURLConfig`, `baseURL?: BaseURLConfig`).
- `better-auth@1.7.27:dist/auth/base.mjs` r. 28 (`resolveRequestContext` dentro `auth.handler`).
- `better-auth@1.7.27:dist/context/helpers.mjs` r. 107-108 (`trustedProxyHeaders ?? false`), r. 116-145 (contesto per richiesta; `trustedOrigins` dalla configurazione dinamica intera; cookie ricreati solo con `crossSubDomainCookies`), r. 62-68 (`getTrustedOrigins`), r. 93-99 (`pickSource`).
- `better-auth@1.7.27:dist/utils/url.mjs` r. 138-152 (`getHostFromSource`), r. 159 (schema fisso), r. 189-195 (`matchesHostPattern`), r. 206-215 («Host … is not in the allowed hosts list»).
- `better-auth@1.7.27:dist/api/to-auth-endpoints.mjs` r. 15-27 («Dynamic baseURL could not be resolved for this direct auth.api call…»).
- `better-auth@1.7.27:dist/context/create-context.mjs` r. 60-64 («baseURL.allowedHosts cannot be empty»).
- `better-auth@1.7.27:dist/cookies/index.mjs` r. 21-23 e 27-43: `advanced.useSecureCookies`, se definita, prevale su `protocol`.
- Sorgente al tag `v1.7.27` (github.com/better-auth/better-auth): `packages/core/src/types/init-options.ts` r. 146-183, 189 e 573; `packages/better-auth/src/utils/url.ts` r. 273-301, 313-315, 361-386 e 398-438; `packages/better-auth/src/cookies/index.ts` r. 66-76.
- Documentazione al tag `v1.7.27`: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/reference/options.mdx r. 46 («Forwarded host and protocol headers are ignored unless you explicitly set `advanced.trustedProxyHeaders: true`») e r. 65 (per `protocol`: «Override with `advanced.useSecureCookies`»). La guida `docs/content/docs/guides/dynamic-base-url.mdx` r. 33 dice ancora che `x-forwarded-host` si legge per primo: è superata dal codice e da `options.mdx`.
- Caddy: https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults (`caddyserver/website`, `src/docs/markdown/caddyfile/directives/reverse_proxy.md` r. 511): «By default, Caddy passes through incoming headers—including `Host`—to the backend without modifications». Schema del Caddyfile in `specs/06-domini-https.md`: `reverse_proxy app:3000`, senza `header_up`. Caddyfile di DOM-T02 su main (`infra/caddy/Caddyfile`, commit `242709e` del 25/11/2026): stessa riga, senza `header_up` né `trusted_proxies`.
- `@better-auth/passkey` 1.7.18→1.7.27, `dist/index.mjs`: `assertOriginForWildcardHosts` diventa `wildcardHostCoversRpID`; note di rilascio v1.7.21 (#12388): «Fixed passkey startup to no longer require `origin` when a wildcard in `baseURL.allowedHosts` covers your `rpID`».
- Confronto dei tarball npm. Da 1.7.18 a 1.7.27, in `url.mjs`, `helpers.mjs`, `to-auth-endpoints.mjs`, `cookies/index.mjs` e `create-context.mjs` nessuna riga della logica cambia (solo l'ordine degli import e i marcatori `//#region`); `base.mjs` perde anche il controllo dello schema lanciato all'avvio (`pendingSchemaCheck`), estraneo al `baseURL`. Da 1.7.27 a 1.7.28 nessuno di questi file cambia, e nemmeno i tipi di core.

**Verifica indipendente.** Smentito in parte e risolto così. La risposta alla domanda regge in ogni punto: forma, risoluzione per richiesta, scelta dell'host, confronto, errori, Caddy. Il verificatore l'ha ricontrollata sul sorgente TypeScript al tag `v1.7.27` e sul dist npm. Erano sbagliate, per la configurazione del progetto, due frasi della ricerca, ora corrette nell'esito:
- «con `protocol: 'https'` i cookie sono `__Secure-…` e `Secure`»: prevale `advanced.useSecureCookies`, che la riga 107 imposta a `false`;
- «dall'host derivano `baseURL`, `trustedOrigins` e cookie»: dall'host deriva solo il `baseURL`.

Accolte anche altre due correzioni. La regola «CLI e worker usano `(await auth.$context).internalAdapter`» va conciliata con R-DATI-3 (00, r. 83), quindi la via la sceglie il piano del compito che ne ha bisogno. Nel confronto fra 1.7.18 e 1.7.27, `base.mjs` perde anche il controllo dello schema all'avvio.

**Per la specifica.** Nota da aggiungere alla riga 94 (testo proposto):

> Esito [VERIFICA] (better-auth e @better-auth/core 1.7.27; invariato in 1.7.28).
>
> L'opzione esiste in questa forma: `baseURL?: string | { allowedHosts: string[]; protocol?: 'http' | 'https' | 'auto'; fallback?: string }` (`DynamicBaseURLConfig` in `@better-auth/core/dist/types/init-options.d.mts`). Si usa la forma dinamica, non due istanze.
>
> Better Auth la risolve a ogni richiesta: in `auth.handler` con `resolveRequestContext` e, per le chiamate `auth.api.*`, con `resolveDynamicContext`. L'host viene dall'header `Host`, che Caddy inoltra invariato; `X-Forwarded-Host` conta solo con `advanced.trustedProxyHeaders: true`, che di predefinito è `false`. Il confronto con `allowedHosts` è un'uguaglianza esatta, senza distinzione di maiuscole, porta compresa. Un host non elencato, senza `fallback`, fa fallire la richiesta: `APIError` 500 nelle chiamate `auth.api.*`, eccezione di `auth.handler` sul percorso HTTP (500 dedotto, da provare nel test d'integrazione).
>
> Dall'host deriva solo il `baseURL` della richiesta (`<protocol>://<host>/api/auth`). `trustedOrigins` contiene sempre le origini di tutte le voci di `allowedHosts`, con lo schema di `protocol`, più quelle dichiarate: è lo stesso elenco su `app` e su `admin`. `protocol` non decide i cookie, perché prevale `advanced.useSecureCookies`, impostata in modo esplicito (cookie `__Host-`, punto più sotto).
>
> Regole:
> - niente `fallback`;
> - niente `advanced.trustedProxyHeaders`;
> - nel Caddyfile nessun `header_up Host`;
> - ogni chiamata `auth.api.*` lato server passa `headers` con `host` (in Next.js `await headers()`) oppure `request`, altrimenti risponde 500;
> - chi non ha una richiesta (CLI, worker) non chiama `auth.api.*`; come scrive nelle tabelle di Better Auth lo decide il piano del suo compito, nel rispetto di R-DATI-3.
>
> `trustedOrigins` resta dichiarata come qui sotto, anche se Better Auth aggiunge da sé le origini di `allowedHosts`.

**Resta da fare nel compito.**
- Riportare l'esito alla riga 94 con la versione che il piano installa. Oggi `latest` è 1.7.28, che non tocca questi file: ricontrollare solo se esce una versione successiva.
- Test d'integrazione: con Host `app` e `admin` il `baseURL` della richiesta è quello del proprio host; con un Host estraneo nessuna risposta 2xx; `auth.api.getSession()` senza `headers` dà un errore, non una sessione.
- Fuori da ACC-T01: il Caddyfile non riscrive `Host`. Controllato il 25/11/2026 sul Caddyfile di DOM-T02, su main: `reverse_proxy app:3000` senza `header_up`; questa revisione dell'immagine (`2.11.9-2`) entra in servizio con FON-T07b. La frase delle righe 5 e 99 sul rifiuto all'avvio del plugin passkey si corregge in ACC-T03.

### 2. `disableSignUp`: endpoint pubblico, `auth.api` e adattatore interno <!-- 1:97#1 -->

**Domanda** (03, riga 97: «[VERIFICA: che `disableSignUp` blocchi l'endpoint pubblico ma non la creazione lato server usata dagli inviti; altrimenti creare gli utenti dal plugin `invites` con l'adattatore interno]»). Con `emailAndPassword.disableSignUp: true`, `/sign-up/email` risponde con un errore senza bloccare la creazione dell'utente lato server, al passo 5 di `invites/accept`? Se la blocca, gli utenti si creano dal plugin `invites` con `internalAdapter.createUser`.

**Esito.** Solo in parte come ipotizza la specifica: vale il ramo «altrimenti». Uguale in 1.7.18, 1.7.27 e 1.7.28.
- `emailAndPassword.disableSignUp` si legge in un solo punto: l'handler di `/sign-up/email`. È la prima istruzione dentro `runWithTransaction` e risponde 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED` prima di qualsiasi lettura o scrittura. In better-auth, core e passkey 1.7.27 non c'è nessun'altra lettura: le altre occorrenze di `disableSignUp` sono opzioni di OAuth, magic-link, email-otp, one-tap e oauth-proxy.
- Prima dell'handler girano, in quest'ordine, e nessuno crea righe: gli hook `before`; la validazione del corpo (`name`, `email`, `password` non vuota; altrimenti 400 di validazione); `formCsrfMiddleware` (con un `Origin` non fidato risponde 403 `INVALID_ORIGIN`).
- L'endpoint pubblico è bloccato. In ACC-T01 una POST riceve 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED`: il 404 dell'elenco consentito per host (r. 95) arriva solo con ACC-T03 (r. 188).
- È bloccata anche `auth.api.signUpEmail(...)` chiamata dal server. Il router HTTP e `auth.api.*` passano entrambi da `toAuthEndpoints` → `dispatchAuthEndpoint`, con gli stessi hook `before` (di `options.hooks` e dei plugin) e lo stesso handler: non c'è un'eccezione per il server. Con il `baseURL` dinamico la chiamata vuole anche `headers` con `host`, altrimenti risponde 500 prima dell'handler.
- Non sono bloccati `internalAdapter.createUser`, `createAccount` e `linkAccount`: non leggono `emailAndPassword`. Funzionano anche fuori da un endpoint, perché `createWithHooks` usa `tryGetCurrentAuthEndpointContext`. Eccezione: se si configura `user.validateUserInfo`, `createUser` fuori da un endpoint lancia `validation_context_missing`.
- Firma: `createUser(user, source: UserProvisioningSource)`. Il secondo argomento è obbligatorio nei tipi; `method` accetta stringhe libere e serve solo a `validateUserInfo`. `createUser` crea solo la riga `user` e mette l'email in minuscolo. La password cifrata va in `account` con `linkAccount({ userId, providerId: 'credential', accountId: userId, password: hash })`, come fa `/sign-up/email`.
- `admin:grant` (07, r. 42: crea l'utente senza password, con le credenziali del proprietario): `disableSignUp` non conta.

**Prove.**
- `better-auth@1.7.27:dist/api/routes/sign-up.mjs` r. 144-148 (sorgente al tag `v1.7.27`: `packages/better-auth/src/api/routes/sign-up.ts` r. 190-193): `if (!…emailAndPassword?.enabled || …emailAndPassword?.disableSignUp) throw APIError.from("BAD_REQUEST", { …, code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" })`.
- `better-auth@1.7.27:dist/api/routes/sign-up.mjs` r. 15-27 (schema del corpo, `use: [formCsrfMiddleware]`); `better-call@1.4.6:dist/context.mjs` r. 11-12 e 85 (validazione e middleware prima dell'handler).
- Ricerca di `disableSignUp` in tutti i `dist/**/*.mjs` di better-auth, core e passkey 1.7.27: l'unica lettura di `emailAndPassword?.disableSignUp` è `sign-up.mjs:145`.
- `better-auth@1.7.27:dist/api/index.mjs` r. 150 e 156-158; `dist/api/to-auth-endpoints.mjs` r. 37-49; `dist/api/dispatch.mjs` r. 158-192 e 230-231 (stessi hook `before` per il router e per `auth.api.*`).
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 159-195 e 643-649 (nessun riferimento a `emailAndPassword`); `dist/db/with-hooks.mjs` r. 7-8.
- `@better-auth/core@1.7.27:dist/types/context.d.mts` r. 72-78 e 141; `dist/types/init-options.d.mts` r. 52 e 68-74 (`UserProvisioningSource`; `ValidateUserInfoMethod` accetta `(string & {})`).
- `better-auth@1.7.27:dist/api/routes/sign-up.mjs` r. 220-246 (`createUser` con `{ method: "email-password" }`, poi `linkAccount` con `providerId: "credential"`).
- `better-auth@1.7.27:dist/api/middlewares/origin-check.mjs` r. 112-117 e 131-153 (403 `INVALID_ORIGIN`).
- Documentazione al tag `v1.7.27`: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/reference/options.mdx r. 318 («`disableSignUp`: Disable email and password sign up (default: `false`)»).
- Confronto dei tarball. Da 1.7.18 a 1.7.27 il controllo è identico; cambiano solo `onExistingUserSignUp` e l'email di verifica, che ora girano dopo il commit (#12052); `createUser`, `createAccount` e `linkAccount` sono identici. Da 1.7.27 a 1.7.28 `sign-up.mjs`, `dispatch.mjs`, `to-auth-endpoints.mjs` e i tipi di core non cambiano; in `internal-adapter.mjs` cambiano `deleteUser`, `findSession`, `findSessions` e `deleteUserSessions` («Altre scoperte», n. 1), non `createUser` né `linkAccount`.

**Verifica indipendente.** Smentito in parte e risolto così. Il nucleo è confermato sul sorgente al tag `v1.7.27` e sul dist: unico punto di lettura, blocco anche di `auth.api.signUpEmail`, adattatore interno libero, firme. Erano sbagliati due punti della ricerca:
- il test ACC-001 proposto («404 via HTTP, più `auth.api.signUpEmail` con il codice esatto»). In ACC-T01 la POST riceve 400, non 404. Da ACC-T03 anche `auth.api.signUpEmail` con un Host di `app` o `admin` attraversa l'hook dell'elenco consentito (r. 113: le chiamate `auth.api.*` attraversano lo stesso hook), quindi sulla configurazione completa il codice esatto non è garantito;
- la prescrizione `(await auth.$context).internalAdapter` per il CLI di `admin:grant`: va conciliata con R-DATI-3 (00, r. 83) e la sceglie ADM-T01.

La risoluzione ha dato ragione al verificatore. Ha aggiunto due dettagli letti nel codice, perché il test non passi per il motivo sbagliato: la validazione del corpo e `formCsrfMiddleware` girano prima del controllo; `createUser` fallisce fuori da un endpoint solo con `user.validateUserInfo`.

**Per la specifica.** Nota da aggiungere alla riga 97 (testo proposto):

> Esito [VERIFICA] (better-auth 1.7.27, `dist/api/routes/sign-up.mjs`; uguale in 1.7.18 e 1.7.28).
>
> `emailAndPassword.disableSignUp` si legge solo nell'handler di `/sign-up/email`, che risponde 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED` prima di creare qualsiasi riga. Blocca allo stesso modo `auth.api.signUpEmail` chiamata dal server: stesso handler, stessi hook `before`. Non blocca l'adattatore interno (`internalAdapter.createUser`, `createAccount`, `linkAccount`), che non legge `emailAndPassword`.
>
> Vale quindi il ramo «altrimenti». Al passo 5 di `invites/accept` il plugin `invites`:
> - crea l'utente con `ctx.context.internalAdapter.createUser({ email, name, emailVerified: true }, { method: <valore scelto nel piano di ACC-T06> })`. Il secondo argomento è obbligatorio nei tipi e lo usa solo `user.validateUserInfo`, che non si configura: con quell'opzione `createUser` fuori da un endpoint fallirebbe. `method` è una stringa libera (per esempio `'email-password'`, come `/sign-up/email`);
> - salva la password cifrata con `ctx.context.internalAdapter.linkAccount({ userId, providerId: 'credential', accountId: userId, password: hash })`, come fa `/sign-up/email`;
> - non usa mai `auth.api.signUpEmail`.
>
> Per `admin:grant` (utente senza password, credenziali del proprietario) `disableSignUp` non conta: la via la sceglie il piano di ADM-T01, nel rispetto di R-DATI-3.
>
> Test ACC-001 (ACC-T01): POST a `/api/auth/sign-up/email` con:
> - un Host di `allowedHosts`;
> - un corpo valido (`name`, `email` nuova, `password` di almeno 10 caratteri): un corpo non valido risponde prima 400 di validazione;
> - nessuna `Origin` estranea, che farebbe rispondere prima 403 `INVALID_ORIGIN`.
>
> Atteso: 400 con codice `EMAIL_PASSWORD_SIGN_UP_DISABLED` oppure 404 (da ACC-T03 risponde prima l'elenco consentito per host), e nessuna riga in `user` con quell'email.
>
> Il codice esatto non si prova con `auth.api.signUpEmail` sulla configurazione completa: da ACC-T03 la chiamata attraversa lo stesso hook dell'elenco.

**Resta da fare nel compito.**
- In ACC-T01: scrivere il test ACC-001 come nella nota (400 `EMAIL_PASSWORD_SIGN_UP_DISABLED` oppure 404, nessuna riga in `user`) e ricontrollarlo sulla versione installata. 1.7.28 non tocca `sign-up.mjs` né `dispatch.mjs`.
- In ACC-T06: al passo 5 di `invites/accept` usare `internalAdapter.createUser` più `linkAccount`.
- In ADM-T01: decidere nel piano come `admin:grant` crea l'utente senza password (adattatore interno oppure SQL con `owner-client.ts`), nel rispetto di R-DATI-3. Si può aggiungere in 07, r. 42, un rimando a questa nota.

### 3. Nomi dei cookie e prefisso `__Host-` <!-- 1:107#1 -->

**Domanda** (03, riga 107: «Better Auth 1.7.18 non ha un'opzione che imponga `__Host-` (verificato in `dist/cookies/index.mjs`, [VERIFICA] risolto: …)»). Il punto era già risolto su 1.7.18: qui si ricontrolla sulla versione da installare. Il nome dei cookie si compone ancora con `__Secure-` (se i cookie sicuri sono attivi) oppure niente, seguito da `advanced.cookies[<nome>].name` o da `<cookiePrefix>.<nome>`, senza un'opzione che imponga `__Host-`? La configurazione prevista (`advanced.useSecureCookies: false`; in `advanced.cookies`, per `session_token`, `session_data`, `dont_remember`, `two_factor` e `better-auth-passkey`, un `name` `__Host-…` e `attributes: { secure: true }`) produce cookie `__Host-` con `Path=/` e senza `Domain`?

**Esito.** Sì, in 1.7.27 come in 1.7.18.
- `createCookieGetter` sceglie il prefisso così: `__Secure-` se `advanced.useSecureCookies` è vera; se l'opzione non è impostata decidono il protocollo del `baseURL` e poi `isProduction`; altrimenti nessun prefisso.
- Segue `advanced.cookies[<nome>].name`, oppure `${advanced.cookiePrefix || 'better-auth'}.<nome>`.
- Attributi, in quest'ordine: `{ secure: !!prefisso, sameSite: 'lax', path: '/', httpOnly: true }`; `domain` solo con `crossSubDomainCookies`; `defaultCookieAttributes`; gli attributi passati dal chiamante (per esempio `maxAge`); per ultimi `advanced.cookies[<nome>].attributes`.
- Nessuna opzione impone `__Host-`. `HOST_COOKIE_PREFIX` di `cookie-utils.mjs` serve solo a `stripSecureCookiePrefix`, che toglie il prefisso.
- Con `useSecureCookies: false` e `advanced.cookies.session_token = { name: '__Host-ba.session_token', attributes: { secure: true } }` il cookie si chiama `__Host-ba.session_token` e ha `Secure`, `Path=/`, `HttpOnly` e `SameSite=Lax`, senza `Domain`.
- In più `better-call` 1.4.6 (`resolveCookie`) forza in serializzazione `Secure` e `Path=/`, e toglie `Domain`, per ogni nome che inizia con `__Host-`.
- Chiavi di `advanced.cookies`: `session_token`, `session_data` e `dont_remember` (da `getCookies`); `two_factor` (`TWO_FACTOR_COOKIE_NAME`, passato a `createAuthCookie`); per la passkey il valore di `advanced.webAuthnChallengeCookie` (predefinito `better-auth-passkey`), che passa da `ctx.context.createAuthCookie` e quindi segue `advanced.cookies`.
- Dedotto, non provato in un browser: su HTTPS questi cookie sono `__Host-` validi.

**Prove.**
- `better-auth@1.7.27:dist/cookies/index.mjs` r. 23 (scelta del prefisso), r. 28-32 (nome e attributi in `createCookie`), r. 47-52 (`getCookies`).
- `better-auth@1.7.27:dist/cookies/cookie-utils.mjs` r. 11-17 (unico uso di `HOST_COOKIE_PREFIX`).
- `better-call@1.4.6:dist/cookies.mjs` r. 44-52 (`resolveCookie`: per i nomi `__host-`, `secure = true`, `path = "/"`, `domain` tolto).
- `@better-auth/passkey@1.7.27:dist/index.mjs` r. 271-275 e 875 (`createAuthCookie(opts.advanced.webAuthnChallengeCookie)`, predefinito `"better-auth-passkey"`).
- `better-auth@1.7.27:dist/plugins/two-factor/constant.mjs` r. 2 e `dist/plugins/two-factor/index.mjs` r. 342 (`two_factor`).
- Sorgente al tag `v1.7.27`: `packages/better-auth/src/cookies/index.ts` (`createCookieGetter`); `packages/better-auth/src/context/create-context.ts` r. 393 (`createAuthCookie: createCookieGetter(options)`).
- Documentazione al tag `v1.7.27`: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/cookies.mdx («Better Auth cookies follow the format `${prefix}.${cookie_name}`»).
- Confronto dei tarball: `dist/cookies/*` da 1.7.18 a 1.7.27 cambia solo nei commenti del bundler e nell'ordine degli import; da 1.7.27 a 1.7.28 nessun file di `dist/cookies/` cambia, e `better-call` resta 1.4.6. Anche `cookies.mjs` di `better-call` cambia solo nei commenti fra 1.4.5 e 1.4.6.

**Verifica indipendente.** Confermato, sul sorgente TypeScript al tag `v1.7.27`, sul dist e sui confronti fra versioni. Due precisazioni, che non cambiano l'esito:
- `getCookies` costruisce anche `account_data`, che con un database e senza OAuth non viene mai emesso: `create-context` attiva `account.storeAccountCookie` solo senza database;
- `trust_device` non è nell'elenco, ma Better Auth non lo emette finché `trustDevice` è rifiutato con 400. Un cookie piantato con il nome predefinito e una firma non valida viene ignorato: `getSignedCookie` restituisce `false`.

**Per la specifica.** Nota da aggiungere alla riga 107 (testo proposto):

> Ricontrollato su better-auth 1.7.27 (`dist/cookies/index.mjs`, `createCookieGetter`, righe 20-44; identico a 1.7.18 salvo i commenti del bundler). La composizione del nome è la stessa: `__Secure-` oppure niente, poi `advanced.cookies[<nome>].name` o `<cookiePrefix>.<nome>` (prefisso predefinito `better-auth`). Nessuna opzione impone `__Host-`: `HOST_COOKIE_PREFIX` di `cookie-utils.mjs` serve solo a togliere il prefisso. La configurazione prevista produce cookie `__Host-…; Path=/; HttpOnly; Secure; SameSite=Lax` senza `Domain`. In più better-call 1.4.6 (`dist/cookies.mjs`, `resolveCookie`) forza in serializzazione `Secure` e `Path=/` e toglie `Domain` per ogni nome che inizia con `__Host-`. `attributes: { secure: true }` resta comunque necessario: `ctx.context.authCookies.*.attributes` è letto anche da altro codice, per esempio dagli header di scadenza costruiti dal progetto. La chiave di `advanced.cookies` per il cookie della passkey è il valore di `advanced.webAuthnChallengeCookie`: se si cambia l'opzione, va cambiata anche la chiave.

**Resta da fare nel compito.**
- Ricontrollare `createCookieGetter` sulla versione installata, se diversa da 1.7.27 (1.7.28 non tocca `dist/cookies/`), e provarlo nel test con `getCookies`.
- Il ripiego della riga 107 (nomi senza prefisso in sviluppo e CI) non serve: vedi il punto 4. Se un giorno servisse, andrebbe tolto il prefisso dal nome: `secure: false` non basta, perché `better-call` forza `Secure` su ogni nome `__Host-`.

### 4. Cookie `__Host-` da `http://app.localhost:3000` in Chromium <!-- 1:107#2 -->

**Domanda** (03, riga 107: «[VERIFICA: che Chromium di Playwright accetti cookie `__Host-` con `Secure` su `http://app.localhost:3000`; se no, in sviluppo e CI i nomi restano senza prefisso …]»). Il Chromium di Playwright accetta un cookie `__Host-` con `Secure` impostato da un'origine HTTP come `http://app.localhost:3000`? Se no, in sviluppo e in CI i nomi restano senza prefisso, e il prefisso si prova solo sulla configurazione di produzione con `getCookies`.

**Esito.** Sì: Chromium lo accetta e lo rimanda su HTTP. Letto nel sorgente di Chromium 159.0.8154.6, quello di `@playwright/test` 1.65.1. Non provato dal vivo, perché su joo i browser non sono installati.
- Prefisso: `HasValidSecurePrefixAttributes` chiede `Secure` e `ProvisionalAccessScheme(url) != kNonCryptographic`. `ProvisionalAccessScheme` dà `kTrustworthy` agli URL non HTTPS per cui `IsLocalhost(url)` è vero: `localhost`, ogni nome che finisce in `.localhost` e gli IP di loopback. `http://app.localhost:3000` quindi passa.
- `HasValidHostPrefixAttributes` chiede in più l'attributo `Path` scritto e uguale a `/` (senza, il cookie è scartato con `EXCLUDE_INVALID_PREFIX`) e nessun `Domain`.
- Impostazione: `IsSetPermittedInContext` con `kTrustworthy` accetta il cookie `Secure`, con il solo avviso `WARN_SECURE_ACCESS_GRANTED_NON_CRYPTOGRAPHIC`.
- Invio: la regola di inclusione rimanda i cookie `Secure` anche alle richieste per un URL localhost, quindi a `http://app.localhost:3000`. I cookie legati a porta e schema (`kEnablePortBoundCookies`, `kEnableSchemeBoundCookies`) sono spenti per impostazione predefinita, e `.localhost` è un'origine potenzialmente affidabile.
- Better Auth 1.7.27 scrive i cookie con `better-call` 1.4.6, che per ogni nome `__Host-` impone `Secure` e `Path=/` e toglie `Domain`. Il Set-Cookie è quindi `__Host-ba.session_token=…; Max-Age=…; Path=/; HttpOnly; Secure; SameSite=Lax` e supera tutti i controlli.
- Vale anche per `admin.localhost` e per `127.0.0.1`.
- MDN, a parole, è più stretta: un cookie `__Host-` «must be set with the `Secure` attribute by a secure page (HTTPS)». Però dice anche che i requisiti HTTPS sono ignorati quando `Secure` lo imposta localhost. Fa fede il codice.

**Prove.**
- Chromium 159.0.8154.6 (chromium.googlesource.com, tag `159.0.8154.6`; ricontrollato sul mirror GitHub `chromium/chromium` allo stesso tag):
  - `net/cookies/cookie_util.cc` r. 102-133 (`HasValidSecurePrefixAttributes`, `HasValidHostPrefixAttributes`), r. 710-714 (`ProvisionalAccessScheme`), r. 811-837 (`IsCookiePrefixValid` usa il `Path` grezzo del Set-Cookie);
  - `net/base/url_util.cc` r. 469-478 e 583-589 (`IsLocalhost`: `localhost` e `*.localhost`);
  - `net/cookies/canonical_cookie.cc` r. 402-421 (`EXCLUDE_INVALID_PREFIX`) e r. 463-475;
  - `net/cookies/cookie_base.cc` r. 344-377 (`kTrustworthy`: accesso ai cookie `Secure`, con avviso) e r. 118-145 («Secure cookies should not be included in requests for URLs with an insecure scheme, unless it is a localhost url»);
  - `net/base/features.cc` r. 455 e 459 (`FEATURE_DISABLED_BY_DEFAULT`); `net/base/is_potentially_trustworthy.cc` r. 315-320.
- `better-call@1.4.6:dist/cookies.mjs` r. 44-75 (`resolveCookie`, `serializeCookieValue`).
- `better-auth@1.7.27:dist/cookies/index.mjs` r. 20-41 (`createCookieGetter`).
- MDN, repository `mdn/content`, `files/en-us/web/http/reference/headers/set-cookie/index.md` r. 163 («The `https:` requirements are ignored when the `Secure` attribute is set by localhost») e r. 170.
- `playwright-core@1.65.1:lib/coreBundle.js` r. 14426-14433 (`rewriteCookies`: con `url`, `secure` diventa `url.protocol === "https:"`) e r. 14381 (`.localhost`); Chromium `content/browser/devtools/protocol/network_handler.cc` r. 481-496 e `storage_handler.cc` r. 447-456 («Invalid cookie fields»).

**Verifica indipendente.** Confermato. Il verificatore ha rifatto le letture per altre strade: Chromium dal mirror GitHub allo stesso tag, `better-call` e `better-auth` dai tarball npm, Playwright nel pacchetto installato, MDN dal repository. Ha confermato anche la nota su `addCookies`. Tre cose da integrare, già riportate qui sotto in «Resta da fare»:
- un login con `page.request.post(...)` non prova ciò che si verifica. Il Set-Cookie lo legge Playwright e lo scrive con `Storage.setCookies` usando `domain`; Chromium ricostruisce l'URL come `https://app.localhost`, che è un'origine sicura, e Playwright ignora in silenzio i cookie rifiutati (`coreBundle.js` r. 28120-28141 e 28271-28277). La conferma deve venire da un login fatto dal browser;
- «nessun cookie `ba.*` senza prefisso» va corretto. La specifica dà i nomi uno per uno e non imposta `cookiePrefix`, quindi un cookie di Better Auth rimasto senza nome avrebbe la forma `better-auth.<nome>`: si controlla che ogni cookie di Better Auth inizi con `__Host-`;
- `context.cookies('http://app.localhost:3000')` restituisce i cookie `Secure` grazie a `isLocalHostname` in `cookieMatchesURL` (`coreBundle.js` r. 14358-14365 e 14381-14383): l'asserzione proposta funziona.

**Per la specifica.** Nota da aggiungere alla riga 107, al posto del [VERIFICA] aperto (testo proposto; la frase su `attributes: { secure: true }` è armonizzata con il punto 3):

> [VERIFICA] risolto (Chromium 159.0.8154.6 di `@playwright/test` 1.65.1; better-auth 1.7.27 con better-call 1.4.6). Chromium accetta i cookie `__Host-` con `Secure` impostati da `http://app.localhost:3000` e `http://admin.localhost:3000`, e li rimanda su HTTP. Il motivo è che tratta ogni `*.localhost` come origine affidabile (`ProvisionalAccessScheme` dà `kTrustworthy`, `net/cookies/cookie_util.cc`).
>
> Il prefisso richiede anche `Path=/` scritto nel Set-Cookie e nessun `Domain`. better-call li impone da sé ai nomi `__Host-` (`resolveCookie`: `secure: true`, `path: '/'`, `domain` tolto): per i cookie che scrive better-call `attributes: { secure: true }` è ridondante, ma resta, perché gli header di scadenza costruiti dal progetto leggono `ctx.context.authCookies.*.attributes` (vedi la nota su `createCookieGetter`).
>
> In sviluppo e in CI i nomi hanno quindi il prefisso `__Host-` come in produzione, senza configurazioni diverse per ambiente. Il test di `getCookies` con la configurazione di produzione resta. Negli e2e di ACC-T03 si controlla con `context.cookies()` che i cookie arrivino con quel nome.
>
> Nei test, un cookie `__Host-` si aggiunge con `context.addCookies` usando `domain`, `path: '/'` e `secure: true`, non `url: 'http://...'`: con l'URL Playwright imposta `secure: false` e Chromium risponde «Invalid cookie fields».

**Resta da fare nel compito.**
- In ACC-T01: annotare l'esito e tenere i nomi `__Host-` in tutti gli ambienti. Non serve una prova nel browser.
- In ACC-T03 arriva la conferma dal vivo, con il primo login e2e su `app`, nella gabbia:
  - prerequisito, nel terminale dell'utente: `pnpm exec playwright install chromium`;
  - comando, da solo nella riga: `bash .claude/hooks/gabbia.sh test:e2e tests/e2e/<file del login>.spec.ts`;
  - il login lo fa il browser: dal modulo, oppure con `fetch` dentro una pagina di `app.localhost`; non con `page.request.post(...)`;
  - `await context.cookies('http://app.localhost:3000')` contiene `__Host-ba.session_token` (e, se attiva, `__Host-ba.session_data`) con `secure: true`, `path: '/'`, `domain: 'app.localhost'` e `httpOnly: true`; ogni cookie di Better Auth inizia con `__Host-` (nessun `better-auth.<nome>`);
  - una pagina protetta si apre da autenticati: il cookie `Secure` torna su HTTP;
  - stesse asserzioni su `admin.localhost`;
  - se il cookie mancasse, si guarda il Set-Cookie della risposta (`response.headersArray()`): deve avere `Path=/` e `Secure`, e niente `Domain`. Facoltativo: con `context.newCDPSession(page)` e `Network.enable`, `Network.responseReceivedExtraInfo` deve avere `blockedCookies` vuoto.

### 5. Hook `session.create.before`, rotazioni comprese <!-- 1:111#1 -->

**Domanda** (03, riga 111: «`databaseHooks.session.create.before` (verificato in Better Auth 1.7.18, [VERIFICA] sul punto di aggancio risolto)»). Il punto era già risolto su 1.7.18: qui si ricontrolla. Sulla versione installata è ancora il punto di aggancio per completare la sessione prima della scrittura, rotazioni comprese? Riceve la sessione che sta per essere scritta e accetta come ritorno `{ data: { ...session, kind, originHost, rememberMe, authenticatedAt } }`?

**Esito.** Sì, in 1.7.27 come in 1.7.18.
- Ogni sessione nasce da `internalAdapter.createSession`, che prepara i dati e chiama `createWithHooks(data, 'session')`. Né better-auth né `@better-auth/passkey` 1.7.27 scrivono sessioni con `adapter.create` diretto. L'hook gira quindi per ogni creazione, rotazioni comprese: anche `/two-factor/enable`, `/two-factor/disable`, `verify-totp` e `verify-otp` usano `ctx.context.internalAdapter.createSession`.
- Ogni hook `create.before` riceve `(actualData, context)`, con `context = tryGetCurrentAuthEndpointContext()` (punto 6).
- Se l'hook restituisce `false`, la creazione si annulla: `createSession` restituisce `null` e l'endpoint finisce con un errore.
- Se restituisce un oggetto con `data`, i dati diventano `{ ...actualData, ...result.data }`. È una fusione, mentre la documentazione dice «replace»; con `{ data: { ...session, … } }` il risultato è lo stesso.
- Tipo: `before?: (session: Session & Record<string, unknown>, context: GenericEndpointContext | null) => Promise<boolean | void | { data: Optional<Session> & Record<string, any> }>`. Il ritorno previsto dalla specifica è ammesso; la funzione dev'essere `async`.
- La sessione ricevuta contiene `ipAddress` e `userAgent` della richiesta; nelle rotazioni, i campi della sessione passata come terzo argomento tranne `id`; `expiresAt`, `userId`, `token`, `createdAt` e `updatedAt` ricalcolati; i `defaultValue` dei campi aggiuntivi.
- Ordine: prima gli hook `databaseHooks` restituiti dall'`init()` dei plugin, nell'ordine dei plugin, poi quelli di primo livello.

**Prove.**
- `better-auth@1.7.27:dist/db/with-hooks.mjs` r. 7-22 (`createWithHooks`: `if (result === false) return null`; `actualData = { ...actualData, ...result.data }`).
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 278-340 (`createSession`: r. 285-309 i dati, con `const { id: _, ...rest } = override || {}`; r. 340 `createWithHooks(data, "session", …)`).
- `better-auth@1.7.27:dist/context/helpers.mjs` r. 22-25 e 43-45 (prima gli hook dei plugin, poi quelli di primo livello).
- `@better-auth/core@1.7.27:dist/types/init-options.d.mts` r. 1331-1340 (tipo di `session.create.before`).
- Chiamate a `createSession(` nel dist 1.7.27: in better-auth `sign-in.mjs:355`, `update-user.mjs:177`, `two-factor/index.mjs:174, 198, 283`, `totp/index.mjs:175`, `otp/index.mjs:196`, `verify-two-factor.mjs:33`, `test-utils/auth-helpers.mjs:6`; in passkey `index.mjs:495, 594`. Nessun `create({ model: "session" … })`.
- Sorgente al tag `v1.7.27`: `packages/better-auth/src/db/with-hooks.ts`; `packages/better-auth/src/db/internal-adapter.ts` (`createSession`); `packages/better-auth/src/context/helpers.ts` (`runPluginInit`).
- Documentazione al tag `v1.7.27`: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/database.mdx r. 884 («If the hook returns `false`, the operation will be aborted. And If it returns a data object, it'll replace the original payload.»).
- Confronto dei tarball: `with-hooks.mjs` da 1.7.18 a 1.7.27 cambia solo nei commenti, da 1.7.27 a 1.7.28 solo in `deleteWithHooks` e `deleteManyWithHooks`. In `createSession`, fra 1.7.18 e 1.7.27, cambia solo la scrittura nello storage secondario (`setActiveSessionReferences`), che il progetto non usa; in 1.7.28 non cambia.

**Verifica indipendente.** Confermato, sul sorgente al tag `v1.7.27` e sul dist, con una ricerca di tutte le chiamate a `createSession` e a `.create(`. Precisazioni minori, già nella nota qui sotto:
- nelle rotazioni anche `ipAddress` e `userAgent` vengono dalla sessione vecchia, perché `...rest` segue quelli della richiesta; `userId` viene riscritto;
- con `false`, sign-in, change-password, verify-two-factor e passkey lanciano un `APIError`; nelle rotazioni del plugin `twoFactor` si arriva invece a un `TypeError` in `setSessionCookie`, che resta comunque un errore.

**Per la specifica.** Nota da aggiungere alla riga 111 (testo proposto, con le precisazioni della verifica):

> Verificato anche su better-auth 1.7.27 (`dist/db/with-hooks.mjs` righe 7-22, `dist/db/internal-adapter.mjs` righe 278-340), senza cambiamenti da 1.7.18. Ogni sessione nasce da `internalAdapter.createSession` → `createWithHooks(data, 'session')`, rotazioni comprese: né better-auth né `@better-auth/passkey` scrivono sessioni con `adapter.create` diretto. L'hook riceve `(session, ctx)`, dove `ctx` è lo stesso valore di `tryGetCurrentAuthEndpointContext()`, e deve essere `async`. `false` annulla la creazione; `{ data }` viene fuso con i dati (`{ ...dati, ...data }`). Nelle rotazioni l'argomento `session` contiene già i campi della sessione vecchia, compresi `ipAddress` e `userAgent`: `createSession` copia l'oggetto passato come terzo argomento tranne `id`, poi riscrive `userId`, ricalcola `expiresAt`, `token`, `createdAt` e `updatedAt` e riapplica i `defaultValue`. Gli hook `databaseHooks` dei plugin (da `init()`) girano prima di quelli di primo livello.

**Resta da fare nel compito.**
- Ricontrollare sulla versione installata: 1.7.28 non tocca `createSession`, e in `with-hooks.mjs` cambia solo la cancellazione.
- Il test di ACC-T01 prova i campi impostati dall'hook; quelli di ACC-T03 le rotazioni.
- Nei test le sessioni non si creano con gli helper del plugin `testUtils` (vedi «Altre scoperte»).

### 6. `tryGetCurrentAuthEndpointContext`: nome e valore fuori da un endpoint <!-- 1:111#2 1:128#1 -->

**Domanda** (03, riga 111: «`@better-auth/core/context` (restituisce `null` invece di lanciare se l'hook gira fuori da un endpoint, …) [VERIFICA: nome dell'export in `@better-auth/core` 1.7.18]»; stessa domanda alla riga 128: «`tryGetCurrentAuthEndpointContext()` di `@better-auth/core/context`, che fuori da un endpoint restituisce `null` invece di lanciare [VERIFICA: nome dell'export in `@better-auth/core` 1.7.18]»). La funzione che restituisce il contesto dell'endpoint corrente si chiama `tryGetCurrentAuthEndpointContext` ed è esportata da `@better-auth/core/context`? Fuori da un endpoint restituisce `null` invece di lanciare, per esempio negli hook del database chiamati da un route handler del progetto con `internalAdapter`? Dentro gli hook del database il contesto espone `path`, `headers`, `body` e `context.session`?

**Esito.** Nome ed export sono giusti. Fuori da un endpoint, però, il valore è `undefined`, non `null`. Identico in 1.7.18.
- `tryGetCurrentAuthEndpointContext()` restituisce `endpointContextAsyncStorage?.getStore()`: fuori da `runWithEndpointContext` vale `undefined` e non lancia. Il tipo è `AuthEndpointContext | undefined`. Lancia solo `getCurrentAuthEndpointContext`.
- È esportata da `@better-auth/core/context` (`exports["./context"]` del `package.json`).
- L'hook del database riceve lo stesso valore come secondo argomento. Il tipo dice `GenericEndpointContext | null`, ma a runtime, fuori da un endpoint, vale `undefined`: un controllo `=== null` sarebbe un errore.
- Dentro il gestore di un endpoint (`createAuthEndpoint` lo esegue in `runWithEndpointContext`) il contesto è quello interno di better-call:
  - `path`: il percorso dichiarato dell'endpoint, per esempio `/sign-in/email`, senza `/api/auth`;
  - `headers`: copia degli header della richiesta o della chiamata `auth.api.*`; `undefined` se la chiamata non li passa;
  - `body`: il corpo validato dallo schema dell'endpoint;
  - `request`: solo nelle richieste HTTP;
  - `context`: la copia per richiesta di `AuthContext` creata dal dispatch, con `session` (`{ session, user }` oppure `null`), `newSession` e ciò che gli hook vi scrivono.
- Se l'operazione sul database parte da un hook `before` o `after`, il contesto è quello del dispatch: stessi `path` e `context`, ma `body` non validato.

**Prove.**
- `@better-auth/core@1.7.27:dist/context/endpoint-context.mjs` r. 21-27 («Returns the current auth endpoint context, or `undefined` when called outside of `runWithEndpointContext`»).
- `@better-auth/core@1.7.27:dist/context/global.mjs` r. 32-33 (`endpointContextAsyncStorage?.getStore()`).
- `@better-auth/core@1.7.27:dist/context/endpoint-context.d.mts` r. 5-6 e 18 (`tryGetCurrentAuthEndpointContext(): AuthEndpointContext | undefined`).
- `@better-auth/core@1.7.27:package.json` r. 53-56 (`"./context"` → `dist/context/index.mjs`).
- `@better-auth/core@1.7.27:dist/api/index.mjs` r. 52-57 (`wrapEndpointHandler` → `runWithEndpointContext(context, () => handler(context))`).
- `better-auth@1.7.27:dist/api/dispatch.mjs` r. 215-225 (contesto interno: `path: endpoint.path`, copia degli `headers`, `session: … ?? null`).
- `better-call@1.4.6:dist/context.mjs` r. 16-26 (`body`, `path`, `context`, `headers`, `request`).
- `better-auth@1.7.27:dist/db/with-hooks.mjs` r. 8 e 17 (lo stesso valore passato all'hook).
- Sorgente al tag `v1.7.27`: `packages/core/src/context/endpoint-context.ts`, `global.ts` e `index.ts`; `packages/core/src/api/index.ts` (`wrapEndpointHandler`); `packages/better-auth/src/api/dispatch.ts` r. 361-373, 382 e 422.
- Confronto dei tarball: `dist/context/*` di core da 1.7.18 a 1.7.27 cambia solo nei commenti, nell'ordine degli import e nella costante di versione; `exports` invariato. In core 1.7.28 `context/endpoint-context` e `api/index` non cambiano.

**Verifica indipendente.** Confermato, compresa la correzione `null` → `undefined` e i campi del contesto. Il verificatore ha notato che anche la riga 128 dice «restituisce `null`», e che correggere le due righe è utile proprio perché un controllo `=== null` sarebbe un errore.

**Per la specifica.** Correzione alle righe 111 e 128:
- riga 111: «(restituisce `null` invece di lanciare se l'hook gira fuori da un endpoint, …)» diventa «(restituisce `undefined` invece di lanciare se l'hook gira fuori da un endpoint, …)»;
- riga 128: «che fuori da un endpoint restituisce `null` invece di lanciare» diventa «che fuori da un endpoint restituisce `undefined` invece di lanciare».

Nota da aggiungere alla riga 111 (testo proposto):

> Verificato in `@better-auth/core` 1.7.27, identico in 1.7.18: la funzione si chiama `tryGetCurrentAuthEndpointContext` ed è esportata da `@better-auth/core/context`. Fuori da un endpoint restituisce `undefined`, non `null`, e non lancia; lancia solo `getCurrentAuthEndpointContext`. Lo stesso valore arriva all'hook come secondo argomento: `session.create.before(session, ctx)` è tipizzato `GenericEndpointContext | null`, ma fuori da un endpoint a runtime vale `undefined`. I controlli si scrivono quindi `if (!ctx)` oppure `ctx == null`, mai `=== null`.
>
> Dentro il gestore di un endpoint il contesto espone:
> - `path`: percorso dell'endpoint senza `/api/auth`;
> - `headers`: quelli della richiesta o della chiamata `auth.api.*`, `undefined` se non passati;
> - `body`: validato dallo schema dell'endpoint;
> - `request`: solo nelle richieste HTTP;
> - `context.session`: `{ session, user } | null`.
>
> Negli hook `before` e `after` il contesto è quello del dispatch, con lo stesso `path` e `context` ma `body` grezzo.

**Resta da fare nel compito.**
- Nel piano di ACC-T01: applicare la correzione alle righe 111 e 128 e ricontrollare `dist/context/endpoint-context.mjs` sulla versione installata.
- Nel codice, i controlli si scrivono `if (!ctx)` oppure `ctx == null`, mai `=== null`.
- Aggiungere un test unitario dell'hook chiamato senza contesto: deve lanciare.

### 7. Plugin e `@better-auth/core` come dipendenza diretta <!-- 00:15#1 -->

**Domanda** (00, riga 15: «[VERIFICA] nomi e pacchetti dei plugin sulla versione installata; `@better-auth/core` con la stessa versione esatta di `better-auth`, aggiornati insieme»). Sulla versione installata i plugin hanno i nomi e i pacchetti previsti da 00 §1: `twoFactor` incluso in `better-auth`, `passkey` nel pacchetto separato `@better-auth/passkey`, `isPasswordCompromised` del plugin ufficiale `haveIBeenPwned`? `@better-auth/core` è una dipendenza diretta con la stessa versione esatta di `better-auth`, da aggiornare insieme?

**Esito.** Sì, sui pacchetti pubblicati 1.7.27; la 1.7.28 ha la stessa struttura. Risolto con una riserva: che resti una sola copia dei pacchetti si vede solo dopo l'installazione.
- `twoFactor` sta in `better-auth`: si importa da `better-auth/plugins` (anche da `better-auth/plugins/two-factor`), id `two-factor`. Il client `twoFactorClient` si importa da `better-auth/client/plugins`.
- `passkey` non sta più in `better-auth`: nessuno dei 471 file del pacchetto ha «passkey» nel nome. Lo esporta `@better-auth/passkey`: da `.` esce `passkey` (id `passkey`), da `./client` esce `passkeyClient`.
- `haveIBeenPwned` e `isPasswordCompromised` si importano da `better-auth/plugins` e anche da `better-auth/plugins/haveibeenpwned`; la documentazione usa il secondo percorso.
- `better-auth` 1.7.27 dichiara `@better-auth/core` "1.7.27" (versione esatta), `better-call` "1.4.6", `@better-auth/utils` "0.5.1" e `@better-fetch/fetch` "1.3.3".
- `@better-auth/core` 1.7.27 dipende solo da `zod` e `@standard-schema/spec`. I suoi peer sono `better-call ~1.4.5`, `@better-auth/utils ^0.4.2 || ^0.5.0`, `@better-fetch/fetch 1.3.3`, `jose ^6.1.0`, `kysely ^0.28.5 || ^0.29.0`, `nanostores ^1.0.1` e, opzionale, `@opentelemetry/api ^1.9.0`.
- `@better-auth/passkey` 1.7.27 ha come peer `better-auth ^1.7.27`, `@better-auth/core ^1.7.27`, `better-call ~1.4.5`, `@better-auth/utils`, `@better-fetch/fetch 1.3.3` e `nanostores ^1.0.1`.
- Le versioni del progetto soddisfano i peer opzionali di `better-auth` (`drizzle-orm`, `drizzle-kit`, `next`, `pg`, `react`, `vitest`).
- Da `@better-auth/core/context` la radice di `better-auth` riesporta solo `getCurrentAdapter`: `tryGetCurrentAuthEndpointContext` e `runWithTransaction` non sono esportate da nessun punto d'ingresso di `better-auth`. `better-auth/api` riesporta `getIP` ma non `normalizeIP`. La radice di `@better-auth/core`, a runtime, è `export {}`. Quindi `tryGetCurrentAuthEndpointContext` si importa solo da `@better-auth/core/context`. Esiste anche `@better-auth/core/utils/ip`, con `getIP` e `normalizeIP` (`exports["./utils/*"]`).
- Il pnpm del progetto non ha impostazioni di hoisting proprie: valgono `nodeLinker: isolated` e `publicHoistPattern: []`. Una dipendenza solo transitiva non si risolve da `src/`, quindi la dipendenza diretta serve. Va alla stessa versione esatta perché `better-auth` fissa `@better-auth/core` esattamente: con un'altra versione ci sarebbero due copie. Anche `@better-auth/passkey` conviene fissarlo alla stessa versione esatta.
- Riserva (dedotta, da confermare dopo l'installazione): `autoInstallPeers` è attivo per impostazione predefinita e sceglie la versione più alta compatibile con il peer. Oggi coincide con quella fissata da `better-auth` (`better-call` 1.4.6 e `@better-auth/utils` 0.5.1 sono anche le ultime), quindi dovrebbe restare una sola istanza. Una futura patch di `better-call` non ancora adottata da `better-auth` potrebbe invece crearne due: è il caso che la 1.7.28 corregge con la PR #12905, perché fino alla 1.7.27 due copie di `@better-auth/core` facevano sparire in silenzio il controllo dello schema di Drizzle.

**Prove.**
- `better-auth@1.7.27:dist/plugins/index.mjs` r. 29, 48 e 50 (export di `haveIBeenPwned`, `isPasswordCompromised`, `twoFactor`, `twoFactorClient`).
- `better-auth@1.7.27:package.json` r. 119, 249 e 299 (`exports` `./plugins`, `./plugins/haveibeenpwned`, `./plugins/two-factor`) e r. 495-511 (`dependencies`); elenco dei 471 file del tarball.
- `@better-auth/passkey@1.7.27:package.json` r. 30 e 35 (`exports` `.` e `./client`) e r. 62-68 (`peerDependencies`); `dist/index.mjs` r. 880 e 902; `dist/client.mjs` r. 205.
- `@better-auth/core@1.7.27:package.json` r. 53 e 68 (`exports` `./context` e `./utils/*`) e r. 183-193 (`peerDependencies`); `dist/context/index.mjs` r. 5; `dist/utils/ip.mjs` r. 245; `dist/index.mjs` (`export {};`).
- `better-auth@1.7.27:dist/index.mjs` r. 7-19 (`getCurrentAdapter`, `export * from "@better-auth/core"`) e `dist/api/index.mjs` r. 25 (`getIP`).
- Progetto: `package.json` (`packageManager` `pnpm@12.18.0`); `pnpm-workspace.yaml` (solo `saveExact`, `engineStrict`, `allowBuilds`); nessun `.npmrc`; `node_modules/.modules.yaml` r. 1198-1211 (`hoistPattern: ["*"]`, `nodeLinker: isolated`, `publicHoistPattern: []`).
- Documentazione di pnpm (github.com/pnpm/pnpm.io): `docs/settings/peer-dependencies.md`, §autoInstallPeers («Default: true … The version picked is the highest one satisfying the peer range»); `docs/settings/node-modules.md` r. 410-418 e 440-449 (`hoistPattern`, `publicHoistPattern`).
- PR #12502 (in 1.7.24: i pacchetti con `better-call` come peer, fra cui core e passkey, passano a `~1.4.5`) e PR #12905 (in 1.7.28: «When a project resolves two copies of `@better-auth/core` … the Drizzle schema check silently disappeared»).
- Registro npm, dist-tags del 24/11/2026 (https://registry.npmjs.org/-/package/better-auth/dist-tags): `latest` 1.7.28 per `better-auth`, `@better-auth/core` e `@better-auth/passkey`; `beta` 1.8.0-beta.11. In 1.7.28 `better-auth` fissa `@better-auth/core` "1.7.28" e `better-call` "1.4.6"; passkey ha peer `^1.7.28`.
- Documentazione al tag `v1.7.27`: `docs/content/docs/plugins/passkey.mdx` r. 17-33 e 66 (`npm install @better-auth/passkey`, `import { passkey } from "@better-auth/passkey"`, `passkeyClient` da `@better-auth/passkey/client`); `docs/content/docs/plugins/2fa.mdx` r. 33 e 74.
- Confronto da 1.7.18 a 1.7.27: nomi, pacchetti ed export dei plugin invariati; `better-auth` passa da `better-call` 1.4.5 a 1.4.6; il peer `better-call` di core e passkey passa da `1.4.5` esatto a `~1.4.5`; i peer di passkey passano da `^1.7.18` a `^1.7.27`.

**Verifica indipendente.** Confermato, per altre strade (sorgente e documentazione al tag `v1.7.27`, registro npm, configurazione pnpm del progetto, documentazione di pnpm, tarball 1.7.18, 1.7.27 e 1.7.28), compresi i numeri di riga. Precisazioni che non cambiano il verdetto:
- «`better-auth` non riesporta `@better-auth/core/context`» era troppo netto, perché la radice riesporta `getCurrentAdapter`. L'esito qui sopra e il testo proposto usano già la formula precisata;
- `dist/plugins/index.mjs` è identico fra 1.7.18 e 1.7.27; le differenze di import stanno in `index.d.mts`;
- nel progetto `@opentelemetry/api@1.10.0` è già risolto (da `drizzle-orm`, `next`, `pg-boss` e `vitest`) e soddisfa il peer opzionale `^1.9.0` di core;
- per controllare che ci sia una sola istanza bisogna confrontare nel `pnpm-lock.yaml` la chiave intera, con i suffissi dei peer (`@better-auth/core@1.7.28(…)`), non solo il numero di versione.

**Per la specifica.** Nota da aggiungere alla riga 15 di 00 (testo proposto, con la formula precisata dalla verifica):

> [VERIFICA] risolto sui pacchetti pubblicati 1.7.27. La 1.7.28, uscita il 24/11/2026 e ora ultima 1.7.x, ha la stessa struttura.
>
> `twoFactor` si importa da `better-auth/plugins` (anche da `better-auth/plugins/two-factor`); il client `twoFactorClient` da `better-auth/client/plugins`. `passkey` sta solo in `@better-auth/passkey`; il client `passkeyClient` si importa da `@better-auth/passkey/client`. `haveIBeenPwned` e `isPasswordCompromised` si importano da `better-auth/plugins` (anche da `better-auth/plugins/haveibeenpwned`).
>
> `better-auth` dichiara `@better-auth/core` con la propria versione esatta. Da `@better-auth/core/context` riesporta solo `getCurrentAdapter`: `tryGetCurrentAuthEndpointContext` e `runWithTransaction` non sono esportate da nessun punto d'ingresso di `better-auth`. Il pnpm del progetto ha `nodeLinker: isolated` e `publicHoistPattern: []`, quindi la dipendenza diretta è necessaria e va dichiarata alla stessa versione esatta.
>
> `@better-auth/passkey` ha come peer `better-auth` e `@better-auth/core` con `^` sulla propria versione: anche lui si fissa alla stessa versione esatta, e i tre pacchetti si aggiornano sempre insieme.
>
> Dopo l'installazione `pnpm why @better-auth/core` e `pnpm why better-call` devono mostrare una sola istanza. Se ne mostrano due (il peer `better-call ~1.4.5` risolto a una patch diversa da quella fissata da `better-auth`), si propone una correzione di 00 §1: dichiarare `better-call` alla versione esatta usata da `better-auth`.

**Resta da fare nel compito.**
- In ACC-T01: installare `better-auth` e `@better-auth/core` alla stessa versione esatta (oggi l'ultima 1.7.x è la 1.7.28).
- Dopo l'installazione: `pnpm why @better-auth/core` e `pnpm why better-call`, oppure il `pnpm-lock.yaml` letto sulla chiave intera con i suffissi dei peer, devono mostrare una sola istanza. Annotare l'esito nella specifica.
- In ACC-T03: installare `@better-auth/passkey` alla stessa versione e ripetere il controllo.

## Altre scoperte

Scoperte fatte durante le verifiche che toccano ACC-T01. Per ognuna è scritto se una verifica indipendente l'ha ricontrollata.

1. **È uscita la 1.7.28.** `better-auth`, `@better-auth/core` e `@better-auth/passkey` 1.7.28 sono uscite il 24/11/2026 e sono `latest`. L'«ultima 1.7.x» che il piano di ACC-T01 installerà è quindi la 1.7.28, non la 1.7.27.
   - Sui file dei punti di questo documento non cambia nulla: `utils/url.mjs`, `context/helpers.mjs`, `context/create-context.mjs`, `auth/base.mjs`, `api/to-auth-endpoints.mjs`, `api/dispatch.mjs`, `api/routes/sign-up.mjs`, `dist/cookies/*`, `plugins/index`, `plugins/haveibeenpwned`, i tipi di core; in passkey cambia solo il numero di versione. `better-call` resta 1.4.6, `better-auth` fissa `@better-auth/core` "1.7.28" e passkey ha peer `^1.7.28`.
   - Cambiano, fuori dai punti: in `internal-adapter.mjs`, `deleteUser` (in transazione), `findSession` e `findSessions` con `secondaryStorage`, e `deleteUserSessions`, che ora fallisce se non riesce a pulire `secondaryStorage` (#12858); in `with-hooks.mjs`, `deleteWithHooks` e `deleteManyWithHooks`; `/revoke-session` risponde `{ status: false }` se la sessione sopravvive; `/delete-user` risponde `FAILED_TO_DELETE_USER` se l'utente sopravvive; `generate-backup-codes` legge la sessione dal database; nuovo file `db/verification.mjs`; altre parti di core e plugin che il progetto non usa. In core, gli hook dopo il commit di `runWithTransaction` (#12806): quelli accodati con un proprio `onError` girano anche dopo un fallimento precedente, e il primo errore si rilancia a fine coda; già in 1.7.27 un errore si propagava, saltando gli hook successivi. `/change-password` non cambia. Il progetto non usa `secondaryStorage`.
   - Prove: registro npm, dist-tags del 24/11/2026 (https://registry.npmjs.org/-/package/better-auth/dist-tags); release GitHub v1.7.28, pubblicata il 2026-11-24 alle 15:09 UTC, con i pacchetti npm pubblicati fra le 15:13 e le 15:16 UTC; confronto dei tarball 1.7.27 e 1.7.28; note di rilascio v1.7.28 (#12806, #12858, #12905), che non parlano di `baseURL`, registrazione, recupero password o `storeIdentifier`.
   - Verifica: ricontrollata dai verificatori dei punti 1, 3, 5, 6 e 7, ognuno sui file del proprio punto. Il verificatore del punto 7 ha corretto la descrizione dei cambiamenti di `runWithTransaction` e ha completato l'elenco: qui sopra c'è la versione corretta.

2. **L'adattatore Drizzle non apre transazioni.** In `@better-auth/drizzle-adapter` 1.7.18 e 1.7.27 l'opzione `transaction` vale `false` per impostazione predefinita, e senza transazione core esegue il blocco di `runWithTransaction` così com'è. Con l'adattatore della riga 187, `drizzleAdapter(db, { provider: 'pg', camelCase: true })`, nessun `runWithTransaction` di Better Auth apre una transazione.
   - Non sono quindi atomici, per esempio: i passi di `/sign-up/email`; `/change-password` con `revokeOtherSessions`; `/passkey/verify-registration` con sessione; il reset, dove consumo del token, revoca delle sessioni e nuova password sono istruzioni separate; `createUser` più `linkAccount` di `invites/accept` (ACC-T06). In quest'ultimo caso un errore fra i due passi lascerebbe un utente senza account `credential`: il nuovo tentativo finirebbe nel 401 «entra e riprova» del passo 2, senza una password da usare. Il monouso del token resta atomico: `consumeOne` su PostgreSQL è un solo `DELETE … RETURNING`.
   - Da decidere nel piano di ACC-T01 (aggiungere `transaction: true` nell'unica funzione di `src/server/db/auth-adapter.ts`: è una correzione di 00 r. 120 e di 03 r. 93 e 187, che fissano l'adattatore a `drizzleAdapter(db, { provider: 'pg', camelCase: true })`) oppure in quello di ACC-T06 (compensazione).
   - Prove: `@better-auth/drizzle-adapter@1.7.27:dist/index.d.mts` r. 35-41 («@default false») e `dist/index.mjs` r. 565 (`transaction: config.transaction ?? false ? … : false`), uguali in 1.7.18; `@better-auth/core@1.7.27:dist/db/adapter/factory.mjs` r. 426 (`createAsIsTransaction(adapter)`); in 1.7.28 il commento di `queueAfterTransactionHook` («When the adapter has no real transaction (`transaction: false`)…»); documentazione email-password al tag `v1.7.27`: «The Drizzle and Prisma adapters use transactions only when you pass `transaction: true`».
   - Verifica: confermata dalla verifica indipendente di ACC-T06 (acc-t06.md, «Altre scoperte», «Transazioni dell'adattatore Drizzle»). Quella verifica aggiunge che `transaction: true` contraddice 00 r. 120 («l'adattatore è **sempre** `drizzleAdapter(db, { provider: 'pg', camelCase: true })`») e 03 r. 93 e 187: sceglierlo vuol dire correggere la specifica e la costituzione, non solo decidere nel piano.

3. **Gli helper del plugin `testUtils` falliscono con l'hook della sessione.** Gli helper creano sessioni fuori da ogni endpoint: `createSession` chiama `ctx.internalAdapter.createSession(opts.userId, false, campi, true)`. Con l'hook `session.create.before` che lancia quando manca il contesto (riga 111), falliscono `ctx.test.login()`, `getAuthHeaders()` e `getCookies()` del plugin. È un'altra cosa rispetto a `getCookies` di `dist/cookies/index.mjs`, usata nel test dei nomi `__Host-`, che costruisce solo le definizioni dei cookie.
   - Nei test di ACC-T01 e ACC-T03 le sessioni vanno create in uno di questi modi: con gli endpoint veri; con un INSERT diretto, come la specifica fa già per `fromInvite`; dentro `runWithEndpointContext({ path, headers, context }, fn)`, esportata da `@better-auth/core/context`.
   - Prove: `better-auth@1.7.27:dist/plugins/test-utils/auth-helpers.mjs` r. 4-7; sorgente al tag `v1.7.27`, `packages/better-auth/src/plugins/test-utils/auth-helpers.ts` (`return ctx.internalAdapter.createSession(opts.userId, false, additionalFields, true)`).
   - Verifica: confermata dal verificatore del punto 5.

4. **Campi aggiuntivi della sessione e `defaultValue`.** `getFields(options, 'session', 'input')` include tutti i campi aggiuntivi e quelli dei plugin, anche quelli con `input: false`. Un `defaultValue` verrebbe quindi davvero riapplicato da `createSession` nelle rotazioni: la regola «senza `defaultValue`» delle righe 104 e 111 è giusta. L'adattatore scrive i campi `input: false` impostati dall'hook, ma scarta le chiavi non dichiarate nello schema della sessione: un campo che l'hook imposta senza averlo dichiarato non arriva al database.
   - Prove: `better-auth@1.7.27:dist/db/schema.mjs` r. 6-23 (`getFields`); sorgente al tag `v1.7.27`, `packages/better-auth/src/db/schema.ts` (`getSessionDefaultFields` → `getFields(options, 'session', 'input')`); `@better-auth/core@1.7.27:dist/db/adapter/factory.mjs` r. 102-115 (`transformInput`, che scorre solo i campi dello schema).
   - Verifica: confermata dal verificatore del punto 5.

5. **Più copie di `@better-auth/core` condividono il contesto.** Il deposito del contesto dell'endpoint sta in `globalThis[Symbol.for('better-auth:global')]`, condiviso fra copie diverse di `@better-auth/core`. La regola della specifica (core alla stessa versione esatta di `better-auth`) resta giusta per i tipi e per avere una sola copia: con due copie, fino alla 1.7.27, spariva in silenzio il controllo dello schema di Drizzle (punto 7).
   - Prove: `@better-auth/core@1.7.27:dist/context/global.mjs` r. 2; sorgente al tag `v1.7.27`, `packages/core/src/context/global.ts` (`const symbol = Symbol.for('better-auth:global')`).
   - Verifica: confermata dal verificatore del punto 6.

6. **`passkeyId` dopo `/change-password`.** Su `/change-password` Better Auth crea la sessione nuova senza passare la vecchia, e secondo la riga 111 l'hook copia solo `kind`, `authenticatedAt` e `rememberMe`. Una sessione `passkey` di un amministratore della piattaforma su `app` rinasce quindi con `passkeyId` NULL, e la variante amministratore di ACC-008 («un `passkeyId` nullo non vale») la rifiuta fino al login successivo. Nelle rotazioni vere, invece, `createSession` copia tutti i campi della sessione passata, `passkeyId` compreso.
   - Proposta della ricerca: su `/change-password` l'hook copia anche `passkeyId`, con lo stesso controllo `previous.userId === data.userId`. Riguarda la regola di copia dell'hook, che nasce in ACC-T01; l'effetto si vede da ACC-T03, quando arrivano le passkey. Se si accoglie, va ritoccata anche la riga 104, che dice `passkeyId` «scritto solo dal `hooks.after` di `sessionPolicy` su `/passkey/verify-authentication`».
   - Prove: `better-auth@1.7.27`, `update-user.mjs` r. 177 (`createSession` senza la sessione vecchia); `dist/db/internal-adapter.mjs` r. 285 e 296 (copia dei campi della sessione passata, tranne `id`).
   - Verifica: confermata dalla verifica indipendente di ACC-T03 (acc-t03.md, «Altre scoperte», n. 8), che giudica coerente anche la proposta. La verifica del punto 5 conferma inoltre che `createSession` copia i campi della sessione passata tranne `id`, ed elenca la chiamata di `update-user.mjs:177`.

7. **`better-call` 1.4.6 e l'`APIError` dell'hook `before`.** `better-auth` 1.7.27 dipende esattamente da `better-call` 1.4.6; la 1.7.18 dipendeva da 1.4.5. La 1.4.6 porta due correzioni: #229, che conserva ogni `Set-Cookie` dei middleware `use` di un endpoint (prima ne restava solo l'ultimo); #230, che accetta richieste senza corpo e senza `Content-Type`. Non cambia il caso di un hook `before` che lancia: il router risponde con `toResponse(error)`, che usa solo `error.headers`. La scelta della riga 113 per l'hook `before` di `sessionPolicy` (header di scadenza dei cookie passati come terzo argomento di `APIError`, niente `ctx.setCookie` prima del `throw`) regge quindi anche su 1.7.27.
   - Prove: `better-call@1.4.6`, `context.mjs` r. 95 (`copyHeaders`), `router.mjs` r. 93, `to-response.mjs` r. 127-131.
   - Verifica: confermata dalla verifica indipendente di ACC-T03 (acc-t03.md, «Altre scoperte», n. 13).

8. **`getSession` in 1.7.27 (#12459).** `getSession` azzera `ctx.context.session` all'inizio e lo assegna solo per una sessione valida e non scaduta; `getSessionFromCtx` restituisce subito `ctx.context.session` se è già presente. Per l'hook `before` di `sessionPolicy`, che carica la sessione da sé (riga 113), il risultato non cambia. Su `/get-session`, però, l'endpoint scarta la sessione caricata dall'hook e la rilegge.
   - Prove: `better-auth@1.7.27`, `session.mjs` r. 36 e 167 (`getSession`), r. 249-250 (`getSessionFromCtx`).
   - Verifica: non ricontrollata come scoperta a sé. La verifica di ACC-T03 (acc-t03.md, punto 2) conferma che la #12459 porta in `get-session` l'azzeramento di `ctx.context.session`.

Le scoperte sulle chiamate `auth.api.*` con il `baseURL` dinamico, sulla guida `dynamic-base-url.mdx` superata e sul plugin passkey con i jolly sono nel punto 1.
