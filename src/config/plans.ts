// Listino della piattaforma (05 §Configurazione, BIL-001, BIL-017): piani, moduli acquistabili, moduli futuri e
// dicitura dei prezzi. File di yoo (BIL-T01), letto da joo. Prezzi e nomi sono segnaposto finché il listino non è
// deciso; i codici invece sono chiavi stabili: su Stripe il prodotto di un codice ha l'id `prod_<code>` e il suo prezzo
// corrente la lookup_key `plan_<code>_monthly` o `module_<code>_monthly` (BIL-001). Lo script `stripe:seed` crea e
// riallinea prodotti e prezzi da qui (src/server/billing/seed.ts).

export interface PlanEntry {
  readonly code: string;
  readonly name: string;
  readonly monthlyCents: number;
  /** I moduli compresi nel piano (origine `plan` in shop_modules). */
  readonly modules: readonly string[];
}

export interface PurchasableModuleEntry {
  readonly code: string;
  readonly name: string;
  readonly monthlyCents: number;
}

export interface FutureOptionalModuleEntry {
  readonly code: string;
  readonly name: string;
  readonly note: string;
}

export const plans: readonly PlanEntry[] = [
  { code: 'bottega', name: 'Bottega', monthlyCents: 4900, modules: ['cassa', 'sospesi'] }, // prezzi segnaposto
  {
    code: 'professionale',
    name: 'Professionale',
    monthlyCents: 7900,
    modules: ['cassa', 'sospesi', 'magazzino', 'report'],
  },
];

export const purchasableModules: readonly PurchasableModuleEntry[] = [
  { code: 'whatsapp', name: 'WhatsApp', monthlyCents: 1500 }, // nomi e prezzi segnaposto: i manifest arrivano con MOD-T01
  { code: 'sito', name: 'Sito', monthlyCents: 1900 },
];

/** Non acquistabili in fase 0: elencati perché il catalogo e il pannello li conoscano. */
export const futureOptionalModules: readonly FutureOptionalModuleEntry[] = [
  {
    code: 'fiscale',
    name: 'Documento commerciale',
    note: 'emissione tramite fornitore certificato, modulo facoltativo del negozio (10-rinviato.md §6)',
  },
];

export const priceNote = 'IVA esclusa, se dovuta';

/** L'id del prodotto Stripe di un piano o di un modulo, scelto dallo script (BIL-001). */
export function stripeProductId(code: string): string {
  return `prod_${code}`;
}

/** La lookup_key del prezzo corrente di un piano o di un modulo: serve solo a sceglierlo (BIL-001). */
export function stripeLookupKey(kind: 'plan' | 'module', code: string): string {
  return `${kind}_${code}_monthly`;
}
