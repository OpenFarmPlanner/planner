import { createTheme, ThemeProvider, type Theme } from '@mui/material/styles';
import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { Crop, EffectiveCropTimingWindow, TimingWindowKind } from '../api/types';
import { CropTimingWindowsDetail } from '../crops/CropTimingWindowsDetail';
import { emptyTimingWindow, TIMING_WINDOW_KINDS } from '../crops/timingWindows';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { computedHarvestSegmentSx, TIMING_WINDOW_LANE_COLORS } from '../crops/timingWindowStyles';
import theme from '../theme';
import { contrastRatio } from '../utils/colorContrast';

const window = (fields: Partial<EffectiveCropTimingWindow> & Pick<EffectiveCropTimingWindow, 'kind' | 'unit'>): EffectiveCropTimingWindow => ({
  ...emptyTimingWindow(fields.kind, fields.unit),
  inherited: false,
  ...fields,
});

describe('CropTimingWindowsDetail', () => {
  it('lists the windows per kind and draws one labelled lane per kind', () => {
    const crop = {
      id: 1,
      name: 'Karotte',
      effective_timing_windows: [
        window({ kind: 'direct_sowing', unit: 'decade', start_month: 3, start_decade: 'early', end_month: 5, end_decade: 'mid' }),
        window({ kind: 'direct_sowing', unit: 'iso_week', start_week: 30, end_week: 30 }),
        window({ kind: 'planting', unit: 'decade', start_month: 11, start_decade: 'early', end_month: 2, end_decade: 'late', inherited: true }),
      ],
    } as Crop;

    render(<CropTimingWindowsDetail crop={crop} isVarietyView={false} />);

    expect(screen.getByText('Anfang März bis Mitte Mai; KW 30')).toBeInTheDocument();
    expect(screen.getByText('November bis Februar')).toBeInTheDocument();
    const bar = screen.getByRole('img', { name: /Zeiträume im Jahr/ });
    expect(within(bar).getByTestId('timing-window-lane-direct_sowing')).toBeInTheDocument();
    expect(within(bar).getByTestId('timing-window-lane-planting')).toBeInTheDocument();
    expect(within(bar).queryByTestId('timing-window-lane-pre_cultivation')).toBeNull();
    expect(within(bar).getByText('Pflanzung')).toBeInTheDocument();
    // No growth duration: no calculated harvest lane.
    expect(within(bar).queryByTestId('timing-window-lane-computed-harvest')).toBeNull();
  });

  it('lists the windows of each growing environment on their own line, general first', () => {
    const crop = {
      id: 2,
      name: 'Salat',
      variety: 'Grün',
      general_crop: 1,
      effective_timing_windows: [
        window({ kind: 'direct_sowing', unit: 'decade', start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late', inherited: true }),
        window({ kind: 'direct_sowing', unit: 'decade', start_month: 2, start_decade: 'early', end_month: 3, end_decade: 'late', environment: 'polytunnel' }),
        window({ kind: 'direct_sowing', unit: 'iso_week', start_week: 36, end_week: 38, environment: 'polytunnel' }),
      ],
    } as Crop;

    render(<CropTimingWindowsDetail crop={crop} isVarietyView />);

    const general = screen.getByText('April bis Mai');
    const tunnel = screen.getByText('Folientunnel: Februar bis März; KW 36 bis 38');
    expect(general.compareDocumentPosition(tunnel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Only the Sorte's own tunnel windows carry the variety highlight.
    expect(getComputedStyle(general).display).not.toBe('inline-block');
    expect(getComputedStyle(tunnel).display).toBe('inline-block');
  });

  it('adds a labelled, hatched "Ernte (berechnet)" lane from the effective durations', () => {
    const crop = {
      id: 3,
      name: 'Salat',
      variety: 'Grün',
      growth_duration_pre_cultivation_days: undefined,
      effective_values: { growth_duration_pre_cultivation_days: 60, harvest_duration_days: 14 },
      effective_timing_windows: [
        window({ kind: 'direct_sowing', unit: 'decade', start_month: 3, start_decade: 'early', end_month: 4, end_decade: 'late' }),
      ],
    } as unknown as Crop;

    render(<CropTimingWindowsDetail crop={crop} isVarietyView />);

    const lane = screen.getByTestId('timing-window-lane-computed-harvest');
    expect(within(lane).getByText('Ernte (berechnet)')).toBeInTheDocument();
  });

  it('uses the entered harvest reference lane even when durations can calculate a range', () => {
    const crop: Crop = {
      name: 'Synthetic annual', life_cycle: 'annual', growth_duration_pre_cultivation_days: 60, harvest_duration_days: 15,
      effective_timing_windows: [
        window({ kind: 'direct_sowing', unit: 'decade', start_month: 3, start_decade: 'early', end_month: 5, end_decade: 'late' }),
        window({ kind: 'harvest', unit: 'decade', start_month: 7, start_decade: 'early', end_month: 9, end_decade: 'late', inherited: true }),
      ],
    };
    const { rerender } = render(<CropTimingWindowsDetail crop={crop} isVarietyView={false} />);
    expect(screen.getByText('Juli bis September')).toBeVisible();
    const lane = screen.getByTestId('timing-window-lane-harvest');
    expect(within(lane).getByText('Ernte')).toBeVisible();
    expect(screen.queryByTestId('timing-window-lane-computed-harvest')).toBeNull();

    // The botanical life cycle alone does not make it a perennial planting (#2395).
    rerender(<CropTimingWindowsDetail crop={{ ...crop, life_cycle: 'perennial' }} isVarietyView={false} />);
    expect(screen.getByTestId('timing-window-lane-harvest')).toBeVisible();

    rerender(<CropTimingWindowsDetail crop={{ ...crop, life_cycle: 'perennial', planning_type: 'perennial' }} isVarietyView={false} />);
    expect(screen.queryByTestId('timing-window-lane-harvest')).toBeNull();
  });

  it('says so when the crop has no windows', () => {
    render(<CropTimingWindowsDetail crop={{ id: 2, name: 'Kresse' } as Crop} isVarietyView={false} />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('draws a perennial annual harvest window as a solid "Ernte" lane and omits "Ernte (berechnet)" and repeated text (#3121)', () => {
    const crop: Crop = {
      id: 10,
      name: 'Brombeere',
      life_cycle: 'perennial',
      planning_type: 'perennial',
      annual_harvest_window: '07-15/09-30',
      growth_duration_pre_cultivation_days: 60,
      harvest_duration_days: 30,
      effective_timing_windows: [
        window({ kind: 'planting', unit: 'decade', start_month: 3, start_decade: 'early', end_month: 4, end_decade: 'late' }),
      ],
    };

    const { rerender } = renderWithTheme(crop);

    const detail = screen.getByTestId('crop-timing-windows-detail');
    const lane = screen.getByTestId('timing-window-lane-harvest');
    expect(within(lane).getByText('Ernte')).toBeVisible();
    const segments = within(lane).getAllByTestId('timing-window-segment');
    expect(segments).toHaveLength(1);
    expect(segments[0]).toHaveStyle({ backgroundColor: theme.palette.cropActivity.harvest });
    expect(segments[0]).not.toHaveStyle({ borderTopStyle: 'dashed' });
    // Suppresses calculated harvest even with planting window + growth duration.
    expect(screen.queryByTestId('timing-window-lane-computed-harvest')).toBeNull();
    // Dates stay in the timing section and are not repeated under "Saisonale Zeiträume".
    expect(within(detail).getAllByText('Ernte')).toHaveLength(1);
    expect(within(detail).queryByText(/15\.?\s*Jul|30\.?\s*Sep|07-15|09-30|07\/15|09\/30/i)).toBeNull();

    // Without an annual harvest window, the calculated harvest lane still appears.
    rerender(
      <ThemeProvider theme={theme}>
        <CropTimingWindowsDetail crop={{ ...crop, annual_harvest_window: '' }} isVarietyView={false} />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('timing-window-lane-harvest')).toBeNull();
    expect(screen.getByTestId('timing-window-lane-computed-harvest')).toBeVisible();
  });

  it('uses an inherited annual harvest window on a perennial variety and splits a year-end window into two pieces (#3121)', () => {
    const variety = {
      id: 11,
      name: 'Brombeere',
      variety: 'Winter',
      general_crop: 10,
      life_cycle: '',
      planning_type: '',
      annual_harvest_window: '',
      inherited_fields: ['life_cycle', 'planning_type', 'annual_harvest_window'],
      effective_values: {
        life_cycle: 'perennial',
        planning_type: 'perennial',
        annual_harvest_window: '11-01/02-28',
      },
      effective_timing_windows: [],
    } as unknown as Crop;

    render(
      <ThemeProvider theme={theme}>
        <CropTimingWindowsDetail crop={variety} isVarietyView />
      </ThemeProvider>,
    );

    // Shown even when the annual harvest window is the crop's only seasonal information.
    const detail = screen.getByTestId('crop-timing-windows-detail');
    expect(within(detail).getByRole('heading', { name: 'Saisonale Zeiträume' })).toBeVisible();
    const lane = screen.getByTestId('timing-window-lane-harvest');
    const segments = within(lane).getAllByTestId('timing-window-segment');
    expect(segments).toHaveLength(2);
    for (const segment of segments) {
      expect(segment).toHaveStyle({ backgroundColor: theme.palette.cropActivity.harvest });
      expect(segment).not.toHaveStyle({ borderTopStyle: 'dashed' });
    }
    expect(within(detail).getAllByText('Ernte')).toHaveLength(1);
    expect(within(detail).queryByText(/1\.?\s*Nov|28\.?\s*Feb|11-01|02-28|11\/01|02\/28/i)).toBeNull();
    expect(screen.queryByTestId('timing-window-lane-computed-harvest')).toBeNull();
  });

  it('keeps single-cycle crops unchanged even if an annual harvest window is stored (#3121)', () => {
    const crop: Crop = {
      id: 12,
      name: 'Salat',
      life_cycle: 'annual',
      planning_type: 'single_cycle',
      annual_harvest_window: '07-01/09-30',
      growth_duration_pre_cultivation_days: 50,
      harvest_duration_days: 14,
      effective_timing_windows: [
        window({ kind: 'direct_sowing', unit: 'decade', start_month: 3, start_decade: 'early', end_month: 4, end_decade: 'late' }),
      ],
    };

    const { rerender } = renderWithTheme(crop);
    expect(screen.queryByTestId('timing-window-lane-harvest')).toBeNull();
    expect(screen.getByTestId('timing-window-lane-computed-harvest')).toBeVisible();

    // No seasonal windows + annual window on a single-cycle crop stays hidden.
    rerender(
      <ThemeProvider theme={theme}>
        <CropTimingWindowsDetail crop={{ ...crop, effective_timing_windows: [] }} isVarietyView={false} />
      </ThemeProvider>,
    );
    expect(screen.queryByRole('img')).toBeNull();
  });
});

// The "Timing windows full" acceptance crop: two propagation windows (one
// across the year end), one each for direct sowing and planting, and two
// harvest windows (one across the year end).
const FULL_WINDOWS = [
  window({ kind: 'pre_cultivation', unit: 'decade', start_month: 11, start_decade: 'early', end_month: 2, end_decade: 'late' }),
  window({ kind: 'pre_cultivation', unit: 'iso_week', start_week: 10, end_week: 14 }),
  window({ kind: 'direct_sowing', unit: 'decade', start_month: 9, start_decade: 'mid', end_month: 10, end_decade: 'late' }),
  window({ kind: 'planting', unit: 'iso_week', start_week: 32, end_week: 36 }),
  window({ kind: 'harvest', unit: 'decade', start_month: 7, start_decade: 'mid', end_month: 9, end_decade: 'early' }),
  window({ kind: 'harvest', unit: 'iso_week', start_week: 48, end_week: 3 }),
];

const ACTIVITY_OF_KIND: Record<TimingWindowKind, keyof Theme['palette']['cropActivity']> = {
  pre_cultivation: 'propagation',
  direct_sowing: 'directSowing',
  planting: 'transplanting',
  harvest: 'harvest',
};

const renderWithTheme = (crop: Crop, appliedTheme: Theme = theme) => render(
  <ThemeProvider theme={appliedTheme}>
    <CropTimingWindowsDetail crop={crop} isVarietyView={false} />
  </ThemeProvider>,
);

const laneSegments = (testId: string) => within(screen.getByTestId(testId)).getAllByTestId('timing-window-segment');

describe('CropTimingWindowsDetail activity colours', () => {
  const { cropActivity } = theme.palette;

  it('keeps the owner-approved palette, one distinct colour per activity', () => {
    expect(cropActivity).toEqual({
      propagation: '#0288d1',
      directSowing: '#8e44ad',
      transplanting: '#eb6b02',
      harvest: '#2e7d32',
    });
    expect(new Set(Object.values(cropActivity)).size).toBe(4);
    expect(cropActivity.directSowing).not.toBe(cropActivity.harvest);
  });

  it('maps the four kinds one-to-one onto the shared activity tokens', () => {
    expect(TIMING_WINDOW_LANE_COLORS).toEqual({
      pre_cultivation: 'cropActivity.propagation',
      direct_sowing: 'cropActivity.directSowing',
      planting: 'cropActivity.transplanting',
      harvest: 'cropActivity.harvest',
    });
  });

  it.each(Object.entries(theme.palette.cropActivity))('draws %s at least 3:1 against the track', (_activity, color) => {
    expect(contrastRatio(color, theme.palette.surface.surfaceSubtleBackground)).toBeGreaterThanOrEqual(3);
  });

  it('draws every window of a kind, including the pieces across the year end, in that kind\'s colour', () => {
    renderWithTheme({ name: 'Timing windows full', effective_timing_windows: FULL_WINDOWS } as Crop);

    const expectedSegments: Record<TimingWindowKind, number> = { pre_cultivation: 3, direct_sowing: 1, planting: 1, harvest: 3 };
    for (const [kind, count] of Object.entries(expectedSegments) as [TimingWindowKind, number][]) {
      const segments = laneSegments(`timing-window-lane-${kind}`);
      expect(segments).toHaveLength(count);
      for (const segment of segments) {
        expect(segment).toHaveStyle({ backgroundColor: cropActivity[ACTIVITY_OF_KIND[kind]] });
      }
    }
    expect(screen.queryByTestId('timing-window-lane-computed-harvest')).toBeNull();
  });

  it('does not follow the generic primary, success, warning and info colours', () => {
    const statusOverride = '#123456';
    const recoloured = createTheme({
      palette: {
        cropActivity,
        surface: theme.palette.surface,
        primary: { main: statusOverride },
        success: { main: statusOverride },
        warning: { main: statusOverride },
        info: { main: statusOverride },
      },
    });
    renderWithTheme({ name: 'Timing windows full', effective_timing_windows: FULL_WINDOWS } as Crop, recoloured);

    expect(laneSegments('timing-window-lane-direct_sowing')[0]).toHaveStyle({ backgroundColor: cropActivity.directSowing });
    expect(laneSegments('timing-window-lane-harvest')[0]).toHaveStyle({ backgroundColor: cropActivity.harvest });
    expect(laneSegments('timing-window-lane-pre_cultivation')[0]).toHaveStyle({ backgroundColor: cropActivity.propagation });
    expect(laneSegments('timing-window-lane-planting')[0]).toHaveStyle({ backgroundColor: cropActivity.transplanting });
  });

  it('hatches the calculated harvest in harvest green with a dashed border; an entered harvest is solid', () => {
    expect(computedHarvestSegmentSx.backgroundImage).toMatch(/^repeating-linear-gradient\(.*currentColor/);
    const directSowing = window({ kind: 'direct_sowing', unit: 'decade', start_month: 3, start_decade: 'early', end_month: 4, end_decade: 'late' });
    const { unmount } = renderWithTheme({
      name: 'Calculated', growth_duration_pre_cultivation_days: 60, harvest_duration_days: 14, effective_timing_windows: [directSowing],
    } as Crop);

    const calculatedLane = screen.getByTestId('timing-window-lane-computed-harvest');
    expect(within(calculatedLane).getByText('Ernte (berechnet)')).toBeVisible();
    const [calculated] = laneSegments('timing-window-lane-computed-harvest');
    expect(calculated).toHaveStyle({ color: cropActivity.harvest, borderTopStyle: 'dashed' });
    expect(calculated).not.toHaveStyle({ backgroundColor: cropActivity.harvest });
    unmount();

    renderWithTheme({
      name: 'Entered', effective_timing_windows: [directSowing, window({
        kind: 'harvest', unit: 'decade', start_month: 7, start_decade: 'early', end_month: 9, end_decade: 'late',
      })],
    } as Crop);
    const [entered] = laneSegments('timing-window-lane-harvest');
    expect(entered).toHaveStyle({ backgroundColor: cropActivity.harvest });
    expect(entered).not.toHaveStyle({ borderTopStyle: 'dashed' });
  });
});

describe('seasonal time window terminology (#2133)', () => {
  beforeAll(async () => { await loadLanguages(); });
  afterEach(async () => { await i18n.changeLanguage('de'); });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('titles the section and labels summary and lanes with the short activity names in %s', async (language) => {
    await i18n.changeLanguage(language);
    const t = i18n.getFixedT(language, 'crops');
    renderWithTheme({ name: 'Timing windows full', effective_timing_windows: FULL_WINDOWS } as Crop);

    const detail = screen.getByTestId('crop-timing-windows-detail');
    expect(within(detail).getByRole('heading')).toHaveTextContent(t('timingWindows.sectionTitle'));
    const summaryLabels = TIMING_WINDOW_KINDS.map((kind) => {
      const short = t(`timingWindows.categoryHeadings.${kind}`);
      // Once in the summary, once as the lane label; the standalone window name is not repeated here.
      const [summary, lane] = within(detail).getAllByText(short, { exact: true });
      expect(within(screen.getByTestId(`timing-window-lane-${kind}`)).getByText(short, { exact: true })).toBe(lane);
      expect(within(detail).queryByText(t(`timingWindows.kinds.${kind}`), { exact: true })).toBeNull();
      return summary;
    });
    // Chronological order: propagation, direct sowing, transplanting, harvest.
    for (const [index, label] of summaryLabels.slice(1).entries()) {
      expect(summaryLabels[index].compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('keeps the calculated harvest separately labelled in %s', async (language) => {
    await i18n.changeLanguage(language);
    const t = i18n.getFixedT(language, 'crops');
    renderWithTheme({
      name: 'Partial', growth_duration_pre_cultivation_days: 60, harvest_duration_days: 14,
      effective_timing_windows: [window({ kind: 'direct_sowing', unit: 'decade', start_month: 3, start_decade: 'early', end_month: 4, end_decade: 'late' })],
    } as Crop);

    expect(within(screen.getByTestId('timing-window-lane-computed-harvest')).getByText(t('timingWindows.computedHarvest'))).toBeVisible();
    expect(t('timingWindows.computedHarvest')).not.toBe(t('timingWindows.categoryHeadings.harvest'));
    expect(screen.queryByTestId('timing-window-lane-harvest')).toBeNull();
    expect(screen.getAllByText(t('timingWindows.categoryHeadings.direct_sowing'), { exact: true })).toHaveLength(2);
  });
});
