import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PlantingPlan } from '../api/types';
import { IndividualPlantGenerationDialog } from '../planting-plans/IndividualPlantGenerationDialog';
import { PlannedHarvestDates } from '../planting-plans/PlannedHarvestDates';

const api = vi.hoisted(() => ({ patch: vi.fn() }));
vi.mock('../api/api', () => ({ plantingPlanAPI: api }));

const plan = { id: 7, planting_date: '2026-04-01' } as PlantingPlan & { id: number };

describe('field errors in planting plan forms (#2711)', () => {
  it('shows wrong harvest dates after saving and focuses the first', () => {
    render(<PlannedHarvestDates plan={plan} onSaved={vi.fn()} onDirtyChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Erntetermine bearbeiten' }));
    const [start, end] = screen.getAllByLabelText(/^Ernte(beginn|ende)$/, { selector: 'input' });
    fireEvent.change(start, { target: { value: '2026-03-01' } });
    fireEvent.change(end, { target: { value: '2026-02-01' } });
    expect(start).toHaveAttribute('aria-invalid', 'false');
    const save = screen.getByRole('button', { name: 'Speichern' });
    fireEvent.click(save);
    expect(start).toHaveFocus();
    expect(start).toHaveAttribute('aria-invalid', 'true');
    expect(end).toHaveAttribute('aria-invalid', 'true');
    end.focus();
    fireEvent.click(save);
    expect(start).toHaveFocus();
    expect(api.patch).not.toHaveBeenCalled();
    fireEvent.change(start, { target: { value: '2026-05-01' } });
    expect(start).toHaveAttribute('aria-invalid', 'false');
  });

  it('shows a missing plant count at its field and applies once it is entered', () => {
    const onConfirm = vi.fn();
    render(<IndividualPlantGenerationDialog dimensions={{ width: 2, height: 5 }}
      suggestedSpacing={{ plantSpacing: 0.3, rowSpacing: 0.5 }} occupied={[]} existingCount={0}
      onConfirm={onConfirm} onClose={vi.fn()} />);
    const count = screen.getByRole('textbox', { name: 'Zusätzliche Pflanzen' });
    expect(count).toHaveAttribute('aria-invalid', 'false');
    const apply = screen.getByRole('button', { name: 'Positionen übernehmen' });
    fireEvent.click(apply);
    expect(count).toHaveFocus();
    expect(count).toHaveAccessibleDescription('Gib eine positive ganze Anzahl ein.');
    expect(screen.getAllByText('Gib eine positive ganze Anzahl ein.')).toHaveLength(1);
    apply.focus();
    fireEvent.click(apply);
    expect(count).toHaveFocus();
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(count, { target: { value: '3' } });
    expect(count).toHaveAttribute('aria-invalid', 'false');
    fireEvent.click(apply);
    expect(onConfirm).toHaveBeenCalledWith(expect.any(Array));
  });
});
