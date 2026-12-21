// Il banner di fatturazione del gestionale (05 BIL-010, BIL-011; 04 MOD-006; note del piano di BIL-T07, decisione 2):
// lo mostrano in cima le pagine del negozio (iniziale, Membri, Abbonamento, Impostazioni e le pagine dei moduli), che
// hanno già fatto il controllo d'accesso e leggono il contenuto con billingNoticeFor; non sta nel layout, che in fase 0
// non controlla l'accesso (MOD-T03). Componente sincrono: le pagine si disegnano senza componenti asincroni annidati.
// In payment_failed dice la data di sospensione e i giorni rimasti, in suspended quali moduli restano usabili
// (platform.suspendedWritableModules, con i nomi del registro dei moduli: modulesWhileSuspended, correzione 7 della
// terza revisione di BIL-T07: «gli altri moduli», perché le pagine del negozio restano scrivibili). A chi
// vede l'abbonamento (billing.view, il titolare) porta alla pagina Abbonamento; agli altri ruoli dice di rivolgersi al
// titolare.
import Link from 'next/link';
import { type BillingNotice, modulesWhileSuspended } from '@/server/billing/notice';

const DATE = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** «oggi», «tra 1 giorno», «tra N giorni». */
function daysText(days: number): string {
  if (days <= 0) return 'oggi';
  return days === 1 ? 'tra 1 giorno' : `tra ${days} giorni`;
}

export function BillingNoticeBanner({
  notice,
  slug,
  canViewBilling,
}: {
  notice: BillingNotice | null;
  slug: string;
  canViewBilling: boolean;
}) {
  if (notice === null) return null;
  const message =
    notice.kind === 'payment_failed'
      ? `Il pagamento dell’abbonamento non è riuscito: il negozio sarà sospeso il ${DATE.format(notice.suspendsAt)} ` +
        `(${daysText(notice.daysLeft)}).`
      : `Il negozio è sospeso per un pagamento non riuscito: ${modulesWhileSuspended('present')}.`;
  return (
    <section aria-label="Avviso sul pagamento">
      <p>{message}</p>
      {canViewBilling ? (
        <p>
          <Link href={`/n/${slug}/abbonamento`}>Regola il pagamento dalla pagina Abbonamento</Link>
        </p>
      ) : (
        <p>Per regolare il pagamento rivolgiti al titolare del negozio.</p>
      )}
    </section>
  );
}
