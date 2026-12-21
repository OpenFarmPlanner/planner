import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicCropBatchImportDialog } from '../crop-library/components/PublicCropBatchImportDialog';
import type { CropPublicUpdate, PublicCrop } from '../api/types';
import translations from '@/test-utils/translations';

const apiMocks = vi.hoisted(() => ({
  listAll: vi.fn(),
  importPreview: vi.fn(),
  importBatch: vi.fn(),
  importToProject: vi.fn(),
  publicUpdate: vi.fn(),
  publicSyncPreview: vi.fn(),
  rejectPublicUpdate: vi.fn(),
  snackbar: vi.fn(),
}));

vi.mock('../utils/globalSnackbar', () => ({ showGlobalSnackbar: apiMocks.snackbar }));
vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, publicUpdate: apiMocks.publicUpdate, publicSyncPreview: apiMocks.publicSyncPreview, rejectPublicUpdate: apiMocks.rejectPublicUpdate },
    publicCropAPI: {
      ...actual.publicCropAPI,
      listAll: apiMocks.listAll,
      importPreview: apiMocks.importPreview,
      importBatch: apiMocks.importBatch,
      importToProject: apiMocks.importToProject,
    },
  };
});

const text = translations.crops.library;
const status = (crop_id: number, is_up_to_date: boolean) => ({
  crop_id, crop_name: `Project ${crop_id}`, is_modified_from_source: false, is_up_to_date,
});
const parent = { id: 1, name: 'Tomato', crop_species: 1, version: 2, project_import_status: status(11, true) } as PublicCrop;
const behind = { id: 2, name: 'Tomato', variety: 'Roma', crop_species: 1, version: 5, project_import_status: status(12, false) } as PublicCrop;
const current = { id: 3, name: 'Tomato', variety: 'Cherry', crop_species: 1, version: 2, project_import_status: status(13, true) } as PublicCrop;
const missing = { id: 4, name: 'Tomato', variety: 'Beef', crop_species: 1, version: 1 } as PublicCrop;
const diff: CropPublicUpdate = {
  available: true, public_crop_id: 2, public_crop_name: 'Tomato (Roma)', public_version: 5, local_version: 2,
  has_local_changes: false, changes: [{ field: 'growth_duration_days', local_value: 70, public_value: 80 }],
};

const setup = (entries: PublicCrop[] = [parent, behind, current, missing]) => {
  apiMocks.listAll.mockResolvedValue({ results: entries });
  return render(<MemoryRouter><PublicCropBatchImportDialog open projectId={42} initialParents={[parent]}
    onClose={vi.fn()} onComplete={vi.fn()} onRequestStarted={vi.fn()} /></MemoryRouter>);
};
const rowOf = (name: string) => {
  const rows = screen.getAllByRole('listitem');
  return (rows.find(row => row.querySelector('p')?.textContent === name)
    ?? rows.find(row => row.querySelector('p')?.textContent?.includes(name))) as HTMLElement;
};
const actionName = (name: string) => text.batchImport.actionNamed.replace('{{name}}', name);
const updateButton = (name: string) => screen.queryByRole('button', { name: text.batchImport.updateNamed.replace('{{name}}', name) });

describe('PublicCropBatchImportDialog update action', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.setItem('activeProjectId', '42');
    apiMocks.importPreview.mockResolvedValue({ data: { candidates: [] } });
    apiMocks.publicUpdate.mockResolvedValue({ data: diff });
    apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
  });

  it('offers the action only on the linked entry with a newer library version', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    expect(screen.getAllByRole('button', { name: / aktualisieren$/ })).toHaveLength(1);
    expect(updateButton('Tomato (Roma)')).toBeInTheDocument();
    expect(within(rowOf('Tomato (Cherry)')).queryByRole('button', { name: /aktualisieren/ })).toBeNull();
    expect(within(rowOf('Tomato (Beef)')).queryByRole('button', { name: /aktualisieren/ })).toBeNull();
    expect(apiMocks.publicUpdate).not.toHaveBeenCalled();
  });

  it('keeps the selection and project values when the comparison is cancelled', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    const importButton = screen.getByRole('button', { name: text.batchImport.import });
    await userEvent.click(updateButton('Tomato (Roma)')!);
    await screen.findByText(text.publicUpdate.dialogTitle);
    expect(apiMocks.publicUpdate).toHaveBeenCalledWith(12);

    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByText(text.publicUpdate.dialogTitle)).toBeNull());
    expect(apiMocks.importToProject).not.toHaveBeenCalled();
    expect(apiMocks.listAll).toHaveBeenCalledTimes(1);
    expect(importButton).toBeEnabled();
    expect(updateButton('Tomato (Roma)')).toHaveFocus();
  });

  it('updates only that row, refreshes the statuses in place and keeps the rest of the preview', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    apiMocks.listAll.mockResolvedValue({
      results: [parent, { ...behind, project_import_status: status(12, true) }, current, missing],
    });
    await userEvent.click(updateButton('Tomato (Roma)')!);
    await userEvent.click(await screen.findByRole('button', { name: text.publicUpdate.apply }));

    await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
      2, 'update', { unpinFields: [], pinFields: [], baseVersion: 5, targetCropId: 12 },
    ));
    await waitFor(() => expect(screen.queryByText(text.batchImport.rowStatus.linkedUpdate)).toBeNull());
    expect(apiMocks.listAll).toHaveBeenCalledTimes(2);
    expect(within(rowOf('Tomato (Roma)')).getByText(text.batchImport.rowStatus.alreadyLinked)).toBeInTheDocument();
    expect(updateButton('Tomato (Roma)')).toBeNull();
    expect(screen.getByRole('checkbox', { name: text.batchImport.includeVarieties })).toBeChecked();
    expect(rowOf('Tomato (Beef)')).toBeInTheDocument();
    await waitFor(() => expect(rowOf('Tomato (Roma)')).toHaveFocus());
  });

  it('keeps the other rows\' choices and returns focus to the row after keeping a value local', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    await choose('Tomato (Beef)', text.batchImport.skip);
    apiMocks.publicUpdate.mockResolvedValue({ data: {
      ...diff, changes: [{ ...diff.changes![0], pinnable: true, locally_changed: true }],
    } });
    apiMocks.listAll.mockResolvedValue({
      results: [parent, { ...behind, project_import_status: status(12, true) }, current, missing],
    });
    await userEvent.click(updateButton('Tomato (Roma)')!);
    await userEvent.click(await screen.findByRole('radio', { name: translations.crops.library.sync.chooseLocal }));
    await userEvent.click(screen.getByRole('button', { name: text.publicUpdate.apply }));

    await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
      2, 'update', { unpinFields: [], pinFields: ['growth_duration_days'], baseVersion: 5, targetCropId: 12 },
    ));
    await waitFor(() => expect(rowOf('Tomato (Roma)')).toHaveFocus());
    expect(actionBox('Tomato (Beef)')).toHaveTextContent(text.batchImport.skip);
  });

  it('disables the row actions until the refreshed statuses arrive', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    let resolveRefresh: (value: unknown) => void = () => undefined;
    apiMocks.listAll.mockReturnValue(new Promise((resolve) => { resolveRefresh = resolve; }));
    await userEvent.click(updateButton('Tomato (Roma)')!);
    await userEvent.click(await screen.findByRole('button', { name: text.publicUpdate.apply }));
    await waitFor(() => expect(apiMocks.listAll).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(text.publicUpdate.dialogTitle)).toBeNull());

    const action = within(rowOf('Tomato (Beef)')).getByRole('combobox', { name: actionName('Tomato (Beef)') });
    await waitFor(() => expect(action).toHaveAttribute('aria-disabled', 'true'));
    expect(updateButton('Tomato (Roma)')).toBeDisabled();

    resolveRefresh({ results: [parent, { ...behind, project_import_status: status(12, true) }, current, missing] });
    await waitFor(() => expect(within(rowOf('Tomato (Beef)'))
      .getByRole('combobox', { name: actionName('Tomato (Beef)') })).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('works while Importieren is disabled and is operable with the keyboard', async () => {
    setup([parent, behind, current]);
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    expect(screen.getByRole('button', { name: text.batchImport.import })).toBeDisabled();

    updateButton('Tomato (Roma)')!.focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByText(text.publicUpdate.dialogTitle);
    expect(apiMocks.publicUpdate).toHaveBeenCalledWith(12);
  });

  it('closes the open comparison and shows the error when the project changes before applying', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    await userEvent.click(updateButton('Tomato (Roma)')!);
    const apply = await screen.findByRole('button', { name: text.publicUpdate.apply });
    window.localStorage.setItem('activeProjectId', '99');

    await userEvent.click(apply);

    await waitFor(() => expect(screen.queryByText(text.publicUpdate.dialogTitle)).toBeNull());
    expect(apiMocks.importToProject).not.toHaveBeenCalled();
    expect(screen.getByText(text.importProjectChanged)).toBeVisible();
  });

  it('refuses to open the update when the active project changed', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    window.localStorage.setItem('activeProjectId', '99');
    await userEvent.click(updateButton('Tomato (Roma)')!);
    expect(apiMocks.publicUpdate).not.toHaveBeenCalled();
    expect(await screen.findByText(text.importProjectChanged)).toBeInTheDocument();
  });
});

const newParent = { id: 10, name: 'Strawberry', crop_species: 10, version: 1 } as PublicCrop;
const newVariety = { id: 11, name: 'Strawberry', variety: 'Elsanta with a very long variety name that must wrap on narrow screens', crop_species: 10, version: 1 } as PublicCrop;
const cucumber = { id: 12, name: 'Cucumber', crop_species: 12, version: 1 } as PublicCrop;
const matchedParent = { id: 20, name: 'Chard', crop_species: 20, version: 3 } as PublicCrop;
const reviewParent = { id: 21, name: 'Kale', crop_species: 21, version: 1 } as PublicCrop;
const candidate = { id: 200, name: 'Chard', variety: '', source_public_crop: null, species_match: true };
const syncPreview = (publicId: number, changes: object[]) => ({
  data: { public_crop_id: publicId, public_version: publicId === 20 ? 3 : 1, crop_updated_at: '2026-12-01T10:00:00+00:00',
    requires_moderation: false, changes },
});

const setupNew = (entries: PublicCrop[], parents: PublicCrop[]) => {
  apiMocks.listAll.mockResolvedValue({ results: entries });
  return render(<MemoryRouter><PublicCropBatchImportDialog open projectId={42} initialParents={parents}
    onClose={vi.fn()} onComplete={vi.fn()} onRequestStarted={vi.fn()} /></MemoryRouter>);
};
const actionBox = (name: string) => {
  const row = rowOf(name);
  return within(row).getByRole('combobox', { name: actionName(row.querySelector('p')!.textContent!) });
};
const choose = async (name: string, label: string) => {
  await userEvent.click(actionBox(name));
  await userEvent.click(await screen.findByRole('option', { name: label }));
};
const counts = () => screen.getAllByRole('status').map(node => node.textContent).join(' ');

describe('PublicCropBatchImportDialog row actions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.setItem('activeProjectId', '42');
    apiMocks.importPreview.mockImplementation(async (id: number) => ({
      data: { candidates: id === 20 || id === 21 ? [candidate] : [] },
    }));
    apiMocks.publicSyncPreview.mockImplementation(async (_target: number, publicId: number) => publicId === 20
      ? syncPreview(20, [
        { field: 'growth_duration_days', local_value: 95, public_value: 78, pushable: true, pinnable: true },
        { field: 'notes', local_value: 'Private', public_value: 'Shared', pushable: false, pinnable: true },
        { field: 'harvest_duration_days', local_value: null, public_value: 20, pushable: false },
      ])
      : syncPreview(21, [{ field: 'name', local_value: 'Local', public_value: 'Kale', pushable: false }]));
    apiMocks.importBatch.mockResolvedValue({ data: { groups: [] } });
  });

  it('shows a selection instead of Prüfen for entries without a possible match', async () => {
    setupNew([newParent, newVariety, cucumber], [newParent, cucumber]);
    await screen.findByText(/Bereit \(3\)/);
    expect(screen.queryByRole('button', { name: /prüfen/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Werte/ })).toBeNull();
    for (const name of ['Strawberry', 'Cucumber']) {
      expect(actionBox(name)).toHaveTextContent(text.batchImport.link);
    }
    await userEvent.click(actionBox('Cucumber'));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(
      ['Importieren und verknüpfen', 'Einmalig importieren', 'Überspringen']);
  });

  it('updates the counts at once and blocks and frees the varieties of a skipped parent', async () => {
    setupNew([newParent, newVariety], [newParent]);
    await screen.findByText(/Bereit \(2\)/);
    await choose('Strawberry', text.batchImport.skip);
    expect(counts()).toContain('Bereit (0)');
    expect(counts()).toContain('Übersprungen (2)');
    const varietyRow = rowOf('Elsanta');
    expect(within(varietyRow).getByText(text.batchImport.parentSkipped)).toBeInTheDocument();
    expect(within(varietyRow).queryByRole('combobox')).toBeNull();
    await choose('Strawberry', text.batchImport.copy);
    expect(counts()).toContain('Bereit (2)');
    expect(within(rowOf('Elsanta')).getByRole('combobox')).toBeInTheDocument();
  });

  it('is operable with the keyboard', async () => {
    setupNew([cucumber], [cucumber]);
    await screen.findByText(/Bereit \(1\)/);
    actionBox('Cucumber').focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(actionBox('Cucumber')).toHaveTextContent(text.batchImport.copy));
  });

  it('imports one linked entry, one one-time entry and a skipped variety and counts them', async () => {
    setupNew([newParent, newVariety, cucumber], [newParent, cucumber]);
    await screen.findByText(/Bereit \(3\)/);
    await choose('Cucumber', text.batchImport.copy);
    await choose('Elsanta', text.batchImport.skip);
    apiMocks.importBatch.mockResolvedValue({ data: { groups: [
      { parent_id: 10, entries: [{ public_crop_id: 10, operation: 'created' }] },
      { parent_id: 12, entries: [{ public_crop_id: 12, operation: 'copied' }] },
    ] } });
    await userEvent.click(screen.getByRole('button', { name: text.batchImport.import }));
    await screen.findByText('Importiert (2)');
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([
      { parent_id: 10, decisions: [{ public_crop_id: 10, base_version: 1, link_to_library: true }] },
      { parent_id: 12, decisions: [{ public_crop_id: 12, base_version: 1, link_to_library: false }] },
    ]);
    expect(screen.getByText('Übersprungen (1)')).toBeInTheDocument();
  });

  it('names an entry on a merged or replaced crop species instead of offering a retry (#2762)', async () => {
    setupNew([newParent, newVariety, cucumber], [newParent, cucumber]);
    await screen.findByText(/Bereit \(3\)/);
    apiMocks.importBatch.mockResolvedValue({ data: { groups: [
      { parent_id: 10, entries: [{ public_crop_id: 10, operation: 'created' }] },
      { parent_id: 12, error_code: 'crop_species_retired' },
    ] } });
    await userEvent.click(screen.getByRole('button', { name: text.batchImport.import }));

    expect(await screen.findByText(text.importSpeciesRetired.replace('{{name}}', 'Cucumber'))).toBeInTheDocument();
    expect(screen.getByText(text.batchImport.failedCount.replace('{{count}}', '1'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: text.batchImport.retryFailed })).toBeNull();
  });

  it('offers all three actions as batch default and keeps individual choices and rows in review', async () => {
    setupNew([newParent, cucumber, matchedParent, reviewParent], [newParent, cucumber, matchedParent, reviewParent]);
    await screen.findByText(/Bereit \(3\)/);
    await choose('Cucumber', text.batchImport.skip);
    const batchDefault = screen.getByRole('combobox', { name: text.batchImport.batchDefault });
    await userEvent.click(batchDefault);
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(
      ['Importieren und verknüpfen', 'Einmalig importieren', 'Überspringen']);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(actionBox('Strawberry')).toHaveTextContent(text.batchImport.copy);
    expect(actionBox('Cucumber')).toHaveTextContent(text.batchImport.skip);
    expect(within(rowOf('Chard')).getByText(/Einmalig importieren/)).toBeInTheDocument();
    expect(rowOf('Kale')).toHaveTextContent(text.batchImport.rowStatus.needsReview);
    expect(counts()).toContain('Prüfung nötig (1)');
  });

  it('names the value result of a matched entry and follows the batch default', async () => {
    setupNew([matchedParent], [matchedParent]);
    await screen.findByText(/Bereit \(1\)/);
    const row = rowOf('Chard');
    expect(row).toHaveTextContent('Importieren und verknüpfen · 1 leeres Feld wird ergänzt, 2 eigene Werte bleiben');
    expect(row).not.toHaveTextContent(/Unterschiede/);
    expect(within(row).queryByRole('combobox')).toBeNull();
    await userEvent.click(screen.getByRole('combobox', { name: text.batchImport.batchDefault }));
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(row).toHaveTextContent('Einmalig importieren · 1 leeres Feld wird ergänzt, 2 eigene Werte bleiben');
  });

  it('opens the comparison only on click with the applying action and returns the choice', async () => {
    setupNew([matchedParent, reviewParent], [matchedParent, reviewParent]);
    await screen.findByText(/Bereit \(1\)/);
    expect(within(rowOf('Kale')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Kale') })).toHaveTextContent('Prüfen');
    expect(within(rowOf('Kale')).getByText(/Unterschiede \(1\)/)).toBeInTheDocument();
    expect(screen.queryByText(text.importDecision.title)).toBeNull();
    await userEvent.click(screen.getByRole('combobox', { name: text.batchImport.batchDefault }));
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    const open = within(rowOf('Chard')).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Chard') });
    expect(open).toHaveTextContent('Werte auswählen');
    await userEvent.click(open);
    const dialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(within(dialog).getByRole('radio', { name: text.batchImport.copy })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: text.batchImport.link })).not.toBeChecked();
    expect(within(dialog).queryByRole('button', { name: 'Weiter' })).toBeNull();

    await userEvent.click(within(dialog).getByRole('radio', { name: text.batchImport.link }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    expect(within(rowOf('Chard')).getByText(/Einmalig importieren/)).toBeInTheDocument();

    await userEvent.click(within(rowOf('Chard')).getByRole('button', { name: /Werte für Chard auswählen/ }));
    const second = await screen.findByRole('dialog', { name: text.importDecision.title });
    await userEvent.click(within(second).getByRole('radio', { name: text.batchImport.link }));
    await userEvent.click(await within(second).findByRole('button', { name: text.batchImport.applySelection }));
    await waitFor(() => expect(within(rowOf('Chard')).getByText(/Importieren und verknüpfen/)).toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: text.importDecision.title })).toBeNull();
    expect(apiMocks.importBatch).not.toHaveBeenCalled();
  });

  it('shows the real value result after resolving a needs-review row in copy, link and replace flows (#2725)', async () => {
    const broccoli = { id: 22, name: 'Broccoli', crop_species: 22, version: 2 } as PublicCrop;
    const nameOnlyCandidate = { id: 220, name: 'Broccoli', variety: '', source_public_crop: null, species_match: false };
    apiMocks.importPreview.mockResolvedValue({ data: { candidates: [nameOnlyCandidate] } });
    apiMocks.publicSyncPreview.mockResolvedValue({
      data: {
        public_crop_id: 22, public_version: 2, crop_updated_at: '2026-12-01T10:00:00+00:00',
        requires_moderation: false,
        changes: [
          { field: 'propagation_duration_days', local_value: null, public_value: 28, pushable: false },
          { field: 'yield_per_sqm', local_value: null, public_value: 1.5, pushable: false },
          { field: 'growth_duration_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
          { field: 'harvest_duration_days', local_value: 21, public_value: 30, pushable: false, pinnable: true },
          { field: 'row_spacing_m', local_value: 0.45, public_value: 0.6, pushable: false, pinnable: true },
        ],
      },
    });
    apiMocks.importBatch.mockResolvedValue({
      data: { groups: [{ parent_id: 22, entries: [{ public_crop_id: 22, operation: 'linked' }] }] },
    });

    setupNew([broccoli], [broccoli]);
    await screen.findByText(/Prüfung nötig \(1\)/);
    expect(apiMocks.publicSyncPreview).not.toHaveBeenCalled();

    // Resolve via "Prüfen" -> "Einmalig importieren".
    await userEvent.click(within(rowOf('Broccoli')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Broccoli') }));
    const firstDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    await within(firstDialog).findByTestId('public-crop-sync-row-growth_duration_days');
    await userEvent.click(within(firstDialog).getByRole('radio', { name: text.batchImport.copy }));
    await userEvent.click(within(firstDialog).getByRole('button', { name: text.batchImport.applySelection }));

    await waitFor(() => expect(rowOf('Broccoli')).toHaveTextContent(
      'Einmalig importieren · 2 leere Felder werden ergänzt, 3 eigene Werte bleiben',
    ));
    expect(rowOf('Broccoli')).not.toHaveTextContent(text.batchImport.valueResult.none);

    // Reopen via "Werte auswählen" -> switch to "Importieren und verknüpfen".
    await userEvent.click(within(rowOf('Broccoli')).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Broccoli') }));
    const secondDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(within(secondDialog).getByRole('radio', { name: text.batchImport.copy })).toBeChecked();
    await userEvent.click(within(secondDialog).getByRole('radio', { name: text.batchImport.link }));
    await within(secondDialog).findByTestId('public-crop-sync-row-growth_duration_days');
    await userEvent.click(within(secondDialog).getByRole('button', { name: text.batchImport.applySelection }));

    await waitFor(() => expect(rowOf('Broccoli')).toHaveTextContent(
      'Importieren und verknüpfen · 2 leere Felder werden ergänzt, 3 eigene Werte bleiben',
    ));
    expect(rowOf('Broccoli')).not.toHaveTextContent(text.batchImport.valueResult.none);

    // Choose a library value for one filled field -> adds "1 eigener Wert wird ersetzt".
    await userEvent.click(within(rowOf('Broccoli')).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Broccoli') }));
    const thirdDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    const growthRow = await within(thirdDialog).findByTestId('public-crop-sync-row-growth_duration_days');
    await userEvent.click(growthRow.querySelector<HTMLInputElement>('input[value="library"]')!);
    await userEvent.click(within(thirdDialog).getByRole('button', { name: text.batchImport.applySelection }));

    await waitFor(() => expect(rowOf('Broccoli')).toHaveTextContent(
      'Importieren und verknüpfen · 2 leere Felder werden ergänzt, 2 eigene Werte bleiben, 1 eigener Wert wird ersetzt',
    ));

    // Confirm the submitted batch payload matches the displayed counts (3 pulled = 2 filled + 1 replaced, 2 pinned = 2 kept).
    await userEvent.click(screen.getByRole('button', { name: text.batchImport.import }));
    await screen.findByText('Bestehende Einträge verknüpft (1)');
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([{
      parent_id: 22,
      decisions: [{
        public_crop_id: 22,
        base_version: 2,
        link_to_library: true,
        target_id: 220,
        expected_updated_at: '2026-12-01T10:00:00+00:00',
        pull_fields: ['propagation_duration_days', 'yield_per_sqm', 'growth_duration_days'],
        pin_fields: ['harvest_duration_days', 'row_spacing_m'],
        push_fields: [],
      }],
    }]);
  });

  it('updates the value result when switching targets and shows no differing values only for identical targets (#2725)', async () => {
    const lettuce = { id: 23, name: 'Lettuce', crop_species: 23, version: 1 } as PublicCrop;
    const targetA = { id: 230, name: 'Kopfsalat A', variety: '', source_public_crop: null, species_match: false };
    const targetB = { id: 231, name: 'Kopfsalat B', variety: '', source_public_crop: null, species_match: false };
    const targetIdentical = { id: 232, name: 'Kopfsalat Identisch', variety: '', source_public_crop: null, species_match: false };
    apiMocks.importPreview.mockResolvedValue({ data: { candidates: [targetA, targetB, targetIdentical] } });
    apiMocks.publicSyncPreview.mockImplementation(async (targetId: number) => ({
      data: {
        public_crop_id: 23, public_version: 1, crop_updated_at: '2026-12-01T10:00:00+00:00',
        requires_moderation: false,
        changes: targetId === 230 ? [
          { field: 'propagation_duration_days', local_value: null, public_value: 20, pushable: false },
          { field: 'harvest_duration_days', local_value: null, public_value: 14, pushable: false },
          { field: 'growth_duration_days', local_value: 50, public_value: 60, pushable: false, pinnable: true },
        ] : targetId === 231 ? [
          { field: 'propagation_duration_days', local_value: null, public_value: 20, pushable: false },
        ] : [],
      },
    }));

    setupNew([lettuce], [lettuce]);
    await screen.findByText(/Prüfung nötig \(1\)/);

    const pickTargetAndApply = async (buttonName: string, targetLabel: string, expectField?: string) => {
      await userEvent.click(within(rowOf('Lettuce')).getByRole('button', { name: buttonName }));
      const dialog = await screen.findByRole('dialog', { name: text.importDecision.title });
      await userEvent.click(within(dialog).getByRole('combobox', { name: text.linkExisting.localTarget }));
      await userEvent.click(await screen.findByRole('option', { name: targetLabel }));
      if (expectField) await within(dialog).findByTestId(`public-crop-sync-row-${expectField}`);
      const apply = within(dialog).getByRole('button', { name: text.batchImport.applySelection });
      await waitFor(() => expect(apply).toBeEnabled());
      await userEvent.click(apply);
    };

    const reviewBtn = text.batchImport.reviewNamed.replace('{{name}}', 'Lettuce');
    const selectBtn = text.batchImport.selectValuesNamed.replace('{{name}}', 'Lettuce');

    await pickTargetAndApply(reviewBtn, 'Kopfsalat A', 'growth_duration_days');
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent(
      'Importieren und verknüpfen · 2 leere Felder werden ergänzt, 1 eigener Wert bleibt',
    ));

    await pickTargetAndApply(selectBtn, 'Kopfsalat B', 'propagation_duration_days');
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent(
      'Importieren und verknüpfen · 1 leeres Feld wird ergänzt',
    ));
    expect(rowOf('Lettuce')).not.toHaveTextContent(/eigener Wert/);

    await pickTargetAndApply(selectBtn, 'Kopfsalat Identisch');
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent(
      `Importieren und verknüpfen · ${text.batchImport.valueResult.none}`,
    ));

    await pickTargetAndApply(selectBtn, text.importConflictDialog.importAsNew);
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent('Importieren und verknüpfen'));
    expect(rowOf('Lettuce')).not.toHaveTextContent(text.batchImport.valueResult.none);
  });

  it('offers inline row actions and no Werte auswählen button for identical matched entries (#2782)', async () => {
    const bean = { id: 30, name: 'Ackerbohne', crop_species: 30, version: 2 } as PublicCrop;
    const beanVariety = {
      id: 31, name: 'Ackerbohne', variety: 'New direct 1440 with a very long variety name that must wrap cleanly',
      crop_species: 30, version: 2,
    } as PublicCrop;
    const nameOnlyIdentical = { id: 32, name: 'Erbse', crop_species: 32, version: 1 } as PublicCrop;
    const beanCandidate = { id: 300, name: 'Ackerbohne', variety: '', source_public_crop: null, species_match: true };
    const beanVarietyCandidate = { id: 301, name: 'Ackerbohne', variety: beanVariety.variety, source_public_crop: null, species_match: true };
    const nameOnlyCandidate = { id: 302, name: 'Erbse', variety: '', source_public_crop: null, species_match: false };

    apiMocks.importPreview.mockImplementation(async (id: number) => ({
      data: {
        candidates: id === 30 ? [beanCandidate]
          : id === 31 ? [beanVarietyCandidate]
            : id === 32 ? [nameOnlyCandidate]
              : id === 20 ? [candidate] : [],
      },
    }));
    apiMocks.publicSyncPreview.mockImplementation(async (_target: number, publicId: number) => publicId === 20
      ? syncPreview(20, [
        { field: 'growth_duration_days', local_value: 95, public_value: 78, pushable: true, pinnable: true },
        { field: 'notes', local_value: 'Private', public_value: 'Shared', pushable: false, pinnable: true },
        { field: 'harvest_duration_days', local_value: null, public_value: 20, pushable: false },
      ])
      : {
        data: {
          public_crop_id: publicId,
          public_version: publicId === 32 ? 1 : 2,
          crop_updated_at: '2026-12-01T10:00:00+00:00',
          requires_moderation: false,
          changes: [],
        },
      });

    setupNew([bean, beanVariety, matchedParent, nameOnlyIdentical], [bean, matchedParent, nameOnlyIdentical]);
    await screen.findByText(/Bereit \(3\)/);

    const varietyFullName = `Ackerbohne (${beanVariety.variety})`;
    const beanRow = rowOf('Ackerbohne');
    const varietyRow = rowOf(varietyFullName);

    // Identical matched rows show "Keine abweichenden Werte", inline select with accessible name, and no "Werte auswählen".
    for (const [row, fullName] of [[beanRow, 'Ackerbohne'], [varietyRow, varietyFullName]] as const) {
      expect(within(row).getByText(text.batchImport.valueResult.none)).toBeInTheDocument();
      expect(within(row).queryByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', fullName) })).toBeNull();
      expect(within(row).queryByRole('button', { name: /Werte/ })).toBeNull();
      expect(within(row).queryByRole('button', { name: /prüfen/i })).toBeNull();
      expect(within(row).getByRole('combobox', { name: actionName(fullName) })).toHaveTextContent(text.batchImport.link);
    }

    // Only the three row actions are offered — never "Als neue Kultur importieren".
    await userEvent.click(actionBox(varietyFullName));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
      text.batchImport.link, text.batchImport.copy, text.batchImport.skip,
    ]);
    expect(screen.queryByRole('option', { name: text.importConflictDialog.importAsNew })).toBeNull();
    await userEvent.keyboard('{Escape}');

    // Matched row with differences still has "Werte auswählen"; needs-review row still has "Prüfen" even with 0 diffs.
    expect(within(rowOf('Chard')).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Chard') })).toBeInTheDocument();
    expect(within(rowOf('Erbse')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Erbse') })).toBeInTheDocument();
    expect(within(rowOf('Erbse')).queryByRole('combobox')).toBeNull();

    // Without individual choices, identical matches follow "Standardaktion", including "Überspringen".
    const batchDefault = screen.getByRole('combobox', { name: text.batchImport.batchDefault });
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);
    expect(actionBox(varietyFullName)).toHaveTextContent(text.batchImport.copy);

    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.skip }));
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.skip);
    expect(actionBox(varietyFullName)).toHaveTextContent(text.batchImport.skip);
    expect(within(beanRow).getByText(text.batchImport.valueResult.none)).toBeInTheDocument();

    // Keyboard selection works on the identical matched row.
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.link }));
    actionBox(varietyFullName).focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(actionBox(varietyFullName)).toHaveTextContent(text.batchImport.copy));
  });

  it('keeps an identical match individual choice across batch default, Sorten einbeziehen and Aktualisieren (#2782)', async () => {
    const bean = { id: 30, name: 'Ackerbohne', crop_species: 30, version: 2 } as PublicCrop;
    const beanVariety = { id: 31, name: 'Ackerbohne', variety: 'Hangdown', crop_species: 30, version: 2 } as PublicCrop;
    const beanCandidate = { id: 300, name: 'Ackerbohne', variety: '', source_public_crop: null, species_match: true };

    apiMocks.importPreview.mockImplementation(async (id: number) => ({
      data: { candidates: id === 30 ? [beanCandidate] : [] },
    }));
    apiMocks.publicSyncPreview.mockResolvedValue({
      data: {
        public_crop_id: 30, public_version: 2, crop_updated_at: '2026-12-01T10:00:00+00:00',
        requires_moderation: false, changes: [],
      },
    });
    apiMocks.publicUpdate.mockResolvedValue({ data: diff });
    apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });

    const allEntries = [parent, behind, bean, beanVariety];
    apiMocks.listAll.mockResolvedValue({ results: allEntries });
    render(<MemoryRouter><PublicCropBatchImportDialog open projectId={42} initialParents={[parent, bean]}
      onClose={vi.fn()} onComplete={vi.fn()} onRequestStarted={vi.fn()} /></MemoryRouter>);

    await screen.findByText(/Bereit \(2\)/);
    await choose('Ackerbohne', text.batchImport.copy);

    // Changing Standardaktion leaves the individual choice untouched while unchosen rows follow it.
    await userEvent.click(screen.getByRole('combobox', { name: text.batchImport.batchDefault }));
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.skip }));
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);
    expect(actionBox('Ackerbohne (Hangdown)')).toHaveTextContent(text.batchImport.skip);

    // Toggling "Sorten einbeziehen" off and on keeps the individual choice on Ackerbohne.
    const includeVarieties = screen.getByRole('checkbox', { name: text.batchImport.includeVarieties });
    await userEvent.click(includeVarieties);
    await waitFor(() => expect(screen.queryByText('Ackerbohne (Hangdown)')).toBeNull());
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);
    await userEvent.click(includeVarieties);
    await screen.findByText('Ackerbohne (Hangdown)');
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);

    // Clicking "Aktualisieren" on a sibling row refreshes in place and keeps Ackerbohne's individual choice.
    apiMocks.listAll.mockResolvedValue({
      results: [parent, { ...behind, project_import_status: status(12, true) }, bean, beanVariety],
    });
    await userEvent.click(updateButton('Tomato (Roma)')!);
    await userEvent.click(await screen.findByRole('button', { name: text.publicUpdate.apply }));
    await waitFor(() => expect(screen.queryByText(text.batchImport.rowStatus.linkedUpdate)).toBeNull());
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);
  });

  it('links an identical matched culture without changing values and blocks varieties when skipped (#2782)', async () => {
    const bean = { id: 30, name: 'Ackerbohne', crop_species: 30, version: 2 } as PublicCrop;
    const beanVariety = { id: 31, name: 'Ackerbohne', variety: 'Hangdown', crop_species: 30, version: 2 } as PublicCrop;
    const beanCandidate = { id: 300, name: 'Ackerbohne', variety: '', source_public_crop: null, species_match: true };

    apiMocks.importPreview.mockImplementation(async (id: number) => ({
      data: { candidates: id === 30 ? [beanCandidate] : [] },
    }));
    apiMocks.publicSyncPreview.mockResolvedValue({
      data: {
        public_crop_id: 30, public_version: 2, crop_updated_at: '2026-12-01T10:00:00+00:00',
        requires_moderation: false, changes: [],
      },
    });
    apiMocks.importBatch.mockResolvedValue({
      data: {
        groups: [{
          parent_id: 30,
          entries: [
            { public_crop_id: 30, operation: 'linked' },
            { public_crop_id: 31, operation: 'created' },
          ],
        }],
      },
    });

    setupNew([bean, beanVariety], [bean]);
    await screen.findByText(/Bereit \(2\)/);

    // Skipping the identical matched general crop blocks its variety with the existing explanation.
    await choose('Ackerbohne', text.batchImport.skip);
    expect(counts()).toContain('Bereit (0)');
    expect(counts()).toContain('Übersprungen (2)');
    const varietyRow = rowOf('Ackerbohne (Hangdown)');
    expect(within(varietyRow).getByText(text.batchImport.parentSkipped)).toBeInTheDocument();
    expect(within(varietyRow).queryByRole('combobox')).toBeNull();

    // Selecting "Importieren und verknüpfen" frees the variety and links the existing target with no changed fields.
    await choose('Ackerbohne', text.batchImport.link);
    expect(counts()).toContain('Bereit (2)');
    expect(within(rowOf('Ackerbohne (Hangdown)')).getByRole('combobox')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: text.batchImport.import }));
    await screen.findByText('Bestehende Einträge verknüpft (1)');
    expect(screen.getByText('Importiert (1)')).toBeInTheDocument();
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([{
      parent_id: 30,
      decisions: [
        {
          public_crop_id: 30,
          base_version: 2,
          link_to_library: true,
          target_id: 300,
          expected_updated_at: '2026-12-01T10:00:00+00:00',
          pull_fields: [],
          pin_fields: [],
        },
        { public_crop_id: 31, base_version: 2, link_to_library: true },
      ],
    }]);
  });

  it('imports an unlinked exact official-name match and its varieties without review (#2841)', async () => {
    const broccoli = { id: 50, name: 'Brokkoli', crop_species: 50, version: 2 } as PublicCrop;
    const calabrese = { id: 51, name: 'Brokkoli', variety: 'Calabrese', crop_species: 50, version: 2 } as PublicCrop;
    const marathon = { id: 52, name: 'Brokkoli', variety: 'Marathon', crop_species: 50, version: 2 } as PublicCrop;
    const localBroccoli = {
      id: 500, name: 'Brokkoli', variety: '', source_public_crop: null,
      species_match: false, match_type: 'official_name' as const,
    };

    apiMocks.importPreview.mockImplementation(async (id: number) => ({
      data: { candidates: id === 50 ? [localBroccoli] : [] },
    }));
    apiMocks.publicSyncPreview.mockResolvedValue({
      data: {
        public_crop_id: 50, public_version: 2, crop_updated_at: '2026-12-19T10:00:00+00:00',
        requires_moderation: false,
        changes: [
          { field: 'propagation_duration_days', local_value: null, public_value: 28, pushable: false },
          { field: 'growth_duration_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
          { field: 'harvest_duration_days', local_value: 21, public_value: 30, pushable: false, pinnable: true },
        ],
      },
    });
    apiMocks.importBatch.mockResolvedValue({
      data: {
        groups: [{
          parent_id: 50,
          entries: [
            { public_crop_id: 50, operation: 'linked' },
            { public_crop_id: 51, operation: 'created' },
            { public_crop_id: 52, operation: 'created' },
          ],
        }],
      },
    });

    setupNew([broccoli, calabrese, marathon], [broccoli]);
    await screen.findByText(/Bereit \(3\)/);
    expect(counts()).toContain('Prüfung nötig (0)');

    const broccoliRow = rowOf('Brokkoli');
    expect(broccoliRow).toHaveTextContent('Importieren und verknüpfen · 1 leeres Feld wird ergänzt, 2 eigene Werte bleiben');
    expect(within(broccoliRow).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Brokkoli') })).toBeInTheDocument();
    expect(actionBox('Brokkoli (Calabrese)')).toHaveTextContent(text.batchImport.link);
    expect(actionBox('Brokkoli (Marathon)')).toHaveTextContent(text.batchImport.link);

    // Follows Standardaktion (copy / skip / link).
    const batchDefault = screen.getByRole('combobox', { name: text.batchImport.batchDefault });
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(broccoliRow).toHaveTextContent('Einmalig importieren · 1 leeres Feld wird ergänzt, 2 eigene Werte bleiben');
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.link }));

    await userEvent.click(screen.getByRole('button', { name: text.batchImport.import }));
    await screen.findByText('Bestehende Einträge verknüpft (1)');
    expect(screen.getByText('Importiert (2)')).toBeInTheDocument();
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([{
      parent_id: 50,
      decisions: [
        {
          public_crop_id: 50,
          base_version: 2,
          link_to_library: true,
          target_id: 500,
          expected_updated_at: '2026-12-19T10:00:00+00:00',
          pull_fields: ['propagation_duration_days'],
          pin_fields: ['growth_duration_days', 'harvest_duration_days'],
        },
        { public_crop_id: 51, base_version: 2, link_to_library: true },
        { public_crop_id: 52, base_version: 2, link_to_library: true },
      ],
    }]);
  });

  it('explains synonym, ambiguous-name and multiple-match reviews in both row and comparison (#2841)', async () => {
    const tomato = { id: 60, name: 'Tomate', crop_species: 60, version: 1 } as PublicCrop;
    const endive = { id: 61, name: 'Endivie', crop_species: 61, version: 1 } as PublicCrop;
    const pea = { id: 62, name: 'Erbse', crop_species: 62, version: 1 } as PublicCrop;
    apiMocks.importPreview.mockImplementation(async (id: number) => ({
      data: {
        candidates: id === 60
          ? [{ id: 600, name: 'Paradeiser', variety: '', source_public_crop: null, species_match: false, match_type: 'alias' as const }]
          : id === 61
            ? [{ id: 601, name: 'Endivie', variety: '', source_public_crop: null, species_match: false, match_type: 'ambiguous_name' as const }]
            : [
              { id: 602, name: 'Erbse', variety: '', source_public_crop: null, species_match: false, match_type: 'official_name' as const },
              { id: 603, name: 'Pal-Erbse', variety: '', source_public_crop: null, species_match: false, match_type: 'alias' as const },
            ],
      },
    }));
    apiMocks.publicSyncPreview.mockImplementation(async (_target: number, publicId: number) => ({
      data: {
        public_crop_id: publicId, public_version: 1, crop_updated_at: '2026-12-19T10:00:00+00:00',
        requires_moderation: false, changes: [],
      },
    }));

    setupNew([tomato, endive, pea], [tomato, endive, pea]);
    await screen.findByText(/Prüfung nötig \(3\)/);
    expect(screen.getByRole('button', { name: text.batchImport.import })).toBeDisabled();

    // Synonym/regional-name match shows synonym question in row and dialog.
    expect(rowOf('Tomate')).toHaveTextContent(text.batchImport.reviewReason.synonym);
    await userEvent.click(within(rowOf('Tomate')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Tomate') }));
    const synonymDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(synonymDialog).toHaveTextContent(text.batchImport.reviewReason.synonym);
    expect(synonymDialog).not.toHaveTextContent(text.importDecision.existing);
    await userEvent.click(within(synonymDialog).getByRole('button', { name: 'Abbrechen' }));

    // Ambiguous official name does not claim a synonym.
    expect(rowOf('Endivie')).toHaveTextContent(text.batchImport.reviewReason.ambiguousName);
    expect(rowOf('Endivie')).not.toHaveTextContent(text.batchImport.reviewReason.synonym);
    await userEvent.click(within(rowOf('Endivie')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Endivie') }));
    const ambiguousDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(ambiguousDialog).toHaveTextContent(text.batchImport.reviewReason.ambiguousName);
    expect(ambiguousDialog).not.toHaveTextContent(text.batchImport.reviewReason.synonym);
    await userEvent.click(within(ambiguousDialog).getByRole('button', { name: 'Abbrechen' }));

    // Multiple matches show the multi-match question and do not auto-select a target.
    expect(rowOf('Erbse')).toHaveTextContent(text.batchImport.reviewReason.multipleMatches);
    await userEvent.click(within(rowOf('Erbse')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Erbse') }));
    const multiDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(multiDialog).toHaveTextContent(text.batchImport.reviewReason.multipleMatches);
    expect(within(multiDialog).getByRole('combobox', { name: text.linkExisting.localTarget })).not.toHaveTextContent(/Erbse|Pal-Erbse/);
    await userEvent.click(within(multiDialog).getByRole('button', { name: 'Abbrechen' }));
  });

  it('keeps cross-language official-name matches ready and excludes canonical name alignment from replaced counts (#2841)', async () => {
    const broccoli = { id: 70, name: 'Brokkoli', crop_species: 70, version: 2 } as PublicCrop;
    const localEnglish = {
      id: 700, name: 'Broccoli', variety: '', source_public_crop: null,
      species_match: false, match_type: 'official_name' as const,
    };
    apiMocks.importPreview.mockResolvedValue({ data: { candidates: [localEnglish] } });
    apiMocks.publicSyncPreview.mockResolvedValue({
      data: {
        public_crop_id: 70, public_version: 2, crop_updated_at: '2026-12-19T10:00:00+00:00',
        requires_moderation: false,
        changes: [
          { field: 'name', local_value: 'Broccoli', public_value: 'Brokkoli', pushable: false, pinnable: false, pin_blocked_reason: 'identity' },
          { field: 'propagation_duration_days', local_value: null, public_value: 28, pushable: false },
          { field: 'growth_duration_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
        ],
      },
    });
    apiMocks.importBatch.mockResolvedValue({
      data: { groups: [{ parent_id: 70, entries: [{ public_crop_id: 70, operation: 'linked' }] }] },
    });

    setupNew([broccoli], [broccoli]);
    await screen.findByText(/Bereit \(1\)/);
    expect(rowOf('Brokkoli')).toHaveTextContent('Importieren und verknüpfen · 1 leeres Feld wird ergänzt, 1 eigener Wert bleibt');
    expect(rowOf('Brokkoli')).not.toHaveTextContent(/ersetzt/);

    // Round-tripping through "Werte auswählen" (copy -> link) still allows applying cleanly without counting canonical name alignment.
    await userEvent.click(within(rowOf('Brokkoli')).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Brokkoli') }));
    const dialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    await within(dialog).findByTestId('public-crop-sync-row-growth_duration_days');
    await userEvent.click(within(dialog).getByRole('radio', { name: text.batchImport.copy }));
    await userEvent.click(within(dialog).getByRole('radio', { name: text.batchImport.link }));
    await userEvent.click(within(dialog).getByRole('button', { name: text.batchImport.applySelection }));

    await waitFor(() => expect(rowOf('Brokkoli')).toHaveTextContent(
      'Importieren und verknüpfen · 1 leeres Feld wird ergänzt, 1 eigener Wert bleibt',
    ));
    expect(rowOf('Brokkoli')).not.toHaveTextContent(/ersetzt/);

    await userEvent.click(screen.getByRole('button', { name: text.batchImport.import }));
    await screen.findByText('Bestehende Einträge verknüpft (1)');
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([{
      parent_id: 70,
      decisions: [{
        public_crop_id: 70,
        base_version: 2,
        link_to_library: true,
        target_id: 700,
        expected_updated_at: '2026-12-19T10:00:00+00:00',
        pull_fields: ['name', 'propagation_duration_days'],
        pin_fields: ['growth_duration_days'],
        push_fields: [],
      }],
    }]);
  });
});
