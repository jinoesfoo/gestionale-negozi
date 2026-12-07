import { describe, expect, it } from 'vitest';
import { platform } from '@/config/platform';
import { hadModule, isModuleActive, type ModuleRow } from '@/modules/state';

// Lo stato di un modulo per un negozio, funzione pura (04 MOD-002, MOD-005, MOD-006 e §Funzioni; 00 §5: `now` lo passa
// il test; piano di MOD-T03, nota (2)). `rows` sono le righe di shop_modules di un solo modulo. Un modulo è attivo se
// una riga ha startsAt ≤ now e (endsAt nullo o endsAt > now) e il negozio non è `closed`; è scrivibile se è attivo e il
// negozio non è `suspended`, oppure lo è e il codice è in platform.suspendedWritableModules (valore iniziale ['cassa']).
// L'origine della riga non cambia l'esito. hadModule dice se il modulo è stato attivo almeno una volta (una riga con
// startsAt ≤ now): serve al menu e ai dati in sola lettura. Il file importa src/modules/state.ts, che nasce in fase
// codice: finché manca, fallisce al caricamento.

const NOW = new Date('2026-12-07T10:00:00.000Z');
const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const SOURCES = ['plan', 'purchase', 'trial', 'gift'] as const;
const SHOP_STATUSES = ['trial', 'active', 'payment_processing', 'payment_failed', 'suspended', 'closed'] as const;

function row(moduleCode: string, source: string, startsAt: Date, endsAt: Date | null): ModuleRow {
  return { moduleCode, source, startsAt, endsAt };
}

/** Le date di una riga e l'esito atteso con il negozio in stato `active`. */
interface DateCase {
  name: string;
  startsAt: Date;
  endsAt: Date | null;
  active: boolean;
}

const DATE_CASES: readonly DateCase[] = [
  { name: 'comincia fra un secondo, senza fine', startsAt: at(SECOND), endsAt: null, active: false },
  { name: 'comincia adesso (starts_at = now), senza fine', startsAt: NOW, endsAt: null, active: true },
  { name: 'cominciata ieri, senza fine', startsAt: at(-DAY), endsAt: null, active: true },
  { name: 'cominciata ieri, finisce fra un secondo', startsAt: at(-DAY), endsAt: at(SECOND), active: true },
  { name: 'cominciata ieri, finisce adesso (ends_at = now)', startsAt: at(-DAY), endsAt: NOW, active: false },
  { name: 'cominciata due giorni fa, finita ieri', startsAt: at(-2 * DAY), endsAt: at(-DAY), active: false },
  { name: 'comincia domani, finisce fra due giorni', startsAt: at(DAY), endsAt: at(2 * DAY), active: false },
];

describe('isModuleActive (src/modules/state.ts)', () => {
  describe('MOD-002: una riga per origine e date, negozio active', () => {
    for (const source of SOURCES) {
      for (const dates of DATE_CASES) {
        it(`MOD-002: origine ${source}, ${dates.name} → ${dates.active ? 'attivo' : 'non attivo'}`, () => {
          const rows = [row('magazzino', source, dates.startsAt, dates.endsAt)];
          expect(isModuleActive(rows, 'active', NOW)).toEqual({ active: dates.active, writable: dates.active });
        });
      }
    }
  });

  it('MOD-002: senza righe il modulo non è attivo', () => {
    expect(isModuleActive([], 'active', NOW)).toEqual({ active: false, writable: false });
  });

  it('MOD-002: con più righe basta una valida (una finita e una in corso, anche di origini diverse)', () => {
    const rows = [
      row('magazzino', 'trial', at(-20 * DAY), at(-6 * DAY)),
      row('magazzino', 'purchase', at(-5 * DAY), null),
    ];
    expect(isModuleActive(rows, 'active', NOW)).toEqual({ active: true, writable: true });
    expect(isModuleActive([...rows].reverse(), 'active', NOW)).toEqual({ active: true, writable: true });
  });

  it('MOD-002: con più righe nessuna valida (una finita e una futura) il modulo non è attivo', () => {
    const rows = [row('magazzino', 'trial', at(-20 * DAY), at(-6 * DAY)), row('magazzino', 'gift', at(DAY), null)];
    expect(isModuleActive(rows, 'active', NOW)).toEqual({ active: false, writable: false });
  });

  describe('MOD-006: lo stato del negozio, con una riga in corso', () => {
    // L'oracolo: in suspended è scrivibile solo un codice di platform.suspendedWritableModules.
    const writableWhenSuspended = (code: string) =>
      (platform.suspendedWritableModules as readonly string[]).includes(code);
    for (const status of SHOP_STATUSES) {
      for (const code of ['cassa', 'magazzino']) {
        const active = status !== 'closed';
        const writable = active && (status !== 'suspended' || writableWhenSuspended(code));
        const outcome = !active ? 'non attivo' : writable ? 'attivo e scrivibile' : 'attivo in sola lettura';
        it(`MOD-006: negozio ${status}, modulo ${code} → ${outcome}`, () => {
          const rows = [row(code, 'gift', at(-DAY), null)];
          expect(isModuleActive(rows, status, NOW)).toEqual({ active, writable });
        });
      }
    }
  });

  it('MOD-006: il valore iniziale di platform.suspendedWritableModules è [cassa]: in suspended cassa resta scrivibile, magazzino no', () => {
    expect(platform.suspendedWritableModules).toEqual(['cassa']);
    expect(isModuleActive([row('cassa', 'plan', at(-DAY), null)], 'suspended', NOW)).toEqual({
      active: true,
      writable: true,
    });
    expect(isModuleActive([row('magazzino', 'plan', at(-DAY), null)], 'suspended', NOW)).toEqual({
      active: true,
      writable: false,
    });
  });

  it('MOD-006: in closed nessun modulo è attivo, nemmeno cassa', () => {
    for (const code of ['cassa', 'magazzino', 'report']) {
      expect(isModuleActive([row(code, 'gift', at(-DAY), null)], 'closed', NOW), code).toEqual({
        active: false,
        writable: false,
      });
    }
  });

  it('MOD-006: in suspended un modulo senza righe valide non è attivo, nemmeno cassa', () => {
    expect(isModuleActive([row('cassa', 'trial', at(-20 * DAY), at(-DAY))], 'suspended', NOW)).toEqual({
      active: false,
      writable: false,
    });
  });
});

describe('MOD-005: un modulo disattivato non si scrive ma resta stato attivo (hadModule)', () => {
  it('MOD-005: con le righe finite il modulo non è attivo né scrivibile, e hadModule resta vero', () => {
    const rows = [
      row('magazzino', 'purchase', at(-30 * DAY), at(-DAY)),
      row('magazzino', 'trial', at(-60 * DAY), at(-40 * DAY)),
    ];
    expect(isModuleActive(rows, 'active', NOW)).toEqual({ active: false, writable: false });
    expect(hadModule(rows, NOW)).toBe(true);
  });

  it('MOD-005: hadModule è vero anche per un modulo attivo adesso e per una riga cominciata adesso', () => {
    expect(hadModule([row('magazzino', 'gift', at(-DAY), null)], NOW)).toBe(true);
    expect(hadModule([row('magazzino', 'gift', NOW, null)], NOW)).toBe(true);
  });

  it('MOD-005: hadModule è falso senza righe e con le sole righe che cominciano nel futuro', () => {
    expect(hadModule([], NOW)).toBe(false);
    expect(hadModule([row('magazzino', 'gift', at(SECOND), null)], NOW)).toBe(false);
  });
});
