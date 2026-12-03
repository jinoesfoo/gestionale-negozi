// Dove andare dopo il login o l'attivazione (03 ACC-T03, note della fase test (i)): il parametro `next`, solo se è un
// percorso relativo dello stesso host; altrimenti /n, il selettore dei negozi.
export const DEFAULT_NEXT = '/n';

/** Il percorso di `next`, se sicuro: inizia con una sola barra e non contiene barre rovesciate né caratteri di controllo. */
export function safeNext(next: string | string[] | undefined): string {
  const value = Array.isArray(next) ? next[0] : next;
  if (value === undefined || !value.startsWith('/') || value.startsWith('//')) return DEFAULT_NEXT;
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return DEFAULT_NEXT;
  return value;
}
