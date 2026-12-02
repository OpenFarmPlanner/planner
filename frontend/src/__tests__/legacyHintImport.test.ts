// Remove these browser key compatibility tests with #1888.
import { afterEach, describe, expect, it } from 'vitest';
import { readLegacyHintDismissals } from '../auth/legacyHintImport';

const key = (account: number, context: string) => `ofp.contextMenuHintDismissed:user:${account}:context:${context}`;

describe('legacy account hints', () => {
  afterEach(() => localStorage.clear());

  it('maps recognized table, Graphic, and informational keys but only for the active user', () => {
    const recognized = {
      [key(7, 'plantingPlans')]: 'table-context-menu-mouse',
      [key(7, 'seedDemand')]: 'table-context-menu-mouse',
      [key(7, 'suppliers:touch')]: 'table-context-menu-touch',
      [key(7, 'growing-areas-graphic')]: 'graphic-context-menu-mouse',
      [key(7, 'growing-areas-graphic:touch')]: 'graphic-context-menu-touch',
      [key(7, 'growing-areas-graphic-optional-planning')]: 'graphic-optional-planning',
    };
    for (const name of [
      ...Object.keys(recognized), key(5, 'plantingPlans'), key(7, 'random'),
      'ofp.shortcutHintSeen', 'ofp.contextMenuHintDismissed:context:suppliers:touch',
      'ofp.contextMenuHintDismissed:project:7:context:plantingPlans',
    ]) localStorage.setItem(name, '1');
    expect(Object.fromEntries(readLegacyHintDismissals(localStorage, 7))).toEqual(recognized);
    expect(Object.fromEntries(readLegacyHintDismissals(localStorage, 5))).toEqual({
      [key(5, 'plantingPlans')]: 'table-context-menu-mouse',
    });
  });
});
