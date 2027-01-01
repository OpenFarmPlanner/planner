import { describe, expect, it } from 'vitest';
import type { Crop, PublicCrop } from '../api/types';
import {
  buildDraftFromPublicCrop,
  buildInitialFormData,
  emptyInheritableValue,
  getPublicCropDraftName,
} from '../crops/cropFormDraft';
import { buildInheritedValueBaseline, stripValuesMatchingBaseline } from '../crops/varietyValueSource';
import { buildCropSavePayload, buildGeneralCropDraftForFirstVariety } from '../pages/cropsSaveUtils';

describe('crop form draft calculations', () => {
  it('keeps creation defaults and overlays only the supplied initial fields', () => {
    const empty = buildInitialFormData(undefined, undefined, 'metric');
    expect(empty).toMatchObject({
      name: '', variety: '', cultivation_types: ['pre_cultivation'],
      crop_family: null, seed_rate_value: null, timing_windows: [],
    });
    expect(buildInitialFormData(undefined, { name: 'Carrot', notes: 'Private' }, 'metric')).toMatchObject({
      name: 'Carrot', notes: 'Private', cultivation_types: ['pre_cultivation'],
    });
    expect(empty.name).toBe('');
  });

  it('normalizes edit spacing and citations without changing the source crop', () => {
    const crop: Crop = {
      name: 'Old name', crop_display_name: 'Current name', variety: '',
      distance_within_row_cm: 12.6, row_spacing_cm: 30.3,
      sowing_depth_cm: 1.25, notes: 'Private note 【123†source】',
    };
    expect(buildInitialFormData(crop, undefined, 'metric')).toMatchObject({
      name: 'Current name', distance_within_row_cm: 13, row_spacing_cm: 30,
      sowing_depth_cm: 1.25, notes: 'Private note',
    });
    expect(crop.distance_within_row_cm).toBe(12.6);
    expect(crop.notes).toContain('【');
  });

  it('adapts legacy supplier text only when there is no supplier object', () => {
    const crop: Crop = { name: 'Carrot', variety: '', seed_supplier: 'Legacy seed shop' };
    expect(buildInitialFormData(crop, undefined, 'metric').supplier).toEqual({ name: 'Legacy seed shop', allowed_domains: [] });
    const supplier = { id: 5, name: 'Selected shop', allowed_domains: [] };
    expect(buildInitialFormData({ ...crop, supplier }, undefined, 'metric').supplier).toBe(supplier);
    expect(crop.supplier).toBeUndefined();
  });

  it('displays inherited variety values without changing stored overrides', () => {
    const crop: Crop = {
      name: 'Carrot', variety: 'Synthetic', general_crop: 3,
      inherited_fields: ['growth_duration_direct_sowing_days', 'row_spacing_cm'],
      effective_values: { growth_duration_direct_sowing_days: 80, row_spacing_cm: 30.6 },
      growth_duration_direct_sowing_days: null, row_spacing_cm: undefined,
    };
    expect(buildInitialFormData(crop, undefined, 'metric')).toMatchObject({
      growth_duration_direct_sowing_days: 80, row_spacing_cm: 31,
    });
    expect(crop.growth_duration_direct_sowing_days).toBeNull();
    expect(crop.row_spacing_cm).toBeUndefined();
  });

  it('saves a variety seed-rate edit with a null override for the displayed rotation break', () => {
    const crop: Crop = {
      name: 'Synthetic cabbage', variety: 'Test variety', crop_species: 5, general_crop: 3,
      rotation_break_years: null, inherited_fields: ['rotation_break_years'],
      effective_values: { rotation_break_years: 4 },
      cultivation_type: 'pre_cultivation',
    };
    const formData = buildInitialFormData(crop, undefined, 'metric');
    expect(formData.rotation_break_years).toBe(4);
    const baseline = buildInheritedValueBaseline(crop);
    const draft = stripValuesMatchingBaseline(
      { ...crop, ...formData, seed_rate_pre_cultivation_value: 1, seed_rate_pre_cultivation_unit: 'seeds_per_plant' },
      baseline,
      (field) => emptyInheritableValue(field, baseline[field]),
    );

    expect(JSON.parse(JSON.stringify(buildCropSavePayload(draft)))).toMatchObject({
      rotation_break_years: null,
      seed_rate_by_cultivation: { pre_cultivation: { value: 1, unit: 'seeds_per_plant' } },
    });
  });

  it.each([null, 0, 4])('preserves a general crop rotation of %s through a notes-only edit', rotation => {
    const crop: Crop = {
      name: 'Synthetic cabbage', variety: '', notes: 'Original',
      rotation_break_years: rotation, sowing_depth_cm: 1.25,
    };
    const draft = buildInitialFormData(crop, undefined, 'metric');
    for (const notes of [crop.notes, 'Revised']) {
      const payload = buildCropSavePayload({ ...crop, ...draft, notes });
      expect(payload).toMatchObject({ notes, rotation_break_years: rotation, sowing_depth_cm: 1.25 });
    }
  });

  it('retains legacy seed-rate unit normalization for edit drafts', () => {
    const crop = {
      name: 'Carrot', variety: '', seed_rate_unit: 'g/m²', seed_rate_direct_unit: '-',
      seed_rate_pre_cultivation_unit: 'seeds per plant',
    } as unknown as Crop;
    expect(buildInitialFormData(crop, undefined, 'metric')).toMatchObject({
      seed_rate_unit: 'g_per_m2', seed_rate_direct_unit: null,
      seed_rate_pre_cultivation_unit: 'seeds_per_plant',
    });
    expect(crop.seed_rate_unit).toBe('g/m²');
  });

  it('keeps raw plant-health inheritance for its control instead of materializing a frozen selection', () => {
    const crop: Crop = { name: 'Synthetic', variety: 'Inherited', general_crop: 3,
      plant_health: null, inherited_fields: ['plant_health'],
      effective_values: { plant_health: { entries: [{ name: 'Parent entry' }] } } };
    expect(buildInitialFormData(crop, undefined, 'metric').plant_health).toBeNull();
    expect(buildInitialFormData({ ...crop, plant_health: { entries: [] }, inherited_fields: [] }, undefined, 'metric').plant_health).toEqual({ entries: [] });
  });

  it('uses the served library name with the established fallback order', () => {
    const entry = { name: 'Canonical', crop_species_name: 'Species', display_name: 'Localized' } as PublicCrop;
    expect(getPublicCropDraftName(entry)).toBe('Localized');
    expect(getPublicCropDraftName({ ...entry, display_name: '' })).toBe('Species');
    expect(getPublicCropDraftName({ ...entry, display_name: '', crop_species_name: '' })).toBe('Canonical');
  });

  it('retains explicit library provenance and precise sowing depth in an import draft', () => {
    const entry = {
      id: 15, version: 7, name: 'Carrot', variety: 'Synthetic', notes: 'Library note',
      distance_within_row_m: 0.126, row_spacing_m: 0.303,
      sowing_depth_m: 0.0125, sowing_depth_max_m: 0.025,
      specific_properties: { synthetic: 1 }, cultivation_types: ['direct_sowing'],
    } as PublicCrop;
    const draft = buildDraftFromPublicCrop(entry, 'metric');
    expect(draft).toMatchObject({
      source_public_crop: 15, source_public_version: 7, origin_type: 'imported',
      is_modified_from_source: false, notes: 'Library note',
      distance_within_row_cm: 13, row_spacing_cm: 30,
      sowing_depth_cm: 1.25, sowing_depth_max_cm: 2.5,
      cultivation_types: ['direct_sowing'],
    });
    expect(draft.specific_properties).not.toBe(entry.specific_properties);
    expect(entry.distance_within_row_m).toBe(0.126);
  });

  it.each([
    [['direct_sowing'], 'direct_sowing', { growth_duration_pre_cultivation_days: null, growth_duration_direct_sowing_days: 66 }],
    [['pre_cultivation', 'direct_sowing'], 'pre_cultivation', { growth_duration_pre_cultivation_days: 66, growth_duration_direct_sowing_days: null }],
    [[], '', { growth_duration_pre_cultivation_days: 66, growth_duration_direct_sowing_days: null }],
  ])('puts the entry\'s one growth duration into its default cultivation type: %j (#3500)', (types, type, expected) => {
    const entry = {
      id: 16, version: 1, name: 'Spinach', variety: '', growth_duration_days: 66, cultivation_types: types, cultivation_type: type,
    } as unknown as PublicCrop;
    const draft = buildDraftFromPublicCrop(entry, 'metric');
    expect(draft).toMatchObject(expected);
    expect(draft).not.toHaveProperty('growth_duration_days');
  });

  it('copies the localized preview description instead of the original-language notes', () => {
    const entry = {
      id: 22, version: 3, name: 'Tomate', variety: 'Moneymaker',
      notes: 'Deutsche Beschreibung', description: 'Nederlandse beschrijving',
      description_language_code: 'nl', original_language_code: 'de',
    } as PublicCrop;
    expect(buildDraftFromPublicCrop(entry, 'metric').notes).toBe('Nederlandse beschrijving');
  });

  it('preserves list-valued inheritance resets instead of sending empty strings', () => {
    expect(emptyInheritableValue('tags', ['old'])).toEqual([]);
    expect(emptyInheritableValue('notes', 'old')).toBe('');
    expect(emptyInheritableValue('growth_duration_direct_sowing_days', 42)).toBeNull();
    expect(emptyInheritableValue('specific_properties', { synthetic: 1 })).toEqual({});
  });

  it('resets cultivation and safety-margin fields to the inherit value, not the new-crop default', () => {
    expect(emptyInheritableValue('cultivation_type', 'direct_sowing')).toBe('');
    expect(emptyInheritableValue('cultivation_types', ['direct_sowing'])).toEqual([]);
    expect(emptyInheritableValue('sowing_calculation_safety_percent', 15)).toBeNull();
  });

  it('keeps the new-crop defaults for a crop without an inheritance baseline', () => {
    expect(buildInitialFormData(undefined, undefined, 'metric')).toMatchObject({
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'],
      sowing_calculation_safety_percent: 0,
    });
  });

  it('never writes growing methods, which the crop page manages (#3096)', () => {
    const methods = [{
      id: 7, name: 'Saatzwiebel', cultivation_type: 'direct_sowing' as const, growth_duration_days: 120, harvest_duration_days: null,
      propagation_duration_days: null, row_spacing_cm: null, distance_within_row_cm: null, timing_windows: [],
    }];
    const payload = JSON.parse(JSON.stringify(buildCropSavePayload({ id: 3, name: 'Zwiebel', growing_methods: methods })));
    expect(payload).not.toHaveProperty('growing_methods');
    expect(buildGeneralCropDraftForFirstVariety({ name: 'Zwiebel', variety: 'Rote', growing_methods: methods }))
      .not.toHaveProperty('growing_methods');
  });
});
