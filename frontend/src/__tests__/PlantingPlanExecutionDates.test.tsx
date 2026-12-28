import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { plantingPlanAPI } from '../api/api';
import { PlantingPlanExecutionDates } from '../planting-plans/PlantingPlanExecutionDates';

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return { ...actual, plantingPlanAPI: { ...actual.plantingPlanAPI, patch: vi.fn() } };
});

const plan = {
  id: 7, crop: 1, bed: 2, planting_date: '2026-04-04', cultivation_type: 'direct_sowing' as const,
  actual_sowing_date: null,
};
const label = 'Ist-Aussaattermin';

function renderDates(actual: string | null = null) {
  render(<PlantingPlanExecutionDates plan={{ ...plan, actual_sowing_date: actual }} group="planting" editable
    onSaved={vi.fn()} onDirtyChange={vi.fn()} />);
}

describe('actual dates in the plan details (#3205)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(plantingPlanAPI.patch).mockResolvedValue({ data: {} } as never);
  });

  it('refuses a future date at its field and saves the corrected one', async () => {
    const user = userEvent.setup();
    renderDates();
    await user.click(screen.getByRole('button', { name: 'Ist-Termine erfassen' }));
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: '2099-04-04' } });
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(plantingPlanAPI.patch).not.toHaveBeenCalled();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Dieses Datum liegt in der Zukunft.');
    expect(input).toHaveFocus();

    fireEvent.change(input, { target: { value: '2026-04-05' } });
    expect(input).toHaveAttribute('aria-invalid', 'false');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(plantingPlanAPI.patch).toHaveBeenCalledWith(7, { actual_sowing_date: '2026-04-05' }, undefined);
  });

  it('does not check a stored future date that stays unchanged', async () => {
    const user = userEvent.setup();
    renderDates('2099-04-04');
    await user.click(screen.getByRole('button', { name: 'Ist-Termine erfassen' }));
    expect(screen.getByLabelText(label)).toHaveAttribute('aria-invalid', 'false');
    await user.click(screen.getByRole('button', { name: `Datum löschen · ${label}` }));
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(plantingPlanAPI.patch).toHaveBeenCalledWith(7, { actual_sowing_date: null }, undefined);
  });
});
