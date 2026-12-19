import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlantingPlanImportDialog } from '../planting-plans/PlantingPlanImportDialog';
import { plantingPlanImportAPI } from '../api/api';
import type {
  PlantingPlanImportApplyResponse,
  PlantingPlanImportPreviewResponse,
} from '../api/types';
import { createPlantingPlanTemplateFile } from '../planting-plans/plantingPlanExchange';
import i18n, { loadLanguages } from '../i18n/config';

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    plantingPlanImportAPI: {
      preview: vi.fn(),
      apply: vi.fn(),
    },
  };
});

async function uploadTemplateAndOpenPreview(
  user: ReturnType<typeof userEvent.setup>,
  container: HTMLElement,
  language: 'en' | 'de' = 'en',
) {
  const t = i18n.getFixedT(language, ['plantingPlans', 'crops', 'common']);
  const templateFile = createPlantingPlanTemplateFile(t, 'json');
  const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
  await user.upload(input, templateFile);
  await waitFor(() => {
    expect(plantingPlanImportAPI.preview).toHaveBeenCalled();
  });
}

describe('PlantingPlanImportDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await loadLanguages(['en', 'de']);
    await i18n.changeLanguage('en');
  });

  it('shows oldest-first hint, ODS template first, resolves ambiguity, confirms seasons, and applies', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onImported = vi.fn().mockResolvedValue(undefined);
    const previewMock = vi.mocked(plantingPlanImportAPI.preview);
    const applyMock = vi.mocked(plantingPlanImportAPI.apply);

    const firstPreview: PlantingPlanImportPreviewResponse = {
      project: { id: 5, name: 'Pilot Farm' },
      active_season: { id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
      can_apply: false,
      summary: {
        total: 3,
        create: 1,
        duplicate: 0,
        skipped: 0,
        error: 2,
        warning_rows: 1,
        history_rows: 1,
        missing_seasons: 1,
      },
      seasons: [
        {
          key: '2025-01-01..2025-12-31',
          label: '2025',
          season_id: null,
          start_date: '2025-01-01',
          end_date: '2025-12-31',
          exists: false,
          is_past: true,
          total_rows: 3,
          create_count: 1,
          duplicate_count: 0,
          skipped_count: 0,
          error_count: 2,
          warning_count: 1,
          history_count: 1,
        },
      ],
      missing_seasons: [
        {
          key: '2025-01-01..2025-12-31',
          label: '2025',
          season_id: null,
          start_date: '2025-01-01',
          end_date: '2025-12-31',
          exists: false,
          is_past: true,
          row_count: 3,
        },
      ],
      unresolved_references: {
        crops: [
          {
            entity_type: 'crop',
            kind: 'ambiguous',
            source_key: 'tomato|',
            source_label: 'Tomato',
            row_count: 2,
            row_indices: [0, 1],
            candidates: [
              { id: 101, label: 'Tomato — Cherry' },
              { id: 102, label: 'Tomato — Beefsteak' },
            ],
          },
        ],
        beds: [],
      },
      items: [
        {
          index: 0,
          status: 'error',
          source_sheet: 'Planting plans',
          source_row: 2,
          season: '2025',
          season_key: '2025-01-01..2025-12-31',
          crop_id: null,
          crop: 'Tomato',
          variety: null,
          bed_id: 11,
          bed: 'North Farm / Parcel A / Bed 1',
          cultivation_type: 'pre_cultivation',
          area_usage_sqm: 12,
          planting_date: '2025-05-01',
          is_history: true,
          errors: [{ code: 'ambiguous_crop', field: 'crop' }],
          warnings: [],
        },
      ],
    };

    const resolvedPreview: PlantingPlanImportPreviewResponse = {
      ...firstPreview,
      can_apply: true,
      summary: {
        total: 3,
        create: 3,
        duplicate: 0,
        skipped: 0,
        error: 0,
        warning_rows: 0,
        history_rows: 3,
        missing_seasons: 1,
      },
      seasons: [
        {
          ...firstPreview.seasons[0],
          create_count: 3,
          error_count: 0,
          warning_count: 0,
          history_count: 3,
        },
      ],
      first_season_assignment: { season: '2025', row_count: 1, standing_time_expired_count: 1 },
      items: [],
    };

    const applyResponse: PlantingPlanImportApplyResponse = {
      source: 'planting_plan_import',
      batch_id: 88,
      created_count: 3,
      season_count: 1,
      created_seasons: [
        { id: 55, label: '2025', start_date: '2025-01-01', end_date: '2025-12-31' },
      ],
      duplicate_count: 0,
      skipped_count: 0,
      error_count: 0,
      history_count: 3,
      task_count: 0,
      season_labels: ['2025'],
      project: { id: 5, name: 'Pilot Farm' },
    };

    previewMock
      .mockResolvedValueOnce({ data: firstPreview } as never)
      .mockResolvedValueOnce({ data: resolvedPreview } as never);
    applyMock.mockResolvedValue({ data: applyResponse } as never);

    const { container } = render(
      <PlantingPlanImportDialog
        open
        projectId={5}
        projectName="Pilot Farm"
        season={{ id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' }}
        onClose={onClose}
        onImported={onImported}
      />,
    );

    expect(screen.getByText(/older seasons first/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    const odsBtn = screen.getByRole('button', { name: /OpenDocument/i });
    const xlsxBtn = screen.getByRole('button', { name: /Excel/i });
    expect(odsBtn.compareDocumentPosition(xlsxBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await uploadTemplateAndOpenPreview(user, container, 'en');

    // Missing season confirmation required -> Import button is disabled
    const importButton = screen.getByRole('button', { name: /Import/i });
    expect(importButton).toBeDisabled();

    // No separate history info notice or history summary chip (#2713); history count lives in the season row.
    expect(screen.queryByText(/will be imported as history/i)).not.toBeInTheDocument();
    expect(screen.queryByText('1 history')).not.toBeInTheDocument();
    const seasonRow = screen.getByText('2025').closest('li') as HTMLElement;
    expect(seasonRow).toHaveTextContent('1 new (1 history) · 0 duplicates · 2 errors');

    // Resolve ambiguous crop reference (triggers second preview call with mapping)
    const select = screen.getByRole('combobox');
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Tomato — Cherry' }));

    await waitFor(() => {
      expect(previewMock).toHaveBeenCalledTimes(2);
    });
    expect(previewMock.mock.calls[1][0].resolutions).toEqual({
      crops: { 'tomato|': 101 },
    });

    expect(screen.getByText('2025').closest('li')).toHaveTextContent('3 new (3 history) · 0 duplicates · 0 errors');

    // A planting established before the first season is placed there, never silently (#2700).
    expect(screen.getByText(/actual date before the first season/i)).toHaveTextContent(
      '1 row with an actual date before the first season is assigned to the first season, 2025; '
      + 'its actual date is kept. 1 perennial is past its usual productive lifespan',
    );

    // Still disabled until missing seasons checkbox is confirmed
    expect(importButton).toBeDisabled();
    const confirmCheckbox = screen.getByRole('checkbox');
    await user.click(confirmCheckbox);
    expect(importButton).toBeEnabled();

    await user.click(importButton);
    await waitFor(() => {
      expect(applyMock).toHaveBeenCalledTimes(1);
      expect(applyMock.mock.calls[0][0].confirm_create_seasons).toEqual(['2025-01-01..2025-12-31']);
      expect(applyMock.mock.calls[0][0].resolutions).toEqual({
        crops: { 'tomato|': 101 },
      });
      expect(onImported).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('shows history counts per season with an accessible tooltip and no history info box or chip (#2713)', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const onClose = vi.fn();
    const previewMock = vi.mocked(plantingPlanImportAPI.preview);

    const previewResponse: PlantingPlanImportPreviewResponse = {
      project: { id: 5, name: 'Pilotbetrieb' },
      active_season: { id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
      can_apply: true,
      summary: {
        total: 5,
        create: 5,
        duplicate: 0,
        skipped: 0,
        error: 0,
        warning_rows: 0,
        history_rows: 4,
        missing_seasons: 0,
      },
      seasons: [
        {
          key: '2025-01-01..2025-12-31',
          label: '2025',
          season_id: 8,
          start_date: '2025-01-01',
          end_date: '2025-12-31',
          exists: true,
          is_past: true,
          total_rows: 2,
          create_count: 2,
          duplicate_count: 0,
          skipped_count: 0,
          error_count: 0,
          warning_count: 0,
          history_count: 2,
        },
        {
          key: '2026-01-01..2026-12-31',
          label: '2026',
          season_id: 9,
          start_date: '2026-01-01',
          end_date: '2026-12-31',
          exists: true,
          is_past: false,
          total_rows: 3,
          create_count: 3,
          duplicate_count: 0,
          skipped_count: 0,
          error_count: 0,
          warning_count: 0,
          history_count: 2,
        },
      ],
      missing_seasons: [],
      unresolved_references: { crops: [], beds: [] },
      items: [],
    };
    previewMock.mockResolvedValueOnce({ data: previewResponse } as never);

    const { container } = render(
      <PlantingPlanImportDialog
        open
        projectId={5}
        projectName="Pilotbetrieb"
        season={{ id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' }}
        onClose={onClose}
        onImported={vi.fn()}
      />,
    );

    await uploadTemplateAndOpenPreview(user, container, 'de');

    // Summary chip still reads "5 zum Import bereit"; no history chip and no history info Alert box.
    expect(screen.getByText('5 zum Import bereit')).toBeInTheDocument();
    expect(screen.queryByText('4 Historie')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    const row2025 = screen.getByText('2025').closest('li') as HTMLElement;
    const row2026 = screen.getByText('2026').closest('li') as HTMLElement;
    expect(row2025).toHaveTextContent('2 neu, davon 2 Historie · 0 Duplikate · 0 Fehler');
    expect(row2026).toHaveTextContent('3 neu, davon 2 Historie · 0 Duplikate · 0 Fehler');

    const expectedTooltip = 'Ohne offene Aufgaben und ohne Saatgut- oder Jungpflanzenbedarf.';
    const historyTrigger = within(row2025).getByRole('button', { name: 'Historie' });
    expect(historyTrigger).toHaveAccessibleDescription(expectedTooltip);

    // Opens on mouse hover and closes on unhover.
    await user.hover(historyTrigger);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(expectedTooltip);
    await user.unhover(historyTrigger);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());

    // Opens on keyboard focus and announces via aria-describedby; Escape closes only the tooltip.
    while (document.activeElement !== historyTrigger) {
      await user.tab();
    }
    expect(historyTrigger).toHaveFocus();
    const focusedTooltip = await screen.findByRole('tooltip');
    expect(focusedTooltip).toHaveTextContent(expectedTooltip);
    expect(historyTrigger).toHaveAccessibleDescription(expectedTooltip);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();

    // Opens on click/tap, stays open after pointer leaves, and closes on outside click.
    await user.click(historyTrigger);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(expectedTooltip);
    await user.unhover(historyTrigger);
    expect(screen.getByRole('tooltip')).toBeVisible();
    await user.click(screen.getByText('Saisons im Import'));
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('omits history wording when a season has no history rows or only duplicate and error rows', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const previewMock = vi.mocked(plantingPlanImportAPI.preview);

    const previewResponse: PlantingPlanImportPreviewResponse = {
      project: { id: 5, name: 'Pilotbetrieb' },
      active_season: { id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
      can_apply: true,
      summary: {
        total: 6,
        create: 3,
        duplicate: 2,
        skipped: 0,
        error: 1,
        warning_rows: 0,
        history_rows: 0,
        missing_seasons: 0,
      },
      seasons: [
        {
          key: '2025-01-01..2025-12-31',
          label: '2025',
          season_id: 8,
          start_date: '2025-01-01',
          end_date: '2025-12-31',
          exists: true,
          is_past: true,
          total_rows: 3,
          create_count: 0,
          duplicate_count: 2,
          skipped_count: 0,
          error_count: 1,
          warning_count: 0,
          history_count: 0,
        },
        {
          key: '2026-01-01..2026-12-31',
          label: '2026',
          season_id: 9,
          start_date: '2026-01-01',
          end_date: '2026-12-31',
          exists: true,
          is_past: false,
          total_rows: 3,
          create_count: 3,
          duplicate_count: 0,
          skipped_count: 0,
          error_count: 0,
          warning_count: 0,
          history_count: 0,
        },
      ],
      missing_seasons: [],
      unresolved_references: { crops: [], beds: [] },
      items: [
        {
          index: 0,
          status: 'error',
          source_sheet: 'Anbaupläne',
          source_row: 2,
          season: '2025',
          season_key: '2025-01-01..2025-12-31',
          crop_id: null,
          crop: 'Unbekannt',
          variety: null,
          bed_id: 11,
          bed: 'Beet 1',
          cultivation_type: 'direct_sowing',
          area_usage_sqm: 10,
          planting_date: '2025-04-10',
          is_history: true,
          errors: [{ code: 'unknown_crop', field: 'crop' }],
          warnings: [],
        },
      ],
    };
    previewMock.mockResolvedValueOnce({ data: previewResponse } as never);

    const { container } = render(
      <PlantingPlanImportDialog
        open
        projectId={5}
        projectName="Pilotbetrieb"
        season={{ id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' }}
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    await uploadTemplateAndOpenPreview(user, container, 'de');

    const row2025 = screen.getByText('2025').closest('li') as HTMLElement;
    const row2026 = screen.getByText('2026').closest('li') as HTMLElement;
    expect(row2025).toHaveTextContent('0 neu · 2 Duplikate · 1 Fehler');
    expect(row2026).toHaveTextContent('3 neu · 0 Duplikate · 0 Fehler');
    expect(row2025).not.toHaveTextContent(/Historie/);
    expect(row2026).not.toHaveTextContent(/Historie/);
    expect(screen.queryByRole('button', { name: 'Historie' })).not.toBeInTheDocument();
  });

  it.each([
    ['de', 'Historie', '2 neu, davon 2 Historie · 0 Duplikate · 0 Fehler'],
    ['en', 'history', '2 new (2 history) · 0 duplicates · 0 errors'],
    ['fr', 'historique', '2 nouveaux, dont 2 en historique · 0 doublons · 0 erreurs'],
    ['es', 'historial', '2 nuevos (2 de historial) · 0 duplicados · 0 errores'],
    ['it', 'storico', '2 nuovi, di cui 2 storico · 0 duplicati · 0 errori'],
    ['pt', 'histórico', '2 novos (2 de histórico) · 0 duplicados · 0 erros'],
    ['nl', 'historie', '2 nieuw, waarvan 2 historie · 0 duplicaten · 0 fouten'],
  ] as const)('renders the localized history term and tooltip description in %s', async (lang, term, expectedRowText) => {
    await loadLanguages([lang]);
    await i18n.changeLanguage(lang);
    const user = userEvent.setup();
    const previewMock = vi.mocked(plantingPlanImportAPI.preview);

    const previewResponse: PlantingPlanImportPreviewResponse = {
      project: { id: 5, name: 'Farm' },
      active_season: { id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
      can_apply: true,
      summary: {
        total: 2,
        create: 2,
        duplicate: 0,
        skipped: 0,
        error: 0,
        warning_rows: 0,
        history_rows: 2,
        missing_seasons: 0,
      },
      seasons: [
        {
          key: '2025-01-01..2025-12-31',
          label: '2025',
          season_id: 8,
          start_date: '2025-01-01',
          end_date: '2025-12-31',
          exists: true,
          is_past: true,
          total_rows: 2,
          create_count: 2,
          duplicate_count: 0,
          skipped_count: 0,
          error_count: 0,
          warning_count: 0,
          history_count: 2,
        },
      ],
      missing_seasons: [],
      unresolved_references: { crops: [], beds: [] },
      items: [],
    };
    previewMock.mockResolvedValueOnce({ data: previewResponse } as never);

    const { container } = render(
      <PlantingPlanImportDialog
        open
        projectId={5}
        projectName="Farm"
        season={{ id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' }}
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    const t = i18n.getFixedT(lang, ['plantingPlans', 'crops', 'common']);
    const templateFile = createPlantingPlanTemplateFile(t, 'json');
    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, templateFile);
    await waitFor(() => {
      expect(previewMock).toHaveBeenCalledTimes(1);
    });

    const row2025 = screen.getByText('2025').closest('li') as HTMLElement;
    expect(row2025).toHaveTextContent(expectedRowText);
    const trigger = within(row2025).getByRole('button', { name: term });
    expect(trigger).toHaveAccessibleDescription(t('plantingPlans:import.seasonRowHistoryTooltip'));
  });
});

