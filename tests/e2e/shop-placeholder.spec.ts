import { expect, test } from '@playwright/test';
import { closeFixtureShops, fixtureShopId } from './support/fixture-shops';
import { rawRequest } from './support/raw-request';

// La pagina segnaposto del sito di un negozio (02 §Instradamento, punto 6; NEG-T04, nota (4) del piano; la usano le
// prove C10 e C18 del collaudo): sulla radice del sottodominio mostra il nome del negozio deciso dal proxy, mai quello
// del negozio di un x-shop-id mandato dal client.

test.afterAll(async () => {
  await closeFixtureShops();
});

test('02§Instradamento: negozio-a.localhost/ mostra «Negozio A», anche con il x-shop-id di negozio-b mandato dal client, e negozio-b.localhost/ mostra «Negozio B»', async () => {
  const forged = await rawRequest({
    host: 'negozio-a.localhost:3000',
    path: '/',
    headers: { 'x-shop-id': await fixtureShopId('negozio-b') },
  });
  expect(forged.status, 'negozio-a').toBe(200);
  expect(String(forged.headers['content-type']), 'negozio-a: tipo').toContain('text/html');
  expect(forged.body, 'negozio-a: nome').toContain('Negozio A');
  expect(forged.body, 'negozio-a: nessun altro nome').not.toContain('Negozio B');

  const other = await rawRequest({ host: 'negozio-b.localhost:3000', path: '/' });
  expect(other.status, 'negozio-b').toBe(200);
  expect(other.body, 'negozio-b: nome').toContain('Negozio B');
  expect(other.body, 'negozio-b: nessun altro nome').not.toContain('Negozio A');
});
