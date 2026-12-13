import { describe, expect, it } from 'vitest';
import { resolveBotanicalNameDisplay } from '../crops/botanicalNameFallback';

describe('resolveBotanicalNameDisplay', () => {
  it('prefers an explicit or inherited name over the species name', () => {
    expect(resolveBotanicalNameDisplay('Beta vulgaris var. cicla', 'Beta vulgaris')).toEqual({
      value: 'Beta vulgaris var. cicla',
      derived: false,
    });
  });

  it('falls back to the species name, marked as derived, while no name is set', () => {
    expect(resolveBotanicalNameDisplay('', 'Beta vulgaris')).toEqual({ value: 'Beta vulgaris', derived: true });
    expect(resolveBotanicalNameDisplay('  ', ' Beta vulgaris ')).toEqual({ value: 'Beta vulgaris', derived: true });
    expect(resolveBotanicalNameDisplay(undefined, 'Beta vulgaris').derived).toBe(true);
  });

  it('stays unknown without any name', () => {
    expect(resolveBotanicalNameDisplay('', '')).toEqual({ value: '', derived: false });
    expect(resolveBotanicalNameDisplay(null, undefined)).toEqual({ value: '', derived: false });
  });
});
