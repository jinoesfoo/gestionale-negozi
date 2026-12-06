// La creazione di un negozio dal pannello (07 ADM-003, ADM-010; 02 NEG-001, NEG-006 e §Funzioni di piattaforma; 03
// ACC-020; ADM-T01, nota (9) del piano). L'azione server della pagina «Nuovo negozio» chiama prima requireAdmin(), poi
// checkCreateShopInput e createShopWithOwnerInvite.
// - testShopsAllowed(STRIPE_SECRET_KEY): «negozio di prova» ammesso solo con una chiave di prova `sk_test_…` o un
//   segnaposto, la stessa regola di testAllowIpOnlyWhileTesting (src/config/env.ts).
// - checkCreateShopInput(campi, opzioni), funzione pura: i campi del modulo, con le regole dei vincoli di shops
//   (drizzle/0004_shops.sql) e un messaggio italiano per ogni campo sbagliato, tutti insieme.
// - createShopWithOwnerInvite(adminId, input, meta): in una sola withNewShop (admin_create_shop rifiuta con 42501 chi
//   non è amministratore) la riga shop_created, la riga di invitations del titolare e la riga member_invited
//   (insertInvitation, comune con invites/create), tutte con actor_type 'admin'; dopo il commit l'email invitation con
//   il link solo nei segreti. Il sottodominio già preso è { ok: false, code: 'SUBDOMAIN_TAKEN' }; un'email non accodata
//   lascia negozio e invito (emailQueued false) e scrive la causa nel log senza l'indirizzo (00 §4.2).
import { platform } from '@/config/platform';
import { isPlaceholder } from '@/config/env';
import { withoutAddress } from '@/lib/errors';
import { audit } from '@/server/audit';
import { loginHosts } from '@/server/auth/host-endpoints';
import { insertInvitation, invitationTokenHash, newInvitationToken, normalizeInviteEmail } from '@/server/auth/invites';
import { ROLE_LABELS } from '@/server/auth/permissions';
import { withNewShop } from '@/server/db/context';
import { DbError, dbErrorCode } from '@/server/db/errors';
import { enqueueEmail } from '@/server/email/enqueue';
import { getAppBoss } from '@/server/jobs/app-boss';

/** Vero se l'app usa chiavi Stripe di prova (`sk_test_…`) o un segnaposto: solo allora un negozio può essere di prova. */
export function testShopsAllowed(stripeSecretKey: string | undefined): boolean {
  return stripeSecretKey !== undefined && (stripeSecretKey.startsWith('sk_test_') || isPlaceholder(stripeSecretKey));
}

/** L'indirizzo del negozio: i quattro campi del modulo (anche vuoti) e il paese. */
export interface CreateShopAddress {
  street: string;
  city: string;
  zip: string;
  province: string;
  country: 'IT';
}

/** I dati controllati del negozio nuovo. */
export interface CreateShopInput {
  name: string;
  subdomain: string;
  ownerEmail: string;
  legalName: string | null;
  vatNumber: string | null;
  taxCode: string | null;
  sdiCode: string | null;
  pec: string | null;
  address: CreateShopAddress | null;
  isTest: boolean;
}

/** I campi del modulo che possono avere un errore. */
export type CreateShopField =
  'name' | 'subdomain' | 'ownerEmail' | 'legalName' | 'vatNumber' | 'taxCode' | 'sdiCode' | 'pec' | 'isTest';

export type CreateShopCheck =
  { ok: true; input: CreateShopInput } | { ok: false; errors: Partial<Record<CreateShopField, string>> };

const NAME_MIN = 2;
const NAME_MAX = 120;
/** NEG-001: [a-z0-9-]{3,40}, senza trattino iniziale o finale; lo stesso vincolo CHECK di shops.subdomain. */
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const VAT_NUMBER = /^[0-9]{11}$/;
const TAX_CODE = /^(?:[A-Z0-9]{16}|[0-9]{11})$/;
const SDI_CODE = /^[A-Z0-9]{7}$/;
const PEC = /^[^@\s]+@[^@\s]+$/;

/** Il campo come stringa senza spazi intorno ('' se manca o non è una stringa). */
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** I dati del modulo controllati (nota (9) del piano); i campi sono quelli del FormData, come stringhe. */
export function checkCreateShopInput(
  raw: Record<string, unknown>,
  options: { testShopsAllowed: boolean },
): CreateShopCheck {
  const errors: Partial<Record<CreateShopField, string>> = {};

  const name = text(raw.name);
  const nameLength = [...name].length;
  if (nameLength < NAME_MIN || nameLength > NAME_MAX) {
    errors.name = `Il nome deve avere da ${NAME_MIN} a ${NAME_MAX} caratteri.`;
  }

  const subdomain = text(raw.subdomain).toLowerCase();
  if (!SUBDOMAIN.test(subdomain)) {
    errors.subdomain =
      'Il sottodominio va da 3 a 40 caratteri fra lettere minuscole, cifre e trattini, senza trattino all’inizio o ' +
      'alla fine.';
  } else if ((platform.reservedSubdomains as readonly string[]).includes(subdomain)) {
    errors.subdomain = 'Questo sottodominio è riservato alla piattaforma: scegline un altro.';
  }

  const ownerEmail = normalizeInviteEmail(raw.ownerEmail);
  if (ownerEmail === null) errors.ownerEmail = "L'email del titolare non è valida.";

  const optional = (value: unknown, transform: (value: string) => string = (value) => value) => {
    const trimmed = text(value);
    return trimmed === '' ? null : transform(trimmed);
  };
  const legalName = optional(raw.legalName);
  const vatNumber = optional(raw.vatNumber);
  if (vatNumber !== null && !VAT_NUMBER.test(vatNumber)) errors.vatNumber = 'La partita IVA ha 11 cifre.';
  const taxCode = optional(raw.taxCode, (value) => value.toUpperCase());
  if (taxCode !== null && !TAX_CODE.test(taxCode)) {
    errors.taxCode = 'Il codice fiscale ha 16 caratteri fra lettere e cifre, oppure 11 cifre.';
  }
  const sdiCode = optional(raw.sdiCode, (value) => value.toUpperCase());
  if (sdiCode !== null && !SDI_CODE.test(sdiCode)) errors.sdiCode = 'Il codice SDI ha 7 caratteri fra lettere e cifre.';
  const pec = optional(raw.pec, (value) => value.toLowerCase());
  if (pec !== null && !PEC.test(pec)) errors.pec = "L'indirizzo PEC non è valido.";

  const street = text(raw.street);
  const city = text(raw.city);
  const zip = text(raw.zip);
  const province = text(raw.province);
  const address: CreateShopAddress | null =
    street === '' && city === '' && zip === '' && province === ''
      ? null
      : { street, city, zip, province, country: 'IT' };

  const isTest = raw.isTest === 'on' || raw.isTest === true;
  if (isTest && !options.testShopsAllowed) {
    errors.isTest = 'Un negozio di prova si crea solo finché la piattaforma usa le chiavi Stripe di prova.';
  }

  if (Object.keys(errors).length > 0 || ownerEmail === null) return { ok: false, errors };
  return {
    ok: true,
    input: { name, subdomain, ownerEmail, legalName, vatNumber, taxCode, sdiCode, pec, address, isTest },
  };
}

export type CreateShopResult =
  { ok: true; shopId: string; subdomain: string; emailQueued: boolean } | { ok: false; code: 'SUBDOMAIN_TAKEN' };

/** Il vincolo di unicità del sottodominio (drizzle/0004_shops.sql). */
const SUBDOMAIN_UNIQUE = 'shops_subdomain_unique';

/** Il negozio, l'invito del titolare e le righe di registro in una transazione; poi l'email d'invito. */
export async function createShopWithOwnerInvite(
  adminId: string,
  input: CreateShopInput,
  meta: { ip: string | null; userAgent: string | null },
): Promise<CreateShopResult> {
  const token = newInvitationToken();
  let shopId: string;
  try {
    shopId = await withNewShop(
      {
        name: input.name,
        subdomain: input.subdomain,
        legalName: input.legalName,
        vatNumber: input.vatNumber,
        taxCode: input.taxCode,
        sdiCode: input.sdiCode,
        pec: input.pec,
        address: input.address,
        isTest: input.isTest,
      },
      adminId,
      async (tx, id) => {
        await audit(tx, {
          actorType: 'admin',
          action: 'shop_created',
          objectType: 'shop',
          objectId: id,
          after: { name: input.name, subdomain: input.subdomain, isTest: input.isTest },
          ip: meta.ip,
          userAgent: meta.userAgent,
        });
        await insertInvitation(
          tx,
          {
            shopId: id,
            email: input.ownerEmail,
            role: 'owner',
            tokenHash: invitationTokenHash(token),
            invitedBy: adminId,
            actorType: 'admin',
          },
          meta,
        );
        return id;
      },
    );
  } catch (error) {
    if (dbErrorCode(error) === '23505' && error instanceof DbError && error.constraint === SUBDOMAIN_UNIQUE) {
      return { ok: false, code: 'SUBDOMAIN_TAKEN' };
    }
    throw error;
  }

  const hosts = loginHosts(process.env.PUBLIC_BASE_DOMAIN ?? 'localhost');
  try {
    await enqueueEmail(await getAppBoss(), {
      to: input.ownerEmail,
      template: 'invitation',
      data: { shopName: input.name, roleLabel: ROLE_LABELS.owner },
      secrets: { link: `${hosts.protocol}://${hosts.app}/invito/${token}` },
    });
  } catch (error) {
    // L'errore originale non risale: può riportare i valori della riga, con l'indirizzo in chiaro (00 §4.2). Il
    // negozio e l'invito restano: il reinvio arriva con il dettaglio del negozio (ADM-T03).
    console.error(
      `Negozio creato, ma l'email d'invito del titolare non è stata accodata (${withoutAddress(error, input.ownerEmail)}).`,
    );
    return { ok: true, shopId, subdomain: input.subdomain, emailQueued: false };
  }
  return { ok: true, shopId, subdomain: input.subdomain, emailQueued: true };
}
