// Vettori di prova di RFC 6238, appendice B (SHA-1): il segreto è il testo ASCII "12345678901234567890", qui in
// base32; i codici sono le ultime 6 cifre di quelli a 8 cifre della tabella.
export const RFC6238_SECRET_BASE32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

export const RFC6238_VECTORS: readonly { seconds: number; code: string }[] = [
  { seconds: 59, code: '287082' },
  { seconds: 1111111109, code: '081804' },
  { seconds: 1111111111, code: '050471' },
  { seconds: 1234567890, code: '005924' },
  { seconds: 2000000000, code: '279037' },
];
