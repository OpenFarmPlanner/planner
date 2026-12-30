import { describe, expect, it } from 'vitest';
import { publicCropRestoreErrorKey } from '../publicCropRestoreError';

describe('publicCropRestoreErrorKey', () => {
  it('maps crop_species_rejected to the rejected-species restore message (#3399)', () => {
    const error = { isAxiosError: true, response: { status: 400, data: { code: 'crop_species_rejected' } } };
    expect(publicCropRestoreErrorKey(error)).toBe('library.moderation.removed.restoreSpeciesRejected');
  });

  it('maps crop_species_retired to the retired-species restore message (#2762)', () => {
    const error = { isAxiosError: true, response: { status: 400, data: { code: 'crop_species_retired' } } };
    expect(publicCropRestoreErrorKey(error)).toBe('library.moderation.removed.restoreSpeciesRetired');
  });

  it('falls back to the generic restore error key for other failures', () => {
    const error = { isAxiosError: true, response: { status: 400, data: { code: 'invalid_status_transition' } } };
    expect(publicCropRestoreErrorKey(error)).toBe('library.moderation.removed.restoreError');
    expect(publicCropRestoreErrorKey(new Error('network'))).toBe('library.moderation.removed.restoreError');
  });
});
