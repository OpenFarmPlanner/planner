import { fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { publicCropAPI } from '../api/api';
import type { Crop, CropSupplierData, PublicCrop, Supplier } from '../api/types';
import { cropFileLabel } from '../crops/cropFileLabels';
import type { YieldBounds } from '../crops/cropMeasurements';
import { withStoredMeasurements } from '../crops/storedMeasurements';
import { GerminationSection } from '../crops/sections/GerminationSection';
import { SeedingSection } from '../crops/sections/SeedingSection';
import { SpacingDetailFields, SpacingSection } from '../crops/sections/SpacingSection';
import { SupplierOffersSection } from '../crops/sections/SupplierOffersSection';
import { YieldSection } from '../crops/sections/YieldSection';
import { useSupplierOfferEntries } from '../crops/supplierOfferEntries';
import { YieldFilterFields } from '../crops/YieldFilterFields';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { testMeasurements } from './helpers/measurements';
import { UsCustomaryProject } from './helpers/unitSystem';

const t = i18n.getFixedT('de', 'crops');

type SectionProps = {
  formData: Partial<Crop>;
  errors: Record<string, string>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: typeof t;
};

/** What the form holds after the last change. */
let current: Partial<Crop>;

interface FormProps {
  initial: Partial<Crop>;
  section: (props: SectionProps) => ReactElement;
  onSet: (name: string, value: unknown) => void;
}

function Form({ initial, section, onSet }: FormProps) {
  const [formData, setFormData] = useState(initial);
  return section({
    formData, errors: {}, t, onChange: (name, value) => {
      onSet(name, value);
      setFormData((previous) => ({ ...previous, [name]: value }));
    },
  });
}

const renderSection = (section: (props: SectionProps) => ReactElement, initial: Partial<Crop>, us = true) => {
  current = initial;
  const form = <Form initial={initial} section={section} onSet={(name, value) => { current = { ...current, [name]: value }; }} />;
  return render(us ? <UsCustomaryProject>{form}</UsCustomaryProject> : form);
};
const field = (name: string) => screen.getByLabelText(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

describe('crop form sections in US customary units', () => {
  const spacing = (props: SectionProps) => <><SpacingSection {...props} /><SpacingDetailFields {...props} showEstimatedCanopy /></>;

  it('keep 2.5 in and 1/8 in as typed, and restore the opened value', () => {
    renderSection(spacing, { row_spacing_cm: 25, sowing_depth_cm: 2, sowing_depth_max_cm: 3 });
    expect(field('Reihenabstand (in)')).toHaveValue('9,84');
    type('Pflanzabstand (in)', '2,5');
    expect(current.distance_within_row_cm).toBe(6.35);
    type('Reihenabstand (in)', '10');
    expect(current.row_spacing_cm).toBe(25.4);
    type('Reihenabstand (in)', '9,84');
    expect(current.row_spacing_cm).toBe(25);
    type('Saattiefe von (in)', '0,125');
    expect(current.sowing_depth_cm).toBe(0.3175);
    expect(field('Saattiefe von (in)')).toHaveValue('0,125');
    type('Pflanzendurchmesser (ft)', '2,5');
    expect(Number(current.estimated_canopy_diameter_m)).toBe(0.762);
  });

  it('two depths that read the same are one value', () => {
    renderSection(spacing, { sowing_depth_cm: 2, sowing_depth_max_cm: 3 });
    type('Saattiefe bis (in)', '0,79');
    expect(current.sowing_depth_max_cm).toBe(2);
  });

  it('keep whole centimetres in a metric project', () => {
    renderSection(spacing, { row_spacing_cm: 25 }, false);
    expect(field('Reihenabstand (cm)')).toHaveValue(25);
    type('Pflanzabstand (cm)', '40');
    expect(current.distance_within_row_cm).toBe(40);
    type('Saattiefe von (cm)', '1,5');
    expect(current.sowing_depth_cm).toBe(1.5);
  });

  it('take temperatures in whole degrees Fahrenheit', () => {
    renderSection((props) => <GerminationSection {...props} />, { germination_temperature_optimal_max_c: 20 });
    expect(field(t('germination.fields.germination_temperature_optimal_max_c', { unit: '°F' }))).toHaveValue('68');
    type(t('germination.fields.germination_temperature_optimal_min_c', { unit: '°F' }), '50');
    expect(current.germination_temperature_optimal_min_c).toBe(10);
  });

  it('take seed rates in oz/100 ft² and leave the thousand kernel weight in grams', () => {
    renderSection((props) => <SeedingSection {...props} />, {
      cultivation_types: ['direct_sowing'], seed_rate_direct_unit: 'g_per_m2', thousand_kernel_weight_g: 2.5,
    });
    type('Menge', '1,25');
    expect(field('Menge')).toHaveValue('1,25');
    expect(testMeasurements('us_customary').input(Number(current.seed_rate_direct_value), 'seedWeightPerArea')).toBe('1,25');
    expect(field('1000-Korn-Gewicht (g)')).toHaveValue('2,5');
    expect(screen.getByText('oz/100 ft²')).toBeInTheDocument();
  });

  it('take yields in lb and lb/ft², and keep the number when the unit changes', () => {
    renderSection((props) => <YieldSection {...props} />, { harvest_method: 'per_plant' });
    type('Erwarteter Ertrag (lb pro Pflanze)', '1,5');
    expect(current.expected_yield).toBe(0.68);
    fireEvent.mouseDown(screen.getAllByRole('combobox')[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Pro ft²' }));
    expect(field('Erwarteter Ertrag (lb/ft²)')).toHaveValue('1,5');
    expect(current.expected_yield).toBe(7.324);
  });

  it('take package sizes in ounces', () => {
    const saved = vi.fn<(rows: CropSupplierData[]) => void>();
    const initial = [{
      supplier_id: 1, supplier_product_name: 'Lettuce', packaging_sizes: [{ size_value: 50, size_unit: 'g' }],
    }] as unknown as CropSupplierData[];
    function Offers() {
      const [current, setRows] = useState(initial);
      return <SupplierOffersSection rows={current} onRowsChange={(rows) => { saved(rows); setRows(rows); }} entries={useSupplierOfferEntries(1)}
        supplierOptions={[{ id: 1, name: 'Seed Shop' } as Supplier]} showIssues={false} onCreateSupplier={vi.fn()} registerCreateSupplierButton={vi.fn()} />;
    }
    render(<UsCustomaryProject><Offers /></UsCustomaryProject>);
    const size = screen.getByDisplayValue('1,76');
    fireEvent.change(size, { target: { value: '1,25' } });
    expect(size).toHaveValue('1,25');
    expect(saved.mock.lastCall?.[0][0].packaging_sizes?.[0].size_value).toBeCloseTo(35.437, 3);
    fireEvent.change(size, { target: { value: '1,76' } });
    expect(saved.mock.lastCall?.[0][0].packaging_sizes?.[0].size_value).toBe(50);
  });
});

describe('YieldFilterFields', () => {
  it('stores the bounds in kg/m² and shows lb/ft²', () => {
    const changed = vi.fn();
    function Filter() {
      const [bounds, setBounds] = useState<YieldBounds>({ yieldMin: '', yieldMax: '' });
      return <YieldFilterFields bounds={bounds} onBoundChange={(bound, value) => {
        changed(bound, value);
        setBounds((previous) => ({ ...previous, [bound]: value }));
      }} />;
    }
    render(<UsCustomaryProject><Filter /></UsCustomaryProject>);
    const input = screen.getByLabelText(t('filters.yieldMin', { area: 'ft²' }));
    fireEvent.change(input, { target: { value: '1,5' } });
    expect(input).toHaveValue('1,5');
    expect(Number(changed.mock.lastCall?.[1])).toBeCloseTo(7.3236, 3);
    fireEvent.change(input, { target: { value: '' } });
    expect(changed).toHaveBeenLastCalledWith('yieldMin', '');
  });
});

describe('withStoredMeasurements', () => {
  const us = testMeasurements('us_customary');
  const entry = { id: 9, name: 'Lettuce', version: 1, row_spacing_m: 0.25 } as PublicCrop;
  let get: MockInstance<typeof publicCropAPI.get>;
  beforeEach(() => {
    get = vi.spyOn(publicCropAPI, 'get').mockResolvedValue({ data: entry } as never);
  });

  it('saves a value that reads like the stored one as the stored one, without loading the library', async () => {
    const stored = { source_public_crop: 9, row_spacing_cm: 25 } as Partial<Crop>;
    expect(await withStoredMeasurements({ ...stored, name: 'New', row_spacing_cm: 24.9936 }, stored, null, us))
      .toEqual({ ...stored, name: 'New' });
    expect(get).not.toHaveBeenCalled();
  });

  it('saves a value that reads like the library value as the library value', async () => {
    const stored = { source_public_crop: 9, row_spacing_cm: 30.48 } as Partial<Crop>;
    const typed = { ...stored, row_spacing_cm: 24.9936 };
    expect((await withStoredMeasurements(typed, stored, null, us)).row_spacing_cm).toBe(25);
    expect((await withStoredMeasurements({ row_spacing_cm: 24.9936 }, {}, entry, us)).row_spacing_cm).toBe(25);
    get.mockRejectedValueOnce(new Error('offline'));
    expect(await withStoredMeasurements(typed, stored, null, us)).toEqual(typed);
  });

  it('keeps a value the user did not change where it reads like the library value', async () => {
    const stored = {
      source_public_crop: 9, row_spacing_cm: 24.9936, distance_within_row_cm: 10, library_pinned_fields: ['row_spacing_m'],
    } as Partial<Crop>;
    expect((await withStoredMeasurements({ ...stored, distance_within_row_cm: 25.4 }, stored, null, us)).row_spacing_cm)
      .toBe(24.9936);
    expect(get).toHaveBeenCalled();
  });

  it('returns the form data as they are in a metric project', async () => {
    const typed = { source_public_crop: 9, row_spacing_cm: 24.9936 } as Partial<Crop>;
    expect(await withStoredMeasurements(typed, {}, null, testMeasurements())).toBe(typed);
    expect(get).not.toHaveBeenCalled();
  });
});

describe('cropFileLabel', () => {
  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('names metric units in every heading (%s)', async (language) => {
    await loadLanguages([language]);
    const translate = i18n.getFixedT(language, 'crops') as unknown as Parameters<typeof cropFileLabel>[0];
    expect(cropFileLabel(translate, 'form.rowSpacingCm')).toMatch(/\(cm\)$/);
    expect(cropFileLabel(translate, 'form.averageHarvestPieceWeight')).toMatch(/\(g /);
    expect(cropFileLabel(translate, 'germination.optimalTemperature')).toContain('°C');
    expect(cropFileLabel(translate, 'detail.seedUnits.gPerSqm')).toMatch(/^g.*m²$/);
    expect(cropFileLabel(translate, 'form.yieldUnitPerSqm')).toContain('m²');
  });
});
