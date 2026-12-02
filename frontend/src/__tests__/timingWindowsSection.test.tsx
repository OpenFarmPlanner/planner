import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';

import i18n from '../i18n/config';
import type { CropTimingWindow } from '../api/types';
import { TimingWindowsSection } from '../crops/sections/TimingWindowsSection';
import { validateCrop } from '../crops/validation';
import { emptyTimingWindow } from '../crops/timingWindows';

const t = i18n.getFixedT('de', 'crops') as unknown as TFunction;

const decade = (kind: CropTimingWindow['kind'], fields: Partial<CropTimingWindow>): CropTimingWindow => ({
  ...emptyTimingWindow(kind, 'decade'),
  ...fields,
});

function Harness({ initial, errors = {}, isPerennial }: {
  initial: CropTimingWindow[]; errors?: Record<string, string>; isPerennial?: boolean;
}) {
  const [windows, setWindows] = useState(initial);
  return (
    <>
      <TimingWindowsSection windows={windows} errors={errors} onChange={setWindows} t={t} isPerennial={isPerennial} />
      <output data-testid="windows">{JSON.stringify(windows)}</output>
    </>
  );
}

const currentWindows = (): CropTimingWindow[] => JSON.parse(screen.getByTestId('windows').textContent ?? '[]');
const group = (name: string): HTMLElement => screen.getByRole('group', { name });

describe('TimingWindowsSection', () => {
  it('shows four kinds in order, each with an add button for a non-perennial crop', () => {
    render(<Harness initial={[]} />);
    const groups = screen.getAllByRole('group');
    expect(groups.map((element) => element.getAttribute('aria-label')))
      .toEqual(['Anzuchtzeitraum', 'Direktsaatzeitraum', 'Pflanzzeitraum', 'Erntefenster']);
    expect(groups.map((element) => element.textContent?.split('Zeitraum hinzufügen')[0]))
      .toEqual(['Anzucht', 'Direktsaat', 'Pflanzung', 'Ernte']);
    expect(screen.getAllByRole('button', { name: 'Zeitraum hinzufügen' })).toHaveLength(4);
  });

  it('hides the harvest reference editor for perennial crops', () => {
    render(<Harness initial={[]} isPerennial />);
    expect(screen.queryByRole('group', { name: 'Erntefenster' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Zeitraum hinzufügen' })).toHaveLength(3);
  });

  it('explains the section with a focusable info icon instead of a paragraph', () => {
    render(<Harness initial={[]} />);
    const help = t('timingWindows.harvestReferenceHelp');
    const icon = screen.getByRole('img', { name: help });
    expect(icon).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('heading', { name: 'Zeiträume' })).toBeInTheDocument();
    expect(screen.queryByText(help)).toBeNull();
  });

  it('puts the third of the month before the month', () => {
    render(<Harness initial={[decade('direct_sowing', { start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late' })]} />);
    const selects = within(group('Direktsaatzeitraum')).getAllByRole('combobox');
    expect(selects.map((select) => select.getAttribute('aria-label')))
      .toEqual(['Von: Monatsdrittel', 'Von: Monat', 'Bis: Monatsdrittel', 'Bis: Monat']);
  });

  it('adds a month row and fills it with native selects', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.click(within(group('Direktsaatzeitraum')).getByRole('button', { name: 'Zeitraum hinzufügen' }));

    const row = within(group('Direktsaatzeitraum'));
    await user.selectOptions(row.getByLabelText('Von: Monatsdrittel'), 'Anfang');
    await user.selectOptions(row.getByLabelText('Von: Monat'), 'März');
    await user.selectOptions(row.getByLabelText('Bis: Monatsdrittel'), 'Mitte');
    await user.selectOptions(row.getByLabelText('Bis: Monat'), 'Mai');

    expect(currentWindows()).toEqual([decade('direct_sowing', {
      start_month: 3, start_decade: 'early', end_month: 5, end_decade: 'mid',
    })]);
  });

  it('clears the values when the unit of a row is switched', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[decade('planting', { start_month: 7, start_decade: 'early', end_month: 9, end_decade: 'late' })]} />);
    await user.click(within(group('Pflanzzeitraum')).getByRole('button', { name: 'KW' }));

    expect(currentWindows()).toEqual([emptyTimingWindow('planting', 'iso_week')]);
    const weekSelect = within(group('Pflanzzeitraum')).getByLabelText('Von: Kalenderwoche');
    expect(within(weekSelect).getAllByRole('option')).toHaveLength(53);
    expect(within(weekSelect).getByRole('option', { name: 'KW 52' })).toBeInTheDocument();
    expect(within(weekSelect).queryByRole('option', { name: 'KW 53' })).toBeNull();
  });

  it('starts a new row in the unit of the row added last', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.click(within(group('Anzuchtzeitraum')).getByRole('button', { name: 'Zeitraum hinzufügen' }));
    await user.click(within(group('Anzuchtzeitraum')).getByRole('button', { name: 'KW' }));
    await user.click(within(group('Pflanzzeitraum')).getByRole('button', { name: 'Zeitraum hinzufügen' }));

    expect(currentWindows().map((window) => [window.kind, window.unit])).toEqual([
      ['pre_cultivation', 'iso_week'],
      ['planting', 'iso_week'],
    ]);
  });

  it('notes a window across the turn of the year', () => {
    render(<Harness initial={[decade('direct_sowing', { start_month: 11, start_decade: 'early', end_month: 2, end_decade: 'late' })]} />);
    expect(screen.getByText('Über den Jahreswechsel')).toBeInTheDocument();
  });

  it('does not note an ordinary or incomplete window', () => {
    render(<Harness initial={[
      decade('direct_sowing', { start_month: 3, start_decade: 'early', end_month: 5, end_decade: 'late' }),
      decade('planting', { start_month: 11, start_decade: 'early' }),
    ]} />);
    expect(screen.queryByText('Über den Jahreswechsel')).toBeNull();
  });

  it('removes a row', () => {
    render(<Harness initial={[decade('planting', { start_month: 5, start_decade: 'mid', end_month: 6, end_decade: 'early' })]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Zeitraum entfernen' }));
    expect(currentWindows()).toEqual([]);
  });

  it('keeps the same input and draft value when earlier rows are removed or inserted', () => {
    const first = decade('direct_sowing', { start_month: 3, start_decade: 'early' });
    const second = decade('direct_sowing', { start_month: 9, start_decade: 'late' });
    render(<Harness initial={[first, second]} />);
    const sowing = within(group('Direktsaatzeitraum'));
    const secondStart = sowing.getAllByLabelText('Von: Monat')[1];
    secondStart.focus();
    fireEvent.change(secondStart, { target: { value: '10' } });

    fireEvent.click(sowing.getAllByRole('button', { name: 'Zeitraum entfernen' })[0]);
    expect(sowing.getByLabelText('Von: Monat')).toBe(secondStart);
    expect(secondStart).toHaveFocus();

    fireEvent.click(within(group('Anzuchtzeitraum')).getByRole('button', { name: 'Zeitraum hinzufügen' }));
    expect(sowing.getByLabelText('Von: Monat')).toBe(secondStart);
    expect(secondStart).toHaveFocus();
    expect(currentWindows()).toEqual([
      emptyTimingWindow('pre_cultivation', 'decade'), { ...second, start_month: 10 },
    ]);
  });

  it('shows the field message of an incomplete row', () => {
    render(<Harness
      initial={[decade('planting', { start_month: 5, start_decade: 'mid' })]}
      errors={{ 'timing_windows.0': 'Bitte Anfang und Ende angeben.' }}
    />);
    expect(within(group('Pflanzzeitraum')).getByText('Bitte Anfang und Ende angeben.')).toBeInTheDocument();
  });
});

describe('validateCrop with timing windows', () => {
  const tValidation = i18n.getFixedT('de', 'crops') as unknown as TFunction;

  it('refuses to save an incomplete row and names it', () => {
    const result = validateCrop({
      name: 'Möhre',
      timing_windows: [
        decade('direct_sowing', { start_month: 3, start_decade: 'early', end_month: 5, end_decade: 'late' }),
        { ...emptyTimingWindow('planting', 'iso_week'), start_week: 30 },
      ],
    }, tValidation, 'submit', false);
    expect(result.isValid).toBe(false);
    expect(result.errors).toEqual({ 'timing_windows.1': 'Bitte Anfang und Ende angeben.' });
  });

  it('accepts complete rows', () => {
    const result = validateCrop({
      name: 'Möhre',
      timing_windows: [{ ...emptyTimingWindow('planting', 'iso_week'), start_week: 30, end_week: 30 }],
    }, tValidation, 'submit', false);
    expect(result.errors).toEqual({});
  });
});
