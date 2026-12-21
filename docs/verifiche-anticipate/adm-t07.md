# Verifiche anticipate di ADM-T07

Questo file contiene l'esito anticipato del punto da verificare di ADM-T07 sulle code di `pg-boss` lette dalla pagina Sistema (07, riga 53).

- **Quando:** 24/11/2026, su joo, senza compito aperto («Quando aspetti» di docs/due-postazioni.md).
- **Versioni controllate:** `pg-boss` 12.38.2 (installata, fissata in `package.json`) e 12.39.0 (pacchetto npm e sorgente al tag), identiche su questo punto. Per la sola `getQueueSize` anche 9.0.3, 10.0.0, 10.1.6, 11.0.0 e 12.38.1.
- **Come si usano:** il piano di ADM-T07 riporta gli esiti nella specifica e li ricontrolla sulla versione che installa; le correzioni proposte qui non sono ancora nella specifica.

## Riepilogo

| # | Punto | Riga | Esito | Per la specifica |
|---|---|---|---|---|
| 1 | Code della pagina Sistema: `getQueues()`, aggiornamento dei conteggi, `failedCount` | 07, 53 | Regge in parte: lettura e aggiornamento confermati; `failedCount` non è cumulativo | da correggere |

## Punti

### 1. Code della pagina Sistema: `getQueues()`, conteggi e `failedCount` <!-- 07:53c1 -->

**Domanda** (07, riga 53: «… `getQueueSize` non esiste in pg-boss 12.38.1; i conteggi li aggiorna il passaggio di monitoraggio del worker ogni `monitorIntervalSeconds`, predefinito 60 s …» e «… perché pg-boss espone solo il cumulativo `failedCount`». È un'affermazione scritta per una versione, senza segno [VERIFICA]). Con la versione installata la pagina Sistema può leggere le code con `getQueues()` o `getQueue(name)` (campi `queuedCount`, `activeCount`, `failedCount`)? `getQueueSize` manca davvero? Chi aggiorna i conteggi, e ogni quanto? `failedCount` è cumulativo, e quindi i falliti dell'ultima ora si contano su `pgboss.job`? La riga parla di 12.38.1; `package.json` fissa 12.38.2. La stessa query dei falliti serve a OPS-T04 (OPS-010).

**Esito.** Regge in parte. È sbagliata solo la parola «cumulativo» detta di `failedCount`. Il resto è confermato, con alcune precisazioni.

- *Lettura delle code.* `getQueues(names?, { limit, after })` e `getQueue(name)` esistono. Leggono le colonne di `pgboss.queue` così come sono, senza ricalcolarle. Restituiscono `queuedCount`, `activeCount` e `failedCount`, più `deferredCount`, `blockedCount`, `readyCount`, `totalCount`, i delta e `singletonsActive` (deprecato). `queuedCount` conta gli stati prima di `active`: `created` e `retry`, compresi differiti e bloccati. Senza nomi, `getQueues()` restituisce tutte le code in ordine di nome, al massimo 1000 se non si indica `limit`. Fra queste c'è la coda interna `__pgboss__send-it` del pianificatore.
- *`getQueueSize`.* Non esiste: è stata tolta in 11.0.0. Manca in 11.0.0, 12.38.1, 12.38.2 e 12.39.0. C'era fino alla 10.
- *Chi aggiorna i conteggi.* Li scrive `cacheQueueStats`, nel passaggio di monitoraggio. Il passaggio gira solo sulle istanze con `supervise: true`: nel progetto è il worker; l'app ha `supervise: false`. Il periodo è il maggiore fra `superviseIntervalSeconds` e `monitorIntervalSeconds` (60 s tutti e due), più la durata del passaggio, perché si misura da quando il passaggio ha registrato i suoi reclami. Il primo passaggio arriva circa 60 s dopo l'avvio del worker. Senza worker i valori restano fermi. Il freno per l'autovacuum rimanda il calcolo solo se dura più di circa 6 s.
- *Altri che scrivono i conteggi.* `getQueueStats(name)` li ricalcola e li riscrive se la cache ha più di un'ora (più di 60 s con `{ force: true }`), e anche per una coda mai contata. `deleteAllJobs()` senza nome, o su una coda partizionata, li azzera. `deleteAllJobs(name)` su una coda della tabella comune (tutte quelle del progetto), `deleteQueuedJobs`, `deleteStoredJobs`, `deleteJob` e `resume` correggono solo `totalCount` e `retained_count`: `queuedCount`, `activeCount` e `failedCount` restano quelli dell'ultimo passaggio.
- *`failedCount`.* Non è un totale cumulativo. Conta i lavori `failed` ancora nella tabella: i tipi di `pg-boss` lo chiamano «rolling count of recent failures, not an all-time total». Un fallito esce alla manutenzione dopo `completed_on` + `deleteAfterSeconds` (predefinito 7 giorni). La manutenzione gira ogni `maintenanceIntervalSeconds` (predefinito 1 giorno): la finestra va quindi da 7 a circa 8 giorni. `failedDelta` (i falliti fra due passaggi) si registra solo con `persistQueueStats`: predefinito `false`, e il progetto non lo attiva.
- *Falliti dell'ultima ora.* Serve davvero la query su `pgboss.job`, e funziona: `completed_on` diventa `job_now()` quando il lavoro passa a `failed`. `boss.getDb()` esiste.
- *Età dei conteggi.* `getQueues()` non restituisce `monitor_on`, il momento in cui i conteggi sono stati scritti. Non lo dicono nemmeno i suoi `deltaOn` e `updatedOn`: `deltaOn` si muove solo con `persistQueueStats`, `updatedOn` segue le modifiche alla definizione della coda. `monitor_on` lo restituisce `getQueueStats(name)`, come `capturedOn`.
- *12.39.0.* Su tutto questo non cambia nulla rispetto a 12.38.2.

**Prove.**

- `pg-boss@12.38.2:dist/index.d.ts:79-81` e `:120`: firme di `getQueues(names?, options?)`, `getQueue(name)`, `getQueueStats(name, options?)` e `getDb()`.
- `pg-boss@12.38.2:dist/plans.js:1596-1647` (`getQueues`): legge `q.queued_count`, `q.active_count`, `q.failed_count`, `q.delta_on` e `q.updated_on` dalla tabella `queue`, con `ORDER BY q.name` e senza `monitor_on`. `dist/manager.js:2449-2473` la esegue così com'è.
- `pg-boss@12.38.2:dist/attorney.js:575-579` (`LIST_LIMIT_DEFAULT = 1000`); `dist/timekeeper.js:13` e `:291` (`SEND_IT: '__pgboss__send-it'`, creata dal pianificatore).
- Note di rilascio di 11.0.0, https://github.com/timgit/pg-boss/releases/tag/11.0.0: «Similarly, `getQueueSize(name)` has been removed. […] a new function was added just for this purpose, `getQueueStats(name)`.»
- Pacchetti npm, file `.js` e `.d.ts`: `getQueueSize` compare in 9.0.3, 10.0.0 e 10.1.6; nessuna occorrenza in 11.0.0, 12.38.1, 12.38.2 (installato) e 12.39.0.
- `pg-boss@12.38.2:dist/boss.js:150-152` (il temporizzatore di `superviseIntervalSeconds` nasce solo con `supervise`), `:313` (il periodo riparte da `onClaimsSettled`), `:329-347` (`#monitor`), `:346` («A pass needs both timers, so passes are as far apart as the longer of the two»), `:428` (manutenzione ogni `maintenanceIntervalSeconds`).
- `pg-boss@12.38.2:dist/attorney.js:413` (`supervise` predefinito `true`), `:663` (`superviseIntervalSeconds` 60), `:666` (`maintenanceIntervalSeconds`, 24 ore), `:669` (`monitorIntervalSeconds` 60).
- `pg-boss@12.38.2:dist/plans.js:4223` (`queued` vale `j.state < 'active'`), `:4314-4316` (conteggio di `queuedCount`, `activeCount` e `failedCount` sui lavori), `:4438-4448` (`cacheQueueStats`: `failed_count = …` e `monitor_on = job_now()`), `:1379-1380` (freno: «At the default 60s naptime this is 6s»).
- `pg-boss@12.38.2:dist/manager.js:150-154` (`QUEUE_STATS_CACHE_TTL_SECONDS = 60 * 60`, `QUEUE_STATS_FORCE_TTL_SECONDS = 60`) e `:2699-2730` (`getQueueStats`: dà la cache se è abbastanza recente, altrimenti ricalcola; una coda mai contata si ricalcola).
- `pg-boss@12.38.2:dist/manager.js:2585-2600` (`deleteAllJobs`: `zeroQueueStats` solo senza nome o con `partition`, altrimenti `#deleteInBatches`) e `:2544-2569` (`#deleteInBatches` chiama `reduceRetainedCount`); `dist/plans.js:3803-3810` (`reduceRetainedCount` tocca solo `retained_count` e `total_count`).
- `pg-boss@12.38.2:dist/types.d.ts:934-937` (`failedCount`: «Failed jobs still retained in the table. […] a rolling count of recent failures, not an all-time total») e `:162-168` (`persistQueueStats`, `@default false`).
- `pg-boss@12.38.2:dist/plans.js:85-88` (`deletion_seconds: SEVEN_DAYS`), `:3692` (si cancella quando `completed_on + deletion_seconds` è passato), `:3051-3053` (`completed_on` diventa `job_now()` quando non restano tentativi, cioè quando il lavoro passa a `failed`).
- `pg-boss@12.38.2:dist/plans.js:3909-3912` e `:3972` (`delta_on` lo muove solo un passaggio che conta), `:1586` (`updated_on` in `updateQueue`), `:2060` (`monitor_on as "capturedOn"`).
- Sorgente su GitHub al tag 12.38.2, riletto dal verificatore: `pg-boss@12.38.2:src/manager.ts:3118-3138` (`deleteAllJobs`), `src/plans.ts:4160-4166` (`reduceRetainedCount`), `src/plans.ts:4034-4039` (cancellazione), `src/claimTimer.ts` (`start()` aspetta un intervallo intero prima del primo passaggio).
- https://github.com/timgit/pg-boss/blob/12.38.2/docs/api/queues.md righe 249 («Each monitor pass updates the counts, every `monitorIntervalSeconds`»), 256 (`failedCount`: «a rolling count of recent failures rather than an all-time total»), 263 (i delta si registrano solo con `persistQueueStats`) e 265 («`failedDelta` is not the change in `failedCount`, which also falls as retention deletes failed jobs»). Al tag 12.39.0 le stesse frasi stanno due righe più in basso.
- https://github.com/timgit/pg-boss/blob/12.38.2/docs/api/constructor.md righe 162-199 (`supervise`, `superviseIntervalSeconds`, `monitorIntervalSeconds` e i loro predefiniti).
- Differenze fra i pacchetti npm 12.38.2 e 12.39.0: `dist/boss.js` identico; nessuna modifica a `getQueues`, `getQueueStats`, `cacheQueueStats`, `deleteAllJobs` né a `QueueResult`.
- Progetto: `src/server/jobs/boss.ts:11` (app: `supervise: false, schedule: false`) e `:19` (worker: `supervise: true, schedule: true, monitorIntervalSeconds: 60`). In `src/server/jobs/queues.ts` nessuna coda ha `partition`.

**Verifica indipendente.** Smentito su una frase secondaria della risposta, e risolto così. Il verificatore ha confermato tutto ciò che entra nella specifica: la correzione di «cumulativo», la nota d'esito e le cose da fare. Ha smentito solo una frase della prima risposta, «`deleteAllJobs` azzera i conteggi»: è vero solo senza nome o su una coda partizionata. La risoluzione ha riletto `dist/manager.js:2585-2600` e gli ha dato ragione. Ha accolto anche la sua precisazione sulla finestra di `failedCount` (da 7 a circa 8 giorni). Ha aggiunto che `deltaOn` e `updatedOn` non sono l'età dei conteggi.

**Per la specifica.** Da correggere, in 07 §Letture e scritture, Pagina Sistema (riga 53). Sostituire «perché pg-boss espone solo il cumulativo `failedCount`» con:

> perché `failedCount` conta i lavori `failed` ancora conservati nella tabella (una finestra mobile di `deleteAfterSeconds`, predefinito 7 giorni, fino a circa 8 con la manutenzione giornaliera: non è un totale cumulativo né un conteggio dell'ultima ora), e `failedDelta` si registra solo con `persistQueueStats`, che il progetto non attiva

Poi aggiungere la nota d'esito:

> Ricontrollato (24/11/2026; pg-boss 12.38.2 installato e 12.39.0, identici su questo punto; `getQueueSize` controllato anche su 12.38.1):
> - `getQueues(names?, { limit, after })` e `getQueue(name)` restituiscono `queuedCount` (created e retry, compresi i differiti), `activeCount` e `failedCount`.
> - `getQueueSize` è stata tolta in 11.0.0.
> - I conteggi sono colonne di `pgboss.queue`. Li scrive il passaggio di monitoraggio, solo sulle istanze con `supervise: true` (qui il worker).
> - Il passaggio gira ogni max(`monitorIntervalSeconds`, `superviseIntervalSeconds`), entrambi 60 s, più la sua durata. Il primo arriva circa 60 s dopo l'avvio del worker; senza worker i valori restano fermi.
> - `getQueues()` non dice quando i conteggi sono stati scritti: i suoi `deltaOn` e `updatedOn` non ne sono l'età. Il momento (`monitor_on`) lo dà `getQueueStats(name)` come `capturedOn`; ma quella funzione, se la cache è più vecchia di un'ora, ricalcola e riscrive da sé i conteggi.
> - `getQueues()` senza nomi comprende anche la coda interna `__pgboss__send-it`.

**Resta da fare nel compito.** Nel piano di ADM-T07:

- riportare nella specifica la correzione su `failedCount` e la nota d'esito;
- decidere se la pagina mostra l'età dei conteggi. In `getQueues()` non c'è. Si può avere da `capturedOn` di `getQueueStats(name)`, che però con la cache più vecchia di un'ora ricalcola; oppure leggendo `monitor_on` di `pgboss.queue` con `boss.getDb()`;
- decidere se filtrare le code `__pgboss__` oppure passare a `getQueues()` i nomi di `QUEUES`;
- allineare con 05 riga 156 e con OPS-T04 (OPS-010) la query dei falliti dell'ultima ora. La 05 riga 156 dice che senza worker i conteggi restano fermi: è vero per `getQueues()`, non per `getQueueStats()`;
- se il piano installa una versione diversa da 12.38.2, ricontrollare.

## Altre scoperte

- **05, riga 156.** La frase «senza worker in esecuzione restano fermi» vale per `getQueues()` e `getQueue()`, che la riga nomina. Non vale per `getQueueStats(name)`: chiamata dall'app, con la cache più vecchia di un'ora ricalcola e riscrive i conteggi da sé. Prove: `pg-boss@12.38.2:dist/manager.js:2699-2730` e `:150-154`. Conta per ADM-T07 se la pagina usa `getQueueStats` per l'età dei conteggi; è già fra le cose da fare qui sopra.
- **`pg-boss` 12.39.0.** Per quello che usa la pagina Sistema non cambia nulla: `getQueues`, `getQueue`, `getQueueStats`, il monitoraggio (`dist/boss.js` identico) e i predefiniti di 60 s (differenze fra i pacchetti npm 12.38.2 e 12.39.0). Le altre novità (scelta del lavoro nelle code singleton, ordine delle righe in `insert()`, cambio d'ora delle pianificazioni cron) riguardano altri compiti. Se il piano passasse a 12.39.0, lo schema salirebbe alla versione 47 (colonna `sent_on` in `pgboss.schedule`, `migrationStore.js`); la migrazione la fa `start()` della prima istanza che parte, app o worker: tutte e due hanno `migrate` attivo per impostazione predefinita. Prove: note di rilascio di 12.39.0 (voci #1005, #1015 e #1007) e differenze fra i pacchetti npm.
