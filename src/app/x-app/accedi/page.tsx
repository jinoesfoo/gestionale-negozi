// Pagina di login su app (03 ACC-003, ACC-007; ACC-T03, nota (5) del piano): email e password con «Ricordami», oppure
// la passkey; per chi ha il TOTP, il codice dell'app di autenticazione o un codice di recupero. Dopo il login si va su
// `next` (solo percorsi relativi dello stesso host) oppure su /n.
import { safeNext } from '@/lib/next-path';
import { LoginForm } from './login-form';

export default async function AccediPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  return (
    <main>
      <h1>Accedi</h1>
      <LoginForm next={safeNext(next)} />
    </main>
  );
}
