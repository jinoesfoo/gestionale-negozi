// Gli argomenti di ops:record-host-metrics <disk_pct> <mem_pct>, senza database (08, riga di OPS-T04 e note del piano,
// «Metriche dell'host»; OPS-010, il controllo del disco). Il comando sta in src/cli/commands/ops-record-host-metrics.ts;
// lo chiama ogni 5 minuti infra/scripts/host-metrics.sh, dal timer host-metrics.
// Esattamente due argomenti, ciascuno fatto solo di cifre ASCII (niente segni, punti, spazi, esponenti o «%»), con un
// valore da 0 a 100: zeri davanti ammessi («007» vale 7).

export type ParsedHostMetrics = { type: 'ok'; diskPct: number; memPct: number } | { type: 'usage'; message: string };

/** Una percentuale intera da 0 a 100 fatta di sole cifre, altrimenti null. */
function parsePercent(text: string): number | null {
  if (!/^[0-9]+$/.test(text)) return null;
  const digits = text.replace(/^0+(?=[0-9])/, '');
  if (digits.length > 3) return null;
  const value = Number(digits);
  return value <= 100 ? value : null;
}

/** Legge `<disk_pct> <mem_pct>`: { type: 'ok', diskPct, memPct } oppure { type: 'usage', message }. */
export function parseHostMetricsArgs(args: readonly string[]): ParsedHostMetrics {
  if (args.length !== 2) {
    return { type: 'usage', message: `Servono due argomenti, ne sono arrivati ${args.length}.` };
  }
  const [diskText = '', memText = ''] = args;
  const diskPct = parsePercent(diskText);
  if (diskPct === null) {
    return { type: 'usage', message: 'L’uso del disco deve essere un intero da 0 a 100, fatto di sole cifre.' };
  }
  const memPct = parsePercent(memText);
  if (memPct === null) {
    return { type: 'usage', message: 'L’uso della memoria deve essere un intero da 0 a 100, fatto di sole cifre.' };
  }
  return { type: 'ok', diskPct, memPct };
}
