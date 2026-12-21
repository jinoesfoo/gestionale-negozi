import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AdminPanelLayout from '@/app/x-admin/(pannello)/layout';
import { links } from '../../../fixtures/admin-views';

// Il menu del pannello, src/app/x-admin/(pannello)/layout.tsx (07 §Area e accesso e §Letture; 08 OPS-022; note del
// piano di OPS-T08, decisione 13). OPS-T08 aggiunge la voce «Registro», che porta alla pagina del registro di
// piattaforma /registro (righe di audit_log con shop_id NULL), accanto alle voci di ADM-T03 e ADM-T07 che restano. Il
// layout si disegna con renderToStaticMarkup, con un contenuto qualsiasi; non controlla l'accesso (ogni pagina chiama
// requireAdmin da sé) e non legge dati. In fase test la voce non c'è: la prova fallisce sul collegamento mancante.

describe('menu del pannello (src/app/x-admin/(pannello)/layout.tsx)', () => {
  it('OPS-022: il menu ha la voce «Registro» verso /registro, e restano le altre voci', () => {
    const html = renderToStaticMarkup(createElement(AdminPanelLayout, null, createElement('p', null, 'contenuto')));
    const menu = links(html);
    expect(menu).toContainEqual({ href: '/registro', text: 'Registro' });
    for (const [href, text] of [
      ['/negozi', 'Negozi'],
      ['/fatture', 'Fatture'],
      ['/fatture-archiviate', 'Fatture archiviate'],
      ['/negozi/nuovo', 'Nuovo negozio'],
      ['/sistema', 'Sistema'],
    ]) {
      expect(menu, href).toContainEqual({ href, text });
    }
  });
});
