import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopOwnerContacts } from '@/server/db/shop-owners';
import type { PurgeSubscription, ShopToPurge } from '@/server/db/shop-purge';
import {
  PURGE_NOTICE_DAYS,
  type PurgeFailure,
  runShopsPurge,
  SHOPS_PURGE_CRON,
  SHOPS_PURGE_QUEUE,
  type ShopsPurgeDeps,
  shopsPurgeJob,
} from '@/server/jobs/shops-purge';

// Il lavoro `shops.purge` (05 BIL-013 e §Lavori periodici; note del piano di BIL-T09, decisioni 1, 2, 4, 12 e 13, e
// scelte e revisione della fase codice). Ogni giorno alle 3:00 di Roma legge l'indirizzo degli avvisi
// (ADMIN_ALERT_EMAIL) prima delle righe di shops_to_purge(3) (02), che prenota gli avvisi: senza indirizzo, mancante o
// vuoto, il giro si ferma prima di prenotarli, senza email né cancellazioni. Se la lettura delle righe fallisce, il
// lavoro fallisce con quell'errore, senza email, liberazioni né cancellazioni. Per le righe `notify` legge nome,
// sottodominio e titolari attivi del negozio e accoda un'email `shop-purge-notice` per titolare ({ shopName, purgeOn,
// shopUrl }, con il link https://app.<dominio>/n/<sottodominio> di loginHosts, come modules.trialReminders) e poi
// l'avviso `shop-purge-alert` di tipo purge_notice ad ADMIN_ALERT_EMAIL. La prima di queste email che non si accoda
// ferma gli invii di quel negozio (niente email ai titolari successivi né avviso purge_notice) e libera subito l'avviso
// del negozio, prima della riga dopo (shops_purge_notice_release, decisione 2), così si riprova la notte dopo. Si
// libera solo un avviso non accodato: un negozio da cancellare non riuscito tiene il suo avviso e si riprova la notte
// dopo senza un avviso nuovo. Per le righe da cancellare controlla prima la riga di subscriptions (decisione 4: un
// abbonamento non nullo e non canceled né incomplete_expired ferma il negozio), poi cancella tutte le versioni dei file
// sotto shops/<id>/ e solo dopo chiama purge_shop (se i file non si cancellano il database non si tocca). Un negozio
// non riuscito non ferma gli altri; alla fine, se qualcosa non è riuscito, un solo avviso purge_failed con
// { shopId, step, code } di ogni errore e l'errore del lavoro, con il numero degli errori e senza id (decisione 13).
// Il codice d'errore è la proprietà `code` se è un testo fatto di lettere, cifre, «_», «.» e «-», da 1 a 64 caratteri;
// altrimenti il nome dell'errore, con la stessa regola; altrimenti unknown, anche per un valore lanciato che non è un
// oggetto (un testo, null). Lo stato di un abbonamento che ferma la cancellazione passa con la stessa regola,
// altrimenti unknown. Il log del lavoro (00 §4.2, decisione 12) ha una riga con solo passo e codice per ogni negozio
// non riuscito, e una con il solo codice se l'avviso purge_failed non si accoda o se le righe non si leggono; l'id di
// un negozio compare solo nella riga di un avviso non accodato e non liberato (R2-2), con il codice della liberazione
// e l'invito ad azzerare purge_notice_sent_at; mai messaggi, nomi, sottodomini o indirizzi. OPS-T08 (05 BIL-013;
// 08 §Esportazione; note del piano di OPS-T08, decisione 9) aggiunge due regole: un negozio da cancellare con
// `hasActiveExport` vero (un'esportazione queued o running dell'ultimo giorno) quel giorno non si tocca (né
// abbonamento, né file, né database, nessuna email), non conta né fra i cancellati né fra i non riusciti e si riprova
// la notte dopo, mentre una riga da avvisare si avvisa comunque; e dopo purge_shop la cancellazione dei file sotto
// shops/<id>/ si ripete una volta (deleteFiles una seconda volta), per un'esportazione caricata durante la
// cancellazione. Se la seconda cancellazione non riesce, il negozio è già cancellato dal database (conta fra i
// cancellati) e finisce anche nell'avviso purge_failed con il passo files e il codice dell'archivio. Qui ogni
// dipendenza è finta; le predefinite (shopsToPurge,
// shopOwnerContacts, releasePurgeNotice, shopSubscriptionForPurge, purgeShop, deleteAllVersions con l'archivio delle
// variabili S3_*, ADMIN_ALERT_EMAIL, PUBLIC_BASE_DOMAIN) si provano con i moduli sostituiti da vi.mock. Il percorso
// vero, sul database e sull'emulatore S3, lo prova tests/integration/worker/shops-purge-job.test.ts.

const db = vi.hoisted(() => ({
  shopsToPurge: vi.fn<(noticeDays: number) => Promise<ShopToPurge[]>>(),
  releasePurgeNotice: vi.fn<(shopId: string) => Promise<void>>(),
  shopSubscriptionForPurge: vi.fn<(shopId: string) => Promise<PurgeSubscription | null>>(),
  purgeShop: vi.fn<(shopId: string) => Promise<void>>(),
}));
const shopOwnerContacts = vi.hoisted(() => vi.fn<(shopId: string) => Promise<ShopOwnerContacts>>());
const createStorage = vi.hoisted(() => vi.fn<(config: unknown) => unknown>());
const deleteAllVersions = vi.hoisted(() =>
  vi.fn<(storage: unknown, prefix: string, options?: unknown) => Promise<{ deleted: number }>>(),
);
// vi.mock sale in cima al file, prima degli import: il lavoro riceve le funzioni finte come dipendenze predefinite.
vi.mock('@/server/db/shop-purge', () => db);
vi.mock('@/server/db/shop-owners', () => ({ shopOwnerContacts }));
vi.mock('@/server/storage/s3', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createStorage,
}));
vi.mock('@/server/storage/delete-all-versions', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  deleteAllVersions,
}));

const SHOP_A = '01937f10-0000-7000-8000-00000000000a';
const SHOP_B = '01937f10-0000-7000-8000-00000000000b';
const SHOP_C = '01937f10-0000-7000-8000-00000000000c';
const SHOP_D = '01937f10-0000-7000-8000-00000000000d';
const SHOP_E = '01937f10-0000-7000-8000-00000000000e';
const SHOP_F = '01937f10-0000-7000-8000-00000000000f';
/** Un negozio da avvisare senza titolari attivi. */
const SHOP_N = '01937f10-0000-7000-8000-0000000000f0';
const ALL_SHOPS = [SHOP_A, SHOP_B, SHOP_C, SHOP_D, SHOP_E, SHOP_F, SHOP_N];
const ADMIN = 'avvisi@piattaforma.example';
const CLOSED_AT = new Date('2026-11-08T10:00:00.000Z');
const OWNER_ADDRESSES = ['anna@a.it', 'bruno@a.it', 'carla@b.it'];

const CONTACTS: Record<string, ShopOwnerContacts> = {
  [SHOP_A]: { name: 'Ferramenta Rossi', subdomain: 'ferramenta-rossi', ownerEmails: ['anna@a.it', 'bruno@a.it'] },
  [SHOP_B]: { name: 'Bottega Verdi', subdomain: 'bottega-verdi', ownerEmails: ['carla@b.it'] },
  [SHOP_N]: { name: 'Senza Titolari', subdomain: 'senza-titolari', ownerEmails: [] },
};

/** Una riga da avvisare, come la restituisce shops_to_purge alla prenotazione dell'avviso. */
function notifyRow(shopId: string, purgeOn = '2026-12-15'): ShopToPurge {
  return { shopId, closedAt: CLOSED_AT, purgeOn, notify: true, hasActiveExport: false };
}

/** Una riga da cancellare (avviso prenotato da almeno 3 giorni). */
function dueRow(shopId: string, hasActiveExport = false): ShopToPurge {
  return { shopId, closedAt: CLOSED_AT, purgeOn: '2026-12-12', notify: false, hasActiveExport };
}

/** I dati del lavoro email.send, come li scrive enqueueEmail. */
interface QueuedEmail {
  to: string;
  template: string;
  data: Record<string, unknown>;
  secrets?: string;
}

interface Sent {
  name: string;
  data: QueuedEmail;
  options: unknown;
}

const OPTIONS = { deleteAfterSeconds: 3600 };

/** Il lavoro email.send atteso. */
function email(to: string, template: string, data: Record<string, unknown>): Sent {
  return { name: 'email.send', data: { to, template, data }, options: OPTIONS };
}

/** L'avviso purge_failed atteso, con gli errori nell'ordine in cui sono avvenuti. */
function failedAlert(failures: PurgeFailure[], to = ADMIN): Sent {
  return email(to, 'shop-purge-alert', { kind: 'purge_failed', failures });
}

/** Un errore dell'archivio, con nome e codice come StorageError. */
function storageError(code: string): Error {
  return Object.assign(new Error(`archivio: ${code}`), { name: 'StorageError', code });
}

/** Un errore del database, con nome e codice SQLSTATE come DbError. */
function dbError(code: string): Error {
  return Object.assign(new Error(`database: ${code}`), { name: 'DbError', code });
}

type Step = 'contacts' | 'release' | 'subscription' | 'deleteFiles' | 'purge' | 'deleteFilesAfterPurge';

interface SetupOptions {
  /** Gli errori delle dipendenze, per passo e per negozio. */
  faults?: Partial<Record<Step, Record<string, unknown>>>;
  /** L'errore di send per l'email data; undefined se si accoda. */
  sendFault?: (queued: QueuedEmail) => unknown;
  /** La riga di subscriptions di ogni negozio; senza voce, nessuna riga (null). */
  subscriptions?: Record<string, PurgeSubscription | null>;
  /** Il dominio dei link; null per non passarlo. Predefinito esempio.it. */
  publicBaseDomain?: string | null;
}

/**
 * Le dipendenze finte del lavoro. Ogni chiamata finisce nel registro `log` («passo id» o «email modello destinatario»,
 * quest'ultima solo se l'email si è accodata), e `sent` raccoglie le email accodate.
 */
function setup(rows: readonly ShopToPurge[], options: SetupOptions = {}) {
  const log: string[] = [];
  const sent: Sent[] = [];
  const step = (name: Step, shopId: string): void => {
    // La seconda cancellazione dei file (dopo purge_shop) compare nel registro come la prima, deleteFiles, ma ha i
    // suoi guasti (deleteFilesAfterPurge).
    log.push(`${name === 'deleteFilesAfterPurge' ? 'deleteFiles' : name} ${shopId}`);
    const error = options.faults?.[name]?.[shopId];
    if (error !== undefined) throw error;
  };
  const boss = {
    send: vi.fn<(name: string, data: object, sendOptions: { deleteAfterSeconds: number }) => Promise<string | null>>(
      async (name, data, sendOptions) => {
        const queued = data as QueuedEmail;
        const error = options.sendFault?.(queued);
        if (error !== undefined) throw error;
        log.push(`email ${queued.template} ${queued.to}`);
        sent.push({ name, data: queued, options: sendOptions });
        return 'id-del-lavoro';
      },
    ),
  };
  const fakes = {
    rows: vi.fn(async () => rows),
    contacts: vi.fn(async (shopId: string): Promise<ShopOwnerContacts> => {
      step('contacts', shopId);
      const contacts = CONTACTS[shopId];
      if (contacts === undefined) throw new Error('negozio sconosciuto nel test');
      return contacts;
    }),
    release: vi.fn(async (shopId: string) => step('release', shopId)),
    subscription: vi.fn(async (shopId: string): Promise<PurgeSubscription | null> => {
      step('subscription', shopId);
      return options.subscriptions?.[shopId] ?? null;
    }),
    deleteFiles: vi.fn(async (shopId: string) =>
      step(log.includes(`purge ${shopId}`) ? 'deleteFilesAfterPurge' : 'deleteFiles', shopId),
    ),
    purge: vi.fn(async (shopId: string) => step('purge', shopId)),
  };
  const deps: ShopsPurgeDeps = {
    boss,
    ...fakes,
    adminEmail: ADMIN,
    ...(options.publicBaseDomain === null ? {} : { publicBaseDomain: options.publicBaseDomain ?? 'esempio.it' }),
  };
  return { deps, fakes, boss, log, sent };
}

/** L'errore con cui il lavoro termina (il test fallisce se il lavoro finisce bene). */
async function rejection(run: Promise<unknown>): Promise<Error> {
  const outcome = await run.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(outcome, 'il lavoro termina con errore').toBeInstanceOf(Error);
  return outcome as Error;
}

/** Gli avvisi purge_failed accodati. */
function failedAlerts(sent: readonly Sent[]): Sent[] {
  return sent.filter(({ data }) => data.template === 'shop-purge-alert' && data.data.kind === 'purge_failed');
}

/** Il messaggio d'errore del lavoro: il numero degli errori, nessun id di negozio. */
function expectSummary(error: Error, failures: number): void {
  expect(error.message).toMatch(new RegExp(`\\b${failures}\\b`));
  for (const id of ALL_SHOPS) expect(error.message).not.toContain(id);
}

let logged: string[] = [];

beforeEach(() => {
  for (const fn of [...Object.values(db), shopOwnerContacts, createStorage, deleteAllVersions]) fn.mockReset();
  // Le dipendenze predefinite si usano solo nelle prove che le nominano.
  const unexpected = (name: string) => async () => {
    throw new Error(`${name}: dipendenza predefinita non prevista in questa prova`);
  };
  db.shopsToPurge.mockImplementation(unexpected('shopsToPurge'));
  db.releasePurgeNotice.mockImplementation(unexpected('releasePurgeNotice'));
  db.shopSubscriptionForPurge.mockImplementation(unexpected('shopSubscriptionForPurge'));
  db.purgeShop.mockImplementation(unexpected('purgeShop'));
  deleteAllVersions.mockImplementation(unexpected('deleteAllVersions'));
  createStorage.mockImplementation(() => {
    throw new Error('createStorage: archivio non previsto in questa prova');
  });
  shopOwnerContacts.mockImplementation(async (shopId) => {
    const contacts = CONTACTS[shopId];
    if (contacts === undefined) throw new Error('negozio sconosciuto nel test');
    return contacts;
  });
  logged = [];
  for (const method of ['error', 'warn', 'log', 'info'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('lavoro shops.purge: costanti', () => {
  it('BIL-013: coda shops.purge, pianificata ogni giorno alle 3:00, con l’avviso 3 giorni prima della cancellazione', () => {
    expect(SHOPS_PURGE_QUEUE).toBe('shops.purge');
    expect(SHOPS_PURGE_CRON).toBe('0 3 * * *');
    expect(PURGE_NOTICE_DAYS).toBe(3);
  });
});

describe('lavoro shops.purge: avvisi', () => {
  it('BIL-013: per ogni negozio da avvisare legge i titolari attivi e accoda un’email shop-purge-notice a ciascuno, con nome del negozio, giorno della cancellazione e link alla pagina del negozio, poi l’avviso purge_notice all’amministratore; non tocca abbonamenti, file né database', async () => {
    const { deps, fakes, log, sent } = setup([notifyRow(SHOP_A, '2026-12-15'), notifyRow(SHOP_B, '2026-12-16')]);

    expect(await runShopsPurge(deps)).toEqual({ notified: 2, purged: 0, failed: 0 });

    const rossi = {
      shopName: 'Ferramenta Rossi',
      purgeOn: '2026-12-15',
      shopUrl: 'https://app.esempio.it/n/ferramenta-rossi',
    };
    expect(sent).toEqual([
      email('anna@a.it', 'shop-purge-notice', rossi),
      email('bruno@a.it', 'shop-purge-notice', rossi),
      email(ADMIN, 'shop-purge-alert', {
        kind: 'purge_notice',
        shopId: SHOP_A,
        subdomain: 'ferramenta-rossi',
        purgeOn: '2026-12-15',
      }),
      email('carla@b.it', 'shop-purge-notice', {
        shopName: 'Bottega Verdi',
        purgeOn: '2026-12-16',
        shopUrl: 'https://app.esempio.it/n/bottega-verdi',
      }),
      email(ADMIN, 'shop-purge-alert', {
        kind: 'purge_notice',
        shopId: SHOP_B,
        subdomain: 'bottega-verdi',
        purgeOn: '2026-12-16',
      }),
    ]);
    // Nessun segreto: i link portano a pagine che richiedono il login.
    for (const { data } of sent) expect(data).not.toHaveProperty('secrets');
    // Per ogni negozio, nell'ordine delle righe: i titolari, le loro email, poi l'avviso all'amministratore.
    expect(log).toEqual([
      `contacts ${SHOP_A}`,
      'email shop-purge-notice anna@a.it',
      'email shop-purge-notice bruno@a.it',
      `email shop-purge-alert ${ADMIN}`,
      `contacts ${SHOP_B}`,
      'email shop-purge-notice carla@b.it',
      `email shop-purge-alert ${ADMIN}`,
    ]);
    expect(fakes.release).not.toHaveBeenCalled();
    expect(fakes.subscription).not.toHaveBeenCalled();
    expect(fakes.deleteFiles).not.toHaveBeenCalled();
    expect(fakes.purge).not.toHaveBeenCalled();
  });

  it('BIL-013: un negozio da avvisare senza titolari attivi riceve solo l’avviso all’amministratore e conta come avvisato', async () => {
    const { deps, sent } = setup([notifyRow(SHOP_N, '2026-12-20')]);
    expect(await runShopsPurge(deps)).toEqual({ notified: 1, purged: 0, failed: 0 });
    expect(sent).toEqual([
      email(ADMIN, 'shop-purge-alert', {
        kind: 'purge_notice',
        shopId: SHOP_N,
        subdomain: 'senza-titolari',
        purgeOn: '2026-12-20',
      }),
    ]);
  });

  it('BIL-013: senza publicBaseDomain il link usa PUBLIC_BASE_DOMAIN del worker, e senza la variabile localhost: con localhost è http://app.localhost:3000/n/<sottodominio>', async () => {
    vi.stubEnv('PUBLIC_BASE_DOMAIN', 'localhost');
    const first = setup([notifyRow(SHOP_B)], { publicBaseDomain: null });
    await runShopsPurge(first.deps);
    vi.stubEnv('PUBLIC_BASE_DOMAIN', undefined);
    const second = setup([notifyRow(SHOP_B)], { publicBaseDomain: null });
    await runShopsPurge(second.deps);
    for (const { sent } of [first, second]) {
      const notices = sent.filter(({ data }) => data.template === 'shop-purge-notice');
      expect(notices.map(({ data }) => data.data.shopUrl)).toEqual(['http://app.localhost:3000/n/bottega-verdi']);
    }
  });

  it('BIL-013: se l’email a un titolare non si accoda, il lavoro libera l’avviso di quel negozio (shops_purge_notice_release), avvisa gli altri negozi e alla fine manda un solo avviso purge_failed (passo notice) e fallisce', async () => {
    const { deps, fakes, sent } = setup([notifyRow(SHOP_A), notifyRow(SHOP_B)], {
      sendFault: (queued) =>
        queued.to === 'anna@a.it'
          ? Object.assign(new Error('coda non raggiungibile'), { code: 'ECONNREFUSED' })
          : undefined,
    });

    const error = await rejection(runShopsPurge(deps));

    expect(fakes.release.mock.calls).toEqual([[SHOP_A]]);
    const forB = sent.filter(
      ({ data }) => data.to === 'carla@b.it' || (data.template === 'shop-purge-alert' && data.data.shopId === SHOP_B),
    );
    expect(forB).toEqual([
      email('carla@b.it', 'shop-purge-notice', {
        shopName: 'Bottega Verdi',
        purgeOn: '2026-12-15',
        shopUrl: 'https://app.esempio.it/n/bottega-verdi',
      }),
      email(ADMIN, 'shop-purge-alert', {
        kind: 'purge_notice',
        shopId: SHOP_B,
        subdomain: 'bottega-verdi',
        purgeOn: '2026-12-15',
      }),
    ]);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_A, step: 'notice', code: 'ECONNREFUSED' }])]);
    expect(sent.at(-1), 'l’avviso purge_failed parte alla fine').toEqual(
      failedAlert([{ shopId: SHOP_A, step: 'notice', code: 'ECONNREFUSED' }]),
    );
    expectSummary(error, 1);
    expect(fakes.subscription).not.toHaveBeenCalled();
    expect(fakes.deleteFiles).not.toHaveBeenCalled();
    expect(fakes.purge).not.toHaveBeenCalled();
  });

  // 05, fase codice: «per un negozio da avvisare la prima email che non si accoda ferma gli invii di quel negozio».
  it('BIL-013: per un negozio da avvisare la prima email che non si accoda ferma gli invii di quel negozio (niente email agli altri titolari né avviso purge_notice all’amministratore) e libera subito l’avviso, prima del negozio dopo; alla fine l’avviso purge_failed', async () => {
    const { deps, fakes, boss, log, sent } = setup([notifyRow(SHOP_A), notifyRow(SHOP_B)], {
      sendFault: (queued) =>
        queued.to === 'anna@a.it'
          ? Object.assign(new Error('coda non raggiungibile'), { code: 'ECONNREFUSED' })
          : undefined,
    });

    const error = await rejection(runShopsPurge(deps));

    // Le email tentate, accodate o no: di SHOP_A solo quella ad anna@a.it, che non si accoda. Né bruno@a.it né
    // l'amministratore ricevono un avviso con un giorno che, liberato l'avviso, non vale più.
    expect(boss.send.mock.calls.map(([, data]) => data)).toEqual([
      expect.objectContaining({ to: 'anna@a.it', template: 'shop-purge-notice' }),
      expect.objectContaining({ to: 'carla@b.it', template: 'shop-purge-notice' }),
      expect.objectContaining({
        to: ADMIN,
        template: 'shop-purge-alert',
        data: expect.objectContaining({ kind: 'purge_notice', shopId: SHOP_B }),
      }),
      expect.objectContaining({
        to: ADMIN,
        template: 'shop-purge-alert',
        data: expect.objectContaining({ kind: 'purge_failed' }),
      }),
    ]);
    // La liberazione segue subito l'email non accodata, prima della riga di SHOP_B, non alla fine del giro.
    expect(log).toEqual([
      `contacts ${SHOP_A}`,
      `release ${SHOP_A}`,
      `contacts ${SHOP_B}`,
      'email shop-purge-notice carla@b.it',
      `email shop-purge-alert ${ADMIN}`,
      `email shop-purge-alert ${ADMIN}`,
    ]);
    expect(fakes.release.mock.calls).toEqual([[SHOP_A]]);
    expect(sent).toEqual([
      email('carla@b.it', 'shop-purge-notice', {
        shopName: 'Bottega Verdi',
        purgeOn: '2026-12-15',
        shopUrl: 'https://app.esempio.it/n/bottega-verdi',
      }),
      email(ADMIN, 'shop-purge-alert', {
        kind: 'purge_notice',
        shopId: SHOP_B,
        subdomain: 'bottega-verdi',
        purgeOn: '2026-12-15',
      }),
      failedAlert([{ shopId: SHOP_A, step: 'notice', code: 'ECONNREFUSED' }]),
    ]);
    expectSummary(error, 1);
  });

  it('BIL-013: anche l’avviso purge_notice all’amministratore che non si accoda libera l’avviso del negozio e finisce nell’avviso purge_failed (passo notice)', async () => {
    const { deps, fakes, sent } = setup([notifyRow(SHOP_A), notifyRow(SHOP_B)], {
      sendFault: (queued) =>
        queued.template === 'shop-purge-alert' && queued.data.kind === 'purge_notice' && queued.data.shopId === SHOP_A
          ? new Error('coda piena')
          : undefined,
    });

    const error = await rejection(runShopsPurge(deps));

    expect(fakes.release.mock.calls).toEqual([[SHOP_A]]);
    expect(sent.filter(({ data }) => data.template === 'shop-purge-notice').map(({ data }) => data.to)).toEqual([
      'anna@a.it',
      'bruno@a.it',
      'carla@b.it',
    ]);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_A, step: 'notice', code: 'Error' }])]);
    expectSummary(error, 1);
  });

  it('BIL-013: se la lettura dei titolari fallisce non accoda email per quel negozio, libera l’avviso (un errore della liberazione non cambia l’esito) e prosegue con gli altri; il codice è quello della lettura', async () => {
    const { deps, fakes, sent } = setup([notifyRow(SHOP_A), notifyRow(SHOP_B)], {
      faults: {
        contacts: { [SHOP_A]: new Error('connessione caduta') },
        release: { [SHOP_A]: Object.assign(new Error('liberazione non riuscita'), { code: '08006' }) },
      },
    });

    const error = await rejection(runShopsPurge(deps));

    expect(fakes.release.mock.calls).toEqual([[SHOP_A]]);
    expect(sent.some(({ data }) => data.to === 'anna@a.it' || data.to === 'bruno@a.it')).toBe(false);
    expect(sent.some(({ data }) => data.template === 'shop-purge-alert' && data.data.shopId === SHOP_A)).toBe(false);
    expect(sent.filter(({ data }) => data.template === 'shop-purge-notice').map(({ data }) => data.to)).toEqual([
      'carla@b.it',
    ]);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_A, step: 'notice', code: 'Error' }])]);
    expectSummary(error, 1);
  });

  // 00 §4.2: nessun dato personale nei log, negli errori e negli avvisi all'amministratore (decisione 12).
  it('BIL-013: un errore di accodamento con l’indirizzo del titolare nel messaggio non porta l’indirizzo né nell’avviso purge_failed, né nell’errore del lavoro, né nel log', async () => {
    const { deps, sent } = setup([notifyRow(SHOP_A), notifyRow(SHOP_B)], {
      sendFault: (queued) =>
        queued.to === 'anna@a.it' ? new Error('destinatario rifiutato: ANNA@A.IT (Anna Rossi)') : undefined,
    });

    const error = await rejection(runShopsPurge(deps));

    const alerts = JSON.stringify(failedAlerts(sent)).toLowerCase();
    expect(alerts).toContain(SHOP_A);
    const output = logged.join('\n').toLowerCase();
    for (const text of [alerts, error.message.toLowerCase(), output]) {
      for (const address of OWNER_ADDRESSES) expect(text).not.toContain(address);
      expect(text).not.toContain('anna rossi');
    }
  });

  // R2-2 della revisione della fase codice (05): se il database non risponde non si accoda nemmeno l'avviso
  // purge_failed, e senza l'id l'avviso rimasto prenotato non si potrebbe azzerare prima della cancellazione.
  it('BIL-013 00§4.2: se anche la liberazione dell’avviso non riesce il log ha una riga con l’id del negozio, il codice della liberazione e purge_notice_sent_at da azzerare (R2-2); è l’unica riga con un id: quelle dei negozi non riusciti hanno solo passo e codice, senza messaggi, nomi né indirizzi', async () => {
    const { deps, fakes, sent } = setup([notifyRow(SHOP_A), notifyRow(SHOP_B), dueRow(SHOP_C), dueRow(SHOP_D)], {
      sendFault: (queued) =>
        queued.to === 'anna@a.it' || queued.to === 'carla@b.it'
          ? new Error(`destinatario rifiutato: ${queued.to}`)
          : undefined,
      faults: {
        release: { [SHOP_A]: Object.assign(new Error('liberazione non riuscita per Anna Rossi'), { code: '08006' }) },
        deleteFiles: { [SHOP_C]: storageError('SlowDown') },
        purge: { [SHOP_D]: dbError('55000') },
      },
    });

    const error = await rejection(runShopsPurge(deps));

    expect(fakes.release.mock.calls).toEqual([[SHOP_A], [SHOP_B]]);
    expect(logged).toEqual([
      expect.stringMatching(new RegExp(`${SHOP_A}.*codice 08006.*purge_notice_sent_at`)),
      expect.stringContaining('(passo notice, codice Error)'),
      expect.stringContaining('(passo notice, codice Error)'),
      expect.stringContaining('(passo files, codice SlowDown)'),
      expect.stringContaining('(passo database, codice 55000)'),
    ]);
    // Gli id di negozio di ogni riga: solo SHOP_A, nella prima; SHOP_B, la cui liberazione è riuscita, non compare.
    expect(logged.map((line) => ALL_SHOPS.filter((id) => line.includes(id)))).toEqual([[SHOP_A], [], [], [], []]);
    const output = logged.join('\n').toLowerCase();
    for (const text of [
      ...OWNER_ADDRESSES,
      'anna rossi',
      'liberazione non riuscita',
      'destinatario rifiutato',
      'ferramenta',
      'bottega',
    ]) {
      expect(output).not.toContain(text);
    }
    expect(failedAlerts(sent)).toEqual([
      failedAlert([
        { shopId: SHOP_A, step: 'notice', code: 'Error' },
        { shopId: SHOP_B, step: 'notice', code: 'Error' },
        { shopId: SHOP_C, step: 'files', code: 'SlowDown' },
        { shopId: SHOP_D, step: 'database', code: '55000' },
      ]),
    ]);
    expectSummary(error, 4);
  });
});

describe('lavoro shops.purge: cancellazioni', () => {
  it('BIL-013 OPS-030: per un negozio da cancellare controlla prima l’abbonamento, poi cancella tutte le versioni dei file, poi chiama purge_shop, poi cancella i file una seconda volta; nessuna email', async () => {
    const { deps, fakes, log, sent } = setup([dueRow(SHOP_C)]);
    expect(await runShopsPurge(deps)).toEqual({ notified: 0, purged: 1, failed: 0 });
    expect(log).toEqual([
      `subscription ${SHOP_C}`,
      `deleteFiles ${SHOP_C}`,
      `purge ${SHOP_C}`,
      `deleteFiles ${SHOP_C}`,
    ]);
    expect(sent).toEqual([]);
    expect(fakes.contacts).not.toHaveBeenCalled();
    expect(fakes.release).not.toHaveBeenCalled();
  });

  // Decisione 4: si ferma solo un abbonamento non nullo in uno stato diverso da canceled e incomplete_expired.
  const PURGEABLE: [label: string, subscription: PurgeSubscription | null][] = [
    ['senza riga di subscriptions', null],
    ['senza abbonamento Stripe', { subscriptionId: null, status: null }],
    ['senza abbonamento Stripe, anche con uno stato rimasto nella riga', { subscriptionId: null, status: 'past_due' }],
    ['con l’abbonamento canceled', { subscriptionId: 'sub_negozio_c', status: 'canceled' }],
    ['con l’abbonamento incomplete_expired', { subscriptionId: 'sub_negozio_c', status: 'incomplete_expired' }],
  ];

  it.each(PURGEABLE)('BIL-013: un negozio %s si cancella', async (_label, subscription) => {
    const { deps, fakes, sent } = setup([dueRow(SHOP_C)], { subscriptions: { [SHOP_C]: subscription } });
    expect(await runShopsPurge(deps)).toEqual({ notified: 0, purged: 1, failed: 0 });
    expect(fakes.deleteFiles.mock.calls).toEqual([[SHOP_C], [SHOP_C]]);
    expect(fakes.purge.mock.calls).toEqual([[SHOP_C]]);
    expect(sent).toEqual([]);
  });

  it.each(['active', 'trialing', 'past_due', 'unpaid', 'paused', 'incomplete'])(
    'BIL-013: un negozio con un abbonamento Stripe ancora %s non si cancella: né file né database, e l’avviso purge_failed ha il passo subscription con lo stato come codice',
    async (status) => {
      const { deps, fakes, sent } = setup([dueRow(SHOP_C)], {
        subscriptions: { [SHOP_C]: { subscriptionId: 'sub_negozio_c', status } },
      });
      const error = await rejection(runShopsPurge(deps));
      expect(fakes.deleteFiles).not.toHaveBeenCalled();
      expect(fakes.purge).not.toHaveBeenCalled();
      expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'subscription', code: status }])]);
      expectSummary(error, 1);
    },
  );

  it('BIL-013: un abbonamento Stripe senza stato salvato non si cancella, con il codice unknown', async () => {
    const { deps, fakes, sent } = setup([dueRow(SHOP_C)], {
      subscriptions: { [SHOP_C]: { subscriptionId: 'sub_negozio_c', status: null } },
    });
    await rejection(runShopsPurge(deps));
    expect(fakes.deleteFiles).not.toHaveBeenCalled();
    expect(fakes.purge).not.toHaveBeenCalled();
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'subscription', code: 'unknown' }])]);
  });

  // 05, fase codice: codici e stati negli avvisi e nel log passano solo se fatti di lettere, cifre, «_», «.» e «-»
  // (da 1 a 64 caratteri), altrimenti unknown.
  const STATUS_CODES: [label: string, status: string, code: string][] = [
    ['con spazi e un indirizzo arriva come unknown', 'attivo per anna@a.it', 'unknown'],
    ['con un marcatore HTML arriva come unknown', '<b>past_due</b>', 'unknown'],
    ['vuoto arriva come unknown', '', 'unknown'],
    ['di 65 caratteri arriva come unknown', 'a'.repeat(65), 'unknown'],
    ['di 64 caratteri arriva così com’è', 'a'.repeat(64), 'a'.repeat(64)],
    ['con «.» e «-» arriva così com’è', 'past-due.v2', 'past-due.v2'],
  ];

  it.each(STATUS_CODES)(
    'BIL-013 00§4.2: uno stato dell’abbonamento %s nell’avviso purge_failed e nel log, e il negozio non si cancella',
    async (_label, status, code) => {
      const { deps, fakes, sent } = setup([dueRow(SHOP_C)], {
        subscriptions: { [SHOP_C]: { subscriptionId: 'sub_negozio_c', status } },
      });
      await rejection(runShopsPurge(deps));
      expect(fakes.deleteFiles).not.toHaveBeenCalled();
      expect(fakes.purge).not.toHaveBeenCalled();
      expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'subscription', code }])]);
      expect(logged).toEqual([expect.stringContaining(`(passo subscription, codice ${code}).`)]);
      const output = logged.join('\n').toLowerCase();
      expect(output).not.toContain('anna@a.it');
      expect(output).not.toContain('<b>');
    },
  );

  it('BIL-013: un errore nella lettura dell’abbonamento salta quel negozio (passo subscription) senza toccare file né database; gli altri negozi si cancellano', async () => {
    const { deps, fakes, log, sent } = setup([dueRow(SHOP_C), dueRow(SHOP_D)], {
      faults: { subscription: { [SHOP_C]: Object.assign(new Error('tempo scaduto'), { code: '57014' }) } },
    });
    const error = await rejection(runShopsPurge(deps));
    expect(fakes.deleteFiles.mock.calls).toEqual([[SHOP_D], [SHOP_D]]);
    expect(fakes.purge.mock.calls).toEqual([[SHOP_D]]);
    expect(log.filter((line) => line.endsWith(SHOP_D))).toEqual([
      `subscription ${SHOP_D}`,
      `deleteFiles ${SHOP_D}`,
      `purge ${SHOP_D}`,
      `deleteFiles ${SHOP_D}`,
    ]);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'subscription', code: '57014' }])]);
    expectSummary(error, 1);
  });

  it('BIL-013: se la cancellazione dei file fallisce il database di quel negozio non si tocca (passo files, con il codice dell’archivio); gli altri negozi si cancellano', async () => {
    const { deps, fakes, log, sent } = setup([dueRow(SHOP_C), dueRow(SHOP_D)], {
      faults: { deleteFiles: { [SHOP_C]: storageError('AccessDenied') } },
    });
    const error = await rejection(runShopsPurge(deps));
    expect(fakes.purge.mock.calls).toEqual([[SHOP_D]]);
    expect(log.filter((line) => line.endsWith(SHOP_C))).toEqual([`subscription ${SHOP_C}`, `deleteFiles ${SHOP_C}`]);
    expect(log.filter((line) => line.endsWith(SHOP_D))).toEqual([
      `subscription ${SHOP_D}`,
      `deleteFiles ${SHOP_D}`,
      `purge ${SHOP_D}`,
      `deleteFiles ${SHOP_D}`,
    ]);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'files', code: 'AccessDenied' }])]);
    expectSummary(error, 1);
  });

  it('BIL-013: se purge_shop fallisce il negozio finisce nell’avviso purge_failed con il passo database e il codice SQLSTATE, senza la seconda cancellazione dei file; gli altri negozi si cancellano', async () => {
    const { deps, fakes, sent } = setup([dueRow(SHOP_C), dueRow(SHOP_D)], {
      faults: { purge: { [SHOP_C]: dbError('55000') } },
    });
    const error = await rejection(runShopsPurge(deps));
    expect(fakes.purge.mock.calls).toEqual([[SHOP_C], [SHOP_D]]);
    expect(fakes.deleteFiles.mock.calls).toEqual([[SHOP_C], [SHOP_D], [SHOP_D]]);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'database', code: '55000' }])]);
    expectSummary(error, 1);
  });

  it('BIL-013 OPS-030: un negozio da cancellare con hasActiveExport vero quel giorno non si tocca (né abbonamento, né file, né database, nessuna email) e non conta né fra i cancellati né fra i non riusciti; gli altri si cancellano', async () => {
    const { deps, fakes, log, sent } = setup([dueRow(SHOP_C, true), dueRow(SHOP_D)]);
    expect(await runShopsPurge(deps)).toEqual({ notified: 0, purged: 1, failed: 0 });
    expect(log.filter((line) => line.endsWith(SHOP_C))).toEqual([]);
    expect(log).toEqual([
      `subscription ${SHOP_D}`,
      `deleteFiles ${SHOP_D}`,
      `purge ${SHOP_D}`,
      `deleteFiles ${SHOP_D}`,
    ]);
    expect(fakes.release).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('BIL-013 OPS-030: una riga da avvisare con hasActiveExport vero si avvisa come le altre (il rinvio vale solo per la cancellazione)', async () => {
    const { deps, sent } = setup([{ ...notifyRow(SHOP_B), hasActiveExport: true }]);
    expect(await runShopsPurge(deps)).toEqual({ notified: 1, purged: 0, failed: 0 });
    expect(sent.map(({ data }) => [data.template, data.to])).toEqual([
      ['shop-purge-notice', 'carla@b.it'],
      ['shop-purge-alert', ADMIN],
    ]);
  });

  it('BIL-013 OPS-030: se la seconda cancellazione dei file (dopo purge_shop) non riesce, il negozio conta fra i cancellati e finisce anche nell’avviso purge_failed con il passo files e il codice dell’archivio; gli altri si cancellano', async () => {
    const { deps, fakes, sent } = setup([dueRow(SHOP_C), dueRow(SHOP_D)], {
      faults: { deleteFilesAfterPurge: { [SHOP_C]: storageError('SlowDown') } },
    });
    const error = await rejection(runShopsPurge(deps));
    expect(fakes.purge.mock.calls).toEqual([[SHOP_C], [SHOP_D]]);
    expect(fakes.deleteFiles.mock.calls).toEqual([[SHOP_C], [SHOP_C], [SHOP_D], [SHOP_D]]);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'files', code: 'SlowDown' }])]);
    expectSummary(error, 1);
  });

  const ERROR_CODES: [label: string, thrown: Error, code: string][] = [
    [
      'la proprietà code, se è fatta di lettere, cifre, «_», «.» e «-»',
      Object.assign(new Error('x'), { code: 'ECONNRESET' }),
      'ECONNRESET',
    ],
    ['il nome dell’errore, senza code', new TypeError('x'), 'TypeError'],
    ['il nome dell’errore, con code vuoto', Object.assign(new Error('x'), { code: '' }), 'Error'],
    ['il nome dell’errore, con code non testuale', Object.assign(new RangeError('x'), { code: 42 }), 'RangeError'],
    ['il code di un errore con un nome suo', storageError('NoSuchBucket'), 'NoSuchBucket'],
  ];

  it.each(ERROR_CODES)(
    'BIL-013: il codice di un errore nell’avviso purge_failed è %s',
    async (_label, thrown, code) => {
      const { deps, sent } = setup([dueRow(SHOP_C)], { faults: { purge: { [SHOP_C]: thrown } } });
      await rejection(runShopsPurge(deps));
      expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'database', code }])]);
    },
  );

  // La regola intera (05, fase codice): `code` se è fatto di lettere, cifre, «_», «.» e «-», da 1 a 64 caratteri;
  // altrimenti il nome, con la stessa regola; altrimenti unknown. Un code con un indirizzo non va all'amministratore.
  const FILTERED_CODES: [label: string, thrown: unknown, code: string][] = [
    [
      'il nome, se il code ha caratteri non ammessi (un indirizzo)',
      Object.assign(new Error('x'), { code: 'rifiutato: anna@a.it' }),
      'Error',
    ],
    ['il nome, se il code supera 64 caratteri', Object.assign(new Error('x'), { code: 'E'.repeat(65) }), 'Error'],
    [
      'il code di 64 caratteri con «.», «-» e «_»',
      Object.assign(new Error('x'), { code: `ERR.${'A'.repeat(56)}-x_1` }),
      `ERR.${'A'.repeat(56)}-x_1`,
    ],
    [
      'unknown, se né il code né il nome sono ammessi',
      Object.assign(new Error('x'), { code: '<b>rifiutato</b>', name: 'Errore per anna@a.it' }),
      'unknown',
    ],
    ['unknown, per un testo lanciato', 'testo lanciato', 'unknown'],
    ['unknown, per null lanciato', null, 'unknown'],
  ];

  it.each(FILTERED_CODES)(
    'BIL-013 00§4.2: il codice di un errore nell’avviso purge_failed e nel log è %s',
    async (_label, thrown, code) => {
      const { deps, sent } = setup([dueRow(SHOP_C)], { faults: { purge: { [SHOP_C]: thrown } } });
      await rejection(runShopsPurge(deps));
      expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_C, step: 'database', code }])]);
      expect(logged).toEqual([expect.stringContaining(`(passo database, codice ${code}).`)]);
      const output = logged.join('\n').toLowerCase();
      expect(output).not.toContain('anna@a.it');
      expect(output).not.toContain('<b>');
    },
  );
});

describe('lavoro shops.purge: esito', () => {
  it('BIL-013: con più negozi non riusciti parte alla fine un solo avviso purge_failed con tutti gli errori, nell’ordine, e il lavoro fallisce con un messaggio che dice quanti sono, senza id; i negozi riusciti si cancellano lo stesso', async () => {
    const { deps, fakes, sent } = setup(
      [notifyRow(SHOP_A), dueRow(SHOP_C), dueRow(SHOP_D), dueRow(SHOP_E), dueRow(SHOP_F)],
      {
        faults: {
          contacts: { [SHOP_A]: new Error('connessione caduta') },
          deleteFiles: { [SHOP_D]: storageError('SlowDown') },
          purge: { [SHOP_E]: dbError('55000') },
        },
        subscriptions: { [SHOP_C]: { subscriptionId: 'sub_negozio_c', status: 'active' } },
      },
    );

    const error = await rejection(runShopsPurge(deps));

    const failures: PurgeFailure[] = [
      { shopId: SHOP_A, step: 'notice', code: 'Error' },
      { shopId: SHOP_C, step: 'subscription', code: 'active' },
      { shopId: SHOP_D, step: 'files', code: 'SlowDown' },
      { shopId: SHOP_E, step: 'database', code: '55000' },
    ];
    expect(failedAlerts(sent)).toEqual([failedAlert(failures)]);
    expect(sent.at(-1)).toEqual(failedAlert(failures));
    expect(fakes.deleteFiles.mock.calls).toEqual([[SHOP_D], [SHOP_E], [SHOP_F], [SHOP_F]]);
    expect(fakes.purge.mock.calls).toEqual([[SHOP_E], [SHOP_F]]);
    expectSummary(error, 4);
  });

  it('BIL-013: senza errori restituisce i conteggi (avvisati, cancellati, non riusciti) e non manda l’avviso purge_failed', async () => {
    const { deps, fakes, sent } = setup([notifyRow(SHOP_A), dueRow(SHOP_C), dueRow(SHOP_D)]);
    expect(await runShopsPurge(deps)).toEqual({ notified: 1, purged: 2, failed: 0 });
    expect(failedAlerts(sent)).toEqual([]);
    expect(fakes.release).not.toHaveBeenCalled();
  });

  it('BIL-013: senza righe non accoda nulla, non chiama nessuna dipendenza e restituisce zero', async () => {
    const { deps, fakes, boss, log } = setup([]);
    expect(await runShopsPurge(deps)).toEqual({ notified: 0, purged: 0, failed: 0 });
    expect(fakes.rows).toHaveBeenCalledTimes(1);
    expect(boss.send).not.toHaveBeenCalled();
    expect(log).toEqual([]);
  });

  it('BIL-013: se l’avviso purge_failed non si accoda il lavoro fallisce lo stesso, con il numero degli errori', async () => {
    const { deps, boss } = setup([dueRow(SHOP_C)], {
      faults: { purge: { [SHOP_C]: dbError('55000') } },
      sendFault: (queued) => (queued.data.kind === 'purge_failed' ? new Error('coda non raggiungibile') : undefined),
    });
    const error = await rejection(runShopsPurge(deps));
    expect(boss.send).toHaveBeenCalledTimes(1);
    expectSummary(error, 1);
  });

  it('BIL-013 00§4.2: se la lettura di shops_to_purge fallisce il lavoro fallisce con quell’errore, senza email, liberazioni né cancellazioni, e il log ne riporta una sola riga con il solo codice', async () => {
    // 22023: per esempio closedRetentionDays mancante o minore di 1 in platform_config (05, fase codice).
    const thrown = Object.assign(new Error('shops_to_purge per anna@a.it (Anna Rossi)'), {
      name: 'DbError',
      code: '22023',
    });
    const { deps, fakes, boss } = setup([notifyRow(SHOP_A), dueRow(SHOP_C)]);
    fakes.rows.mockRejectedValueOnce(thrown);

    const error = await rejection(runShopsPurge(deps));

    // Lo stesso errore, non un esito con zero negozi: pg-boss segna il lavoro fallito.
    expect(error).toBe(thrown);
    expect(fakes.rows).toHaveBeenCalledTimes(1);
    expect(boss.send).not.toHaveBeenCalled();
    for (const fake of [fakes.contacts, fakes.release, fakes.subscription, fakes.deleteFiles, fakes.purge]) {
      expect(fake).not.toHaveBeenCalled();
    }
    expect(logged).toEqual([expect.stringContaining('(codice 22023)')]);
    const output = logged.join('\n').toLowerCase();
    for (const text of ['anna@a.it', 'anna rossi', 'shops_to_purge per']) expect(output).not.toContain(text);
  });

  it('BIL-013 00§4.2: il log ha una riga con solo passo e codice per ogni negozio non riuscito, e una con il solo codice se l’avviso purge_failed non si accoda; mai messaggi, indirizzi o id', async () => {
    const { deps, boss } = setup([dueRow(SHOP_C), dueRow(SHOP_D), dueRow(SHOP_E)], {
      faults: {
        subscription: { [SHOP_C]: Object.assign(new Error('lettura per anna@a.it'), { code: '57014' }) },
        deleteFiles: {
          [SHOP_D]: Object.assign(new Error('accesso negato a bruno@a.it'), {
            name: 'StorageError',
            code: 'AccessDenied',
          }),
        },
        purge: {
          [SHOP_E]: Object.assign(new Error('negozio di Carla Bianchi carla@b.it'), { name: 'DbError', code: '55P03' }),
        },
      },
      sendFault: (queued) =>
        queued.data.kind === 'purge_failed'
          ? Object.assign(new Error(`destinatario rifiutato: ${ADMIN}`), { code: 'ECONNREFUSED' })
          : undefined,
    });

    const error = await rejection(runShopsPurge(deps));

    expect(boss.send).toHaveBeenCalledTimes(1);
    expect(logged).toEqual([
      expect.stringContaining('(passo subscription, codice 57014)'),
      expect.stringContaining('(passo files, codice AccessDenied)'),
      expect.stringContaining('(passo database, codice 55P03)'),
      expect.stringMatching(/purge_failed.*\(codice ECONNREFUSED\)/),
    ]);
    expect(logged.map((line) => ALL_SHOPS.filter((id) => line.includes(id)))).toEqual([[], [], [], []]);
    const output = logged.join('\n').toLowerCase();
    for (const text of [
      ...OWNER_ADDRESSES,
      ADMIN,
      'carla bianchi',
      'lettura per',
      'accesso negato',
      'destinatario rifiutato',
    ]) {
      expect(output).not.toContain(text);
    }
    expectSummary(error, 3);
  });

  // Decisione 2: si libera solo un avviso non accodato. Un negozio da cancellare non riuscito tiene il suo avviso e si
  // riprova la notte dopo (decisione 13), senza un avviso nuovo ai titolari e senza far slittare la cancellazione.
  it('BIL-013: un negozio da cancellare non riuscito non libera il suo avviso (si riprova la notte dopo senza un nuovo avviso): shops_purge_notice_release solo per i negozi da avvisare', async () => {
    const { deps, fakes, sent } = setup(
      [notifyRow(SHOP_A), dueRow(SHOP_C), dueRow(SHOP_D), dueRow(SHOP_E), dueRow(SHOP_F)],
      {
        faults: {
          contacts: { [SHOP_A]: new Error('connessione caduta') },
          subscription: { [SHOP_D]: dbError('57014') },
          deleteFiles: { [SHOP_E]: storageError('SlowDown') },
          purge: { [SHOP_F]: dbError('55P03') },
        },
        subscriptions: { [SHOP_C]: { subscriptionId: 'sub_negozio_c', status: 'active' } },
      },
    );

    const error = await rejection(runShopsPurge(deps));

    expect(fakes.release.mock.calls).toEqual([[SHOP_A]]);
    expect(failedAlerts(sent)).toEqual([
      failedAlert([
        { shopId: SHOP_A, step: 'notice', code: 'Error' },
        { shopId: SHOP_C, step: 'subscription', code: 'active' },
        { shopId: SHOP_D, step: 'subscription', code: '57014' },
        { shopId: SHOP_E, step: 'files', code: 'SlowDown' },
        { shopId: SHOP_F, step: 'database', code: '55P03' },
      ]),
    ]);
    expectSummary(error, 5);
  });
});

describe('lavoro shops.purge: dipendenze predefinite', () => {
  // L'unica prova che usa la cancellazione dei file predefinita: l'archivio si crea al primo uso (non per un giro di
  // soli avvisi) e una volta sola.
  it('BIL-013: shopsPurgeJob usa le dipendenze predefinite: shops_to_purge(3), i titolari attivi, l’abbonamento del negozio, deleteAllVersions su shops/<id>/ con l’archivio delle variabili S3_* creato al primo uso, purge_shop, ADMIN_ALERT_EMAIL e PUBLIC_BASE_DOMAIN', async () => {
    vi.stubEnv('ADMIN_ALERT_EMAIL', 'avvisi-worker@piattaforma.example');
    vi.stubEnv('PUBLIC_BASE_DOMAIN', 'negozi.example');
    vi.stubEnv('S3_ENDPOINT', 'http://127.0.0.1:9000');
    vi.stubEnv('S3_REGION', 'eu-central-1');
    vi.stubEnv('S3_BUCKET', 'app-prova');
    vi.stubEnv('S3_ACCESS_KEY_ID', 'chiave-di-prova');
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'VALORE-PROVA-BILT09-S3');
    const storage = { client: { send: vi.fn() }, bucket: 'app-prova' };
    createStorage.mockReset();
    createStorage.mockReturnValue(storage);
    deleteAllVersions.mockReset();
    deleteAllVersions.mockResolvedValue({ deleted: 4 });

    // Un giro di soli avvisi.
    db.shopsToPurge.mockResolvedValueOnce([notifyRow(SHOP_B, '2026-12-18')]);
    const first = setup([]);
    expect(await shopsPurgeJob({ boss: first.boss })).toEqual({ notified: 1, purged: 0, failed: 0 });
    expect(db.shopsToPurge).toHaveBeenCalledExactlyOnceWith(PURGE_NOTICE_DAYS);
    expect(shopOwnerContacts).toHaveBeenCalledExactlyOnceWith(SHOP_B);
    expect(first.sent).toEqual([
      email('carla@b.it', 'shop-purge-notice', {
        shopName: 'Bottega Verdi',
        purgeOn: '2026-12-18',
        shopUrl: 'https://app.negozi.example/n/bottega-verdi',
      }),
      email('avvisi-worker@piattaforma.example', 'shop-purge-alert', {
        kind: 'purge_notice',
        shopId: SHOP_B,
        subdomain: 'bottega-verdi',
        purgeOn: '2026-12-18',
      }),
    ]);
    expect(createStorage, 'l’archivio si crea al primo uso, non per un giro di soli avvisi').not.toHaveBeenCalled();

    // Un giro con due negozi da cancellare.
    db.shopsToPurge.mockResolvedValueOnce([dueRow(SHOP_C), dueRow(SHOP_D)]);
    db.shopSubscriptionForPurge.mockResolvedValue(null);
    db.purgeShop.mockResolvedValue(undefined);
    const second = setup([]);
    expect(await shopsPurgeJob({ boss: second.boss })).toEqual({ notified: 0, purged: 2, failed: 0 });
    expect(db.shopsToPurge.mock.calls).toEqual([[3], [3]]);
    expect(db.shopSubscriptionForPurge.mock.calls).toEqual([[SHOP_C], [SHOP_D]]);
    expect(createStorage).toHaveBeenCalledExactlyOnceWith({
      endpoint: 'http://127.0.0.1:9000',
      region: 'eu-central-1',
      bucket: 'app-prova',
      accessKeyId: 'chiave-di-prova',
      secretAccessKey: 'VALORE-PROVA-BILT09-S3',
    });
    expect(deleteAllVersions.mock.calls.map(([, prefix]) => prefix)).toEqual([
      `shops/${SHOP_C}/`,
      `shops/${SHOP_C}/`,
      `shops/${SHOP_D}/`,
      `shops/${SHOP_D}/`,
    ]);
    for (const [used] of deleteAllVersions.mock.calls) expect(used).toBe(storage);
    expect(db.purgeShop.mock.calls).toEqual([[SHOP_C], [SHOP_D]]);
    // Per ogni negozio i file prima del database, e la seconda cancellazione dopo (OPS-T08).
    for (const index of [0, 1]) {
      expect(deleteAllVersions.mock.invocationCallOrder[2 * index]!).toBeLessThan(
        db.purgeShop.mock.invocationCallOrder[index]!,
      );
      expect(db.purgeShop.mock.invocationCallOrder[index]!).toBeLessThan(
        deleteAllVersions.mock.invocationCallOrder[2 * index + 1]!,
      );
    }
    expect(db.releasePurgeNotice).not.toHaveBeenCalled();
    expect(second.sent).toEqual([]);
  });

  it('BIL-013: senza release, subscription e purge il lavoro usa releasePurgeNotice per l’avviso non accodato, shopSubscriptionForPurge e purgeShop', async () => {
    db.releasePurgeNotice.mockResolvedValue(undefined);
    db.shopSubscriptionForPurge.mockResolvedValue({ subscriptionId: 'sub_negozio_c', status: 'canceled' });
    db.purgeShop.mockResolvedValue(undefined);
    const { boss, fakes, sent } = setup([], {
      sendFault: (queued) => (queued.to === 'carla@b.it' ? new Error('coda non raggiungibile') : undefined),
    });
    const deps: ShopsPurgeDeps = {
      boss,
      rows: async () => [notifyRow(SHOP_B), dueRow(SHOP_C)],
      deleteFiles: fakes.deleteFiles,
      adminEmail: ADMIN,
      publicBaseDomain: 'esempio.it',
    };

    const error = await rejection(runShopsPurge(deps));

    expect(shopOwnerContacts).toHaveBeenCalledExactlyOnceWith(SHOP_B);
    expect(db.releasePurgeNotice).toHaveBeenCalledExactlyOnceWith(SHOP_B);
    expect(db.shopSubscriptionForPurge).toHaveBeenCalledExactlyOnceWith(SHOP_C);
    expect(fakes.deleteFiles.mock.calls).toEqual([[SHOP_C], [SHOP_C]]);
    expect(db.purgeShop).toHaveBeenCalledExactlyOnceWith(SHOP_C);
    expect(failedAlerts(sent)).toEqual([failedAlert([{ shopId: SHOP_B, step: 'notice', code: 'Error' }])]);
    expectSummary(error, 1);
  });

  // 05, fase codice: l'indirizzo dell'amministratore si legge prima di shops_to_purge, che prenota gli avvisi. Letto
  // dopo, gli avvisi resterebbero prenotati senza email, e i negozi diventerebbero cancellabili senza avviso.
  const MISSING_ADMIN_EMAIL: [label: string, value: string | undefined][] = [
    ['mancante', undefined],
    ['vuota', ''],
  ];

  it.each(MISSING_ADMIN_EMAIL)(
    'BIL-013: con ADMIN_ALERT_EMAIL %s shopsPurgeJob si ferma prima di shops_to_purge: nessun avviso prenotato, nessun titolare letto, nessuna email, liberazione né cancellazione, e l’errore nomina la variabile',
    async (_label, value) => {
      vi.stubEnv('ADMIN_ALERT_EMAIL', value);
      vi.stubEnv('PUBLIC_BASE_DOMAIN', 'negozi.example');
      // Righe pronte: un lavoro che chiamasse shops_to_purge prima di leggere l'indirizzo le riceverebbe.
      db.shopsToPurge.mockResolvedValue([notifyRow(SHOP_B), dueRow(SHOP_C)]);
      const { boss } = setup([]);

      const error = await rejection(shopsPurgeJob({ boss }));

      expect(error.message).toContain('ADMIN_ALERT_EMAIL');
      expect(db.shopsToPurge).not.toHaveBeenCalled();
      expect(boss.send).not.toHaveBeenCalled();
      expect(shopOwnerContacts).not.toHaveBeenCalled();
      expect(db.releasePurgeNotice).not.toHaveBeenCalled();
      expect(db.shopSubscriptionForPurge).not.toHaveBeenCalled();
      expect(createStorage).not.toHaveBeenCalled();
      expect(deleteAllVersions).not.toHaveBeenCalled();
      expect(db.purgeShop).not.toHaveBeenCalled();
    },
  );
});
