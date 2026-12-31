import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AxiosError } from 'axios';
import { SeasonCreateSuggestionDialog, SeasonSwitcher } from '../SeasonSwitcher';
import type { Season, SeasonCreationOptions } from '../../api/types';
import type { UseActiveSeasonReturn } from '../useActiveSeason';

const { creationOptionsMock } = vi.hoisted(() => ({ creationOptionsMock: vi.fn() }));
vi.mock('../../api/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/api')>();
  return {
    ...actual,
    seasonAPI: { ...actual.seasonAPI, creationOptions: creationOptionsMock },
  };
});

const seasons: Season[] = [
  {
    id: 2,
    project: 1,
    start_date: '2025-09-01',
    end_date: '2026-08-31',
    custom_label: '',
    label: '25/26',
    computed_label: '25/26',
    planting_plan_count: 0,
    created_at: '',
    updated_at: '',
  },
  {
    id: 1,
    project: 1,
    start_date: '2024-09-01',
    end_date: '2025-08-31',
    custom_label: '',
    label: '24/25',
    computed_label: '24/25',
    planting_plan_count: 0,
    created_at: '',
    updated_at: '',
  },
];

const copySources = seasons.map(({ id, label }) => ({ id, label }));
const consecutiveCreationOptions: SeasonCreationOptions = {
  start_day: 1,
  start_month: 9,
  last_season: seasons[0],
  due_period: { start_date: '2026-09-01', end_date: '2027-08-31' },
  transition: null,
  seamless_period: null,
  manual_period: null,
  manual_residual: null,
  copy_source_season_id: 2,
  copy_source_label: '25/26',
  copy_sources: { adopt: copySources, transition: [], manual: [] },
  copy_is_preceding_source: { adopt: true, transition: false, manual: false },
  copy_preview: { adopt: { total: 0, copied: 0, skipped: 0 }, transition: null, transition_followup: null, manual: null },
};

describe('SeasonSwitcher', () => {
  it('offers and creates the season following the latest existing season', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 3, label: '26/27' });
    const switchSeason = vi.fn();
    const controller = {
      seasons,
      activeSeason: seasons[1],
      dueSuggestion: {
        due: true,
        start_date: '2026-09-01',
        end_date: '2027-08-31',
      },
      seasonCreationOptions: consecutiveCreationOptions,
      pendingDeletions: [],
      createSeason,
      switchSeason,
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;
    const onOpenCreateSuggestion = vi.fn();

    render(
      <SeasonSwitcher
        controller={controller}
        onOpenProjectSettings={vi.fn()}
        onOpenCreateSuggestion={onOpenCreateSuggestion}
        onOpenCopyData={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Aktive Saison wechseln' }));
    expect(screen.getByText('Saison 26/27 anlegen')).toBeInTheDocument();
    expect(screen.getByText('1.9.2026 – 31.8.2027')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Anlegen' }));

    expect(onOpenCreateSuggestion).toHaveBeenCalledTimes(1);
    render(
      <SeasonCreateSuggestionDialog
        controller={controller}
        open
        onClose={vi.fn()}
        onEditSeasonPattern={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Saison 26/27 anlegen?' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Anbaupläne übernehmen/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Ist-Termine als Plantermine verwenden' })).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Anlegen' }));

    expect(createSeason).toHaveBeenCalledWith('2026-09-01', '2027-08-31', 2);
    expect(switchSeason).toHaveBeenCalledWith(3);
  });

  it('creates the suggested season without copying when the dialog option is unchecked', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 3, label: '26/27' });
    const controller = {
      seasons,
      activeSeason: seasons[0],
      dueSuggestion: {
        due: true,
        start_date: '2026-09-01',
        end_date: '2027-08-31',
      },
      seasonCreationOptions: consecutiveCreationOptions,
      pendingDeletions: [],
      createSeason,
      switchSeason: vi.fn(),
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog
        controller={controller}
        open
        onClose={vi.fn()}
        onEditSeasonPattern={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: /Anbaupläne übernehmen/ }));
    expect(screen.queryByRole('checkbox', { name: 'Ist-Termine als Plantermine verwenden' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Anlegen' }));

    expect(createSeason).toHaveBeenCalledWith('2026-09-01', '2027-08-31', undefined);
  });

  it('offers all earlier sources and confirms only the latest requested source and date basis', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn().mockImplementation(() => new Promise(() => {}));
    const allSources = [...copySources, { id: 9, label: 'Historischer Garten' }];
    const options = {
      ...consecutiveCreationOptions,
      copy_sources: { ...consecutiveCreationOptions.copy_sources, adopt: allSources },
    };
    const controller = {
      seasons,
      dueSuggestion: { due: true, start_date: '2026-09-01', end_date: '2027-08-31' },
      seasonCreationOptions: options,
      createSeason,
    } as unknown as UseActiveSeasonReturn;
    const pending: ((response: { data: SeasonCreationOptions }) => void)[] = [];
    creationOptionsMock.mockReset().mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    render(<SeasonCreateSuggestionDialog controller={controller} open onClose={vi.fn()} onEditSeasonPattern={vi.fn()} />);

    const source = screen.getByRole('combobox', { name: 'Ausgangssaison' });
    expect(source).toHaveTextContent('25/26');
    await user.click(source);
    const listbox = within(screen.getByRole('listbox'));
    expect(listbox.getAllByRole('option').map(option => option.textContent)).toEqual([
      '25/26', '24/25', 'Historischer Garten',
    ]);
    await user.click(listbox.getByRole('option', { name: '24/25' }));
    await user.click(source);
    await user.click(screen.getByRole('option', { name: 'Historischer Garten' }));
    await user.click(screen.getByRole('checkbox', { name: 'Ist-Termine als Plantermine verwenden' }));
    const submit = screen.getByRole('button', { name: 'Anlegen' });
    expect(submit).toBeDisabled();
    expect(creationOptionsMock).toHaveBeenLastCalledWith({
      source_season_id: 9, copy_target: 'adopt', use_actual_dates: true,
    }, expect.any(AbortSignal));
    expect(creationOptionsMock.mock.calls.map(([, signal]) => signal.aborted)).toEqual([true, true, false]);

    const respond = (sourceId: number, copied: number) => ({
      data: {
        ...options,
        copy_source_season_id: sourceId,
        copy_preview: { ...options.copy_preview, adopt: { copied, total: 4, skipped: 4 - copied } },
      },
    });
    await act(async () => pending[2](respond(9, 3)));
    await act(async () => pending[0](respond(1, 1)));
    await act(async () => pending[1](respond(9, 2)));
    expect(screen.getByText(/3 von 4 Anbauplänen aus Historischer Garten/)).toBeInTheDocument();
    await user.dblClick(submit);
    expect(createSeason).toHaveBeenCalledTimes(1);
    expect(createSeason).toHaveBeenCalledWith('2026-09-01', '2027-08-31', 9, true);
  });

  it('waits for the current basis preview and ignores an older actual-date response', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 3 });
    const controller = {
      seasons,
      dueSuggestion: { due: true, start_date: '2026-09-01', end_date: '2027-08-31' },
      seasonCreationOptions: consecutiveCreationOptions,
      createSeason,
      switchSeason: vi.fn(),
    } as unknown as UseActiveSeasonReturn;
    const loadPreview = () => {
      let finish!: (value: { data: SeasonCreationOptions }) => void;
      const promise = new Promise<{ data: SeasonCreationOptions }>(resolve => { finish = resolve; });
      return { promise, finish };
    };
    const old = loadPreview();
    const latest = loadPreview();
    creationOptionsMock.mockReset()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(latest.promise);
    render(<SeasonCreateSuggestionDialog controller={controller} open onClose={vi.fn()} onEditSeasonPattern={vi.fn()} />);

    const basis = screen.getByRole('checkbox', { name: 'Ist-Termine als Plantermine verwenden' });
    const submit = screen.getByRole('button', { name: 'Anlegen' });
    expect(screen.getByRole('img', { name: /ausgewählten Saison.*Plantermin/ })).toBeVisible();
    await user.click(basis);
    expect(submit).toBeDisabled();
    await user.click(basis);
    expect(submit).toBeEnabled();
    await user.click(basis);
    expect(submit).toBeDisabled();
    expect(creationOptionsMock).toHaveBeenCalledTimes(2);
    expect(creationOptionsMock).toHaveBeenLastCalledWith(
      { use_actual_dates: true, source_season_id: 2, copy_target: 'adopt' }, expect.any(AbortSignal),
    );
    const response = (copied: number) => ({
      data: {
        ...consecutiveCreationOptions,
        copy_preview: { ...consecutiveCreationOptions.copy_preview, adopt: { total: 3, copied, skipped: 3 - copied } },
      },
    });
    await act(async () => latest.finish(response(2)));
    expect(screen.getByText(/2 von 3 Anbauplänen/)).toBeInTheDocument();
    await act(async () => old.finish(response(1)));
    expect(screen.getByText(/2 von 3 Anbauplänen/)).toBeInTheDocument();
    await user.click(submit);
    expect(createSeason).toHaveBeenCalledExactlyOnceWith('2026-09-01', '2027-08-31', 2, true);
  });

  it('keeps the create dialog open and shows a concrete conflict reason when creation fails', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn().mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          code: 'season_unassigned_data_outside_period',
          conflict_count: '1',
          conflicts: [{ label: 'Tomate in Beet A - 2026-12-15' }],
        },
      },
    } as AxiosError);
    const onClose = vi.fn();
    const switchSeason = vi.fn();
    const controller = {
      seasons: [],
      activeSeason: null,
      dueSuggestion: {
        due: true,
        start_date: '2026-01-01',
        end_date: '2026-12-31',
      },
      pendingDeletions: [],
      createSeason,
      switchSeason,
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog
        controller={controller}
        open
        onClose={onClose}
        onEditSeasonPattern={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Anlegen' }));

    expect(await screen.findByText(/Tomate in Beet A/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Saison 2026 anlegen?' })).toBeInTheDocument();
    expect(createSeason).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(switchSeason).not.toHaveBeenCalled();
  });

  it('creates without copying when there is no eligible earlier source', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 5 });
    const controller = {
      seasons,
      activeSeason: seasons[0],
      dueSuggestion: { due: true, start_date: '2027-09-01', end_date: '2028-08-31' },
      seasonCreationOptions: {
        ...consecutiveCreationOptions,
        due_period: { start_date: '2027-09-01', end_date: '2028-08-31' },
        copy_source_season_id: null,
        copy_source_label: null,
        copy_sources: { adopt: [], transition: [], manual: [] },
        copy_preview: { adopt: null, transition: null, transition_followup: null, manual: null },
      },
      createSeason,
      switchSeason: vi.fn(),
    } as unknown as UseActiveSeasonReturn;
    render(<SeasonCreateSuggestionDialog controller={controller} open onClose={vi.fn()} onEditSeasonPattern={vi.fn()} />);

    expect(screen.getByRole('alert')).toHaveTextContent(/keine frühere Saison/);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Anlegen' }));
    expect(createSeason).toHaveBeenCalledWith('2027-09-01', '2028-08-31', undefined);
  });

  it('requires an explicit gap decision and creates two seasons for the transition option', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn();
    const createTransitionSeasons = vi.fn().mockResolvedValue({
      transition_season: { ...seasons[0], id: 3, label: '26' },
      followup_season: { ...seasons[0], id: 4, label: '2027' },
      transition_copied_count: 4,
      followup_copied_count: 8,
      skipped_count: 0,
    });
    const switchSeason = vi.fn();
    const controller = {
      seasons,
      activeSeason: seasons[0],
      createTransitionSeasons,
      dueSuggestion: { due: true, start_date: '2027-01-01', end_date: '2027-12-31' },
      seasonCreationOptions: {
        start_day: 1,
        start_month: 1,
        last_season: { start_date: '2025-09-01', end_date: '2026-08-31', label: '25/26' },
        due_period: { start_date: '2027-01-01', end_date: '2027-12-31' },
        transition: { kind: 'gap', start_date: '2026-09-01', end_date: '2026-12-31' },
        seamless_period: { start_date: '2026-09-01', end_date: '2026-12-31' },
        manual_period: null,
        manual_residual: null,
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_sources: { adopt: copySources, transition: copySources, manual: [] },
        copy_preview: {
          adopt: { total: 3, copied: 2, skipped: 1 },
          transition: { total: 3, copied: 2, skipped: 1 },
          transition_followup: { total: 2, copied: 2, skipped: 0 },
          manual: null,
        },
      },
      pendingDeletions: [],
      createSeason,
      switchSeason,
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog
        controller={controller}
        open
        onClose={vi.fn()}
        onEditSeasonPattern={vi.fn()}
      />,
    );

    expect(screen.getByText(/liegt eine Lücke/)).toBeInTheDocument();
    const createButton = screen.getByRole('button', { name: 'Anlegen' });
    expect(createButton).toBeEnabled();
    expect(screen.queryByText('Wähle aus, wie die neue Saison beginnen soll.')).not.toBeInTheDocument();

    await user.click(createButton);
    expect(createSeason).not.toHaveBeenCalled();
    expect(createTransitionSeasons).not.toHaveBeenCalled();
    expect(screen.getByText('Wähle aus, wie die neue Saison beginnen soll.')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('radio', { name: /Lücke übernehmen/ })).toHaveFocus();

    await user.click(screen.getByRole('radio', { name: /Übergangssaison anlegen/ }));
    expect(screen.queryByText('Wähle aus, wie die neue Saison beginnen soll.')).not.toBeInTheDocument();
    expect(screen.getByText(/Es werden zwei Saisonen angelegt/)).toBeInTheDocument();
    expect(screen.getByText(/2 von 3 Anbauplänen aus 25\/26 werden übernommen/)).toBeInTheDocument();

    creationOptionsMock.mockResolvedValueOnce({ data: controller.seasonCreationOptions });
    await user.click(screen.getByRole('checkbox', { name: 'Ist-Termine als Plantermine verwenden' }));
    expect(await screen.findByText(/2 von 3 Anbauplänen aus 25\/26 werden übernommen/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Anlegen' }));

    expect(createTransitionSeasons).toHaveBeenCalledWith(true, 2, true, {
      expected_transition: { start_date: '2026-09-01', end_date: '2026-12-31' },
      expected_followup: { start_date: '2027-01-01', end_date: '2027-12-31' },
    });
    expect(createSeason).not.toHaveBeenCalled();
    expect(switchSeason).toHaveBeenCalledWith(4);
  });

  it('previews the copy split for a manually chosen start date and creates one season', async () => {
    const user = userEvent.setup();
    creationOptionsMock.mockResolvedValue({
      data: {
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_sources: { adopt: [], transition: [], manual: copySources },
        copy_preview: { manual: { total: 4, copied: 1, skipped: 3 } },
      },
    });
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 9, label: '2026' });
    const switchSeason = vi.fn();
    const controller = {
      seasons,
      activeSeason: seasons[0],
      dueSuggestion: { due: true, start_date: '2027-01-01', end_date: '2027-12-31' },
      seasonCreationOptions: {
        start_day: 1,
        start_month: 1,
        last_season: { start_date: '2025-09-01', end_date: '2026-08-31', label: '25/26' },
        due_period: { start_date: '2027-01-01', end_date: '2027-12-31' },
        transition: { kind: 'gap', start_date: '2026-09-01', end_date: '2026-12-31' },
        seamless_period: { start_date: '2026-09-01', end_date: '2026-12-31' },
        manual_period: null,
        manual_residual: null,
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_preview: { adopt: null, transition: null, transition_followup: null, manual: null },
      },
      pendingDeletions: [],
      createSeason,
      switchSeason,
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog
        controller={controller}
        open
        onClose={vi.fn()}
        onEditSeasonPattern={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /Beginn manuell wählen/ }));
    // Month-first, prefilled with the month that closes the gap; the user picks another one here.
    expect(screen.getByRole('textbox', { name: 'Startjahr' })).toHaveValue('2026');
    expect(screen.getByRole('combobox', { name: 'Startmonat' })).toHaveTextContent('September');
    expect(document.querySelector('input[type="date"]')).toBeNull();
    await user.click(screen.getByRole('combobox', { name: 'Startmonat' }));
    await user.click(screen.getByRole('option', { name: 'Oktober' }));

    expect(await screen.findByText(/1 von 4 Anbauplänen aus 25\/26 werden übernommen/)).toBeInTheDocument();
    expect(creationOptionsMock).toHaveBeenCalledWith({ manual_start_date: '2026-10-01' }, expect.any(AbortSignal));
    const basis = screen.getByRole('checkbox', { name: 'Ist-Termine als Plantermine verwenden' });
    await user.click(basis);
    expect(await screen.findByText(/1 von 4 Anbauplänen aus 25\/26 werden übernommen/)).toBeInTheDocument();
    expect(creationOptionsMock).toHaveBeenLastCalledWith({
      manual_start_date: '2026-10-01', use_actual_dates: true, source_season_id: 2, copy_target: 'manual',
    }, expect.any(AbortSignal));

    creationOptionsMock.mockRejectedValueOnce(new Error('Preview request failed'));
    await user.click(basis);
    expect(await screen.findByRole('button', { name: 'Erneut versuchen' })).toBeVisible();
    expect(screen.getByRole('checkbox', { name: /Anbaupläne übernehmen/ })).toBeChecked();
    const create = screen.getByRole('button', { name: 'Anlegen' });
    expect(create).toBeDisabled();
    expect(createSeason).not.toHaveBeenCalled();
    await user.click(basis);
    expect(await screen.findByText(/1 von 4 Anbauplänen aus 25\/26 werden übernommen/)).toBeInTheDocument();

    await user.click(create);
    expect(createSeason).toHaveBeenCalledTimes(1);
    expect(createSeason).toHaveBeenCalledWith('2026-10-01', '2027-12-31', 2, true);
    expect(switchSeason).toHaveBeenCalledWith(9);
  });

  it.each([
    {
      kind: 'gap' as const,
      transition: { kind: 'gap' as const, start_date: '2026-09-01', end_date: '2026-12-31' },
      duePeriod: { start_date: '2027-01-01', end_date: '2027-12-31' },
      dueSuggestion: { due: true, start_date: '2027-01-01', end_date: '2027-12-31' },
      confirmation: 'Die Lücke wird vollständig geschlossen.',
    },
    {
      kind: 'overlap' as const,
      transition: { kind: 'overlap' as const, start_date: '2026-01-01', end_date: '2026-08-31' },
      duePeriod: { start_date: '2026-01-01', end_date: '2026-12-31' },
      dueSuggestion: { due: true, start_date: '2026-01-01', end_date: '2026-12-31' },
      confirmation: 'Die Überlappung wird vollständig vermieden.',
    },
  ])('prefills the manual start date with the seamless date ($kind)', async ({
    transition, duePeriod, dueSuggestion, confirmation,
  }) => {
    const user = userEvent.setup();
    creationOptionsMock.mockResolvedValue({
      data: {
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_sources: { adopt: [], transition: [], manual: copySources },
        copy_preview: { manual: { total: 3, copied: 3, skipped: 0 } },
      },
    });
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 9, label: '2026' });
    const controller = {
      seasons,
      activeSeason: seasons[0],
      dueSuggestion,
      seasonCreationOptions: {
        start_day: 1,
        start_month: 1,
        last_season: { start_date: '2025-09-01', end_date: '2026-08-31', label: '25/26' },
        due_period: duePeriod,
        transition,
        seamless_period: { start_date: '2026-09-01', end_date: '2026-12-31' },
        manual_period: null,
        manual_residual: null,
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_preview: { adopt: null, transition: null, transition_followup: null, manual: null },
      },
      pendingDeletions: [],
      createSeason,
      switchSeason: vi.fn(),
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog
        controller={controller}
        open
        onClose={vi.fn()}
        onEditSeasonPattern={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('radio', { name: /Beginn manuell wählen/ }));

    expect(screen.getByRole('combobox', { name: 'Startmonat' })).toHaveTextContent('September');
    expect(screen.getByText(/^Zeitraum: .*2026.*2027$/)).toBeInTheDocument();
    expect(screen.getByText(confirmation)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Anlegen' }));
    expect(createSeason).toHaveBeenCalledWith('2026-09-01', '2027-12-31', 2);
  });

  it('keeps a mid-month seamless start exact and both manual values when switching (#1728)', async () => {
    const user = userEvent.setup();
    creationOptionsMock.mockResolvedValue({
      data: {
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_sources: { adopt: [], transition: [], manual: copySources },
        copy_preview: { manual: { total: 3, copied: 3, skipped: 0 } },
      },
    });
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 9, label: '26/27' });
    const controller = {
      seasons,
      activeSeason: seasons[0],
      dueSuggestion: { due: true, start_date: '2027-01-01', end_date: '2027-12-31' },
      seasonCreationOptions: {
        start_day: 1,
        start_month: 1,
        last_season: { start_date: '2025-09-15', end_date: '2026-09-14', label: '25/26' },
        due_period: { start_date: '2027-01-01', end_date: '2027-12-31' },
        transition: { kind: 'gap', start_date: '2026-09-15', end_date: '2026-12-31' },
        seamless_period: { start_date: '2026-09-15', end_date: '2026-12-31' },
        manual_period: null,
        manual_residual: null,
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_preview: { adopt: null, transition: null, transition_followup: null, manual: null },
      },
      pendingDeletions: [],
      createSeason,
      switchSeason: vi.fn(),
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog controller={controller} open onClose={vi.fn()} onEditSeasonPattern={vi.fn()} />,
    );

    await user.click(screen.getByRole('radio', { name: /Beginn manuell wählen/ }));
    // The previous season ends mid-month: the seamless next day stays exact instead of being rounded.
    const exact = screen.getByRole('checkbox', { name: 'Exaktes Startdatum (nicht am Monatsersten)' });
    expect(exact).toBeChecked();
    expect((document.querySelector('input[type="date"]') as HTMLInputElement).value).toBe('2026-09-15');
    expect(screen.getByText(/Die letzte Saison endet am .*2026\. Mit dem exakten Datum/)).toBeInTheDocument();
    expect(screen.getByText('Die Lücke wird vollständig geschlossen.')).toBeInTheDocument();

    // The month alternative starts on the next first of month and shows the remaining gap.
    await user.click(exact);
    expect(screen.getByRole('combobox', { name: 'Startmonat' })).toHaveTextContent('Oktober');
    expect(screen.getByText(/^Es bleibt eine Restlücke: /)).toBeInTheDocument();
    // Switching back keeps the exact date.
    await user.click(exact);
    expect((document.querySelector('input[type="date"]') as HTMLInputElement).value).toBe('2026-09-15');

    await user.click(screen.getByRole('button', { name: 'Anlegen' }));
    expect(createSeason).toHaveBeenCalledWith('2026-09-15', '2027-12-31', 2);
  });

  it('links from the create dialog to the season-pattern settings without creating a season', async () => {
    const user = userEvent.setup();
    const createSeason = vi.fn();
    const onClose = vi.fn();
    const onEditSeasonPattern = vi.fn();
    const controller = {
      seasons: [],
      activeSeason: null,
      dueSuggestion: { due: true, start_date: '2026-01-01', end_date: '2026-12-31' },
      pendingDeletions: [],
      createSeason,
      switchSeason: vi.fn(),
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog
        controller={controller}
        open
        onClose={onClose}
        onEditSeasonPattern={onEditSeasonPattern}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Projekteinstellungen' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Hinweis zum Saisonzeitraum' }));
    expect(await screen.findByRole('dialog', { name: 'Hinweis zum Saisonzeitraum' }))
      .toHaveTextContent('Zeitraum stimmt nicht? Das Saison-Muster kannst du in den Projekteinstellungen anpassen');
    await user.click(screen.getByRole('button', { name: 'Projekteinstellungen' }));

    expect(onEditSeasonPattern).toHaveBeenCalledTimes(1);
    expect(createSeason).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps Create enabled for an invalid manual start year or empty exact date and focuses the field on submit', async () => {
    const user = userEvent.setup();
    creationOptionsMock.mockResolvedValue({
      data: {
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_sources: { adopt: [], transition: [], manual: copySources },
        copy_preview: { manual: { total: 3, copied: 3, skipped: 0 } },
      },
    });
    const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 9, label: '26/27' });
    const controller = {
      seasons,
      activeSeason: seasons[0],
      dueSuggestion: { due: true, start_date: '2027-01-01', end_date: '2027-12-31' },
      seasonCreationOptions: {
        start_day: 1,
        start_month: 1,
        last_season: { start_date: '2025-09-01', end_date: '2026-08-31', label: '25/26' },
        due_period: { start_date: '2027-01-01', end_date: '2027-12-31' },
        transition: { kind: 'gap', start_date: '2026-09-01', end_date: '2026-12-31' },
        seamless_period: { start_date: '2026-09-01', end_date: '2026-12-31' },
        manual_period: null,
        manual_residual: null,
        copy_source_season_id: 2,
        copy_source_label: '25/26',
        copy_preview: { adopt: null, transition: null, transition_followup: null, manual: null },
      },
      pendingDeletions: [],
      createSeason,
      switchSeason: vi.fn(),
      renameSeason: vi.fn(),
      copyDataInto: vi.fn(),
      deleteSeason: vi.fn(),
      undoPendingDeletion: vi.fn(),
      closePendingDeletionSnackbar: vi.fn(),
    } as unknown as UseActiveSeasonReturn;

    render(
      <SeasonCreateSuggestionDialog controller={controller} open onClose={vi.fn()} onEditSeasonPattern={vi.fn()} />,
    );

    await user.click(screen.getByRole('radio', { name: /Beginn manuell wählen/ }));
    const yearInput = screen.getByRole('textbox', { name: 'Startjahr' });
    const submit = screen.getByRole('button', { name: 'Anlegen' });

    await user.clear(yearInput);
    await user.type(yearInput, '0');
    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(createSeason).not.toHaveBeenCalled();
    expect(screen.getByText('Gib ein Jahr zwischen 1 und 9998 ein.')).toBeInTheDocument();
    expect(yearInput).toHaveAttribute('aria-invalid', 'true');
    expect(yearInput).toHaveFocus();

    await user.click(screen.getByRole('checkbox', { name: 'Exaktes Startdatum (nicht am Monatsersten)' }));
    const exactDateInput = screen.getByLabelText('Startdatum');
    await user.clear(exactDateInput);
    expect(submit).toBeEnabled();

    await user.click(submit);
    expect(createSeason).not.toHaveBeenCalled();
    expect(screen.getByText('Gib ein Startdatum ein.')).toBeInTheDocument();
    expect(exactDateInput).toHaveAttribute('aria-invalid', 'true');
    expect(exactDateInput).toHaveFocus();

    await user.type(exactDateInput, '2026-09-15');
    expect(screen.queryByText('Gib ein Startdatum ein.')).not.toBeInTheDocument();
  });

  describe('copy preview totals and lost placements (#3237)', () => {
    const individual = (id: number) => ({
      source_plan_id: id, crop: 'Tomate', source_bed_id: 7, source_bed: 'Nord 7',
      individual_count: 6, planting_date: '2027-05-01',
    });
    const renderRotated = async (
      adopt: { total: number; copied: number; skipped: number; unavailable_area_count?: number },
      skippedIndividuals: ReturnType<typeof individual>[],
    ) => {
      const options: SeasonCreationOptions = {
        ...consecutiveCreationOptions,
        copy_preview: { ...consecutiveCreationOptions.copy_preview, adopt },
        unplaced_layout_plans: {
          adopt: [{
            source_plan_id: 4, crop: 'Radieschen', source_bed_id: 2, source_bed: 'Ost 2',
            target_bed_id: 3, target_bed: 'West 2', old_area_sqm: 7.2, new_area_sqm: 3.6,
            old_plant_count: 240, new_plant_count: 120,
          }],
          transition: null,
          manual: null,
        },
        parcel_rotation: {
          adopt: {
            eligible: true, available: true, enabled: true, fingerprint: 'a'.repeat(64),
            continuing_count: 0, issues: [], moves: [], skipped_individual_plans: skippedIndividuals,
            mappings: [{
              group: 'G', source_parcel_id: 1, source_parcel: 'Ost',
              target_parcel_id: 2, target_parcel: 'West',
            }],
          },
          transition: null,
          manual: null,
        },
      };
      creationOptionsMock.mockReset().mockResolvedValue({ data: options });
      const controller = {
        seasons,
        dueSuggestion: { due: true, start_date: '2026-09-01', end_date: '2027-08-31' },
        seasonCreationOptions: options,
      } as unknown as UseActiveSeasonReturn;
      render(<SeasonCreateSuggestionDialog controller={controller} open onClose={vi.fn()} onEditSeasonPattern={vi.fn()} />);
      return within(await screen.findByTestId('guided-copy-unplaced-layouts'));
    };

    it('counts dropped individual plantings in the total', async () => {
      await renderRotated({ total: 16, copied: 16, skipped: 0 }, [individual(1)]);

      expect(screen.getByText('16 von 17 Anbauplänen aus 25/26 werden übernommen.')).toBeVisible();
      expect(screen.queryByText(/^Alle /)).not.toBeInTheDocument();
      expect(screen.queryByText(/Zeitraum/)).not.toBeInTheDocument();
    });

    it('keeps each reason with its own number when plans are also outside the period', async () => {
      await renderRotated({ total: 18, copied: 16, skipped: 2 }, [individual(1)]);

      expect(screen.getByText('16 von 19 Anbauplänen aus 25/26 werden übernommen.')).toBeVisible();
      expect(screen.getByText('2 Anbaupläne passen zeitlich nicht in die Zielsaison.')).toBeVisible();
      expect(screen.getByRole('button', { name: '1 Einzelpflanzung wird nicht kopiert (kein Zielbeet)' })).toBeVisible();
    });

    it('gives plans on unavailable areas their own line and no period reason', async () => {
      await renderRotated({ total: 17, copied: 15, skipped: 2, unavailable_area_count: 2 }, []);

      expect(screen.getByText('15 von 17 Anbauplänen aus 25/26 werden übernommen.')).toBeVisible();
      expect(screen.getByText('2 Anbaupläne werden nicht übernommen (Anbaufläche nicht verfügbar).')).toBeVisible();
      expect(screen.queryByText(/Zeitraum|zeitlich/)).not.toBeInTheDocument();
      expect(screen.queryByText(/^Alle /)).not.toBeInTheDocument();
    });

    it('says all plans are copied when nothing is left out, and lists lost placements', async () => {
      const user = userEvent.setup();
      const list = await renderRotated({ total: 17, copied: 17, skipped: 0 }, []);

      expect(screen.getByText('Alle 17 Anbaupläne aus 25/26 werden übernommen.')).toBeVisible();
      await user.click(list.getByRole('button', { name: '1 Anbauplan wird ohne Platzierung kopiert' }));
      expect(list.getByText('Radieschen · Ost 2 → West 2')).toBeVisible();
      expect(list.getByText('Belegte Fläche 7,2 → 3,6 m²')).toBeVisible();
      expect(list.getByText('Berechnete Pflanzenzahl 240 → 120')).toBeVisible();
    });
  });

  describe('a deleted season that comes back (#3350)', () => {
    const period = { start_date: '2026-09-01', end_date: '2027-08-31' };
    const options = (planCount: number): SeasonCreationOptions => ({
      ...consecutiveCreationOptions,
      copy_preview: { ...consecutiveCreationOptions.copy_preview, adopt: { total: 3, copied: 3, skipped: 0 } },
      restored_seasons: { adopt: { label: '26/27', planting_plan_count: planCount }, transition: null, manual: null },
    });
    // The season after a gap: the pattern period was deleted, the transition period was not.
    const gapOptions: SeasonCreationOptions = {
      ...options(2),
      due_period: { start_date: '2027-01-01', end_date: '2027-12-31' },
      transition: { kind: 'gap', start_date: '2026-09-01', end_date: '2026-12-31' },
      seamless_period: { start_date: '2026-09-01', end_date: '2026-12-31' },
      copy_sources: { adopt: copySources, transition: copySources, manual: [] },
      copy_preview: {
        adopt: { total: 3, copied: 3, skipped: 0 }, transition: { total: 3, copied: 1, skipped: 0 },
        transition_followup: { total: 3, copied: 2, skipped: 0 }, manual: null,
      },
      restored_seasons: { adopt: { label: '2027', planting_plan_count: 2 }, transition: null, manual: null },
    };
    const renderDialog = (creationOptions: SeasonCreationOptions, extra: Partial<UseActiveSeasonReturn> = {}) => {
      const createSeason = vi.fn().mockResolvedValue({ ...seasons[0], id: 3 });
      const controller = {
        seasons,
        dueSuggestion: { due: true, ...creationOptions.due_period },
        seasonCreationOptions: creationOptions,
        createSeason,
        switchSeason: vi.fn(),
        ...extra,
      } as unknown as UseActiveSeasonReturn;
      render(<SeasonCreateSuggestionDialog controller={controller} open onClose={vi.fn()} onEditSeasonPattern={vi.fn()} />);
      return { createSeason };
    };
    const copyCheckbox = () => screen.getByRole('checkbox', { name: /Anbaupläne übernehmen/ });
    const notice = () => screen.getByTestId('season-restore-notice');
    const create = () => screen.getByRole('button', { name: 'Anlegen' });

    it('announces the restored plans and copies nothing by default', async () => {
      const user = userEvent.setup();
      const { createSeason } = renderDialog(options(1));

      expect(notice()).toHaveTextContent('Die gelöschte Saison 26/27 wird mit 1 Anbauplan wiederhergestellt.');
      expect(copyCheckbox()).not.toBeChecked();
      expect(screen.queryByTestId('season-copy-preview')).not.toBeInTheDocument();
      await user.click(create());

      expect(createSeason).toHaveBeenCalledWith(period.start_date, period.end_date, undefined);
    });

    it('names both numbers when the user copies as well', async () => {
      const user = userEvent.setup();
      const { createSeason } = renderDialog(options(2));

      await user.click(copyCheckbox());

      expect(notice()).toHaveTextContent('wird mit 2 Anbauplänen wiederhergestellt.');
      expect(screen.getByTestId('season-copy-preview')).toHaveTextContent('Alle 3 Anbaupläne aus 25/26 werden übernommen.');
      await user.click(create());
      expect(createSeason).toHaveBeenCalledWith(period.start_date, period.end_date, 2);
    });

    it('announces a deleted season that had no plans without a number', () => {
      renderDialog(options(0));

      expect(notice()).toHaveTextContent('Die gelöschte Saison 26/27 wird wiederhergestellt.');
      expect(copyCheckbox()).not.toBeChecked();
    });

    it('follows the chosen period until the user decides, then keeps the choice', async () => {
      const user = userEvent.setup();
      renderDialog(gapOptions);
      creationOptionsMock.mockReset().mockResolvedValue({
        data: {
          ...gapOptions,
          copy_source_season_id: 2,
          copy_sources: { adopt: [], transition: [], manual: copySources },
          copy_preview: { manual: { total: 3, copied: 3, skipped: 0 } },
          restored_seasons: { adopt: gapOptions.restored_seasons!.adopt, transition: null, manual: null },
        },
      });

      await user.click(screen.getByRole('radio', { name: /Lücke übernehmen/ }));
      expect(copyCheckbox()).not.toBeChecked();
      await user.click(screen.getByRole('radio', { name: /Beginn manuell wählen/ }));
      expect(await screen.findByTestId('season-copy-preview')).toBeInTheDocument();
      expect(copyCheckbox()).toBeChecked();
      expect(screen.queryByTestId('season-restore-notice')).not.toBeInTheDocument();

      await user.click(copyCheckbox());
      await user.click(copyCheckbox());
      await user.click(screen.getByRole('radio', { name: /Lücke übernehmen/ }));

      expect(copyCheckbox()).toBeChecked();
      expect(notice()).toHaveTextContent('2027');
    });

    it('announces the restored follow-up season of the transition option', async () => {
      const user = userEvent.setup();
      renderDialog(gapOptions);

      await user.click(screen.getByRole('radio', { name: /Übergangssaison anlegen/ }));

      expect(notice()).toHaveTextContent('Die gelöschte Saison 2027 wird mit 2 Anbauplänen wiederhergestellt.');
      expect(copyCheckbox()).not.toBeChecked();
    });

    it('waits for a manual start to say what comes back', async () => {
      const user = userEvent.setup();
      let respond: (response: { data: SeasonCreationOptions }) => void = () => {};
      creationOptionsMock.mockReset().mockImplementation(() => new Promise(resolve => { respond = resolve; }));
      renderDialog(gapOptions);

      await user.click(screen.getByRole('radio', { name: /Beginn manuell wählen/ }));
      expect(create()).toBeDisabled();
      await act(async () => respond({
        data: {
          ...gapOptions,
          copy_sources: { adopt: [], transition: [], manual: copySources },
          copy_preview: { ...gapOptions.copy_preview, manual: { total: 3, copied: 3, skipped: 0 } },
          restored_seasons: { adopt: null, transition: null, manual: { label: '26/27', planting_plan_count: 4 } },
        },
      }));

      expect(notice()).toHaveTextContent('26/27');
      expect(notice()).toHaveTextContent('4 Anbauplänen');
      expect(copyCheckbox()).not.toBeChecked();
      expect(create()).toBeEnabled();
    });

    it('explains copies that do not fit and keeps the input', async () => {
      const user = userEvent.setup();
      const createSeason = vi.fn().mockRejectedValue({
        isAxiosError: true,
        response: { status: 409, data: { code: 'layout_overlapping_footprint' } },
      } as AxiosError);
      renderDialog(options(1), { createSeason });

      await user.click(copyCheckbox());
      await user.click(create());

      expect(await screen.findByText(/passen nicht neben die wiederhergestellten, deshalb wurde nichts angelegt/)).toBeVisible();
      expect(copyCheckbox()).toBeChecked();
      expect(screen.getByRole('heading', { name: 'Saison 26/27 anlegen?' })).toBeInTheDocument();
    });
  });
});
