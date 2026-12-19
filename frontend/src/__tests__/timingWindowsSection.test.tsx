import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';

import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import type { CropTimingWindow } from '../api/types';
import { TimingWindowsSection } from '../crops/sections/TimingWindowsSection';
import { validateCrop } from '../crops/validation';
import {
  emptyTimingWindow,
  HARVEST_TIMING_WINDOW_KINDS,
  SEASONAL_TIMING_WINDOW_KINDS,
  TIMING_WINDOW_KINDS,
} from '../crops/timingWindows';

const t = i18n.getFixedT('de', 'crops') as unknown as TFunction;

const decade = (kind: CropTimingWindow['kind'], fields: Partial<CropTimingWindow>): CropTimingWindow => ({
  ...emptyTimingWindow(kind, 'decade'),
  ...fields,
});

function Harness({ initial, errors = {}, kinds, showTitle }: {
  initial: CropTimingWindow[];
  errors?: Record<string, string>;
  kinds?: readonly CropTimingWindow['kind'][];
  showTitle?: boolean;
}) {
  const [windows, setWindows] = useState(initial);
  return (
    <>
      <TimingWindowsSection windows={windows} errors={errors} onChange={setWindows} t={t} kinds={kinds} showTitle={showTitle} />
      <output data-testid="windows">{JSON.stringify(windows)}</output>
    </>
  );
}

const currentWindows = (): CropTimingWindow[] => JSON.parse(screen.getByTestId('windows').textContent ?? '[]');
const group = (name: string): HTMLElement => screen.getByRole('group', { name });

describe('TimingWindowsSection', () => {
  it('shows the three non-harvest seasonal kinds by default, each with an add button', () => {
    render(<Harness initial={[]} />);
    const groups = screen.getAllByRole('group');
    expect(groups.map((element) => element.getAttribute('aria-label')))
      .toEqual(['Anzuchtfenster', 'Direktsaatfenster', 'Pflanzfenster']);
    expect(groups.map((element) => element.textContent?.split('Hinzufügen')[0]))
      .toEqual(['Anzucht', 'Direktsaat', 'Pflanzung']);
    expect(screen.queryByRole('group', { name: 'Erntefenster' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Hinzufügen ·/ })).toHaveLength(3);
  });

  it('renders only harvest windows without section heading when embedded in the single-cycle tab and keeps other kinds intact', async () => {
    const user = userEvent.setup();
    const sowing = decade('direct_sowing', { start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late' });
    render(<Harness initial={[sowing]} kinds={HARVEST_TIMING_WINDOW_KINDS} showTitle={false} />);
    expect(screen.queryByRole('heading', { name: 'Saisonale Zeiträume' })).toBeNull();
    expect(screen.getAllByRole('group').map((element) => element.getAttribute('aria-label'))).toEqual(['Erntefenster']);

    await user.click(within(group('Erntefenster')).getByRole('button', { name: /^Hinzufügen ·/ }));
    const harvestGroup = within(group('Erntefenster'));
    await user.selectOptions(harvestGroup.getByLabelText('Von: Monatsdrittel'), 'Anfang');
    await user.selectOptions(harvestGroup.getByLabelText('Von: Monat'), 'Juli');
    await user.selectOptions(harvestGroup.getByLabelText('Bis: Monatsdrittel'), 'Ende');
    await user.selectOptions(harvestGroup.getByLabelText('Bis: Monat'), 'August');

    expect(currentWindows()).toEqual([
      sowing,
      decade('harvest', { start_month: 7, start_decade: 'early', end_month: 8, end_decade: 'late' }),
    ]);
  });

  it('shows only its heading and add actions when empty', () => {
    render(<Harness initial={[]} />);
    expect(screen.getByRole('heading', { name: 'Saisonale Zeiträume' })).toBeVisible();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(SEASONAL_TIMING_WINDOW_KINDS.length);
  });

  it('puts the third of the month before the month', () => {
    render(<Harness initial={[decade('direct_sowing', { start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late' })]} />);
    fireEvent.click(screen.getByRole('button', { name: /Bearbeiten · Direktsaatfenster 1 · April bis Mai/ }));
    const selects = within(group('Direktsaatfenster')).getAllByRole('combobox');
    expect(selects.map((select) => select.getAttribute('aria-label')))
      .toEqual(['Anbauumgebung', 'Von: Monatsdrittel', 'Von: Monat', 'Bis: Monatsdrittel', 'Bis: Monat']);
  });

  it('limits a window to a growing environment and keeps it when the unit changes', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[decade('direct_sowing', { start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late' })]} />);
    await user.click(screen.getByRole('button', { name: /Bearbeiten · Direktsaatfenster 1 · April bis Mai/ }));
    const row = within(group('Direktsaatfenster'));
    expect(row.getByLabelText<HTMLSelectElement>('Anbauumgebung').value).toBe('');
    expect(row.getByRole('option', { name: 'Allgemein' })).toBeInTheDocument();

    await user.selectOptions(row.getByLabelText('Anbauumgebung'), 'Folientunnel');
    expect(currentWindows()).toEqual([decade('direct_sowing', {
      start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late', environment: 'polytunnel',
    })]);
    await user.click(row.getByRole('button', { name: 'KW' }));
    expect(currentWindows()).toEqual([emptyTimingWindow('direct_sowing', 'iso_week', 'polytunnel')]);
    await user.selectOptions(row.getByLabelText('Anbauumgebung'), 'Allgemein');
    expect(currentWindows()).toEqual([emptyTimingWindow('direct_sowing', 'iso_week')]);
  });

  it('names the growing environment in the collapsed summary', () => {
    render(<Harness initial={[
      decade('direct_sowing', { start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late' }),
      decade('direct_sowing', { start_month: 2, start_decade: 'early', end_month: 3, end_decade: 'late', environment: 'greenhouse' }),
    ]} />);
    expect(screen.getByRole('button', { name: /Bearbeiten · Direktsaatfenster 2 · Gewächshaus: Februar bis März/ }))
      .toBeInTheDocument();
  });

  it('adds a month row and fills it with native selects', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.click(within(group('Direktsaatfenster')).getByRole('button', { name: /^Hinzufügen ·/ }));

    const row = within(group('Direktsaatfenster'));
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
    await user.click(screen.getByRole('button', { name: /^Bearbeiten · Pflanzfenster/ }));
    await user.click(within(group('Pflanzfenster')).getByRole('button', { name: 'KW' }));

    expect(currentWindows()).toEqual([emptyTimingWindow('planting', 'iso_week')]);
    const weekSelect = within(group('Pflanzfenster')).getByLabelText('Von: Kalenderwoche');
    expect(within(weekSelect).getAllByRole('option')).toHaveLength(53);
    expect(within(weekSelect).getByRole('option', { name: 'KW 52' })).toBeInTheDocument();
    expect(within(weekSelect).queryByRole('option', { name: 'KW 53' })).toBeNull();
  });

  it('starts a new row in the unit of the row added last', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[]} />);
    await user.click(within(group('Anzuchtfenster')).getByRole('button', { name: /^Hinzufügen ·/ }));
    await user.click(within(group('Anzuchtfenster')).getByRole('button', { name: 'KW' }));
    await user.click(within(group('Pflanzfenster')).getByRole('button', { name: /^Hinzufügen ·/ }));

    expect(currentWindows().map((window) => [window.kind, window.unit])).toEqual([
      ['pre_cultivation', 'iso_week'],
      ['planting', 'iso_week'],
    ]);
  });

  it('notes a window across the turn of the year', () => {
    render(<Harness initial={[decade('direct_sowing', { start_month: 11, start_decade: 'early', end_month: 2, end_decade: 'late' })]} />);
    fireEvent.click(screen.getByRole('button', { name: /Bearbeiten · Direktsaatfenster 1 · November bis Februar/ }));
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
    fireEvent.click(screen.getByRole('button', { name: /^Zeitraum entfernen ·/ }));
    expect(currentWindows()).toEqual([]);
  });

  it('keeps the same input and draft value when earlier rows are removed or inserted', () => {
    const first = decade('direct_sowing', { start_month: 3, start_decade: 'early' });
    const second = decade('direct_sowing', { start_month: 9, start_decade: 'late' });
    render(<Harness initial={[first, second]} />);
    const sowing = within(group('Direktsaatfenster'));
    const secondStart = sowing.getAllByLabelText('Von: Monat')[1];
    secondStart.focus();
    fireEvent.change(secondStart, { target: { value: '10' } });

    fireEvent.click(sowing.getAllByRole('button', { name: /^Zeitraum entfernen ·/ })[0]);
    expect(sowing.getByLabelText('Von: Monat')).toBe(secondStart);
    expect(sowing.getByRole('button', { name: /^Hinzufügen/ })).toHaveFocus();

    fireEvent.click(within(group('Anzuchtfenster')).getByRole('button', { name: /^Hinzufügen ·/ }));
    expect(sowing.getByLabelText('Von: Monat')).toBe(secondStart);
    expect(within(group('Anzuchtfenster')).getByRole('button', { name: 'Monat' })).toHaveFocus();
    expect(currentWindows()).toEqual([
      emptyTimingWindow('pre_cultivation', 'decade'), { ...second, start_month: 10 },
    ]);
  });

  it('finishes only complete rows and preserves other open drafts in mixed categories', async () => {
    const user = userEvent.setup();
    const first = decade('pre_cultivation', { start_month: 11, start_decade: 'mid', end_month: 2, end_decade: 'early' });
    const weeks = { ...emptyTimingWindow('harvest', 'iso_week'), start_week: 50, end_week: 3 };
    render(<Harness initial={[first, weeks]} kinds={TIMING_WINDOW_KINDS} />);
    const harvest = within(group('Erntefenster'));
    const propagation = within(group('Anzuchtfenster'));
    await user.click(propagation.getByRole('button', { name: /^Hinzufügen/ }));
    await user.click(propagation.getByRole('button', { name: 'Fertig' }));
    expect(propagation.getByRole('alert')).toHaveTextContent('Bitte Anfang und Ende angeben.');
    const start = propagation.getByLabelText('Von: Monat');
    await user.selectOptions(start, '6');

    await user.click(harvest.getByRole('button', { name: /Bearbeiten · Erntefenster 1 · KW 50 bis 3/ }));
    expect(harvest.getByRole('button', { name: 'KW' })).toHaveFocus();
    await user.selectOptions(harvest.getByLabelText('Bis: Kalenderwoche'), '4');
    await user.click(harvest.getByRole('button', { name: 'Fertig' }));
    expect(harvest.getByRole('button', { name: /Bearbeiten · Erntefenster 1 · KW 50 bis 4/ })).toHaveFocus();
    expect(propagation.getByText('Mitte November bis Anfang Februar')).toBeVisible();
    expect(propagation.getByLabelText('Von: Monat')).toBe(start);
    expect(start).toHaveValue('6');
    expect(currentWindows()).toEqual([first, decade('pre_cultivation', { start_month: 6 }), { ...weeks, end_week: 4 }]);
  });

  it('deletes the middle, last and first of three summaries by identity', async () => {
    const user = userEvent.setup();
    const initial = [8, 10, 12].map(start_week => ({ ...emptyTimingWindow('harvest', 'iso_week'), start_week, end_week: 16 }));
    render(<Harness initial={initial} kinds={HARVEST_TIMING_WINDOW_KINDS} showTitle={false} />);
    for (const [index, remaining] of [[2, [8, 12]], [2, [8]], [1, []]] as const) {
      await user.click(screen.getByRole('button', { name: new RegExp(`^Zeitraum entfernen · Erntefenster ${index} ·`) }));
      expect(currentWindows().map(window => window.start_week)).toEqual(remaining);
      expect(within(group('Erntefenster')).getByRole('button', { name: /^Hinzufügen/ })).toHaveFocus();
    }
    expect(within(group('Erntefenster')).getByText('Hinzufügen')).toBeVisible();
  });

  it('shows the field message of an incomplete row', () => {
    render(<Harness
      initial={[decade('planting', { start_month: 5, start_decade: 'mid' })]}
      errors={{ 'timing_windows.0': 'Bitte Anfang und Ende angeben.' }}
    />);
    expect(within(group('Pflanzfenster')).getByText('Bitte Anfang und Ende angeben.')).toBeInTheDocument();
  });
});

describe('validateCrop with timing windows', () => {
  const tValidation = i18n.getFixedT('de', 'crops') as unknown as TFunction;

  it('refuses to save an incomplete row and names it, including harvest windows on perennial crops', () => {
    const result = validateCrop({
      name: 'Möhre',
      planning_type: 'perennial',
      timing_windows: [
        decade('direct_sowing', { start_month: 3, start_decade: 'early', end_month: 5, end_decade: 'late' }),
        { ...emptyTimingWindow('harvest', 'iso_week'), start_week: 30 },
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

describe('TimingWindowsSection terminology (#2133)', () => {
  beforeAll(async () => { await loadLanguages(); });
  afterEach(async () => { await i18n.changeLanguage('de'); });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('shares the detail title and short headings, keeping standalone names for accessible labels (%s)', async (language) => {
    await i18n.changeLanguage(language);
    const localized = i18n.getFixedT(language, 'crops') as unknown as TFunction;
    render(<TimingWindowsSection windows={[]} errors={{}} onChange={() => undefined} t={localized} kinds={TIMING_WINDOW_KINDS} />);

    expect(screen.getAllByRole('heading')[0]).toHaveTextContent(localized('timingWindows.sectionTitle'));
    const groups = screen.getAllByRole('group');
    expect(groups.map((element) => element.getAttribute('aria-label')))
      .toEqual(TIMING_WINDOW_KINDS.map((kind) => localized(`timingWindows.kinds.${kind}`)));
    expect(groups.map((element) => within(element).getByRole('heading').textContent))
      .toEqual(TIMING_WINDOW_KINDS.map((kind) => localized(`timingWindows.categoryHeadings.${kind}`)));
    for (const [index, kind] of TIMING_WINDOW_KINDS.entries()) {
      expect(within(groups[index]).getByRole('button', {
        name: `${localized('common:actions.add')} · ${localized(`timingWindows.kinds.${kind}`)}`,
      })).toBeVisible();
    }
  });
});
