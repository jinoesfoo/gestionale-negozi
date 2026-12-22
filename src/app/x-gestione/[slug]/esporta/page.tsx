// La pagina Esportazione dei dati del negozio, /n/<slug>/esporta (08 OPS-030, OPS-031, §Esportazione; 05 BIL-013; 03
// ACC-010 e §requireShopAccess; note del piano di OPS-T08, decisioni 4, 10 e 11, e nota della fase test). La vedono
// titolare e contabile (data.export; il responsabile riceve 403 con la riga access_denied), anche su un negozio closed:
// l'esportazione è l'unica parte che resta aperta. Senza sessione il login riporta qui (loginNext), dove porta anche il
// collegamento dell'email «esportazione pronta». In cima il banner di fatturazione; poi le esportazioni del negozio e il
// modulo della richiesta, con l'esito della richiesta letto da ?esito (richiesta, in-corso; ogni altro valore non mostra
// nulla). Per un negozio chiuso la pagina dice anche il giorno in cui i dati, e con loro le esportazioni, saranno
// cancellati (shopPurgeAtTx; piano rivisto dopo la prima revisione, R2).
import { requireShopAccess } from '@/server/auth/access';
import { can } from '@/server/auth/permissions';
import { billingNoticeFor } from '@/server/billing/shop-pages';
import { withShop } from '@/server/db/context';
import { shopExportsTx, shopPurgeAtTx } from '@/server/db/exports';
import { BillingNoticeBanner } from '../billing-notice';
import { type ExportsNotice, ExportsView } from './exports-view';

/** L'esito della richiesta dalla query: solo i due valori della route, scritti una volta. */
function noticeOf(value: string | string[] | undefined): ExportsNotice | null {
  return value === 'richiesta' || value === 'in-corso' ? value : null;
}

export default async function ExportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const ctx = await requireShopAccess(slug, { action: 'data.export', allowClosed: true, loginNext: '/esporta' });
  const query = await searchParams;
  const { exports, purgeAt } = await withShop({ ...ctx, readOnly: true }, async (tx) => ({
    exports: await shopExportsTx(tx),
    purgeAt: await shopPurgeAtTx(tx),
  }));
  const notice = await billingNoticeFor(ctx);
  return (
    <main>
      <BillingNoticeBanner notice={notice} slug={ctx.shop.subdomain} canViewBilling={can(ctx.role, 'billing.view')} />
      <ExportsView
        slug={ctx.shop.subdomain}
        exports={exports}
        notice={noticeOf(query.esito)}
        now={new Date()}
        purgeAt={purgeAt}
      />
    </main>
  );
}
