'use server';
// L'azione di salvataggio dei dati fiscali della pagina Impostazioni (05 BIL-017; 03 ACC-010; 08 OPS-020; BIL-T06),
// legata allo slug con bind dalla pagina e usata con useActionState. Chiama per prima requireShopAccess con
// settings.manage (titolare e responsabile; il contabile riceve forbidden() con la riga access_denied, e nulla si
// scrive), poi controlla i campi con le regole di checkFiscalData (errori: INVALID_INPUT con un messaggio per campo),
// poi salva con la riga shop_fiscal_data_updated nella stessa transazione e rende di nuovo la pagina con refresh().
import { refresh } from 'next/cache';
import { headers } from 'next/headers';
import { accessAuditMeta, requireShopAccess } from '@/server/auth/access';
import { checkFiscalData, type FiscalField } from '@/server/billing/fiscal-data';
import { saveShopFiscalData } from '@/server/billing/shop-pages';

export type FiscalFormState =
  { ok: true } | { ok: false; code: 'INVALID_INPUT'; errors: Partial<Record<FiscalField, string>> } | undefined;

export async function saveFiscalData(
  slug: string,
  _state: FiscalFormState,
  formData: FormData,
): Promise<FiscalFormState> {
  const ctx = await requireShopAccess(slug, { action: 'settings.manage' });
  const fields: Record<string, unknown> = {};
  for (const [name, value] of formData.entries()) fields[name] = value;
  const checked = checkFiscalData(fields);
  if (!checked.ok) return { ok: false, code: 'INVALID_INPUT', errors: checked.errors };
  await saveShopFiscalData(ctx, checked.data, accessAuditMeta(await headers()));
  refresh();
  return { ok: true };
}
