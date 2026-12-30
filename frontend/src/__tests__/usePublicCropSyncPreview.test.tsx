import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cropAPI } from '../api/api';
import type { CropPublicSyncPreview, PublicCropSyncFieldChange } from '../api/types';
import { usePublicCropSyncPreview } from '../crops/usePublicCropSyncPreview';
import { UsCustomaryProject } from './helpers/unitSystem';

// 0.249936 m and 0.25 m both read 9.84 in (#3231).
const rounding: PublicCropSyncFieldChange = { field: 'row_spacing_m', local_value: 0.249936, public_value: 0.25, pushable: true };
const real: PublicCropSyncFieldChange = { field: 'growth_duration_days', local_value: 60, public_value: 50, pushable: true };

const load = async (changes: PublicCropSyncFieldChange[], wrapper?: typeof UsCustomaryProject) => {
  vi.spyOn(cropAPI, 'publicSyncPreview').mockResolvedValue({ data: { changes } as CropPublicSyncPreview } as never);
  const { result } = renderHook(() => usePublicCropSyncPreview(1, 2, true), { wrapper });
  await waitFor(() => expect(result.current.preview).not.toBeNull());
  return result.current;
};

describe('usePublicCropSyncPreview', () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('hides a rounding difference in a US customary project and takes the exact library value', async () => {
    const state = await load([rounding, real], UsCustomaryProject);
    expect(state.preview?.changes.map(({ field }) => field)).toEqual(['growth_duration_days']);
    expect(state.roundingFields).toEqual(['row_spacing_m']);
    expect(state.selection.pullFields).toContain('row_spacing_m');
  });

  it('counts nothing as changed when every difference is rounding', async () => {
    expect((await load([rounding], UsCustomaryProject)).preview?.changes).toEqual([]);
  });

  it('never takes over a pinned value', async () => {
    const state = await load([{ ...rounding, pinned: true }], UsCustomaryProject);
    expect(state.roundingFields).toEqual([]);
    expect(state.selection.pullFields).not.toContain('row_spacing_m');
  });

  it('lists every difference in a metric project', async () => {
    const state = await load([rounding, real]);
    expect(state.preview?.changes).toHaveLength(2);
    expect(state.roundingFields).toEqual([]);
  });
});
