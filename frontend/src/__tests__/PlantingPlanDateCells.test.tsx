import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ActualOnlyPlanDateCell } from '../planting-plans/PlantingPlanDateCells';
import { hasOnlyActualDate, type PlantingPlanDateComparison } from '../planting-plans/plantingPlanActualDates';

const dates = (planned: string | null, actual: string | null): PlantingPlanDateComparison => (
  { activity: 'transplanting', planned, actual }
);

describe('Planned-mode hint for actual-only dates (#2659)', () => {
  it('applies only when the activity has an actual date but no planned date', () => {
    expect(hasOnlyActualDate(dates(null, '2025-05-10'))).toBe(true);
    expect(hasOnlyActualDate(dates(null, null))).toBe(false);
    expect(hasOnlyActualDate(dates('2025-05-08', '2025-05-10'))).toBe(false);
    expect(hasOnlyActualDate(dates('2025-05-08', null))).toBe(false);
    expect(hasOnlyActualDate({ ...dates(null, '2025-05-10'), activity: 'harvestStart', plannedDates: ['2025-07-01'] }))
      .toBe(false);
  });

  it('marks the empty cell, announces its meaning and shows the actual date on focus', async () => {
    render(<ActualOnlyPlanDateCell dates={dates(null, '2025-05-10')} hasFocus />);
    const hint = screen.getByTestId('cell-hint');
    expect(hint).toHaveTextContent('Ist-Termin erfasst');
    const description = await screen.findByRole('tooltip');
    expect(description).toHaveTextContent('Ist');
    expect(description).toHaveTextContent('10.5.2025');
    expect(description).toHaveTextContent('Terminansichten „Tatsächlich“ und „Plan mit Ist“');
  });

  it('shows the same hint on hover', async () => {
    render(<ActualOnlyPlanDateCell dates={dates(null, '2025-05-10')} hasFocus={false} />);
    await userEvent.setup().hover(screen.getByTestId('cell-hint'));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('10.5.2025');
  });
});
