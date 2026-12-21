import { describe, expect, it } from 'vitest';
import {
  can,
  isShopRole,
  PERMISSIONS,
  SHOP_ACTIONS,
  SHOP_ROLES,
  type ShopAction,
  type ShopRole,
} from '@/server/auth/permissions';

// La matrice dei permessi di ACC-010 (03 §Ruoli, r. 53-66; ACC-T05, note (5) e (10)(a) del piano): la mappa PERMISSIONS
// e can(ruolo, azione) di src/server/auth/permissions.ts, che usano requireShopAccess (passo 4, solo con `action`) e le
// pagine per decidere quali comandi mostrare. Ruoli: owner (Titolare), manager (Responsabile), accountant (Contabile);
// nessuna colonna operator: il ruolo esiste nel vincolo CHECK di memberships, ma in fase 0 requireShopAccess lo rifiuta
// come un non membro (r. 70), quindi isShopRole('operator') è falso. Le dieci azioni sono quelle della tabella di r. 55-64.
// Qui la matrice attesa è riscritta dalla specifica, cella per cella (30 celle), e si confronta sia con can() sia con
// PERMISSIONS. In fase test il modulo src/server/auth/permissions.ts non esiste: il file fallisce al caricamento.

/** La tabella di ACC-010, riscritta dalla specifica: per ogni azione i ruoli con il segno ✓. */
const MATRIX: Readonly<Record<string, readonly string[]>> = {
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

const ROLES = ['owner', 'manager', 'accountant'] as const;

interface Cell {
  role: ShopRole;
  action: ShopAction;
  allowed: boolean;
  outcome: 'permesso' | 'negato';
}

const CELLS: Cell[] = Object.entries(MATRIX).flatMap(([action, allowedRoles]) =>
  ROLES.map((role) => {
    const allowed = allowedRoles.includes(role);
    return { role, action: action as ShopAction, allowed, outcome: allowed ? 'permesso' : 'negato' } as Cell;
  }),
);

describe('matrice dei permessi (ACC-010)', () => {
  it('ACC-010: la tabella attesa ha 30 celle (3 ruoli × 10 azioni)', () => {
    expect(CELLS).toHaveLength(30);
  });

  it.each(CELLS)('ACC-010: ruolo $role, azione $action → $outcome (can e PERMISSIONS)', ({ role, action, allowed }) => {
    expect(can(role, action)).toBe(allowed);
    expect(PERMISSIONS[action].includes(role)).toBe(allowed);
  });

  it('ACC-010: SHOP_ACTIONS sono esattamente le dieci azioni della matrice, senza doppioni', () => {
    expect(SHOP_ACTIONS).toHaveLength(10);
    expect(new Set(SHOP_ACTIONS).size).toBe(10);
    expect([...SHOP_ACTIONS].sort()).toEqual(Object.keys(MATRIX).sort());
  });

  it('ACC-010: PERMISSIONS ha una voce per ciascuna delle dieci azioni, con soli ruoli di SHOP_ROLES e senza doppioni', () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual(Object.keys(MATRIX).sort());
    for (const action of SHOP_ACTIONS) {
      const roles = PERMISSIONS[action];
      expect(new Set(roles).size, action).toBe(roles.length);
      for (const role of roles) expect(SHOP_ROLES, `${action}: ${role}`).toContain(role);
      expect([...roles].sort(), action).toEqual([...(MATRIX[action] ?? [])].sort());
    }
  });

  it('ACC-010: SHOP_ROLES sono owner, manager e accountant, senza operator', () => {
    expect([...SHOP_ROLES].sort()).toEqual(['accountant', 'manager', 'owner']);
    expect(SHOP_ROLES).not.toContain('operator');
  });

  it('ACC-010: nessuna colonna operator: nessuna azione lo elenca e can() gli nega tutto', () => {
    const operator = 'operator' as ShopRole;
    for (const action of SHOP_ACTIONS) {
      expect(PERMISSIONS[action], action).not.toContain('operator');
      expect(can(operator, action), action).toBe(false);
    }
  });
});

describe('isShopRole', () => {
  it.each(ROLES)('ACC-010: %s è un ruolo del negozio', (role) => {
    expect(isShopRole(role)).toBe(true);
  });

  it.each([
    ['operator', 'operator (vincolo CHECK, rifiutato in fase 0)'],
    ['Owner', 'Owner con la maiuscola'],
    [' owner', 'owner con uno spazio davanti'],
    ['admin', 'un ruolo sconosciuto'],
    ['', 'la stringa vuota'],
  ])('ACC-010: %j non è un ruolo del negozio (%s)', (value) => {
    expect(isShopRole(value)).toBe(false);
  });

  it('ACC-010: un valore che non è una stringa non è un ruolo del negozio', () => {
    const values: unknown[] = [undefined, null, 0, 1, true, {}, ['owner'], { role: 'owner' }, new String('owner')];
    for (const value of values) expect(isShopRole(value), String(value)).toBe(false);
  });
});
