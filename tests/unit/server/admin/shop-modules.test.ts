import { describe, expect, it, vi } from 'vitest';
import { platform } from '@/config/platform';
import { MODULES } from '@/modules/registry';
import { checkModuleGrantInput } from '@/server/admin/shop-modules';

// I dati dei moduli «Dai in prova» e «Regala» del dettaglio di un negozio nel pannello (07 ADM-005, 04 MOD-007; ADM-T03,
// note (3) del piano e (b) della fase test, 17/12/2026), funzione pura di src/server/admin/shop-modules.ts:
// checkModuleGrantInput(campi, now) con i campi del modulo come arrivano dal FormData (module, source, endsOn; tipo
// Record<string, unknown>, come checkCreateShopInput: un valore che non è un testo vale come sbagliato) restituisce { ok: true, input: { module, source, endsAt } } oppure { ok: false, error } con error = 'module' |
// 'source' | 'endsOn' (un solo errore). Regole:
// - module: il codice di un modulo di MODULES (src/modules/registry.ts) con sellable vero, scritto esatto; un codice
//   sconosciuto o non vendibile (fiscale) è un errore 'module';
// - source: 'trial' o 'gift', altrimenti (plan, purchase, vuoto, mancante) errore 'source';
// - prova (trial): endsAt = now + platform.moduleTrialDays giorni (14, MOD-007); endsOn, se c'è, si ignora (la durata
//   della prova non si sceglie: scelta della fase test);
// - omaggio (gift): senza endsOn (mancante o vuoto) endsAt è null (senza scadenza); con endsOn 'AAAA-MM-GG' l'omaggio
//   vale fino alla fine di quel giorno a Roma, cioè endsAt è la mezzanotte di Roma del giorno dopo (anche ai cambi
//   d'ora), qualunque sia il fuso del processo; endsOn non in quella forma, con un giorno che non esiste nel calendario
//   (30 febbraio) o con una fine già passata (endsAt non dopo now) è un errore 'endsOn'.
// In fase test il modulo non esiste: il file fallisce al caricamento.

const NOW = new Date('2026-12-17T10:00:00Z');
const DAY_MS = 86_400_000;

const SELLABLE = MODULES.filter((module) => module.sellable).map((module) => module.code);

describe('checkModuleGrantInput', () => {
  it('ADM-005 MOD-007: una prova di un modulo vendibile finisce dopo platform.moduleTrialDays giorni (14) da adesso', () => {
    expect(platform.moduleTrialDays).toBe(14);
    expect(checkModuleGrantInput({ module: 'whatsapp', source: 'trial' }, NOW)).toEqual({
      ok: true,
      input: { module: 'whatsapp', source: 'trial', endsAt: new Date('2026-12-31T10:00:00Z') },
    });
  });

  it('ADM-005: ogni modulo vendibile del registro si può dare in prova o regalare', () => {
    expect(SELLABLE.length).toBeGreaterThan(0);
    for (const code of SELLABLE) {
      expect(checkModuleGrantInput({ module: code, source: 'trial' }, NOW), code).toEqual({
        ok: true,
        input: {
          module: code,
          source: 'trial',
          endsAt: new Date(NOW.getTime() + platform.moduleTrialDays * DAY_MS),
        },
      });
      expect(checkModuleGrantInput({ module: code, source: 'gift' }, NOW), code).toEqual({
        ok: true,
        input: { module: code, source: 'gift', endsAt: null },
      });
    }
  });

  it('ADM-005: per la prova endsOn si ignora, anche se è nel passato o non è una data: la durata è sempre quella della piattaforma', () => {
    const expected = {
      ok: true,
      input: { module: 'sito', source: 'trial', endsAt: new Date('2026-12-31T10:00:00Z') },
    };
    for (const endsOn of ['2027-06-30', '2020-01-01', 'domani', '']) {
      expect(checkModuleGrantInput({ module: 'sito', source: 'trial', endsOn }, NOW), endsOn).toEqual(expected);
    }
  });

  it('ADM-005: un omaggio senza endsOn, o con endsOn vuoto, non scade (endsAt null)', () => {
    for (const raw of [
      { module: 'vetrina', source: 'gift' },
      { module: 'vetrina', source: 'gift', endsOn: '' },
    ]) {
      expect(checkModuleGrantInput(raw, NOW), JSON.stringify(raw)).toEqual({
        ok: true,
        input: { module: 'vetrina', source: 'gift', endsAt: null },
      });
    }
  });

  it.each([
    ['2027-01-15', '2027-01-15T23:00:00.000Z', 'ora solare: mezzanotte di Roma del 16/01 è le 23:00 UTC del 15'],
    ['2026-12-17', '2026-12-17T23:00:00.000Z', 'oggi: vale fino a stanotte, quindi è ancora futuro'],
    ['2027-03-27', '2027-03-27T23:00:00.000Z', 'il giorno prima del passaggio all’ora legale'],
    [
      '2027-03-28',
      '2027-03-28T22:00:00.000Z',
      'il giorno del passaggio all’ora legale: il giorno dopo comincia a UTC+2',
    ],
    ['2027-10-30', '2027-10-30T22:00:00.000Z', 'il giorno prima del ritorno all’ora solare'],
    ['2027-10-31', '2027-10-31T23:00:00.000Z', 'il giorno del ritorno all’ora solare: il giorno dopo comincia a UTC+1'],
    ['2028-02-29', '2028-02-29T23:00:00.000Z', 'il 29 febbraio di un anno bisestile'],
  ])('ADM-005: un omaggio con endsOn %s vale fino alla fine di quel giorno a Roma (%s; %s)', (endsOn, endsAt) => {
    expect(checkModuleGrantInput({ module: 'report', source: 'gift', endsOn }, NOW)).toEqual({
      ok: true,
      input: { module: 'report', source: 'gift', endsAt: new Date(endsAt) },
    });
  });

  it.each(['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC'])(
    'ADM-005: la fine dell’omaggio non dipende dal fuso del processo (%s)',
    (timeZone) => {
      vi.stubEnv('TZ', timeZone);
      try {
        expect(checkModuleGrantInput({ module: 'report', source: 'gift', endsOn: '2027-03-28' }, NOW)).toEqual({
          ok: true,
          input: { module: 'report', source: 'gift', endsAt: new Date('2027-03-28T22:00:00.000Z') },
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.each([
    ['ieri', '2026-12-16', NOW],
    ['un giorno di anni fa', '2020-01-01', NOW],
    ['oggi, quando a Roma è già mezzanotte (endsAt uguale a now)', '2026-12-17', new Date('2026-12-17T23:00:00Z')],
    ['oggi, dopo la mezzanotte di Roma', '2026-12-17', new Date('2026-12-17T23:30:00Z')],
  ])('ADM-005: un omaggio con una fine già passata (%s) è un errore endsOn', (_label, endsOn, now) => {
    expect(checkModuleGrantInput({ module: 'report', source: 'gift', endsOn }, now)).toEqual({
      ok: false,
      error: 'endsOn',
    });
  });

  it.each([
    ['una data gg/mm/aaaa', '15/01/2027'],
    ['mese e giorno senza zero', '2027-1-5'],
    ['un mese 13', '2027-13-01'],
    ['un giorno che non esiste (30 febbraio)', '2027-02-30'],
    ['il 29 febbraio di un anno non bisestile', '2027-02-29'],
    ['un istante ISO', '2027-01-15T00:00:00Z'],
    ['una parola', 'domani'],
    ['un numero', 20270115],
  ])('ADM-005: un omaggio con endsOn non valido (%s) è un errore endsOn', (_label, endsOn) => {
    expect(checkModuleGrantInput({ module: 'report', source: 'gift', endsOn }, NOW)).toEqual({
      ok: false,
      error: 'endsOn',
    });
  });

  it.each([
    ['un modulo sconosciuto', 'inesistente'],
    ['un modulo non vendibile (fiscale)', 'fiscale'],
    ['un codice con le maiuscole', 'WhatsApp'],
    ['un codice vuoto', ''],
    ['un modulo mancante', undefined],
    ['un valore che non è un testo', 42],
  ])('ADM-005: %s è un errore module, per la prova e per l’omaggio', (_label, value) => {
    for (const source of ['trial', 'gift']) {
      expect(checkModuleGrantInput({ module: value, source }, NOW), source).toEqual({ ok: false, error: 'module' });
    }
  });

  it.each([
    ['plan', 'plan'],
    ['purchase', 'purchase'],
    ['vuota', ''],
    ['mancante', undefined],
    ['con la maiuscola', 'Trial'],
  ])('ADM-005: l’origine %s è un errore source: il pannello dà solo prove e omaggi', (_label, source) => {
    expect(checkModuleGrantInput({ module: 'whatsapp', source }, NOW)).toEqual({ ok: false, error: 'source' });
  });
});
