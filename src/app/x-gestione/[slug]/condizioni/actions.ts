'use server';
// L'azione di accettazione delle condizioni della pagina /n/<slug>/condizioni (08 OPS-048; 03 ACC-010 `terms.accept`;
// OPS-T11, note del piano), legata allo slug con bind dalla pagina e usata con useActionState. Chiama per prima
// requireShopAccess con terms.accept e allowTermsPending (solo il titolare: responsabile e contabile ricevono
// forbidden() con la riga access_denied, e nulla si scrive); poi controlla le caselle `clause` con checkTermsAcceptance
// (tutte le clausole della versione corrente, nessuna sconosciuta: altrimenti TERMS_REQUIRED con un messaggio, e nulla
// si scrive); poi salva l'accettazione con la riga terms_accepted del registro e riporta al gestionale.
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { checkTermsAcceptance, TERMS } from '@/config/terms';
import { accessAuditMeta, requireShopAccess } from '@/server/auth/access';
import { recordTermsAcceptance } from '@/server/terms/acceptance';

export type TermsFormState = { ok: false; code: 'TERMS_REQUIRED'; message: string } | undefined;

const MISSING_CLAUSES = 'Per accettare le condizioni approva una per una tutte le clausole elencate.';

export async function acceptTerms(slug: string, _state: TermsFormState, formData: FormData): Promise<TermsFormState> {
  const ctx = await requireShopAccess(slug, { action: 'terms.accept', allowTermsPending: true });
  const checked = checkTermsAcceptance({ version: TERMS.version, clauses: formData.getAll('clause') });
  if (!checked.ok) return { ok: false, code: 'TERMS_REQUIRED', message: MISSING_CLAUSES };
  await recordTermsAcceptance(ctx, checked.clauses, accessAuditMeta(await headers()));
  redirect(`/n/${ctx.shop.subdomain}`);
}
