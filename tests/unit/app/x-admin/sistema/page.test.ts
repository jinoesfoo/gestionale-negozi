import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SystemPage from '@/app/x-admin/(pannello)/sistema/page';
import type { SystemStatus } from '@/server/admin/system-status';

// La pagina Sistema del pannello, src/app/x-admin/(pannello)/sistema/page.tsx (07 ADM-009; ADM-T07, nota (5) del
// piano): prima istruzione `await requireAdmin()` (il test di architettura ne controlla la forma), poi
// loadSystemStatus() e la vista. Qui requireAdmin e loadSystemStatus sono sostituiti da vi.mock: la prova controlla
// l'ordine e che, se requireAdmin interrompe la richiesta (404 o 403), nessun dato si legge.

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  requireAdmin: vi.fn(),
  loadSystemStatus: vi.fn(),
}));

vi.mock('@/server/auth/admin-access', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/server/admin/system-status', () => ({ loadSystemStatus: mocks.loadSystemStatus }));

const STATUS: SystemStatus = {
  now: new Date('2026-12-06T10:00:00Z'),
  version: 'v2026.12.1',
  ops: { available: false },
  queues: { available: false },
  failedJobs: { available: false },
  sentryProjectUrl: null,
  certificates: {
    root: { name: 'negozi-prova.test', sni: 'negozi-prova.test', expiresAt: { available: false } },
    wildcard: { name: '*.negozi-prova.test', sni: 'app.negozi-prova.test', expiresAt: { available: false } },
  },
};

afterEach(() => {
  mocks.calls.length = 0;
  mocks.requireAdmin.mockReset();
  mocks.loadSystemStatus.mockReset();
});

describe('src/app/x-admin/(pannello)/sistema/page.tsx', () => {
  it('ADM-009 ADM-001: chiama requireAdmin prima di leggere lo stato, poi mostra la pagina Sistema con la versione', async () => {
    mocks.requireAdmin.mockImplementation(async () => {
      mocks.calls.push('requireAdmin');
      return { userId: 'admin-1' };
    });
    mocks.loadSystemStatus.mockImplementation(async () => {
      mocks.calls.push('loadSystemStatus');
      return STATUS;
    });
    const html = renderToStaticMarkup(await SystemPage());
    expect(mocks.calls).toEqual(['requireAdmin', 'loadSystemStatus']);
    expect(html).toMatch(/<h1[^>]*>Sistema<\/h1>/);
    expect(html).toContain('v2026.12.1');
  });

  it('ADM-009 ADM-002: se requireAdmin interrompe la richiesta la pagina non legge nessun dato', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('NEXT_HTTP_ERROR_FALLBACK;404 (prova)'));
    mocks.loadSystemStatus.mockResolvedValue(STATUS);
    await expect(SystemPage()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404 (prova)');
    expect(mocks.loadSystemStatus).not.toHaveBeenCalled();
  });
});
