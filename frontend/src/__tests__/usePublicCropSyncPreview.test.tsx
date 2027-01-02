import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cropAPI } from '../api/api';
import type { CropPublicSyncPreview, PublicCropSyncFieldChange } from '../api/types';
import { usePublicCropSyncPreview } from '../crops/usePublicCropSyncPreview';
import { UsCustomaryProject } from './helpers/unitSystem';

// 0.249936 m and 0.25 m both read 9.84 in (#3231).
const rounding: PublicCropSyncFieldChange = { field: 'row_spacing_m', local_value: 0.249936, public_value: 0.25, pushable: true };
const real: PublicCropSyncFieldChange = { field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50, pushable: true };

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
    expect(state.preview?.changes.map(({ field }) => field)).toEqual(['growth_duration_pre_cultivation_days']);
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

  it('preselects own values in contribute mode without changing linking defaults (#3365)', async () => {
    const changes: PublicCropSyncFieldChange[] = [
      { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 90, pushable: true, pinnable: true },
      { field: 'notes', local_value: 'Eigene Notiz', public_value: 'Bibliothek', pushable: false, pinnable: true },
      { field: 'propagation_duration_days', local_value: null, public_value: 14, pushable: false, push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty' },
      { field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinned: true, pinnable: true },
      { field: 'row_spacing_m', local_value: 0.4, public_value: 0.3, pushable: true, not_accepted: true, pinnable: true },
      { field: 'sowing_depth_m', local_value: 0.02, public_value: 0.015, pushable: true, pinnable: true, local_inherited: true },
    ];
    vi.spyOn(cropAPI, 'publicSyncPreview').mockResolvedValue({ data: { changes } as CropPublicSyncPreview } as never);

    const contribute = renderHook(() => usePublicCropSyncPreview(1, 2, true, true, undefined, undefined, false, false, true));
    await waitFor(() => expect(contribute.result.current.preview).not.toBeNull());
    expect(contribute.result.current.choices).toEqual({
      growth_duration_pre_cultivation_days: 'mine',
      notes: 'local',
      propagation_duration_days: 'library',
      harvest_duration_days: 'local',
      row_spacing_m: 'local',
      sowing_depth_m: 'library',
    });
    expect(contribute.result.current.selection).toEqual({
      pullFields: ['propagation_duration_days', 'sowing_depth_m'],
      pushFields: ['growth_duration_pre_cultivation_days'],
      pinFields: ['notes', 'harvest_duration_days', 'row_spacing_m'],
    });

    const initialLink = renderHook(() => usePublicCropSyncPreview(1, 2, true, true, undefined, undefined, true, false, false));
    await waitFor(() => expect(initialLink.result.current.preview).not.toBeNull());
    expect(initialLink.result.current.choices.growth_duration_pre_cultivation_days).toBe('library');
    expect(initialLink.result.current.choices.notes).toBe('library');
  });
});
