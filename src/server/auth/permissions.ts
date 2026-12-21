// La matrice dei permessi del gestionale (03 §Ruoli, ACC-010; ACC-T05, nota (5) del piano): per ogni azione, i ruoli che
// la possono fare. La usano requireShopAccess (passo 4, solo con `action`) e le pagine, per decidere quali comandi
// mostrare. Il ruolo operator esiste nel vincolo CHECK di memberships, ma in fase 0 requireShopAccess lo rifiuta come
// un non membro (r. 70): non è fra SHOP_ROLES e non ha nessun permesso.

/** I ruoli di un membro del negozio in fase 0: Titolare, Responsabile, Contabile. */
export const SHOP_ROLES = ['owner', 'manager', 'accountant'] as const;
export type ShopRole = (typeof SHOP_ROLES)[number];

/** Le dieci azioni della tabella di ACC-010. */
export const SHOP_ACTIONS = [
  'settings.view',
  'members.view',
  'billing.view',
  'invoices.view',
  'audit.view',
  'billing.manage',
  'members.manage',
  'settings.manage',
  'data.export',
  'terms.accept',
] as const;
export type ShopAction = (typeof SHOP_ACTIONS)[number];

/** ACC-010: per ogni azione, i ruoli con il segno ✓. */
export const PERMISSIONS: Readonly<Record<ShopAction, readonly ShopRole[]>> = {
  'settings.view': ['owner', 'manager'],
  'members.view': ['owner', 'manager'],
  'billing.view': ['owner'],
  'invoices.view': ['owner', 'accountant'],
  'audit.view': ['owner'],
  'billing.manage': ['owner'],
  'members.manage': ['owner'],
  'settings.manage': ['owner', 'manager'],
  'data.export': ['owner', 'accountant'],
  'terms.accept': ['owner'],
};

/** Vero se il valore è uno dei ruoli di SHOP_ROLES (una stringa primitiva, scritta esattamente così). */
export function isShopRole(value: unknown): value is ShopRole {
  return typeof value === 'string' && (SHOP_ROLES as readonly string[]).includes(value);
}

/** Vero se il ruolo può fare l'azione (ACC-010); un ruolo che non è in SHOP_ROLES non può nulla. */
export function can(role: ShopRole, action: ShopAction): boolean {
  return isShopRole(role) && Object.hasOwn(PERMISSIONS, action) && PERMISSIONS[action].includes(role);
}

/** L'etichetta italiana del ruolo, per le pagine. */
export const ROLE_LABELS: Readonly<Record<ShopRole, string>> = {
  owner: 'Titolare',
  manager: 'Responsabile',
  accountant: 'Contabile',
};
