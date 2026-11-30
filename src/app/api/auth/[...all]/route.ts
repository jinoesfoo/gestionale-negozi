// Le richieste a /api/auth/* (03 §Better Auth; ACC-T01): il proxy le fa arrivare qui solo da app e admin
// (src/proxy.ts), dopo il controllo di Origin (NEG-011). L'istanza di Better Auth nasce alla prima richiesta.
import { getAuth } from '@/server/auth/auth';

export async function GET(request: Request): Promise<Response> {
  return getAuth().handler(request);
}

export async function POST(request: Request): Promise<Response> {
  return getAuth().handler(request);
}
