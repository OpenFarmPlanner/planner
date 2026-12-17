import { render, screen, waitFor } from '@testing-library/react';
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

describe('PlantingPlanImportDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await loadLanguages(['en']);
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

    const t = i18n.getFixedT('en', ['plantingPlans', 'crops', 'common']);
    const templateFile = createPlantingPlanTemplateFile(t, 'json');
    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, templateFile);

    await waitFor(() => {
      expect(previewMock).toHaveBeenCalledTimes(1);
    });

    // Missing season confirmation required -> Import button is disabled
    const importButton = screen.getByRole('button', { name: /Import/i });
    expect(importButton).toBeDisabled();

    // The history notice names the date views that show the history dates (#2659).
    const historyNotice = screen.getByText(/will be imported as history/);
    expect(historyNotice).toHaveTextContent('History dates appear in the “Actual” and “Actual or planned” date views.');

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

    // A planting established before the first season is placed there, never silently (#2700).
    expect(screen.getByText(/will be imported as history/)).toHaveTextContent(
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
});
