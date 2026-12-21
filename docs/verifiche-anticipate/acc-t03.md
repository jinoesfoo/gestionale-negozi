# Verifiche anticipate di ACC-T03

Questo file raccoglie gli esiti, controllati in anticipo su Better Auth 1.7.27, dei punti [VERIFICA] di ACC-T03 e delle affermazioni della specifica legate alla versione 1.7.18, con le prove e il giudizio di una verifica indipendente.

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di `docs/due-postazioni.md`).
- **Versioni controllate:** `better-auth`, `@better-auth/core`, `@better-auth/passkey` e `@better-auth/drizzle-adapter` 1.7.27 (tarball npm e sorgente al tag `v1.7.27`), confrontati con 1.7.18, la versione citata dalla specifica, e con 1.7.28, uscita il 24/11/2026 e oggi `latest` (Altre scoperte, n. 1); `better-call` 1.4.6 (1.4.5 con `better-auth` 1.7.18); `@simplewebauthn/server` 13.3.3; `@better-fetch/fetch` 1.3.3; `defu` 6.1.7. Better Auth non è ancora installato nel progetto (lo installa ACC-T01). Dal progetto: `drizzle-orm` 0.45.4 e `next` 16.4.6.
- **Come si usano:** il piano di ACC-T03 riporta gli esiti nella specifica e li ricontrolla sulla versione che installa; le correzioni proposte qui non sono ancora nella specifica.

Le righe citate sono quelle di `specs/03-accesso-ruoli.md` (03) al 24/11/2026; 00 e 07 sono `specs/00-costituzione.md` e `specs/07-pannello-admin.md`. I percorsi dei pacchetti sono relativi alla loro radice, come in `node_modules/<pacchetto>/`.

## Riepilogo

| # | Punto | Riga | Esito | Per la specifica |
|---|---|---|---|---|
| 1 | Avvio del plugin passkey e jolly di `allowedHosts` | 5, 99 | La conclusione regge; il motivo descrive 1.7.18 (errore all'avvio tolto in 1.7.21) | da correggere |
| 2 | Token della sessione corrente nelle risposte JSON | 34, 112 | La conclusione regge; l'elenco degli endpoint è impreciso | da correggere |
| 3 | `enable` e `verify-totp` con una sessione | 44 | Confermato, invariato | nota |
| 4 | `delete-passkey`: solo sessione e proprietà | 48 | Confermato, invariato | nota |
| 5 | `generate-backup-codes` e `get-totp-uri` | 49 | Confermato; da 1.7.28 rilegge la sessione dal database | nota |
| 6 | Blocco dell'account (`accountLockout`) | 99 | Confermato, invariato | nota |
| 7 | `/reset-password`: campo del token e `value` | 99 | Token nel campo `token` del corpo (o nella query); `value` = id dell'utente | nota |
| 8 | `userVerification: 'required'` | 99 | Confermato; il test con `isUserVerified: false` va rivisto | nota |
| 9 | `haveIBeenPwned` e `isPasswordCompromised` | 99 | Confermato, invariato | nota |
| 10 | Dispositivo fidato (`trustDevice`) | 110 | Campo del corpo, non opzione | nota |
| 11 | Endpoint che ruotano la sessione | 111 | In parte: `enable` non ruota con la configurazione del progetto; `/change-password` non è una rotazione di Better Auth. La riserva della ricerca su `expiresAt` nelle rotazioni è sciolta (vedi l'esito) | nota |
| 12 | `/change-password` con `revokeOtherSessions` | 111 | Confermato, invariato | nota |
| 13 | `verify-authentication` e `credentialID` | 112 | Confermato; `credentialID` non è unico | nota |
| 14 | `hooks.after` che restituisce `ctx.json(...)` | 112 | Confermato, invariato | nota |
| 15 | Cookie di un hook `before` che non lancia | 113 | Arrivano nella risposta, prima di quelli dell'endpoint | nota |
| 16 | `delete-passkey`: il campo `id` | 113 | Confermato: chiave primaria della riga | nota |
| 17 | `verify-registration`: il campo `createSession` | 113 | Il campo si chiama `createSession` | nota |
| 18 | `pending_since` e l'adattatore Drizzle | 153 | Sì, con il default dichiarato anche nello schema Drizzle | nota |

## Punti

### 1. Avvio del plugin passkey e jolly di `allowedHosts` <!-- 1:5c1 1:99c2 -->

**Domanda** (03, righe 5 e 99: «rifiuta l'avvio **solo** quando una voce con jolly di `allowedHosts` copre il `rpID` senza che `origin` sia dichiarata» e «verificato in 1.7.18: il plugin lancia un errore all'avvio solo se una voce **con jolly** di `allowedHosts` copre il `rpID` senza `origin`»). Le due righe pongono la stessa domanda. Nella versione installata di `@better-auth/passkey` il plugin rifiuta l'avvio solo in quel caso? Con i due host espliciti `app` e `admin` e `origin` dichiarata, non rifiuta nulla, e l'origine attesa non si ricava dall'host della richiesta?

**Esito.** La conclusione pratica regge, il motivo scritto no. In `@better-auth/passkey` 1.7.27 il plugin non lancia mai un errore all'avvio. Il controllo `assertOriginForWildcardHosts` è esistito dalla 1.7.16 alla 1.7.20 ed è stato tolto in 1.7.21. Ora la scelta si fa a ogni verifica, in `getExpectedOrigins`:
- con `origin` dichiarata usa l'elenco configurato, senza guardare la richiesta; un elenco vuoto dà 500 `ORIGIN_NOT_CONFIGURED`;
- senza `origin` e con un jolly che copre il `rpID`, accetta solo l'origine riportata nel `clientDataJSON`, e solo se `trustedOrigins` la elenca esattamente; altrimenti l'elenco è vuoto e la risposta è 400;
- negli altri casi usa l'origine di `baseURL` (con il `baseURL` dinamico, quella risolta per la richiesta), più l'origine riportata se `trustedOrigins` la elenca esattamente.

Con la configurazione di 03 (riga 94: `allowedHosts: ['app.{{DOMINIO}}', 'admin.{{DOMINIO}}']`, «Nessun jolly», e `origin` con i due URL) l'avvio non fallisce né in 1.7.18 né in 1.7.27. L'origine attesa è sempre l'elenco configurato. La 1.7.28 è invariata.

**Prove.**
- `@better-auth/passkey@1.7.18:dist/index.mjs`, righe 51-61 e 875: `assertOriginForWildcardHosts` lancia `BetterAuthError` («Passkey `origin` must be set when a wildcard in `baseURL.allowedHosts` covers the passkey `rpID`…») ed è chiamata da `init`.
- `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 882-887: `init` restituisce solo il contesto (`passkeyBaseURLFromRequest`, `passkeyWildcardCoversRpID`). Righe 37-44: `getExpectedOrigins`.
- Dist di ogni versione sul registro npm: `assertOriginForWildcardHosts` c'è dalla 1.7.16 alla 1.7.20; `passkeyWildcardCoversRpID` dalla 1.7.21 alla 1.7.28; nessuno dei due in 1.7.14 e 1.7.15.
- https://github.com/better-auth/better-auth/pull/12388 (commit 070d101396), file `.changeset/passkey-wildcard-trusted-origins.md`: «Since 1.7.16 it threw at startup unless `origin` was set … If you set `origin`, or no wildcard covers your `rpID`, nothing changes.»
- Note di rilascio https://github.com/better-auth/better-auth/releases/tag/v1.7.21: «Fixed passkey startup to no longer require `origin` when a wildcard in `baseURL.allowedHosts` covers your `rpID`, accepting exact trusted origins instead (#12388)».
- https://github.com/better-auth/better-auth/blob/v1.7.27/packages/passkey/src/passkey-origin.test.ts, righe 248-271: «uses the configured origins verbatim, as a list, regardless of the request».
- `docs/content/docs/plugins/passkey.mdx`: al tag `v1.7.18`, riga 463, c'è «Set it when `rpID` is set and a wildcard in `baseURL.allowedHosts` covers it». Al tag `v1.7.27` la frase non c'è più, e le righe 471-477 spiegano la regola delle origini esatte.

**Verifica indipendente.** Confermato, per un'altra strada: il diff del sorgente fra i tag `v1.7.18` e `v1.7.27` (`packages/passkey/src/index.ts` e `utils.ts`). La PR #12388 è stata unita l'11/11/2026. Il verificatore conferma anche il testo proposto per la riga 5: «fra gli host espliciti, il `fallback` o `trustedOrigins`» corrisponde a `getTrustedOrigins` (`packages/better-auth/src/context/helpers.ts`, righe 108-160). Con il `baseURL` dinamico, quella funzione mette in `trustedOrigins` gli host di `allowedHosts` e l'origine del `fallback`.

**Per la specifica.** Correzione di due frasi.

Riga 5, al posto della prima frase del «Motivo», quella sul plugin passkey (da «Motivo: il plugin passkey» a «…dall'host della richiesta.»); il resto della riga non cambia:

> Motivo: in `@better-auth/passkey` 1.7.27 (verificato nel sorgente; cambiato in 1.7.21) il plugin non rifiuta l'avvio in nessun caso. Quando una voce con jolly di `allowedHosts` copre il `rpID` e `origin` non è dichiarata, a ogni verifica accetta solo l'origine riportata dalla credenziale, e solo se è elencata esattamente fra gli host espliciti, il `fallback` o `trustedOrigins` (dalla 1.7.16 alla 1.7.20, invece, l'avvio falliva). Con i due host espliciti (`app` e `admin`) non c'è nessun jolly. `origin` resta comunque dichiarata in modo esplicito: così il plugin usa sempre e solo quell'elenco come origine attesa dalla verifica WebAuthn, senza ricavarla dall'host della richiesta né da `trustedOrigins`.

Riga 99, al posto di «verificato in 1.7.18: il plugin lancia un errore all'avvio solo se una voce **con jolly** di `allowedHosts` copre il `rpID` senza `origin`; con i due host espliciti nulla viene rifiutato»:

> verificato in 1.7.27: il plugin non lancia errori all'avvio (il controllo sui jolly è stato tolto in 1.7.21); con `origin` dichiarata l'origine attesa è sempre l'elenco configurato

**Resta da fare nel compito.**
- Nel piano, riportare le due correzioni.
- Ricontrollare sulla versione installata (la 1.7.28 è invariata).
- Facoltativo: un test che mandi una risposta con `clientDataJSON.origin` fuori dall'elenco `origin` (per esempio `https://<sub>.{{DOMINIO}}`) e controlli il 400.
- Per `rpID` vedi Altre scoperte, n. 3.

### 2. Token della sessione corrente nelle risposte JSON <!-- 1:34c1 1:112c2 -->

**Domanda** (03, righe 34 e 112: «in 1.7.18 il token della sessione corrente compare comunque nel JSON di `get-session`, `/sign-in/email`, `/two-factor/verify-totp`, `/two-factor/verify-backup-code` e `/change-password`»; la riga 34 dice lo stesso). Le due righe pongono la stessa domanda. Vale ancora nella versione installata? È il motivo per cui l'hook dopo `/passkey/verify-authentication` non toglie `token` dalla risposta (riga 112, punto (c)) e il progetto filtra solo `list-sessions` (riga 34, ACC-006).

**Esito.** In parte. La conclusione regge: basta `get-session` a esporre il token corrente al JavaScript della pagina. L'elenco degli endpoint però è impreciso, già in 1.7.18. In `better-auth` 1.7.27:
1. `get-session` espone sempre `session.token`: il campo `token` della sessione non ha `returned: false`, e `filterOutputFields` toglie solo quei campi.
2. `/two-factor/verify-totp` e `/two-factor/verify-backup-code`, nel login, restituiscono `{ token, user }` con il token della sessione appena creata (il progetto vieta `disableSession` e `trustDevice`). Con una sessione aperta restituiscono il token della sessione della richiesta. Alla prima attivazione del TOTP è quella vecchia, già cancellata dalla rotazione: il token nuovo sta solo nel `Set-Cookie`. Con il TOTP già attivo, o con `verify-backup-code`, è quella corrente.
3. `/sign-in/email` restituisce `token: session.token`. Per un utente con TOTP attivo, però, l'hook `after` di `twoFactor` cancella la sessione provvisoria e sostituisce la risposta con `{ twoFactorRedirect: true, twoFactorMethods }`, senza token. Con il dispositivo fidato vietato, il token compare solo per gli utenti senza TOTP attivo.
4. `/change-password` risponde `token: null`, salvo con `revokeOtherSessions: true`. In quel caso cancella tutte le sessioni dell'utente, ne crea una nuova e ne restituisce il token.

Nessuna di queste risposte cambia fra 1.7.18, 1.7.27 e 1.7.28. In `get-session`, da 1.7.18 a 1.7.27, si aggiungono solo `disableBody: true` (PR #12330) e l'azzeramento di `ctx.context.session` (PR #12459).

**Prove.**
- `better-auth@1.7.27:dist/api/routes/session.mjs`, righe 224-230: `get-session` risponde con `parseSessionOutput` e `parseUserOutput`.
- `@better-auth/core@1.7.27:dist/db/get-tables.mjs`, righe 105-110: il campo `token` non ha `returned`. `dist/utils/db.mjs`, righe 7-9: `filterOutputFields` toglie solo i campi con `returned === false`.
- `better-auth@1.7.27:dist/api/routes/sign-in.mjs`, righe 355-370: `token: session.token`.
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 308-309, 338-340 e 376-379: sessione provvisoria cancellata e risposta `{ twoFactorRedirect, twoFactorMethods }`.
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs`, righe 33 e 61-64 (login) e 104-108 (con sessione: `session.session.token`); `dist/plugins/two-factor/totp/index.mjs`, righe 175-180 e 191 (rotazione, poi `valid(ctx)`).
- `better-auth@1.7.27:dist/api/routes/update-user.mjs`, righe 173-192: `token = null` senza `revokeOtherSessions`.
- https://github.com/better-auth/better-auth/blob/v1.7.27/packages/better-auth/src/api/routes/session-api.test.ts, righe 856-858: `session.data?.session?.token` è definito.

**Verifica indipendente.** Confermato, endpoint per endpoint, sul sorgente TypeScript al tag `v1.7.27`. La verifica aggiunge due precisazioni, già riportate qui sopra:
- il caso di `verify-totp` e `verify-backup-code` con una sessione aperta (`src/plugins/two-factor/verify-two-factor.ts`, righe 209-215). 03 (riga 95) ammette `verify-backup-code` solo senza sessione e `verify-totp` con una sessione solo per l'aggiunta del TOTP: il caso pesa solo se il progetto non blocca la ri-verifica;
- `disableBody: true` arriva con la PR #12330 (commit d521343fc3), non con la #12459 (commit d210421a26), che porta solo l'azzeramento di `ctx.context.session`.

**Per la specifica.** Correzione. Nelle righe 34 (ACC-006), 112 (punto (c)) e 116 (filtro di `list-sessions`), al posto dell'elenco degli endpoint. È il testo proposto dalla ricerca, con l'aggiunta chiesta dalla verifica sul caso con una sessione aperta; lo stesso testo, identico, è nel punto 5 di acc-t04.md:

> in Better Auth 1.7.27 il token della sessione corrente compare nel JSON di `get-session` (sempre, in `session.token`); di `/two-factor/verify-totp` e `/two-factor/verify-backup-code` (nel login, il token della sessione appena creata; con una sessione aperta, quello della sessione della richiesta: alla prima attivazione del TOTP la sessione vecchia, già cancellata dalla rotazione, con il TOTP già attivo o con `verify-backup-code` la sessione corrente); di `/sign-in/email` solo quando il login si conclude lì, cioè per un utente senza TOTP attivo (con il TOTP attivo il plugin `twoFactor` sostituisce la risposta con `{ twoFactorRedirect, twoFactorMethods }`, senza token); di `/change-password` solo con `revokeOtherSessions: true` (token della sessione nuova; altrimenti `token: null`). Basta `get-session` a esporlo al JavaScript della pagina, quindi il compromesso dichiarato resta.

Il resto del testo non cambia: il filtro resta solo su `list-sessions` e il token resta nella risposta del login con passkey.

**Resta da fare nel compito.**
- Nel piano di ACC-T03, la correzione della riga 112 (punto (c)). Le righe 34 e 116, con la stessa frase, le corregge il piano di ACC-T04.
- Ricontrollare sulla versione installata (in 1.7.28 questi file sono invariati).

### 3. `/two-factor/enable` e `/two-factor/verify-totp` con una sessione <!-- 1:44c1 -->

**Domanda** (03, riga 44: «in Better Auth 1.7.18 `enable` crea una riga di `twoFactor` non verificata, `verified = false`, con il segreto, e quella riga resta; `verify-totp` con una sessione su una riga non verificata imposta `twoFactorEnabled = true` e ruota la sessione»). Vale ancora nella versione installata? È il punto in cui si scrive `two_factor_enabled`.

**Esito.** Confermato in `better-auth` 1.7.27, identico in 1.7.18 e 1.7.28.
- `/two-factor/enable` chiede la password: senza `allowPasswordless`, `shouldRequirePassword` è sempre vero. Risponde 400 `TOTP_ALREADY_ENABLED` se esiste già una riga con `verified !== false`. Genera segreto e codici di recupero cifrati e scrive `verified: !!options?.skipVerificationOnEnable`, cioè `false`. Crea la riga, oppure sovrascrive segreto e codici di quella non verificata già esistente. Non tocca `twoFactorEnabled`.
- La riga resta: in Better Auth solo `/two-factor/disable` cancella righe di `twoFactor`.
- Due eccezioni impostano subito `twoFactorEnabled = true` e ruotano la sessione: `skipVerificationOnEnable: true`, oppure `method: 'otp'` con `otpOptions.sendOTP` configurato. Senza `sendOTP`, `method: 'otp'` risponde 400 `OTP_NOT_CONFIGURED`.
- `/two-factor/verify-totp` con una sessione non è un login (`isSignIn` falso): niente blocco né limite per sessione provvisoria. Con il codice giusto, su una riga non verificata e con `twoFactorEnabled` falso:
  1. imposta `twoFactorEnabled = true`;
  2. crea la sessione nuova con `createSession(user.id, false, sessioneVecchia)`;
  3. imposta il cookie, e quindi `ctx.context.newSession`;
  4. cancella la sessione vecchia;
  5. marca la riga `verified: true`.
- La rotazione avviene solo se `twoFactorEnabled` era falso, cosa sempre vera nei flussi del progetto.
- Il JSON della risposta riporta `token` e `user` di prima della rotazione, con `twoFactorEnabled` ancora `false`. Il cookie porta la sessione nuova.

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 163-170 (password e `OTP_NOT_CONFIGURED`), 189 (`TOTP_ALREADY_ENABLED`), 205-224 (`verified: !!options?.skipVerificationOnEnable`, create o update), 277 (unica cancellazione di righe di `twoFactor`, in `/two-factor/disable`).
- `better-auth@1.7.27:dist/plugins/two-factor/totp/index.mjs`, righe 171-189: rotazione e `verified: true`.
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs`, righe 104-108: `valid()` con sessione restituisce `token` e `user` della sessione della richiesta.
- `better-auth@1.7.27:dist/cookies/index.mjs`, riga 182: `setSessionCookie` chiama `ctx.context.setNewSession(session)`.
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/2fa.mdx, righe 120 e 123: «By default, `twoFactorEnabled` remains `false` until the user verifies a TOTP code» e il codice `TOTP_ALREADY_ENABLED`.

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`src/plugins/two-factor/index.ts`, righe 225-398; `totp/index.ts`, righe 286 e 345-375; `verify-two-factor.ts`, righe 209-215). Dist invariato da 1.7.18 a 1.7.28. La verifica aggiunge:
- con `sendOTP` configurato, anche `verify-otp` con sessione imposterebbe `twoFactorEnabled` (`otp/index.ts`, righe 375-404): rafforza la condizione su `otpOptions`;
- un corpo senza il campo `password` riceve 400 `VALIDATION_ERROR` dalla validazione di `better-call` (`dist/endpoint.mjs`, righe 18-26), non `INVALID_PASSWORD`;
- un amministratore senza password non può attivare il TOTP da una sessione `passkey` senza `allowPasswordless` (Altre scoperte, n. 7).

**Per la specifica.** Nota da aggiungere alla riga 44:

> Riverificato in better-auth 1.7.27, identico in 1.7.18 e 1.7.28. `enable` scrive `verified: !!skipVerificationOnEnable`, quindi `false`: crea la riga, oppure sovrascrive segreto e codici di quella non verificata già esistente; risponde 400 `TOTP_ALREADY_ENABLED` se la riga è verificata, e non tocca `twoFactorEnabled`. `verify-totp` con sessione, su una riga non verificata e con `twoFactorEnabled` falso, imposta `twoFactorEnabled = true`, ruota la sessione e marca la riga `verified = true`; la rotazione usa `createSession(userId, false, vecchia)`, imposta cookie e `ctx.context.newSession` nuovi e cancella la sessione vecchia. Non impostare `skipVerificationOnEnable` né `otpOptions.sendOTP`: altrimenti `enable` (con `method: 'otp'` nel secondo caso) imposterebbe subito `twoFactorEnabled = true`. Il corpo della risposta di `verify-totp` con sessione riporta `token` e `user` di prima della rotazione: gli hook leggono `ctx.context.newSession`.

**Resta da fare nel compito.**
- Ricontrollare sulla versione installata (oggi 1.7.28, invariata).
- I test già previsti lo provano: riga non verificata, `two_factor_enabled` scritto solo al `verify-totp`, `kind` della sessione ruotata. I test leggono la sessione nuova dal cookie o da `get-session`, non dal JSON di `verify-totp`.
- Decidere come un amministratore senza password attiva il TOTP (Altre scoperte, n. 7).

### 4. `/passkey/delete-passkey`: solo sessione e proprietà <!-- 1:48c1 -->

**Domanda** (03, riga 48: «in `@better-auth/passkey` 1.7.18 `/passkey/delete-passkey` è protetto solo da `sessionMiddleware` e dal controllo che la passkey sia dell'utente»). Vale ancora nella versione installata, senza controllo di sessione recente o di altri fattori? È il motivo delle regole di rimozione di ACC-008 applicate da `sessionPolicy`.

**Esito.** Confermato in `@better-auth/passkey` 1.7.27, invariato rispetto a 1.7.18 e 1.7.28.
- `/passkey/delete-passkey` ha solo `use: [sessionMiddleware, requireResourceOwnership(...)]`, poi cancella subito. Non ci sono `freshSessionMiddleware` né `sensitiveSessionMiddleware`.
- `sessionMiddleware` chiede solo una sessione valida, letta con `getSessionFromCtx`, anche dal cookie dei dati in cache se è attivo.
- `requireResourceOwnership` risponde 404 `PASSKEY_NOT_FOUND` se la riga non esiste, e 401 senza codice se la passkey è di un altro utente.
- `createAuthEndpoint` aggiunge solo `optionsMiddleware`, che non controlla nulla. Resta il controllo globale dell'origine (`originCheckMiddleware` su `/**`), uguale per tutti gli endpoint.
- Per confronto, la registrazione usa `sensitiveSessionMiddleware` e `freshSessionMiddleware`; il secondo salta con `session.freshAge: 0`.
- Gli hook `before` dei plugin girano prima di questi middleware: le regole di ACC-008 di `sessionPolicy` scattano prima del controllo di proprietà.

**Prove.**
- `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 676-685 (middleware) e 701-707 (cancellazione); righe 172 e 410 (registrazione, per confronto).
- `better-auth@1.7.27:dist/api/routes/session.mjs`, righe 295-302 (`sessionMiddleware`) e 340-343 (`freshAge !== 0`).
- `better-auth@1.7.27:dist/api/middlewares/authorization.mjs`, righe 16-37 (`requireResourceOwnership`).
- `@better-auth/core@1.7.27:dist/api/index.mjs`, righe 40-51 (`optionsMiddleware`).
- `better-auth@1.7.27:dist/api/index.mjs`, righe 162-165 (`originCheckMiddleware` su `/**`).
- `better-auth@1.7.27:dist/api/dispatch.mjs`, riga 231 (hook `before`) prima della riga 255 (endpoint).
- `@better-auth/passkey@1.7.18:dist/index.mjs`, riga 668: stessi middleware.

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`packages/passkey/src/routes.ts`, righe 1157-1171; `src/api/routes/session.ts`, righe 550-560 e 604-620; `src/context/create-context.ts`, righe 317-320). `freshAge: 0` resta tale, perché il controllo è `=== undefined`. Fra `v1.7.18` e `v1.7.27` `authorization.ts` è identico e i middleware di `session.ts` non cambiano. In 1.7.28 `dispatch.mjs`, `authorization.mjs` e `cookies/index.mjs` sono uguali, e `session.mjs` cambia solo in `/revoke-session`.

**Per la specifica.** Nota da aggiungere alla riga 48:

> Ricontrollato in `@better-auth/passkey` 1.7.27 (invariato rispetto a 1.7.18): `/passkey/delete-passkey` usa solo `sessionMiddleware` e `requireResourceOwnership`, senza controllo di sessione recente né di altri fattori. `requireResourceOwnership` risponde 404 `PASSKEY_NOT_FOUND` se la riga non esiste e 401 se è di un altro utente. Gli hook `before` di `sessionPolicy` girano prima di entrambi.

**Resta da fare nel compito.** Ricontrollare sulla versione installata (la 1.7.28 è invariata). Nient'altro oltre alle regole di ACC-008 già previste.

### 5. `/two-factor/generate-backup-codes` e `/two-factor/get-totp-uri` <!-- 1:49c1 -->

**Domanda** (03, riga 49: «`/two-factor/generate-backup-codes`: in 1.7.18 chiede sessione e password e sovrascrive i codici esistenti»). Vale ancora nella versione installata? Nella stessa frase 03 dà per certo, senza versione, che `/two-factor/get-totp-uri` (sessione e password) restituisca il segreto della riga di `twoFactor` anche non verificata: è il motivo del 404 su entrambi gli host.

**Esito.** Confermato in `better-auth` 1.7.27, come in 1.7.18.
- `generate-backup-codes` chiede una sessione valida (`sessionMiddleware`); la freschezza la impone l'hook del progetto. Risponde 400 `TWO_FACTOR_NOT_ENABLED` se `user.twoFactorEnabled` è falso o se la riga manca. Chiede la password con `checkPassword`: 400 `INVALID_PASSWORD` con una password vuota o sbagliata, o senza account `credential`. Sovrascrive `backupCodes` della riga e restituisce i codici nuovi in chiaro.
- `get-totp-uri` chiede sessione e password. Cerca la riga per `userId` senza guardare `verified` (400 `TOTP_NOT_ENABLED` solo se manca), decifra il segreto e restituisce `totpURI` (`otpauth://…`), che contiene il segreto. Restituisce quindi il segreto anche di una riga non verificata.
- In 1.7.28 (PR #12907) `generate-backup-codes` rilegge la sessione dal database con `getAuthoritativeSessionFromCtx`, tranne quando `isSessionOutsideStore` è vero. Vede lo stato aggiornato dell'utente e rifiuta le sessioni revocate. Password e sovrascrittura non cambiano.

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/backup-codes/index.mjs`, righe 256-259 (`use: [sessionMiddleware]`), 284-287 (`TWO_FACTOR_NOT_ENABLED`, password) e 297-305 (`update: { backupCodes: … }`).
- `better-auth@1.7.27:dist/plugins/two-factor/totp/index.mjs`, righe 93-113: `get-totp-uri`.
- `better-auth@1.7.27:dist/utils/password.mjs`, righe 57-64 (`checkPassword`) e 72-73 (`shouldRequirePassword`: senza `allowPasswordless` restituisce `true`).
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/2fa.mdx, riga 413: «When you generate backup codes, the old backup codes will be deleted and new ones will be generated.»
- `better-auth@1.7.28:dist/plugins/two-factor/backup-codes/index.mjs`, riga 284: `getAuthoritativeSessionFromCtx`. Note di rilascio https://github.com/better-auth/better-auth/releases/tag/v1.7.28 (#12907).

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`backup-codes/index.ts`, righe 434-538; `totp/index.ts`, righe 163-242; `src/utils/password.ts`, righe 87-110). Il cambiamento di 1.7.28 sta nel commit d079059. Tre precisazioni, che non cambiano il giudizio:
- se il campo `password` manca dal corpo, risponde prima la validazione di `better-call`, con 400 `VALIDATION_ERROR`; `INVALID_PASSWORD` arriva con una stringa vuota, una password sbagliata o senza account `credential`;
- la frase «un utente senza account `credential` non può rigenerare i codici» vale solo senza `allowPasswordless`, perché conta `backupCodeOptions.allowPasswordless ?? allowPasswordless` (`src/plugins/two-factor/index.ts`, righe 136-140). Va allineata alla decisione sugli amministratori senza password (Altre scoperte, n. 7);
- gli altri cambiamenti di 1.7.28 sono fuori dai punti `twoFactor` (Altre scoperte, n. 1).

**Per la specifica.** Nota da aggiungere alla riga 49. È il testo della ricerca, con le prime due precisazioni della verifica:

> Riverificato in better-auth 1.7.27, come in 1.7.18. `generate-backup-codes` richiede una sessione valida (`sessionMiddleware`) e `user.twoFactorEnabled = true` (altrimenti 400 `TWO_FACTOR_NOT_ENABLED`). Richiede anche la password (`checkPassword`, 400 `INVALID_PASSWORD`; senza il campo, 400 `VALIDATION_ERROR`): senza `allowPasswordless`, un utente senza account `credential` non può rigenerare i codici. Sovrascrive `backupCodes` della riga. Dal 1.7.28 `generate-backup-codes` rilegge la sessione dalla base dati. `get-totp-uri` (sessione e password) restituisce l'URI con il segreto della riga di `twoFactor` senza controllare `verified`, quindi anche di una riga non verificata: il 404 su entrambi gli host resta necessario.

**Resta da fare nel compito.**
- Ricontrollare sulla versione installata: 1.7.28 cambia la lettura della sessione in `generate-backup-codes`, non le regole.
- Allineare la frase sugli utenti senza account `credential` alla decisione su `allowPasswordless` (Altre scoperte, n. 7).

### 6. Blocco dell'account del plugin `twoFactor` (`accountLockout`) <!-- 1:99#1 -->

**Domanda** (03, riga 99: «verificato in 1.7.18, `resolveAccountLockoutConfig` in `dist/plugins/two-factor/verify-two-factor.mjs` legge `options.accountLockout`, con `enabled` predefinito `true`, `maxFailedAttempts` 10 e `durationSeconds` 900; [VERIFICA] risolto»). Vale ancora nella versione installata? E `twoFactor({ accountLockout: { enabled: false } })` disattiva davvero il blocco: nessun `lockedUntil` scritto e nessun 429 `ACCOUNT_TEMPORARILY_LOCKED`?

**Esito.** Sì, in `better-auth` 1.7.27, identico in 1.7.18 e 1.7.28.
- `resolveAccountLockoutConfig` legge `getPlugin('two-factor')?.options?.accountLockout`, con `enabled ?? true`, `maxFailedAttempts ?? 10` e `durationSeconds ?? 900`. L'opzione si chiama ancora `durationSeconds`; solo il valore interno è in millisecondi (`durationMs`).
- Con `enabled: false` escono subito:
  - `assertTwoFactorNotLocked`: il 429 `ACCOUNT_TEMPORARILY_LOCKED` non parte mai;
  - `recordTwoFactorFailure`: niente incremento di `failedVerificationCount`, niente `lockedUntil`;
  - `resetTwoFactorFailures`.
- `lockedUntil`, `failedVerificationCount` e `ACCOUNT_TEMPORARILY_LOCKED` compaiono solo in queste funzioni, nello schema, nei codici d'errore e nei tipi. Le tre funzioni si chiamano solo da `verify-totp`, `verify-backup-code` e `verify-otp`, e solo nel login.
- Restano attivi, indipendenti dall'opzione:
  - il limite di 5 tentativi per sessione provvisoria (`beginAttempt(5)`, righe `2fa-attempts-*`);
  - le colonne `failedVerificationCount` (predefinito 0) e `lockedUntil` nello schema del plugin: la tabella `twoFactor` deve averle comunque.

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs`, righe 119-126 (`resolveAccountLockoutConfig`), 133-135 (`assertTwoFactorNotLocked`), 162-163 (`recordTwoFactorFailure`) e 192-193 (`resetTwoFactorFailures`).
- `better-auth@1.7.27:dist/plugins/two-factor/types.d.mts`, righe 70-87: `@default true`, 10 e 900.
- `better-auth@1.7.27:dist/plugins/two-factor/totp/index.mjs`, righe 149-150: `assertTwoFactorNotLocked` e `beginAttempt(5)` solo con `isSignIn`.
- https://github.com/better-auth/better-auth/blob/v1.7.27/packages/better-auth/src/plugins/two-factor/constant.ts: `DEFAULT_ACCOUNT_LOCKOUT_MAX_FAILED_ATTEMPTS = 10`, `DEFAULT_ACCOUNT_LOCKOUT_DURATION_SECONDS = 15 * 60`.
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/2fa.mdx, riga 644: «Locked attempts return `429` with the `ACCOUNT_TEMPORARILY_LOCKED` error code. Enabled by default.»

**Verifica indipendente.** Confermato, per un'altra strada: il sorgente TypeScript al tag `v1.7.27` (`verify-two-factor.ts`, righe 227-240, 252-253, 287-289 e 323-324), poi i numeri di riga sul dist. Il limite per sessione provvisoria (`DEFAULT_TWO_FACTOR_ALLOWED_ATTEMPTS = 5`) resta attivo. La verifica aggiunge che le due colonne servono anche con `validateSchema: false`:
- alla creazione Better Auth passa `failedVerificationCount: 0`, perché lo schema ha `defaultValue: 0` e lo applica `withApplyDefault` (`@better-auth/core@1.7.27:dist/db/adapter/utils.mjs`, righe 10-16);
- `checkMissingFields` dell'adattatore Drizzle lancia `BetterAuthError` se la tabella Drizzle non ha quella proprietà (`@better-auth/drizzle-adapter@1.7.27:dist/index.mjs`, righe 252-265).

**Per la specifica.** Nota da aggiungere alla riga 99, al posto della nota su 1.7.18:

> Riverificato in better-auth 1.7.27, identico in 1.7.18 e 1.7.28. `resolveAccountLockoutConfig` in `dist/plugins/two-factor/verify-two-factor.mjs` (righe 119-126) legge `options.accountLockout`, con `enabled` predefinito `true`, `maxFailedAttempts` 10 e `durationSeconds` 900. Con `enabled: false` le funzioni `assertTwoFactorNotLocked`, `recordTwoFactorFailure` e `resetTwoFactorFailures` escono subito. Quindi nessun `failedVerificationCount` viene incrementato, nessun `lockedUntil` viene scritto e non c'è mai il 429 `ACCOUNT_TEMPORARILY_LOCKED`. Resta il limite di 5 tentativi per sessione provvisoria (`2fa-attempts-*`). Le colonne `failedVerificationCount` e `lockedUntil` restano nello schema del plugin e nella tabella `twoFactor`.

**Resta da fare nel compito.**
- Ricontrollare le stesse righe sulla versione installata (la 1.7.28 non tocca il file).
- Nella migrazione di `twoFactor`, tenere `failedVerificationCount` e `lockedUntil` anche con il blocco disattivato.
- La prova pratica è il test di ACC-T04 (riga 189): 11 codici sbagliati in sessioni provvisorie diverse, nessun `lockedUntil`.

### 7. `/reset-password`: campo del token e `value` della riga <!-- 1:99#2 -->

**Domanda** (03, riga 99: «[VERIFICA: campo del token nella richiesta e contenuto di `value` in 1.7.18]»). In `/reset-password`, in quale campo della richiesta arriva il token? E la riga `reset-password:<token>` di `verification` ha come `value` l'id dell'utente? Serve all'`hooks.before` di `pwnedCheck`, che legge la riga con `findVerificationValue('reset-password:' + token)` prima che l'endpoint la consumi.

**Esito.** Risolto in `better-auth` 1.7.27.
- Il token arriva di norma nel corpo JSON, campo `token`, accanto a `newPassword`. Così fa il client: `authClient.resetPassword({ newPassword, token })`. L'endpoint accetta anche `?token=` nella query; se ci sono tutti e due vale il corpo (`ctx.body.token || ctx.query?.token`). Senza token risponde 400 `INVALID_TOKEN`.
- `value` è l'id dell'utente: `/request-password-reset` scrive `value: user.user.id`, e `/reset-password` legge `const userId = verification.value`.
- Ordine nell'endpoint:
  1. controlli di lunghezza;
  2. `findVerificationValue` e controllo della scadenza;
  3. `findUserById`;
  4. `ctx.context.password.hash(newPassword)`, dove si aggancia `pwnedCheck`;
  5. `resetCredentialPassword`: consuma la riga, revoca le sessioni, salva la password;
  6. `onPasswordReset`.

  Una password rifiutata al passo 4 lascia valido il link.
- Due fatti per l'`hooks.before` di `pwnedCheck`:
  - gli hook `before` girano prima della validazione zod dell'endpoint: `ctx.body` non è validato e può mancare;
  - in 1.7.27 `findVerificationValue` può restituire una riga scaduta: la prima ricerca la restituisce e la cancella.
- Su campo e `value` nulla cambia da 1.7.18 (`password.mjs` cambia solo nell'ordine degli import), e in 1.7.28 `password.mjs` è invariato. È cambiata invece la pulizia in `findVerificationValue`:
  - in 1.7.18 ogni ricerca cancellava tutte le righe scadute, ma restituiva comunque la riga letta;
  - dalla 1.7.24 la pulizia generale gira al massimo una volta al minuto per istanza;
  - dalla 1.7.26 una ricerca che trova una riga scaduta cancella le righe scadute di quell'identificatore.

  In tutte e tre le versioni chi legge deve controllare `expiresAt` (Altre scoperte, n. 12).

**Prove.**
- `better-auth@1.7.27:dist/api/routes/password.mjs`:
  - righe 129-136 e 149-157: corpo `{ newPassword, token? }`, query `{ token? }`, `ctx.body.token || ctx.query?.token`, `const userId = verification.value`;
  - righe 73-79: ``createVerificationValue({ value: user.user.id, identifier: `reset-password:${verificationToken}`, expiresAt })``;
  - righe 154-163: lettura, controllo della scadenza, `password.hash`, poi `resetCredentialPassword` con `consumeVerificationValue`.
- `better-auth@1.7.27:dist/api/dispatch.mjs`, righe 231 e 252-255; `better-call@1.4.6:dist/endpoint.mjs`, righe 12-14, e `dist/context.mjs`, righe 8-11: la validazione sta dentro l'endpoint, dopo gli hook `before`.
- `better-auth@1.7.27:dist/db/internal-adapter.mjs`, righe 802-820: `findVerificationValue` restituisce `found` dopo la pulizia.
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/authentication/email-password.mdx, righe 353-376 e 396: «Better Auth checks the new password before it spends the reset token, so a rejected password, for example one refused by Have I Been Pwned, always leaves the link usable.»

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27`:
- `src/api/routes/password.ts`, righe 131-136, 239-254, 280-283, 290-300 e 305-323;
- `src/api/dispatch.ts`, righe 383-389 e 422-440. Anche le richieste HTTP passano dagli hook, perché il router si costruisce sulle funzioni avvolte da `toAuthEndpoints` (`src/api/index.ts`, righe 268 e 282);
- `src/db/internal-adapter.ts`, righe 1436-1469.

Confermate anche le versioni dei due cambiamenti di `findVerificationValue`: il limite a una volta al minuto da 1.7.24 (#12593), la cancellazione della riga scaduta trovata da 1.7.26 (#12626). La verifica del punto 9 aggiunge che la riga del token si legge senza consumarla (`password.ts`, righe 292-293): si consuma dopo la cifratura, dentro `resetCredentialPassword`.

**Per la specifica.** Nota da aggiungere alla riga 99, dove il segno diventa «[VERIFICA] risolto»:

> Esito [VERIFICA] (better-auth 1.7.27, `dist/api/routes/password.mjs`): il token arriva nel corpo JSON, campo `token`, accanto a `newPassword`. L'endpoint accetta anche `?token=` nella query, ma il corpo ha la precedenza (`ctx.body.token || ctx.query?.token`). La riga `reset-password:<token>` ha `value` = id dell'utente: lo scrive `/request-password-reset` con `value: user.user.id`, e `/reset-password` lo legge come `verification.value`. L'`hooks.before` di `pwnedCheck` legge il token con la stessa regola e accetta solo una stringa non vuota, perché il corpo non è ancora validato e può mancare; chiama `internalAdapter.findVerificationValue('reset-password:' + token)` e salva su `ctx.context` solo `value`; non considera valida la riga, che può essere scaduta: la validità la decide l'endpoint, e l'`hooks.after` scrive solo se l'endpoint è riuscito.

**Resta da fare nel compito.**
- Test ACC-002 su `/reset-password` con il token nel corpo, più un caso con il token nella query.
- Con il servizio non raggiungibile, la riga `pwned_check_skipped` deve avere `actor_user_id` = `value` della riga.
- Ricontrollare sulla versione installata.

### 8. `userVerification: 'required'` e `requireUserVerification` <!-- 1:99c1 -->

**Domanda** (03, riga 99: «verificato in 1.7.18: `verify-registration` e `verify-authentication` passano a SimpleWebAuthn `requireUserVerification` solo se `authenticatorSelection.userVerification === 'required'`»). Vale ancora nella versione installata? Con il predefinito `preferred`, un'asserzione senza verifica dell'utente varrebbe come sessione `passkey`.

**Esito.** Confermato in `@better-auth/passkey` 1.7.27, invariato rispetto a 1.7.18 e 1.7.28.
- `verify-registration` e `verify-authentication` passano sempre `requireUserVerification: options.authenticatorSelection?.userVerification === 'required'`. È un booleano esplicito: il predefinito `true` di SimpleWebAuthn non si applica mai. Il plugin non passa `advancedFIDOConfig`.
- Le opzioni mandate al browser seguono la stessa impostazione: `userVerification: 'preferred'` di predefinito, sostituito da `authenticatorSelection`.
- Il plugin dipende da `@simplewebauthn/server` `^13.3.2`. Oggi l'intervallo si risolve in 13.3.3, l'ultima 13.x; la 14.x è fuori dall'intervallo. Fra 13.3.2 e 13.3.3 non cambia nessun file di verifica.
- In SimpleWebAuthn 13.3.3, con `requireUserVerification` e senza il flag UV, la verifica lancia un errore, sia nell'autenticazione sia nella registrazione. Il plugin lo trasforma in un 400 senza creare sessioni: `AUTHENTICATION_FAILED` per l'accesso, `FAILED_TO_VERIFY_REGISTRATION` per la registrazione.
- Il test a monte lo prova con un autenticatore software: con `required`, un'asserzione o una registrazione senza UV danno 400 e nessuna sessione; con il predefinito, l'asserzione senza UV è accettata (200).

**Prove.**
- `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 444 e 577 (`requireUserVerification`), 262-265 e 364 (opzioni per il browser), 445-450 e 606-610 (errori 400).
- `@simplewebauthn/server@13.3.3:esm/authentication/verifyAuthenticationResponse.js`, righe 24 (`requireUserVerification = true`) e 133-139 (`User verification required, but user could not be verified`); `esm/registration/verifyRegistrationResponse.js`, righe 35 e 118-119.
- `package.json` di `@better-auth/passkey` 1.7.18, 1.7.21, 1.7.24, 1.7.27 e 1.7.28: `"@simplewebauthn/server": "^13.3.2"`. Registro npm: 13.3.2 del 24/06/2026, 13.3.3 del 26/08/2026, 14.0.0 del 02/09/2026; `latest` è 14.1.0.
- https://github.com/better-auth/better-auth/blob/v1.7.27/packages/passkey/src/passkey-user-verification.test.ts, righe 90-126.
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/passkey.mdx, righe 509-513: «With `required`, responses without user verification are rejected.» (uguale al tag `v1.7.18`, riga 482).
- Protocollo Chrome DevTools, https://github.com/ChromeDevTools/devtools-protocol, `pdl/domains/WebAuthn.pdl`, righe 47-48 e 81-83: `hasUserVerification` e `isUserVerified` valgono `false` se non impostati.

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`packages/passkey/src/routes.ts`, righe 369-378, 544-545, 736-745, 989-1005 e 1064-1071) e sui file di SimpleWebAuthn 13.3.3. Il diff del sorgente fra 1.7.18 e 1.7.27 tocca solo le origini e `isAPIError`. Il comportamento di Chrome nella gabbia resta una deduzione, ed è dichiarato come tale.

**Per la specifica.** Nota da aggiungere alla riga 99:

> Ricontrollato in `@better-auth/passkey` 1.7.27 (invariato rispetto a 1.7.18), con `@simplewebauthn/server` 13.3.3 (dipendenza `^13.3.2`). `verify-registration` e `verify-authentication` passano sempre `requireUserVerification` in modo esplicito, `true` solo con `authenticatorSelection.userVerification === 'required'`: il predefinito `true` di SimpleWebAuthn non si applica. Con `required`, una risposta senza il flag UV dà 400 (`FAILED_TO_VERIFY_REGISTRATION` o `AUTHENTICATION_FAILED`) e non nasce nessuna sessione.

**Resta da fare nel compito.**
- Nel piano, rivedere il test «WebAuthn virtuale con `isUserVerified: false`». Con le opzioni `required` è probabile che la cerimonia fallisca già nel browser (dedotto, da provare nella gabbia): il test passerebbe anche senza il controllo del server.
- Per provare il rifiuto del server serve una risposta senza UV che arrivi davvero a `/passkey/verify-*`, con l'asserzione sul 400. Due modi possibili:
  - la pagina lancia la cerimonia con `userVerification: 'discouraged'` sulla sfida del server, con un autenticatore virtuale `hasUserVerification: false`;
  - un autenticatore software, come nel test a monte.
- Ricontrollare sulla versione installata.

### 9. `haveIBeenPwned`, `isPasswordCompromised` e i percorsi controllati <!-- 1:99c3 -->

**Domanda** (03, riga 99: «verificato in Better Auth 1.7.18: il plugin ufficiale non ha timeout né fallback, lancia un errore se la chiamata al servizio fallisce, e agganciandosi a `ctx.password.hash` controlla la password in `sign-up`, `change-password` e `reset-password`, non nel `sign-in`»). Vale ancora nella versione installata? E `isPasswordCompromised` è esportata da `better-auth/plugins`?

**Esito.** Confermato in `better-auth` 1.7.27: logica identica a 1.7.18, file invariato in 1.7.28.
- Timeout: nessuno. `isPasswordCompromised(password)` chiama `https://api.pwnedpasswords.com/range/<prefisso>` con `betterFetch`, senza `timeout` né `signal`. In `@better-fetch/fetch` 1.3.3 il timer di annullamento parte solo con `options.timeout`.
- Ripiego: nessuno. Un errore HTTP diventa `APIError('INTERNAL_SERVER_ERROR')` con «Failed to check password. Status: …». Ogni altro errore, anche un conteggio malformato, diventa «Failed to check password. Please try again later.». Il plugin non lo intercetta: l'endpoint risponde 500. La documentazione lo dice.
- Aggancio: `init` restituisce `{ context: { password: { ...ctx.password, async hash(password) {…} } } }`, che Better Auth applica con `Object.assign`. La funzione avvolta legge il percorso con `getCurrentAuthEndpointContext()`, che fuori da un endpoint lancia, e controlla solo se `paths.includes(c.path)`.
- Percorsi predefiniti: `/sign-up/email`, `/change-password` e `/reset-password`, più quattro percorsi di plugin che il progetto non usa (`/email-otp/reset-password`, `/phone-number/reset-password`, `/admin/create-user`, `/admin/set-user-password`). `/sign-in/email` non c'è.
- Attenzione: `/sign-in/email` chiama comunque `ctx.context.password.hash(password)` quando l'utente non esiste o non ha password, per uniformare i tempi. Il sign-in resta escluso solo grazie al filtro sul percorso.
- `/change-password` cifra la nuova password prima di verificare quella attuale.
- Export: `isPasswordCompromised(password: string): Promise<boolean>` si importa da `better-auth/plugins` e da `better-auth/plugins/haveibeenpwned`. Non accetta opzioni (né timeout, né `signal`, né URL): il timeout di 3 secondi di `pwnedCheck` va fatto da fuori, per esempio con `Promise.race`. Dopo il timeout la richiesta resta aperta in sottofondo; il suo rifiuto successivo è già gestito da `Promise.race` (deduzione).
- `betterFetch` legge `globalThis.fetch` a ogni chiamata, e l'URL è fisso: nei test il servizio lento o irraggiungibile si simula sostituendo `globalThis.fetch`.

**Prove.**
- `better-auth@1.7.27:dist/plugins/haveibeenpwned/index.mjs`, righe 28-43 (`isPasswordCompromised`), 51-59 (percorsi predefiniti) e 63-74 (`init` e `hash`).
- `@better-fetch/fetch@1.3.3:dist/index.js`, righe 292-297 (`getFetch` legge `globalThis.fetch`), 397-406 (`getTimeout`), 489 e 513-514.
- `better-auth@1.7.27:dist/context/helpers.mjs`, righe 16 e 30: `Object.assign(context, result.context)`.
- `better-auth@1.7.27:dist/api/routes/sign-in.mjs`, righe 320-334: cifrature per uniformare i tempi.
- `better-auth@1.7.27:dist/api/routes/update-user.mjs`, righe 163-171: in `/change-password`, `hash` prima di `verify`.
- `better-auth@1.7.27:dist/plugins/index.mjs`, riga 50, e `package.json`, riga 249 (export `./plugins/haveibeenpwned`).
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/have-i-been-pwned.mdx, righe 37-48: «It throws an `APIError` if the service cannot complete the check.»
- Confronto dei tarball: da 1.7.18 a 1.7.27 il file cambia solo negli import e nei commenti del bundler; da 1.7.27 a 1.7.28 non è fra i file cambiati.

**Verifica indipendente.** Confermato, per un'altra strada: il sorgente TypeScript al tag `v1.7.27` (`src/plugins/haveibeenpwned/index.ts`, righe 52-84 e 118-157; `src/context/helpers.ts`, righe 35 e 58; `sign-in.ts`, righe 552 e 563; `update-user.ts`, righe 276-277), poi le righe del dist. Il plugin ha in più un'opzione `enabled`, che qui non serve. Il testo proposto è corretto. `/sign-up/email` nell'elenco di `pwnedCheck` è innocuo: con `disableSignUp: true` (riga 97) l'endpoint lancia prima di cifrare. La verifica chiede di allargare il confronto se cambia la versione (qui sotto).

**Per la specifica.** Nota da aggiungere alla riga 99:

> Ricontrollato su Better Auth 1.7.27: logica identica a 1.7.18, file invariato in 1.7.28. `isPasswordCompromised(password: string): Promise<boolean>` non accetta opzioni. Chiama `https://api.pwnedpasswords.com/range/<prefisso>` con `betterFetch`, senza `timeout` né `signal`, e trasforma ogni errore HTTP o di rete in un `APIError` 500. Il timeout di 3 secondi di `pwnedCheck` si fa quindi da fuori, con `Promise.race`; dopo il timeout la richiesta resta aperta in sottofondo fino alla risposta. I percorsi predefiniti del plugin ufficiale sono `/sign-up/email`, `/change-password` e `/reset-password`, più quattro percorsi di plugin non usati. Anche `/sign-in/email` chiama `ctx.context.password.hash` quando l'utente non esiste o non ha password, per uniformare i tempi: il controllo resta fuori dal sign-in solo grazie al filtro sul percorso. Per questo `pwnedCheck` controlla solo se il percorso dell'endpoint corrente è in `['/sign-up/email', '/change-password', '/reset-password', '/invites/accept']`. Altrimenti un accesso con un'email inesistente interrogherebbe il servizio, e la latenza rivelerebbe se l'account esiste. `pwnedCheck` legge il percorso con `tryGetCurrentAuthEndpointContext()` di `@better-auth/core/context`. Fuori da un endpoint questa restituisce `undefined`, e la funzione cifra senza controllare. `getCurrentAuthEndpointContext()`, usata dal plugin ufficiale, lancerebbe invece un errore. Da `init`, `pwnedCheck` restituisce `{ context: { password: { ...ctx.password, hash } } }`. Better Auth fonde il contesto con `Object.assign`: senza la copia di `...ctx.password` sparirebbero `verify`, `config` e `checkPassword`.

**Resta da fare nel compito.**
- Annotare l'esito nella specifica durante il piano.
- Se la versione installata non è 1.7.27 o 1.7.28, ripetere il confronto di:
  - `dist/plugins/haveibeenpwned/index.mjs` e `dist/api/routes/sign-in.mjs`;
  - `dist/api/routes/update-user.mjs`, su cui poggia la riga scritta solo in `hooks.after`, perché `/change-password` cifra prima di verificare;
  - `dist/api/routes/password.mjs`, su cui poggia l'`hooks.before` di `/reset-password` (token, `value`, cifratura dopo la lettura).

  In 1.7.28 `update-user.mjs` cambia solo in `/delete-user`, e `password.mjs` è invariato.
- Nei test, simulare il servizio lento o irraggiungibile sostituendo `globalThis.fetch`.
- Sul valore `undefined` fuori da un endpoint vedi Altre scoperte, n. 10.

### 10. Dispositivo fidato (`trustDevice`) <!-- 1:110#1 -->

**Domanda** (03, riga 110: «[VERIFICA: se nella versione installata è un'opzione di configurazione o un campo della richiesta]»). Nel plugin `twoFactor`, `trustDevice` è un'opzione o un campo del corpo di `/two-factor/verify-totp` e `/two-factor/verify-backup-code`, con il suo cookie e le righe `trust-device-*` di `verification`? 03 presume un campo del corpo, che l'hook `before` rifiuta con 400 `TRUST_DEVICE_NOT_ALLOWED` qualunque sia il valore, più un cookie da ignorare.

**Esito.** È un campo del corpo, non un'opzione. Invariato da 1.7.18 a 1.7.28.
- `trustDevice: z.boolean().optional()` sta nel corpo di `/two-factor/verify-totp`, `/two-factor/verify-backup-code` (insieme a `disableSession`), `/two-factor/verify-otp` e `/two-factor/send-otp`, che lo accetta ma non lo usa.
- Fra le opzioni del plugin c'è solo `trustDeviceMaxAge` (secondi, predefinito 2592000, cioè 30 giorni). Nessuna opzione disattiva il dispositivo fidato.
- Better Auth usa il campo solo nella verifica di login senza sessione, e solo se vale `true`. Crea la riga `trust-device-<32 caratteri>` (`value` = id dell'utente, scadenza `trustDeviceMaxAge`) e il cookie firmato `trust_device` (nome reale con il prefisso dei cookie; valore `<HMAC>!<identificatore>`). Con `false`, o in una chiamata con sessione, non fa nulla: il rifiuto con qualsiasi valore è una scelta del progetto, compatibile.
- Al login, l'hook `after` di `twoFactor` salta il TOTP solo se il cookie è firmato, l'HMAC corrisponde all'utente e `findVerificationValue` trova la riga con `value` = id dell'utente, non scaduta. Senza righe `trust-device-*` il cookie non ha effetto, senza codice del progetto.
- Confermato anche il motivo per cui 03 rifiuta il campo invece di toglierlo: il contesto restituito da un hook `before` si unisce con `defuReplaceArrays(rest, internalContext)`, e `defu` salta `null` e `undefined`.

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/totp/index.mjs`, righe 25-33; `backup-codes/index.mjs`, righe 58-70; `otp/index.mjs`, righe 14-29.
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs`, righe 43-60: riga `trust-device-*` e cookie, solo senza sessione e con `ctx.body.trustDevice`.
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 28-54 e 312-326: lettura del cookie al login e sua scadenza.
- `better-auth@1.7.27:dist/plugins/two-factor/types.d.mts`, righe 57-64, e `constant.mjs`, righe 3-4: `trustDeviceMaxAge` e `TRUST_DEVICE_COOKIE_NAME = "trust_device"`.
- `better-auth@1.7.27:dist/api/dispatch.mjs`, righe 10 e 241; `defu@6.1.7:dist/defu.mjs`, riga 28: `if (value === null || value === void 0) { continue; }`.
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/2fa.mdx, righe 460 e 474: «You can mark a device as trusted by passing `trustDevice` to `verifyTotp` or `verifyOtp`.»

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`totp/index.ts`, righe 80-96; `backup-codes/index.ts`, righe 144-169; `otp/index.ts`, righe 87-114 e 207-237; `types.ts`, righe 56-63; `verify-two-factor.ts`, righe 110-140 e 209-215; `index.ts`, righe 66-118 e 592-594). Dettaglio senza effetto sull'esito: il cookie viene fatto scadere solo se la firma è valida. Con una firma non valida `getSignedCookie` restituisce `false` e il cookie resta com'è.

**Per la specifica.** Nota da aggiungere alla riga 110, dove il segno diventa «[VERIFICA] risolto». È il testo della ricerca, con il dettaglio della verifica sulla firma:

> [VERIFICA] risolto in better-auth 1.7.27, identico in 1.7.18 e 1.7.28. `trustDevice` è un campo facoltativo del corpo (`z.boolean().optional()`) di `/two-factor/verify-totp`, `/two-factor/verify-backup-code`, `/two-factor/verify-otp` e `/two-factor/send-otp`, non un'opzione. L'unica opzione collegata è `trustDeviceMaxAge`, predefinito 30 giorni. Better Auth usa il campo solo nella verifica di login senza sessione e solo se vale `true`: crea la riga `trust-device-<32 caratteri>` (`value` = id dell'utente) e il cookie firmato `trust_device` (nome reale con il prefisso dei cookie). Al login l'hook after di `twoFactor` salta il TOTP solo se il cookie è firmato, l'HMAC corrisponde all'utente e la riga esiste e non è scaduta; altrimenti, se la firma è valida, fa scadere il cookie. Con il rifiuto del campo non nasce nessuna riga, quindi il cookie è ignorato senza altro codice del progetto.

**Resta da fare nel compito.**
- Annotare l'esito nella specifica durante il piano e ricontrollare sulla versione installata (oggi 1.7.28, invariata).
- Il test già previsto lo prova: `trustDevice` `true` e `false` nel corpo danno 400 `TRUST_DEVICE_NOT_ALLOWED`, senza sessione nuova né riga `trust-device-*`.

### 11. Endpoint che ruotano la sessione <!-- 1:111#3 -->

**Domanda** (03, riga 111: «[VERIFICA: elenco degli endpoint che ruotano la sessione nella versione installata; in 1.7 usano `internalAdapter.createSession(userId, false, oldSession)`; con l'hook `session.create.before` la sessione precedente è `tryGetCurrentAuthEndpointContext()?.context.session`]»). Quali endpoint ricreano la sessione dalla precedente, e con quale chiamata? 03 tratta come rotazioni solo `/two-factor/verify-totp` con sessione, `/two-factor/enable`, `/two-factor/disable` e `/change-password`; ogni altro percorso di creazione è un login.

**Esito.** In parte. In `better-auth` 1.7.27, identico a 1.7.18, passano la sessione vecchia a `createSession(userId, false, sessioneVecchia)` solo questi endpoint:
- (a) `/two-factor/verify-totp` con sessione, solo alla prima attivazione: riga `twoFactor` con `verified !== true` e `user.twoFactorEnabled` falso;
- (b) `/two-factor/disable`, che usa `sensitiveSessionMiddleware`;
- (c) `/two-factor/enable`, ma solo con `method: 'otp'` (che senza `otpOptions.sendOTP` risponde prima 400 `OTP_NOT_CONFIGURED`) oppure con `skipVerificationOnEnable`. Nel caso normale (TOTP con verifica) crea solo la riga non verificata e nessuna sessione;
- (d) `/two-factor/verify-otp` con sessione e `twoFactorEnabled` falso. Richiede però un codice mandato da `/two-factor/send-otp`, che senza `sendOTP` risponde `OTP_NOT_CONFIGURED`; in 03 (riga 95) entrambi rispondono 404.

Non passano la sessione vecchia: `/change-password` con `revokeOtherSessions`, `/sign-in/email`, il login con TOTP o con codice di recupero, `/passkey/verify-authentication` e `/passkey/verify-registration` con `createSession: true`. `/two-factor/verify-backup-code` con sessione non crea sessioni.

Nell'hook la sessione precedente è `tryGetCurrentAuthEndpointContext()?.context.session`, nella forma `{ session, user }` (la riga è `.session`). È lo stesso oggetto passato a `createSession`: in (a) lo scrive `getAuthoritativeSessionFromCtx`, che rilegge la sessione dal database; in (b) e in `/change-password` lo scrive `sensitiveSessionMiddleware`. Nelle rotazioni `createSession` ricalcola `expiresAt` come `now + session.expiresIn`, indipendentemente dalla sessione vecchia: `rememberMe` si copia, non si ricava da `expiresAt`. La ricerca lo dava come deduzione, ed era la riserva di questo punto. La scioglie la lettura di `createSession`: `expiresAt` è scritto dopo `...rest`, la copia della sessione vecchia (`better-auth@1.7.27:dist/db/internal-adapter.mjs`, righe 296 e 302; riletto dopo la stesura), come conferma anche la verifica di ACC-T01 (acc-t01.md, punto 5).

Rispetto a 03:
- `/two-factor/enable` non ruota con la configurazione del progetto; tenerlo nell'elenco è innocuo;
- `/two-factor/verify-otp` ruoterebbe, ma è irraggiungibile;
- `/change-password` non è una rotazione di Better Auth. L'hook la tratta come tale dal percorso, e funziona perché la sessione vecchia resta in memoria (punto 12).

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/totp/index.mjs`, righe 171-175: `createSession(user.id, false, activeSession)`.
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 253 e 283 (`/two-factor/disable`), 170-174 e 196-198 (`/two-factor/enable`).
- `better-auth@1.7.27:dist/plugins/two-factor/otp/index.mjs`, righe 78 e 194-196.
- `better-auth@1.7.27:dist/plugins/two-factor/verify-two-factor.mjs`, riga 16, e `dist/api/routes/session.mjs`, righe 287-291 (`getAuthoritativeSessionFromCtx`).
- Creazioni senza la sessione vecchia: `better-auth@1.7.27:dist/api/routes/update-user.mjs`, riga 177; `dist/api/routes/sign-in.mjs`, riga 355; `dist/plugins/two-factor/verify-two-factor.mjs`, riga 33; `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 495 e 594.

**Verifica indipendente.** Confermato: il verificatore ha rifatto la ricerca di ogni chiamata a `createSession` nei dist di `better-auth` e `@better-auth/passkey` 1.7.27 e ha letto il sorgente al tag (`src/plugins/two-factor/index.ts`, `totp/index.ts`, `otp/index.ts`, `verify-two-factor.ts`, `backup-codes/index.ts`). «In parte» è il giudizio giusto, e la nota proposta è corretta. Aggiunta: fra i file `two-factor` di 1.7.28 cambia solo `generate-backup-codes`, che rilegge la sessione dal database; nessuna rotazione nuova.

**Per la specifica.** Nota da aggiungere alla riga 111, dove il segno diventa «[VERIFICA] risolto»:

> Esito del [VERIFICA] su better-auth 1.7.27, identico a 1.7.18. Ricreano la sessione dalla precedente, con `internalAdapter.createSession(userId, false, sessioneVecchia)`, solo questi endpoint: (a) `/two-factor/verify-totp` con sessione autenticata, solo alla prima attivazione: riga `twoFactor` non verificata e `user.twoFactorEnabled` falso; (b) `/two-factor/disable`; (c) `/two-factor/enable`, solo con `method: 'otp'` (senza `otpOptions.sendOTP` risponde prima 400 `OTP_NOT_CONFIGURED`) oppure con `skipVerificationOnEnable: true`. Con la configurazione del progetto (TOTP con verifica, OTP non configurato) `/two-factor/enable` non crea sessioni e resta nell'elenco dell'hook solo per prudenza; (d) `/two-factor/verify-otp` con sessione autenticata, irraggiungibile (OTP non configurato, 404 dall'elenco per host). `/change-password` con `revokeOtherSessions: true` non è una rotazione di Better Auth, perché crea la sessione senza la vecchia, ma l'hook la tratta come tale dal percorso. Ogni altra creazione non passa la sessione vecchia. Nell'hook la sessione precedente è `ctx.context.session` del contesto, nella forma `{ session, user }` (la riga è `ctx.context.session.session`). L'endpoint la rilegge dal database e passa a `createSession` lo stesso oggetto. Nelle rotazioni `expiresAt` vale sempre `now + session.expiresIn`, quindi `rememberMe` si copia e non si ricava da `expiresAt`. Non configurare `skipVerificationOnEnable` né `otpOptions`.

**Resta da fare nel compito.**
- Nei piani di ACC-T01 e di ACC-T03, fissare la configurazione: niente `skipVerificationOnEnable` né `otpOptions`. Se si configurano, va aggiornato l'elenco delle rotazioni.
- Test delle rotazioni a `/two-factor/verify-totp` e `/two-factor/disable`, e di `/change-password` con `revokeOtherSessions: true`.
- Ricontrollare sulla versione installata.

### 12. `/change-password` con `revokeOtherSessions` <!-- 1:111c1 -->

**Domanda** (03, riga 111: «`/change-password` (con `revokeOtherSessions` in 1.7.18 cancella prima tutte le sessioni dell'utente e poi chiama `createSession(userId)` senza passare la vecchia, che resta però in memoria in `ctx.context.session`)»). Vale ancora nella versione installata? Da lì l'hook `session.create.before` copia `kind`, `authenticatedAt` e `rememberMe`.

**Esito.** Sì, invariato. In `better-auth` 1.7.27 le righe sono identiche a 1.7.18; in 1.7.28 `update-user.mjs` cambia solo in `/delete-user`. Il gestore prende `const session = ctx.context.session`, poi, dentro `runWithTransaction`:
1. con `revokeOtherSessions`, `deleteUserSessions(userId)` cancella tutte le sessioni dell'utente, compresa la corrente;
2. `updateAccount` salva la nuova password;
3. `createSession(userId, undefined, undefined, undefined, { deferSecondaryStorageWrites: true })` crea la sessione nuova senza la vecchia: nessun campo copiato, `expiresAt = now + session.expiresIn`.

Poi chiama `setSessionCookie` senza `dontRememberMe`: la durata del cookie la decide il cookie `dont_remember` della richiesta.

`ctx.context.session` resta quella impostata da `sensitiveSessionMiddleware`, che la rilegge dal database con `getAuthoritativeSessionFromCtx`. `better-call` la assegna con `Object.assign`, e nessuno la azzera. Dentro l'hook, quindi, `tryGetCurrentAuthEndpointContext()?.context.session.session` è la sessione vecchia, da cui copiare `kind`, `authenticatedAt` e `rememberMe`. Senza `revokeOtherSessions` non nasce nessuna sessione e l'hook non gira. Quando gira, gira dentro `runWithTransaction`, dopo la cancellazione (su quanto sia una transazione vera, vedi Altre scoperte, n. 16).

**Prove.**
- `better-auth@1.7.27:dist/api/routes/update-user.mjs`, righe 161-162 e 173-180 (la riga 177 è la `createSession` senza la vecchia) e 183 (`setSessionCookie`).
- `better-auth@1.7.27:dist/api/routes/session.mjs`, righe 287-291 e 307-313: `sensitiveSessionMiddleware` usa `getAuthoritativeSessionFromCtx`, che azzera `ctx.context.session` e la rilegge con `disableCookieCache: true`.
- `better-call@1.4.6:dist/context.mjs`, riga 91: `Object.assign(internalContext.context, response.response)`.
- `better-auth@1.7.18:dist/api/routes/update-user.mjs`, righe 173-180: stesso codice.

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`src/api/routes/update-user.ts`, `/change-password` con `use: [sensitiveSessionMiddleware]`) e sul dist, righe 161-183. Il diff di `update-user.mjs` tocca solo la cancellazione dell'utente, sia da 1.7.18 a 1.7.27 sia da 1.7.27 a 1.7.28. La verifica conferma anche la scoperta su `passkeyId` dopo `/change-password` (Altre scoperte, n. 8).

**Per la specifica.** Nota da aggiungere alla riga 111:

> Ricontrollato su better-auth 1.7.27 (`dist/api/routes/update-user.mjs`, righe 161-180, identico a 1.7.18). Con `revokeOtherSessions`, dentro `runWithTransaction`: `deleteUserSessions(userId)` cancella tutte le sessioni dell'utente, poi `updateAccount`, infine `createSession(userId, undefined, undefined, undefined, { deferSecondaryStorageWrites: true })` senza la sessione vecchia (nessun campo copiato; `expiresAt = now + session.expiresIn`). La sessione vecchia resta in `ctx.context.session`, impostata da `sensitiveSessionMiddleware` e riletta dal database. Senza `revokeOtherSessions` non nasce nessuna sessione. L'hook gira dentro la transazione.

L'ultima frase va accordata con Altre scoperte, n. 16: con l'adattatore configurato come in 03, `runWithTransaction` non apre una transazione vera. La decisione su `transaction: true` è del piano di ACC-T01.

**Resta da fare nel compito.**
- Test di `/change-password` con `revokeOtherSessions: true`.
- Decidere se l'hook copia anche `passkeyId` su questo percorso (Altre scoperte, n. 8).

### 13. `/passkey/verify-authentication` cerca per `credentialID` <!-- 1:112#1 -->

**Domanda** (03, riga 112: «in `@better-auth/passkey` 1.7.18 l'endpoint cerca la credenziale con `credentialID = ctx.body.response.id` ([VERIFICA] risolto: è l'id della credenziale WebAuthn, non la chiave primaria della riga)»). Vale ancora nella versione installata? Da lì l'`hooks.after` di `sessionPolicy` ricava `passkey.id` e `passkey.createdAt` e scrive `session.passkeyId`.

**Esito.** Sì, in `@better-auth/passkey` 1.7.27, invariato rispetto a 1.7.18; la 1.7.28 è identica.
- L'endpoint prende `resp = ctx.body.response` e cerca la riga con `findOne({ model: 'passkey', where: [{ field: 'credentialID', value: resp.id }] })`. Se non la trova, risponde 401 `PASSKEY_NOT_FOUND`.
- Dopo la verifica crea la sessione con `createSession(passkey.userId)` e chiama `setSessionCookie(ctx, { session: s, user })` senza terzo argomento. È questa chiamata che imposta `ctx.context.newSession`.
- `credentialID` è l'id della credenziale WebAuthn in base64url, non `passkey.id`. Alla registrazione il plugin scrive `credential.id` di SimpleWebAuthn, cioè `isoBase64URL.fromBuffer(credentialID)`: lo stesso formato di `response.id`, che il client manda in `body: { response }`.
- Il corpo è `z.object({ response: z.record(z.any(), z.any()) })`. Gli hook `after` ricevono lo stesso contesto, con il corpo originale: l'hook può leggere `ctx.body.response.id`.
- Nello schema del plugin `credentialID` ha solo `index: true` e non è unico, e la registrazione non cerca doppioni (Altre scoperte, n. 5).
- Fra 1.7.18 e 1.7.27, nello stesso endpoint, cambiano solo due cose, che non toccano `passkeyId`:
  - dalla 1.7.21 il calcolo delle origini attese: un elenco vuoto dà 400 `AUTHENTICATION_FAILED`, nessuna origine configurata dà 500 `ORIGIN_NOT_CONFIGURED`;
  - dalla 1.7.24 il catch usa `isAPIError(e)` al posto di `e instanceof APIError`.

**Prove.**
- `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 545 e 556-563 (ricerca), 484 (`credentialID: credential.id`), 523 (schema del corpo), 594 e 598 (`createSession`, `setSessionCookie`).
- https://github.com/better-auth/better-auth/blob/v1.7.27/packages/passkey/src/routes.ts, righe 970-978.
- `@simplewebauthn/server@13.3.3:esm/registration/verifyRegistrationResponse.js`, righe 198-199: `id: isoBase64URL.fromBuffer(credentialID)`.
- `@better-auth/passkey@1.7.27:dist/client.mjs`, righe 38-40: `body: { response: responseBody }`.
- `better-auth@1.7.27:dist/cookies/index.mjs`, righe 169 e 182: `setSessionCookie` chiama `ctx.context.setNewSession(session)`.
- `@better-auth/passkey@1.7.18:dist/index.mjs`, righe 548-549: stessa ricerca.

**Verifica indipendente.** Confermato, per un'altra strada: il sorgente TypeScript al tag `v1.7.27` (`packages/passkey/src/routes.ts`, righe 814, 879-881, 922, 970-984, 1033 e 1050-1063) e il diff del sorgente fra `v1.7.18` e `v1.7.27`. Gli hook `after` ricevono `internalContext`, con il corpo originale e lo stesso oggetto `context` dell'endpoint (`better-call` 1.4.6 riusa `context.context`): l'`after` legge sia `ctx.body.response.id` sia `ctx.context.newSession`. La scansione del dist di ogni versione dalla 1.7.14 alla 1.7.28 conferma le date dei due cambiamenti. La stessa affermazione sta in 07, riga 41 (ADM-T01).

**Per la specifica.** Nota da aggiungere alla riga 112:

> Ricontrollato in `@better-auth/passkey` 1.7.27 (invariato rispetto a 1.7.18; la 1.7.28 è identica): `/passkey/verify-authentication` cerca la riga di `passkey` con `credentialID = ctx.body.response.id` (dist/index.mjs r. 556-562). È l'id base64url della credenziale WebAuthn, scritto alla registrazione da `registrationInfo.credential.id`, e la sessione nasce per `passkey.userId`.

La ricerca propone anche, per `credentialID` non unico (Altre scoperte, n. 5):

> l'hook seleziona `passkey.id` e `passkey.createdAt` con `credentialID = ctx.body.response.id` **e** `userId = ctx.context.newSession.session.userId`.

Stesso esito per 07, riga 41.

**Resta da fare nel compito.**
- Ricontrollare sulla versione installata. Oggi l'ultima 1.7.x è la 1.7.28, con il plugin invariato.
- Nel piano, decidere se l'hook filtra anche per `userId` e se la migrazione delle tabelle passkey aggiunge un indice unico su `passkey.credentialID`. La tabella `passkey` nasce in ACC-T03 (riga 187), con una migrazione di joo.
- Poi scrivere i test di ACC-T03 su `passkeyId`; quello di `requireAdmin` è di ADM-T01.

### 14. `hooks.after` che restituisce `ctx.json(...)` <!-- 1:112c1 -->

**Domanda** (03, riga 112: «l'hook la sostituisce restituendo `ctx.json(...)` (un `hooks.after` sostituisce così la risposta, verificato in 1.7.18)»). Vale ancora nella versione installata? Si usa per `/passkey/verify-authentication` (punto (c)) e per il filtro di `/list-sessions`. Nella risposta restano i `Set-Cookie` del plugin e dell'hook (punto (b))?

**Esito.** Sì, in `better-auth` 1.7.27 con `better-call` 1.4.6; invariato in 1.7.28.
- Prima dell'endpoint il dispatcher imposta `asResponse = false` e `returnHeaders = true`. Così `ctx.json(x)` restituisce `x`, e il middleware di `createAuthMiddleware` restituisce `{ headers, response }`.
- `runAfterHooks` scrive ogni valore non `undefined` in `ctx.context.returned`, e alla fine la risposta diventa quella. Ordine: prima l'hook `after` alla radice, poi quelli dei plugin nell'ordine di `plugins[]`. Vince l'ultimo che restituisce un valore.
- I `Set-Cookie` si sommano sempre con `append`: prima quelli dell'endpoint, poi quelli di ogni hook. Nella risposta restano il cookie del plugin passkey e quello dell'hook, in quest'ordine.
- `setSessionCookie` aggiunge senza togliere. `expireCookie` invece toglie i `Set-Cookie` già presenti con lo stesso nome, anche quelli accumulati dall'endpoint. Con `rememberMe` vero e un `dontRememberToken` rimasto nella richiesta, il `dont_remember` emesso dal plugin è sostituito dalla sua scadenza: è l'effetto voluto.
- Lo stesso meccanismo lo usa il plugin `twoFactor`, che sostituisce la risposta di `/sign-in/email` con `ctx.json({ twoFactorRedirect: true, … })`. I test a monte lo provano.
- L'hook legge la risposta originale da `ctx.context.returned`, che può essere un `APIError` (dedotto dalla documentazione; per riconoscerlo vedi Altre scoperte, n. 11).
- `parseUserOutput` si importa da `better-auth/db`, con la firma `parseUserOutput(options, user)`: la riga 112 scrive `parseUserOutput(user)`.
- Valgono ancora i presupposti dei punti (a) e (b) di 03: ricerca per `credentialID = ctx.body.response.id`, `setSessionCookie(ctx, { session: s, user })` senza terzo argomento, risposta `{ session: s, user }` grezza (Altre scoperte, n. 6).

**Prove.**
- `better-auth@1.7.27:dist/api/dispatch.mjs`, righe 129-157 (`runAfterHooks`), 249-268 (impostazioni e sostituzione della risposta), 33-36 (`mergeHeader`: `append` per `set-cookie`) e 170-187 (ordine degli hook).
- `better-call@1.4.6:dist/context.mjs`, righe 72-73 (`if (!context.asResponse) return json`), e `dist/middleware.mjs`, righe 15-19.
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 303-379.
- https://github.com/better-auth/better-auth/blob/v1.7.27/packages/better-auth/src/api/to-auth-endpoints.test.ts, righe 325-330 («should return the last hook returned response») e 404-410 («set cookies from both hook»).
- `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 556-562 e 594-605.
- `better-auth@1.7.27:dist/cookies/index.mjs`, righe 169-183 (`setSessionCookie`) e 204-243 (`removeSetCookieEntries`, `expireCookie`).
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/concepts/hooks.mdx, righe 70, 144-150 e 227: «this could be a successful response or an APIError».

**Verifica indipendente.** Confermato, per un'altra strada: il sorgente TypeScript ai tag `v1.7.27` di `better-auth` e `v1.4.6` di `better-call`, poi i diff del dist da 1.7.18 a 1.7.27 e a 1.7.28. Il verificatore ha controllato due presupposti in più:
- nel middleware `ctx.context` è lo stesso oggetto del dispatcher (`better-call`, `src/context.ts`, riga 239): l'hook legge il `ctx.context.returned` del dispatcher;
- `setNewSession` usa `this` (`src/context/create-context.ts`, righe 380-382): in `ctx.context.newSession` l'hook vede la sessione creata dal plugin.

`removeSetCookieEntries` pulisce sia gli header locali dell'hook sia `ctx.context.responseHeaders` (`src/cookies/index.ts`, righe 421-437). Il cookie `session_token`, invece, si aggiunge con `setSignedCookie` senza togliere nulla: restano due `Set-Cookie`, prima quello del plugin e poi quello dell'hook.

**Per la specifica.** Nota da aggiungere alla riga 112:

> Ricontrollato su better-auth 1.7.27 (better-call 1.4.6), invariato in 1.7.28: un `hooks.after` di plugin che restituisce `ctx.json(...)` sostituisce la risposta (`runAfterHooks` in `dist/api/dispatch.mjs`). Vince l'ultimo hook, in ordine di `plugins[]`, che restituisce un valore. I `Set-Cookie` dell'endpoint e degli hook si sommano (`append`): la risposta di `/passkey/verify-authentication` porta prima il cookie del plugin e poi quello dell'hook. L'hook legge la risposta originale da `ctx.context.returned` e non restituisce nulla se è un `APIError` o se `ctx.context.newSession` è nullo. `parseUserOutput` si importa da `better-auth/db` e si chiama `parseUserOutput(ctx.context.options, user)`. In `@better-auth/passkey` 1.7.27 valgono ancora i presupposti dei punti (a) e (b): ricerca per `credentialID = ctx.body.response.id` e `setSessionCookie(ctx, { session, user })` senza terzo argomento.

**Resta da fare nel compito.**
- Ricontrollare sulla versione esatta che installerà il piano di ACC-T01 (oggi 1.7.28, con i file coinvolti invariati).
- Sull'installazione reale lo provano i test di ACC-T03 già previsti: l'ultimo `Set-Cookie`, `user` senza `recoveryPhone`.

### 15. Cookie impostati da un hook `before` che non lancia <!-- 1:113#1 -->

**Domanda** (03, riga 113: «[VERIFICA: che in 1.7.18 i cookie impostati da un hook `before` che non lancia arrivino nella risposta, e **prima** di quelli dell'endpoint]»). Con una sessione scaduta, la risposta di `/sign-in/email` deve portare prima il cookie di sessione a `Max-Age=0` e poi il cookie nuovo.

**Esito.** Sì: in `better-auth` 1.7.27 i cookie arrivano nella risposta, e prima di quelli dell'endpoint.
1. Ogni hook `before` è un middleware di `better-call`, chiamato con `returnHeaders: true`.
2. `ctx.setCookie` accoda il `Set-Cookie` negli header locali del middleware. Se l'hook non lancia, il middleware li restituisce.
3. Il dispatcher li accoda subito all'accumulatore `ctx.context.responseHeaders`, con `append` per `set-cookie`.
4. L'endpoint gira dopo, e i suoi header si accodano in coda. Poi girano gli hook `after`.
5. La risposta copia i `Set-Cookie` nell'ordine, e Next 16.4.6 li scrive nello stesso ordine con `res.appendHeader`.

Se l'endpoint fallisce con un `APIError` (per esempio password sbagliata), i cookie dell'hook restano nella risposta d'errore.

Avvertenza: `expireCookie` e `deleteSessionCookie` di Better Auth tolgono dall'accumulatore le voci precedenti con lo stesso nome. Se più avanti nella stessa richiesta qualcuno fa scadere di nuovo lo stesso cookie, la voce dell'hook sparisce e resta solo l'ultima a `Max-Age=0`. Succede in due casi: con l'hook `after` di `twoFactor` su `/sign-in/email`, per un utente con TOTP; con `getSession`, quando un endpoint rilegge un cookie la cui sessione non esiste più. Per il browser il risultato non cambia.

Per `/sign-in/email` di un utente senza TOTP l'ordine è: prima i `Max-Age=0` dell'hook (cookie di sessione e dati in cache), poi il cookie nuovo. Non provato a runtime.

Da 1.7.18 l'ordine non cambia. In `dispatch.mjs` l'unione degli header passa da `mergeHeader`, ma per `set-cookie` resta l'accodamento. `better-call` 1.4.6 (#229) conserva ogni cookie dei middleware `use` di un endpoint, che prima venivano copiati con `set`; non riguarda gli hook `before`. In 1.7.28 `dispatch.mjs` e `dist/cookies/*` sono invariati.

**Prove.**
- `better-auth@1.7.27:dist/api/dispatch.mjs`, righe 103-110 (`runBeforeHooks`), 32-36 e 50-56 (`mergeHeader`, `mergeResponseHeaders`), 252-255, 264-268 e 279-281 (endpoint, hook `after`, `toResponse` con l'accumulatore).
- `better-call@1.4.6:dist/context.mjs`, righe 52-56 (`setCookie`: `headers.append("set-cookie", cookie)`); `dist/middleware.mjs`, righe 15-20; `dist/to-response.mjs`, righe 127-131 (un `APIError` usa gli header ricevuti prima di `error.headers`).
- `better-auth@1.7.27:dist/cookies/index.mjs`, righe 204-219 e 237-243: `removeSetCookieEntries` ed `expireCookie`.
- `next@16.4.6:dist/server/send-response.js`, righe 53-56 (node_modules del progetto): `res.appendHeader(name, cookie)` per ogni cookie.
- `better-auth@1.7.18:dist/api/dispatch.mjs`, righe 30-36: `append` per `set-cookie` già in 1.7.18.

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`src/api/dispatch.ts`, righe 88-93, 193-216, 286-289, 419-451, 462 e 486-490) e su `better-call` 1.4.6. Su `/sign-in/email` nessun codice dell'endpoint toglie voci di `session_token`: `setSessionCookie` usa `setSignedCookie`, `expireCookie` riguarda solo `dont_remember`, e lo store di `session_data` emette `Max-Age=0` solo per i pezzi presenti nella richiesta. La verifica aggiunge due precisazioni:
- (a) quando `getSession` rilegge il cookie di una sessione già revocata, chiama `deleteSessionCookie(ctx)` senza `skipDontRememberMe`, e fa scadere anche `dont_remember`. Succede sugli endpoint di login che rileggono la sessione dopo la revoca dell'hook. Su `/passkey/generate-authenticate-options`, che usa `getSessionFromCtx`, il browser perde `dont_remember` prima di `verify-authentication`: utile per i test di ACC-007. Su `/two-factor/verify-*` il valore letto prima viene riscritto da `setSessionCookie`;
- (b) solo se si attivasse `session.cookieCache`, che 03 non fa, una rilettura non autorevole troverebbe la sessione revocata nella copia di `session_data`. La frase della riga 113 «la rilettura del cookie dentro l'endpoint non la trova» vale quindi senza cache.

**Per la specifica.** Nota da aggiungere alla riga 113, dove il segno diventa «[VERIFICA] risolto»:

> Esito del [VERIFICA] su better-auth 1.7.27 con better-call 1.4.6; stesso comportamento in 1.7.18 con better-call 1.4.5. Un hook `before` che chiama `ctx.setCookie` e non lancia scrive nei propri header locali. `runBeforeHooks` lo chiama con `returnHeaders: true` e accoda i suoi `Set-Cookie` all'accumulatore della richiesta (`dist/api/dispatch.mjs`, righe 103-110). L'endpoint gira solo dopo, e i suoi `Set-Cookie` si accodano dopo; seguono quelli degli hook `after`. La risposta li porta nell'ordine, e Next 16.4.6 li scrive nello stesso ordine. Su `/sign-in/email` arrivano quindi prima i `Max-Age=0` dell'hook e poi il cookie nuovo. Se l'endpoint fallisce con un `APIError`, i `Max-Age=0` restano nella risposta d'errore. Avvertenza: `expireCookie` e `deleteSessionCookie` di Better Auth, se chiamate più avanti nella stessa richiesta, tolgono le voci precedenti con lo stesso nome e ne aggiungono una nuova a `Max-Age=0`. Succede con l'hook `after` di `twoFactor` per un utente con TOTP, e con `getSession` quando un endpoint rilegge un cookie la cui sessione non esiste più. Il risultato per il browser non cambia.

**Resta da fare nel compito.**
- Il test su `POST /sign-in/email` con sessione scaduta, che legge l'ordine con `getSetCookie()`, lo conferma a runtime.
- Nei test di «ricordami» con passkey, tenere conto della precisazione (a): `/passkey/generate-authenticate-options` con il cookie di una sessione revocata fa scadere anche `dont_remember`.
- Ricontrollare `dist/api/dispatch.mjs` sulla versione installata.
- Per un hook `before` che invece lancia, vedi Altre scoperte, n. 13.

### 16. `/passkey/delete-passkey`: il campo `id` <!-- 1:113#2 -->

**Domanda** (03, riga 113: «l'id della passkey è il campo `id` del corpo di `/passkey/delete-passkey`, chiave primaria della riga di `passkey`: verificato in 1.7.18, [VERIFICA] risolto»). Vale ancora nella versione installata? `sessionPolicy` lo usa per scrivere `passkey_removed` con l'id e per riconoscere l'unica passkey (`LAST_FACTOR`).

**Esito.** Sì, in `@better-auth/passkey` 1.7.27, invariato rispetto a 1.7.18; la 1.7.28 è invariata.
- Il corpo è `z.object({ id: z.string() })`.
- `requireResourceOwnership({ model: 'passkey', idParam: 'id', idSource: 'body', … })` legge `ctx.body.id` e cerca la riga con `field: 'id'`.
- Il gestore cancella con `where: [{ field: 'id', value: ctx.body.id }]` e risponde `{ status: true }`.
- La documentazione dice «providing the passkey ID», con `id: string`.

Quindi `id` è la chiave primaria della riga di `passkey`, non il `credentialID`.

Gli hook `before` dei plugin girano prima della validazione del corpo e prima dei middleware dell'endpoint. Nel `before` di `sessionPolicy`, quindi, `ctx.body.id` non è ancora validato e nessuno ha ancora controllato a chi appartiene la passkey. Quando gira l'`after` di una cancellazione riuscita, la riga non esiste più (deduzione): se servono altri dati della passkey, per esempio il nome, vanno letti nel `before`.

**Prove.**
- `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 660 (schema del corpo), 679-685 (middleware) e 701-707 (cancellazione per `id`).
- `better-auth@1.7.27:dist/api/middlewares/authorization.mjs`, righe 20-37: `requireResourceOwnership`.
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/passkey.mdx, righe 297-305: «You can delete a passkey by calling `passkey.delete` and providing the passkey ID.»
- `better-auth@1.7.27:dist/api/dispatch.mjs`, righe 231 e 255; `better-call@1.4.6:dist/context.mjs`, righe 11 (validazione) e 85 (middleware `use`).
- `@better-auth/passkey@1.7.18:dist/index.mjs`, righe 649, 668-670 e 694: stessi schema, middleware e cancellazione.

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`packages/passkey/src/routes.ts`, righe 1136-1140, 1157-1171 e 1199-1205). `authorization.ts` è identico fra `v1.7.18` e `v1.7.27`. `requireResourceOwnership` risponde 404 `PASSKEY_NOT_FOUND` se la riga non c'è, e 401 senza codice se la passkey è di un altro utente, perché `forbiddenError` non è configurato. Dettaglio in più: un `id` stringa vuota passa zod, ma `requireResourceOwnership` risponde 400 «Missing required parameter: id». La verifica conferma anche l'ordine degli hook: prima quello alla radice, poi quelli dei plugin in ordine di registrazione.

**Per la specifica.** Nota da aggiungere alla riga 113:

> Ricontrollato in `@better-auth/passkey` 1.7.27 (invariato rispetto a 1.7.18): il corpo di `/passkey/delete-passkey` è `{ id: string }`, chiave primaria della riga di `passkey`. `requireResourceOwnership` cerca la riga per `id` e il gestore la cancella per `id`. L'hook `before` di `sessionPolicy` gira prima della validazione del corpo e prima del controllo di proprietà. Dopo i controlli sul tipo e sull'età della sessione, valuta `LAST_FACTOR` solo se `id` è una stringa fra gli id delle passkey dell'utente. In ogni altro caso lascia rispondere l'endpoint: 400 per il corpo, 404 `PASSKEY_NOT_FOUND`, 401 se la passkey è di un altro utente. L'`hooks.after` scrive `passkey_removed` con `ctx.body.id`; a quel punto la riga è già cancellata.

**Resta da fare nel compito.**
- Nel piano, scrivere come l'hook `before` tratta un `id` assente, non stringa o di un altro utente.
- Ricontrollare sulla versione installata (la 1.7.28 è invariata).

### 17. `/passkey/verify-registration`: il campo `createSession` <!-- 1:113#3 -->

**Domanda** (03, riga 113: «rifiuta il campo `createSession` in `/passkey/verify-registration` (una sessione nata lì sfuggirebbe alle regole di `kind`) [VERIFICA: nome del campo nella versione installata]»). Come si chiama il campo del corpo che chiede di creare una sessione alla registrazione? 03 presume `createSession`, e l'hook `before` di `sessionPolicy` lo deve rifiutare.

**Esito.** Si chiama `createSession` (booleano facoltativo), come presume 03. Invariato da 1.7.18 a 1.7.28.
- Lo schema del corpo è `z.object({ response: z.any(), name: z.string().trim().optional(), createSession: z.boolean().optional() })`.
- Il server lo rispetta qualunque sia `registration.requireSession`. Con `createSession: true` legge l'utente, crea in una transazione la passkey e una nuova sessione (`createSession(targetUserId, undefined, undefined, undefined, { deferSecondaryStorageWrites: true })`), chiama `setSessionCookie` e risponde con `session` e `user`.
- Con `requireSession` predefinito (`true`, con `sensitiveSessionMiddleware` e `freshSessionMiddleware`) la richiesta ha già una sessione: il nuovo cookie la sostituisce con una sessione nata fuori dalle regole di `kind`.
- Il client ufficiale manda il campo solo con `addPasskey({ createSession: true })`. Nessuna opzione del plugin lo disattiva: `PasskeyRegistrationOptions` ha solo `requireSession`, `resolveUser`, `afterVerification` ed `extensions`.
- Un `hooks.before` vede `createSession` nel corpo non ancora validato. Se l'hook rifiuta, la sfida resta intatta, perché `consumeVerificationValue` gira dentro l'endpoint.

**Prove.**
- `@better-auth/passkey@1.7.27:dist/index.mjs`, righe 390-394 (schema; `createSession` alla riga 393), 410 (middleware), 430 (`consumeVerificationValue`), 476, 495 e 503-505.
- https://github.com/better-auth/better-auth/blob/v1.7.27/packages/passkey/src/routes.ts, righe 599-604 e 628-630.
- `@better-auth/passkey@1.7.27:dist/client.mjs`, righe 96-100: `...opts?.createSession && { createSession: true }`.
- `@better-auth/passkey@1.7.27:dist/index-CqEydzGr.d.mts`, righe 77-115: `PasskeyRegistrationOptions`.
- https://github.com/better-auth/better-auth/blob/v1.7.27/docs/content/docs/plugins/passkey.mdx, righe 128 e 161-165: «When `createSession` is `true`, successful verification sets the session cookie and returns the `session` and `user` with the registered passkey.»
- `@better-auth/passkey@1.7.18:dist/index.mjs`, riga 384: stesso campo.

**Verifica indipendente.** Confermato sul sorgente al tag `v1.7.27` (`packages/passkey/src/routes.ts`, righe 590-605, 622, 628-630, 682, 797-806 e 829-852; `client.ts`, righe 222-226; `types.ts`, senza nessuna opzione `createSession`). Il diff del sorgente fra `v1.7.18` e `v1.7.27` non tocca questa logica. Il verificatore nota che rifiutare la sola presenza della chiave è più severo del necessario (basterebbe `true`), ma non dà falsi positivi con il client ufficiale, che non manda mai `createSession: false`.

**Per la specifica.** Nota da aggiungere alla riga 113, dove il segno diventa «[VERIFICA] risolto»:

> [VERIFICA] risolto in `@better-auth/passkey` 1.7.27 (uguale a 1.7.18; la 1.7.28 è identica): il campo è `createSession` (`z.boolean().optional()`, dist/index.mjs r. 393). Con `createSession: true` il plugin crea una nuova sessione e ne emette il cookie anche quando la richiesta ha già una sessione (`registration.requireSession` predefinito `true`). Il client ufficiale lo manda solo con `addPasskey({ createSession: true })`, e nessuna opzione del plugin lo disattiva. L'hook `before` di `sessionPolicy` rifiuta la richiesta quando il corpo contiene la chiave `createSession`, con qualunque valore (nel `before` il corpo non è ancora validato). Il rifiuto avviene prima che l'endpoint consumi la sfida.

**Resta da fare nel compito.**
- Nel piano, fissare codice e messaggio del rifiuto, che 03 non dice (per esempio 400), e se basta la presenza della chiave.
- Ricontrollare sulla versione installata.

### 18. `pending_since` e l'inserimento in `twoFactor` con l'adattatore Drizzle <!-- 1:153#1 -->

**Domanda** (03, riga 153: «[VERIFICA: che l'adattatore Drizzle di 1.7.18 inserisca righe di `twoFactor` lasciando la colonna al valore predefinito]»). Quando l'adattatore Drizzle di Better Auth inserisce una riga in `twoFactor` (`/two-factor/enable`), lascia al valore predefinito la colonna del progetto `pending_since` (NOT NULL DEFAULT `now()`), che Better Auth non conosce? L'adattatore non deve passarle `null` o `undefined`.

**Esito.** Sì, a una condizione: il default va dichiarato anche nello schema Drizzle. La catena, letta in 1.7.27 (logica identica in 1.7.18):
1. `/two-factor/enable` chiama `adapter.create` con `{ secret, backupCodes, verified, userId }`. Se esiste già una riga non verificata, chiama invece `adapter.update` con `{ secret, backupCodes, verified }`.
2. `transformInput` di `@better-auth/core` scorre solo i campi dello schema di Better Auth del modello, e aggiunge una chiave solo se il valore non è `undefined`. `pending_since` non arriva mai all'adattatore, né come `null` né come `undefined`.
3. L'adattatore è il pacchetto `@better-auth/drizzle-adapter` 1.7.27, che `better-auth/adapters/drizzle` riesporta. Esegue `db.insert(table).values(values)` con `.returning()`. `checkMissingFields` controlla solo che le chiavi passate esistano nella tabella Drizzle: colonne in più sono ammesse.
4. `drizzle-orm` 0.45.4 mette `default` nella lista VALUES per ogni colonna della tabella assente dai valori, salvo quelle con `$defaultFn` o con `$onUpdate` senza default. Con `timestamp(...).notNull().defaultNow()` l'INSERT contiene `DEFAULT` e PostgreSQL applica `now()`.
5. Un UPDATE di Drizzle scrive solo le chiavi passate più le colonne con `$onUpdate`. Una seconda `enable` su una riga non verificata mette `secret` nel SET e fa scattare `BEFORE UPDATE OF secret`, come vuole 03. Non lo fanno `verified: true` (`verify-totp`) né `backupCodes` (`generate-backup-codes`, `verify-backup-code`).

La condizione: Better Auth controlla lo schema a ogni richiesta (`advanced.database.validateSchema`, attivo salvo `false`). Per ogni colonna della tabella Drizzle che non scrive, richiede `nullable` o `hasDefault`, letti dalla colonna Drizzle. Altrimenti dà `SchemaMismatchError` («unexpected-required-column») su ogni richiesta. Il default deve quindi stare anche nello schema Drizzle (`.defaultNow()`), non solo nella migrazione SQL.

Altri fatti:
- dalla documentazione di PostgreSQL (deduzione): anche un NULL esplicito verrebbe sostituito dal trigger `BEFORE INSERT`, perché un trigger BEFORE modifica la riga che viene inserita;
- `src/server/db/auth-adapter.ts` non esiste ancora, né su questo ramo né su `main`: nasce in ACC-T01. L'opzione `camelCase` richiesta da 03 esiste in `DrizzleAdapterConfig` 1.7.27;
- da 1.7.18 a 1.7.27 il dist dell'adattatore cambia solo nel nome di un modulo interno; `transformInput` e il confronto dello schema di core sono identici;
- in 1.7.28 (#12905) il registro del controllo dello schema è condiviso fra copie diverse di `@better-auth/core`: prima, con due copie installate, il controllo Drizzle poteva saltare; da 1.7.28 scatta sempre (Altre scoperte, n. 1 e 2).

**Prove.**
- `better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 205-224: `create` o `update` con `totpData`.
- `@better-auth/core@1.7.27:dist/db/adapter/factory.mjs`, righe 111-115 e 142: `transformInput`.
- `@better-auth/drizzle-adapter@1.7.27:dist/index.mjs`, righe 310-315 e 67 (`create`, `.returning()`), 252-264 (`checkMissingFields`) e 581-582 (`registerSchemaCheck`); `dist/schema-check-aPVbIdxK.mjs`, righe 124-125 (`nullable: !column.notNull`, `hasDefault`).
- `@better-auth/core@1.7.27:dist/db/schema-diff.mjs`, righe 24-26 e 48: «A column Better Auth does not write must accept an insert that omits it, so it is nullable or carries a default» e `unexpected-required-column`.
- `drizzle-orm@0.45.4:pg-core/dialect.js`, righe 375-388 (`buildInsertQuery`: ``valueList.push(sql`default`)``) e 100-104 (`buildUpdateSet`); `pg-core/columns/date.common.js`, righe 6-7 (`defaultNow()` è ``default(sql`now()`)``). Dai node_modules del progetto.
- `better-auth@1.7.27:dist/adapters/drizzle-adapter/index.mjs` (`export * from "@better-auth/drizzle-adapter"`) e `package.json` (dipendenza `"@better-auth/drizzle-adapter": "1.7.27"`).
- https://www.postgresql.org/docs/current/plpgsql-trigger.html: «Returning a row value different from the original value of NEW alters the row that will be inserted or updated.»
- `git ls-tree --name-only origin/main src/server/db/`: nessun `auth-adapter.ts`.

**Verifica indipendente.** Confermato, seguendo la catena sul sorgente al tag `v1.7.27` (`src/plugins/two-factor/index.ts`, righe 382-398; `packages/core/src/db/adapter/factory.ts`, righe 197-305; `packages/drizzle-adapter/src/drizzle-adapter.ts`, righe 153-159, 706-729, 793-804 e 1229-1255) e su `drizzle-orm` 0.45.4 del progetto. Il controllo dello schema si chiama a ogni endpoint, e l'errore resta in memoria e si rilancia a ogni chiamata. Da https://www.postgresql.org/docs/current/sql-createtrigger.html: i trigger BEFORE scattano prima dei controlli dei vincoli, e `UPDATE OF` scatta quando la colonna è nel SET, anche con lo stesso valore. Note del verificatore sul testo proposto:
- evitare `$onUpdate` è necessario: aggiungerebbe la colonna a ogni UPDATE di Better Auth;
- evitare `$defaultFn` è solo consigliato: imposta comunque `hasDefault`, e il trigger sovrascriverebbe il valore;
- `.defaultNow()` dà `hasDefault` vero.

**Per la specifica.** Nota da aggiungere alla riga 153, dove il segno diventa «[VERIFICA] risolto»:

> [VERIFICA] risolto in better-auth 1.7.27, con l'adattatore `@better-auth/drizzle-adapter` 1.7.27 e drizzle-orm 0.45.4; logica identica in 1.7.18. Better Auth costruisce i dati d'inserimento solo con i campi del proprio schema, e Drizzle mette `DEFAULT` per le colonne assenti, quindi `pending_since` prende `now()` dal database. La `enable` ripetuta su una riga non verificata aggiorna `secret` e fa scattare `UPDATE OF secret`; gli altri aggiornamenti di Better Auth non toccano `secret`. Condizioni da rispettare: dichiarare la colonna nello schema Drizzle con `.notNull().defaultNow()`, senza `$defaultFn` né `$onUpdate`; non mettere il default solo nella migrazione: il controllo dello schema di Better Auth (`advanced.database.validateSchema`, attivo per impostazione, effettivo sempre dal 1.7.28) rifiuta ogni richiesta con `SchemaMismatchError` se la tabella Drizzle ha una colonna NOT NULL senza default che Better Auth non scrive.

**Resta da fare nel compito.**
- Nel piano, fissare la dichiarazione di `pending_since` nello schema Drizzle.
- Poi, nella gabbia, un test d'integrazione:
  1. `/two-factor/enable` inserisce la riga con `pending_since` valorizzato e senza `SchemaMismatchError`;
  2. una seconda `enable` sulla riga non verificata aggiorna `pending_since`;
  3. `verify-totp` lo lascia invariato.
- Ricontrollare sulla versione installata (oggi 1.7.28).

## Altre scoperte

Sono scoperte delle ricerche che vanno oltre le domande dei punti e toccano ACC-T03. Quelle già dentro un punto non si ripetono: jolly di `allowedHosts` (punto 1), token di `verify-totp` con una sessione (punti 2 e 3), colonne del blocco e controllo dello schema (punti 6 e 18), corpo non validato negli hook `before` (punti 7, 16 e 17), token di `/reset-password` (punto 7), `trustDevice` (punto 10), nome di `createSession` (punto 17). Restano fuori quelle che riguardano solo ACC-T01, ACC-T04, ACC-T06 o ADM-T01. Per ogni scoperta si dice se la verifica indipendente l'ha ricontrollata.

1. **È uscita la 1.7.28.**
   - Il tag `v1.7.28` è del 24/11/2026, 15:09:40 UTC. Su npm `latest` è 1.7.28 per `better-auth` (15:16:40 UTC), `@better-auth/core` (15:15:39), `@better-auth/passkey` (15:13:43) e `@better-auth/drizzle-adapter`. L'«ultima 1.7.x» che installerà il piano di ACC-T01 è quindi la 1.7.28, non la 1.7.27.
   - Sui file dei punti cambiano solo: `generate-backup-codes`, che rilegge la sessione dal database (PR #12907, punto 5); il registro del controllo dello schema di `@better-auth/core`, che diventa globale (PR #12905, punto 18).
   - Altri cambiamenti: `/revoke-session` risponde `{ status: false }` se la sessione sopravvive, e `deleteUser` riporta l'esito reale (PR #12858) ed è in una transazione; `deleteWithHooks` e `deleteManyWithHooks` non ignorano più un errore della lettura iniziale (in 1.7.27, con una lettura fallita, `deleteWithHooks` non cancellava nulla e non eseguiva hook, mentre `deleteManyWithHooks` cancellava le righe senza nessun hook: acc-t04.md, punto 19); `runWithTransaction` di core rilancia a fine coda il primo errore di un hook dopo il commit senza `onError` (PR #12806); `findSession` e `findSessions` cambiano con `secondaryStorage`.
   - Restano invariati, fra gli altri: `verify-two-factor`, `index`, `totp` e `otp` del plugin `twoFactor`; `dispatch.mjs`, `cookies/*`, `sign-in`, `sign-up`, `password`, `haveibeenpwned`, `context/helpers`, `create-context`; le funzioni di `verification` dell'adattatore interno; l'adattatore Drizzle (cambia solo `relations-v2`); `@better-auth/passkey`, dove cambia solo il modulo della versione.
   - `better-auth` 1.7.28 fissa `@better-auth/core` 1.7.28 e `better-call` 1.4.6; `@better-auth/passkey` 1.7.28 ha peer `^1.7.28`.
   - Prove: https://github.com/better-auth/better-auth/releases/tag/v1.7.28; https://github.com/better-auth/better-auth/compare/v1.7.27...v1.7.28 (commit a879d3d #12905, d079059 #12907, 7e229f0 #12858, 47a77c0 #12806); dist-tag `latest` del registro npm; confronto dei tarball 1.7.27 e 1.7.28.
   - Verifica indipendente: confermata, con gli orari esatti di pubblicazione.

2. **`@better-auth/passkey` alla stessa versione esatta di `better-auth`.**
   - ACC-T03 configura il plugin `passkey`, dal pacchetto `@better-auth/passkey`. Le sue peerDependencies in 1.7.27 sono `better-auth ^1.7.27`, `@better-auth/core ^1.7.27` e `better-call ~1.4.5` (in 1.7.28 `^1.7.28`). Quindi pnpm non segnala una passkey di versione diversa da `better-auth`: conviene fissarla alla stessa versione esatta.
   - Il deposito del contesto dell'endpoint è condiviso fra copie diverse di `@better-auth/core` tramite `globalThis[Symbol.for('better-auth:global')]` (`@better-auth/core@1.7.27:dist/context/global.mjs`, riga 2). La regola di 00 (riga 15: `@better-auth/core` «con la stessa versione esatta di `better-auth`, aggiornati insieme») resta giusta per i tipi e per avere una sola copia. Fino alla 1.7.27, due copie di core facevano saltare in silenzio il controllo dello schema di Drizzle (PR #12905).
   - Verifica indipendente: le peerDependencies sono confermate (verifica del punto 8); la condivisione del contesto fra copie di core l'ha confermata la verifica di ACC-T01 (acc-t01.md, «Altre scoperte», n. 5).

3. **`rpID` va dichiarato anche in sviluppo; il motivo è incerto.**
   - La ricerca dice: con il `baseURL` dinamico (riga 94) il plugin passa a `getRpID` un URL `undefined` (`@better-auth/passkey@1.7.27:dist/index.mjs`, righe 250, 360, 438 e 565), e `getRpID` restituisce `options.rpID || "localhost"` (righe 17-19). Senza `rpID`, l'RP ID sarebbe `localhost` anche in produzione.
   - La verifica indipendente smentisce il meccanismo. Per le richieste HTTP l'handler chiama a ogni richiesta `resolveRequestContext`, che riscrive `options.baseURL` con l'origine risolta (`packages/better-auth/src/auth/base.ts`, righe 44-51; `src/context/helpers.ts`, righe 235-238; `better-auth@1.7.27:dist/context/helpers.mjs`, righe 124-126). Le chiamate dirette `auth.api.*` passano da `resolveDynamicContext` (`src/api/to-auth-endpoints.ts`, righe 34-63 e 96-98). Quindi alla riga 250 del plugin `typeof ctx.context.options.baseURL === 'string'` è vero, e `getRpID` restituisce l'host della richiesta. Senza `rpID` l'RP ID sarebbe `app.{{DOMINIO}}` o `admin.{{DOMINIO}}`; in sviluppo `app.localhost` o `admin.localhost`. Lo dice anche il commento del plugin in `getServerOrigins`: «Core rewrites `options.baseURL` per request».
   - Le due letture concordano sulla conclusione: `rpID` va dichiarato in produzione (03 lo fa, riga 99) e anche in sviluppo. Con la lettura della verifica, senza `rpID` ogni host avrebbe un RP ID suo: una passkey registrata su `app` non varrebbe su `admin`, e viceversa; e `wildcardHostCoversRpID` restituirebbe sempre `false`.
   - Esito incerto sul meccanismo: non c'è una terza verifica. Resta da provare in ACC-T03, nella gabbia, quale RP ID nasce senza `rpID`. Resta da provare anche se `localhost` va bene come `rpID` per `app.localhost` e `admin.localhost` (riga 99: «se `localhost` non è accettato come `rpID` per quei due host, in sviluppo si usa un `rpID` di prova verificato in ACC-T03»). Secondo la verifica, il browser accetta sempre gli RP ID per host, ma non sono condivisi fra `app` e `admin`.

4. **Origine e host nella verifica della passkey (deduzione, rischio basso).**
   - `origin` elenca entrambe le origini: la verifica accetterebbe su `admin` una risposta con `clientDataJSON.origin` di `app`, e viceversa. Di fatto il legame con l'host lo danno la sfida e il cookie `better-auth-passkey` dell'host.
   - La verifica precisa: il prefisso `__Host-` di quel cookie c'è solo grazie alla configurazione del progetto (riga 107, `advanced.cookies`). Di suo Better Auth usa `__Secure-` (`packages/better-auth/src/cookies/cookie-utils.ts`, riga 34).
   - Per un controllo in più, un `hooks.before` su `/passkey/verify-*` può confrontare l'origine del `clientDataJSON` con l'host della richiesta.
   - Verifica indipendente: confermata, con la precisazione sul prefisso.

5. **`credentialID` non è unico.**
   - Nello schema del plugin `credentialID` è `{ type: "string", required: true, index: true }`, non unico (`@better-auth/passkey@1.7.27:dist/index.mjs`, righe 782-786). La registrazione inserisce la riga senza cercare un `credentialID` già presente (righe 452-493). Le uniche letture di `credentialID` sono alle righe 259, 367, 559 e 572.
   - WebAuthn Level 3, §7.1 (https://www.w3.org/TR/webauthn-3/): «Verify that the credentialId is not yet registered for any user. If the credentialId is already known then the Relying Party SHOULD fail this registration ceremony.»
   - Deduzione: con `attestationType: "none"` un autenticatore software può registrare un `credentialID` scelto da lui. Con due righe uguali, il `findOne` del plugin e la query dell'hook potrebbero prendere righe diverse, e `passkeyId` potrebbe indicare la passkey di un altro utente. Un doppione basterebbe anche a far fallire il login con passkey della vittima.
   - Proposta per il piano di ACC-T03 (migrazioni di joo): un indice unico su `passkey.credentialID` nella migrazione delle tabelle passkey; nell'hook, la selezione per `credentialID = ctx.body.response.id` e `userId` della nuova sessione (punto 13).
   - Dedotto, da provare: con l'indice unico un doppione fa fallire l'inserimento, e il catch del plugin (righe 516-520) risponde 500 `FAILED_TO_VERIFY_REGISTRATION`.
   - Verifica indipendente: confermata (schema, letture, catch della registrazione e frase del W3C).

6. **Altre frasi senza versione della riga 112 e `freshAge: 0`, ancora valide in 1.7.27.**
   - (b): il plugin chiama `setSessionCookie(ctx, { session: s, user })` senza terzo argomento (`@better-auth/passkey@1.7.27:dist/index.mjs`, riga 598). In quel caso `setSessionCookie` legge il cookie `dontRememberToken` (`better-auth@1.7.27:dist/cookies/index.mjs`, righe 169-182).
   - (c): la risposta è `ctx.json({ session: s, user })` (righe 602-605), con `user` grezzo preso da `findUserById` (riga 596; `better-auth@1.7.27:dist/db/internal-adapter.mjs`, righe 633-641, senza `parseUserOutput`). Un `hooks.after` può ancora sostituire la risposta (`dispatch.mjs`, riga 266).
   - Riga 103: `session.freshAge: 0` disattiva ancora il controllo di freschezza (`better-auth@1.7.27:dist/context/create-context.mjs`, riga 149; `dist/api/routes/session.mjs`, riga 340).
   - Verifica indipendente: confermata (`findUserById` restituisce l'utente grezzo; `freshAge: 0` resta valido perché `create-context` controlla `=== undefined`).

7. **Amministratori senza password e attivazione del TOTP.**
   - `admin:grant` crea l'utente «senza password» (07, riga 42). Senza `allowPasswordless`:
     - il corpo di `/two-factor/enable` e `/two-factor/disable` richiede `password` (`better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 75-84);
     - `validatePassword` restituisce `false` senza account `credential` (`dist/utils/password.mjs`, righe 47-51), quindi 400 `INVALID_PASSWORD`;
     - `generate-backup-codes` e `get-totp-uri` usano `checkPassword`, che nello stesso caso lancia 400 `INVALID_PASSWORD` (righe 57-64).
   - 03 prevede che un amministratore attivi il TOTP da una sessione `passkey` (riga 95, variante amministratore dell'aggiunta; test della riga 188). La documentazione al tag `v1.7.27` (`docs/content/docs/plugins/2fa.mdx`, riga 95) dice: «Users who signed up via OAuth, passkeys, magic links, or anonymous auth cannot enable 2FA unless you set `allowPasswordless: true`».
   - Nel piano di ACC-T03 va deciso fra due strade:
     - `twoFactor({ accountLockout: { enabled: false }, allowPasswordless: true })`: la password resta obbligatoria per chi ha un account `credential` (`dist/plugins/two-factor/types.d.mts`, righe 38-44; `dist/utils/password.mjs`, righe 72-76);
     - l'obbligo, per l'amministratore, di impostare prima una password.
   - Sfumature dalla verifica:
     - anche con `allowPasswordless`, `shouldRequirePassword` resta vero se l'account `credential` ha una password (`src/utils/password.ts`, righe 112-125: `return Boolean(credentialAccount?.password)`). Vale anche per l'hash casuale e inutilizzabile scritto da `admin:reset-2fa` (riga 79): quell'amministratore deve prima reimpostare la password con ACC-013;
     - per `generate-backup-codes` conta `backupCodeOptions.allowPasswordless ?? allowPasswordless` (punto 5).
   - Collegata, ma da decidere nei piani di ACC-T04 e ADM-T01: se l'utente non ha un account `credential`, il recupero della password lo crea (`resetCredentialPassword`, `dist/utils/password.mjs`, righe 35-43, uguale in 1.7.18), e `/request-password-reset` manda il link a ogni utente esistente. Un amministratore senza password può quindi darsene una con il recupero su `app`. Questa parte non l'ha ricontrollata la verifica di ACC-T03; l'hanno confermata quelle di ACC-T04 (acc-t04.md, «Altre scoperte», n. 7) e di ACC-T06 (acc-t06.md, «Transazioni dell'adattatore Drizzle»).
   - Verifica indipendente: confermata (verifica del punto 3: documentazione, 07 riga 42, test della riga 188).

8. **`passkeyId` dopo `/change-password`.**
   - Su `/change-password` Better Auth non copia nulla (`better-auth@1.7.27:dist/api/routes/update-user.mjs`, riga 177), e l'hook copia solo `kind`, `authenticatedAt` e `rememberMe`. Una sessione `passkey` di un amministratore della piattaforma su `app` rinasce quindi con `passkeyId` NULL. La variante amministratore di ACC-008 («un `passkeyId` nullo non vale», riga 47; 07, riga 57) la rifiuta fino al login successivo.
   - Su `admin` `/change-password` risponde 404 (riga 95): l'effetto riguarda l'aggiunta di fattori su `app`, fino al login successivo.
   - Nelle rotazioni vere, invece, `createSession` copia tutti i campi della sessione passata, `passkeyId` compreso (`dist/db/internal-adapter.mjs`, righe 285 e 296), perché `findSession` filtra solo i campi `returned: false`.
   - Proposta: su `/change-password` copiare anche `passkeyId`, con lo stesso controllo `previous.userId === data.userId`.
   - Verifica indipendente: confermata (verifica del punto 12), e la proposta è giudicata coerente.

9. **Cancellazioni di sessione e registro (OPS-020).**
   - `databaseHooks.session.delete.after` scatta per ogni cancellazione di sessione fatta da Better Auth, non solo per le revoche:
     - la sessione provvisoria cancellata dall'hook `after` di `twoFactor` su `/sign-in/email`, per un utente con TOTP (`better-auth@1.7.27:dist/plugins/two-factor/index.mjs`, righe 338-339);
     - la rotazione alla prima attivazione del TOTP (`totp/index.mjs`, righe 175-180);
     - `/change-password` con `revokeOtherSessions` (`deleteUserSessions`);
     - `get-session` che cancella una sessione scaduta (`dist/api/routes/session.mjs`, riga 163);
     - `/sign-out` (`sign-out.mjs`, riga 50).
   - Per la sessione provvisoria scatta anche `session.create.after`. Se l'hook scrive sempre, un login password più TOTP lascia `session_created`, `session_revoked`, `session_created`. Era così anche in 1.7.18.
   - Due possibilità: i test di OPS-020 di ACC-T03 (e quello «esattamente una riga» di ACC-T04) ne tengono conto; oppure l'hook distingue il percorso con `context?.path`.
   - Verifica indipendente: confermata dalla verifica di ACC-T04 (acc-t04.md, punto 19 e «Altre scoperte», n. 9).

10. **`tryGetCurrentAuthEndpointContext()` fuori da un endpoint restituisce `undefined`.**
    - In `@better-auth/core/context`, 1.7.18 e 1.7.27, l'export ha proprio questo nome, ma fuori da un endpoint restituisce `undefined`, non `null` (`dist/context/endpoint-context.mjs`, righe 21-27: «Returns the current auth endpoint context, or `undefined` when called outside of `runWithEndpointContext`»; `dist/context/global.mjs`, righe 32-34; tipo dichiarato `AuthEndpointContext | undefined`). Gli hook del database ricevono quel valore come secondo argomento, anche se il tipo dichiara `GenericEndpointContext | null`.
    - Le righe 111 e 128 di 03 scrivono «restituisce `null`»: la frase va corretta in «restituisce `undefined`». Nel codice basta `?.` o un controllo con `== null`. Il segno sul nome a quelle righe è di ACC-T01; in ACC-T03 conta per `pwnedCheck` (punto 9) e per gli hook che leggono la sessione precedente (punto 11).
    - Verifica indipendente: la verifica del punto 9 giudica corretto il testo proposto, che lo dice; le righe di core le ha ricontrollate la verifica di ACC-T01 (acc-t01.md, punto 6).

11. **`isAPIError` negli hook `after`.**
    - Dalla 1.7.24 (PR #12503: «Fixed plugin hook and endpoint errors turning into generic 500 responses when an app installs more than one copy of `better-call`») Better Auth usa `isAPIError`. Gli hook `after` di `pwnedCheck` e `sessionPolicy` devono riconoscere un errore in `ctx.context.returned`: conviene `isAPIError` invece di `instanceof APIError`.
    - `isAPIError` riconosce entrambe le classi oppure `error?.name === "APIError"` (`@better-auth/core@1.7.27:dist/utils/is-api-error.mjs`, righe 4-5). Si importa da `@better-auth/core/utils/is-api-error` o da `better-auth/api`: è la stessa funzione, perché `better-auth@1.7.27:dist/utils/is-api-error.mjs` la riesporta da core.
    - Verifica indipendente: confermata. Il controllo è identico già in 1.7.18: la correzione di 1.7.24 ha portato i plugin a usarlo, non l'ha cambiato.

12. **Righe di `verification` scadute.**
    - `findVerificationValue` restituisce la riga trovata anche se scaduta, alla prima ricerca (`better-auth@1.7.27:dist/db/internal-adapter.mjs`, righe 804-820; lo prova il test del commit d34e6b1, PR #12626: «returns an expired verification value to only the first of sequential lookups»). Dalla 1.7.24 (PR #12593) la pulizia generale gira al massimo una volta al minuto per processo.
    - Ogni lettura del progetto fatta con `findVerificationValue` deve controllare `expiresAt` da sé. In ACC-T03: la riga `reset-password:<token>` di `pwnedCheck` (punto 7) e, se si leggono così, le righe `factor-enroll:` di `sessionPolicy` (test dei 15 minuti, riga 188). Lo fa anche Better Auth: dalla 1.7.26 `verifyTwoFactor` controlla la scadenza della riga provvisoria.
    - L'esito per l'utente non cambia, perché gli endpoint di Better Auth rifiutano comunque la riga scaduta.
    - Verifica indipendente: confermata (verifiche dei punti 7 e 9).

13. **`better-call` 1.4.6 e l'hook `before` che lancia.**
    - `better-auth` 1.7.27 dipende esattamente da `better-call` 1.4.6; la 1.7.18 dipendeva da 1.4.5. La 1.4.6 porta due correzioni: #229 conserva ogni `Set-Cookie` dei middleware `use` di un endpoint (`dist/context.mjs`, riga 95, `copyHeaders`; prima `set` lasciava solo l'ultimo); #230 accetta richieste senza corpo e senza `Content-Type`.
    - Non cambia il caso di un hook `before` che lancia: il router risponde con `toResponse(error)`, che usa solo `error.headers` (`better-call@1.4.6:dist/router.mjs`, righe 84-93; `dist/to-response.mjs`, righe 127-131). La scelta della riga 113 regge quindi anche su 1.7.27: header di scadenza dei cookie passati come terzo argomento di `APIError`, niente `ctx.setCookie` prima del `throw`. La usa il test di ACC-T03 su `revoke-session` con una sessione scaduta (401 `SESSION_EXPIRED` con `Max-Age=0`).
    - Verifica indipendente: confermata (verifica del punto 15).

14. **Sessioni nei test: gli helper di `testUtils` falliscono.**
    - In `better-auth` 1.7.27 `createSession` del plugin `testUtils` chiama `ctx.internalAdapter.createSession(opts.userId, false, campi, true)` fuori da ogni endpoint (`dist/plugins/test-utils/auth-helpers.mjs`, righe 4-7). Con l'hook `session.create.before` che lancia quando manca il contesto (riga 111), falliscono `ctx.test.login()`, `getAuthHeaders()` e `getCookies()`.
    - Nei test di ACC-T03 le sessioni vanno create in uno di questi modi: con gli endpoint veri; con un INSERT diretto, come 03 fa già per `fromInvite`; dentro `runWithEndpointContext({ path, headers, context }, fn)`, esportata da `@better-auth/core/context`.
    - Verifica indipendente: confermata dalla verifica di ACC-T01 (acc-t01.md, «Altre scoperte», n. 3).

15. **Chiamate dirette `auth.api.*` con il `baseURL` dinamico.**
    - Servono `headers` con `host`, oppure `request`. Altrimenti Better Auth risponde 500 («Dynamic baseURL could not be resolved…») prima di arrivare all'endpoint (`better-auth@1.7.27:dist/api/to-auth-endpoints.mjs`, righe 15-28).
    - Riguarda componenti e azioni server (le pagine di login e di attivazione di ACC-T03) e i test d'integrazione. CLI e worker non chiamano `auth.api.*`; come scrivono nelle tabelle di Better Auth lo decide il piano del loro compito, nel rispetto di R-DATI-3 (vedi acc-t01.md, punto 1).
    - Verifica indipendente: confermata dalla verifica di ACC-T01 (acc-t01.md, punto 1), che ha ricontrollato anche il 500 delle chiamate dirette senza `headers` né `request`. La verifica del punto 1 di questo file conferma che anche le chiamate dirette passano da `resolveDynamicContext` (`src/api/to-auth-endpoints.ts`, righe 96-98).

16. **L'adattatore Drizzle non apre transazioni.**
    - In `@better-auth/drizzle-adapter` 1.7.18 e 1.7.27 l'opzione `transaction` vale `false` per impostazione predefinita (`dist/index.d.mts`, righe 35-41, «@default false»; `dist/index.mjs`, riga 565). Senza transazione, `@better-auth/core` esegue il blocco così com'è (`dist/db/adapter/factory.mjs`, riga 426, `createAsIsTransaction`). Lo conferma il commento di `queueAfterTransactionHook` in 1.7.28 («When the adapter has no real transaction (`transaction: false`)…») e la documentazione email-password al tag `v1.7.27`: «The Drizzle and Prisma adapters use transactions only when you pass `transaction: true`».
    - Con `drizzleAdapter(db, { provider: 'pg', camelCase: true })` di 03, `runWithTransaction` non rende atomici i passi di Better Auth. Per ACC-T03 conta `/change-password` con `revokeOtherSessions` (punto 12: cancellazione, nuova password, nuova sessione e hook). `/passkey/verify-registration` usa `runWithTransaction` solo con `createSession: true`, che il progetto rifiuta (punto 17).
    - La decisione (aggiungere `transaction: true` nella funzione di `src/server/db/auth-adapter.ts`, con la correzione di 00 r. 120 e di 03 r. 93 e 187, che fissano le opzioni dell'adattatore) è del piano di ACC-T01. Il piano di ACC-T03 ne tiene conto per la frase «l'hook gira dentro la transazione» (punto 12).
    - Verifica indipendente: confermata dalla verifica di ACC-T06 (acc-t06.md, «Altre scoperte», «Transazioni dell'adattatore Drizzle»).
