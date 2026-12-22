'use client';
// Il modulo «Invita un membro» della pagina dei membri (03 ACC-010, ACC-020; ACC-T06, punto (5)(b) del piano): solo per
// chi ha members.manage. Manda POST /api/auth/invites/create { slug, email, role }, che controlla di nuovo accesso e
// permesso; riuscito, mostra «Invito inviato a <email>.» e svuota il modulo. Gli errori seguono errorMessage: i codici
// del plugin hanno già il loro messaggio italiano, un guasto (anche 500 INVITE_EMAIL_NOT_QUEUED) il messaggio del
// servizio.
import { type FormEvent, useId, useState } from 'react';
import { authClient, errorMessage } from '@/lib/auth-client';
import { useHydrated } from '@/lib/use-hydrated';

interface InviteFormProps {
  slug: string;
  roles: { value: string; label: string }[];
}

type Outcome = { ok: true; email: string } | { ok: false; message: string } | null;

export function InviteForm({ slug, roles }: InviteFormProps) {
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [busy, setBusy] = useState(false);
  // Prima dell'idratazione i pulsanti delle azioni restano disattivati (ACC-015).
  const hydrated = useHydrated();
  const emailId = useId();
  const roleId = useId();

  async function invite(form: HTMLFormElement) {
    const data = new FormData(form);
    const email = String(data.get('email') ?? '');
    const role = String(data.get('role') ?? '');
    setBusy(true);
    setOutcome(null);
    const { error } = await authClient.$fetch('/invites/create', { method: 'POST', body: { slug, email, role } });
    setBusy(false);
    if (error) {
      setOutcome({ ok: false, message: errorMessage(error, "Non è stato possibile inviare l'invito: riprova.") });
      return;
    }
    form.reset();
    setOutcome({ ok: true, email });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void invite(event.currentTarget);
  }

  return (
    <form method="post" onSubmit={onSubmit}>
      <label htmlFor={emailId}>Email</label>
      <input id={emailId} name="email" type="email" autoComplete="off" required />
      {/* L'etichetta non avvolge la scelta: il nome accessibile comprenderebbe l'opzione scelta. */}
      <label htmlFor={roleId}>Ruolo</label>
      <select id={roleId} name="role" defaultValue="accountant">
        {roles.map((role) => (
          <option key={role.value} value={role.value}>
            {role.label}
          </option>
        ))}
      </select>
      <button type="submit" disabled={busy || !hydrated}>
        Invia l&apos;invito
      </button>
      {outcome === null ? null : outcome.ok ? (
        <p role="status">Invito inviato a {outcome.email}.</p>
      ) : (
        <p role="alert">{outcome.message}</p>
      )}
    </form>
  );
}
