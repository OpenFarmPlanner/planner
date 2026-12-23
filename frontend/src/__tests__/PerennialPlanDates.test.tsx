import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { plantingPlanAPI } from '../api/api';
import type { PlantingPlan } from '../api/types';
import i18n, { loadLanguages } from '../i18n/config';
import { PerennialPlanDates } from '../planting-plans/PerennialPlanDates';
import { ClearingDateReviewIndicator } from '../components/planting-plans/ClearingDateReviewIndicator';

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    plantingPlanAPI: { ...actual.plantingPlanAPI, patch: vi.fn(), remainingArea: vi.fn() },
  };
});

/** A blackberry recorded only by its actual planting in 2006, before the first season (#2700). */
const existingBlackberry = {
  id: 7, crop: 3, bed: null, planting_date: null, cultivation_type: 'purchased_transplant',
  actual_transplanting_date: '2006-01-01', operational_start_date: '2006-01-01',
  crop_life_cycle: 'perennial', crop_standing_time_years: 20,
  clearing_date: '2026-01-01', suggested_clearing_date: '2026-01-01',
  clearing_date_review: { standing_time_end: '2026-01-01' },
} as unknown as PlantingPlan & { id: number };

describe('PerennialPlanDates', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await loadLanguages(['en']);
    await i18n.changeLanguage('en');
  });

  it('explains an expired standing time and edits the removal date of an actual-only planting', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    vi.mocked(plantingPlanAPI.patch).mockResolvedValue({
      data: { ...existingBlackberry, clearing_date: '2035-12-31', clearing_date_review: null },
    } as never);
    render(<PerennialPlanDates plan={existingBlackberry} editable onSaved={onSaved} onDirtyChange={vi.fn()} />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      /usual productive lifespan ended on .*2026.*, before this season\. If the crop is still standing/,
    );
    expect(screen.queryByText('Enter the planting date first.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit crop removal date' }));
    const input = screen.getByLabelText('Crop removal date');
    await user.clear(input);
    await user.type(input, '2035-12-31');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(plantingPlanAPI.patch).toHaveBeenCalledWith(7, { clearing_date: '2035-12-31' }, undefined);
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ clearing_date: '2035-12-31' }));
  });

  it('keeps save enabled for a wrong date and shows the error at the field (#2711)', async () => {
    const user = userEvent.setup();
    render(<PerennialPlanDates plan={existingBlackberry} editable onSaved={vi.fn()} onDirtyChange={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Edit crop removal date' }));
    const input = screen.getByLabelText('Crop removal date');
    await user.clear(input);
    expect(input).toHaveAttribute('aria-invalid', 'false');
    const save = screen.getByRole('button', { name: 'Save' });
    await user.click(save);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription('Enter a date on or after planting.');
    await user.click(save);
    expect(input).toHaveFocus();
    expect(plantingPlanAPI.patch).not.toHaveBeenCalled();
    await user.type(input, '2035-12-31');
    expect(input).toHaveAttribute('aria-invalid', 'false');
  });

  it('marks the plan in the table until the removal date is revised', () => {
    const { rerender } = render(<ClearingDateReviewIndicator review={{ standing_time_end: null }} />);
    expect(screen.getByRole('button', {
      name: 'Crop removal date missing or before this season. If the crop is still standing, enter it in Plan details.',
    })).toBeInTheDocument();
    rerender(<ClearingDateReviewIndicator review={null} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
