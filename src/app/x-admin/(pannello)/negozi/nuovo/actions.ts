'use server';
// L'azione server del modulo «Nuovo negozio» (07 ADM-003, ADM-010; ADM-T01, nota (9) del piano), usata con
// useActionState. Prima istruzione requireAdmin(); poi i dati del modulo (checkCreateShopInput, con «negozio di prova»
// ammesso solo con le chiavi Stripe di prova), poi createShopWithOwnerInvite con IP e user-agent della richiesta. Gli
// esiti con un errore riportano i valori dei campi (createShopValues), che il modulo rimette al loro posto.
import { headers } from 'next/headers';
import { checkCreateShopInput, createShopWithOwnerInvite, testShopsAllowed } from '@/server/admin/create-shop';
import { requireAdmin } from '@/server/auth/admin-access';
import { accessAuditMeta } from '@/server/auth/access';
import { type CreateShopState, createShopValues } from './state';

/** Crea il negozio con l'invito del titolare; restituisce l'esito per la pagina. */
export async function createShop(_state: CreateShopState, formData: FormData): Promise<CreateShopState> {
  const admin = await requireAdmin();
  const raw = Object.fromEntries([...formData.entries()].filter(([, value]) => typeof value === 'string'));
  const checked = checkCreateShopInput(raw, { testShopsAllowed: testShopsAllowed(process.env.STRIPE_SECRET_KEY) });
  if (!checked.ok) return { status: 'invalid', errors: checked.errors, values: createShopValues(raw) };
  const meta = accessAuditMeta(await headers());
  const result = await createShopWithOwnerInvite(admin.userId, checked.input, {
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  if (!result.ok) return { status: 'subdomain_taken', values: createShopValues(raw) };
  return { status: 'created', subdomain: result.subdomain, emailQueued: result.emailQueued };
}
