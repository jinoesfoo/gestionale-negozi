import { describe, expect, it } from 'vitest';
import {
  futureOptionalModules,
  plans,
  priceNote,
  purchasableModules,
  stripeLookupKey,
  stripeProductId,
} from '@/config/plans';

// BIL-001 (05 §Configurazione e note del piano di BIL-T01): il listino da cui lo script ripetibile crea prodotti e
// prezzi su Stripe. Gli importi e i nomi sono segnaposto finché il listino non è deciso: i test ne controllano la
// forma, non i valori, tranne i codici, che sono chiavi stabili (prodotti `prod_<code>`, BIL-001).

const ALL_CODES = [
  ...plans.map((p) => p.code),
  ...purchasableModules.map((m) => m.code),
  ...futureOptionalModules.map((m) => m.code),
];

describe('Listino di src/config/plans.ts', () => {
  it('BIL-001: ci sono i piani bottega e professionale e i moduli acquistabili whatsapp e sito', () => {
    expect(plans.map((p) => p.code)).toEqual(expect.arrayContaining(['bottega', 'professionale']));
    expect(purchasableModules.map((m) => m.code)).toEqual(expect.arrayContaining(['whatsapp', 'sito']));
  });

  it('BIL-001: i codici sono unici fra piani, moduli acquistabili e moduli futuri', () => {
    expect(new Set(ALL_CODES).size).toBe(ALL_CODES.length);
  });

  it('BIL-001: ogni codice è fatto di lettere minuscole, cifre e trattini bassi, e comincia con una lettera', () => {
    for (const code of ALL_CODES) expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('BIL-001: ogni piano e ogni modulo acquistabile ha un nome e un importo mensile intero positivo in centesimi', () => {
    for (const entry of [...plans, ...purchasableModules]) {
      expect(entry.name.trim()).not.toBe('');
      expect(Number.isInteger(entry.monthlyCents)).toBe(true);
      expect(entry.monthlyCents).toBeGreaterThan(0);
    }
  });

  it('BIL-001: ogni piano elenca i moduli che comprende', () => {
    for (const plan of plans) expect(plan.modules.length).toBeGreaterThan(0);
  });

  it('BIL-001: il modulo fiscale è fra i moduli futuri, con nome e nota, e non è acquistabile', () => {
    const fiscale = futureOptionalModules.find((m) => m.code === 'fiscale');
    expect(fiscale?.name).toBeTruthy();
    expect(fiscale?.note).toBeTruthy();
    expect(purchasableModules.map((m) => m.code)).not.toContain('fiscale');
  });

  it('BIL-001: il prodotto di un codice ha l’id prod_<code>', () => {
    expect(stripeProductId('bottega')).toBe('prod_bottega');
    expect(stripeProductId('whatsapp')).toBe('prod_whatsapp');
  });

  it('BIL-001: la lookup_key è plan_<code>_monthly per i piani e module_<code>_monthly per i moduli', () => {
    expect(stripeLookupKey('plan', 'bottega')).toBe('plan_bottega_monthly');
    expect(stripeLookupKey('module', 'whatsapp')).toBe('module_whatsapp_monthly');
  });

  it('BIL-001: nessuna lookup_key del listino supera i 200 caratteri ammessi da Stripe', () => {
    for (const plan of plans) expect(stripeLookupKey('plan', plan.code).length).toBeLessThanOrEqual(200);
    for (const m of purchasableModules) expect(stripeLookupKey('module', m.code).length).toBeLessThanOrEqual(200);
  });

  it('BIL-017: la dicitura dei prezzi è «IVA esclusa, se dovuta»', () => {
    expect(priceNote).toBe('IVA esclusa, se dovuta');
  });
});
