import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlantingPlan } from '../api/types';
import i18n from '../i18n';
import { GraphicalCropPreview } from '../pages/GraphicalCropPreview';
import { indexBedCultivations, plantingLabels, projectBedCultivation, type CropReference } from '../pages/graphicalCultivation';

const season = { start_date: '2026-01-01', end_date: '2026-12-31' };
const plan = (id: number, changes: Partial<PlantingPlan> = {}): PlantingPlan => ({
  id, bed: 20, crop: 3, crop_name: 'Möhre', planting_date: '2026-05-15',
  harvest_date: '2026-07-10', harvest_end_date: '2026-07-24', occupancy_end_date: '2026-07-24', ...changes,
});

function renderPlantings(reference: CropReference, onSelectLayout = vi.fn(), onPlacePlan = vi.fn()) {
  const cultivations = indexBedCultivations([plan(16), plan(17), plan(18, { crop: 4, crop_name: 'Salat' })]).get(20) ?? [];
  render(<GraphicalCropPreview reference={reference} entries={projectBedCultivation(cultivations, reference, season)}
    loading={false} failed={false} refresh={vi.fn()} positionedPlans={new Set([16, 17])} onSelectLayout={onSelectLayout}
    placePlans={new Set([18])} onPlacePlan={onPlacePlan} labels={plantingLabels(cultivations, i18n.t)} />);
  return screen.getByRole('region', { name: 'Pflanzungen' });
}

describe('Graphic plantings of the selected bed', () => {
  it('lists actionable rows with the crop first, dated roles and a plan number only for look-alikes (#2124)', () => {
    const onSelectLayout = vi.fn();
    const onPlacePlan = vi.fn();
    const plantings = renderPlantings({ kind: 'date', date: '2026-05-20', today: false }, onSelectLayout, onPlacePlan);
    expect(within(plantings).getByRole('heading', { level: 3 })).toHaveTextContent(/^Pflanzungen$/);
    expect(plantings).toHaveTextContent('Stichtag für Kulturen · 20.5.2026');
    const rows = within(plantings).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const layouts = within(plantings).getAllByRole('button', { name: /^Möhre ?· Anbauplan 1[67]\b/ });
    expect(layouts).toHaveLength(2);
    expect(layouts[0]).toHaveTextContent('Möhre · Anbauplan 16Geplantes WachstumGeplante Belegung · 15.5.2026 bis 24.7.2026');
    fireEvent.click(layouts[1]);
    expect(onSelectLayout).toHaveBeenCalledWith(17);
    expect(rows[2]).toHaveTextContent(/^SalatGeplantes Wachstum/);
    expect(rows[2]).not.toHaveTextContent('Anbauplan');
    fireEvent.click(within(rows[2]).getByRole('button', { name: 'Grafisch platzieren' }));
    expect(onPlacePlan).toHaveBeenCalledWith(18);
  });

  it('says the harvest and occupancy periods once each', () => {
    const harvest = renderPlantings({ kind: 'date', date: '2026-07-15', today: false });
    expect(within(harvest).getAllByRole('listitem')[0]).toHaveTextContent(
      'Geplante Ernte · 10.7.2026 bis 24.7.2026Geplante Belegung · 15.5.2026 bis 24.7.2026');
  });

  it('names a range as such and shows only the occupancy in it', () => {
    const range = renderPlantings({ kind: 'range', start: '2026-05-01', end: '2026-05-31' });
    expect(range).toHaveTextContent('Stichtag für Kulturen · Zeitraum · 1.5.2026 bis 31.5.2026');
    expect(range).not.toHaveTextContent(/Geplantes Wachstum|Geplante Ernte/);
    expect(within(range).getAllByRole('listitem')[0]).toHaveTextContent('Geplante Belegung · 15.5.2026 bis 24.7.2026');
  });
});
