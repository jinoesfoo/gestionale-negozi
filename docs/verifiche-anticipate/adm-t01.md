# Verifiche anticipate di ADM-T01

Questo file raccoglie l'esito anticipato del punto [VERIFICA] di ADM-T01 su come `/passkey/verify-authentication` trova la passkey, più le scoperte collegate che toccano il compito.

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di `docs/due-postazioni.md`).
- **Versioni controllate:** `@better-auth/passkey` 1.7.27 (pacchetto npm e sorgente al tag `v1.7.27`), confrontata con la 1.7.18 della specifica e con la 1.7.28, uscita il 24/11/2026; per due dettagli dell'endpoint, il dist di ogni versione dalla 1.7.14 alla 1.7.28. Poi `better-auth` 1.7.27, `better-call` 1.4.6 e `@simplewebauthn/server` 13.3.3.
- **Come si usano:** il piano di ADM-T01 riporta gli esiti nella specifica e li ricontrolla sulla versione che installa; le correzioni proposte qui non sono ancora nella specifica.

## Riepilogo

| # | Punto | Riga | Esito | Per la specifica |
|---|---|---|---|---|
| 1 | `/passkey/verify-authentication` cerca la passkey per `credentialID = response.id` | 07 r. 41; 03 r. 112 | regge in 1.7.27 e 1.7.28, invariato dalla 1.7.18 | nota |

## Punti

### 1. `verify-authentication` cerca la passkey per `credentialID = response.id` <!-- 07:41#1 1:112#1 -->

**Domanda** (07, riga 41: «[VERIFICA] risolto in `@better-auth/passkey` 1.7.18: l'endpoint cerca la credenziale per `credentialID = ctx.body.response.id`»; la stessa domanda sta in 03, riga 112: «([VERIFICA] risolto: è l'id della credenziale WebAuthn, non la chiave primaria della riga)»). Nella versione installata, `/passkey/verify-authentication` cerca ancora la passkey con `credentialID = ctx.body.response.id`, cioè con l'id della credenziale WebAuthn e non con la chiave primaria della riga di `passkey`? Da lì l'`hooks.after` di `sessionPolicy` (ACC-T03) ricava `passkey.id` e `passkey.createdAt` e scrive `session.passkeyId`. `requireAdmin` legge poi `passkey.createdAt` dalla riga indicata da `passkeyId` e lo confronta con `platform_admin_since(userId)`.

**Esito.** Sì: regge in 1.7.27, e la 1.7.28 è identica.

- L'endpoint prende `resp = ctx.body.response` e cerca la riga di `passkey` con `credentialID = resp.id`. Se non la trova, risponde 401 `PASSKEY_NOT_FOUND`.
- `credentialID` è l'id della credenziale WebAuthn, non `passkey.id`. Alla registrazione il plugin lo scrive con `credential.id` di SimpleWebAuthn: è l'id in base64url, lo stesso formato di `response.id` che manda il client.
- Dopo la verifica la sessione nasce per `passkey.userId`. Il plugin chiama `setSessionCookie(ctx, { session: s, user })` senza terzo argomento, ed è questa chiamata che imposta `ctx.context.newSession`.
- Gli hook `after` ricevono lo stesso contesto, con il corpo originale: l'`hooks.after` di `sessionPolicy` può leggere sia `ctx.body.response.id` sia `ctx.context.newSession`.
- Il corpo dell'endpoint è `z.object({ response: z.record(z.any(), z.any()) })`.
- Rispetto alla 1.7.18 la ricerca è identica. Nello stesso endpoint cambiano solo due cose, che non toccano `passkeyId`: dalla 1.7.21 il calcolo delle origini attese (nessuna origine configurata: 500 `ORIGIN_NOT_CONFIGURED`; elenco vuoto: 400 `AUTHENTICATION_FAILED`); dalla 1.7.24 il catch usa `isAPIError(e)` al posto di `e instanceof APIError`.
- Nello schema del plugin `credentialID` non è unico, e la registrazione non cerca doppioni. Conta per `requireAdmin`: vedi «Altre scoperte».

**Prove.**

- `@better-auth/passkey@1.7.27:package/dist/index.mjs` r. 545 e 556-563: `const resp = ctx.body.response;` … `findOne({ model: "passkey", where: [{ field: "credentialID", value: resp.id }] })`; senza riga, `APIError.from("UNAUTHORIZED", PASSKEY_ERROR_CODES.PASSKEY_NOT_FOUND)`.
- Stesso file: r. 484 (`credentialID: credential.id`), r. 523 (schema del corpo), r. 594 (`createSession(passkey.userId)`), r. 598 (`setSessionCookie(ctx, { session: s, user })`).
- Sorgente `better-auth/better-auth` al tag `v1.7.27`, `packages/passkey/src/routes.ts`: r. 879-881 (schema del corpo), r. 922 (`const resp = ctx.body.response;`), r. 970-984 (ricerca per `credentialID` e `PASSKEY_NOT_FOUND`), r. 1033 (`createSession(passkey.userId)`), r. 1050-1053 (`setSessionCookie`), r. 814 (`credentialID: credential.id`).
- `@simplewebauthn/server@13.3.3:package/esm/registration/verifyRegistrationResponse.js` r. 198-199: `credential: { id: isoBase64URL.fromBuffer(credentialID),`.
- `@better-auth/passkey@1.7.27:package/dist/client.mjs` r. 38-40: `$fetch("/passkey/verify-authentication", { body: { response: responseBody },`.
- `better-auth@1.7.27:package/dist/cookies/index.mjs` r. 169 e 182: `setSessionCookie(ctx, session, dontRememberMe, overrides)` … `ctx.context.setNewSession(session);`. Nel sorgente di `better-auth` al tag `v1.7.27`: `src/cookies/index.ts` r. 356-401 e `src/context/create-context.ts` r. 380-382 (`setNewSession(session) { this.newSession = session; }`).
- Sorgente di `better-auth` al tag `v1.7.27`, `src/api/dispatch.ts`: `runAfterHooks(internalContext, afterHooks, …)`; `better-call@1.4.6:dist/context.mjs`: `context: 'context' in context && context.context ? context.context : {}`. Gli hook `after` vedono quindi il corpo originale e lo stesso `context` dell'endpoint.
- `@better-auth/passkey@1.7.18:package/dist/index.mjs` r. 548-549: `field: "credentialID", value: resp.id`.
- Diff di `packages/passkey/src/routes.ts` fra i tag `v1.7.18` e `v1.7.27`: cambiano solo l'import di `isAPIError` (r. 8), le origini attese (r. 658-666 e 928-936) e `isAPIError(e)` (r. 868 e 1065). Nel dist, `if (!expectedOrigin)` manca nella 1.7.20 e c'è dalla 1.7.21; `isAPIError(e)` c'è dalla 1.7.24.
- Tarball npm di `@better-auth/passkey` 1.7.27 e 1.7.28: cambiano solo `version-*.mjs`, l'import di quel modulo in `dist/index.mjs` e `dist/client.mjs`, e `package.json`.

**Verifica indipendente.** Confermato. Il verificatore ha rifatto la lettura per un'altra strada: il sorgente TypeScript al tag `v1.7.27` e il diff del sorgente fra `v1.7.18` e `v1.7.27`. Poi ha ricontrollato le righe del dist 1.7.27 e 1.7.18 citate dalla ricerca, e tornano tutte. Ha confermato anche il passaggio del contesto agli hook `after`, i due soli cambiamenti dell'endpoint (con la scansione del dist dalla 1.7.14 alla 1.7.28), che la 1.7.28 è identica e che 07 r. 41 contiene la stessa affermazione di 03 r. 112. Giudica giusti la proposta e ciò che resta da fare. La tabella `passkey` nasce in ACC-T03 (03 r. 187): l'indice unico si decide nel piano di ACC-T03, con una migrazione di joo.

**Per la specifica.** Nota da aggiungere, uguale per 07 r. 41 e 03 r. 112. Testo proposto:

> Ricontrollato in `@better-auth/passkey` 1.7.27 (invariato rispetto a 1.7.18; la 1.7.28 è identica): `/passkey/verify-authentication` cerca la riga di `passkey` con `credentialID = ctx.body.response.id` (dist/index.mjs r. 556-562). È l'id base64url della credenziale WebAuthn, scritto alla registrazione da `registrationInfo.credential.id`, e la sessione nasce per `passkey.userId`.

La ricerca propone anche di cambiare la selezione dell'hook. È una decisione del piano di ACC-T03 (vedi «Altre scoperte», `credentialID` non è unico):

> Proposta (vedi la nota sull'unicità di `credentialID`): l'hook seleziona `passkey.id` e `passkey.createdAt` con `credentialID = ctx.body.response.id` **e** `userId = ctx.context.newSession.session.userId`.

Se ACC-T03 la adotta (e corregge 03 r. 112), in 07 r. 41 va allineata la frase «l'hook seleziona `passkey.id` e `passkey.createdAt` con quel `credentialID`».

**Resta da fare nel compito.**

- Ricontrollare il punto sulla versione installata, in `node_modules/@better-auth/passkey/dist/index.mjs`: la ricerca per `credentialID = resp.id`, `createSession(passkey.userId)` e, alla registrazione, `credentialID: credential.id`. Oggi l'ultima 1.7.x è la 1.7.28, con il plugin invariato.
- Controllare che `@better-auth/passkey` e `better-auth` installati abbiano la stessa versione (vedi «Altre scoperte»).
- Leggere su `main` che cosa ha deciso ACC-T03 sul filtro per `userId` nell'hook e sull'indice unico di `passkey.credentialID`, e allineare 07 r. 41.
- Scrivere i test di ADM-011 su `requireAdmin` della riga del compito: `passkeyId` uguale all'id della riga di `passkey` con `credentialID` uguale a `response.id`; 403 `PASSKEY_REQUIRED` con una passkey creata prima della nomina e con `passkeyId` nullo.

## Altre scoperte

**`credentialID` non è unico.** Conta per ADM-T01: `requireAdmin` e il controllo della variante amministratore di ACC-008, che ADM-T01 aggiunge a `sessionPolicy`, leggono tutti e due la passkey indicata da `passkeyId` (07 r. 41 e r. 57; 03 r. 113).

- Letto: nello schema del plugin `credentialID: { type: "string", required: true, index: true }` ha un indice ma non è unico (`@better-auth/passkey@1.7.27:package/dist/index.mjs` r. 782-786; sorgente `packages/passkey/src/schema.ts` al tag `v1.7.27`).
- Letto: la registrazione inserisce la riga senza cercare un `credentialID` già presente (stesso dist, r. 452-493). Le uniche letture di `credentialID` sono a r. 259, 367, 559 e 572.
- WebAuthn Level 3, §7.1 (https://www.w3.org/TR/webauthn-3/): «Verify that the credentialId is not yet registered for any user. If the credentialId is already known then the Relying Party SHOULD fail this registration ceremony.»
- Dedotto, non provato: con `attestationType: "none"` un autenticatore software può registrare un `credentialID` scelto da lui. Con due righe uguali, il `findOne` del plugin e la query dell'hook potrebbero prendere righe diverse. `passkeyId` potrebbe allora indicare la passkey di un altro utente, e `requireAdmin` confronterebbe con la data di nomina la data di creazione di quella passkey. Un doppione basterebbe anche a far fallire il login con passkey della vittima.
- Proposta per il piano di ACC-T03 (migrazioni di joo): un indice unico su `passkey.credentialID` nella migrazione delle tabelle passkey; nell'hook, la selezione per `credentialID = ctx.body.response.id` e per `userId` della nuova sessione.
- Dedotto, da provare: con l'indice unico un doppione fa fallire l'inserimento, e il catch del plugin (r. 516-520) risponde 500 `FAILED_TO_VERIFY_REGISTRATION`.
- Verifica indipendente: confermati lo schema, l'assenza del controllo dei doppioni, le quattro letture di `credentialID`, la risposta 500 del catch esterno della registrazione e la frase del W3C. Lo scenario e l'effetto dell'indice unico restano dedotti.
- Per ADM-T01: nel piano, leggere la decisione di ACC-T03 e allineare 07 r. 41 e, se serve, la frase del test di ADM-011 su `passkeyId` nella riga del compito.

**È uscita la 1.7.28.** Riguarda la versione su cui ADM-T01 ricontrollerà il punto.

- Dal 24/11/2026 la 1.7.28 di `better-auth`, `@better-auth/core` e `@better-auth/passkey` è il dist-tag `latest` su npm. Il piano di ACC-T01, che installa «l'ultima 1.7.x», oggi prenderebbe questa.
- Il plugin passkey 1.7.28 è identico alla 1.7.27: `dist/index.mjs` e `dist/client.mjs` cambiano solo nel nome del modulo della versione (confermato dalla verifica indipendente).
- `better-auth` 1.7.28 non tocca gli endpoint passkey, i middleware di sessione né l'ordine degli hook (`dispatch.mjs` invariato).
- Le peerDependencies del plugin sono `^`: `better-auth ^1.7.27`, `@better-auth/core ^1.7.27`, `better-call ~1.4.5` (`@better-auth/passkey@1.7.27:package/package.json`). pnpm non segnala quindi una passkey rimasta indietro rispetto a `better-auth`. Conviene fissare `@better-auth/passkey` alla stessa versione esatta di `better-auth`, come 03 r. 187 fa già per `@better-auth/core`.
- Per ADM-T01: ricontrollare il punto sulla versione installata, e che le due versioni coincidano.

**Il legame fra origine e host (dedotto, rischio basso).** Riguarda ADM-T01 perché tocca il login con passkey su `admin`, la porta del pannello.

- In 03 r. 99 `origin` elenca entrambe le origini, `app` e `admin`. La verifica accetterebbe quindi su `admin` una risposta con `clientDataJSON.origin` di `app`, e viceversa.
- Di fatto il legame con l'host lo danno la sfida e il cookie `better-auth-passkey` dell'host. Il prefisso `__Host-` di quel cookie viene da `advanced.cookies` (03 r. 107): di suo Better Auth usa `__Secure-`.
- Per un controllo in più, un `hooks.before` su `/passkey/verify-*` può confrontare l'origine del `clientDataJSON` con l'host della richiesta. Oggi la specifica non lo prevede; la configurazione di `origin` è di ACC-T03.
- Prove: la configurazione di 03 r. 99 e r. 107. Confermata dalla verifica di ACC-T03 (acc-t03.md, «Altre scoperte», n. 4), con la precisazione sul prefisso.
