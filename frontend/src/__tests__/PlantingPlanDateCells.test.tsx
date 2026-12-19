import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ActualOnlyPlanDateCell, PlannedHarvestTooltipText } from '../planting-plans/PlantingPlanDateCells';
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

  it('omits the calculated read-only line for an actual-only harvest date (#2770)', async () => {
    render(<ActualOnlyPlanDateCell
      dates={{ activity: 'harvestStart', planned: null, actual: '2026-06-05' }}
      hasFocus
      readOnlyReason={null}
    />);
    const description = await screen.findByRole('tooltip');
    expect(description).toHaveTextContent('Erntebeginn');
    expect(description).toHaveTextContent('5.6.2026');
    expect(description).toHaveTextContent('Terminansichten „Tatsächlich“ und „Plan mit Ist“');
    expect(description).not.toHaveTextContent('Der geplante Erntetermin wird berechnet.');
  });
});

describe('PlannedHarvestTooltipText (#2770)', () => {
  it('shows the missing-planting reason and expected date with transplanting basis for a history row', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{
          activity: 'harvestStart',
          planned: null,
          actual: null,
          estimate: '2026-05-19',
          estimateBasis: { activity: 'transplanting', date: '2026-03-20' },
        }}
        missingReason="Kein geplanter Pflanztermin, daher kein geplanter Erntetermin."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Erntebeginn',
      'Kein geplanter Pflanztermin, daher kein geplanter Erntetermin.',
      'Voraussichtlich 19.5.2026, berechnet ab Ist-Pflanztermin (20.3.2026).',
    ]);
  });

  it('names Ist-Aussaattermin for direct sowing', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{
          activity: 'harvestStart',
          planned: null,
          actual: null,
          estimate: '2026-10-09',
          estimateBasis: { activity: 'sowing', date: '2026-07-01' },
        }}
        missingReason="Kein geplanter Pflanztermin, daher kein geplanter Erntetermin."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Erntebeginn',
      'Kein geplanter Pflanztermin, daher kein geplanter Erntetermin.',
      'Voraussichtlich 9.10.2026, berechnet ab Ist-Aussaattermin (1.7.2026).',
    ]);
  });

  it('shows expected date before calculated reason when a planned harvest date deviates', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{
          activity: 'harvestEnd',
          planned: '2026-05-14',
          actual: null,
          estimate: '2026-05-16',
          estimateBasis: { activity: 'transplanting', date: '2026-04-06' },
        }}
        readOnlyReason="Der geplante Erntetermin wird berechnet."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Ernteende',
      'Voraussichtlich 16.5.2026, berechnet ab Ist-Pflanztermin (6.4.2026).',
      'Der geplante Erntetermin wird berechnet.',
    ]);
  });

  it('names Ist-Erntebeginn when expected harvest end is derived from actual harvest start', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{
          activity: 'harvestEnd',
          planned: '2026-05-14',
          actual: null,
          estimate: '2026-05-18',
          estimateBasis: { activity: 'harvestStart', date: '2026-05-08' },
        }}
        readOnlyReason="Der geplante Erntetermin wird berechnet."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Ernteende',
      'Voraussichtlich 18.5.2026, berechnet ab Ist-Erntebeginn (8.5.2026).',
      'Der geplante Erntetermin wird berechnet.',
    ]);
  });

  it('shows only the expected date when no single recorded basis explains it', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{
          activity: 'harvestStart',
          planned: '2026-05-04',
          actual: null,
          estimate: '2026-04-28',
        }}
        readOnlyReason="Der geplante Erntetermin wird berechnet."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Erntebeginn',
      'Voraussichtlich 28.4.2026.',
      'Der geplante Erntetermin wird berechnet.',
    ]);
  });

  it('shows only the calculated reason when planned harvest has no deviation', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{ activity: 'harvestStart', planned: '2026-05-04', actual: null }}
        readOnlyReason="Der geplante Erntetermin wird berechnet."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Erntebeginn',
      'Der geplante Erntetermin wird berechnet.',
    ]);
  });

  it('shows only the missing-duration message when crop lacks a needed duration', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{ activity: 'harvestStart', planned: null, actual: null }}
        missingReason="Nicht berechenbar, da für diese Kultur keine Wachstumsdauer hinterlegt ist."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Erntebeginn',
      'Nicht berechenbar, da für diese Kultur keine Wachstumsdauer hinterlegt ist.',
    ]);
  });

  it('keeps the full planned-date list for perennial plans with several harvest periods', () => {
    const { container } = render(
      <PlannedHarvestTooltipText
        dates={{
          activity: 'harvestStart',
          planned: '2027-01-01',
          plannedDates: ['2027-01-01', '2027-12-20'],
          actual: null,
        }}
        readOnlyReason="Der geplante Erntetermin wird berechnet."
      />,
    );
    const lines = Array.from(container.querySelectorAll('span > span')).map(node => node.textContent);
    expect(lines).toEqual([
      'Erntebeginn',
      'Plan 1.1.2027 · 20.12.2027',
      'Der geplante Erntetermin wird berechnet.',
    ]);
  });
});
