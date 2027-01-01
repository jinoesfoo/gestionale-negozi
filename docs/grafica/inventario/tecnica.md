# Inventario: i fatti tecnici

Le domande su Next.js, fogli di stile, carattere, politica di sicurezza e menu, con la prova di ogni risposta.

Scritto il 01/01/2027 leggendo il codice di `main` (`fea6ea5`), per scrivere `specs/11-grafica.md`. È una fotografia di quel giorno: i numeri di riga cambiano con il primo compito, quindi il piano di ogni compito li ricontrolla. Dove dice cose diverse dalla specifica, vale la specifica.

## 1. Un foglio CSS importato in un layout annidato vale solo per quel layout? Che cosa succede con \<Link> fra x-app e x-gestione? Il percorso vero cambia host? Quale layout e quale CSS ricevono not-found e forbidden?

Al caricamento intero sì: ogni pagina riceve solo i fogli dei layout che ha sopra (provato). Ma li ricevono TUTTE le pagine di quel layout, anche quelle non disegnate. In x-app: attiva-accesso, invito/[token], n, recupera-password (e [token]), sicurezza (e conferma/[token]). Nel gestionale: abbonamento, fatture, impostazioni, registro, esporta, chiuso, condizioni, 403 e 404.  

Con \<Link> fra le due aree il documento resta lo stesso: il layout radice è uno solo e l'host è sempre app.\<dominio>. Il proxy cambia solo il percorso interno; host e indirizzo del browser non cambiano. I fogli già caricati non si tolgono, si sommano. A parità di peso vince l'ultimo arrivato. Provato: /n è rosso; con \<Link> /n/uno diventa blu e i fogli sono 3; con \<Link> a /sicurezza resta blu; ricaricando torna rosso.  

Non c'è un lampo senza stile. Con il foglio nuovo rallentato di 1,5 s, la pagina nuova compare solo quando il foglio è arrivato (provato con \<Link> e con il 403).  

Pagine di errore, caso per caso:  
(a) Una pagina del negozio chiama notFound() o forbidden(): valgono [slug]/not-found.tsx e [slug]/forbidden.tsx, dentro il layout del gestionale, con menu e CSS.  
(b) Indirizzo che non esiste, anche sotto /n/\<slug>/: not-found della radice, solo layout radice, nessun CSS.  
(c) Una pagina di x-app chiama notFound() (oggi solo n/page.tsx:17): not-found della radice, senza layout di x-app e senza CSS. Con un not-found.tsx dentro x-app avrebbe layout e CSS, ma gli indirizzi inesistenti andrebbero comunque alla radice (provato con una terza area).  
(d) Prodotto, pannello e siti dei negozi: nessun foglio.  
Nei casi (a) e (c) lo stato HTTP è giusto, ma il corpo dell'HTML è vuoto: la pagina la disegna il JavaScript, e senza JavaScript lo schermo è bianco. Lo fa Next; suppongo che sia così già oggi nell'app vera. Nel caso (b) il testo è già nell'HTML.

**Prova.** Esperimento: (prova non conservata), sezioni 1, 1b e 4. Fogli lenti: (prova non conservata)  
Documentazione in node_modules/next/dist/docs/01-app/: 01-getting-started/11-css.md:294 (i fogli non si tolgono navigando) e 456-458 (l'ordine può cambiare fra sviluppo e build); 03-api-reference/03-file-conventions/layout.md:24 e 142-145 (solo con più layout radice il caricamento è intero); 03-api-reference/03-file-conventions/not-found.md:137-138 (gli indirizzi senza pagina vanno al not-found della radice).  
Codice: src/proxy.ts:217-227 (app), 211-216 e 229-239 (altri host). \<Link> fra le aree: src/app/x-app/n/page.tsx:39; src/app/x-gestione/[slug]/layout.tsx:25, forbidden.tsx:10 e not-found.tsx:11 nella stessa cartella.

**Per la specifica.** - Un solo foglio comune, importato dai due layout. Next lo pubblica in un pezzo a sé, caricato una volta sola (misurato), e l'ordine non conta più. Le regole di una sola area stanno sotto la classe del contenitore di quell'area.
- Classi su un \<div> contenitore dentro il layout, mai su \<body>.
- Mai due fogli con valori diversi per gli stessi elementi.
- Lo stile.css approvato ha regole su html, body, h1, h2, p, ul, svg e a (prova non conservata:68-85). Cambiano anche le pagine non disegnate delle due aree: scriverlo e prevedere per loro uno stile di base.
- Un not-found.tsx in x-app oggi non serve: n/page.tsx:17 scatta solo se l'host non è app (src/server/auth/shop-selector.ts:29).
- Il 404 della radice resta senza stile: vale per ogni host, e tests/e2e/shop-access.spec.ts:518-526 lo vuole senza collegamenti.
- Test e2e: dalla pagina del negozio a Sicurezza e ritorno, con lo stesso aspetto. L'ordine dei fogli va controllato anche con next build.

## 2. Un @font-face con url() relativo esce sotto /_next/static/media e passa dal proxy e dalla politica di sicurezza? E un SVG scritto come data: in background-image?

Carattere: sì. Esce come /_next/static/media/SpaceGrotesk.092gko6h6levo.woff2 (nel CSS: ../media/…), 22.288 byte, uguale all'originale, tipo font/woff2, Cache-Control public, max-age=31536000, immutable. Risponde 200 su ogni host e non passa dal proxy (0 richieste viste dal proxy). La politica non ha font-src, quindi vale default-src 'self': il carattere si carica senza violazioni. Un carattere scritto come data: invece viene bloccato (provato).  

SVG come data: in background-image: passa, perché img-src ammette data:. Resta scritto com'è nel foglio, nessuna violazione (provato).  

Next non precarica questo carattere: lo fa solo con next/font. Con font-display: swap si può vedere per un attimo il carattere di ripiego.

**Prova.** src/proxy.ts:247 (il matcher salta /_next/static/); src/server/ops/security-headers.ts:71 e 77-86; Dockerfile:49 (copia .next/static nell'immagine); .dockerignore:4-5 (una cartella nuova come public/ va riammessa lì e copiata nel Dockerfile); node_modules/next/dist/server/app-render/get-layer-assets.js (precaricamento dei soli caratteri di next/font); esperimento: (prova non conservata), sezioni 2 e 4.

**Per la specifica.** - File del carattere e @font-face con url() relativo sotto src/ (per esempio src/stile/). L'indirizzo '../comuni/…' di stile.css:11 va cambiato.
- Niente public/: su app.\<dominio> il proxy riscrive in /x-app/… e darebbe 404 (src/proxy.ts:227). In più andrebbero cambiati .dockerignore e Dockerfile, che sono di yoo.
- Niente next/font: in Vitest next/font/local è un file vuoto e il layout non si disegna (provato: «f is not a function»).
- Nessuna modifica alla politica di sicurezza. Mai caratteri come data:. Le icone come SVG in linea o come data: vanno bene.
- Licenza del carattere accanto al file.

## 3. Un nuovo x-app/layout.tsx è ammesso dai test di architettura? Quali regole valgono per i layout? Il layout del gestionale può chiamare resolveShopAccess? Che cosa fa con chi non è membro, negozio chiuso, condizioni da accettare, negozio sospeso?

x-app/layout.tsx è ammesso: x-app non è uno dei due confini controllati, e il caso 1294-1298 lo accetta persino con Suspense. Provato su una copia con i file previsti (layout di x-app, layout del gestionale con resolveShopAccess, menu client, fogli CSS): 55 test verdi su 55. db-imports non l'ho potuto lanciare.  

Regole per layout.* e template.* sotto src/app/x-gestione/: mai la parola Suspense, nemmeno in un commento (vale anche per il layout radice); non importare né chiamare requireShopAccess, throwDenial, redirect, permanentRedirect, notFound, forbidden, unauthorized; niente import() che il rilevatore non riconosce.  

Sì, il layout può chiamare resolveShopAccess(await headers(), slug) e usare access.ok ? … : null (caso 1280-1287). Il terzo argomento è rifiutato (1620-1627): quindi niente action, allowClosed o allowTermsPending.  

resolveShopAccess restituisce il rifiuto e non lancia le funzioni di Next. Che cosa deve fare il layout:  
- non membro o negozio inesistente (not_found): nessuna voce del negozio, nemmeno il nome o «Panoramica». La pagina dà 404.
- senza sessione (unauthenticated), o titolare senza accesso forte (strong_auth_required): nessuna voce. La pagina rimanda ad /accedi o ad /attiva-accesso.
- negozio chiuso (shop_closed): nessuna voce del negozio. La pagina rimanda a /n/\<slug>/chiuso. Su /chiuso ed /esporta il layout non ha nemmeno il nome del negozio: lo scrive la pagina.
- condizioni da accettare (terms_required): nessuna voce del negozio. La pagina rimanda a /n/\<slug>/condizioni.
- negozio sospeso: non è un rifiuto. Menu normale; lo stato sta in ctx.shop.status e l'avviso lo mettono le pagine.
Motivo: quello che scrive il layout arriva al browser anche nelle risposte 404, 403 e 307. «Sicurezza» ed «Esci» possono restare sempre: non dicono niente del negozio.

**Prova.** tests/architecture/access-boundary.test.ts:50-56 (regole), 152-153 (i due confini), 973-1022 e 1045-1049 (codice), 1280-1287, 1294-1298, 1620-1627 (casi). src/server/auth/access.ts:98-106 (contesto), 125-148 (ordine delle decisioni), 206-215 (dove rimanda la pagina), 417-462 (resolveShopAccess). src/app/x-gestione/[slug]/layout.tsx:4-7 (che cosa il layout non deve fare). Prove: cartelle (prova non conservata) (file previsti) e (prova non conservata) (nomi vietati, 7 violazioni attese e ottenute).

**Per la specifica.** - Il layout chiama una funzione nuova accanto a src/modules/menu.ts, che usa resolveShopAccess e dà le voci per ruolo. shopMenu resta com'è.
- L'elenco delle sei pagine oggi sta in src/app/x-gestione/[slug]/page.tsx:14-21, e un page.tsx non può esportarlo. Spostarlo in un modulo comune, usato da menu e caselle.
- Voci per ruolo (src/server/auth/permissions.ts:26-37): titolare tutte e sei; responsabile Membri e Impostazioni; contabile Fatture ed Esporta i dati.
- «I tuoi negozi» solo con più negozi: il contesto non dice quanti sono. Le righe si leggono già (access.ts:430-432): aggiungere un campo con il numero, contando solo i ruoli di isShopRole, come fa shop-selector.ts:38-40. Da decidere: con negozio chiuso o condizioni da accettare il layout riceve un rifiuto senza contesto, quindi lì la voce sparirebbe, mentre oggi c'è sempre. Per tenerla, il numero va restituito anche con il rifiuto.
- Vietati sotto x-gestione (provati): CSS fuori da [slug]/, page.css, page.module.css, loading.*, icon.tsx, generateMetadata, e cache(resolveShopAccess) scritto fuori da access.ts. Dentro [slug]/ vanno bene gestionale.css, shop-menu.tsx e icons.tsx.
- Il layout di x-app viene eseguito anche durante next build (visto nel build di prova): non deve leggere ambiente o database.
- Test da cambiare, di yoo: tests/integration/app/module-access.test.ts:604-612 e 624-629. Il caso 614-622 resta, tranne il collegamento «I tuoi negozi» a chi non è membro.

## 4. Quante volte si esegue resolveShopAccess se lo chiamano layout e pagina? È memorizzato per richiesta? Quante query fa? Il layout si riesegue con \<Link>? Come si aggiorna il menu dopo un cambio di ruolo?

Due volte al caricamento intero: una per il layout, una per la pagina. Non c'è memoria per richiesta: in src/ non c'è nessuna chiamata a cache() di React.  

Query per ogni chiamata, con sessione valida e negozio aperto (contate leggendo il codice, non misurate): 13 istruzioni, di cui 9 SELECT. Sono 4 SELECT per la sessione (due letture, ciascuna di session e user); poi BEGIN, set_config, shops_for_user(), shop_touch_activity(), COMMIT; poi BEGIN READ ONLY, set_config, condizioni, COMMIT. Layout e pagina insieme: 26. Le scritture dell'ultima attività (sessione e negozio) avvengono al massimo una volta al minuto.  

Con \<Link> il layout NON si riesegue (misurato: il clic su Fatture esegue solo la pagina). Il costo doppio si paga solo al caricamento intero, con refresh() o revalidatePath in un'azione e con router.refresh().  

Memoria (misurato): con cache() di React layout e pagina fanno 1 lettura, senza ne fanno 2. Una WeakMap con chiave gli header invece sbaglia: dopo un'azione con refresh() restituisce il ruolo vecchio.  

Menu dopo un cambio di ruolo (misurato):  
- azione con refresh(): menu aggiornato nella stessa risposta;
- revalidatePath('/x-gestione/[slug]', 'layout'): uguale, ma rifà anche i precaricamenti;
- azione senza niente: menu vecchio;
- solo redirect(): menu aggiornato, ma perché Next ripiega su un caricamento intero. La sua richiesta interna va a localhost e il proxy, che guarda l'host, non la porta al gestionale;
- router.refresh(): rilegge layout e pagina.
Se il ruolo lo cambia un'altra persona, il menu resta vecchio fino a una ricarica (dedotto: il layout non si riesegue). Le pagine rispondono comunque 403.

**Prova.** src/server/auth/access.ts:407-415 e 418-462; src/modules/access.tsx:4-6 (perché lì c'è una WeakMap e non cache()); src/server/auth/session-policy.ts:93-94, 354-369, 473-476, 540-550; src/server/db/context.ts:202-218; drizzle/0017_shop_access.sql:42-49 (una scrittura al minuto); lettura della sessione in node_modules/better-auth/dist/api/routes/session.mjs e dist/db/internal-adapter.mjs:416-423 (installata 1.7.31).  
Documentazione in node_modules/next/dist/docs/01-app/03-api-reference/: 03-file-conventions/layout.md:152-154; 05-config/01-next-config-js/staleTimes.md:35.  
Rimando delle azioni in node_modules/next/dist/: server/lib/start-server.js:281; server/app-render/action-handler.js:266-304 e 868; client/components/router-reducer/reducers/server-action-reducer.js:248-279.  
Misure: (prova non conservata), sezioni 3, 5 e 6, e prova2.mjs nella stessa cartella.

**Per la specifica.** - Il costo doppio è accettabile: si paga ai caricamenti interi, non a ogni cambio di pagina. La memoria per richiesta è facoltativa.
- Se si fa: cache() di React dentro src/server/auth/access.ts (altrove il test di architettura la rifiuta), e solo sulla lettura comune (sessione, righe dei negozi, condizioni), perché la pagina passa action e il layout no. Mai una WeakMap sugli header.
- Chiamare refresh() prima di redirect() in src/app/x-gestione/[slug]/membri/actions.ts:39 e in condizioni/actions.ts:23 della stessa cartella. Oggi il menu si aggiornerebbe solo grazie al ripiego di Next. Provato refresh() più redirect(): il menu è giusto.
- membri/actions.ts:40 e impostazioni/actions.ts:27 hanno già refresh().
- Test e2e: il titolare cambia il proprio ruolo e il menu perde subito le voci.
- Layout e pagina possono tenere due connessioni insieme (suppongo). Il pool ne ha 20 in produzione (src/server/db/client.ts:10).

## 5. Come sa il menu quale voce è aperta: useSelectedLayoutSegment() contro usePathname(), e che cosa succede nei test di Vitest senza Next?

useSelectedLayoutSegment(), in un componente client dentro [slug]/layout.tsx: null sulla pagina iniziale, 'membri' su Membri, 'fatture' su Fatture (provato). Su una pagina 403 o 404 del gestionale dà il segmento della pagina chiesta (provato). Nelle sottopagine resta il primo livello (documentazione).  

usePathname() dà l'indirizzo pubblico (/n/uno/membri) sia nell'HTML del server sia nel browser: funziona anche con la riscrittura del proxy (provato). L'avviso della documentazione riguarda le pagine prerenderizzate, e qui sono tutte dinamiche. Però obbliga a togliere lo slug dal confronto.  

Tutti e due si aggiornano con \<Link>, anche se il layout non si riesegue (provato).  

In Vitest, senza Next, tutti e due restituiscono null senza errori (provato). useRouter() invece lancia «invariant expected app router to be mounted».

**Prova.** Esperimento: (prova non conservata), sezioni 1, 1b e 5 (righe «menu:»). Vitest: (prova non conservata) Documentazione in node_modules/next/dist/docs/01-app/03-api-reference/04-functions/: use-selected-layout-segment.md:50-61 e use-pathname.md:37. Errore di useRouter: node_modules/next/dist/client/components/navigation.js:148.

**Per la specifica.** - useSelectedLayoutSegment() e aria-current="page" sulla voce uguale al segmento; null vale Panoramica.
- Niente useRouter() nel menu: module-access.test.ts sostituisce solo next/headers, e il disegno del layout si fermerebbe con un errore.
- Nei test di Vitest la voce segnata è sempre Panoramica. La voce aperta si prova negli e2e.
- /sicurezza è una pagina di x-app: lì il menu del negozio non c'è, quindi «Sicurezza» non risulta mai aperta. Serve un modo per tornare al negozio.

## 6. Precaricamento di \<Link>: quante richieste fa la pagina iniziale con 14 collegamenti, in sviluppo e in produzione? Ha effetti sul limitatore, su last_activity o sul registro?

Produzione (misurato: titolare, 14 collegamenti, 8 indirizzi diversi): 14 richieste dopo il caricamento. Sono i 7 indirizzi diversi dalla pagina aperta, due richieste ciascuno (albero dei percorsi e testata). Menu e casella con lo stesso indirizzo contano una volta. Con «I tuoi negozi» sarebbero 16; per responsabile e contabile 6 (calcolato).  

Sul server ogni richiesta esegue solo il proxy: nessun layout, nessuna pagina, nessuna lettura dell'accesso (misurato). Quindi nessun effetto su last_activity e sul registro. Il limitatore riguarda solo /api/auth, e nel Caddyfile non ci sono limiti. Per l'host app il proxy non fa query.  

Un clic dopo il precaricamento costa 1 richiesta. Dopo router.refresh() o revalidatePath i precaricamenti si ripetono.  

Sviluppo, e quindi test e2e: nessun precaricamento.  

I collegamenti non visibili (menu chiuso sul telefono) non si precaricano finché non compaiono: lo dice la documentazione, non l'ho provato.

**Prova.** Esperimento: (prova non conservata), sezione 5. Codice di Next in node_modules/next/dist/: client/components/links.js:218 (fuori dalla produzione non precarica); server/app-render/walk-tree-with-flight-router-state.js:86-114 (solo l'albero, nessun componente). Documentazione in node_modules/next/dist/docs/01-app/: 02-guides/prefetching.md:31-37 e 59-64; 03-api-reference/02-components/link.md:298. Progetto: src/server/auth/rate-limit.ts:19 e 88-101; src/proxy.ts:217-227; infra/caddy/Caddyfile (nessun rate_limit).

**Per la specifica.** - Lasciare il comportamento predefinito di \<Link>: le richieste sono leggere. prefetch={false} le toglierebbe, ma non serve.
- Niente loading.* sotto x-gestione: il test di architettura lo vieta, e con un loading il precaricamento eseguirebbe anche i layout, quindi resolveShopAccess (documentazione).
- Un test e2e sui precaricamenti non vedrebbe niente, perché gli e2e girano in sviluppo.

## 7. Vitest con un import di CSS in un componente o in un layout funziona senza cambiare la configurazione? E tsc con import './stile.css'? E next typegen?

Vitest: sì, senza cambiare niente. Provati un layout con import '@/stile/stile.css' (il foglio approvato, con il carattere), un import relativo e un modulo CSS: 6 test verdi su 6 con le stesse opzioni del progetto unit.  

tsc: passa, perché next-env.d.ts porta i tipi di Next, che dichiarano *.css. Senza next-env.d.ts TypeScript 6 dà l'errore TS2882 (provato). Quel file è ignorato da git, ma lo crea next typegen, che pnpm typecheck lancia per primo.  

next typegen: riuscito con gli import di CSS.  

Attenzione: tsc non si accorge di un foglio che non esiste (uscita 0). Se ne accorgono Vitest e il build.  

prettier --check controlla anche i .css sotto src/: lo stile.css approvato, scritto compatto, va riformattato. ESLint non ha regole sui CSS.

**Prova.** vitest.config.ts:15-28; package.json:18 e 20; .gitignore:5; next-env.d.ts:1; node_modules/next/types/global.d.ts:27 e 45. Prove: (prova non conservata) (typegen, tsc, Vitest) e (prova non conservata) (tsc senza i tipi di Next).

**Per la specifica.** - Nessuna modifica a vitest.config.ts, tsconfig.json ed eslint.config.mjs.
- CSS scritto come lo vuole Prettier.
- In Vitest si controllano le classi nell'HTML, non l'aspetto: l'aspetto si prova negli e2e.
- Meglio classi normali: con i moduli CSS i nomi cambiano (per esempio _scheda_3a6a64) e nei test sono scomodi.

## 8. I test e2e girano con next dev o next start? axe-core o @axe-core/playwright sono già nel lockfile, e come dipendenza di chi?

next dev, con NODE_ENV=development. Solo il collaudo gira contro il sito vero.  

axe-core 4.14.0 è nel lockfile solo come dipendenza di eslint-plugin-jsx-a11y 6.10.2, a sua volta di eslint-config-next. Non è in package.json e dai test non si può importare: sta solo in node_modules/.pnpm. @axe-core/playwright non c'è.

**Prova.** playwright.config.ts:73 e 88-89; playwright.config.collaudo.ts:34-36; pnpm-lock.yaml:2383, 2998, 6550, 7095, 7171 e 7177.

**Per la specifica.** - Per i controlli automatici di accessibilità serve una dipendenza nuova di sviluppo: pnpm add -D @axe-core/playwright, con la rete. package.json e pnpm-lock.yaml sono condivisi fra le postazioni.
- Negli e2e, che girano in sviluppo, l'ordine dei fogli può essere diverso dalla produzione e i precaricamenti non ci sono.

## 9. Il titolo della scheda del browser (metadata): che cosa è ammesso sotto x-gestione e x-app?

Sotto x-gestione solo export const metadata statico, nelle pagine e nel layout (provato verde con un title.template nel layout). Vietati generateMetadata, generateViewport, generateStaticParams e i file icon, apple-icon, opengraph-image, twitter-image, sitemap, robots e manifest. Quindi con metadata il nome del negozio non può stare nel titolo. Sotto x-app nessun limite.  

Oggi in src/app non c'è nessun metadata: nessuna pagina ha un titolo.  

Misurato:  
- il modello del layout vale per le pagine delle sottocartelle, non per la pagina della stessa cartella: Panoramica prende title.default;
- con \<Link> il titolo cambia;
- su 403 e 404 del gestionale, dopo il JavaScript, resta il titolo della pagina chiesta, non quello scritto in forbidden.tsx o not-found.tsx.

**Prova.** tests/architecture/access-boundary.test.ts:50-52, 182-193 e 1157-1163. Documentazione: node_modules/next/dist/docs/01-app/03-api-reference/04-functions/generate-metadata.md:285-289. Titoli misurati: (prova non conservata), sezioni 1, 1b e 5. Ricerca di «metadata» nei file .tsx di src/app: nessun risultato.

**Per la specifica.** - metadata statico in ogni pagina delle due aree. Nei due layout title con default e template, per esempio '%s · Foondaco'.
- Panoramica: title.default, oppure il titolo intero nella sua pagina.
- Nessun metadata in forbidden.tsx e not-found.tsx di [slug]: non si vedrebbe. Il titolo delle pagine vietate resta quello della pagina chiesta: scriverlo.
- Nessun attributo nuovo su \<html>: tests/unit/app/layout-sentry.test.ts:41 cerca '\<html lang="it">'.
- Icona della scheda: oggi non c'è. /favicon.ico passa dal proxy ed è la pagina 404 (src/proxy.ts:245-247; tests/e2e/security-headers.spec.ts:32). Se serve, va decisa a parte.

## 10. «Esci»: come funziona oggi e che cosa serve per offrirlo nel menu del gestionale senza lasciare pagine visibili con «Indietro»?

Oggi SignOutButton sta in attiva-accesso/activation-panel.tsx e lo usa anche /sicurezza. Chiama authClient.signOut() e poi, in ogni caso, router.push('/accedi'). Ha due difetti:  
- se l'uscita non riesce, la pagina va lo stesso al login, ma la sessione è ancora valida;
- naviga con il router, quindi le pagine già viste restano nella sua memoria.

Misurato nell'app di prova:  
- uscita con router.push: «Indietro» due volte mostra Membri e la pagina iniziale con i dati, con 0 richieste al server;
- sessione chiusa stando su /sicurezza, dopo esserci arrivati con \<Link> dal negozio: «Indietro» mostra Membri con i dati, 0 richieste. Con «Sicurezza» nel menu questo giro diventa normale;
- uscita con window.location.assign o replace: «Indietro» torna al server, che rimanda ad /accedi.

Cache-Control: nell'app di prova, con lo stesso connection() nel layout radice, tutte le pagine hanno già private, no-cache, no-store, max-age=0, must-revalidate. Non va cambiato. Da solo però non basta: la memoria del router non lo guarda.  

Memoria del browser (bfcache): non provata, nella sandbox nessun browser ha dato un controllo valido. Con no-store e il cookie cancellato suppongo che la pagina non torni.  

Il modello giusto c'è già: il pulsante del pannello aspetta l'esito, mostra l'errore in un role="alert" e poi fa una navigazione completa. Gli manca solo useHydrated.

**Prova.** src/app/x-app/attiva-accesso/activation-panel.tsx:80-96 (router.push alla riga 90) e page.tsx:35 nella stessa cartella; src/app/x-app/sicurezza/security-panel.tsx:37 e 206; src/app/x-admin/(pannello)/sign-out-button.tsx:11-41; src/lib/use-hydrated.ts:10-16; src/app/layout.tsx:9. Codice di Next in node_modules/next/dist/: client/components/segment-cache/bfcache.js:96-105 (con «Indietro» la scadenza non conta); server/lib/cache-control.js:14-15. Misure: (prova non conservata), sezione 7, e prova3.mjs nella stessa cartella.

**Per la specifica.** - Un solo pulsante «Esci» comune, sul modello di quello del pannello: attesa, errore visibile, disabled finché la pagina non è pronta (useHydrated), poi window.location.assign verso /accedi.
- Usarlo nel menu e anche in /sicurezza e /attiva-accesso, al posto di SignOutButton. Altrimenti il giro negozio, Sicurezza, Esci, Indietro mostra i dati.
- Niente useRouter() nel pulsante: così il layout si disegna anche in Vitest.
- Test e2e: Esci dal menu e da Sicurezza, poi «Indietro» due volte, nessun dato del negozio.
- Facoltativo, non provato: un ascolto di pageshow che ricarica la pagina se torna dalla memoria del browser.
- tests/unit/app/x-app/forms-before-hydration.test.ts:6 e 240 importa SignOutButton da activation-panel: se il pulsante si sposta, il test va aggiornato.

## La prova con una piccola app

Riuscito. L'app di prova è in (prova non conservata), con lo stesso Next 16.4.6 (pacchetti copiati dal progetto). Ha un proxy con le stesse riscritture per host, lo stesso matcher e la stessa politica di sicurezza; un layout radice senza CSS; due aree con fogli diversi più uno comune; un carattere con url() relativo; pagine 403 e 404; azioni server; «Esci» in tre modi.  

Un solo next build, riuscito al primo tentativo. next start sulla porta 4599 è stato avviato e fermato dentro il comando di ogni prova, più volte sullo stesso build. Ho usato node:http al posto di fetch, perché serve scegliere l'header Host, e poi il Chromium senza finestra di Playwright.  

Risultati principali:  
- /accedi riceve 2 fogli (comune e accesso), /n/uno ne riceve 2 (comune e gestionale). Prodotto e 404 della radice: nessuno.
- Con \<Link> fra le aree i fogli si sommano (3) e vince l'ultimo; ricaricando tornano quelli giusti. Nessun lampo senza stile.
- Il carattere sta in /_next/static/media/, risponde 200 su ogni host e non passa dal proxy.
- Nessuna violazione della politica, tranne quella voluta del carattere scritto come data:.
- 403 e 404 chiamati da una pagina: stato giusto, corpo HTML vuoto senza JavaScript.
- 14 richieste di precaricamento, che eseguono solo il proxy.
- Il layout non si riesegue con \<Link>; con refresh() in un'azione il menu si aggiorna subito.
- «Indietro» dopo un'uscita con il router mostra i dati del negozio; dopo una navigazione completa no.

Uscita completa dei primi giri: (prova non conservata) Il terzo giro è (prova non conservata): l'uscita non è salvata, ma si può rilanciare.  

Limiti: non è l'app vera; niente next dev; niente database; memoria del browser non provata. Nel build gli import di CSS erano relativi: con l'alias @/ li ho provati solo in tsc, Vitest e test di architettura (nel build suppongo che sia uguale).

## Note

- con il solo redirect() il menu non resta vecchio, perché Next ripiega su un caricamento intero (misurato nell'app di prova; per la produzione vera lo suppongo dal codice). refresh() prima del rimando resta consigliato.
- il layout non chiama resolveShopAccess a ogni pagina, ma solo ai caricamenti interi e dopo un aggiornamento.
- Test e2e che si romperebbero con sei voci nel menu e nelle caselle (letti, non lanciati): tests/e2e/shop-access.spec.ts:323-326 e tests/e2e/exports.spec.ts:594-600 e 627-630. Cercano un solo collegamento per nome e ne troverebbero due. Correzione: cercare dentro main.
- Proprietà dei file (docs/due-postazioni.md:127-137). Di joo: src/app/x-*, layout radice, next.config, src/modules/, src/server/auth/ e le configurazioni di Vitest, ESLint e TypeScript. Di yoo: src/proxy.ts, src/server/ops/, infra/, Dockerfile, .dockerignore e i test di MOD-T03. ADM-T08 (joo, aperto) tocca /sicurezza.
- Non provati: l'app vera, next dev, il numero di query (contato leggendo), la memoria del browser, db-imports.test.ts.
