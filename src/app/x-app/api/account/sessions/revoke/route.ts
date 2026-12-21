// POST /api/account/sessions/revoke { sessionId } (03 ACC-006, §Endpoint dell'account, r. 121 e r. 123; ACC-T04b, nota
// (4) del piano): chiude per id un'altra sessione dell'utente dalla pagina /sicurezza. Il proxy la fa arrivare qui solo
// da app, dopo il controllo di Origin (NEG-011); la logica sta in src/server/auth/account.ts, che controlla comunque
// l'host come primo passo e legge solo gli header della Request (mai next/headers).
import { revokeSessionById } from '@/server/auth/account';

// Ogni richiesta legge la sua sessione: mai una risposta calcolata durante la build.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  return revokeSessionById(request);
}
