# Inventario: i test di oggi

Quali test cambiano con la grafica nuova, quali dipendono da una scelta e quali reggono, con la correzione riga per riga.

Scritto il 01/01/2027 leggendo il codice di `main` (`fea6ea5`), per scrivere `specs/11-grafica.md`. È una fotografia di quel giorno: i numeri di riga cambiano con il primo compito, quindi il piano di ogni compito li ricontrolla. Dove dice cose diverse dalla specifica, vale la specifica.

## Base e accesso

### Dipende: `tests/unit/app/layout-sentry.test.ts`

Righe 4, 19, 41 (anche 42 e 50)

Importa src/app/layout.tsx fuori da Next, lo disegna con renderToStaticMarkup e vuole `<html lang="it">` senza altri attributi, con il figlio com'è.

**Correzione.** [yoo, OPS-T04] Dipende da dove stanno carattere e classi. Regge se il layout radice non prende classi: carattere con @font-face in un CSS importato; classi e sfondo su un contenitore nel layout del gestionale e in un nuovo src/app/x-app/layout.tsx (nessun test lo importa). Si rompe con una classe o un attributo su \<html> e con next/font, che fuori da Next è un file vuoto («localFont is not a function», provato). Solo se la classe su \<html> serve davvero, la 41 diventa `expect(html).toMatch(/<html[^>]*\slang="it"/);`.

### Dipende: `tests/unit/app/forms.test.ts`

Righe 23-31, 46-76, 91-119

Legge i sorgenti .tsx di src/app: i file con `<form onSubmit>` senza azione sono esattamente sette; ogni `<form>` ha method o action={…}; i sette importano useHydrated da '@/lib/use-hydrated'; i moduli trovati sono almeno 15.

**Correzione.** [joo, ACC-T08] Regge senza modifiche se: i sette file restano dove sono e tengono il loro `<form>`; la conferma di «Disattiva» usa `<form action={…}>`; «Esci» del menu è un pulsante fuori da un modulo; nessun componente comune nasconde il tag `<form>`; nei commenti dei .tsx di src/app non c'è «\<form …>» (il test legge anche i commenti). Se un file si sposta o si divide, aggiornare JS_ONLY_FORM_FILES (23-31).

### Dipende: `tests/architecture/access-boundary.test.ts`

Righe 193, 237-240, 1025-1035, 1060-1063, 1340-1350, 1369, 1689-1713, 2061-2066

Nomi e posti di tutti i file di src/, CSS compresi: in src/app/x-gestione niente file fuori da [slug]/, niente page.* che non sia codice, loading.*, default.*, icon.* e file di metadati.

**Correzione.** [joo, ACC-T05] Dipende solo dai nomi dei file nuovi; il test non cambia. Vietati (provato con le stesse espressioni): x-gestione/[slug]/page.module.css, x-gestione/[slug]/membri/page.module.css, x-gestione/[slug]/icon.tsx, x-gestione/[slug]/default.css, src/app/x-gestione/gestione.css, src/app/loading.tsx. Ammessi: src/app/globals.css, x-gestione/[slug]/gestione.css, x-gestione/[slug]/layout.module.css, x-gestione/[slug]/membri/members-list.module.css, x-gestione/[slug]/icons.tsx, x-gestione/[slug]/_components/shop-menu.tsx, src/app/x-app/accedi/page.module.css, src/components/ui/icon.tsx.

### Regge: `tests/e2e/shop-access.spec.ts`, `tests/e2e/exports.spec.ts`, `tests/e2e/billing-checkout.spec.ts`, `tests/e2e/auth-factors.spec.ts`, `tests/e2e/login-limits-passkey.spec.ts`, `tests/e2e/password-reset.spec.ts`, `tests/e2e/security-page.spec.ts`, `tests/e2e/invites.spec.ts`, `tests/e2e/cookies.spec.ts`, `tests/e2e/terms.spec.ts`, `tests/e2e/security-headers.spec.ts`, `tests/e2e/collaudo/support/accesso.ts`, `tests/e2e/collaudo/passi.spec.ts`

Righe shop-access.spec.ts 119-125; exports.spec.ts 165-170; billing-checkout.spec.ts 112-118; auth-factors.spec.ts 156-162, 551-553, 646-648; login-limits-passkey.spec.ts 116-118; password-reset.spec.ts 136-138; security-page.spec.ts 336-341; invites.spec.ts 146-151, 584-586; cookies.spec.ts 125-131; terms.spec.ts 96-99; security-headers.spec.ts 167-170; accesso.ts 39-44; passi.spec.ts 125-129

Il login di quasi tutte le prove nel browser: getByLabel('Email') e getByLabel('Password') senza `exact` (sottostringa, un solo campo), «Ricordami» con setChecked, pulsante «Entra» esatto.

**Correzione.** [joo: shop-access ACC-T05, exports OPS-T08, billing-checkout BIL-T06, auth-factors ACC-T03, login-limits-passkey e password-reset ACC-T04, security-page ACC-T04b, invites ACC-T06. yoo: cookies e security-headers OPS-T09, terms OPS-T11, collaudo COL-T01] Nessuna correzione: provato sulla proposta. Si rompono tutte insieme con un «Mostra password», con un altro campo, etichetta o aria-label che contenga «Email» o «Password», o se «Ricordami» diventa una casella nascosta.

### Regge: `tests/e2e/auth-factors.spec.ts`, `tests/e2e/login-limits-passkey.spec.ts`, `tests/e2e/security-page.spec.ts`, `tests/e2e/cookies.spec.ts`

Righe auth-factors.spec.ts 283-286, 304-307, 368, 387; login-limits-passkey.spec.ts 135-139; security-page.spec.ts 774-779; cookies.spec.ts 202-204

Il pulsante «Entra con la passkey»: uno solo, con quel nome.

**Correzione.** [joo: auth-factors ACC-T03, login-limits-passkey ACC-T04, security-page ACC-T04b. yoo: cookies OPS-T09] Nessuna correzione: provato sulla proposta. L'icona resta aria-hidden.

### Regge: `tests/e2e/auth-factors.spec.ts`, `tests/e2e/security-headers.spec.ts`, `tests/e2e/collaudo/passi.spec.ts`

Righe auth-factors.spec.ts 326, 370, 665, 682, 692; security-headers.spec.ts 171; passi.spec.ts 130-131

L'errore del login: un solo role="alert" dentro main, con il testo esatto.

**Correzione.** [joo: auth-factors ACC-T03. yoo: security-headers OPS-T09, collaudo COL-T01] Nessuna correzione: provato su x-accedi-errore.html. L'icona dell'errore è aria-hidden e senza testo. Niente role="alert" vuoto sempre presente.

### Regge: `tests/e2e/auth-factors.spec.ts`, `tests/e2e/cookies.spec.ts`, `tests/e2e/collaudo/support/accesso.ts`

Righe auth-factors.spec.ts 468-488; cookies.spec.ts 177-181; accesso.ts 45-50

Il secondo passo del login, che la proposta non disegna: «Codice dell'app di autenticazione», «Verifica», «Usa un codice di recupero», «Codice di recupero».

**Correzione.** [joo: auth-factors ACC-T03. yoo: cookies OPS-T09, collaudo COL-T01] Nessuna correzione se i nomi restano identici. La specifica deve dire che aspetto ha questo passo.

### Regge: `tests/e2e/password-reset.spec.ts`

Righe 114-118

Su /accedi il link «Password dimenticata?» porta a /recupera-password.

**Correzione.** [joo, ACC-T04] Nessuna correzione: provato sulla proposta. Il testo resta identico.

### Regge: `tests/unit/app/x-app/forms-before-hydration.test.ts`

Righe 54-59, 143-161

LoginForm ha esattamente i pulsanti «Entra» ed «Entra con la passkey», in quest'ordine, tutti `disabled` prima dell'idratazione, e method="post".

**Correzione.** [joo, ACC-T08] Nessuna correzione. Un terzo pulsante (per esempio «Mostra password») la rompe. Il grigio dei primi istanti si evita nello stile, non togliendo `disabled`.

### Regge: `tests/e2e/forms-before-hydration.spec.ts`

Righe 18-25, 33-41, 59-104

Con /_next/static/** bloccato (quindi anche senza CSS) accesso e recupero restano leggibili, i pulsanti sono disattivati, Invio non manda nulla; etichette esatte.

**Correzione.** [joo, ACC-T08] Nessuna correzione. Campi ed etichette devono stare nell'HTML del server e non dipendere dal CSS per esserci.

### Regge: `tests/e2e/security-headers.spec.ts`, `tests/e2e/collaudo/04-dati.spec.ts`, `tests/unit/server/ops/security-headers.test.ts`, `tests/unit/proxy.test.ts`

Righe e2e security-headers.spec.ts 26-33, 63-78, 147-173; 04-dati.spec.ts 62-100; unit security-headers.test.ts 41-52, 95-117; proxy.test.ts 346-397, 1146-1157, 1175

CSP esatta (senza font-src: vale default-src 'self'), nonce, nessuna violazione sulle pagine, matcher del proxy scritto per intero, /favicon.ico che risponde con una pagina.

**Correzione.** [yoo: security-headers OPS-T09, proxy NEG-T04 e OPS-T09, collaudo COL-T01] Nessuna correzione se CSS, carattere e icone vengono dallo stesso indirizzo. Un carattere in src/ con url() relativo esce da /_next/static/media (provato con Next 16.4.6, webpack e Turbopack). Niente caratteri da Google e niente `data:` per i caratteri.

### Regge: `tests/unit/infra/dockerignore.test.ts`

Righe 263-273

Ogni file tracciato di src/ entra nell'immagine Docker.

**Correzione.** [joo, FON-T06] Nessuna correzione. Carattere, icone e licenze stanno sotto src/: public/ non è riammessa da .dockerignore.

## Menu e pagina iniziale

### Si rompe: `tests/e2e/shop-access.spec.ts`

Righe 323-326

Il responsabile vede nella pagina iniziale il collegamento «Membri», cercato in tutta la pagina.

**Correzione.** [joo, ACC-T05] Con menu e caselle i collegamenti sono due (provato). Diventa: `await expect(page.getByRole('main').getByRole('link', { name: 'Membri', exact: true })).toHaveAttribute('href', `/n/${shop.subdomain}/membri`);` e la stessa attesa dentro `page.getByRole('navigation', { name: 'Menu del negozio' })`.

### Si rompe: `tests/e2e/exports.spec.ts`

Righe 594-597, 598-600, 627-630 (commento 57-60)

Titolare e contabile trovano nella pagina iniziale «Esporta i dati» e «Registro», cercati in tutta la pagina.

**Correzione.** [joo, OPS-T08] Due collegamenti per nome (provato). 594: `page.getByRole('main').getByRole('link', { name: 'Esporta i dati', exact: true })`. 598: `const registryLink = page.getByRole('main').getByRole('link', { name: 'Registro', exact: true });`. 627: `accountantPage.getByRole('main').getByRole('link', { name: 'Esporta i dati', exact: true })`. Aggiornare il commento 57-60: le voci stanno anche nel menu.

### Si rompe: `tests/integration/app/module-access.test.ts`

Righe 599-612

Il layout mostra «I tuoi negozi» (testo senza marcatori nell'`<a>`) e nessuna voce del negozio: né «Membri» né l'indirizzo del negozio.

**Correzione.** [yoo, MOD-T03] Import nuovo: `import { links } from '../../fixtures/admin-views';` (file di joo: si usa, non si modifica). Al posto di 600-612:  
```ts
const SHOP_PAGES = {
  owner: [['Membri', '/membri'], ['Abbonamento', '/abbonamento'], ['Fatture', '/fatture'], ['Impostazioni', '/impostazioni'], ['Registro', '/registro'], ['Esporta i dati', '/esporta']],
  manager: [['Membri', '/membri'], ['Impostazioni', '/impostazioni']],
  accountant: [['Fatture', '/fatture'], ['Esporta i dati', '/esporta']],
} as const;

const home = `/n/${shopActive.subdomain}`;
for (const role of ['owner', 'manager', 'accountant'] as const) {
  const html = await openLayout(shopActive.subdomain, people()[role].cookie);
  expect(links(html).filter(({ href }) => href.startsWith('/n/')), role).toEqual([
    { href: home, text: 'Panoramica' },
    ...SHOP_PAGES[role].map(([text, path]) => ({ href: `${home}${path}`, text })),
  ]);
  expect(links(html), role).toContainEqual({ href: '/n', text: 'I tuoi negozi' });
  expect(links(html), role).toContainEqual({ href: '/sicurezza', text: 'Sicurezza' });
  expect(html, role).toMatch(/<button[^>]*>[\s\S]*?Esci/);
  expect(html, role).toContain('Contenuto della pagina');
}
```
I tre utenti della prova stanno in più negozi, quindi «I tuoi negozi» c'è. Titolo e commento da riscrivere. Caso nuovo: utente con un solo negozio, nessun collegamento a /n. toEqual vuole ogni voce una volta sola nell'HTML; con due copie del menu usare toContainEqual. Codice non eseguito (serve il database).

### Si rompe: `tests/integration/app/module-access.test.ts`

Righe 614-622

Chi non è membro e chi non ha una sessione: «I tuoi negozi» c'è (617), nessuna voce del negozio (618-620).

**Correzione.** [yoo, MOD-T03] Si rompe la 617, se senza accesso il layout non mostra il menu. Diventa: `expect(links(html).filter(({ href }) => href === '/n' || href.startsWith('/n/'))).toEqual([]);`. Le 618-620 restano. La specifica deve dire che cosa vede chi è rifiutato: solo il contenuto, oppure una barra con «I tuoi negozi» (in quel caso la 617 resta com'è, con il testo senza icona dentro l'`<a>`).

### Si rompe: `tests/integration/app/module-access.test.ts`

Righe 624-629

Con il registro di fase 0 il layout non legge shops_for_user (627) né shop_modules (628).

**Correzione.** [yoo, MOD-T03] Per sapere ruolo e voci il layout deve leggere l'accesso. 627: `expect(calls.filter((call) => call.text.includes('shops_for_user'))).toHaveLength(1);` (non eseguita). La 628 resta. Il titolo va cambiato. Il numero dei negozi deve venire dalla stessa lettura, altrimenti le chiamate diventano due.

### Dipende: `tests/integration/app/module-access.test.ts`

Righe 66-72, 283-292

Il layout vero disegnato con renderToStaticMarkup, fuori da Next; di next/headers c'è solo `headers`.

**Correzione.** [yoo, MOD-T03] Dipende da come è fatto il menu. Regge senza useRouter (fuori da Next lancia: provato; il SignOutButton di oggi, src/app/x-app/attiva-accesso/activation-panel.tsx 80-96, lo usa e quindi non si riusa così com'è), senza componenti async annidati, senza next/font, senza cookies(). useSelectedLayoutSegment va bene: dà null (provato). Se «Esci» tiene useRouter serve qui un mock parziale di next/navigation (suppongo che basti, non provato).

### Dipende: `tests/e2e/exports.spec.ts`, `tests/e2e/shop-access.spec.ts`

Righe exports.spec.ts 319-322; shop-access.spec.ts 423-431, 476-486

Sulla pagina del negozio chiuso: un solo «Esporta i dati» e un solo mailto dell'assistenza, cercati in tutta la pagina.

**Correzione.** [joo: exports OPS-T08, shop-access ACC-T05] Reggono se sul negozio chiuso il menu non ha le voci del negozio. È la strada naturale: resolveShopAccess senza opzioni rifiuta il negozio chiuso, e `allowClosed` nel layout è vietato da access-boundary.test.ts. Se invece il menu mostra «Esporta i dati», cercare dentro `page.getByRole('main')`.

### Dipende: `tests/integration/app/shop-members.test.ts`

Righe 80-81, 145, 662-676, 704, 970-988, 990-1010

Chi cambia il proprio ruolo o disattiva sé stesso è rimandato, e `refresh` non è mai chiamato. Il mock di next/cache ha solo `refresh`.

**Correzione.** [joo, ACC-T05] Provato con Next 16.4.6: dopo un'azione con il solo `redirect` il menu del layout resta quello di prima. Dipende dal rimedio. Con `revalidatePath('/x-gestione/[slug]', 'layout')` prima del rimando il mock lancia, quindi: `const cacheMocks = vi.hoisted(() => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));` e `vi.mock('next/cache', () => ({ refresh: cacheMocks.refresh, revalidatePath: cacheMocks.revalidatePath }));` (come billing-notice.test.ts 46-47); mockClear anche di revalidatePath alla 145; attesa nuova dopo la 997: `expect(cacheMocks.revalidatePath).toHaveBeenCalledWith('/x-gestione/[slug]', 'layout');`. Con `refresh()` prima del rimando la 704 diventa `expect(cacheMocks.refresh).toHaveBeenCalledTimes(1);`.

### Dipende: `tests/integration/app/exports.test.ts`

Righe 266-271, 1036-1055

Nella pagina iniziale «Registro» ed «Esporta i dati» secondo il ruolo; hasLink vuole dentro l'`<a>` esattamente quel testo.

**Correzione.** [joo, OPS-T08] Regge con la casella della proposta: icona e spiegazione fuori dall'`<a>`. Se entrano nell'`<a>`, il confronto alla 269 diventa `linkHref === href && textOf(linkText ?? '') === text`, con `textOf` da '../../fixtures/admin-views' (vale per la sola icona: con la spiegazione dentro non basta).

### Dipende: `tests/integration/app/shop-access.test.ts`, `tests/integration/app/terms-access.test.ts`, `tests/unit/server/auth/access.test.ts`

Righe shop-access.test.ts 489-500; terms-access.test.ts 298, 314, 487-490; access.test.ts 466-497

L'esito esatto di resolveShopAccess e della decisione d'accesso.

**Correzione.** [joo: shop-access e access ACC-T05. yoo: terms-access OPS-T11] Dipende da dove va il numero dei negozi, che oggi ShopAccessCtx non ha. Un campo nuovo di primo livello in `ctx` regge. Dentro `shop` o `session`, accanto a `ctx`, o nella decisione, si rompono.

### Regge: `tests/e2e/terms.spec.ts`

Righe 163, 167-174

Le caselle di tutta la pagina sono tante quante le clausole; dopo l'accettazione si arriva alla pagina iniziale e /membri si apre.

**Correzione.** [yoo, OPS-T11] Nessuna correzione se il menu da telefono non usa una casella nascosta (la proposta usa ancore). Prova nuova consigliata dopo la 169: il menu «Menu del negozio» ha le voci. Serve revalidatePath prima del rimando in src/app/x-gestione/[slug]/condizioni/actions.ts:23; il mock di terms-access.test.ts 74-75 lo ha già.

### Regge: `tests/e2e/shop-access.spec.ts`, `tests/e2e/exports.spec.ts`

Righe shop-access.spec.ts 286-289, 294, 322; exports.spec.ts 493, 631

I collegamenti che un ruolo non deve vedere non ci sono in tutta la pagina; «Contabile» e «Responsabile» si leggono con innerText.

**Correzione.** [joo: shop-access ACC-T05, exports OPS-T08] Nessuna correzione se il menu segue gli stessi permessi delle caselle. Il ruolo non va messo in maiuscolo via CSS.

### Regge: `tests/e2e/shop-access.spec.ts`, `tests/e2e/invites.spec.ts`, `tests/e2e/exports.spec.ts`, `tests/e2e/terms.spec.ts`, `tests/e2e/collaudo/02-titolari.spec.ts`, `tests/e2e/collaudo/03-membri.spec.ts`, `tests/e2e/collaudo/04-dati.spec.ts`, `tests/e2e/collaudo/passi.spec.ts`

Righe shop-access.spec.ts 166-169 (usata a 205, 245, 287, 321, 431, 507); invites.spec.ts 477, 548, 594; exports.spec.ts 593, 626; terms.spec.ts 169; 02-titolari.spec.ts 37; 03-membri.spec.ts 93; 04-dati.spec.ts 137; passi.spec.ts 99, 179

Il titolo h1 della pagina iniziale è esattamente il nome del negozio.

**Correzione.** [joo: shop-access ACC-T05, invites ACC-T06, exports OPS-T08. yoo: terms OPS-T11, collaudo COL-T01] Nessuna correzione oggi. Quando i moduli avranno il menu, la variante x-negozio-sei.html ha h1 «Gestione»: allora si romperebbero tutte.

### Regge: `tests/e2e/shop-access.spec.ts`

Righe 494-514, 519-526

Chi non è membro riceve 404 senza il nome del negozio, nemmeno nel carico RSC; la pagina non trovata della radice non ha collegamenti.

**Correzione.** [joo, ACC-T05] Nessuna correzione se senza accesso il layout non scrive nessun dato del negozio, e se nel layout radice non entrano menu o collegamenti.

### Regge: `tests/unit/modules/menu.test.ts`

Righe 42-105 (intestazione 7-12)

shopMenu dà solo voci di moduli, come `{ label, href }`.

**Correzione.** [yoo, MOD-T03] Nessuna correzione se Panoramica e le sei pagine nascono in un'altra funzione. Aggiornare solo il commento 7-12, che dice che nel menu ci sono solo moduli.

### Regge: `tests/architecture/access-boundary.test.ts`

Righe 972-1022, 1037-1051, 1072-1088, 1281-1287, 1294-1298, 1598-1687, 1725-1763

Regole sul layout del gestionale: niente requireShopAccess, throwDenial, redirect, notFound, forbidden, unauthorized, né la parola Suspense; resolveShopAccess con due argomenti; 'use server' solo nelle cartelle ammesse.

**Correzione.** [joo, ACC-T05] Nessuna correzione se il layout usa `resolveShopAccess(await headers(), slug)` e disegna il menu solo con `access.ok` (forma già ammessa alle 1281-1287). «Esci» chiama l'API dal browser: non è un'azione server.

### Regge: `tests/integration/app/billing-pages.test.ts`

Righe 396-409

Nella pagina iniziale, per ruolo, gli href di Abbonamento e Impostazioni.

**Correzione.** [joo, BIL-T06] Nessuna correzione: guarda solo gli href e disegna la pagina senza il layout.

### Regge: `tests/integration/app/billing-notice.test.ts`, `tests/e2e/collaudo/support/abbonamento.ts`, `tests/e2e/collaudo/passi.spec.ts`

Righe billing-notice.test.ts 129-156, 166-215 (commento 16-18); abbonamento.ts 119-122; passi.spec.ts 65, 79, 100, 112, 276

`<section aria-label="Avviso sul pagamento">` in ogni pagina del negozio, con le frasi intere; il collegamento all'abbonamento solo per il titolare.

**Correzione.** [joo: billing-notice BIL-T07. yoo: collaudo COL-T01] Nessuna correzione se l'avviso resta nelle pagine (non nel layout), senza section annidate e senza marcatori dentro le frasi, come in x-negozio-pagamento.html. Aggiornare il commento 16-18.

## Membri

### Si rompe: `tests/e2e/shop-access.spec.ts`

Righe 38-49 e titolo alla 341

Il contratto scritto nell'intestazione: «Disattiva» «senza richieste di conferma», «Membri» solo nella pagina iniziale.

**Correzione.** [joo, ACC-T05] È testo, non una prova, ma dice il contrario delle decisioni. Riscriverlo: i comandi di una persona si aprono con «Modifica»; «Disattiva» chiede conferma con «Sì, disattiva» e «Annulla» nello stesso riquadro; «Membri» sta anche nel menu.

### Si rompe: `tests/e2e/shop-access.spec.ts`

Righe 364-368

Il titolare vede subito, per ogni membro attivo, «Nuovo ruolo», «Cambia ruolo» e «Disattiva».

**Correzione.** [joo, ACC-T05] A riquadro chiuso non sono visibili (provato). Dopo la 363:  
```ts
/** Apre il riquadro dei comandi di un membro («Modifica»), se è chiuso. */
const openCommands = async (user: TestUser) => {
  const panel = itemOf(user).locator('details');
  if ((await panel.getAttribute('open')) === null) await panel.locator('summary').click();
};
```
e `await openCommands(user);` come prima riga del ciclo 364-368 (provato sulla proposta). `<summary>` non ha il ruolo di pulsante: getByRole('button', { name: /^Modifica/ }) non lo trova (provato); va bene solo se il comando è un `<button aria-expanded>`.

### Si rompe: `tests/e2e/shop-access.spec.ts`

Righe 377-378

Il titolare sceglie il nuovo ruolo e preme «Cambia ruolo».

**Correzione.** [joo, ACC-T05] Aggiungere `await openCommands(promoted);` prima della 377 (se il riquadro è già aperto non fa nulla).

### Si rompe: `tests/e2e/shop-access.spec.ts`

Righe 386

«Disattiva» agisce con un solo clic.

**Correzione.** [joo, ACC-T05] Al posto della 386:  
```ts
await openCommands(removed);
await itemOf(removed).getByRole('button', { name: /^Disattiva/ }).click();
await itemOf(removed).getByRole('button', { name: /^Sì, disattiva/ }).click();
```
Non usare `{ name: 'Disattiva' }`: trova anche «Sì, disattiva» (provato).

### Si rompe: `tests/e2e/shop-access.spec.ts`

Righe 395-398

L'ultimo titolare non si disattiva; il messaggio compare nella sua voce, in un role="status".

**Correzione.** [joo, ACC-T05] Al posto della 395 la stessa sequenza su `owner`: openCommands, `/^Disattiva/`, `/^Sì, disattiva/`. Le 396-398 restano, se il messaggio sta nello stesso `<li>`, in role="status", fuori dal riquadro (così si vede anche a riquadro chiuso).

### Dipende: `tests/integration/app/shop-members.test.ts`

Righe 402-446

membersPageState dà esattamente membershipId, name, email, role, active e canManage.

**Correzione.** [joo, ACC-T05] Dipende da dove nasce «(tu)». Un campo in più (per esempio `self`) va aggiunto a `row()` (424-430), con `true` solo per chi guarda. Se «(tu)» si calcola fuori da membersPageState, il test regge.

### Regge: `tests/e2e/shop-access.spec.ts`

Righe 336-338, 390-391

Nessun comando per il responsabile e sul membro disattivato.

**Correzione.** [joo, ACC-T05] Passano, ma controllano meno: a riquadro chiuso getByRole('button') non vede nemmeno i comandi presenti (provato). Aggiungere dopo la 338 `await expect(list.locator('details')).toHaveCount(0);` e dopo la 391 `await expect(itemOf(removed).locator('details')).toHaveCount(0);`.

### Regge: `tests/e2e/shop-access.spec.ts`

Righe 175-181, 331-335, 369-374, 379-382, 387-389, 399-401

Un `<li>` per membro (tre voci), tre opzioni di ruolo esatte, ruolo e stato letti nel testo della voce fuori da moduli, pulsanti e messaggi.

**Correzione.** [joo, ACC-T05] Nessuna correzione: provato sulla proposta, anche con «(tu)» e con `<wbr>` nell'email. Nella voce nessun altro testo con un nome di ruolo o con «disattivato»: «Disattivi …?» va bene. L'opzione vuota solo per chi è «Operatore».

### Regge: `tests/e2e/invites.spec.ts`, `tests/e2e/collaudo/03-membri.spec.ts`, `tests/e2e/collaudo/passi.spec.ts`

Righe invites.spec.ts 65, 223-226, 290-299, 312-321, 385-388, 403-405; 03-membri.spec.ts 24-34, 43; passi.spec.ts 256-261

h2 «Invita un membro», un `<form>` con «Email», «Ruolo» e «Invia l'invito» esatti, tre opzioni, «Invito inviato a {email}.», più inviti di fila; al responsabile niente modulo e nessuna etichetta «Ruolo».

**Correzione.** [joo: invites ACC-T06. yoo: collaudo COL-T01] Nessuna correzione. Il messaggio sta in un solo role="status", con il punto finale, e dopo l'invio il modulo resta usabile.

### Regge: `tests/unit/app/x-app/forms-before-hydration.test.ts`

Righe 109-122

InviteForm, con le sole proprietà slug e roles, ha un solo pulsante: «Invia l'invito», disattivato.

**Correzione.** [joo, ACC-T08] Nessuna correzione. Proprietà nuove solo facoltative; niente testo nascosto nel pulsante.

### Regge: `tests/integration/app/shop-members.test.ts`

Righe 113-122, 269-279, 455-460, 478-493, 545-552

La pagina chiamata con il solo `params`; le azioni con membershipId (e role) nel modulo; messaggi esatti; `refresh` una volta al successo.

**Correzione.** [joo, ACC-T05] Nessuna correzione se la conferma di «Disattiva» vive solo nel browser e l'azione riceve gli stessi campi di oggi.

### Regge: `tests/architecture/access-boundary.test.ts`

Righe 2068-2079

membri/actions.ts esporta changeMemberRole e deactivateMember.

**Correzione.** [joo, ACC-T05] Nessuna correzione: file e nomi restano quelli.

## Altre pagine del negozio

### Dipende: `tests/integration/app/billing-pages.test.ts`, `tests/integration/app/invoices-page.test.ts`, `tests/integration/app/shop-audit-page.test.ts`, `tests/integration/app/exports.test.ts`

Righe billing-pages.test.ts 223, 290; invoices-page.test.ts 235, 275, 304; shop-audit-page.test.ts 290, 478; exports.test.ts 886, 911, 986

Il titolo scritto alla lettera, senza attributi: `<h1>Abbonamento</h1>`, `<h1>Impostazioni</h1>`, `<h1>Fatture</h1>`, `<h1>Registro</h1>`, `<h1>Esportazione dei dati</h1>`.

**Correzione.** [joo: billing-pages BIL-T06, invoices-page BIL-T11, shop-audit-page ed exports OPS-T08] Si rompono con una classe o un attributo sull'h1; reggono se lo stile viene dal contenitore. Altrimenti `expect(html).toMatch(/<h1[^>]*>Fatture<\/h1>/)` al posto di toContain, e `html.search(/<h1[^>]*>Fatture<\/h1>/)` al posto di indexOf (invoices-page 304, shop-audit-page 478, exports 911).

### Dipende: `tests/integration/app/exports.test.ts`

Righe 887-896, 949, 953-956, 959-978, 1022-1033

Pagina dell'esportazione: il primo `<form>` è la richiesta; «Scarica» ed «Esporta i dati» sono solo testo nell'`<a>`; su un negozio aperto la parola «cancellat…» non c'è; il testo viene subito dopo il marcatore role="status"; senza esito nessun role="status".

**Correzione.** [joo, OPS-T08] Regge con le icone fuori dall'`<a>` e fuori dall'elemento role="status", e senza aiuti del tipo «il file viene cancellato dopo …». Se l'icona deve stare dentro il collegamento, `textOf` in hasLink (269). Se deve stare dentro l'avviso, 972 e 974 vanno riscritte leggendo il testo del role="status".

### Regge: `tests/integration/app/invoices-page.test.ts`, `tests/integration/app/shop-audit-page.test.ts`, `tests/integration/app/exports.test.ts`

Righe invoices-page.test.ts 293-305; shop-audit-page.test.ts 467-479; exports.test.ts 900-912

L'avviso sul pagamento viene prima dell'h1 nell'HTML.

**Correzione.** [joo: invoices-page BIL-T11, gli altri due OPS-T08] Nessuna correzione se l'ordine nell'HTML resta avviso, poi testata con h1.

### Regge: `tests/e2e/exports.spec.ts`, `tests/e2e/collaudo/support/esportazione.ts`, `tests/e2e/collaudo/04-dati.spec.ts`

Righe exports.spec.ts 225-247, 324, 330, 338-341, 409-417, 498, 535, 604-622; esportazione.ts 6-35; 04-dati.spec.ts 35

Esporta e Registro nel browser: righe di tabella, modulo dei filtri, pulsante con l'apostrofo dritto, stati delle righe; alla 611 i `<details>` di tutta la pagina.

**Correzione.** [joo: exports OPS-T08. yoo: collaudo COL-T01] Nessuna correzione con `<table>` vere e senza una seconda copia per il telefono. La parola «pronta» solo nelle righe pronte (hasText non distingue le maiuscole). Il menu da telefono non è un `<details>` con il nome del negozio.

### Regge: `tests/unit/app/x-gestione/esporta/exports-view.test.ts`

Righe 93-112, 115-156, 158-233, 250-263

ExportsView: un modulo senza campi con un solo pulsante; nessun `<button` in preparazione; una `<tr>` per esportazione; la frase «saranno cancellati il …» in un `<p>` senza marcatori prima del testo (255).

**Correzione.** [joo, OPS-T08] Nessuna correzione. L'icona davanti alla frase della 255 sta fuori dal `<p>`.

### Regge: `tests/unit/app/x-gestione/registro/shop-audit-view.test.ts`

Righe 142-217, 219-265, 280-331

ShopAuditView: modulo con i soli campi utente, azione, da, a; righe con nome, email, oggetto e IP; esattamente tre `<details>` (254); link di pagina.

**Correzione.** [joo, OPS-T08] Nessuna correzione. I filtri non vanno in un `<details>`. L'email non va spezzata con `<wbr>`: qui textOf mette uno spazio al posto di ogni marcatore e la 223 si romperebbe (provato).

### Regge: `tests/integration/app/shop-audit-page.test.ts`

Righe 229-251, 289-303, 318-325, 347-365

Registro: gli unici link a /n/\<slug>/registro?… sono quelli di pagina; email, «tipo id» e data con ora in un pezzo solo nell'HTML grezzo; `<details>` dentro la `<tr>`.

**Correzione.** [joo, OPS-T08] Nessuna correzione. Niente `<wbr>` nell'email (295, 302), niente marcatori fra tipo e id né fra data e ora.

### Regge: `tests/integration/app/billing-pages.test.ts`, `tests/integration/app/invoices-page.test.ts`

Righe billing-pages.test.ts 221-232, 245-259, 291-305; invoices-page.test.ts 236-252, 265-276

Testi in un pezzo solo: «Stato: in prova», «Stato: attivo», «Piano attuale: Bottega», «Nessuna fattura»; con un abbonamento la parola «Abbonati» non c'è; i campi fiscali hanno name e value.

**Correzione.** [joo: BIL-T06 e BIL-T11] Nessuna correzione se etichetta e valore restano nello stesso elemento, senza `<strong>` o pastiglia fra «Stato:» e il valore.

### Regge: `tests/e2e/billing-checkout.spec.ts`, `tests/e2e/collaudo/support/abbonamento.ts`, `tests/e2e/collaudo/05-abbonamento.spec.ts`

Righe billing-checkout.spec.ts 121-126, 150-173, 195-198; abbonamento.ts 19-27, 68-89, 92-117; 05-abbonamento.spec.ts 29-32, 50-52

Abbonamento e Impostazioni nel browser: un solo radio con «Bottega» nel nome, etichette dei dati fiscali per sottostringa, «Stato: …» e «Moduli attivi: …» in un solo elemento.

**Correzione.** [joo: billing-checkout BIL-T06. yoo: collaudo COL-T01] Nessuna correzione. Nell'etichetta del piano Professionale non scrivere «come Bottega, più …». Attenzione: billing-checkout si salta con la chiave Stripe segnaposto, quindi può non segnalare una rottura.

### Regge: `tests/e2e/terms.spec.ts`, `tests/integration/app/terms-access.test.ts`

Righe terms.spec.ts 131-136, 155-166, 187-192; terms-access.test.ts 396-458

Pagina delle condizioni: link pubblici visibili, una casella per clausola con il testo come nome, testi, input con type, name, value in quest'ordine (411-413).

**Correzione.** [yoo, OPS-T11] Nessuna correzione. Se i link legali stanno anche in un piè di pagina, la prima copia nell'HTML deve essere quella visibile.

### Regge: `tests/integration/app/module-access.test.ts`

Righe 484-517, 559-566, 589-596

Avviso «modulo non attivo»: nome, descrizione, `<a …>Attiva il modulo</a>` senza marcatori dentro (491); l'avviso prima del contenuto.

**Correzione.** [yoo, MOD-T03] Nessuna correzione se l'icona sta fuori dall'`<a>`.

### Regge: `tests/e2e/shop-access.spec.ts`, `tests/e2e/exports.spec.ts`, `tests/e2e/invites.spec.ts`, `tests/e2e/collaudo/03-membri.spec.ts`

Righe shop-access.spec.ts 293; exports.spec.ts 497, 634; invites.spec.ts 403; 03-membri.spec.ts 64-69, 94-101

La pagina 403: h1 «Accesso non consentito».

**Correzione.** [joo: ACC-T05, OPS-T08, ACC-T06. yoo: collaudo COL-T01] Nessuna correzione se il titolo resta un h1 con quel testo esatto.

### Regge: `tests/unit/app/x-product/legal-pages.test.ts`

Righe 46-89

Le pagine legali del sito del prodotto, che usano gli stessi componenti della pagina delle condizioni (src/lib/legal-documents.tsx).

**Correzione.** [yoo, OPS-T11] Nessuna correzione: l'h1 ammette attributi. Chi cambia src/lib/legal-documents.tsx per il gestionale cambia anche il sito.

## Altre pagine di accesso

### Dipende: `tests/e2e/auth-factors.spec.ts`

Righe 417-421

Su /attiva-accesso c'è un solo pulsante che contiene «Esci».

**Correzione.** [joo, ACC-T03] Si rompe se queste pagine prendono una barra con un altro «Esci». In quel caso la 420 diventa `await page.getByRole('main').getByRole('button', { name: 'Esci' }).click();`.

### Dipende: `tests/e2e/password-reset.spec.ts`

Righe 173-187 (186)

Con una password corta la pagina dice «10 caratteri»; il testo si cerca in tutto main.

**Correzione.** [joo, ACC-T04] Con un aiuto fisso «Almeno 10 caratteri» passerebbe anche senza errore. Se si aggiunge l'aiuto, la 186 diventa `await expect(page.getByRole('main').getByRole('alert'), 'il messaggio chiede almeno 10 caratteri').toContainText(/10 caratteri/);`.

### Regge: `tests/e2e/shop-access.spec.ts`, `tests/integration/app/shop-selector.test.ts`

Righe shop-access.spec.ts 184-194, 213-246; shop-selector.test.ts 192-218, 459-504

/n: «Nessun negozio» con un solo mailto che ha per testo l'indirizzo; «I tuoi negozi» con un `<li>` per negozio, testo del collegamento uguale al solo nome, indirizzo e solo il proprio ruolo.

**Correzione.** [joo, ACC-T05] Nessuna correzione se indirizzo e ruolo stanno fuori dall'`<a>` e non ci sono `<li>` annidati.

### Regge: `tests/e2e/auth-factors.spec.ts`

Righe 117-133 (usata a 578-590, 616-625), 213, 239-244, 348-350, 437-457, 504-507, 519-522, 575-592, 604-625, 701-725

Attivazione dell'accesso: testi e pulsanti esatti; gli errori letti dal role="alert" dentro main.

**Correzione.** [joo, ACC-T03] Nessuna correzione se in main non c'è un role="alert" permanente, nemmeno vuoto, e se i testi restano identici.

### Regge: `tests/e2e/collaudo/support/accesso.ts`, `tests/e2e/cookies.spec.ts`, `tests/e2e/login-limits-passkey.spec.ts`

Righe accesso.ts 54-64, 70-82, 88-102; cookies.spec.ts 166-172, 197; login-limits-passkey.spec.ts 122

«Esci» nella voce «questa sessione» di /sicurezza; la chiave segreta letta con innerText a gruppi di quattro; nell'invito ogni casella è una clausola.

**Correzione.** [yoo: collaudo COL-T01, cookies OPS-T09. joo: login-limits-passkey ACC-T04] Nessuna correzione se la chiave resta testo con uno spazio fra i gruppi (`/^[A-Z2-7]{4}( [A-Z2-7]{1,4})+$/`) e nell'invito non ci sono altre caselle.

### Regge: `tests/e2e/security-page.spec.ts`

Righe 411-434, 533-607, 640-696, 744-820, 836-904

/sicurezza: tre regioni con titolo, voci in ordine e contate (645), pulsanti esatti, un solo campo di testo nel numero di recupero.

**Correzione.** [joo, ACC-T04b] Nessuna correzione se restano tre `<section aria-labelledby>` e gli elenchi non hanno `<li>` annidati. ADM-T08, aperto e di joo, tocca la stessa pagina: conviene fare la grafica dopo.

### Regge: `tests/e2e/password-reset.spec.ts`, `tests/e2e/collaudo/03-membri.spec.ts`, `tests/e2e/collaudo/passi.spec.ts`

Righe password-reset.spec.ts 65-106, 122-138, 149-170; 03-membri.spec.ts 165-200; passi.spec.ts 135-151, 161-171

Recupero della password: etichette, pulsanti, messaggi dentro main, collegamento ad /accedi visibile.

**Correzione.** [joo: password-reset ACC-T04. yoo: collaudo COL-T01] Nessuna correzione se i testi restano e il primo collegamento ad /accedi è visibile.

### Regge: `tests/e2e/invites.spec.ts`, `tests/e2e/collaudo/02-titolari.spec.ts`, `tests/e2e/terms.spec.ts`

Righe invites.spec.ts 410-611; 02-titolari.spec.ts 54-68; terms.spec.ts 250-257

Pagina dell'invito: testo delle condizioni letto con innerText, caselle uguali alle clausole, «Nome» e «Password» esatti, pulsanti, «Invito non più valido», primo collegamento ad /accedi con il ritorno all'invito.

**Correzione.** [joo: invites ACC-T06. yoo: terms OPS-T11, collaudo COL-T01] Nessuna correzione se le condizioni non finiscono in un riquadro chiuso (innerText sarebbe vuoto), niente maiuscolo via CSS, e in main nessun altro collegamento ad /accedi prima di quello con `next`.

### Regge: `tests/unit/app/x-app/forms-before-hydration.test.ts`

Righe 60-108, 123-132, 206-256

L'elenco esatto, in ordine, dei pulsanti di tutti i moduli di accesso, di SecurityPanel, ActivationPanel, SignOutButton, RequestLinkButton e ConfirmButton, tutti `disabled`.

**Correzione.** [joo, ACC-T08] Nessuna correzione. Nessun pulsante in più e niente testo nascosto nei pulsanti: «Rimuovi la passkey …» romperebbe l'elenco. Il contesto si dà con aria-describedby.

## Vincoli per il codice nuovo

- /accedi: un solo campo «Email», un solo campo «Password», due soli pulsanti. Niente «Mostra password» (forms-before-hydration.test.ts 58, 154-161; 13 file con getByLabel senza exact).
- Errori: un solo role="alert", dentro l'unico \<main>, con il testo esatto, mai vuoto e permanente (auth-factors.spec.ts 117-133, 326, 665).
- I pulsanti dei moduli restano `disabled` fino a useHydrated, e i moduli hanno method="post" (forms-before-hydration.test.ts 143-161).
- I file con \<form onSubmit> senza azione sono esattamente sette: factor-flows, login-form, invitation-actions, reset-password-form, request-reset-form, security-panel, membri/invite-form (forms.test.ts 23-31). La conferma di «Disattiva» usa action={…}. Nei commenti dei .tsx di src/app niente «\<form …>».
- Il nome di un pulsante è solo il suo testo. Icone aria-hidden. Niente testo nascosto nei pulsanti di accesso, sicurezza e invito: gli elenchi sono esatti.
- Apostrofi dritti in «Invia l'invito», «Richiedi l'esportazione», «Un'esportazione è in preparazione…», «C'è già un'esportazione…». Tipografico in «Il pagamento dell’abbonamento…».
- \<html lang="it"> senza altri attributi. Niente next/font nei file che Vitest importa (layout radice, layout del gestionale, pagine, componenti): fuori da Next è un file vuoto (provato).
- Un solo \<main> per pagina, scritto nelle pagine e non nel layout.
- h1 con i testi di oggi. In Abbonamento, Impostazioni, Fatture, Registro ed Esportazione dei dati senza attributi, oppure si cambiano dieci righe di test.
- Sotto src/app/x-gestione: niente file fuori da [slug]/, niente page.module.css o page.css, loading.*, default.*, icon.*, file di metadati, generateMetadata, generateViewport, generateStaticParams, `export *`. Nelle pagine è ammesso `export const metadata`, non `viewport` (access-boundary.test.ts 182-193, 885-887, 1025-1035).
- Nelle pagine del gestionale, prima di requireShopAccess solo `await params` (access-boundary.test.ts 709-724).
- Nel layout del gestionale: niente requireShopAccess, throwDenial, redirect, notFound, forbidden, unauthorized; la parola «Suspense» non si scrive nemmeno nei commenti; resolveShopAccess con due soli argomenti.
- Le parole allowClosed e allowTermsPending stanno solo nei posti ammessi, commenti compresi. Quindi il menu non ha voci su un negozio chiuso o con condizioni da accettare.
- 'use server' solo in src/app/x-gestione/[slug] e in x-admin. «Esci» chiama l'API dal browser.
- Layout e pagine si disegnano con renderToStaticMarkup: di next/headers solo headers(), niente useRouter nel layout, niente componenti async annidati. Membri, condizioni e /n devono funzionare anche senza searchParams.
- shopMenu resta la funzione dei soli moduli, con { label, href } (menu.test.ts 42-105).
- Menu e caselle seguono gli stessi permessi: chi non può vedere una pagina non ha il collegamento in nessuno dei due posti.
- Caselle della pagina iniziale, «Scarica», «Attiva il modulo», «Esporta i dati» del negozio chiuso: dentro l'\<a> solo il testo, icona e spiegazione fuori.
- Avviso sul pagamento: \<section aria-label="Avviso sul pagamento"> nelle pagine, prima dell'h1, senza section annidate, frasi senza marcatori dentro, collegamento solo per il titolare.
- Esporta i dati: role="status" solo con un esito e con il testo subito dopo il marcatore; un solo modulo senza campi; nessun \<button> mentre è in preparazione; su un negozio aperto la pagina non contiene «cancellat»; «saranno cancellati il …» in un \<p> senza icona davanti; «pronta» solo nelle righe pronte.
- Tabelle vere, una \<tr> per voce, senza una seconda copia per il telefono. Nel Registro i \<details> servono solo per i dati prima e dopo.
- Nel Registro l'email sta in un pezzo solo, senza \<wbr> (provato che si romperebbe); così anche «tipo id» e data con ora. Nella pagina dei membri il \<wbr> invece regge.
- «Stato: …», «Piano attuale: …», «Moduli attivi: …», ciascuno in un solo elemento. «Abbonati» non compare con un abbonamento attivo.
- Etichette dei dati fiscali uniche anche come sottostringa. «Bottega» solo nel nome del radio di Bottega.
- Nessuna casella in più nelle pagine: il menu da telefono non usa una casella nascosta né un \<details> con il nome del negozio.
- Sul negozio chiuso e su /n un solo mailto dell'assistenza, con l'indirizzo come testo. Dei link legali la prima copia nell'HTML è visibile.
- Niente maiuscolo via CSS sui testi letti con innerText: ruolo, condizioni, chiave segreta.
- Carattere e icone sotto src/, con url() relativo o in linea. Niente public/: non entra nell'immagine e il proxy la riscrive. CSP e matcher del proxy non cambiano; niente \<script> senza nonce.
- Le pagine restano leggibili e sicure senza CSS e senza JavaScript (forms-before-hydration.spec.ts).
- Membri: un \<li> per membro senza \<li> annidati; ruolo e stato scritti una volta sola fuori dai moduli; nessun comando sui disattivati; tre opzioni di ruolo; messaggio nello stesso \<li>, in role="status", fuori dal riquadro; nessuna etichetta «Ruolo» esatta nell'elenco.
- Azioni sui membri: stessi nomi (changeMemberRole, deactivateMember) e stessi campi (membershipId, role); refresh() una volta al successo, mai in caso di errore.
- membersPageState, esito di resolveShopAccess e decisione d'accesso sono confrontati per intero: un campo in più va deciso insieme al test.
- «Invito inviato a {email}.» con il punto, in un solo role="status"; dopo l'invio il modulo resta usabile.
- /n: il collegamento di un negozio ha per testo solo il nome. /attiva-accesso: un solo pulsante «Esci». /sicurezza: tre \<section aria-labelledby>, elenchi senza \<li> annidati. Chiave segreta a gruppi di quattro con uno spazio.
- La pagina non trovata della radice non ha collegamenti: niente menu nel layout radice.
- pnpm lint comprende `prettier --check .` (package.json:18): anche i CSS vanno formattati.

## Note

- Totale: 64 gruppi. 10 si rompono, 13 dipendono da una scelta, 41 reggono. I 10 che si rompono sono in tre file: module-access.test.ts (yoo), shop-access.spec.ts ed exports.spec.ts (joo).
- Nessun test del progetto è stato eseguito: i file sono stati letti. «Provato» vuol dire provato fuori dal progetto: selettori sulle pagine della proposta con Chromium 1280×720; una piccola app con Next 16.4.6 e la stessa riscrittura del proxy; espressioni dei test su nomi e testi. Nessun file del progetto è stato cambiato.
- Postazioni, ricavate da git log e docs/due-postazioni.md. joo: shop-access.spec, shop-selector.test, shop-members.test, integration shop-access.test, access-boundary.test, unit/server/auth/access.test (ACC-T05); auth-factors.spec (ACC-T03); login-limits-passkey.spec, password-reset.spec (ACC-T04); security-page.spec (ACC-T04b); invites.spec (ACC-T06); forms.test, forms-before-hydration .spec e .test (ACC-T08); exports .spec e .test, exports-view.test, shop-audit-page.test, shop-audit-view.test (OPS-T08); billing-checkout.spec, billing-pages.test (BIL-T06); billing-notice.test (BIL-T07); invoices-page.test (BIL-T11); dockerignore.test (FON-T06); fixtures/admin-views.ts (ADM-T03).
- yoo: module-access.test, menu.test (MOD-T03); cookies.spec, security-headers .spec e .test (OPS-T09); proxy.test (NEG-T04, OPS-T09); terms.spec, terms-access.test, legal-pages.test (OPS-T11); layout-sentry.test (OPS-T04); tutto tests/e2e/collaudo (COL-T01).
- Anche src/app/x-*, il layout radice, src/modules e src/server/auth sono di joo. Serve quindi un'eccezione pianificata, che scrive l'utente in docs/due-postazioni.md: se i compiti sono di joo, per module-access.test.ts e menu.test.ts (ed eventualmente terms.spec.ts e layout-sentry.test.ts); se sono di yoo, per quasi tutto il resto.
- PROVATO, importante: dopo un'azione server con il solo redirect il menu nel layout resta vecchio, fino al ricaricamento a mano. Con revalidatePath('/x-gestione/[slug]', 'layout') o refresh() prima del rimando si aggiorna. Riguarda il cambio del proprio ruolo (membri/actions.ts) e l'accettazione delle condizioni (condizioni/actions.ts:23). docs/verifiche-anticipate/mod-t03.md, punto 7, dice che basta redirect: va corretto.
- PROVATO: usePathname() nel layout dà l'errore di idratazione #418, per la riscrittura del proxy. useSelectedLayoutSegment() no: va bene per segnare la voce corrente.
- Testi che oggi dicono il contrario delle decisioni: specs/03-accesso-ruoli.md:194 («Disattiva» senza conferma); specs/04-moduli.md:74, note (7) e (12) (menu solo con moduli); specs/05-abbonamenti-stripe.md:673, punto 5; commenti in src/modules/menu.ts 1-8, src/app/x-gestione/[slug]/layout.tsx 1-8, membri/members-list.tsx 2-5.
- Scelte da scrivere nella specifica: \<details> o pulsante con aria-expanded; che cosa mostra il layout a chi è rifiutato, sul negozio chiuso e con condizioni da accettare; da dove vengono numero di negozi e «(tu)»; revalidatePath o refresh; menu e h1 quando i moduli avranno il menu (x-negozio-sei.html toglie le sei voci dal menu e mette «Gestione»); aspetto del secondo passo del login; barra su /n e /sicurezza; tabelle sul telefono.
- Prove nuove consigliate: menu per ruolo; «I tuoi negozi» assente con un solo negozio; menu aggiornato dopo il cambio del proprio ruolo e dopo le condizioni; «Annulla» non manda nulla; un doppio tocco su «Disattiva» non salta la conferma; conferma con il nome della persona; menu da telefono (nessuna prova di oggi usa uno schermo piccolo).
- Le prove del collaudo non girano in CI (playwright.config.ts esclude **/collaudo/**): una rottura lì si vede solo quando si lanciano a mano in produzione.
- Non toccati: routing, rate-limit, origin-check, auth-origin-check, shop-placeholder; le prove del pannello (admin*.spec, tests/unit/app/x-admin, cookies.spec.ts 209-229, exports.spec.ts 649-739), purché il pannello non cambi.
