import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { formatPlantingWeekRange } from '../pages/youngPlantDemandFormat';
import YoungPlantDemandPage from '../pages/YoungPlantDemand';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import i18n from '../i18n';
import type { YoungPlantDemand } from '../api/types';
import { UsCustomaryProject } from './helpers/unitSystem';
import { DEFAULT_RESERVE_PERCENT, clampReservePercent, readStoredReservePercent } from '../pages/youngPlantDemandReserve';

const { listMock } = vi.hoisted(() => ({ listMock: vi.fn() }));
const projectRequirementState = vi.hoisted(() => ({
  shouldShowProjectRequiredState: false,
  missingProjectReason: null as null | 'no_projects' | 'no_active_project',
  activeProjectId: 7 as number | null,
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return { ...actual, youngPlantDemandAPI: { list: listMock } };
});

vi.mock('../hooks/useProjectRequirement', () => ({
  useProjectRequirement: () => projectRequirementState,
}));

const lettuceRow: YoungPlantDemand = {
  key: '1:2026-04-06',
  crop_id: 1,
  crop_name: 'Salat',
  crop_display_name: 'Salat',
  variety: 'Batavia',
  planting_week: { iso_year: 2026, iso_week: 15, start_date: '2026-04-06', end_date: '2026-04-12' },
  plant_count: 120,
  plant_count_with_reserve: 132,
  reserve_percent: 10,
  calculation_blockers: [],
  plan_count: 2,
  bed_count: 2,
  plans: [
    {
      plan_id: 11, planting_date: '2026-04-06', bed_id: 1, bed_name: 'Beet 1', field_name: 'Feld',
      location_name: '', area_usage_sqm: 3, plant_count: 40, calculation_blockers: [],
    },
    {
      plan_id: 12, planting_date: '2026-04-09', bed_id: 2, bed_name: 'Beet 2', field_name: 'Feld',
      location_name: '', area_usage_sqm: 6, plant_count: 80, calculation_blockers: [],
    },
  ],
};

const kohlrabiRow: YoungPlantDemand = {
  ...lettuceRow,
  key: '2:2026-04-06',
  crop_id: 2,
  crop_name: 'Kohlrabi',
  crop_display_name: 'Kohlrabi',
  variety: '',
  plant_count: null,
  plant_count_with_reserve: null,
  calculation_blockers: ['missing_plant_spacing'],
  plan_count: 1,
  bed_count: 1,
  plans: [{ ...lettuceRow.plans[0], plan_id: 13, plant_count: null, calculation_blockers: ['missing_plant_spacing'] }],
};

const renderPage = (wrapper?: typeof UsCustomaryProject) => render(
  <MemoryRouter>
    <FocusManagerProvider>
      <CommandProvider>
        <YoungPlantDemandPage />
      </CommandProvider>
    </FocusManagerProvider>
  </MemoryRouter>,
  { wrapper },
);

describe('Swedish planting weeks', () => {
  it('uses a single date format within a week', async () => {
    await i18n.changeLanguage('sv');
    expect(formatPlantingWeekRange(lettuceRow.planting_week, i18n.t)).toBe(
      i18n.t('youngPlantDemand.weekRange', { start: '2026-04-06', end: '2026-04-12' }),
    );
    expect(formatPlantingWeekRange(null, i18n.t)).toBe('');
  });

  it('shows both years for weeks spanning New Year', async () => {
    await i18n.changeLanguage('sv');
    const week = { iso_year: 2026, iso_week: 1, start_date: '2025-12-29', end_date: '2026-01-04' };
    expect(formatPlantingWeekRange(week, i18n.t)).toBe(
      i18n.t('youngPlantDemand.weekRange', { start: '2025-12-29', end: '2026-01-04' }),
    );
  });
});

describe('YoungPlantDemandPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    window.localStorage.clear();
    projectRequirementState.shouldShowProjectRequiredState = false;
    projectRequirementState.missingProjectReason = null;
    projectRequirementState.activeProjectId = 7;
    await i18n.changeLanguage('de');
  });

  it('retries a failed load without showing an empty state', async () => {
    listMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { results: [lettuceRow] } });
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Erneut versuchen' });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText(i18n.t('crops:youngPlantDemand.emptyState.title'))).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByRole('link', { name: 'Salat' })).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('lists crop, variety, planting week, plant count with reserve and plan/bed counts', async () => {
    listMock.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [lettuceRow] } });

    renderPage();

    expect(await screen.findByText('KW 15')).toBeInTheDocument();
    expect(screen.getByText('6.4. – 12.4.2026')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Salat' })).toBeInTheDocument();
    expect(screen.getAllByText('Batavia').length).toBeGreaterThan(0);
    expect(screen.getByText('132')).toBeInTheDocument();
    expect(screen.getAllByText('2 / 2').length).toBeGreaterThan(0);
    expect(listMock).toHaveBeenCalledWith(DEFAULT_RESERVE_PERCENT);
  });

  it('expands a row into its underlying planting plans', async () => {
    listMock.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [lettuceRow] } });
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Anbaupläne anzeigen' }));

    expect(await screen.findByText('Feld | Beet 2')).toBeInTheDocument();
    expect(screen.getByText('80')).toBeInTheDocument();
    expect(screen.getByText('Fläche (m²)')).toBeInTheDocument();
  });

  it('shows the plan areas in ft² in a project with US customary units (#3231)', async () => {
    listMock.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [lettuceRow] } });
    renderPage(UsCustomaryProject);

    fireEvent.click(await screen.findByRole('button', { name: 'Anbaupläne anzeigen' }));

    expect(await screen.findByText('Fläche (ft²)')).toBeInTheDocument();
    expect(screen.getByText('32,29')).toBeInTheDocument();
    expect(screen.queryByText(/m²/)).not.toBeInTheDocument();
  });

  it('shows a hint instead of a silent zero when the plant count cannot be calculated', async () => {
    listMock.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [kohlrabiRow] } });

    renderPage();

    expect((await screen.findAllByText('Stückzahl nicht berechenbar: Pflanzabstand fehlt')).length).toBeGreaterThan(0);
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });

  it('shows the empty state when no bought-in plants are planned', async () => {
    listMock.mockResolvedValue({ data: { count: 0, next: null, previous: null, results: [] } });

    renderPage();

    expect(
      await screen.findByText('In dieser Saison sind keine Pflanzungen mit gekauften Pflanzen geplant.'),
    ).toBeInTheDocument();
  });

  it('keeps a reserve above 100 percent instead of clamping it', () => {
    window.localStorage.setItem('ofp.youngPlantDemand.reservePercent.9', '150');

    expect(readStoredReservePercent(9)).toBe(150);
    expect(clampReservePercent(250)).toBe(250);
    expect(clampReservePercent(-5)).toBe(0);
    expect(clampReservePercent(null)).toBe(0);
  });

  it('reloads with a changed reserve and remembers it for the project', async () => {
    listMock.mockResolvedValue({ data: { count: 1, next: null, previous: null, results: [lettuceRow] } });
    renderPage();
    await screen.findByText('KW 15');

    fireEvent.change(screen.getByRole('textbox', { name: 'Reserve für Ausfälle' }), { target: { value: '5' } });

    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith(5));
    expect(readStoredReservePercent(7)).toBe(5);
  });
});
