// POST /api/account/recovery-phone { phone } (03 ACC-006 e ACC-014, §Endpoint dell'account, r. 121-122; ACC-T04b, note
// (4) e (7) del piano): cambia o toglie il numero di telefono di recupero dalla pagina /sicurezza. Il proxy la fa
// arrivare qui solo da app, dopo il controllo di Origin (NEG-011); la logica sta in src/server/auth/account.ts, che
// controlla comunque l'host come primo passo e legge solo gli header della Request (mai next/headers).
import { changeRecoveryPhone } from '@/server/auth/account';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  return changeRecoveryPhone(request);
}
