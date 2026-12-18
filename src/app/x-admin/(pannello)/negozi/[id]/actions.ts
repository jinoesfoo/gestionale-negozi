'use server';
// Le azioni server del dettaglio di un negozio del pannello (07 ADM-005, ADM-010, ADM-012; ADM-T03, note (3), (5),
// (9), (11), (12) del piano e (b), (g), (i) della fase test, 17/12/2026): dare in prova, regalare e togliere un
// modulo, cambiare il piano, chiudere e riaprire il negozio, reinviare l'invito al titolare. Ognuna ha per prima
// istruzione requireAdmin(), legge e controlla i campi del modulo (shopId è un UUID, altrimenti si torna all'elenco),
// chiama la logica di src/server/admin/ e rimanda al dettaglio con il parametro esito, che la pagina mostra con
// adminNotice. Un'azione fatta con l'email ai titolari non accodata rimanda con email-non-accodata: l'azione resta.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { changePlanFromPanel } from '@/server/admin/change-plan';
import { checkCloseReason, closeShopFromPanel } from '@/server/admin/close-shop';
import { reopenShopFromPanel } from '@/server/admin/reopen-shop';
import { resendOwnerInvite } from '@/server/admin/resend-invite';
import { checkModuleGrantInput, grantModule, revokeModule } from '@/server/admin/shop-modules';
import { requireAdmin } from '@/server/auth/admin-access';
import { accessAuditMeta } from '@/server/auth/access';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const INVALID_REQUEST = 'richiesta-non-valida';

/** Il codice dell'esito (parametro esito) di ogni codice d'errore della logica di src/server/admin/. */
const ERROR_NOTICES: Readonly<Record<string, string>> = {
  SHOP_NOT_FOUND: 'negozio-non-trovato',
  SHOP_CLOSED: 'negozio-chiuso',
  MODULE_ACTIVE: 'modulo-attivo',
  TRIAL_USED: 'prova-usata',
  NOTHING_TO_REVOKE: 'niente-da-togliere',
  INVALID_REASON: 'motivo-non-valido',
  ALREADY_CLOSED: 'gia-chiuso',
  NOT_REOPENABLE: 'non-riapribile',
  INVALID_REQUEST,
  NO_SUBSCRIPTION: 'senza-abbonamento',
  SAME_PLAN: 'stesso-piano',
  PRICE_NOT_CONFIGURED: 'prezzo-non-configurato',
  BILLING_NOT_CONFIGURED: 'stripe-non-configurato',
  STRIPE_UNAVAILABLE: 'stripe-non-raggiungibile',
  OWNER_ACTIVE: 'titolare-attivo',
  NO_OWNER_INVITE: 'nessun-invito',
};

/** Il codice dell'esito di ogni errore dei dati di «Dai in prova» e «Regala» (checkModuleGrantInput). */
const GRANT_INPUT_NOTICES: Readonly<Record<string, string>> = {
  module: 'modulo-non-valido',
  endsOn: 'scadenza-non-valida',
  source: INVALID_REQUEST,
};

function noticeOf(notices: Readonly<Record<string, string>>, code: string): string {
  return Object.hasOwn(notices, code) ? notices[code]! : INVALID_REQUEST;
}

/** Torna al dettaglio del negozio con l'esito. */
function backToShop(shopId: string, notice: string): never {
  redirect(`/negozi/${shopId}?esito=${notice}`);
}

/** L'id del negozio del modulo; un valore che non è un UUID riporta all'elenco dei negozi. */
function shopIdOf(formData: FormData): string {
  const value = formData.get('shopId');
  if (typeof value !== 'string' || !UUID.test(value)) redirect('/negozi');
  return value;
}

/** Un campo di testo del modulo; null se manca o non è un testo. */
function textField(formData: FormData, name: string): string | null {
  const value = formData.get(name);
  return typeof value === 'string' ? value : null;
}

/** IP e user agent della richiesta, per il registro. */
async function auditMeta(): Promise<{ ip: string | null; userAgent: string | null }> {
  const meta = accessAuditMeta(await headers());
  return { ip: meta.ip, userAgent: meta.userAgent };
}

/** «Dai in prova» e «Regala»: il modulo, l'origine (trial o gift) e, per l'omaggio, il giorno di fine facoltativo. */
export async function grantModuleAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const shopId = shopIdOf(formData);
  const raw: Record<string, unknown> = {};
  for (const name of ['module', 'source', 'endsOn']) {
    const value = textField(formData, name);
    if (value !== null) raw[name] = value;
  }
  const checked = checkModuleGrantInput(raw, new Date());
  if (!checked.ok) backToShop(shopId, noticeOf(GRANT_INPUT_NOTICES, checked.error));
  const result = await grantModule(admin.userId, shopId, checked.input);
  backToShop(shopId, result.ok ? 'modulo-dato' : noticeOf(ERROR_NOTICES, result.code));
}

/** «Togli»: chiude le prove e gli omaggi attivi del modulo. */
export async function revokeModuleAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const shopId = shopIdOf(formData);
  const code = textField(formData, 'module');
  if (code === null || code === '') backToShop(shopId, INVALID_REQUEST);
  const result = await revokeModule(admin.userId, shopId, code);
  backToShop(shopId, result.ok ? 'modulo-tolto' : noticeOf(ERROR_NOTICES, result.code));
}

/** Il cambio di piano dell'abbonamento, scritto nel registro come azione dell'amministratore. */
export async function changePlanAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const shopId = shopIdOf(formData);
  const plan = textField(formData, 'plan');
  if (plan === null || plan === '') backToShop(shopId, INVALID_REQUEST);
  const result = await changePlanFromPanel(admin.userId, shopId, plan, await auditMeta());
  backToShop(shopId, result.ok ? 'piano-cambiato' : noticeOf(ERROR_NOTICES, result.code));
}

/** La chiusura con il motivo (da 10 a 500 caratteri), che resta nel registro. */
export async function closeShopAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const shopId = shopIdOf(formData);
  const reason = checkCloseReason(formData.get('reason'));
  if (!reason.ok) backToShop(shopId, 'motivo-non-valido');
  const result = await closeShopFromPanel(admin.userId, shopId, reason.reason);
  if (!result.ok) backToShop(shopId, noticeOf(ERROR_NOTICES, result.code));
  backToShop(shopId, result.emailsQueued ? 'chiuso' : 'email-non-accodata');
}

/** La riapertura di un negozio chiuso, entro la conservazione. */
export async function reopenShopAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const shopId = shopIdOf(formData);
  const result = await reopenShopFromPanel(admin.userId, shopId);
  if (!result.ok) backToShop(shopId, noticeOf(ERROR_NOTICES, result.code));
  backToShop(shopId, result.emailsQueued ? 'riaperto' : 'email-non-accodata');
}

/** «Reinvia l'invito»: un invito nuovo al titolare, se il negozio non ne ha uno attivo. */
export async function resendInviteAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const shopId = shopIdOf(formData);
  const result = await resendOwnerInvite(admin.userId, shopId, await auditMeta());
  if (!result.ok) backToShop(shopId, noticeOf(ERROR_NOTICES, result.code));
  backToShop(shopId, result.emailQueued ? 'invito-reinviato' : 'email-non-accodata');
}
