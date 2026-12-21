# Verifiche anticipate di ACC-T04

Questo file raccoglie gli esiti anticipati dei punti [VERIFICA] e delle affermazioni su una versione di Better Auth che il compito ACC-T04 deve controllare (03 è `specs/03-accesso-ruoli.md`, 01 è `specs/01-fondamenta.md`, 00 è `specs/00-costituzione.md`).

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di `docs/due-postazioni.md`).
- **Versioni controllate:** `better-auth`, `@better-auth/core`, `@better-auth/passkey` e `@better-auth/drizzle-adapter` 1.7.27, letti nei pacchetti del registro npm e nel sorgente GitHub al tag v1.7.27 (Better Auth non è ancora installato nel progetto: lo installa ACC-T01). Il confronto è con 1.7.18, la versione citata dalla specifica. Poi `@better-auth/utils` 0.5.1 e `better-call` 1.4.6 (1.4.5 con better-auth 1.7.18). Già installati nel progetto: `next` 16.4.6, `@playwright/test` 1.65.1 con Chromium 159.0.8154.6, `typescript` 6.0.3, `zod` 4.6.7, `vitest` 5.1.0, Node 24.22.3. Sistema: Ubuntu 26.04.1 su joo; sorgenti di systemd v259 e v255 e di nss-mdns v0.15.1. Oggi sono uscite le 1.7.28 di `better-auth`, `@better-auth/core`, `@better-auth/passkey` e `@better-auth/drizzle-adapter`, già `latest` su npm: è la versione che installerebbe ACC-T01. I punti dicono dove 1.7.28 è stata confrontata; il quadro completo è in «Altre scoperte», n. 14.
- **Come si usano:** il piano di ACC-T04 riporta gli esiti nella specifica e li ricontrolla sulla versione che installa; le correzioni proposte qui non sono ancora nella specifica.

## Riepilogo

| # | Punto | Riga | Esito | Per la specifica |
|---|---|---|---|---|
| 1 | Nome dell'endpoint di recupero password | 03 r. 22 | `POST /request-password-reset`, confermato | nota |
| 2 | Chiave del limite e conteggio di ogni richiesta | 03 r. 22 | confermato: IP più percorso esatto, conta ogni richiesta | nota |
| 3 | Esportazione di `getIP` e `normalizeIP` | 03 r. 27 | confermato: `@better-auth/core/utils/ip` | nota |
| 4 | `*.localhost` e IP visto dal server di sviluppo | 03 r. 28; 01 r. 125 | risolto con riserva: `*.localhost` non è solo IPv4, ma il server vede sempre `127.0.0.1` | da correggere |
| 5 | Token della sessione corrente nelle risposte JSON | 03 r. 34 e r. 116 | in parte: elenco impreciso per `/sign-in/email` e `/change-password` | da correggere |
| 6 | Token di reset in `verification` e hash | 03 r. 76 | confermato | nota |
| 7 | `twoFactorEnabled` decide la richiesta del secondo fattore | 03 r. 79 | confermato | nota |
| 8 | Recupero password: scadenza, identificatore, revoca, `onPasswordReset` | 03 r. 97 | confermato, con tre aggiunte | nota |
| 9 | Forma di `storeIdentifier` e funzione di hash | 03 r. 98 | risolto: SHA-256 in base64url, per prefisso | nota |
| 10 | Regola `'/**'` che restituisce `undefined` | 03 r. 100 e r. 189 | a runtime sì, ma non passa `pnpm typecheck` | da correggere |
| 11 | Prima chiave, jolly e sostituzione in `customRules` | 03 r. 100 | confermato | nota |
| 12 | Limiti propri di Better Auth con `enabled: true` | 03 r. 100 | confermato; elenco della specifica incompleto | nota |
| 13 | Storage su database e pulizia delle righe | 03 r. 100 | confermato, con un dettaglio in più | nota |
| 14 | `updateUser` con `input: false` e filtro `returned: false` | 03 r. 105 | confermato; `recoveryPhone` manca anche nella sessione | nota |
| 15 | Cookie `two_factor` e riga `2fa-<id>` | 03 r. 115 e r. 183 | confermato | nota |
| 16 | `hooks.after` che sostituisce la risposta | 03 r. 116 (e r. 112) | confermato | nota |
| 17 | Forma della risposta di `/list-sessions` | 03 r. 116 | risolto: array al primo livello | nota |
| 18 | Corpo accettato da `/revoke-session` | 03 r. 123 | confermato: solo `{ token }` | nota |
| 19 | `deleteSession` e hook `session.delete` | 03 r. 123 | risolto: passa dagli hook | nota |
| 20 | Prefisso delle righe del dispositivo fidato | 03 r. 183 | risolto: `trust-device-` | nota |

## Punti

### 1. Nome dell'endpoint di recupero password <!-- 1:22#1 -->

**Domanda** (03, riga 22: «massimo 5 ogni 15 minuti a `/request-password-reset` [VERIFICA: nome dell'endpoint nella versione installata]»). Nella versione installata l'endpoint con cui si chiede il recupero della password si chiama ancora `/request-password-reset`? Il nome serve come chiave di `rateLimit.customRules` (5 richieste ogni 900 s), nell'elenco degli endpoint consentiti per host e negli hook di `sessionPolicy`.

**Esito.** Sì. In better-auth 1.7.27 l'endpoint è `POST /request-password-reset`, con corpo `{ email, redirectTo }` (`redirectTo` facoltativo), ed è registrato nel router. Nello stesso file ci sono altri tre percorsi:
- `GET /reset-password/:token`: richiamo del link generato da Better Auth, che reindirizza all'indirizzo di ritorno con `?token=…`, oppure con `?error=INVALID_TOKEN`;
- `POST /reset-password`: imposta la nuova password con il `token`;
- `POST /verify-password`.

Nel nucleo `/forget-password` non esiste più. Resta solo come prefisso nella regola speciale del limitatore e nel plugin email-otp (`/forget-password/email-otp`, deprecato). Di suo `/request-password-reset` ha una regola speciale di 3 richieste ogni 60 s; la chiave esatta `'/request-password-reset'` di `customRules` la sostituisce con 5 ogni 900 s. In 1.7.18 è tutto uguale.

**Prove.**
- `better-auth@1.7.27:dist/api/routes/password.mjs` r. 20-21, 92-93, 129-130 e 167-168: i quattro `createAuthEndpoint` (`"/request-password-reset"` POST, `"/reset-password/:token"` GET, `"/reset-password"` POST, `"/verify-password"`).
- `better-auth@1.7.27:dist/api/index.mjs` r. 132-133: `requestPasswordReset` e `requestPasswordResetCallback` fra gli endpoint del router.
- `better-auth@1.7.27:dist/api/rate-limiter/index.mjs` r. 313-317: seconda regola speciale (`path === "/request-password-reset" || … || path.startsWith("/forget-password") || …`, `window: 60, max: 3`).
- Prova della ricerca (node 24.22.3, copia delle funzioni del limitatore 1.7.27, IP `203.0.113.7`): con la sola chiave `'/request-password-reset'` la regola diventa 900 s e 5 richieste; senza `customRules` resta 60 s e 3 richieste.
- Sorgente GitHub `better-auth/better-auth` al tag v1.7.27: `packages/better-auth/src/api/routes/password.ts` r. 40-63 (corpo `z.object({ email, redirectTo: … .optional() })`), r. 138 (link `${baseURL}/reset-password/${token}?callbackURL=…`), r. 157-237; `src/api/index.ts` r. 231-261 (`baseEndpoints`); `src/api/rate-limiter/index.ts` r. 454-466.
- Da 1.7.18 a 1.7.27: `password.ts` e `rate-limiter/index.ts` hanno lo stesso SHA-1 ai due tag; nel dist cambiano solo l'ordine degli import e i commenti `//#region`.

**Verifica indipendente.** Confermato. Il verificatore ha riletto il sorgente TypeScript al tag v1.7.27, per una strada diversa dal dist, e ha seguito a mano la sostituzione della regola speciale. Non ha potuto ripetere la prova eseguita: il sistema dei permessi gli ha negato l'esecuzione del codice scaricato. Precisazione: `/verify-password` ha `scope: "server"`, che lo toglie solo dalla documentazione OpenAPI; il router lo serve lo stesso.

**Per la specifica.** Nota da aggiungere al posto del segno. Testo proposto:

> [VERIFICA] risolto su better-auth 1.7.27 (uguale in 1.7.18): l'endpoint è `POST /request-password-reset` (`dist/api/routes/password.mjs`). Di suo ha la regola speciale di Better Auth di 3 richieste ogni 60 s, che la chiave esatta `'/request-password-reset'` di `customRules` sostituisce con 5 ogni 900 s. Gli altri percorsi del recupero sono `GET /reset-password/:token` (richiamo del link generato da Better Auth; il progetto non lo usa, perché il suo link è `/recupera-password/<token>`) e `POST /reset-password`. `/forget-password` non esiste più nel nucleo.

**Resta da fare nel compito.** Nel piano sostituire il segno con l'esito. In 1.7.28 `password.mjs` e il limitatore sono invariati («Altre scoperte», n. 14); si ricontrollano solo se si installa una versione successiva. Decidere anche sulla chiave `'/reset-password/*': false` («Altre scoperte», n. 1).

### 2. Chiave del limite e conteggio di ogni richiesta <!-- 1:22c1 -->

**Domanda** (03, riga 22: «(Better Auth 1.7 calcola il limite per IP e percorso esatto); il limitatore conta **ogni** richiesta al percorso, riuscita o fallita»). Affermazione da ricontrollare nel limitatore della versione installata: la chiave è IP più percorso esatto, e non un prefisso? Conta ogni richiesta, riuscita o fallita?

**Esito.** Sì, su better-auth 1.7.27.
- Chiave: `<ip normalizzato>|<percorso>`. Il percorso è quello esatto, senza la base, la query e le barre finali: `/sign-in/email/?x=1` dà la chiave `…|/sign-in/email`. Una chiave con `*` di `customRules` sceglie solo i valori del limite: sotto `/two-factor/*` ogni endpoint ha il suo contatore. Per gli IPv6 l'IP è il prefisso /64. In produzione, senza un IP valido, le richieste condividono la chiave `no-trusted-ip|<percorso>`.
- Conteggio: il limitatore gira in `onRequest` del router, prima della ricerca della rotta, del controllo dell'origine, della lettura del corpo e dell'endpoint. Conta quindi ogni richiesta HTTP al percorso prima di conoscerne l'esito: riuscita, 400, 401, 403, perfino 404. Non contano le richieste respinte con 429 (non incrementano il contatore e non spostano `lastRequest`), quelle per cui la regola restituisce `false` e le chiamate `auth.api.*` dal server.
- Finestra: non è fissa né scorrevole. Ogni richiesta contata sposta `lastRequest`; il contatore torna a 1 solo dopo `window` secondi senza richieste contate. Prova della ricerca: 11 accessi dallo stesso IP a 14 minuti l'uno dall'altro, e l'undicesimo riceve 429 con `X-Retry-After: 60`; 11 accessi ravvicinati, e l'undicesimo riceve 429 con `X-Retry-After: 900`.
- Risposta 429: header `X-Retry-After` in secondi (non `Retry-After`) e corpo `{"message":"Too many requests. Please try again later."}`, senza `code`.

**Prove.**
- `@better-auth/core@1.7.27:dist/utils/ip.mjs` r. 242-244 (`createRateLimitKey` → `${ip}|${path}`) e `dist/utils/url.mjs` r. 18-30 (`normalizePathname`).
- `better-auth@1.7.27:dist/api/index.mjs` r. 168-176: `onRequest` chiama `onRequestRateLimit`.
- `better-call@1.4.6:dist/router.mjs` r. 102-106: `onRequest` gira prima di `processRequest`.
- `better-auth@1.7.27:dist/api/rate-limiter/index.mjs` r. 116-165 (`consume`: azzeramento a `count: 1`, poi `incrementOne` con `lastRequest > windowStart`, `count < max` e `set: { lastRequest: now }`) e r. 64-73 (risposta 429).
- Prova della ricerca: copia del limitatore 1.7.27, adattatore finto in memoria, `Date.now` simulato.
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/rate-limit.mdx r. 13 (le chiamate `auth.api` non sono limitate) e r. 312-314 (`X-Retry-After`).
- Da 1.7.18: limitatore, `wildcard` e `normalizePathname` uguali nella logica; better-call passa da 1.4.5 a 1.4.6 con sole differenze di formattazione nel router.

**Verifica indipendente.** Confermato. Il verificatore ha letto il sorgente al tag v1.7.27 (`rate-limiter/index.ts`, `api/index.ts`, `packages/core/src/utils/url.ts` e `ip.ts`) e better-call 1.4.6, e ha seguito a mano i due scenari: nel primo l'undicesimo accesso, a 140 minuti, riceve 429 con 60 s; nel secondo 900 s. Precisazione: non contano nemmeno le richieste ai `disabledPaths`, che ricevono 404 prima del limitatore; la specifica non li usa.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Esito su better-auth 1.7.27 (uguale in 1.7.18). La chiave del limite è `<ip normalizzato>|<percorso>`, con il percorso esatto senza base, query e barre finali: le chiavi con `*` di `customRules` scelgono solo i valori, e ogni endpoint di `/two-factor/*` ha il suo contatore. Il limitatore gira in `onRequest` del router, prima dell'instradamento, del controllo dell'origine e dell'endpoint, quindi conta ogni richiesta HTTP al percorso qualunque sia l'esito. Non contano le richieste respinte con 429, quelle esenti (regola `false`) e le chiamate `auth.api.*` dal server.
>
> La finestra non è fissa né scorrevole: ogni richiesta contata sposta `lastRequest`, e il contatore torna a 1 solo dopo `window` secondi senza richieste contate. «10 ogni 15 minuti» vuol dire quindi che l'undicesima richiesta è respinta se fra le dieci precedenti nessuna pausa ha raggiunto 15 minuti, anche se in tutto sono passate ore; il blocco dura fino a 15 minuti dopo l'ultima richiesta contata.
>
> La risposta 429 porta `X-Retry-After` (in secondi) e il corpo `{ message: 'Too many requests. Please try again later.' }`, senza `code`.

**Resta da fare nel compito.** Decidere se questa finestra va bene per il personale di un negozio dietro lo stesso IP: dieci accessi si sommano finché le pause fra l'uno e l'altro restano sotto i 15 minuti. Se serve, rivedere il valore in `src/config/platform.ts`. Nell'interfaccia di login riconoscere il 429 del limitatore dallo stato e da `X-Retry-After`. Il limitatore è identico in 1.7.28: `dist/api/rate-limiter/index.mjs` e `dist/api/index.mjs` di `better-auth`, `dist/utils/ip.mjs` e `dist/utils/url.mjs` di `@better-auth/core` non cambiano fra 1.7.27 e 1.7.28 (confronto dei tarball npm fatto dopo la stesura, senza una verifica indipendente).

### 3. Esportazione di `getIP` e `normalizeIP` <!-- 1:27#1 -->

**Domanda** (03, riga 27: «entrambe importate da `@better-auth/core/utils/ip` [VERIFICA: percorso di esportazione in 1.7.18]»). In `@better-auth/core`, alla stessa versione di `better-auth`, `getIP` e `normalizeIP` si importano da `@better-auth/core/utils/ip`? `getIP(req, options)` è lo stesso calcolo con cui Better Auth costruisce la chiave del limite? `normalizeIP` riduce gli IPv6 al prefisso /64 e lascia interi gli IPv4?

**Esito.** Sì su tutti i punti, in `@better-auth/core` 1.7.27 (uguale in 1.7.18).
- Esportazione: la voce `exports["./utils/*"]` del `package.json` porta `@better-auth/core/utils/ip` a `dist/utils/ip.mjs` (tipi in `dist/utils/ip.d.mts`). Il file esporta `getIP`, `normalizeIP`, `createRateLimitKey`, `getIPFromHeader`, `isValidIP` e `findInvalidTrustedProxies`.
- Stesso calcolo: il limitatore di better-auth importa proprio quella `getIP`, la chiama come `getIP(req, ctx.options)` e poi costruisce la chiave `createRateLimitKey(ip ?? 'no-trusted-ip', path)`.
- `getIP` scorre `ipAddressHeaders` (predefinito `['x-forwarded-for']`). Senza `trustedProxies` accetta solo un header con un solo indirizzo valido, e lo normalizza; con più indirizzi restituisce `null`. Se non trova niente restituisce `127.0.0.1` in sviluppo e nei test (`isTest()` o `isDevelopment()`) e `null` in produzione.
- `normalizeIP`: un IPv4 resta intero; un IPv6 mappato (`::ffff:a.b.c.d`) diventa IPv4; ogni altro IPv6 è scritto per esteso, in 8 gruppi di 4 cifre esadecimali minuscole, con i bit oltre il /64 azzerati (`ipv6Subnet ?? 64`). Esempi: `::1` dà `0000:0000:0000:0000:0000:0000:0000:0000`; `2001:DB8::1` dà `2001:0db8:0000:0000:0000:0000:0000:0000`; `::ffff:127.0.0.1` dà `127.0.0.1`. Normalizzare di nuovo un valore normalizzato non lo cambia.
- `normalizeIP(undefined)` lancia `TypeError`, perché zod non valida `undefined` e il codice arriva a `toLowerCase`. Quindi `isTestAllowedIp` deve controllare la variabile prima.
- `better-auth/api` riesporta `getIP` ma non `normalizeIP`: la dipendenza diretta da `@better-auth/core` serve.

**Prove.**
- `@better-auth/core@1.7.27:package.json`, voce `"./utils/*": { "dev-source": "./src/utils/*.ts", "types": "./dist/utils/*.d.mts", "default": "./dist/utils/*.mjs" }` (stessa voce in 1.7.18).
- `@better-auth/core@1.7.27:dist/utils/ip.mjs` r. 245 (export), r. 114-120 (`normalizeIP`), r. 204-207 e 217-232 (`getIPFromHeader`, `getIP`); `dist/utils/ip.d.mts`: `normalizeIP(ip: string, options?: NormalizeIPOptions): string`.
- `better-auth@1.7.27:dist/api/rate-limiter/index.mjs` r. 3, 242 e 248.
- `@better-auth/core@1.7.27:src/types/init-options.ts` r. 301-314 (`ipAddressHeaders`: «A header with more than one address is skipped unless `trustedProxies` lists the proxies that appended them»).
- Prova della ricerca (node 24.22.3 con lo zod 4.6.7 del progetto, copia di `dist/utils/ip.mjs` 1.7.27): i valori qui sopra; `getIP` con un `x-forwarded-for` di due indirizzi dà `null` in produzione e `127.0.0.1` in test; `z.validate(z.ipv4(), undefined)` dà `false`.
- Test ufficiali al tag v1.7.27: `packages/better-auth/src/api/rate-limiter/rate-limiter.test.ts` r. 922 (`normalizeIP("::1")`) e r. 850-866 (`2001:DB8::1`).
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/rate-limit.mdx r. 133-137 e 151.
- Prova di tipo del verificatore (TypeScript 6.0.3 del progetto, `strict`): `normalizeIP` chiamata direttamente sulla variabile d'ambiente dà TS2345 («string | undefined is not assignable to string»); con il controllo prima della chiamata nessun errore.
- Da 1.7.18: in `ip.ts` cambia solo `replaceDottedIPv4Tail` (commit cbbfab2, #12692, uscito in 1.7.26), per gli IPv6 con coda IPv4 puntata come `::ffff:808:127.0.0.1`. Non tocca `127.0.0.1`, `::1`, gli IPv6 mappati né gli IPv6 normali.
- `better-auth@1.7.27`: `exports["./api"]` porta a `dist/api/index.mjs`, la cui r. 226 contiene `getIP` e non `normalizeIP`; nessun file del pacchetto contiene `normalizeIP`.

**Verifica indipendente.** Confermato, con due integrazioni che non smentiscono nulla:
- la forma letterale della specifica, `normalizeIP(process.env.AUTH_RATE_LIMIT_TEST_ALLOW_IP)`, non passa `pnpm typecheck` (TS2345): il controllo della variabile prima della chiamata serve anche per i tipi;
- `isTestAllowedIp` normalizza anche la variabile, e `normalizeIP` è idempotente: va bene qualsiasi forma dell'indirizzo, o di un indirizzo dello stesso /64. La forma normalizzata in `.env.test.example` non dà problemi, ma non è obbligatoria.

**Per la specifica.** Nota da aggiungere al posto del segno. Testo proposto:

> [VERIFICA] risolto su @better-auth/core 1.7.27 (uguale in 1.7.18). `getIP` e `normalizeIP` si importano da `@better-auth/core/utils/ip` (voce `exports["./utils/*"]` → `dist/utils/ip.mjs`). `getIP` è la stessa funzione che il limitatore chiama con `ctx.options` prima di costruire la chiave `<ip>|<percorso>`. `normalizeIP` lascia intero un IPv4, converte in IPv4 un IPv6 mappato (`::ffff:a.b.c.d`) e scrive ogni altro IPv6 per esteso con i bit oltre il /64 azzerati. Per esempio `normalizeIP('::1')` = `0000:0000:0000:0000:0000:0000:0000:0000`: è il valore da mettere nel commento di `.env.test.example`.
>
> Regole per `isTestAllowedIp`:
> - controllare che la variabile esista e non sia vuota prima di chiamare `normalizeIP`, che con `undefined` lancia TypeError;
> - passare a `getIP` le stesse `advanced.ipAddress` della configurazione; se un giorno si imposta `ipv6Subnet`, passarlo anche a `normalizeIP`;
> - tenere conto che, senza `trustedProxies`, `getIP` accetta solo un `x-forwarded-for` con un solo indirizzo: altrimenti restituisce `null` in produzione e `127.0.0.1` in sviluppo e nei test, dove `127.0.0.1` è anche il ripiego quando l'header manca.
>
> `@better-auth/core` va installata alla stessa versione esatta di `better-auth`, perché `getIP` sia lo stesso codice del limitatore.

Dalla verifica: la forma normalizzata (nel commento di `.env.test.example` e, nella r. 27, per un runner IPv6) è comoda ma non obbligatoria, perché anche la variabile passa da `normalizeIP`.

**Resta da fare nel compito.** In ACC-T01: aggiungere `@better-auth/core` alla stessa versione esatta di `better-auth` e ricontrollare la voce `exports` sulla versione installata. In ACC-T04: in `isTestAllowedIp` controllare la variabile prima di `normalizeIP`; scrivere test con la variabile assente o vuota, con un IPv4, con la forma normalizzata di `::1` e con un `x-forwarded-for` di due indirizzi. `ip.mjs` di `@better-auth/core` è identico in 1.7.28 (confronto dei tarball npm fatto dopo la stesura).

### 4. `*.localhost` e IP visto dal server di sviluppo <!-- 1:28#1 01:125#1 -->

**Domanda** (03, riga 28: «con un nome `*.localhost` che si risolve in IPv4 [VERIFICA: risoluzione di `app.localhost` e `admin.localhost` sul runner e nel browser di Playwright, che possono preferire `::1`]»; stessa domanda in 01, riga 125: «con un nome `*.localhost` che si risolve in IPv4 [VERIFICA], area 03 ACC-004»). In locale, in CI e nel Chromium di Playwright, `app.localhost` e `admin.localhost` si risolvono in `127.0.0.1` o in `::1`? Se si preferisce `::1`, l'IP che vede Better Auth non coincide più con il valore `127.0.0.1` previsto per `AUTH_RATE_LIMIT_TEST_ALLOW_IP`.

**Esito.** Risolto con riserva: letto nel sorgente delle versioni installate o indicate, senza prova dal vivo.
- Browser. Il Chromium di `@playwright/test` 1.65.1 è il 159.0.8154.6 (revisione 1255, anche per `chromium-headless-shell`). Per `localhost` e per ogni nome che finisce in `.localhost` non interroga il sistema: risponde sempre `::1` e poi `127.0.0.1`, anche se il sistema non ha IPv6 e qualunque cosa ci sia in `/etc/hosts`. La connessione passa da `TcpConnectJob` (HappyEyeballsV2, attivo per default; Playwright non lo spegne): prova prima `::1` e, se il tentativo fallisce, passa subito all'altra famiglia. Con il server legato solo a `127.0.0.1`, `[::1]:3000` rifiuta e il browser si collega a `127.0.0.1:3000`.
- Node 24.22.3 e client di Playwright. Node non tratta `localhost` in modo speciale: `dns.lookup` usa getaddrinfo (ordine `verbatim`), e `net.connect` ha `autoSelectFamily` attivo (250 ms), che dopo un errore prova subito l'indirizzo successivo. Il client delle richieste (`APIRequestContext`) e il controllo `url` del `webServer` fanno in parallelo i lookup IPv6 e IPv4 e mettono prima gli IPv6; il controllo `port` prova direttamente `127.0.0.1` e `::1`. Dal lato Node, quindi, un nome `*.localhost` funziona solo se lo risolve il sistema.
- Sistema. systemd-resolved v259 (v255 è uguale) sintetizza per ogni `*.localhost` un record A `127.0.0.1` e, con IPv6 attivo, un AAAA `::1`, anche per le domande allo stub `127.0.0.53`. Su joo la ricerca arriva a resolved, perché `mdns4_minimal` restituisce UNAVAIL (non NOTFOUND) per i nomi che non finiscono in `.local`. Nella sandbox di Claude `getent ahosts app.localhost` esce con 2 (osservato: la sandbox ha una rete sua). Nella gabbia, che usa la rete e `/etc` del computer, e sul runner `ubuntu-latest`, Node dovrebbe ottenere `127.0.0.1` e `::1` (dedotto). In un container senza resolved il browser risolve i nomi, Node no.
- IP visto. `next dev -H 127.0.0.1` (script `dev`) ascolta solo su IPv4: ogni connessione riuscita arriva da `127.0.0.1`, senza `::ffff:`. Next scrive `x-forwarded-for ??= socket.remoteAddress` prima di eseguire il middleware, quindi anche `proxy.ts` vede `127.0.0.1` quando il client non manda l'header. `getIP` di Better Auth 1.7.27 ottiene `127.0.0.1`; se l'header manca o ha più valori, in sviluppo e test restituisce comunque `127.0.0.1`.
- Quindi l'IP visto coincide con il valore `127.0.0.1` che la specifica prevede per `AUTH_RATE_LIMIT_TEST_ALLOW_IP`. Il valore per `::1` serve solo se il server ascolta anche su IPv6 (per esempio `next dev` senza `-H`): `normalizeIP('::1')` vale `0000:0000:0000:0000:0000:0000:0000:0000`, cioè tutto il /64.
- Riserve: tutto vale finché nessun altro processo ascolta su `[::1]:3000` (legarsi a `127.0.0.1:3000` non va in conflitto con un socket legato solo a `::1`, e senza `-p` Next passa da sé alla porta successiva se la 3000 è occupata); la risoluzione dal lato Node nella gabbia e sul runner è dedotta; nessuna prova dal vivo, perché su joo i browser di Playwright non sono installati e nella sandbox `*.localhost` non si risolve.

**Prove.**
- `playwright-core@1.65.1:browsers.json`: `chromium` e `chromium-headless-shell`, revisione 1255, `browserVersion` 159.0.8154.6.
- Chromium al tag 159.0.8154.6 (GitHub `chromium/chromium` e chromium.googlesource.com): `net/base/url_util.cc` r. 48-51 e 583-589 (`IsLocalHostname`: `localhost` e `*.localhost`); `net/dns/host_resolver_manager.cc` r. 336-346 (`ResolveLocalHostname`: prima `IPv6Localhost`, poi `IPv4Localhost`), r. 926-932 (`ServeLocalhost` prima della cache e di HOSTS) e r. 1262-1281 (AAAA rimesso anche senza IPv6); `net/dns/host_resolver_manager_service_endpoint_request_impl.cc` r. 343-368 (stesso percorso con HappyEyeballsV2); `net/base/features.cc` r. 126-136 (`kHappyEyeballsV2` attivo per default, Cronet esclusa); `net/socket/transport_connect_job.cc` r. 111-123 e 157 (la fabbrica crea un `TcpConnectJob`); `net/socket/tcp_connect_job.h` r. 85 e 211 (`kIPv6FallbackTime` di 300 ms, `prefer_ipv6 = true`); `net/socket/tcp_connect_job_connector.cc` r. 293-324 (`OnEndpointFailed`).
- `playwright-core@1.65.1:lib/coreBundle.js` r. 36536-36578 (nessuna voce HappyEyeballs fra le funzioni disattivate), r. 9926-9953 (`dualStackLookup`) e r. 28196-28201; `playwright@1.65.1:lib/runner/index.js` r. 1029-1048 e 1061-1066.
- Node v24.22.3 (GitHub `nodejs/node`): `src/node_options.h` r. 163-164; `lib/internal/dns/utils.js` r. 225; `lib/net.js` r. 1813, 1822, 1896-1914, 1942 e 2159.
- systemd v259 (GitHub `systemd/systemd`): `src/basic/hostname-util.c` r. 142-158; `src/resolve/resolved-dns-synthesize.c` r. 56-95 e 498-500; `resolved-dns-scope.c` r. 713-718; `resolved-dns-stub.c` r. 1009-1014; `resolved-dns-query.c` r. 843. v255: `hostname-util.c` r. 176-191.
- nss-mdns v0.15.1 (GitHub `lathiat/nss-mdns`): `src/nss.c` r. 121-131; `src/util.c` r. 108-113.
- joo (Ubuntu 26.04.1, systemd-resolved 259.9, libnss-mdns 0.15.1): `/etc/nsswitch.conf` con `hosts: files mdns4_minimal [NOTFOUND=return] dns`; `/etc/resolv.conf` collegato allo stub `127.0.0.53`; `/etc/hosts` senza nomi `*.localhost`. Gabbia: `.claude/hooks/common.sh` r. 397 e 408-409 (`bwrap --ro-bind / /`, `--unshare-pid`, nessun `--unshare-net`).
- actions/runner-images: README r. 23 (`ubuntu-latest` = Ubuntu 26.04); `images/ubuntu/Ubuntu2604-Readme.md` r. 8-11 (immagine 20261116.202.1, systemd 259.9); `images/ubuntu/scripts/build/configure-environment.sh` r. 38-39; issue #14748 (ancora aperta), #4863 e #14925 (resolved con lo stub sui runner).
- `next@16.4.6:dist/server/lib/start-server.js` r. 245-252 e 430; `dist/cli/next-dev.js` r. 302; `dist/server/base-server.js` r. 566, 597-604 e 1014-1017; `dist/server/base-http/node.js` r. 31; `dist/server/lib/router-utils/resolve-routes.js` r. 362 e 371; `dist/server/next-server.js` r. 1188.
- `@better-auth/core@1.7.27:dist/utils/ip.mjs` r. 114-120 e 188-233 (stessa logica in 1.7.18).
- Progetto: script `dev` di `package.json` (`next dev -H 127.0.0.1`); `playwright.config.ts` (`baseURL` `http://127.0.0.1:3000`, nessun `webServer`, un solo progetto chromium); `.env.test.example` ancora senza `AUTH_RATE_LIMIT_TEST_ALLOW_IP`; `infra/compose.dev.yml` r. 27-28 e 41-42 (niente sulla porta 3000).

**Verifica indipendente.** Smentito in parte, poi risolto. Il verificatore conferma la conclusione per un'altra strada: server legato a `127.0.0.1`, `x-forwarded-for` scritto con `??=`, `getIP` che dà `127.0.0.1`, valore di `normalizeIP('::1')`. Smentisce però due affermazioni della ricerca:
1. in Chromium 159 la connessione non passa da `TransportConnectJob` ma da `TcpConnectJob` (sbagliata la classe, non il comportamento);
2. è sbagliata la deduzione «in sviluppo `proxy.ts` non vede l'header se il client non lo manda»: Next lo scrive in `handleRequestImpl`, prima del middleware, sullo stesso oggetto degli header.

Segnala anche imprecisioni minori: i due lookup di `dualStackLookup` sono in parallelo; l'affermazione su nss-resolve non era verificata (la risoluzione l'ha tolta); l'issue #14748 è ancora aperta, e l'immagine 26.04 ha systemd 259.9, non 259.5. La risoluzione ha ricontrollato le fonti primarie e dà ragione al verificatore. Aggiunge la riserva su `[::1]:3000` e la trappola dell'header con due valori, e lascia «risolto con riserva», perché nulla è stato osservato dal vivo.

**Per la specifica.** Da correggere: correzione di dettaglio, il requisito non cambia. Testo proposto.

In 03, r. 28, al posto di «(`next dev -H 127.0.0.1`, `baseURL` di Playwright con `127.0.0.1` oppure con un nome `*.localhost` che si risolve in IPv4 [VERIFICA: …])» si scrive (il resto della frase resta com'è):

> (il server di sviluppo ascolta solo su IPv4, con `next dev -H 127.0.0.1` nello script `dev`; il `baseURL` di Playwright è `127.0.0.1` oppure un nome `*.localhost`) [VERIFICA risolto con riserva (Chromium 159.0.8154.6 di @playwright/test 1.65.1, Node 24.22.3, next 16.4.6, Better Auth 1.7.27): un nome `*.localhost` non si risolve solo in IPv4.
> - Chromium lo risolve da sé in `::1` e `127.0.0.1` e prova prima `::1` (`ResolveLocalHostname` in `net/dns/host_resolver_manager.cc`, `TcpConnectJob`).
> - I client Node (il client delle richieste di Playwright e il controllo `url` del `webServer`) usano il resolver del sistema. Con systemd-resolved questo dà `127.0.0.1` e `::1`: dedotto per la gabbia e per il runner `ubuntu-latest`. Non si risolve nella sandbox di Claude né in un container senza resolved.
> - `[::1]:3000` rifiuta, e browser e Node passano subito a `127.0.0.1`.
>
> Quindi il server vede sempre `127.0.0.1`. Next lo scrive in `x-forwarded-for` quando il client non lo manda, già prima di `proxy.ts`, e `getIP` di Better Auth ottiene `127.0.0.1`. Questo vale finché nessun altro processo ascolta su `[::1]:3000`. Il valore commentato per `::1` (`normalizeIP('::1')` = `0000:0000:0000:0000:0000:0000:0000:0000`) serve solo se il server ascolta anche su IPv6. Prova dal vivo in ACC-T04.]

In 01, r. 125 (riga di `AUTH_RATE_LIMIT_TEST_ALLOW_IP`), «`baseURL` di Playwright con `127.0.0.1` o con un nome `*.localhost` che si risolve in IPv4 [VERIFICA]» diventa:

> `baseURL` di Playwright con `127.0.0.1` o con un nome `*.localhost`, con il server di sviluppo solo IPv4 [VERIFICA risolto con riserva: area 03, ACC-004]

Consiglio per NEG-T04 (area di yoo: da segnalare all'utente, non da scrivere da joo): il `webServer` avvii Next con `-H 127.0.0.1 -p 3000` e aspetti su `http://127.0.0.1:3000/…` o su `port: 3000`, non su un nome `*.localhost` (vedi anche «Altre scoperte», n. 12).

**Resta da fare nel compito.** Quando gli e2e su `*.localhost` di NEG-T04 sono già su main:
1. Prima, nel terminale dell'utente:
   - `pnpm exec playwright install chromium` (in CI `pnpm exec playwright install --with-deps chromium`);
   - `getent ahosts app.localhost` e `getent ahosts admin.localhost`: attese righe con `127.0.0.1` e `::1`, cioè i client Node risolvono i due nomi;
   - `ss -ltnH 'sport = :3000'`: atteso vuoto, cioè la porta 3000 è libera in IPv4 e in IPv6 (la sandbox ha una rete sua e non vede le porte del computer).
2. Nella gabbia, da solo nella riga: `bash .claude/hooks/gabbia.sh test:e2e tests/e2e/<file di ACC-004>.spec.ts`. Il `webServer` avvia Next con `-H 127.0.0.1 -p 3000` e aspetta su `http://127.0.0.1:3000/api/auth/ok` o su `port: 3000`. Oltre ai test di ACC-004, il file contiene:
   - (a) `const res = await page.goto('http://app.localhost:3000/api/auth/ok')`, e lo stesso con `admin.localhost`: attesi `res.status()` uguale a 200 e `await res.serverAddr()` uguale a `{ ipAddress: '127.0.0.1', port: 3000 }`. Questo prova solo la connessione finale in IPv4; che su `::1` non risponda nessun altro processo lo esclude il controllo con `ss`.
   - (b) `await request.get('http://app.localhost:3000/api/auth/ok')`: atteso 200. Se fallisce con `getaddrinfo ENOTFOUND app.localhost`, nella gabbia Node non risolve `*.localhost`: allora le chiamate del solo client delle richieste vanno a `http://127.0.0.1:3000` con `headers: { host: 'app.localhost:3000' }`, se l'instradamento per host distingue app e admin.
   - (c) Il test vero di ACC-004: dall'IP esente, 11 richieste a `/sign-in/email` (e alle altre della lista) non ricevono mai 429; con `x-forwarded-for: 203.0.113.10` l'undicesima riceve 429. L'header deve avere un solo valore: con due valori `getIP` restituisce `null` e in sviluppo torna a `127.0.0.1`, cioè all'IP esente, e il test passerebbe per il motivo sbagliato. Se l'IP esente riceve 429, l'IP visto non è `127.0.0.1`.

   Durante la prova, nel terminale dell'utente, `ss -ltnH 'sport = :3000'` deve mostrare solo `127.0.0.1:3000`.
3. In CI, nel job `controlli` su `ubuntu-latest`: un passo `getent ahosts app.localhost` prima degli e2e (attesi `127.0.0.1` e `::1`), poi gli stessi test. Dal log si annota anche l'immagine usata (Ubuntu 26.04 o 24.04).
4. Annotare l'esito in 03 r. 28 e in 01 r. 125, togliendo «con riserva».

### 5. Token della sessione corrente nelle risposte JSON <!-- 1:34c1 1:116c2 -->

**Domanda** (03, riga 34: «quello della sessione corrente, in Better Auth 1.7.18, compare comunque nel JSON di `get-session`, `/sign-in/email`, `/two-factor/verify-totp`, `/two-factor/verify-backup-code` e `/change-password`»; stessa affermazione in 03, riga 116: «Better Auth 1.7.18 lo restituisce nel JSON di `get-session`, `/sign-in/email`, `/two-factor/verify-totp`, `/two-factor/verify-backup-code` e `/change-password`»). Nella versione installata il token della sessione corrente compare ancora nel JSON di questi endpoint? È il motivo per cui il progetto filtra solo `list-sessions` e dichiara il compromesso di ACC-006.

**Esito.** In parte. Letto in better-auth 1.7.27, endpoint per endpoint:
1. `get-session` espone sempre `session.token`: il campo `token` della sessione non ha `returned: false`, e il filtro di uscita toglie solo i campi con `returned: false`.
2. `/two-factor/verify-totp` e `/two-factor/verify-backup-code`, nel login, restituiscono `{ token, user }` con il token della sessione appena creata. Con una sessione già aperta restituiscono il token della sessione della richiesta: alla prima attivazione del TOTP è il token della sessione vecchia, già cancellata dalla rotazione (il token nuovo sta solo nel `Set-Cookie`); con il TOTP già attivo, o con `verify-backup-code`, è il token della sessione corrente, ancora valida.
3. `/sign-in/email` restituisce `token: session.token` solo quando il login si conclude lì, cioè per un utente senza TOTP attivo. Con il TOTP attivo l'hook `after` di `twoFactor` cancella la sessione provvisoria, toglie il suo `Set-Cookie` e sostituisce la risposta con `{ twoFactorRedirect: true, twoFactorMethods }`, senza token.
4. `/change-password` risponde `{ token, user }` con `token: null`, salvo che il corpo abbia `revokeOtherSessions: true`: allora cancella tutte le sessioni dell'utente, ne crea una nuova e ne restituisce il token.

La conclusione della specifica regge: basta `get-session` a esporre il token corrente al JavaScript della pagina. L'elenco degli endpoint però è impreciso per `/sign-in/email` e `/change-password`, e lo era già in 1.7.18.

**Prove.**
- `better-auth@1.7.27:dist/api/routes/session.mjs` r. 224-230 (`get-session`: `ctx.json({ session: parsedSession, user: parsedUser })`).
- `@better-auth/core@1.7.27:dist/db/get-tables.mjs` r. 105-110 (campo `token` senza `returned`) e `dist/utils/db.mjs` r. 7-9 (`filterOutputFields` toglie solo `returned === false`).
- `better-auth@1.7.27:dist/api/routes/sign-in.mjs` r. 355-370.
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 308-309, 338-340 e 376-379.
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs` r. 33, 61-64 e 104-108; `totp/index.mjs` r. 175-180 e 191; `backup-codes/index.mjs` r. 235.
- `better-auth@1.7.27:dist/api/routes/update-user.mjs` r. 173-192 (`/change-password`).
- Test ufficiale al tag v1.7.27: `packages/better-auth/src/api/routes/session-api.test.ts` r. 856-858 (`session.data?.session?.token` definito).
- Sorgente al tag v1.7.27, riletto dal verificatore: `src/plugins/two-factor/verify-two-factor.ts` r. 94-147 (login) e r. 209-215 (variante con sessione: `token: session.session.token`); `src/api/routes/update-user.ts` r. 286-325.
- Fra 1.7.18, 1.7.27 e 1.7.28 queste risposte non cambiano: nel dist cambiano solo gli import. In `get-session` arrivano `disableBody: true` (#12330) e l'azzeramento di `ctx.context.session` (#12459).

**Verifica indipendente.** Confermato, con due precisazioni:
1. la variante con sessione restituisce sempre il token della sessione della richiesta: con il TOTP già attivo, o con `verify-backup-code`, è quello della sessione corrente, ancora valida. La specifica (r. 95) ammette `verify-backup-code` solo senza sessione e `verify-totp` con una sessione solo per l'aggiunta del TOTP: il caso pesa solo se il progetto non blocca la ri-verifica;
2. `disableBody: true` in `get-session` arriva con la #12330 (commit d521343fc3), non con la #12459, che è solo l'azzeramento di `ctx.context.session`.

**Per la specifica.** Da correggere. Nelle righe di ACC-006 (r. 34), del §`sessionPolicy` punto (c) (r. 112) e del filtro di `list-sessions` (r. 116), sostituire l'elenco degli endpoint con il testo qui sotto, che comprende la precisazione del verificatore. È identico a quello del punto 2 di acc-t03.md. Il resto non cambia: il filtro resta solo su `list-sessions`, e il token resta nella risposta del login con passkey.

> in Better Auth 1.7.27 il token della sessione corrente compare nel JSON di `get-session` (sempre, in `session.token`); di `/two-factor/verify-totp` e `/two-factor/verify-backup-code` (nel login, il token della sessione appena creata; con una sessione aperta, quello della sessione della richiesta: alla prima attivazione del TOTP la sessione vecchia, già cancellata dalla rotazione, con il TOTP già attivo o con `verify-backup-code` la sessione corrente); di `/sign-in/email` solo quando il login si conclude lì, cioè per un utente senza TOTP attivo (con il TOTP attivo il plugin `twoFactor` sostituisce la risposta con `{ twoFactorRedirect, twoFactorMethods }`, senza token); di `/change-password` solo con `revokeOtherSessions: true` (token della sessione nuova; altrimenti `token: null`). Basta `get-session` a esporlo al JavaScript della pagina, quindi il compromesso dichiarato resta.

**Resta da fare nel compito.** Riportare la correzione nel piano di ACC-T04, e la stessa frase nel punto (c) per ACC-T03. Ricontrollare sulla versione installata (in 1.7.28 questi file sono invariati).

### 6. Token di reset in `verification` e hash di `storeIdentifier` <!-- 1:76c1 -->

**Domanda** (03, riga 76: «Better Auth 1.7.18 lo scrive in `verification` con identificatore `reset-password:<token>` e lo cerca per identificatore, e l'opzione `verification.storeIdentifier` (§Better Auth) fa salvare e cercare quell'identificatore come hash»). Nella versione installata il token di reset sta ancora in `verification` con identificatore `reset-password:<token>`, cercato per identificatore? Con `verification.storeIdentifier` l'hash lo applica Better Auth in `createVerificationValue`, `findVerificationValue` e `consumeVerificationValue`, così scrittura, ricerca e consumo fanno lo stesso calcolo?

**Esito.** Confermato in 1.7.27, letto nel codice.
- Scrittura: `/request-password-reset` genera il token con `generateId(24)`, 24 caratteri da `[a-zA-Z0-9]` (circa 143 bit), e lo scrive con `createVerificationValue({ value: <id dell'utente>, identifier: 'reset-password:' + token, expiresAt })`.
- Ricerca e consumo: `/reset-password` cerca la riga con `findVerificationValue` sullo stesso identificatore e la consuma con `consumeVerificationValue` dentro `resetCredentialPassword`.
- Hash: con `verification.storeIdentifier` la trasformazione sta dentro l'adattatore interno. Scrittura, ricerca e consumo, e anche `deleteVerificationByIdentifier`, `updateVerificationByIdentifier` e `reserveVerificationValue`, passano tutte dallo stesso `getStorageOption` più `processIdentifier`. La ricerca quindi funziona.
- Monouso: `consumeVerificationValue` prende l'ultima riga dell'identificatore, cancella le più vecchie e consuma l'ultima con `consumeOne`. Con Drizzle su PostgreSQL `consumeOne` è un solo `DELETE … WHERE id IN (SELECT … LIMIT 1) RETURNING`, atomico anche senza transazione. Una riga scaduta dà `null`.
- Due cautele: `find` e `consume` riprovano anche l'identificatore in chiaro, per le righe scritte prima dell'opzione; `findVerificationValue` può restituire una riga scaduta, ma `/reset-password` controlla `expiresAt` da sé.
- Da 1.7.18 cambiano solo la pulizia delle righe scadute in `findVerificationValue` (al massimo una volta al minuto da 1.7.24; da 1.7.26 una ricerca che trova una riga scaduta cancella le righe scadute di quell'identificatore) e l'ordine interno di `consumeVerificationValue`.

**Prove.**
- `better-auth@1.7.27:dist/api/routes/password.mjs` r. 74-79 (`generateId(24)`, `` identifier: `reset-password:${verificationToken}` ``), r. 154-155 e 161-163 (`findVerificationValue(id)`, `consumeVerificationValue(id)`).
- `@better-auth/core@1.7.27:dist/utils/id.mjs` (`generateId` con alfabeto `a-z`, `A-Z`, `0-9`).
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 750-758 e 850-853.
- `@better-auth/drizzle-adapter@1.7.27:dist/index.mjs` r. 495-497 (`consumeOne`: `db.delete(table).where(inArray(idColumn, targetIds)).returning()`).
- `@better-auth/core@1.7.27:dist/types/context.d.mts` r. 154-167 («Atomically consume a single-use verification row … Rows past their `expiresAt` are treated as already invalid»).
- Note di rilascio: https://github.com/better-auth/better-auth/releases/tag/v1.7.24 (#12593) e https://github.com/better-auth/better-auth/releases/tag/v1.7.26 (#12626).
- Verificatore, sorgente al tag v1.7.27: `packages/core/src/utils/id.ts` r. 3-5; `@better-auth/utils` 0.5.1 `dist/random.mjs` (campionamento a rifiuto su `crypto.getRandomValues`); `packages/better-auth/src/db/internal-adapter.ts` r. 1342-1382 e 1512-1634; `packages/drizzle-adapter/src/drizzle-adapter.ts` r. 1116-1128. Nel dist 1.7.27 `reset-password:` compare solo in `password.mjs` r. 77, 125 e 154, sempre tramite `internalAdapter`.

**Verifica indipendente.** Confermato sul sorgente al tag v1.7.27, comprese le due cautele e i cambiamenti da 1.7.18. In 1.7.28 `password.mjs` e le funzioni di `verification` non cambiano.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Ricontrollato in better-auth 1.7.27:
> - il token di reset (`generateId(24)`: 24 caratteri alfanumerici, circa 143 bit) sta in `verification` con identificatore `reset-password:<token>`;
> - si cerca per identificatore;
> - si consuma all'uso con `consumeVerificationValue`, che con Drizzle e PostgreSQL è un `DELETE … RETURNING` atomico;
> - con `storeIdentifier` l'hash lo applicano `createVerificationValue`, `findVerificationValue` e `consumeVerificationValue`, e anche `deleteVerificationByIdentifier`, `updateVerificationByIdentifier` e `reserveVerificationValue`, sempre con lo stesso calcolo: SHA-256 dell'identificatore intero, in base64url senza padding.

**Resta da fare nel compito.** Un test d'integrazione sulla versione installata: un secondo uso dello stesso link dà `INVALID_TOKEN`, e in `verification` non c'è mai il token in chiaro.

### 7. `twoFactorEnabled` decide la richiesta del secondo fattore <!-- 1:79c1 -->

**Domanda** (03, riga 79: «è `user.twoFactorEnabled = false` che fa smettere a Better Auth 1.7.18 di chiedere la verifica in due passaggi»). Nella versione installata è ancora `user.twoFactorEnabled = false`, e non l'assenza di righe in `twoFactor`, a far smettere il login con password di chiedere il secondo fattore? Su questo si basa `admin:reset-2fa`.

**Esito.** Confermato in 1.7.27. L'hook `after` del plugin si applica a `/sign-in/email`, `/sign-in/username` e `/sign-in/phone-number`. La sua prima istruzione è `if (!data?.user.twoFactorEnabled) return;`, dove `data` è `ctx.context.newSession`, creato da `/sign-in/email` con l'utente appena letto dal database (`findUserByEmail`).
- Con `twoFactorEnabled = false` il login si completa senza secondo fattore, qualunque riga ci sia in `twoFactor`.
- La riga di `twoFactor` serve solo a costruire `twoFactorMethods`: `totp` compare solo se la riga esiste e `verified !== false`. Con `twoFactorEnabled = true` e nessuna riga, l'utente riceve `twoFactorRedirect: true` con `twoFactorMethods: []` e resta bloccato (`verify-totp` risponde `TOTP_NOT_ENABLED`, `verify-backup-code` risponde `BACKUP_CODES_NOT_ENABLED`).
- L'unica altra via per saltare il secondo fattore è un cookie `trust_device` valido, che il rifiuto di `trustDevice` esclude.

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 22-26 (`signInPaths`), r. 304-309 (`if (!data?.user.twoFactorEnabled) return;`) e r. 361-379 (`twoFactorMethods`).
- `better-auth@1.7.27:dist/api/routes/sign-in.mjs` r. 320 (`findUserByEmail(email.toLowerCase(), { includeAccounts: true })`).
- `better-auth@1.7.18:dist/plugins/two-factor/index.mjs` r. 309: stessa istruzione.
- Verificatore, sorgente al tag v1.7.27: `src/plugins/two-factor/index.ts` r. 55-59, 543-551 e 644-671; `totp/index.ts` r. 292-297; `backup-codes/index.ts` r. 339-344. Nel dist 1.7.27 `shouldRequireTwoFactor` è usato solo dal plugin anonymous (`plugins/anonymous/index.mjs` r. 192).

**Verifica indipendente.** Confermato. Il dist 1.7.18 ha la stessa riga 309, e 1.7.28 non cambia `index.mjs`.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Riverificato in better-auth 1.7.27, identico in 1.7.18 e 1.7.28. L'hook after di `twoFactor` su `/sign-in/email` esce subito se `user.twoFactorEnabled` è falso (riga 309 di `dist/plugins/two-factor/index.mjs`). Le righe di `twoFactor` contano solo per l'elenco `twoFactorMethods`: con `twoFactorEnabled = true` e nessuna riga, l'utente riceverebbe `twoFactorRedirect` con `twoFactorMethods: []`.

**Resta da fare nel compito.** Ricontrollare sulla versione installata (oggi 1.7.28, invariata). Il test ACC-014 già previsto lo prova: login con la nuova password senza richiesta del TOTP.

### 8. Recupero password: scadenza, identificatore, revoca delle sessioni, `onPasswordReset` <!-- 1:97c1 -->

**Domanda** (03, riga 97: «Verificato in Better Auth 1.7.18: `resetPasswordTokenExpiresIn` (secondi) è il nome dell'opzione di scadenza; il token di reset sta in `verification.identifier` (`reset-password:<token>`)»). Quattro punti da ricontrollare:
1. l'opzione di scadenza si chiama `emailAndPassword.resetPasswordTokenExpiresIn`, in secondi;
2. il token sta in `verification.identifier` come `reset-password:<token>` ed è cercato per identificatore;
3. `revokeSessionsOnPasswordReset: true` revoca tutte le sessioni dell'utente ma non cancella le righe `2fa-*` di `verification`;
4. `onPasswordReset({ user }, request)` è chiamata dopo il reset.

**Esito.** Tutti e quattro valgono in 1.7.27.
1. La scadenza è in secondi: `getDate(resetPasswordTokenExpiresIn || 3600, 'sec')`. Con 1800 sono 30 minuti.
2. Il token sta in `verification.identifier` come `reset-password:<token>`, prima della trasformazione di `storeIdentifier`, e si cerca con `findVerificationValue('reset-password:' + token)`.
3. Con `revokeSessionsOnPasswordReset: true`, `resetCredentialPassword` chiama `internalAdapter.deleteUserSessions(userId)`. Senza `secondaryStorage` questa cancella tutte le righe di `session` dell'utente e non tocca `verification`: le righe `2fa-*` restano. Ce ne sono due tipi:
   - `2fa-<20 caratteri>`, la sessione provvisoria del TOTP, con `value` = id dell'utente;
   - `2fa-attempts-2fa-…`, con `value` = numero dei tentativi.

   La cancellazione della specifica (`"value" = <userId> AND "identifier" LIKE '2fa-%'`) toglie la prima, e basta: senza di essa `verifyTwoFactor` risponde `INVALID_TWO_FACTOR_COOKIE`. La riga dei tentativi resta e scade con il cookie (600 s di predefinito).
4. `onPasswordReset({ user }, ctx.request)` è chiamata dopo `resetCredentialPassword`: dopo il consumo del token, la revoca delle sessioni e il salvataggio della password, fuori dalla transazione. Se lancia un errore, la risposta è un errore ma il reset è già avvenuto (documentazione). Con l'adattatore Drizzle della specifica, senza `transaction: true`, quei tre passi non sono nemmeno in una transazione.

**Prove.**
- `@better-auth/core@1.7.27:dist/types/init-options.d.mts` r. 745-750 («Number of seconds the reset password token is valid for. @default 1 hour»).
- `better-auth@1.7.27:dist/utils/date.mjs` (`getDate` con unità `"sec"`) e `dist/api/routes/password.mjs` r. 73 e 164 (chiamata di `onPasswordReset({ user }, ctx.request)`).
- `better-auth@1.7.27:dist/utils/password.mjs` r. 31-45 (`resetCredentialPassword`: `runWithTransaction`, `consumeResetToken`, `deleteUserSessions`, poi la password).
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 534-541 (`deleteUserSessions` senza `secondaryStorage` → `deleteManyWithHooks` su `session`).
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 343-354 (righe `2fa-…` e `2fa-attempts-…`).
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/authentication/email-password.mdx r. 327 («If the callback throws, the request returns an error, but the reset has already taken effect») e r. 398-402 («The Drizzle and Prisma adapters use transactions only when you pass `transaction: true`»).
- `@better-auth/drizzle-adapter@1.7.27:dist/index.mjs` r. 565: `transaction: config.transaction ?? false` (uguale in 1.7.18).
- Verificatore, sorgente al tag v1.7.27: `packages/core/src/types/init-options.ts` r. 843-859; `src/api/routes/password.ts` r. 125-136 e 316-323; `src/utils/password.ts` r. 40-64; `src/db/internal-adapter.ts` r. 1024-1033; `src/plugins/two-factor/index.ts` r. 617-631; `src/api/dispatch.ts` r. 431-440 e 453; `packages/drizzle-adapter/src/drizzle-adapter.ts` r. 160-167 e 1256-1269.

**Verifica indipendente.** Confermato, con quattro aggiunte del verificatore:
- la precisazione sulle righe `2fa-attempts-*` c'è già in ACC-014 (r. 79);
- aggiungere `transaction: true` cambierebbe anche la costituzione: 00 §6 (r. 120) fissa l'adattatore «sempre» come `drizzleAdapter(db, { provider: 'pg', camelCase: true })`;
- se `onPasswordReset` lancia un errore che non è un `APIError`, gli hook `after` non girano; anche con un `APIError` la riga `pwned_check_skipped` non si scrive, perché `returned` è un errore e la regola della specifica scrive solo a endpoint riuscito. Il consiglio di intercettare gli errori vale in entrambi i casi;
- le note di 1.7.28 (#12806, #12858) riguardano `secondaryStorage`, che il progetto non usa; `password.mjs` e `utils/password.mjs` sono invariati.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Ricontrollato in better-auth 1.7.27: i quattro punti valgono come in 1.7.18. Aggiunte:
>
> (a) La riga `2fa-attempts-…` ha `value` = numero di tentativi, non l'id dell'utente. La cancellazione per `value` in `onPasswordReset` e dopo `/change-password` toglie quindi la riga `2fa-<id>`, che basta a chiudere la sessione provvisoria; la riga dei tentativi scade da sola.
>
> (b) `onPasswordReset` gira dopo il salvataggio della password: un suo errore dà una risposta d'errore a reset già avvenuto. Per questo non deve lanciare errori per il registro o per l'email: li intercetta e li scrive nel log.
>
> (c) Con `drizzleAdapter` senza `transaction: true`, consumo del token, revoca delle sessioni e nuova password non stanno in una transazione (vedi la scelta in ACC-T01).

**Resta da fare nel compito.** In ACC-T04: il test ACC-013 sulla versione installata (scadenza di 1800 s, revoca di tutte le sessioni, cancellazione della riga `2fa-<id>`, `password_reset` nel registro); `onPasswordReset` che intercetta gli errori di registro ed email. In ACC-T01: decidere su `transaction: true`; se si sceglie, va cambiata anche 00 §6 (r. 120). Vedi anche «Altre scoperte», n. 7.

### 9. Forma di `verification.storeIdentifier` e funzione di hash <!-- 1:98#1 -->

**Domanda** (03, riga 98: «[VERIFICA: forma esatta dell'opzione in `init-options.d.mts` di Better Auth 1.7.18 e funzione di hash usata da `hashed`]»). Qual è la forma esatta di `verification.storeIdentifier`? `overrides` vale per prefisso dell'identificatore? Quale funzione di hash applica `hashed`?

**Esito.** Risolto in 1.7.27.
- Il tipo sta in `@better-auth/core` (`dist/types/init-options.d.mts`) ed è riesportato da `better-auth` (`StoreIdentifierOption`). Forma esatta: `StoreIdentifierOption = 'plain' | 'hashed' | { hash: (identifier: string) => Promise<string> }`; in `verification`, `storeIdentifier?: StoreIdentifierOption | { default: StoreIdentifierOption; overrides?: Record<string, StoreIdentifierOption> }`, con `@default "plain"`. Il valore della specifica `{ default: 'plain', overrides: { 'reset-password:': 'hashed' } }` è valido.
- `overrides` vale per prefisso: `getStorageOption` scorre `Object.entries(overrides)` nell'ordine di inserimento e prende la prima chiave per cui `identifier.startsWith(prefisso)`; se nessuna corrisponde, vale `default`.
- `hashed` (`defaultKeyHasher`): SHA-256 dei byte UTF-8 dell'identificatore intero, prefisso compreso (`reset-password:<token>`), con Web Crypto `subtle.digest` tramite `createHash` di `@better-auth/utils` 0.5.1. Il risultato è in base64url senza padding: 43 caratteri `[A-Za-z0-9_-]`, senza sale né chiave, deterministico. Nel database l'`identifier` è quindi l'hash, senza il prefisso `reset-password:`.
- L'opzione la applicano sei funzioni dell'adattatore interno, tutte con `getStorageOption` più `processIdentifier`: `createVerificationValue`, `findVerificationValue`, `deleteVerificationByIdentifier`, `consumeVerificationValue`, `reserveVerificationValue` e `updateVerificationByIdentifier`.
- `findVerificationValue` e `consumeVerificationValue` riprovano anche l'identificatore in chiaro se l'hash non trova nulla (righe scritte prima dell'opzione); qui è innocuo, perché `hashed` vale dall'inizio.

**Prove.**
- `@better-auth/core@1.7.27:dist/types/init-options.d.mts` r. 22-24 e 1223-1233.
- `better-auth@1.7.27:dist/db/verification-token-storage.mjs` r. 4-23 (`defaultKeyHasher`, `getStorageOption`); sorgente `packages/better-auth/src/db/verification-token-storage.ts` r. 5-50 al tag v1.7.27.
- `@better-auth/utils@0.5.1:dist/hash.mjs` (`createHash` con `getWebcryptoSubtle().digest`).
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 750-753 e 800-801; nel dist `storeIdentifier` compare solo qui, alle r. 751, 768, 823, 851, 964 e 1002.
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/reference/options.mdx r. 582-587 («Custom `storeIdentifier` hashers should hash the complete identifier, including its purpose prefix»).
- Verificatore, sorgente al tag v1.7.27: `packages/core/src/types/init-options.ts` r. 40-43 e 1373-1378; `internal-adapter.ts` r. 1346, 1384, 1472, 1515, 1676 e 1738 (stesse sei chiamate in v1.7.18); in `@better-auth/utils` 0.5.1 `dist/base64.mjs` l'alfabeto url-safe termina con `-_`.

**Verifica indipendente.** Confermato, anche la conseguenza che nessuna query SQL riconosce le righe `reset-password:` per prefisso. Nessuna differenza di sostanza fra 1.7.18 e 1.7.27. In 1.7.28 `verification-token-storage.mjs` e `init-options.d.mts` sono invariati e le sei funzioni non cambiano (in `internal-adapter.mjs` le righe scalano di 31). 1.7.28 aggiunge `db/verification.mjs` (`createOrFindVerification`), che usa lo stesso calcolo ma serve solo a email-otp e phone-number, non al recupero password.

**Per la specifica.** Nota da aggiungere al posto del segno. Testo proposto:

> Esito [VERIFICA] (better-auth 1.7.27; il tipo sta in `@better-auth/core/dist/types/init-options.d.mts`): `storeIdentifier?: 'plain' | 'hashed' | { hash(identifier): Promise<string> } | { default, overrides?: Record<prefisso, opzione> }`.
> - `overrides` vale per prefisso: confronto con `startsWith`, vince la prima chiave che corrisponde.
> - `hashed` è SHA-256 dell'identificatore intero, prefisso compreso, in base64url senza padding (43 caratteri), senza sale né chiave. Va bene perché il token ha circa 143 bit casuali.
> - Nel database `identifier` è l'hash e non contiene più `reset-password:`: nessuna query SQL può riconoscere queste righe per prefisso.
> - L'opzione la applicano `createVerificationValue`, `findVerificationValue`, `consumeVerificationValue`, `deleteVerificationByIdentifier`, `updateVerificationByIdentifier` e `reserveVerificationValue`.
> - `find` e `consume` riprovano anche l'identificatore in chiaro, per le righe scritte prima dell'opzione.

**Resta da fare nel compito.** Un test: dopo `/request-password-reset` la riga di `verification` ha `identifier` = base64url(SHA-256(`'reset-password:' + token`)), e nessuna riga contiene il token in chiaro. Ricontrollare sulla versione installata (1.7.28 non tocca questi file).

### 10. Regola `'/**'` che restituisce `undefined` <!-- 1:100#1 1:189c1 -->

**Domanda** (03, riga 100: «[VERIFICA] risolto: una regola funzione che restituisce `undefined` fa ricadere il percorso sulla regola predefinita o speciale di Better Auth»; stessa affermazione nella riga del compito, 03, riga 189: «la regola `'/**'` ultima, che restituisce `undefined` per gli IP non esenti: verificato in 1.7.18 che ricade sulla regola predefinita»). Nella versione installata una regola funzione di `customRules` che restituisce `undefined` lascia ancora in vigore la regola predefinita o speciale? Così per gli IP non esenti `'/**'` lascia i limiti predefiniti (100 richieste ogni 10 secondi).

**Esito.** A runtime sì, ma la forma scritta nella specifica non passa il controllo dei tipi.
- Runtime, in 1.7.27: il valore restituito dalla funzione va in `resolved`. Se è un oggetto, sostituisce finestra e massimo; se è `false`, la richiesta non è limitata; se è `undefined`, restano i valori già scelti (regola speciale, regola del plugin o globale di 100 ogni 10 s). Prova della ricerca, con le regole della specifica e un IP non esente: `/get-session` 10 s e 100; `/sign-in/social` e `/change-password` 10 s e 3; `/send-verification-email` 60 s e 3. Per l'IP esente nessun limite.
- Tipi: in `@better-auth/core` la regola funzione di `customRules` ha il tipo `(request: Request, currentRule: BetterAuthRateLimitRule) => Awaitable<false | BetterAuthRateLimitRule>`, che non ammette `undefined`. Con il TypeScript 6.0.3 del progetto e `strict: true`, `'/**': (req) => isTestAllowedIp(req) ? false : undefined` dà TS2322 (`Type 'undefined' is not assignable to type 'Awaitable<false | BetterAuthRateLimitRule>'`): `pnpm typecheck` fallirebbe.
- Alternativa equivalente: `'/**': (req, currentRule) => isTestAllowedIp(req) ? false : currentRule`. Passa il controllo dei tipi, e la funzione riceve proprio `{ window: currentWindow, max: currentMax }` della regola in vigore: restituirlo lascia gli stessi valori. Anche la documentazione cita solo oggetti, `false` e funzioni che restituiscono una regola o `false`.

**Prove.**
- `better-auth@1.7.27:dist/api/rate-limiter/index.mjs` r. 268-277 (`const resolved = typeof customRule === "function" ? await customRule(req, { window: currentWindow, max: currentMax }) : customRule; if (resolved) { … } if (resolved === false) return null;`).
- `@better-auth/core@1.7.27:dist/types/init-options.d.mts` r. 213-215 (in 1.7.18 r. 214-216, stesso testo); sorgente al tag v1.7.27 `packages/core/src/types/init-options.ts` r. 265-274 e `packages/core/src/types/helper.ts` r. 10 (`Awaitable<T> = T | Promise<T>`).
- Prova di tipo della ricerca (TypeScript 6.0.3, `strict: true`, tipo copiato da `init-options.d.mts`, compilazione in memoria), rifatta dal verificatore anche con `noUncheckedIndexedAccess` e le regole complete della specifica: errore solo sulla riga `'/**'`; l'oggetto con la forma `currentRule` (e con `'/reset-password/*': false`) non dà errori.
- Prova della ricerca: copia del limitatore 1.7.27 con le regole della specifica (valori qui sopra).
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/rate-limit.mdx r. 226 («you can set it to `false` or return `false` from the custom rule function»).
- Da 1.7.18: nel limitatore cambiano solo i commenti del bundler; in `init-options.ts` il blocco di `customRules` è identico.

**Verifica indipendente.** Confermato. Il verificatore aggiunge che la stessa affermazione sta nella riga del compito ACC-T04 (r. 189): la correzione va scritta lì, nella configurazione della r. 100 e nella nota d'esito della r. 100, non solo nel codice.

**Per la specifica.** Da correggere. Nella configurazione della r. 100 la regola `'/**': (req) => isTestAllowedIp(req) ? false : undefined` diventa `'/**': (req, currentRule) => isTestAllowedIp(req) ? false : currentRule`. Nella nota d'esito della r. 100 va il testo proposto qui sotto:

> Correzione: la regola finale di `customRules` si scrive `'/**': (req, currentRule) => isTestAllowedIp(req) ? false : currentRule`, al posto di `… ? false : undefined`. Verificato su better-auth 1.7.27 (uguale in 1.7.18). A runtime anche `undefined` lascia in vigore la regola già scelta (speciale, del plugin o globale di 100 ogni 10 s). Ma il tipo di `customRules` (`(request, currentRule) => Awaitable<false | BetterAuthRateLimitRule>`, in `init-options.d.mts` di `@better-auth/core`) non ammette `undefined`, e con `strict: true` `pnpm typecheck` fallisce. `currentRule` è proprio la regola in vigore (i `{ window, max }` calcolati prima delle regole personalizzate), quindi restituirlo ha lo stesso effetto.

Nella r. 189 la stessa correzione, per esempio: «la regola `'/**'` ultima, che per gli IP non esenti restituisce `currentRule`, cioè lascia in vigore la regola predefinita o speciale (verificato in 1.7.27; `undefined` avrebbe lo stesso effetto ma non passa `pnpm typecheck`)».

**Resta da fare nel compito.** Scrivere la regola `'/**'` nella forma con `currentRule` e controllarla con `pnpm typecheck`. Facoltativo: un test in cui un IP non esente riceve 429 alla 101ª richiesta a `get-session` in 10 s, a prova che `'/**'` lascia in vigore il limite predefinito.

### 11. Prima chiave, jolly, regole funzione e sostituzione in `customRules` <!-- 1:100c1 -->

**Domanda** (03, riga 100: «Better Auth usa la **prima** chiave di `customRules` che corrisponde al percorso»). Quattro punti da ricontrollare nel limitatore della versione installata:
1. si usa la prima chiave di `customRules` che corrisponde al percorso;
2. le chiavi con `*` non attraversano `/`, per cui serve `'/**'`;
3. una regola funzione può restituire `false` (nessun limite) o `{ window, max }`;
4. una chiave sostituisce la regola predefinita del percorso (per `/request-password-reset` 3 richieste ogni 60 s).

**Esito.** In 1.7.27 reggono tutti e quattro.
1. `Object.keys(customRules).find(...)` prende la prima chiave che corrisponde, nell'ordine di inserimento; con `*` il confronto è a jolly, senza `*` è un'uguaglianza esatta. Prova della ricerca: con `{ '/sign-in/email': { window: 900, max: 10 }, '/**': funzione }` l'IP esente su `/sign-in/email` resta limitato a 900 s e 10; con `'/**'` per prima, un IP non esente su `/sign-in/email` riceve la regola speciale di 10 s e 3, e la regola specifica non viene mai letta.
2. `wildcardMatch(p)` senza opzioni usa il separatore `/`: `*` non attraversa `/`, `**` attraversa i segmenti. `/two-factor/*` corrisponde a `/two-factor/verify-totp`, ma non a `/two-factor/a/b` né a `/two-factor`; `/*` non corrisponde a `/two-factor/verify-totp`; `/**` corrisponde a tutto.
3. Una regola funzione, anche asincrona, può restituire `false` (nessun limite e nessuna riga scritta) oppure `{ window, max }`, che sostituisce i valori.
4. La chiave sostituisce la regola speciale o del plugin del percorso: per `/request-password-reset` valgono 900 s e 5 con la chiave, 60 s e 3 senza.

**Prove.**
- `better-auth@1.7.27:dist/api/rate-limiter/index.mjs` r. 262-266 (`find` con `wildcardMatch(p)(path)` o `p === path`), r. 249-261 (regola speciale e del plugin scelte prima) e r. 273-277.
- `better-auth@1.7.27:dist/utils/wildcard.mjs` r. 21, 26-27, 67 e 99 (`transform(pattern, separator = true)`, separatore `/`).
- Prova della ricerca: copia di `wildcard.mjs` e del limitatore 1.7.27 (esiti qui sopra).
- Verificatore, sorgente al tag v1.7.27: `packages/better-auth/src/api/rate-limiter/index.ts` r. 361-407; `src/utils/wildcard.ts` r. 45-47, 58-66, 116-121, 134-135 e 236; test ufficiali `rate-limiter.test.ts` r. 535-602. Regex ricavate a mano da `transform` e provate con node (nessun codice scaricato eseguito).
- Da 1.7.18: `rate-limiter/index.ts` e `wildcard.ts` hanno lo stesso SHA-1 ai tag v1.7.18 e v1.7.27; nel dist cambiano solo i commenti `//#region`.

**Verifica indipendente.** Confermato. Anche i test ufficiali lo mostrano: con `'/sign-in/*'` a 10 s e 2, `signIn.email` riceve 429 dalla terza richiesta; con `'/get-session': false`, 110 richieste passano senza errori.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Riverificato su better-auth 1.7.27 (il file del limitatore è identico a quello di 1.7.18, salvo i commenti del bundler):
> - vale la prima chiave di `customRules` che corrisponde, nell'ordine di inserimento (con `*` confronto a jolly, senza `*` uguaglianza esatta);
> - `*` non attraversa `/`, mentre `'/**'` corrisponde a ogni percorso;
> - una regola funzione, anche asincrona, può restituire `false` (nessun limite e nessuna riga scritta) oppure `{ window, max }`;
> - la chiave sostituisce la regola speciale o del plugin del percorso (`/request-password-reset`: 3 ogni 60 s senza chiave, 5 ogni 900 s con la chiave).

**Resta da fare nel compito.** Niente, salvo ripetere il confronto di `dist/api/rate-limiter/index.mjs` se ACC-T01 installa una versione successiva a 1.7.28 (con la 1.7.28 il file è identico: «Altre scoperte», n. 14).

### 12. Limiti propri di Better Auth con `enabled: true` <!-- 1:100c2 -->

**Domanda** (03, riga 100: «con `enabled: true` Better Auth 1.7 applica anche limiti propri: uno globale di 100 richieste ogni 10 secondi per IP e percorso, che copre anche `get-session`, e una regola predefinita su `/sign-in*`»). Con `rateLimit.enabled: true` la versione installata applica ancora questi limiti propri? Per l'IP esente li copre la regola `'/**'`?

**Esito.** Sì. L'elenco della specifica è incompleto, ma l'affermazione è giusta.
- Limite globale: `enabled: options.rateLimit?.enabled ?? isProduction`, `window: … || 10`, `max: … || 100`. Dove nessuna regola speciale, del plugin o personalizzata corrisponde, valgono 100 richieste ogni 10 s per chiave IP più percorso: anche su `/get-session`, `/passkey/*`, `/reset-password` e `/sign-out`.
- Regole speciali: 3 ogni 10 s sui percorsi che iniziano con `/sign-in`, `/sign-up`, `/change-password` e `/change-email`; 3 ogni 60 s su `/request-password-reset`, `/send-verification-email`, `/forget-password*`, `/email-otp/send-verification-otp` e `/email-otp/request-password-reset`.
- Plugin: `twoFactor` aggiunge 3 ogni 10 s sui percorsi che iniziano con `/two-factor/` (qui sostituita dalla chiave del progetto); il plugin passkey non ha regole.
- Prova della ricerca con le regole della specifica. IP esente: 11 richieste a `/sign-in/email`, 11 a `/two-factor/verify-totp`, 6 a `/request-password-reset` e 101 a `/get-session`, senza nessun 429 e senza righe scritte. IP non esente: la 101ª richiesta a `get-session` in 10 s riceve 429 (`X-Retry-After: 10`), e così la 4ª a `/sign-in/social` in 10 s.

**Prove.**
- `better-auth@1.7.27:dist/context/create-context.mjs` r. 170-176.
- `better-auth@1.7.27:dist/api/rate-limiter/index.mjs` r. 305-319 (`getDefaultSpecialRules`).
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 389-395 (`rateLimit: [{ pathMatcher(path) { return path.startsWith("/two-factor/"); }, window: 10, max: 3 }]`, uguale in 1.7.18).
- `@better-auth/passkey` 1.7.27 e 1.7.18: nessuna occorrenza di `rateLimit` né di `pathMatcher` nei file `.mjs`.
- Prova della ricerca: copia del limitatore 1.7.27, IP esente `127.0.0.1` e IP non esente `203.0.113.7`.
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/rate-limit.mdx r. 7-10 e 44-48.
- Verificatore, sorgente al tag v1.7.27: `src/context/create-context.ts` r. 357-365; `src/api/rate-limiter/index.ts` r. 440-469 e 361-380; `src/plugins/two-factor/index.ts` r. 685-693. `create-context.ts` e `two-factor/index.ts` hanno lo stesso SHA-1 ai tag v1.7.18 e v1.7.27.

**Verifica indipendente.** Confermato. Il verificatore ha seguito a mano gli esiti per un IP non esente. Per l'IP esente tutte le regole restituiscono `false`, e quindi nessuna riga; fa eccezione solo `'/__rl-window'`, regola oggetto, che però nessuno chiama.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Riverificato su better-auth 1.7.27 (uguale in 1.7.18). Con `enabled: true` restano i limiti propri di Better Auth:
> - globale: 100 richieste ogni 10 s per IP e percorso, anche su `get-session`, `/passkey/*` e `/reset-password`;
> - regola speciale di 3 ogni 10 s sui percorsi che iniziano con `/sign-in`, `/sign-up`, `/change-password`, `/change-email`;
> - regola speciale di 3 ogni 60 s su `/request-password-reset`, `/send-verification-email`, `/forget-password*` e sui due percorsi di email-otp;
> - regola del plugin `twoFactor` di 3 ogni 10 s su `/two-factor/*`, qui sostituita dalla chiave del progetto; il plugin passkey non ne aggiunge.
>
> Per l'IP esente `'/**'` le annulla tutte. Per gli altri IP restano in vigore dove nessuna chiave specifica corrisponde (per esempio `/change-password`, 3 ogni 10 s).

**Resta da fare nel compito.** Niente, salvo ripetere il controllo se ACC-T01 installa una versione successiva a 1.7.28 (con la 1.7.28 il limitatore è identico: «Altre scoperte», n. 14).

### 13. Storage su database e pulizia delle righe di `rateLimit` <!-- 1:100c3 -->

**Domanda** (03, riga 100: «lo storage su database viene ricostruito a ogni richiesta e la sua pulizia (`deleteExpiredRows`) cancella le righe di `rateLimit` più vecchie di `longestObservedWindow`, che si calcola solo dalle regole **non** funzione»). Con `storage: 'database'` lo storage si ricostruisce ancora a ogni richiesta? `deleteExpiredRows` cancella ancora le righe più vecchie di `longestObservedWindow`, calcolato solo dalle regole non funzione? È la ragione della regola `'/__rl-window': { window: 900, max: 1 }`.

**Esito.** Sì, con un dettaglio in più.
- Storage ricostruito: `onRequestRateLimit` chiama `getRateLimitStorage` a ogni richiesta. Con `storage: 'database'` e senza `customStorage` questa restituisce un nuovo `createDatabaseStorageWrapper(ctx)`, che ricalcola `longestObservedWindow = Math.max(...getConfiguredRateLimitWindows(ctx))`. Le finestre considerate sono la globale, le speciali (10 e 60 s), quelle dei plugin (`twoFactor` 10 s) e, fra le chiavi di `customRules`, solo quelle che sono oggetti.
- Pulizia: `deleteExpiredRows` cancella le righe con `lastRequest` più vecchio di `now - longestObservedWindow * 1000`. Parte solo quando una richiesta trova scaduta la propria riga e la azzera, e gira con `ctx.runInBackgroundOrAwait`.
- Dettaglio in più: `consume` alza `longestObservedWindow` alla finestra della regola della richiesta in corso. Una pulizia scatenata da una richiesta a `/sign-in/email` (regola funzione, 900 s) usa quindi 900 s; una scatenata da `get-session` usa solo le regole non funzione: 60 s senza `'/__rl-window'`, 900 s con.
- Prova della ricerca: le finestre sono `[10, 10, 60, 10, 900]` con `'/__rl-window'` e `[10, 10, 60, 10]` senza. Scenario: dieci accessi a `/sign-in/email` a t=0, poi `get-session` a t=0 e a 13 minuti. Con `'/__rl-window'` la riga di `/sign-in/email` resta e l'undicesimo accesso a 13 minuti riceve 429; senza, la riga è cancellata e l'undicesimo accesso passa. 13 richieste hanno creato 13 storage.
- Tabella `rateLimit`: `key` stringa unica e obbligatoria, `count` numero, `lastRequest` numero `bigint` in millisecondi. Nessun'altra parte di better-auth scrive o cancella righe di `rateLimit`.

**Prove.**
- `better-auth@1.7.27:dist/api/rate-limiter/index.mjs` r. 292-303 (`onRequestRateLimit`), r. 196-233 (`getRateLimitStorage`), r. 82, 95, 133 e 174-176 (`longestObservedWindow`, innalzamento, `deleteExpiredRows`, `cutoff`), r. 187-195 (finestre, con `typeof customRule !== "function"`).
- `@better-auth/core@1.7.27:dist/db/get-tables.mjs` r. 33-56 (tabella `rateLimit`, uguale in 1.7.18).
- Test ufficiale al tag v1.7.27: `packages/better-auth/src/api/rate-limiter/rate-limiter.test.ts` r. 313-384 («prunes stale rows using the longest observed dynamic window»).
- Prova della ricerca: copia del limitatore 1.7.27, adattatore finto in memoria, `Date.now` simulato.
- Verificatore, sorgente al tag v1.7.27: `src/api/rate-limiter/index.ts` r. 116-121, 138-140, 149-166, 173-191, 230-241, 248-269, 271-329 e 429-431; `packages/core/src/db/get-tables.ts` r. 59-84 (stesso SHA-1 a v1.7.18). Dist 1.7.27: `context/create-context.mjs` r. 215-224 (`runInBackgroundOrAwait`); `@better-auth/drizzle-adapter@1.7.27:dist/index.mjs` r. 499 (`incrementOne`).

**Verifica indipendente.** Confermato, con due precisazioni:
- solo `lastRequest` è `bigint`; `count` è un numero;
- `runInBackgroundOrAwait` attende la pulizia solo se non c'è `advanced.backgroundTasks.handler`. La specifica non lo configura, quindi il test di conservazione della r. 189 è deterministico. Se un giorno si configura, il test deve aspettare la pulizia, altrimenti può passare anche senza `'/__rl-window'`.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Riverificato su better-auth 1.7.27 (uguale in 1.7.18). Lo storage su database si ricrea a ogni richiesta. La pulizia cancella le righe con `lastRequest` più vecchio di `longestObservedWindow`, che si calcola dalla finestra globale, dalle regole speciali (10 e 60 s), dalle regole dei plugin (twoFactor 10 s) e dalle sole chiavi di `customRules` che sono oggetti, più la finestra della regola della richiesta che scatena la pulizia. La pulizia parte solo quando una richiesta trova scaduta la propria riga e la azzera; se la scatena un altro percorso (per esempio `get-session`), usa 60 s senza `'/__rl-window'` e 900 s con.
>
> Per il test di ACC-004: la richiesta che scatena la pulizia deve venire da un IP non esente, perché l'IP esente non scrive né azzera righe, e deve trovare scaduta la propria riga di `get-session` (11 s dopo l'ultima richiesta, oppure con `lastRequest` retrodatato).

**Resta da fare nel compito.** Nel test della conservazione, far scatenare la pulizia da un IP non esente con la propria riga di `get-session` scaduta (attesa di 11 s, oppure `lastRequest` retrodatato come in 00 §5). La tabella `rateLimit` (migrazione scritta da joo) deve avere `key` UNIQUE: serve a `consume` quando due prime richieste arrivano insieme; per il verificatore lo dà già lo schema generato in ACC-T01. Vedi anche «Altre scoperte», n. 5.

### 14. `updateUser` con `input: false` e filtro `returned: false` <!-- 1:105#1 -->

**Domanda** (03, riga 105: «[VERIFICA] risolto: `internalAdapter.updateUser` scrive anche i campi con `input: false`, e `returned: false` è rispettato da `get-session`, `sign-in`, `change-password` e `verify-totp`, mentre `/passkey/verify-authentication` restituisce gli oggetti grezzi»). Nella versione installata `internalAdapter.updateUser` scrive ancora `recoveryPhone` (`input: false`)? `returned: false` è rispettato in quelle risposte? `/passkey/verify-authentication` restituisce ancora gli oggetti grezzi `{ session, user }`?

**Esito.** Sì su tutti e tre i punti, in better-auth 1.7.27 e `@better-auth/core` 1.7.27.
1. Scrittura: `internalAdapter.updateUser(userId, data)` passa da `updateWithHooks` all'`update` dell'adattatore. `transformInput` dell'adattatore scrive ogni campo dello schema presente nei dati, `user.additionalFields` compresi, senza guardare `input`. `input: false` lo applica solo `parseInputData` all'input degli endpoint. Quindi `recoveryPhone` si scrive; il campo va dichiarato in `user.additionalFields`, altrimenti `transformInput` lo scarta.
2. Filtro: `returned: false` lo applica `parseUserOutput`, che passa da `filterOutputFields`. Lo usano `get-session` in tutti i rami, `/sign-in/email` (per un utente con TOTP la risposta non contiene proprio `user`), `/change-password`, `/two-factor/verify-totp` e `/two-factor/verify-backup-code`.
3. `/passkey/verify-authentication` restituisce ancora `ctx.json({ session: s, user })`, con `user` preso da `findUserById`, che non filtra; `transformOutput` dell'adattatore restituisce tutti i campi dello schema. Senza l'hook di `sessionPolicy` la risposta conterrebbe `recoveryPhone`.

In più: anche `findSession` applica `parseUserOutput`. Quindi `ctx.context.session.user` e `auth.api.getSession` non contengono `recoveryPhone`. La route `POST /api/account/recovery-phone`, che legge la sessione con `auth.api.getSession` (r. 121), non trova lì il numero vecchio.

**Prove.**
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 650-657 (`updateUser`), r. 375-389 (`findSession` con `parseUserOutput`) e r. 633-642 (`findUserById`, `findOne` senza filtro).
- `@better-auth/core@1.7.27:dist/db/adapter/factory.mjs` r. 102-115 e 142 (`transformInput`) e r. 146-181 (`transformOutput`).
- `better-auth@1.7.27:dist/db/schema.mjs` r. 62-80 (`parseInputData`: `if (fields[key].input === false) …`) e r. 24-27 (`parseUserOutput`).
- `better-auth@1.7.27`: `dist/api/routes/sign-in.mjs` r. 369; `dist/api/routes/update-user.mjs` r. 191; `dist/plugins/two-factor/verify-two-factor.mjs` r. 63 e 107; `dist/plugins/two-factor/backup-codes/index.mjs` r. 235.
- `@better-auth/passkey@1.7.27:dist/index.mjs` r. 594-605 (`findUserById(passkey.userId)`, `return ctx.json({ session: s, user }, { status: 200 })`).
- Verificatore, sorgente al tag v1.7.27: `src/db/internal-adapter.ts` r. 1192-1209, 1163-1175 e 733-759; `src/db/with-hooks.ts` r. 103-155; `packages/core/src/db/adapter/factory.ts` r. 197-226 e 307-356; `packages/core/src/db/get-tables.ts` r. 243 (`...options.user?.additionalFields`); `src/db/schema.ts` r. 60-66 e 143-169; `src/api/routes/session.ts` r. 459-524 (`getSessionFromCtx` passa dall'endpoint `get-session`); `packages/passkey/src/routes.ts` r. 1042-1063.

**Verifica indipendente.** Confermato, anche il dato in più su `findSession`, che il verificatore giudica importante per la specifica: la §Endpoint dell'account (r. 121) fa leggere la sessione con `auth.api.getSession`, e il test di ACC-T04 sul secondo cambio di numero richiede il valore vecchio. Nota sui riferimenti: la r. 238 di `backup-codes/index.mjs` citata dalla ricerca è il ramo `disableSession`, vietato dal progetto; il percorso normale è `valid(ctx)` (r. 235), che passa da `verify-two-factor.mjs` r. 63 e 107 con lo stesso filtro. Fra 1.7.18, 1.7.27 e 1.7.28 questi punti non cambiano.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Ricontrollato su better-auth 1.7.27. `internalAdapter.updateUser` scrive anche i campi con `input: false`: l'adattatore non guarda `input`, che vale solo per l'input degli endpoint; il campo va dichiarato in `user.additionalFields`. `returned: false` è rispettato da `get-session`, `/sign-in/email`, `/change-password`, `/two-factor/verify-totp` e `/two-factor/verify-backup-code`, che passano tutti da `parseUserOutput`. `/passkey/verify-authentication` restituisce ancora `{ session, user }` grezzi. Anche `findSession` applica `parseUserOutput`, quindi `recoveryPhone` non c'è in `ctx.context.session.user` né in `auth.api.getSession`: `POST /api/account/recovery-phone` (valore vecchio) e la pagina `/sicurezza` (numero mascherato) lo leggono con `internalAdapter.findUserById(userId)` o con una query del progetto.

**Resta da fare nel compito.** Nel piano scrivere da dove la route e `/sicurezza` leggono `recoveryPhone`. I test di ACC-T04 e ACC-T03 già previsti. Ricontrollare sulla versione installata.

### 15. Cookie firmato `two_factor` e riga `2fa-<id>` <!-- 1:115#1 1:183c1 -->

**Domanda** (03, riga 115: «il cookie firmato `two_factor` porta l'identificatore della riga di `verification` (`2fa-<id>`), il cui `value` è l'id dell'utente (verificato in 1.7.18, [VERIFICA] risolto)»; stessa affermazione in 03, riga 183: «(verificato in 1.7.18 per la sessione provvisoria del TOTP: `identifier = '2fa-<id>'` e `value` = id dell'utente)»). Nella versione installata il cookie `two_factor` porta ancora l'identificatore `2fa-<id>`, con `value` = id dell'utente? Su questo si basano il contatore `two_factor_failures` e le cancellazioni `LIKE '2fa-%'` con `value` = id dell'utente. Nella stessa frase della r. 183: le righe `2fa-attempts-*` hanno come `value` il contatore e scadono entro 10 minuti.

**Esito.** Sì, regge in 1.7.27.
- Come nasce la sessione provvisoria. L'hook `after` di `twoFactor` sul login con password, per un utente con `twoFactorEnabled`:
  - crea `identifier = '2fa-' + generateRandomString(20)` (alfabeto `a-z`, `A-Z`, `0-9`, `-`, `_`);
  - scrive in `verification` la riga `{ value: <id dell'utente>, identifier, expiresAt: adesso + twoFactorCookieMaxAge }` (predefinito 600 s);
  - scrive una seconda riga `2fa-attempts-<identifier>`, cioè `2fa-attempts-2fa-…`, con `value` `'0'` (il contatore dei tentativi) e la stessa scadenza;
  - imposta il cookie firmato `two_factor`, con valore = identificatore. Il nome reale si ricava da `ctx.context.createAuthCookie('two_factor').name`: con i nomi di 03 r. 107 comincia con `__Host-` (per esempio `__Host-ba.two_factor`, sul modello di `__Host-ba.session_token`); senza quella configurazione sarebbe `__Secure-better-auth.two_factor`.
- Come la legge l'endpoint. `verifyTwoFactor` legge il cookie con `ctx.getSignedCookie(nome, ctx.context.secret)` e cerca la riga con `internalAdapter.findVerificationValue(cookie)`. Se manca o è scaduta risponde 401 `INVALID_TWO_FACTOR_COOKIE`; altrimenti usa `value` come id dell'utente.
- Cancellazioni. Con lo `storeIdentifier` del progetto (`default: 'plain'`, `hashed` solo per `reset-password:`) l'identificatore `2fa-…` resta in chiaro. Quindi `"identifier" LIKE '2fa-%' AND "value" = $userId` trova la riga e non prende le righe `2fa-attempts-*`, che hanno come `value` un numero.
- Due dettagli per l'hook prima del contatore. `getSignedCookie` restituisce `null` se il cookie manca o è malformato, e `false` se la firma non è valida. `findVerificationValue` restituisce anche una riga scaduta alla prima ricerca, poi la cancella: l'hook deve confrontare `expiresAt` da sé, oppure leggere con SQL per `identifier` esatto e `"expiresAt" > now()` (dedotto dal codice e dal test del commit #12626).
- Da 1.7.18 il formato del cookie e delle righe è invariato. Sono cambiate due cose: in 1.7.26 (#12626) `verifyTwoFactor` controlla subito la scadenza della riga e risponde 401 `INVALID_TWO_FACTOR_COOKIE` (in 1.7.18 la scadenza emergeva più tardi, con lo stesso 401); in `findVerificationValue` la pulizia globale delle righe scadute avviene al più una volta al minuto per processo dal 1.7.24 (#12593), e dal 1.7.26 la ricerca cancella le righe scadute dell'identificatore trovato.

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 341-355 (`const maxAge = options?.twoFactorCookieMaxAge ?? 600`, le due `createVerificationValue`, `ctx.setSignedCookie(twoFactorCookie.name, identifier, …)`).
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs` r. 18-23 (`getSignedCookie`, `findVerificationValue`, controllo di `expiresAt`, `findUserById(verificationToken.value)`).
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 804-820 (`findVerificationValue` restituisce `found` anche scaduta).
- `better-auth@1.7.27:dist/db/verification-token-storage.mjs` r. 14-20 (`getStorageOption`).
- `better-call@1.4.6:dist/context.mjs` r. 39-51 (`if (!value) return null; … ? signedValue : false`).
- Commit d34e6b1 (#12626, in 1.7.26): changeset `.changeset/two-factor-expired-challenge.md` e test in `internal-adapter.test.ts` («returns an expired verification value to only the first of sequential lookups between cleanups»).
- `better-auth@1.7.27:dist/cookies/index.mjs` r. 28-32 (nome del cookie con prefisso) e `dist/crypto/random.mjs` r. 3 (alfabeto di `generateRandomString`).
- Verificatore, sorgente al tag v1.7.27: `src/plugins/two-factor/index.ts` r. 610-637; `verify-two-factor.ts` r. 37-71; `src/db/internal-adapter.ts` r. 1436-1469. Dist di 1.7.18, 1.7.23, 1.7.24, 1.7.25, 1.7.26 e 1.7.27 (`verify-two-factor.mjs` r. 22; `VERIFICATION_CLEANUP_INTERVAL_MS = 6e4` da 1.7.24; in 1.7.18 `consumeVerificationValue` restituisce `null` per una riga scaduta).

**Verifica indipendente.** Confermato, anche sulla storia delle versioni. Nota del verificatore: in 1.7.24 e 1.7.25 una riga scaduta poteva tornare a più ricerche per un minuto (lo dice il changeset); la frase «alla prima ricerca» resta vera per 1.7.27. Anche `/reset-password` rifiuta la riga scaduta, quindi per l'utente l'esito non cambia. Il controllo di `expiresAt` nell'hook è coerente con la r. 115: «con la riga assente o scaduta, i due hook non fanno nulla». Nessun cambiamento in 1.7.28.

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Riverificato in better-auth 1.7.27; il formato è identico in 1.7.18 e 1.7.28. L'hook after di `twoFactor` su `/sign-in/email` crea tre cose:
> - la riga `2fa-<20 caratteri casuali>`, con `value` = id dell'utente e `expiresAt` = adesso + 600 s;
> - la riga `2fa-attempts-2fa-<…>`, con `value` = numero dei tentativi;
> - il cookie firmato `two_factor`, con valore = identificatore. Il nome reale, con il prefisso, si ricava da `ctx.context.createAuthCookie('two_factor').name`.
>
> Nell'hook prima del contatore:
> - leggere il cookie con `ctx.getSignedCookie(nome, ctx.context.secret)`, che dà null se manca e false se la firma non è valida;
> - leggere la riga con `ctx.context.internalAdapter.findVerificationValue(identificatore)`, oppure con una query sull'`identifier` esatto;
> - controllare `expiresAt > now`, perché `findVerificationValue` restituisce anche una riga scaduta. Se la riga è assente o scaduta l'hook non fa nulla; dal 1.7.26 l'endpoint risponde subito 401 `INVALID_TWO_FACTOR_COOKIE`.
>
> Gli identificatori `2fa-*` restano in chiaro, perché `storeIdentifier` ha `default: 'plain'` e l'override solo per `reset-password:`.

**Resta da fare nel compito.** Ricontrollare sulla versione installata (oggi 1.7.28, invariata su questo punto). L'hook del contatore deve controllare `expiresAt`. I test del contatore lo provano: senza cookie valido, o con la riga scaduta, nessuna scrittura in `two_factor_failures`. Per la cancellazione di `admin:reset-2fa` vedi il punto 20.

### 16. `hooks.after` che sostituisce la risposta <!-- 1:116c1 -->

**Domanda** (03, riga 116: «un `hooks.after` di `sessionPolicy` su `/list-sessions` sostituisce la risposta, restituendo `ctx.json(...)` (verificato in 1.7.18: un `hooks.after` sostituisce così la risposta)»). È la stessa domanda della riga 112, punto (c) di §`sessionPolicy`, che appartiene ad ACC-T03: «l'hook la sostituisce restituendo `ctx.json(...)` (un `hooks.after` sostituisce così la risposta, verificato in 1.7.18)». Nella versione installata un `hooks.after` di plugin che restituisce `ctx.json(...)` sostituisce ancora la risposta dell'endpoint? Restano i `Set-Cookie` del plugin e dell'hook?

**Esito.** Sì, su better-auth 1.7.27 con better-call 1.4.6. Letto nel codice:
- Prima dell'endpoint il dispatcher imposta `asResponse = false` e `returnHeaders = true`. In quel contesto `ctx.json(x)` restituisce `x`, e il middleware di `createAuthMiddleware` restituisce `{ headers, response }`.
- `runAfterHooks` scrive ogni valore diverso da `undefined` in `ctx.context.returned`; poi `result.response = after.response`. Ordine degli hook `after`: prima quello alla radice della configurazione, poi quelli dei plugin, nell'ordine di `plugins[]`. Vince l'ultimo che restituisce un valore.
- `Set-Cookie` si somma sempre con `append`: prima quelli dell'endpoint, poi quelli di ogni hook. `setSessionCookie` aggiunge senza togliere i precedenti; `expireCookie` invece toglie i `Set-Cookie` già presenti con lo stesso nome.
- Il plugin `twoFactor` usa lo stesso meccanismo: sostituisce la risposta di `/sign-in/email` con `ctx.json({ twoFactorRedirect: true, … })`.
- Dedotto: l'hook legge la risposta originale da `ctx.context.returned`, che può essere un `APIError`; `parseUserOutput` si importa da `better-auth/db`, con la firma `parseUserOutput(options, user)`.
- Per la r. 112 (ACC-T03) valgono ancora anche i presupposti dei punti (a) e (b): `/passkey/verify-authentication` cerca la credenziale con `credentialID = ctx.body.response.id`, chiama `setSessionCookie(ctx, { session: s, user })` senza terzo argomento e restituisce `{ session: s, user }` grezzi.
- Da 1.7.18 la sostituzione della risposta è identica; `mergeResponseHeaders` ora passa da `mergeHeader`, che lascia `Set-Cookie` in `append`. In 1.7.28 `dispatch.mjs`, `cookies/index.mjs` e il plugin passkey sono invariati.

**Prove.**
- `better-auth@1.7.27:dist/api/dispatch.mjs` r. 129-157 (`runAfterHooks`), r. 249-268 (`asResponse = false`, `returnHeaders = true`, `result.response = after.response`) e r. 33-36 (`mergeHeader`: `set-cookie` in `append`).
- `better-call@1.4.6:dist/context.mjs` r. 72-73 (`if (!context.asResponse) return json`) e `dist/middleware.mjs` r. 15-19 (`return context.returnHeaders ? { headers, response } : response`).
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 303-379.
- Test ufficiali al tag v1.7.27: `packages/better-auth/src/api/to-auth-endpoints.test.ts` r. 325-330 («should return the last hook returned response») e r. 404-410 («set cookies from both hook»).
- `@better-auth/passkey@1.7.27:dist/index.mjs` r. 556-562 e 594-605.
- `better-auth@1.7.27:dist/cookies/index.mjs` r. 169-183 (`setSessionCookie`) e r. 237-243 (`expireCookie` → `removeSetCookieEntries`).
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/hooks.mdx r. 70, 144-150 e 227 («this could be a successful response or an APIError»).
- Verificatore, sorgente ai tag v1.7.27 (better-auth) e v1.4.6 (better-call): `src/api/dispatch.ts` r. 88-92, 245-289, 304-327 e 419-462; `src/cookies/index.ts` r. 356-402 e 421-437; `src/context/create-context.ts` r. 380-382 (`setNewSession`); better-call `src/context.ts` r. 239 e 340-342, `src/middleware.ts` r. 151-158. `dist/db/index.mjs` di better-auth esporta `parseUserOutput`.

**Verifica indipendente.** Confermato (risposta del punto della r. 112, la stessa domanda). Il verificatore ha controllato anche due presupposti: nel middleware `ctx.context` è lo stesso oggetto del dispatcher, quindi l'hook legge davvero `ctx.context.returned`; `setNewSession` usa `this`, quindi `ctx.context.newSession` nell'hook vede la sessione creata dal plugin.

**Per la specifica.** Nota da aggiungere. Per la r. 116 basta la prima frase del testo proposto; il resto riguarda la r. 112 e lo riporta ACC-T03.

> Ricontrollato su better-auth 1.7.27 (better-call 1.4.6), invariato in 1.7.28: un `hooks.after` di plugin che restituisce `ctx.json(...)` sostituisce la risposta (`runAfterHooks` in `dist/api/dispatch.mjs`). Vince l'ultimo hook, in ordine di `plugins[]`, che restituisce un valore. I `Set-Cookie` dell'endpoint e degli hook si sommano (`append`): la risposta di `/passkey/verify-authentication` porta prima il cookie del plugin e poi quello dell'hook. L'hook legge la risposta originale da `ctx.context.returned` e non restituisce nulla se è un `APIError` o se `ctx.context.newSession` è nullo. `parseUserOutput` si importa da `better-auth/db` e si chiama `parseUserOutput(ctx.context.options, user)`. In `@better-auth/passkey` 1.7.27 valgono ancora i presupposti dei punti (a) e (b): ricerca per `credentialID = ctx.body.response.id` e `setSessionCookie(ctx, { session, user })` senza terzo argomento.

**Resta da fare nel compito.** Sull'installazione reale lo prova il test già previsto: la risposta di `list-sessions` non ha il campo `token` in nessuna sessione (la forma della risposta è nel punto 17). Ricontrollare sulla versione installata.

### 17. Forma della risposta di `/list-sessions` <!-- 1:116#1 -->

**Domanda** (03, riga 116: «con lo stesso elenco senza il campo `token` di ciascuna sessione [VERIFICA: forma della risposta di `/list-sessions` in 1.7.18]»). La risposta di `/list-sessions` è un array di sessioni o un oggetto che lo contiene? Dove sta il campo `token` di ciascuna sessione?

**Esito.** Risolto, in better-auth 1.7.27.
- `/list-sessions` è un GET con `use: [freshSessionMiddleware]`, innocuo con `session.freshAge: 0`.
- Risponde con un array JSON al primo livello: `ctx.json(activeSessions.map((session) => parseSessionOutput(ctx.context.options, session)))`. Lo schema OpenAPI dichiara `type: "array"`, con elementi `Session`.
- Ogni elemento è una riga di `session` dell'utente con `expiresAt` futuro (`listSessions` con `onlyActiveSessions: true`, più un secondo filtro sulla scadenza nella route). Campi: `id`, `token`, `expiresAt`, `createdAt`, `updatedAt`, `ipAddress`, `userAgent`, `userId` e i campi aggiuntivi del progetto; mancano solo quelli con `returned: false`.
- `token` è una proprietà di primo livello di ciascun elemento; non c'è un oggetto contenitore.
- Limite: la lettura usa `findMany` senza `limit`, quindi al massimo 100 righe (`advanced.database.defaultFindManyLimit`, predefinito 100), senza un ordine garantito.
- Dedotto per l'hook: in `hooks.after` l'array sta in `ctx.context.returned`. Se non è un array (per esempio un `APIError` 401) l'hook non restituisce nulla; altrimenti restituisce `ctx.json(returned.map(({ token, ...rest }) => rest))`.
- Osservazione dedotta: la lista filtra solo sull'`expiresAt` di Better Auth, non sulle durate di ACC-007 applicate da `sessionPolicy`.

**Prove.**
- `better-auth@1.7.27:dist/api/routes/session.mjs` r. 350-371.
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 234-244 (`findMany` con `userId` ed `expiresAt gt now` solo con `onlyActiveSessions`).
- `@better-auth/core@1.7.27:dist/db/adapter/factory.mjs` r. 608 (`const limit = unsafeLimit ?? options.advanced?.database?.defaultFindManyLimit ?? 100;`).
- Test ufficiale al tag v1.7.27: `packages/better-auth/src/api/routes/session-api.test.ts` r. 845-850 (`expect(response.data?.length).toBe(1)`).
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/session-management.mdx r. 130-135.
- Verificatore, sorgente al tag v1.7.27: `src/api/routes/session.ts` r. 604-622 (`freshSessionMiddleware` salta il controllo con `freshAge === 0`) e r. 626-677; `src/context/create-context.ts` r. 317-320 (lo 0 è conservato); `src/db/internal-adapter.ts` r. 465-485; `packages/core/src/db/adapter/factory.ts` r. 1214-1217; `packages/drizzle-adapter/src/drizzle-adapter.ts` r. 1007-1024 (`.limit()`, ordine solo con `sortBy`).

**Verifica indipendente.** Confermato. Il verificatore conferma anche che una risposta d'errore (401 del middleware) arriva agli hook `after` come `APIError` in `ctx.context.returned`: la guardia «se non è un array non fare nulla» serve davvero. La route e la lettura delle sessioni sono identiche in 1.7.18, 1.7.27 e 1.7.28.

**Per la specifica.** Nota da aggiungere al posto del segno. Testo proposto:

> [VERIFICA] risolto su better-auth 1.7.27: `/list-sessions` risponde con un array JSON al primo livello, un oggetto per sessione attiva. Ogni oggetto è `parseSessionOutput` di una riga di `session`: `id`, `token`, `expiresAt`, `createdAt`, `updatedAt`, `ipAddress`, `userAgent`, `userId` e i campi aggiuntivi senza `returned: false`. `token` è una proprietà di ciascun elemento. L'hook `after` legge l'array da `ctx.context.returned`, non fa nulla se non è un array (risposta d'errore) e restituisce `ctx.json(elenco.map(({ token, ...resto }) => resto))`. L'elenco contiene al massimo 100 sessioni (`advanced.database.defaultFindManyLimit`).

**Resta da fare nel compito.** Il test già previsto (nessun `token` in nessuna sessione). Nel piano decidere se l'hook toglie anche le sessioni già scadute secondo ACC-007: è una scelta del compito. Vedi anche «Altre scoperte», n. 10.

### 18. Corpo accettato da `/revoke-session` <!-- 1:123#1 -->

**Domanda** (03, riga 123: «`/revoke-session` di Better Auth 1.7.18 accetta soltanto `{ token }` (verificato nel sorgente, [VERIFICA] risolto)»). Nella versione installata `/revoke-session` accetta ancora soltanto `{ token }`, e non l'id della sessione? Da questo dipende la route del progetto `POST /api/account/sessions/revoke { sessionId }`.

**Esito.** Sì, in better-auth 1.7.27.
- `/revoke-session` (POST, `use: [sensitiveSessionMiddleware]`) valida il corpo con `z.object({ token: z.string() })`. `token` è obbligatorio e le chiavi sconosciute si scartano: un corpo `{ sessionId }` riceve 400 `VALIDATION_ERROR` da better-call, anche prima del controllo della sessione, perché la validazione gira prima dei middleware `use`.
- Il gestore cerca la sessione per token con `findSession` e la cancella con `internalAdapter.deleteSession(token)` solo se è dell'utente corrente; risponde `{ status: true }`.
- Non c'è nessun parametro per id. La route del progetto resta necessaria.
- Cambiamenti di comportamento, non del corpo: da 1.7.22 (#12321), se il token revocato è quello della sessione corrente, l'endpoint fa scadere anche i cookie di sessione, e `/revoke-sessions` li fa scadere sempre. In 1.7.28 (#12858) `/revoke-session` risponde `{ status: false }` se dopo la cancellazione la sessione esiste ancora, per esempio con un `session.delete.before` che restituisce `false`; in quel ramo risponde prima di far scadere i cookie.

**Prove.**
- `better-auth@1.7.27:dist/api/routes/session.mjs` r. 380-383 (corpo e middleware) e r. 407-420 (cancellazione e risposta).
- `better-call@1.4.6:dist/endpoint.mjs` r. 24-26 (`throw new APIError(400, { message: validationError.message, code: "VALIDATION_ERROR" })`).
- Differenze del dist 1.7.18 → 1.7.27 (#12321, rilascio 1.7.22): `if (token === ctx.context.session.session.token) deleteSessionCookie(ctx);` in `/revoke-session` e `deleteSessionCookie(ctx);` in `/revoke-sessions`.
- Differenze del dist 1.7.27 → 1.7.28 (#12858): `if (await ctx.context.internalAdapter.findSession(token)) return ctx.json({ status: false });`; note di rilascio v1.7.28.
- Documentazione: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/session-management.mdx r. 147-149 (`authClient.revokeSession({ token: "session-token" })`).
- Verificatore: sorgente al tag v1.7.27 `src/api/routes/session.ts` r. 682-692, 735-760 e 798-818; better-call al tag v1.4.6 `src/endpoint.ts` r. 630-646 e `src/context.ts` r. 217-220 (validazione prima del ciclo `options.use`, r. 355); dist di `session.mjs` in 1.7.18, 1.7.21, 1.7.22 e 1.7.27.

**Verifica indipendente.** Confermato, comprese le versioni in cui arrivano i due cambiamenti (`deleteSessionCookie` assente in 1.7.21 e presente da 1.7.22; `{ status: false }` in 1.7.28).

**Per la specifica.** Nota da aggiungere. Testo proposto:

> Ricontrollato su better-auth 1.7.27: `/revoke-session` accetta solo `{ token }` (`z.object({ token: z.string() })`); un corpo con il solo `sessionId` riceve 400 `VALIDATION_ERROR`. Da 1.7.22, quando il token è quello della sessione corrente, l'endpoint fa scadere anche i cookie di sessione. Da 1.7.28 risponde `{ status: false }` se la sessione sopravvive alla cancellazione. La route `POST /api/account/sessions/revoke` non passa da Better Auth e non tocca i cookie: che cosa fa quando `sessionId` è la sessione corrente lo fissa il piano di ACC-T04 (per esempio rifiutarla e far usare `sign-out` alla pagina).

**Resta da fare nel compito.** Nel piano decidere il comportamento della route quando `sessionId` è la sessione corrente: oggi la specifica non lo dice. Ricontrollare sulla versione installata.

### 19. `deleteSession` e hook `databaseHooks.session.delete` <!-- 1:123#2 -->

**Domanda** (03, riga 123: «[VERIFICA: che `internalAdapter.deleteSession` attraversi `databaseHooks.session.delete` in 1.7.18]»). Nella versione installata `internalAdapter.deleteSession` passa dagli hook `databaseHooks.session.delete`, in particolare `session.delete.after`? Solo così la revoca per id della route produce esattamente una riga `session_revoked`, scritta dall'hook e non dalla route.

**Esito.** Sì, in better-auth 1.7.27.
- Senza `secondaryStorage` (il progetto non lo configura), `internalAdapter.deleteSession(token)` chiama `deleteWithHooks([{ field: "token", value: token }], "session", undefined)`.
- `deleteWithHooks` legge il contesto con `tryGetCurrentAuthEndpointContext()` e cerca la riga con `findMany` (limite 1). Se la trova esegue ogni `session.delete.before(riga, contesto)`: un `false` annulla tutto, senza cancellazione e senza `after`. Poi cancella la riga e accoda ogni `session.delete.after(riga, contesto)` con `queueAfterTransactionHook`: fuori da una transazione l'hook gira subito; dentro `runWithTransaction` gira dopo il commit.
- Gli hook arrivano prima dai plugin, poi dalla configurazione (sorgente `user`). Se la riga non esiste non gira nessun hook. Gli stessi hook girano per `/revoke-session` e per ogni sessione chiusa da `/revoke-other-sessions`.
- Conseguenza: ogni chiamata della route esegue `session.delete.after` una sola volta per la riga cancellata, e la riga `session_revoked` la scrive solo l'hook.
- Contesto fuori da un endpoint: dalla route del progetto il secondo argomento degli hook è `undefined`, non `null`. `tryGetCurrentAuthEndpointContext()` restituisce `getStore()` di AsyncLocalStorage (tipo dichiarato `AuthEndpointContext | undefined`), mentre il tipo dell'hook dichiara `GenericEndpointContext | null`.
- Dedotto: un errore lanciato da `session.delete.after` fuori da una transazione risale da `deleteSession` quando la riga è già cancellata.
- Da 1.7.18 il ramo database di `deleteSession` e `with-hooks.mjs` sono identici. In 1.7.28 `deleteWithHooks` non ignora più un errore della ricerca iniziale (in 1.7.27 la cancellazione diventava un'operazione nulla e silenziosa, senza hook) e `runWithTransaction` rilancia a fine coda il primo errore di un hook after-commit senza `onError`.

**Prove.**
- `better-auth@1.7.27:dist/db/internal-adapter.mjs` r. 485-516 (`deleteSession`).
- `better-auth@1.7.27:dist/db/with-hooks.mjs` r. 116-152 (`deleteWithHooks`).
- `@better-auth/core@1.7.27:dist/context/transaction.mjs` r. 123-140 (`queueAfterTransactionHook`: `if (!store?.isTransactionActive) return executeHook();`).
- `better-auth@1.7.27:dist/context/helpers.mjs` r. 22-26 e 43-46 (prima gli hook dei plugin, poi quelli con sorgente `user`).
- `@better-auth/core@1.7.27:dist/context/global.mjs` r. 32-34 e `dist/context/endpoint-context.d.mts` (`tryGetCurrentAuthEndpointContext(): AuthEndpointContext | undefined`, uguale in 1.7.18 e 1.7.28).
- Test ufficiale al tag v1.7.27: `packages/better-auth/src/db/db.test.ts` r. 192-255 («delete hooks»: `hookSessionDeleteBefore` e `hookSessionDeleteAfter` chiamati una volta).
- Verificatore, sorgente al tag v1.7.27: `src/db/internal-adapter.ts` r. 945-994; `src/db/with-hooks.ts` r. 254-336 (con `// @ts-expect-error context type mismatch`) e r. 338-417; `packages/core/src/context/transaction.ts` r. 207-232; `src/context/helpers.ts` r. 33-50 e 86-96; `packages/core/src/context/endpoint-context.ts` r. 41-47 e `global.ts` r. 55-60; `packages/core/src/types/init-options.ts` r. 1563-1579; `src/api/dispatch.ts` r. 382.

**Verifica indipendente.** Confermato. Il verificatore chiede di riportare nelle righe 111 e 128 la correzione `null` → `undefined`. Conferma anche che l'hook scatta per ogni cancellazione di sessione fatta da Better Auth, non solo per le revoche («Altre scoperte», n. 9). Una precisazione su un'altra funzione: in 1.7.27, per `deleteManyWithHooks`, una ricerca fallita lasciava cancellare le righe senza nessun hook; la risposta di questo punto parla solo di `deleteWithHooks` ed è giusta.

**Per la specifica.** Nota da aggiungere al posto del segno. Testo proposto:

> [VERIFICA] risolto su better-auth 1.7.27. Senza `secondaryStorage`, `internalAdapter.deleteSession(token)` passa da `deleteWithHooks` (`dist/db/with-hooks.mjs`). Se la riga esiste, esegue `databaseHooks.session.delete.before` (un `false` annulla la cancellazione e salta l'`after`), cancella e poi esegue `session.delete.after(riga, contesto)`: subito fuori da una transazione, dopo il commit dentro `runWithTransaction`. Se la riga non esiste non gira nessun hook. Dalla route del progetto, fuori da un endpoint di Better Auth, il secondo argomento degli hook è `undefined` (non `null`): gli hook lo controllano con `== null`. Un errore dell'hook `after` risale da `deleteSession` quando la riga è già cancellata.

Correzione collegata, nelle righe 111 e 128 (testo dei punti di ACC-T01 sul nome dell'export): «restituisce `null` invece di lanciare» diventa «restituisce `undefined` invece di lanciare».

**Resta da fare nel compito.** Il test d'integrazione già previsto (esattamente una riga `session_revoked`), tenendo conto delle altre cancellazioni di sessione («Altre scoperte», n. 9). Negli hook controllare il contesto con `== null` o con `?.`. Ricontrollare sulla versione installata: 1.7.28 cambia la gestione degli errori in `deleteWithHooks`, non il passaggio dagli hook.

### 20. Prefisso delle righe del dispositivo fidato <!-- 1:183#1 -->

**Domanda** (03, riga 183: «[VERIFICA: prefisso esatto del dispositivo fidato in 1.7.18]»). Nel plugin `twoFactor` della versione installata, qual è il prefisso esatto dell'identificatore delle righe di `verification` del dispositivo fidato? La specifica presume `trust-device-`. Il `value` di quelle righe è l'id dell'utente? La cancellazione di `admin:reset-2fa` le cerca con `value` = id dell'utente e `identifier LIKE 'trust-device-%'`.

**Esito.** Il prefisso esatto è `trust-device-`, in 1.7.18 come in 1.7.27 (invariato in 1.7.28).
- Identificatore: `trust-device-` seguito da 32 caratteri casuali (`a-z`, `A-Z`, `0-9`, `-`, `_`). `value` = id dell'utente; `expiresAt` = adesso + `trustDeviceMaxAge` (predefinito 30 giorni).
- Le righe nascono in due punti: in `verifyTwoFactor().valid()`, al login riuscito con `trustDevice` vero nel corpo; nella rotazione dell'hook `after` del login, che con un cookie `trust_device` valido cancella la vecchia riga e ne crea una nuova dello stesso tipo, con `value: data.user.id`.
- `/two-factor/disable` cancella solo la riga del cookie presente nella richiesta.
- Con lo `storeIdentifier` del progetto (`default: 'plain'`, override solo per `reset-password:`) l'identificatore resta in chiaro: `"value" = $userId AND "identifier" LIKE 'trust-device-%'` trova queste righe. Con un `storeIdentifier` globale `hashed` non le troverebbe più.
- Il progetto rifiuta il campo `trustDevice` (ACC-T03), quindi queste righe non dovrebbero mai esistere: la cancellazione è una pulizia difensiva, ed è corretta.

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs` r. 51-56 (`` const trustIdentifier = `trust-device-${generateRandomString(32)}`; … createVerificationValue({ value: user.id, identifier: trustIdentifier, … }) ``).
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 312-322 (rotazione: `deleteVerificationByIdentifier(trustIdentifier)`, poi `createVerificationValue({ value: data.user.id, identifier: newTrustIdentifier, … })`).
- `better-auth@1.7.18:dist/plugins/two-factor/verify-two-factor.mjs` r. 51 e `dist/plugins/two-factor/index.mjs` r. 315: stessa stringa.
- `better-auth@1.7.27:dist/crypto/random.mjs` r. 3 (`createRandomStringGenerator("a-z", "0-9", "A-Z", "-_")`).
- `better-auth@1.7.27:dist/db/verification-token-storage.mjs` r. 8-20 (`processIdentifier`, `getStorageOption`).
- Verificatore, sorgente al tag v1.7.27: `src/plugins/two-factor/verify-two-factor.ts` r. 125-134; `src/plugins/two-factor/index.ts` r. 560-577 (rotazione) e r. 517-535 (`disable` cancella solo la riga letta dal cookie); dist 1.7.27 `index.mjs` r. 350-354 (`value: "0"`, `` identifier: `2fa-attempts-${identifier}` ``).

**Verifica indipendente.** Confermato. Dettaglio minore: anche `verify-otp` crea queste righe, attraverso lo stesso `valid()`; qui non conta, perché `send-otp` e `verify-otp` rispondono 404 e `sendOTP` non è configurato. Il verificatore conferma anche che le righe `2fa-attempts-2fa-…` hanno come `value` il contatore: la r. 79 le esclude già, e nel test ACC-014 (r. 189) «dell'utente» vuol dire `value` = id dell'utente.

**Per la specifica.** Nota da aggiungere al posto del segno. Testo proposto:

> [VERIFICA] risolto in better-auth 1.7.18 e 1.7.27, invariato in 1.7.28. Le righe del dispositivo fidato hanno `identifier = 'trust-device-' + 32 caratteri casuali` ([A-Za-z0-9_-]), `value` = id dell'utente ed `expiresAt` = adesso + `trustDeviceMaxAge` (30 giorni). Le creano `verify-totp` e `verify-backup-code` senza sessione con `trustDevice` vero, e la rotazione al login con un cookie `trust_device` valido. Con `storeIdentifier` `default: 'plain'` l'identificatore resta leggibile e la condizione `LIKE 'trust-device-%'` le trova. ACC-T03 rifiuta il campo `trustDevice`, quindi la cancellazione è solo difensiva.

**Resta da fare nel compito.** Ricontrollare le due righe sulla versione installata (oggi 1.7.28, invariata). La cancellazione la prova il test ACC-014 già previsto. Nel test, «nessuna riga `trust-device-*`, `2fa-*` o `factor-enroll:*` dell'utente» va controllato con `value` = id dell'utente: anche le righe `2fa-attempts-2fa-<id>` cominciano con `2fa-`, ma hanno come `value` il contatore e restano fino alla scadenza (10 minuti) e alla pulizia di Better Auth. Un controllo solo con `identifier LIKE '2fa-%'` fallirebbe.

## Altre scoperte

Scoperte trasversali della ricerca che toccano ACC-T04. Per ognuna è indicato se il verificatore di un punto l'ha controllata.

1. **Token di reset in chiaro nella tabella `rateLimit`.** La chiave del limite contiene il percorso intero, e il limitatore gira in `onRequest`, prima dell'elenco consentito per host, che è un hook «prima di ogni endpoint» (03 r. 113). Una richiesta a `GET /api/auth/reset-password/<token>` da un IP non esente scrive quindi `<ip>|/reset-password/<token>` in `rateLimit.key`, anche se poi l'hook risponde 404. Il flusso del progetto non fa questa richiesta: il link è `/recupera-password/<token>`, poi segue `POST /reset-password` con il token nel corpo, che ha chiave `<ip>|/reset-password`. Ma 00 §4.3 (r. 96) vuole i token «salvati solo come hash, senza eccezioni». Proposta: una chiave `'/reset-password/*': false` prima di `'/**'`; con `false` non si scrive nessuna riga. È una difesa consigliata, da decidere nel piano: cambia la configurazione della r. 100.
   - Prove: `@better-auth/core@1.7.27:dist/utils/ip.mjs` r. 242-244 e `dist/utils/url.mjs` r. 18-30 (chiave con il percorso intero); `better-auth@1.7.27:dist/api/index.mjs` r. 168-176 (limitatore in `onRequest`); regex ricavata da `transform` di `wildcard.ts` per `/reset-password/*` e provata con node: corrisponde a `/reset-password/AbC123xyz`, non a `/reset-password`; con TypeScript 6.0.3 e `strict`, `'/reset-password/*': false` non dà errori.
   - Verifica indipendente: confermata (verificatore del punto 1).
2. **`'/two-factor/*'` vale per ogni endpoint del plugin a un solo segmento**, non solo per quelli di verifica. In 1.7.27 sono `enable`, `disable`, `get-totp-uri`, `generate-backup-codes`, `send-otp`, `verify-otp`, `verify-totp` e `verify-backup-code`, ciascuno con il proprio contatore di 10 ogni 900 s per gli IP non esenti; `viewBackupCodes` è solo lato server (`createAuthEndpoint.serverOnly`). La r. 22 parla di «ciascun endpoint di verifica».
   - Prove: percorsi del plugin `twoFactor` nel dist di `better-auth@1.7.27`; chiave `'/two-factor/*'` e confronto a jolly nel punto 11.
   - Verifica indipendente: confermata (verificatore del punto 2).
3. **Il limitatore vale solo per le richieste HTTP a `/api/auth/*`.** Le chiamate `auth.api.*` dal server non sono limitate. Login, secondo fattore e recupero devono quindi passare dagli endpoint HTTP: una Server Action che chiamasse `auth.api.signInEmail` non avrebbe il limite per IP.
   - Prove: https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/rate-limit.mdx r. 13; il limitatore sta solo nell'`onRequest` del router (`better-auth@1.7.27:dist/api/index.mjs` r. 168-176).
   - Verifica indipendente: confermata (verificatore del punto 2).
4. **L'IP che vede il limitatore.** `getIP` è uguale in 1.7.18 e 1.7.27.
   - Senza `advanced.ipAddress.trustedProxies` vale solo un `x-forwarded-for` con un solo indirizzo. Con una catena di indirizzi `getIP` restituisce `null`: in produzione tutte quelle richieste condividono la chiave `no-trusted-ip|<percorso>` (cioè 10 accessi ogni 15 minuti per tutta la piattaforma) e l'esenzione non scatta mai.
   - Per questo tutto si regge sulla nota della specifica «Caddy sovrascrive l'header ricevuto dai client» (r. 100). La documentazione di Caddy dice che per difetto il proxy ignora i valori `X-Forwarded-*` in arrivo, per impedire la falsificazione, salvo i client in `trusted_proxies`. Se un giorno si mette un CDN davanti a Caddy, serve anche `trustedProxies` in Better Auth. Next deve essere raggiungibile solo attraverso Caddy, come chiede la documentazione di Better Auth.
   - Confermato da DOM-T02, su main dal 25/11/2026. Il Caddyfile (`infra/caddy/Caddyfile`) non ha `trusted_proxies`, e 06 §DNS (r. 111) scrive che ACC-004 conta su questo. La rete `edge` di `infra/compose.yml` ha `enable_ipv6: true`: con una rete solo IPv4, Docker avrebbe fatto arrivare tutti i client IPv6 con l'IPv4 del gateway, cioè su un solo contatore. Dal vivo, a Caddy arriva l'indirizzo vero in IPv4 e in IPv6 (prova E10 di `docs/verifiche/dom-t02-esito.md`, sui due server). All'app arriverà in `x-forwarded-for` quando FON-T07b mette in servizio la revisione con `reverse_proxy`.
   - Next 16.4.6 scrive l'indirizzo del socket in `x-forwarded-for` solo se l'header manca (`??=`). In locale, senza proxy e con `next dev -H 127.0.0.1`, Better Auth vede quindi `127.0.0.1`. Il codice letto è quello di `base-server.js`; che valga anche per i route handler è dedotto, e lo confermerà la prova dal vivo del punto 4. La deduzione della ricerca «in sviluppo `proxy.ts` non vede l'header se il client non lo manda» è invece sbagliata (punto 4).
   - Una prova Playwright può fingersi un IP non esente mandando il proprio `x-forwarded-for` con un solo indirizzo, per esempio `x-forwarded-for: 203.0.113.10`, che `next dev` conserva. Un header con due indirizzi ricade su `127.0.0.1` in sviluppo e test, ed è esente.
   - Vitest 5.1.0 imposta da sé le variabili `TEST` e `NODE_ENV` dei test, quindi `isTest()` è vero: nei test d'integrazione una richiesta all'handler senza un header valido vale `127.0.0.1`, ed è esente se l'ambiente dei test esenta quell'IP.
   - Prove: `@better-auth/core@1.7.27:dist/utils/ip.mjs` r. 188-233; https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/rate-limit.mdx r. 66-68 (raggiungibile solo attraverso il proxy) e r. 133-137; documentazione di Caddy, repository `caddyserver/website`, `src/docs/markdown/caddyfile/directives/reverse_proxy.md` r. 509-519 («by default, the proxy will ignore their values from incoming requests, to prevent spoofing»); `next@16.4.6:dist/server/base-server.js` r. 604 (unico punto di `next/dist/server` che scrive `x-forwarded-for`); `vitest@5.1.0:dist/chunks/cli-api.COfZo8lK.js` r. 14618 e 14620.
   - Verifica indipendente: confermata (verificatore del punto 3, che ha letto alla lettera anche la pagina di Caddy, che la ricerca aveva letto tramite uno strumento di sintesi), salvo la deduzione su `proxy.ts`, smentita nel punto 4.
5. **Righe di `rateLimit` che restano fra un test e l'altro.** Con `storage: 'database'` le righe di un IP non esente restano nel database dei test fino a 15 minuti. Se si riesegue entro 15 minuti un test che esaurisce il limite, quel test fallisce subito. Nei test conviene cancellare prima le righe di `rateLimit` di quell'IP, oppure usare un IP diverso a ogni esecuzione.
   - Prove: pulizia legata a `longestObservedWindow`, 900 s con `'/__rl-window'` (punto 13).
   - Verifica indipendente: confermata (verificatore del punto 13).
6. **Commit fra 1.7.18 e 1.7.27.** Dei 239 commit fra i due tag, nessuno cambia limitatore, regole speciali, router o percorsi del recupero. L'unico che tocca la normalizzazione degli IP è cbbfab2 (#12692, in 1.7.26), e riguarda solo gli IPv6 con coda IPv4 puntata. Il commit 8e0f7d7 (#12302) corregge solo la documentazione: ripiego su `127.0.0.1` in sviluppo e test, e `disableIpTracking`, che spegne il limitatore per tutte le richieste.
   - Prove: confronto GitHub v1.7.18...v1.7.27 (239 commit). L'elenco dei file del confronto si ferma a 300, quindi il verificatore ha controllato i file uno per uno: limitatore, `wildcard.ts`, `url.ts`, `password.ts`, `create-context.ts` e `two-factor/index.ts` hanno lo stesso SHA-1 ai due tag; `api/index.ts` cambia solo per un export in più; 8e0f7d7 tocca solo `docs/*.mdx`.
   - Verifica indipendente: confermata (verificatore del punto 2).
7. **Il recupero crea una password a chi non ce l'ha.** Se l'utente non ha un account `credential`, `resetCredentialPassword` lo crea: `createAccount({ userId, providerId: 'credential', accountId: userId, password })`. E `/request-password-reset` manda il link a ogni utente esistente, senza controllare l'account `credential`. Quindi un amministratore creato da `admin:grant` «senza password» (07 r. 42) può darsi una password con il recupero su `app`. Serve la sua casella, ma cambia i fattori del suo account. Da decidere nel piano se `sendResetPassword` non debba inviare nulla, con risposta identica, agli utenti senza account `credential` o agli amministratori. Da tenere presente insieme a un'altra scoperta della ricerca, confermata nella verifica di ACC-T03 (acc-t03.md, «Altre scoperte», n. 7): senza `allowPasswordless`, `/two-factor/enable` risponde 400 `INVALID_PASSWORD` a chi non ha un account `credential`, e ACC-T03 deve scegliere fra `allowPasswordless: true` e l'obbligo, per l'amministratore, di impostare prima una password.
   - Prove: `better-auth@1.7.27:dist/utils/password.mjs` r. 35-43 (uguale in 1.7.18); sorgente al tag v1.7.27 `src/utils/password.ts` r. 40-64 e `src/api/routes/password.ts` r. 106-108 (`findUserByEmail(email, { includeAccounts: true })` senza controllo dell'account).
   - Verifica indipendente: confermata (verificatore del punto 8).
8. **Chiamate dirette `auth.api.*` con il baseURL dinamico.** Servono `headers` con `host`, oppure `request`; altrimenti Better Auth risponde 500 («Dynamic baseURL could not be resolved…») prima di arrivare all'endpoint. Riguarda i test d'integrazione, i comandi CLI (come `admin:reset-2fa`) e i lavori del worker (come `auth.cleanupLoginFailures`) se chiamano `auth.api.*`. CLI e worker non chiamano `auth.api.*`: la via per scrivere nelle tabelle di Better Auth la sceglie il piano del compito (per esempio ACC-T04 per `admin:reset-2fa`), nel rispetto di R-DATI-3 (acc-t01.md, punto 1).
   - Prove: `better-auth@1.7.27:dist/api/to-auth-endpoints.mjs` r. 15-28.
   - Verifica indipendente: confermata dalla verifica di ACC-T01 (acc-t01.md, punto 1).
9. **`databaseHooks.session.delete.after` scatta per ogni cancellazione di sessione fatta da Better Auth**, non solo per le revoche: la sessione provvisoria cancellata dall'hook `after` di `twoFactor` su `/sign-in/email` per un utente con TOTP; la rotazione alla prima attivazione del TOTP; `/change-password` con `revokeOtherSessions`; `get-session` che cancella una sessione scaduta; `/sign-out`. Per la sessione provvisoria scatta anche `session.create.after`: se l'hook scrive sempre, un login con password e TOTP lascia `session_created`, `session_revoked`, `session_created`. Il test «esattamente una riga `session_revoked`» di ACC-T04 (e quelli di OPS-020 in ACC-T03) devono tenerne conto, oppure l'hook distingue il percorso con `context?.path`: la sessione provvisoria si cancella dentro il contesto dell'endpoint, con `context.path = '/sign-in/email'`. Era così anche in 1.7.18.
   - Prove: `better-auth@1.7.27:dist/plugins/two-factor/index.mjs` r. 338-339; `dist/plugins/two-factor/totp/index.mjs` r. 175-180; `dist/api/routes/session.mjs` r. 163; `dist/api/routes/sign-out.mjs` r. 50; sorgente al tag v1.7.27 `src/api/routes/update-user.ts` r. 289-291 e `src/api/dispatch.ts` r. 382 (gli hook after girano dentro `runWithEndpointContext`).
   - Verifica indipendente: confermata (verificatore del punto 19).
10. **Limite di 100 righe nelle letture di Better Auth.** `findMany` senza `limit` usa `advanced.database.defaultFindManyLimit`, predefinito 100, e l'adattatore Drizzle 1.7.27 applica il limite.
    - `/list-sessions` mostra al più 100 sessioni.
    - `/revoke-other-sessions` legge con `listSessions` senza filtro di scadenza né ordinamento, poi chiude solo le altre sessioni attive fra le prime 100 righe dell'utente, scadute comprese. Le specifiche non prevedono una pulizia delle sessioni scadute, quindi con molti login una sessione recente può restare aperta. Ordine e frequenza sono dedotti, non provati.
    - `deleteUserSessions` esegue gli hook `delete` al più per 100 righe, ma le cancella tutte.

    È un caso limite. Se conta: alzare `defaultFindManyLimit` o pulire le sessioni scadute.
    - Prove: `@better-auth/core@1.7.27:dist/db/adapter/factory.mjs` r. 608; sorgente al tag v1.7.27 `src/api/routes/session.ts` r. 863-876, `src/db/with-hooks.ts` r. 338-417, `packages/drizzle-adapter/src/drizzle-adapter.ts` r. 1007-1024.
    - Verifica indipendente: confermata (verificatore del punto 17).
11. **Cookie `__Host-known` (ACC-005) e cookie nei test.** better-call 1.4.5 e 1.4.6 impongono a ogni nome `__Host-` gli attributi `Secure` e `Path=/`, e tolgono `Domain`. Per `__Host-known`, scritto dal codice del progetto:
    - Chromium vuole l'attributo `Path=/` scritto;
    - `cookies().set` di Next lo aggiunge da sé, ma `secure: true` va passato esplicitamente;
    - un `Set-Cookie` scritto a mano deve avere `Path=/; Secure` e nessun `Domain`;
    - better-call rifiuta un `maxAge` oltre 34.560.000 secondi: 400 giorni esatti sono ammessi.

    Nei test: `context.addCookies` con `url: 'http://…'` impone `secure: false`, e per un nome `__Host-` Chromium risponde «Invalid cookie fields»; con `domain: 'app.localhost'` (senza punto iniziale), `path: '/'` e `secure: true` il cookie è host-only e valido, quindi funziona anche il ripristino da `storageState` (dedotto); i cookie di `request.newContext()` trattano `*.localhost` come sicuro e non controllano i prefissi.
    - Prove: `next@16.4.6:dist/compiled/@edge-runtime/cookies/index.js` r. 320-328 (`normalizeCookie`); `playwright-core@1.65.1:lib/coreBundle.js` r. 14432 (`rewriteCookies`) e r. 14381 (`isLocalHostname`); Chromium `storage_handler.cc` r. 456 e `network_handler.cc` r. 481-496.
    - Verifica indipendente: confermata (verificatore del punto 4).
12. **`webServer` di Playwright e porte (NEG-T04, area di yoo: da segnalare all'utente).**
    - Il controllo `url` del `webServer` passa dal resolver del sistema e dai proxy dell'ambiente. Una voce `localhost` in `NO_PROXY` non copre `app.localhost`, perché le voci senza punto iniziale valgono solo per il nome esatto. Con `HTTP_PROXY` impostato anche `http://127.0.0.1:3000` passa dal proxy, salvo che `NO_PROXY` contenga esattamente `127.0.0.1`. Solo `port: 3000` evita del tutto il proxy; `APIRequestContext` invece ignora i proxy dell'ambiente.
    - `next dev` con la porta predefinita, se la 3000 è occupata (EADDRINUSE), passa da sé alla successiva: conviene `-p 3000` nel comando.
    - Se un altro processo ascolta su `[::1]:3000`, browser e client Node raggiungono prima quello, perché provano IPv6 per primo.
    - In sviluppo Next 16.4.6 non blocca le richieste `/_next` da `*.localhost`: `blockCrossSiteDEV` ammette già `**.localhost` e `localhost`, quindi per questi nomi non serve `allowedDevOrigins`.
    - Prove: `playwright-core@1.65.1:lib/utilsBundle.js` r. 48491-48516 (`shouldProxy`, confronto esatto) e `lib/coreBundle.js` r. 9718-9730 (`getProxyForUrl`) e r. 28542-28551 (`createProxyAgent` con il solo `proxy` delle opzioni); `next@16.4.6:dist/cli/next-dev.js` r. 302 (`allowRetry = portSource === 'default'`), `dist/server/lib/start-server.js` r. 248, `dist/server/lib/router-utils/block-cross-site-dev.js` r. 75-82.
    - Verifica indipendente: confermata (verificatore del punto 4), che ha aggiunto la sfumatura sui proxy per `127.0.0.1` e per `APIRequestContext`.
13. **Runner `ubuntu-latest`.** Il README di runner-images indica `ubuntu-latest` = Ubuntu 26.04, quindi anche il job `controlli` di `ci.yml` dovrebbe girare su 26.04. La ricerca diceva che la migrazione da 24.04 «si è chiusa» entro il 19/11/2026: non è provato, perché l'issue #14748 è ancora aperta e annuncia solo il piano. Comunque systemd 255 (Ubuntu 24.04) ha la stessa regola su `.localhost`. Sul runner `/etc/hosts` associa `localhost` anche a `::1`; su joo solo a `127.0.0.1`. Un URL con il semplice `localhost` si comporta quindi diversamente nei client Node, non nel browser, che lo risolve da sé. Un `/etc/hosts` con `app.localhost` non cambia nulla nel browser.
    - Prove: actions/runner-images, README r. 23, issue #14748, `images/ubuntu/scripts/build/configure-environment.sh` r. 38-39; systemd v255 `src/basic/hostname-util.c` r. 176-191.
    - Verifica indipendente: confermata, salvo «si è chiusa» (verificatore del punto 4).
14. **Versione 1.7.28.** `better-auth`, `@better-auth/core`, `@better-auth/passkey` e `@better-auth/drizzle-adapter` 1.7.28 sono uscite oggi, 24/11/2026, e sono già `latest` sul registro npm: l'«ultima 1.7.x» che installerà ACC-T01 è 1.7.28, non 1.7.27. Sui file dei punti di questo compito:
    - invariati: `api/routes/password.mjs`, `utils/password.mjs`, `db/verification-token-storage.mjs`, `utils/url.mjs`, `context/helpers.mjs`, `api/dispatch.mjs`, `cookies/index.mjs`, `api/routes/sign-in.mjs`, `db/schema.mjs`, le funzioni di `verification` dell'adattatore interno, il plugin two-factor salvo `generate-backup-codes`, `@better-auth/core` `types/init-options.d.mts`; nel plugin passkey cambia solo il numero di versione;
    - cambiati: `/revoke-session` risponde `{ status: false }` se la sessione sopravvive (#12858, punto 18); `deleteWithHooks` e `deleteManyWithHooks` non ignorano più un errore della lettura preliminare (punto 19); `runWithTransaction` rilancia a fine coda il primo errore di un hook after-commit senza `onError` (#12806); `deleteUser` è ora transazionale; `generate-backup-codes` rilegge la sessione dal database (#12907);
    - confrontati dopo la stesura, sui tarball npm: `dist/api/rate-limiter/index.mjs`, `dist/api/index.mjs`, `dist/api/middlewares/*` e `dist/utils/wildcard.mjs` di `better-auth`, `dist/utils/ip.mjs` e `dist/utils/url.mjs` di `@better-auth/core` sono identici fra 1.7.27 e 1.7.28. I punti 1-4 e 10-13 valgono quindi anche per 1.7.28; si ricontrollano nel piano solo se si installa una versione successiva.
    - Prove: registro npm (dist-tag `latest` = 1.7.28); note di rilascio v1.7.28 (#12806, #12858, #12907); differenze dei dist 1.7.27 → 1.7.28 confrontate dalla ricerca per i punti 5-9 e 14-20.
    - Verifica indipendente: confermata per i file citati nei punti (verificatori dei punti 5, 6, 7, 8, 9, 14, 16, 17, 18 e 19); il verificatore del punto 8 ha contato 15 file dist cambiati in better-auth, non 14, contando anche `test-utils/http-test-instance.d.mts`.
