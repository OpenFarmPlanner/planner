import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { growingAreaImportAPI, growingAreaRemovalAPI, plantingPlanImportAPI } from '../api/api';
import {
  GrowingAreaImportDialog,
  MAX_GROWING_AREA_IMPORT_COUNT,
} from '../components/hierarchy/GrowingAreaImportDialog';
import {
  AreaRemovalDialog,
  MAX_AREA_REMOVAL_TARGETS,
} from '../components/hierarchy/geometryChange/AreaRemovalDialog';
import { PublicCropBatchActions } from '../crop-library/components/PublicCropBatchSelection';
import { MAX_BATCH_ENTRIES } from '../crop-library/batchImport';
import {
  CropBulkSelectionActions,
  MAX_BULK_DELETE_CROPS,
  MAX_BULK_LIBRARY_UPDATE_CROPS,
} from '../crops/CropBulkSelectionControls';
import i18n, { loadLanguages } from '../i18n/config';
import { GraphicalSelectionBar } from '../pages/GraphicalSelectionBar';
import {
  MAX_PLANTING_PLAN_IMPORT_COUNT,
  PlantingPlanImportDialog,
} from '../planting-plans/PlantingPlanImportDialog';

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    growingAreaImportAPI: {
      preview: vi.fn(),
      apply: vi.fn(),
    },
    plantingPlanImportAPI: {
      preview: vi.fn(),
      apply: vi.fn(),
    },
    growingAreaRemovalAPI: {
      preview: vi.fn(),
      confirm: vi.fn(),
      confirmGroup: vi.fn(),
      dependencies: vi.fn(),
    },
  };
});

function withArrayBuffer(file: File, text: string): File {
  if (!file.arrayBuffer) {
    Object.defineProperty(file, 'arrayBuffer', {
      value: () => Promise.resolve(new TextEncoder().encode(text).buffer),
    });
  }
  return file;
}

describe('clear limit messages and up-front guards (#2595)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await loadLanguages(['en']);
    await i18n.changeLanguage('en');
  });

  it('rejects growing-area imports over 5,000 areas up front without calling preview API', async () => {
    const user = userEvent.setup();
    const previewMock = vi.mocked(growingAreaImportAPI.preview);

    const { baseElement } = render(
      <GrowingAreaImportDialog
        open
        projectId={5}
        projectName="Pilot Farm"
        season={{ id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' }}
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    const areas = [
      { type: 'location', name: 'Loc' },
      { type: 'field', location: 'Loc', name: 'Field' },
      ...Array.from({ length: MAX_GROWING_AREA_IMPORT_COUNT - 1 }, (_, i) => ({
        type: 'bed',
        location: 'Loc',
        field: 'Field',
        name: `Bed ${i + 1}`,
      })),
    ];
    const json = JSON.stringify({
      format: 'openfarmplanner.growing_areas',
      schema_version: 1,
      areas,
    });
    const file = withArrayBuffer(new File([json], 'areas.json', { type: 'application/json' }), json);
    const input = baseElement.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, file);

    await waitFor(() => {
      expect(screen.getByText(/5,000/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Split the file by location/i)).toBeInTheDocument();
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('rejects planting-plan imports over 5,000 plans up front without calling preview API', async () => {
    const user = userEvent.setup();
    const previewMock = vi.mocked(plantingPlanImportAPI.preview);

    const { baseElement } = render(
      <PlantingPlanImportDialog
        open
        projectId={5}
        projectName="Pilot Farm"
        season={{ id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' }}
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    const plans = Array.from({ length: MAX_PLANTING_PLAN_IMPORT_COUNT + 1 }, (_, i) => ({
      season: '2026',
      crop: 'Carrot',
      bed: `Loc / Field / Bed ${i + 1}`,
      cultivation_type: 'direct_seeding',
      planting_date: '2026-04-01',
    }));
    const json = JSON.stringify({
      format: 'openfarmplanner.planting_plans',
      schema_version: 1,
      plans,
    });
    const file = withArrayBuffer(new File([json], 'plans.json', { type: 'application/json' }), json);
    const input = baseElement.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, file);

    await waitFor(() => {
      expect(screen.getByText(/5,000/)).toBeInTheDocument();
    });
    expect(screen.getByText(/Split the file by year/i)).toBeInTheDocument();
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('blocks AreaRemovalDialog over 50 targets with an explicit message and no API call', async () => {
    const previewMock = vi.mocked(growingAreaRemovalAPI.preview);

    render(
      <AreaRemovalDialog
        request={{
          kind: 'bed',
          targets: Array.from({ length: MAX_AREA_REMOVAL_TARGETS + 1 }, (_, i) => ({
            id: i + 1,
            name: `Bed ${i + 1}`,
          })),
          season: 9,
        }}
        onDone={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/at most 50 growing areas/i)).toBeInTheDocument();
    });
    expect(previewMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /check again/i })).not.toBeInTheDocument();
  });

  it('disables Remove in GraphicalSelectionBar with a tooltip when removeDisabledReason is set', async () => {
    const user = userEvent.setup();
    render(
      <GraphicalSelectionBar
        count={51}
        texts="graphical.areaSelection"
        testId="selection-bar"
        onRemove={vi.fn()}
        removeDisabledReason="You can remove up to 50 areas of one kind at a time."
        onClear={vi.fn()}
      />,
    );

    const removeButton = screen.getByRole('button', { name: /remove/i });
    expect(removeButton).toBeDisabled();
    await user.hover(removeButton.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/50 areas/i);
  });

  it('disables bulk library update (> 500) and bulk delete (> 5,000) in CropBulkSelectionActions with limit tooltips', async () => {
    const user = userEvent.setup();
    const overUpdateIds = new Set(Array.from({ length: MAX_BULK_LIBRARY_UPDATE_CROPS + 1 }, (_, i) => i + 1));

    const { rerender } = render(
      <CropBulkSelectionActions
        visibleIds={[1, 2]}
        selection={{
          selected: overUpdateIds,
          controlsId: 'crop-bulk-controls',
          eligibleVisibleIds: ids => ids,
          eligibleLibraryUpdateCount: MAX_BULK_LIBRARY_UPDATE_CROPS + 1,
          colorResetSelection: [],
          setSelected: vi.fn(),
          cancel: vi.fn(),
          openSelected: vi.fn(),
          openLibraryUpdate: vi.fn(),
        } as never}
      />,
    );

    const updateButton = screen.getByTestId('crop-bulk-library-update-action');
    expect(updateButton).toBeDisabled();
    await user.hover(updateButton.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/500/);

    const overDeleteIds = new Set(Array.from({ length: MAX_BULK_DELETE_CROPS + 1 }, (_, i) => i + 1));
    rerender(
      <CropBulkSelectionActions
        visibleIds={[1, 2]}
        selection={{
          selected: overDeleteIds,
          controlsId: 'crop-bulk-controls',
          eligibleVisibleIds: ids => ids,
          eligibleLibraryUpdateCount: 0,
          colorResetSelection: [],
          setSelected: vi.fn(),
          cancel: vi.fn(),
          openSelected: vi.fn(),
          openLibraryUpdate: vi.fn(),
        } as never}
      />,
    );

    const deleteButton = screen.getByRole('button', { name: /^delete$/i });
    expect(deleteButton).toBeDisabled();
    await user.hover(deleteButton.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/5,000/);
  });

  it('disables batch library import (> 2,000) in PublicCropBatchActions with a limit tooltip', async () => {
    const user = userEvent.setup();
    const selected = new Map(
      Array.from({ length: MAX_BATCH_ENTRIES + 1 }, (_, i) => [i + 1, { id: i + 1 }]),
    );

    render(
      <PublicCropBatchActions
        batch={{
          controlsId: 'batch-controls',
          visibleParents: [],
          selectedVisible: 0,
          selection: { selected },
          toggleVisible: vi.fn(),
          cancel: vi.fn(),
          openPreview: vi.fn(),
        } as never}
      />,
    );

    const importButton = screen.getByRole('button', { name: /import/i });
    expect(importButton).toBeDisabled();
    await user.hover(importButton.parentElement!);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(/2,000/);
    expect(tooltip).toHaveTextContent(/500/);
  });
});
