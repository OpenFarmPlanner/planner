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
import { UsCustomaryProject } from './helpers/unitSystem';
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

function textFile(name: string, content: string): File {
  const file = new File([content], name);
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(content).buffer });
  Object.defineProperty(file, 'text', { value: async () => content });
  return file;
}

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
        open_assignment_rows: 0,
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
          open_assignment_count: 0,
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
          assignment_open: false,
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
        open_assignment_rows: 0,
        warning_rows: 0,
        history_rows: 3,
        missing_seasons: 1,
      },
      seasons: [
        {
          ...firstPreview.seasons[0],
          create_count: 3,
          error_count: 0,
          open_assignment_count: 0,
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

    const templates = screen.getAllByRole('button', { name: /Download template with examples$/ });
    expect(templates.map(button => button.textContent)).toEqual(['ODS', 'Excel', 'CSV', 'JSON']);
    for (const button of templates) expect(button).toHaveClass('MuiButton-text', 'MuiButton-sizeMedium');
    expect(screen.getByRole('button', { name: 'ODS: Download template with examples' })).toBe(templates[0]);

    await uploadTemplateAndOpenPreview(user, container, 'en');

    // The season confirmation is asked at its checkbox, not by a disabled button (#2711).
    const importButton = screen.getByRole('button', { name: /Import/i });
    expect(screen.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'false');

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

    // Without the consent nothing is sent; the checkbox takes the error and the focus.
    await waitFor(() => expect(importButton).toBeEnabled());
    const confirmCheckbox = screen.getByRole('checkbox');
    await user.click(importButton);
    expect(applyMock).not.toHaveBeenCalled();
    expect(confirmCheckbox).toHaveFocus();
    expect(confirmCheckbox).toHaveAttribute('aria-invalid', 'true');
    expect(confirmCheckbox).toHaveAccessibleDescription('Confirm that the missing seasons should be created.');
    await user.click(confirmCheckbox);
    expect(confirmCheckbox).toHaveAttribute('aria-invalid', 'false');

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
        open_assignment_rows: 0,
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
          open_assignment_count: 0,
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
          open_assignment_count: 0,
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
    await user.click(screen.getByText('Saisonen im Import'));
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
        open_assignment_rows: 0,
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
          open_assignment_count: 0,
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
          open_assignment_count: 0,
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
          assignment_open: false,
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
        open_assignment_rows: 0,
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
          open_assignment_count: 0,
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

  it('shows the chosen file row with accessible "Andere Datei wählen", replaces file on re-select, and keeps only two footer buttons (#2840)', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const previewMock = vi.mocked(plantingPlanImportAPI.preview);

    const makePreview = (createCount: number): PlantingPlanImportPreviewResponse => ({
      project: { id: 5, name: 'Pilotbetrieb' },
      active_season: { id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
      can_apply: true,
      summary: {
        total: createCount,
        create: createCount,
        duplicate: 0,
        skipped: 0,
        error: 0,
        open_assignment_rows: 0,
        warning_rows: 0,
        history_rows: 0,
        missing_seasons: 0,
      },
      seasons: [],
      missing_seasons: [],
      unresolved_references: { crops: [], beds: [] },
      items: [],
    });

    previewMock
      .mockResolvedValueOnce({ data: makePreview(5) } as never)
      .mockResolvedValueOnce({ data: makePreview(12) } as never);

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

    const t = i18n.getFixedT('de', ['plantingPlans', 'crops', 'common']);
    const firstFile = createPlantingPlanTemplateFile(t, 'json');
    const firstInput = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(firstInput, firstFile);
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));

    // File row shows chosen file name and "Andere Datei" button with full accessible name.
    expect(screen.getByTestId('import-preview-file-name')).toHaveTextContent(firstFile.name);
    const chooseAnotherBtn = screen.getByRole('button', { name: 'Andere Datei wählen' });
    expect(chooseAnotherBtn).toHaveTextContent('Andere Datei');

    // Footer contains only Abbrechen (text) and 5 importieren (contained).
    const footer = screen.getByTestId('import-dialog-actions');
    const footerButtons = within(footer).getAllByRole('button');
    expect(footerButtons).toHaveLength(2);
    expect(footerButtons[0]).toHaveTextContent('Abbrechen');
    expect(footerButtons[0]).toHaveClass('MuiButton-text');
    expect(footerButtons[1]).toHaveTextContent('5 importieren');
    expect(footerButtons[1]).toHaveClass('MuiButton-contained');

    // Clicking "Andere Datei" returns to file selection; choosing a second file replaces preview and name.
    await user.click(chooseAnotherBtn);
    expect(screen.queryByTestId('import-preview-file-row')).not.toBeInTheDocument();

    const secondContent = await firstFile.text();
    const secondFile = new File([secondContent], 'herbst-anbauplaene-2026.json', { type: 'application/json' });
    if (!secondFile.arrayBuffer) {
      Object.defineProperty(secondFile, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(secondContent).buffer,
      });
    }
    const secondInput = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(secondInput, secondFile);
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(2));

    expect(screen.getByTestId('import-preview-file-name')).toHaveTextContent('herbst-anbauplaene-2026.json');
    expect(within(screen.getByTestId('import-dialog-actions')).getByRole('button', { name: '12 importieren' })).toBeEnabled();
  });

  it.each([
    ['de', 'Andere Datei', 'Andere Datei wählen', '5 importieren'],
    ['en', 'Another file', 'Choose another file', 'Import 5'],
    ['fr', 'Autre fichier', 'Choisir un autre fichier', 'Importer 5'],
    ['es', 'Otro archivo', 'Elegir otro archivo', 'Importar 5'],
    ['it', 'Altro file', 'Scegli un altro file', 'Importa 5'],
    ['pt', 'Outro ficheiro', 'Escolher outro ficheiro', 'Importar 5'],
    ['nl', 'Ander bestand', 'Ander bestand kiezen', '5 importeren'],
  ] as const)('renders localized file-row and short footer labels in %s', async (lang, shortLabel, ariaLabel, importLabel) => {
    await loadLanguages([lang]);
    await i18n.changeLanguage(lang);
    const user = userEvent.setup();
    vi.mocked(plantingPlanImportAPI.preview).mockResolvedValueOnce({
      data: {
        project: { id: 5, name: 'Farm' },
        active_season: null,
        can_apply: true,
        summary: {
          total: 5, create: 5, duplicate: 0, skipped: 0, error: 0,
          open_assignment_rows: 0,
          warning_rows: 0, history_rows: 0, missing_seasons: 0,
        },
        seasons: [],
        missing_seasons: [],
        unresolved_references: { crops: [], beds: [] },
        items: [],
      },
    } as never);

    const { container } = render(
      <PlantingPlanImportDialog
        open
        projectId={5}
        projectName="Farm"
        season={null}
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    const t = i18n.getFixedT(lang, ['plantingPlans', 'crops', 'common']);
    const file = createPlantingPlanTemplateFile(t, 'json');
    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, file);

    const chooseBtn = await screen.findByRole('button', { name: ariaLabel });
    expect(chooseBtn).toHaveTextContent(shortLabel);
    expect(within(screen.getByTestId('import-dialog-actions')).getByRole('button', { name: importLabel })).toBeEnabled();
  });

  it.each([
    [5, 1, '5 gültige Zeilen können importiert werden; 1 fehlerhafte Zeile wird übersprungen.'],
    [1, 2, '1 gültige Zeile kann importiert werden; 2 fehlerhafte Zeilen werden übersprungen.'],
    [1, 1, '1 gültige Zeile kann importiert werden; 1 fehlerhafte Zeile wird übersprungen.'],
    [5, 2, '5 gültige Zeilen können importiert werden; 2 fehlerhafte Zeilen werden übersprungen.'],
  ] as const)(
    'uses proper singular and plural forms in the German partial-import notice for %d valid and %d faulty rows (#2843)',
    async (validCount, errorCount, expectedNotice) => {
      await i18n.changeLanguage('de');
      const user = userEvent.setup();
      vi.mocked(plantingPlanImportAPI.preview).mockResolvedValueOnce({
        data: {
          project: { id: 5, name: 'Pilotbetrieb' },
          active_season: null,
          can_apply: true,
          summary: {
            total: validCount + errorCount,
            create: validCount,
            duplicate: 0,
            skipped: 0,
            error: errorCount,
            open_assignment_rows: 0,
            warning_rows: 0,
            history_rows: 0,
            missing_seasons: 0,
          },
          seasons: [],
          missing_seasons: [],
          unresolved_references: { crops: [], beds: [] },
          items: Array.from({ length: errorCount }, (_, idx) => ({
            index: idx,
            status: 'error' as const,
            source_sheet: 'Anbaupläne',
            source_row: idx + 2,
            season: '2026',
            season_key: '2026-01-01..2026-12-31',
            crop_id: 1,
            crop: 'Tomate',
            variety: null,
            bed_id: null,
            bed: 'Beet 9',
            cultivation_type: 'pre_cultivation' as const,
            area_usage_sqm: 10,
            planting_date: '2026-05-01',
            is_history: false,
            errors: [{ code: 'unknown_bed', field: 'bed' }],
            warnings: [],
          })),
        },
      } as never);

      const { container } = render(
        <PlantingPlanImportDialog
          open
          projectId={5}
          projectName="Pilotbetrieb"
          season={null}
          onClose={vi.fn()}
          onImported={vi.fn()}
        />,
      );

      await uploadTemplateAndOpenPreview(user, container, 'de');

      expect(screen.getByText(expectedNotice)).toBeInTheDocument();
    },
  );

  it.each([
    [
      'de',
      '5 gültige Zeilen können importiert werden; 1 fehlerhafte Zeile wird übersprungen.',
      '1 gültige Zeile kann importiert werden; 2 fehlerhafte Zeilen werden übersprungen.',
    ],
    [
      'en',
      '5 valid rows can be imported; 1 row with errors will be skipped.',
      '1 valid row can be imported; 2 rows with errors will be skipped.',
    ],
    [
      'fr',
      '5 lignes valides peuvent être importées\u202f; 1 ligne en erreur sera ignorée.',
      '1 ligne valide peut être importée\u202f; 2 lignes en erreur seront ignorées.',
    ],
    [
      'es',
      'Se pueden importar 5 filas válidas; se omitirá 1 fila con errores.',
      'Se puede importar 1 fila válida; se omitirán 2 filas con errores.',
    ],
    [
      'it',
      '5 righe valide possono essere importate; 1 riga con errori verrà saltata.',
      '1 riga valida può essere importata; 2 righe con errori verranno saltate.',
    ],
    [
      'pt',
      '5 linhas válidas podem ser importadas; 1 linha com erros será ignorada.',
      '1 linha válida pode ser importada; 2 linhas com erros serão ignoradas.',
    ],
    [
      'nl',
      '5 geldige rijen kunnen worden geïmporteerd; 1 rij met fouten wordt overgeslagen.',
      '1 geldige rij kan worden geïmporteerd; 2 rijen met fouten worden overgeslagen.',
    ],
  ] as const)(
    'uses proper singular and plural forms in the partial-import notice in %s (#2843)',
    async (lang, expectedFiveOne, expectedOneTwo) => {
      await loadLanguages([lang]);
      await i18n.changeLanguage(lang);
      const user = userEvent.setup();
      const previewMock = vi.mocked(plantingPlanImportAPI.preview);

      const makePartialPreview = (validCount: number, errorCount: number): PlantingPlanImportPreviewResponse => ({
        project: { id: 5, name: 'Farm' },
        active_season: null,
        can_apply: true,
        summary: {
          total: validCount + errorCount,
          create: validCount,
          duplicate: 0,
          skipped: 0,
          error: errorCount,
          open_assignment_rows: 0,
          warning_rows: 0,
          history_rows: 0,
          missing_seasons: 0,
        },
        seasons: [],
        missing_seasons: [],
        unresolved_references: { crops: [], beds: [] },
        items: Array.from({ length: errorCount }, (_, idx) => ({
          index: idx,
          status: 'error',
          assignment_open: false,
          source_sheet: 'Sheet1',
          source_row: idx + 2,
          season: '2026',
          season_key: '2026-01-01..2026-12-31',
          crop_id: 1,
          crop: 'Tomato',
          variety: null,
          bed_id: null,
          bed: 'Bed 9',
          cultivation_type: 'pre_cultivation',
          area_usage_sqm: 10,
          planting_date: '2026-05-01',
          is_history: false,
          errors: [{ code: 'unknown_bed', field: 'bed' }],
          warnings: [],
        })),
      });

      previewMock.mockReset();
      previewMock
        .mockResolvedValueOnce({ data: makePartialPreview(5, 1) } as never)
        .mockResolvedValueOnce({ data: makePartialPreview(1, 2) } as never);

      const { container } = render(
        <PlantingPlanImportDialog
          open
          projectId={5}
          projectName="Farm"
          season={null}
          onClose={vi.fn()}
          onImported={vi.fn()}
        />,
      );

      const t = i18n.getFixedT(lang, ['plantingPlans', 'crops', 'common']);
      const file = createPlantingPlanTemplateFile(t, 'json');
      const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
      await user.upload(input, file);
      expect(await screen.findByText(expectedFiveOne, { normalizer: (text) => text })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: t('plantingPlans:import.chooseAnotherFile') }));
      const secondInput = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
      await user.upload(secondInput, file);
      expect(await screen.findByText(expectedOneTwo, { normalizer: (text) => text })).toBeInTheDocument();
    },
  );

  it.each([
    [
      'areas.json',
      '{"format":"openfarmplanner.growing_areas","schema_version":1,"areas":[]}',
      'This file contains growing areas, not planting plans.',
      'Import it on the “Fields” page.',
    ],
    [
      'areas.csv',
      'Type,Location,Field,Bed\nBed,Farm,A,1\n',
      'This file contains growing areas, not planting plans.',
      'Import it on the “Fields” page.',
    ],
    [
      'project.csv',
      'Sheet,Domain key,Column,Heading,Field key\nx,project,1,ID,id\ny,planting_plan,1,ID,id\n',
      'This file is a project export and cannot be imported.',
      'Export fields, crops or planting plans individually instead.',
    ],
  ])('explains %s from elsewhere and clears the message for the next file', async (name, content, title, hint) => {
    const user = userEvent.setup();
    vi.mocked(plantingPlanImportAPI.preview).mockReturnValue(new Promise(() => {}));
    const { container } = render(
      <PlantingPlanImportDialog open projectId={5} onClose={vi.fn()} onImported={vi.fn()} />,
    );

    await user.upload(container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement, textFile(name, content));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(screen.queryByText(/openfarmplanner\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/Could not read all rows/)).not.toBeInTheDocument();
    expect(plantingPlanImportAPI.preview).not.toHaveBeenCalled();

    await user.upload(
      container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement,
      textFile('plans.csv', 'Season,Bed,Crop\n2026,Bed 1,Carrot\n'),
    );
    await waitFor(() => expect(plantingPlanImportAPI.preview).toHaveBeenCalled());
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });

  it('shows rows that only lack an assignment as open, not in the error list (#2939)', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const item = (index: number, assignmentOpen: boolean, codes: string[]) => ({
      index,
      status: 'error' as const,
      assignment_open: assignmentOpen,
      source_sheet: null,
      source_row: index + 1,
      season: '2027',
      season_key: '2027-01-01..2027-12-31',
      crop_id: null,
      crop: 'Tomate',
      variety: null,
      bed_id: null,
      bed: `Beet ${index + 1}`,
      cultivation_type: null,
      area_usage_sqm: null,
      planting_date: null,
      is_history: false,
      errors: codes.map(code => ({ code, severity: 'error' as const, detail: code, params: { value: 'x' } })),
      warnings: [],
    });
    const preview = (items: PlantingPlanImportPreviewResponse['items']): PlantingPlanImportPreviewResponse => {
      const open = items.filter(entry => entry.assignment_open).length;
      return {
        project: { id: 5, name: 'Pilotbetrieb' },
        active_season: null,
        can_apply: false,
        summary: {
          total: items.length,
          create: 0,
          duplicate: 0,
          skipped: 0,
          error: items.length,
          open_assignment_rows: open,
          warning_rows: 0,
          history_rows: 0,
          missing_seasons: 0,
        },
        seasons: [{
          key: '2027-01-01..2027-12-31',
          label: '2027',
          season_id: 8,
          start_date: '2027-01-01',
          end_date: '2027-12-31',
          exists: true,
          is_past: false,
          total_rows: items.length,
          create_count: 0,
          duplicate_count: 0,
          skipped_count: 0,
          error_count: items.length,
          open_assignment_count: open,
          warning_count: 0,
          history_count: 0,
        }],
        missing_seasons: [],
        unresolved_references: { crops: [], beds: [] },
        items,
      };
    };
    const previewMock = vi.mocked(plantingPlanImportAPI.preview);
    previewMock.mockResolvedValueOnce({
      data: preview([item(0, true, ['unknown_bed']), item(1, true, ['unknown_crop'])]),
    } as never);
    const dialogProps = {
      open: true,
      projectId: 5,
      season: null,
      onClose: vi.fn(),
      onImported: vi.fn(),
    };

    const { container, unmount } = render(<PlantingPlanImportDialog {...dialogProps} />);
    expect(screen.getByText(/Beete und Kulturen müssen im Projekt bereits angelegt sein/)).toBeInTheDocument();
    await uploadTemplateAndOpenPreview(user, container, 'de');

    expect(screen.getByText('Zuordnung offen: 2')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('2027').closest('li'))
      .toHaveTextContent('0 neu · 0 Duplikate · 0 Fehler · Zuordnung offen: 2');
    expect(screen.getByRole('button', { name: '0 importieren' })).toBeDisabled();
    unmount();

    previewMock.mockResolvedValueOnce({
      data: preview([item(0, true, ['unknown_bed']), item(1, false, ['unknown_crop', 'invalid_date'])]),
    } as never);
    const second = render(<PlantingPlanImportDialog {...dialogProps} />);
    await uploadTemplateAndOpenPreview(user, second.container, 'de');

    expect(screen.getByText('Zuordnung offen: 1')).toBeInTheDocument();
    expect(screen.getByText('1 Fehler')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '1 Fehler anzeigen' }));
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Ungültiges Datum');
    // The missing assignment is resolved above and not repeated as an error.
    expect(alert).not.toHaveTextContent('nicht gefunden');
    expect(alert).not.toHaveTextContent('Beet 1');
  });

  it('explains a refused future actual date and a future harvest left out (#3205)', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const row = {
      assignment_open: false, source_sheet: null, season: '2027', season_key: '2027-01-01..2027-12-31',
      crop_id: 1, crop: 'Tomate', variety: null, bed_id: 2, bed: 'Beet 1', cultivation_type: null,
      area_usage_sqm: 1, planting_date: null, is_history: true,
    };
    vi.mocked(plantingPlanImportAPI.preview).mockResolvedValueOnce({
      data: {
        project: { id: 5, name: 'Pilotbetrieb' },
        active_season: null,
        can_apply: true,
        summary: {
          total: 2, create: 1, duplicate: 0, skipped: 0, error: 1, open_assignment_rows: 0,
          warning_rows: 1, history_rows: 1, missing_seasons: 0,
        },
        seasons: [],
        missing_seasons: [],
        unresolved_references: { crops: [], beds: [] },
        items: [
          {
            ...row, index: 0, source_row: 2, status: 'error' as const, warnings: [],
            errors: [{
              code: 'actual_date_in_future', severity: 'error' as const, detail: '',
              field: 'actual_harvest_start', params: { date: '2099-07-01' },
            }],
          },
          {
            ...row, index: 1, source_row: 3, status: 'create' as const, errors: [],
            warnings: [{
              code: 'future_harvest_date_not_recorded', severity: 'warning' as const, detail: '',
              field: 'planned_harvest_end', params: { date: '2099-08-01' },
            }],
          },
        ],
      } satisfies PlantingPlanImportPreviewResponse,
    } as never);

    const { container } = render(
      <PlantingPlanImportDialog open projectId={5} season={null} onClose={vi.fn()} onImported={vi.fn()} />,
    );
    await uploadTemplateAndOpenPreview(user, container, 'de');

    expect(screen.getByText(/2099-08-01 liegt in der Zukunft, daher wird kein Ist-Erntetermin gespeichert/))
      .toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '1 Fehler anzeigen' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      /„[^“]+“: 2099-07-01 liegt in der Zukunft und kann kein Ist-Termin sein\./,
    );
  });

  it.each([
    ['metric', 'Beetfläche überschritten (4 m² angefragt, 8,5 / 10 m² belegt).'],
    ['us_customary', 'Beetfläche überschritten (43,06 ft² angefragt, 91,49 / 107,64 ft² belegt).'],
  ])('names a full bed in the units of a %s project and the file limit in m² (#3231)', async (system, message) => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    vi.mocked(plantingPlanImportAPI.preview).mockResolvedValueOnce({
      data: {
        project: { id: 5, name: 'Pilotbetrieb' },
        active_season: null,
        can_apply: false,
        summary: {
          total: 1, create: 0, duplicate: 0, skipped: 0, error: 1, open_assignment_rows: 0,
          warning_rows: 0, history_rows: 0, missing_seasons: 0,
        },
        seasons: [],
        missing_seasons: [],
        unresolved_references: { crops: [], beds: [] },
        items: [{
          assignment_open: false, source_sheet: null, source_row: 2, index: 0, status: 'error' as const,
          season: '2027', season_key: '2027-01-01..2027-12-31', crop_id: 1, crop: 'Tomate', variety: null,
          bed_id: 2, bed: 'Beet 1', cultivation_type: null, area_usage_sqm: 4, planting_date: null, is_history: false,
          warnings: [],
          errors: [
            {
              code: 'bed_capacity_exceeded', severity: 'error' as const, detail: '', field: 'area_usage_sqm',
              params: { requested_area: 4, used_area: 8.5, bed_area: 10 },
            },
            {
              code: 'min_value', severity: 'error' as const, detail: '', field: 'area_usage_sqm',
              params: { limit: '0.01' },
            },
          ],
        }],
      } satisfies PlantingPlanImportPreviewResponse,
    } as never);

    const dialog = <PlantingPlanImportDialog open projectId={5} season={null} onClose={vi.fn()} onImported={vi.fn()} />;
    const { container } = render(
      system === 'metric' ? dialog : <UsCustomaryProject>{dialog}</UsCustomaryProject>,
    );
    await uploadTemplateAndOpenPreview(user, container, 'de');
    await user.click(await screen.findByRole('button', { name: '1 Fehler anzeigen' }));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('alert')).toHaveTextContent('Fläche muss mindestens 0,01 m² betragen.');
  });

  it('names open rows next to faulty ones in the partial import notice (#2939)', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const item = (index: number, assignmentOpen: boolean, code: string) => ({
      index,
      status: 'error' as const,
      assignment_open: assignmentOpen,
      source_sheet: null,
      source_row: index + 2,
      season: '2027',
      season_key: '2027-01-01..2027-12-31',
      crop_id: null,
      crop: 'Tomate',
      variety: null,
      bed_id: null,
      bed: 'Beet 1',
      cultivation_type: null,
      area_usage_sqm: null,
      planting_date: null,
      is_history: false,
      errors: [{ code, severity: 'error' as const, detail: code }],
      warnings: [],
    });
    vi.mocked(plantingPlanImportAPI.preview).mockResolvedValueOnce({
      data: {
        project: { id: 5, name: 'Pilotbetrieb' },
        active_season: null,
        can_apply: true,
        summary: {
          total: 4,
          create: 1,
          duplicate: 0,
          skipped: 0,
          error: 3,
          open_assignment_rows: 2,
          warning_rows: 0,
          history_rows: 0,
          missing_seasons: 0,
        },
        seasons: [],
        missing_seasons: [],
        unresolved_references: { crops: [], beds: [] },
        items: [item(0, true, 'unknown_bed'), item(1, true, 'unknown_crop'), item(2, false, 'invalid_date')],
      } satisfies PlantingPlanImportPreviewResponse,
    } as never);

    const { container } = render(
      <PlantingPlanImportDialog open projectId={5} season={null} onClose={vi.fn()} onImported={vi.fn()} />,
    );
    await uploadTemplateAndOpenPreview(user, container, 'de');

    expect(screen.getByRole('alert')).toHaveTextContent(
      '1 gültige Zeile kann importiert werden; 1 fehlerhafte Zeile wird übersprungen. '
      + '2 Zeilen mit offener Zuordnung werden ohne Zuordnung ebenfalls übersprungen.',
    );
  });

  it('shows a localized notice when a bed has no area configured for the full-bed default (#3319)', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    vi.mocked(plantingPlanImportAPI.preview).mockResolvedValueOnce({
      data: {
        project: { id: 5, name: 'Pilotbetrieb' },
        active_season: null,
        can_apply: true,
        summary: {
          total: 1, create: 1, duplicate: 0, skipped: 0, error: 0, open_assignment_rows: 0,
          warning_rows: 1, history_rows: 0, missing_seasons: 0,
        },
        seasons: [],
        missing_seasons: [],
        unresolved_references: { crops: [], beds: [] },
        items: [{
          assignment_open: false, source_sheet: null, source_row: 2, index: 0, status: 'create' as const,
          season: '2027', season_key: '2027-01-01..2027-12-31', crop_id: 1, crop: 'Tomate', variety: null,
          bed_id: 2, bed: 'Beet ohne Maße', cultivation_type: 'pre_cultivation',
          area_usage_sqm: null, planting_date: '2027-05-01', is_history: false,
          errors: [],
          warnings: [{
            code: 'bed_area_unknown', severity: 'warning' as const,
            detail: 'The selected bed has no area configured; the plan will be imported without an area.',
            field: 'area_usage_sqm',
          }],
        }],
      } satisfies PlantingPlanImportPreviewResponse,
    } as never);

    const { container } = render(
      <PlantingPlanImportDialog open projectId={5} season={null} onClose={vi.fn()} onImported={vi.fn()} />,
    );
    await uploadTemplateAndOpenPreview(user, container, 'de');

    expect(screen.getByRole('button', { name: '1 Hinweis anzeigen' })).toBeInTheDocument();
    expect(screen.getByText('Für das Beet ist keine Fläche hinterlegt; der Anbauplan wird ohne Fläche importiert.'))
      .toBeInTheDocument();
  });
});
