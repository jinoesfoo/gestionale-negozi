import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRIAL_REMINDER_DAYS,
  TRIAL_REMINDERS_CRON,
  TRIAL_REMINDERS_QUEUE,
  sendTrialReminders,
} from '@/server/jobs/trial-reminders';

// Il lavoro modules.trialReminders (04 MOD-008, MOD-005; 02 trials_ending; 05 §Lavori periodici; MOD-T02, note (4) e
// (5) del piano). Ogni giorno alle 9:00 di Roma prenota con trials_ending(3) le prove che finiscono entro 3 giorni
// (reserveEndingTrials) e, per ciascuna, legge nome e sottodominio del negozio e le email dei titolari attivi
// (shopOwnerContacts, dentro withShop), poi accoda con enqueueEmail un'email `trial-ending` per titolare: dati
// { shopName, moduleName, endsAt, billingUrl }, nessun segreto. Il nome del modulo viene dal registro (per un codice
// tolto dal registro, il codice); il link è https://app.<dominio>/n/<slug>/abbonamento, dal PUBLIC_BASE_DOMAIN del
// worker (o da `publicBaseDomain`). Un errore su una prova non ferma le altre: alla fine il lavoro fallisce, con un
// messaggio e un log senza valori (né email né id). L'esito ha solo i conteggi. Qui le due letture del database sono
// finte; il percorso vero, come app_worker, lo prova tests/integration/worker/trial-reminders.test.ts.

const reserveEndingTrials = vi.hoisted(() =>
  vi.fn<(days: number) => Promise<{ shopId: string; moduleCode: string; endsAt: Date }[]>>(),
);
const shopOwnerContacts = vi.hoisted(() =>
  vi.fn<(shopId: string) => Promise<{ name: string; subdomain: string; ownerEmails: string[] }>>(),
);
vi.mock('@/server/db/trial-reminders', () => ({ reserveEndingTrials }));
vi.mock('@/server/db/shop-owners', () => ({ shopOwnerContacts }));

const SHOP_A = '01936a3e-0000-7000-8000-00000000000a';
const SHOP_B = '01936a3e-0000-7000-8000-00000000000b';
const ENDS_A = new Date('2026-12-09T14:00:00.000Z');
const ENDS_B = new Date('2026-12-10T08:30:00.000Z');

const CONTACTS: Record<string, { name: string; subdomain: string; ownerEmails: string[] }> = {
  [SHOP_A]: { name: 'Ferramenta Rossi', subdomain: 'ferramenta-rossi', ownerEmails: ['anna@a.it', 'bruno@a.it'] },
  [SHOP_B]: { name: 'Bottega Verdi', subdomain: 'bottega-verdi', ownerEmails: ['carla@b.it'] },
};

function fakeBoss() {
  return {
    send: vi.fn<(name: string, data: object, options: { deleteAfterSeconds: number }) => Promise<string | null>>(
      async () => 'id-del-lavoro',
    ),
  };
}

/** I lavori accodati: coda, dati e opzioni di ogni send. */
function sent(boss: ReturnType<typeof fakeBoss>) {
  return boss.send.mock.calls.map(([name, data, options]) => ({ name, data, options }));
}

beforeEach(() => {
  reserveEndingTrials.mockReset();
  shopOwnerContacts.mockReset();
  shopOwnerContacts.mockImplementation(async (shopId) => {
    const contacts = CONTACTS[shopId];
    if (contacts === undefined) throw new Error('negozio sconosciuto nel test');
    return contacts;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('lavoro modules.trialReminders', () => {
  it('MOD-008: coda, pianificazione ogni giorno alle 9:00 e finestra di 3 giorni', () => {
    expect(TRIAL_REMINDERS_QUEUE).toBe('modules.trialReminders');
    expect(TRIAL_REMINDERS_CRON).toBe('0 9 * * *');
    expect(TRIAL_REMINDER_DAYS).toBe(3);
  });

  it('MOD-008: prenota con trials_ending(3) e accoda un’email trial-ending per ciascun titolare di ogni prova, con negozio, nome del modulo dal registro, fine della prova e link alla pagina Abbonamento', async () => {
    reserveEndingTrials.mockResolvedValue([
      { shopId: SHOP_A, moduleCode: 'magazzino', endsAt: ENDS_A },
      { shopId: SHOP_B, moduleCode: 'cassa', endsAt: ENDS_B },
    ]);
    const boss = fakeBoss();
    const result = await sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' });

    expect(reserveEndingTrials).toHaveBeenCalledExactlyOnceWith(3);
    const options = { deleteAfterSeconds: 3600 };
    const dataA = {
      shopName: 'Ferramenta Rossi',
      moduleName: 'Magazzino AI',
      endsAt: '2026-12-09T14:00:00.000Z',
      billingUrl: 'https://app.esempio.it/n/ferramenta-rossi/abbonamento',
    };
    expect(sent(boss)).toEqual([
      { name: 'email.send', data: { to: 'anna@a.it', template: 'trial-ending', data: dataA }, options },
      { name: 'email.send', data: { to: 'bruno@a.it', template: 'trial-ending', data: dataA }, options },
      {
        name: 'email.send',
        data: {
          to: 'carla@b.it',
          template: 'trial-ending',
          data: {
            shopName: 'Bottega Verdi',
            moduleName: 'Cassa',
            endsAt: '2026-12-10T08:30:00.000Z',
            billingUrl: 'https://app.esempio.it/n/bottega-verdi/abbonamento',
          },
        },
        options,
      },
    ]);
    // Nessun segreto: il lavoro non ha il campo cifrato.
    for (const { data } of sent(boss)) expect(data).not.toHaveProperty('secrets');
    expect(result).toEqual({ trials: 2, emails: 3 });
  });

  it('MOD-008: senza prove che finiscono non legge i titolari e non accoda nulla; l’esito ha solo i conteggi', async () => {
    reserveEndingTrials.mockResolvedValue([]);
    const boss = fakeBoss();
    const result = await sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' });
    expect(shopOwnerContacts).not.toHaveBeenCalled();
    expect(boss.send).not.toHaveBeenCalled();
    expect(result).toEqual({ trials: 0, emails: 0 });
  });

  it('MOD-008: un negozio senza titolari attivi non riceve email, e la prova conta come elaborata', async () => {
    reserveEndingTrials.mockResolvedValue([{ shopId: SHOP_A, moduleCode: 'cassa', endsAt: ENDS_A }]);
    shopOwnerContacts.mockResolvedValueOnce({ name: 'Senza titolari', subdomain: 'senza', ownerEmails: [] });
    const boss = fakeBoss();
    expect(await sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' })).toEqual({ trials: 1, emails: 0 });
    expect(boss.send).not.toHaveBeenCalled();
  });

  it('MOD-008: per un codice tolto dal registro il nome del modulo è il codice stesso', async () => {
    reserveEndingTrials.mockResolvedValue([{ shopId: SHOP_B, moduleCode: 'modulo_ritirato', endsAt: ENDS_B }]);
    const boss = fakeBoss();
    await sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' });
    expect(sent(boss).map(({ data }) => (data as { data: { moduleName: string } }).data.moduleName)).toEqual([
      'modulo_ritirato',
    ]);
  });

  it('MOD-008: senza publicBaseDomain il link usa PUBLIC_BASE_DOMAIN del worker; con localhost è http://app.localhost:3000', async () => {
    vi.stubEnv('PUBLIC_BASE_DOMAIN', 'localhost');
    reserveEndingTrials.mockResolvedValue([{ shopId: SHOP_B, moduleCode: 'cassa', endsAt: ENDS_B }]);
    const boss = fakeBoss();
    await sendTrialReminders({ boss });
    expect(sent(boss).map(({ data }) => (data as { data: { billingUrl: string } }).data.billingUrl)).toEqual([
      'http://app.localhost:3000/n/bottega-verdi/abbonamento',
    ]);
  });

  it('MOD-008: un errore nella lettura dei titolari di una prova non ferma le altre; alla fine il lavoro fallisce, con messaggio e log senza email né id', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reserveEndingTrials.mockResolvedValue([
      { shopId: SHOP_A, moduleCode: 'magazzino', endsAt: ENDS_A },
      { shopId: SHOP_B, moduleCode: 'cassa', endsAt: ENDS_B },
    ]);
    shopOwnerContacts.mockRejectedValueOnce(new Error('connessione caduta'));
    const boss = fakeBoss();

    const failure = await sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure, 'il lavoro fallisce').toBeInstanceOf(Error);
    expect(sent(boss).map(({ data }) => (data as { to: string }).to)).toEqual(['carla@b.it']);
    const logged = errors.mock.calls.flat().map(String).join('\n');
    expect(logged).not.toBe('');
    for (const text of [(failure as Error).message, logged]) {
      for (const value of [SHOP_A, SHOP_B, 'anna@a.it', 'bruno@a.it', 'carla@b.it', 'ferramenta-rossi']) {
        expect(text).not.toContain(value);
      }
    }
  });

  it('MOD-008: un accodamento che fallisce non ferma gli altri titolari né le altre prove; alla fine il lavoro fallisce', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reserveEndingTrials.mockResolvedValue([
      { shopId: SHOP_A, moduleCode: 'magazzino', endsAt: ENDS_A },
      { shopId: SHOP_B, moduleCode: 'cassa', endsAt: ENDS_B },
    ]);
    const boss = fakeBoss();
    boss.send.mockRejectedValueOnce(new Error('coda non raggiungibile'));

    await expect(sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' })).rejects.toBeInstanceOf(Error);
    expect(sent(boss).map(({ data }) => (data as { to: string }).to)).toEqual([
      'anna@a.it',
      'bruno@a.it',
      'carla@b.it',
    ]);
  });

  // Dalla terza revisione di MOD-T02: se il messaggio d'errore dell'accodamento contiene il destinatario, in qualunque
  // maiuscolo, il log lo scrive senza l'indirizzo (00 §4.2), come gli altri punti che accodano email (withoutAddress).
  it('MOD-008: un accodamento che fallisce con l’indirizzo nel messaggio d’errore lo scrive nel log senza l’indirizzo', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reserveEndingTrials.mockResolvedValue([{ shopId: SHOP_B, moduleCode: 'cassa', endsAt: ENDS_B }]);
    const boss = fakeBoss();
    boss.send.mockRejectedValueOnce(new Error('destinatario rifiutato: CARLA@B.IT'));

    await expect(sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' })).rejects.toBeInstanceOf(Error);
    const logged = errors.mock.calls.flat().map(String).join('\n');
    expect(logged).toContain('destinatario rifiutato');
    expect(logged.toLowerCase()).not.toContain('carla@b.it');
  });

  it('MOD-008: un errore della prenotazione fa fallire il lavoro senza accodare nulla', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reserveEndingTrials.mockRejectedValue(new Error('database non raggiungibile'));
    const boss = fakeBoss();
    await expect(sendTrialReminders({ boss, publicBaseDomain: 'esempio.it' })).rejects.toBeInstanceOf(Error);
    expect(boss.send).not.toHaveBeenCalled();
  });
});
