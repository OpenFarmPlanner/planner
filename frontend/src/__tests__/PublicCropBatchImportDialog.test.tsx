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
      2, 'update', { unpinFields: [], pinFields: [], baseVersion: 5 },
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
      2, 'update', { unpinFields: [], pinFields: ['growth_duration_days'], baseVersion: 5 },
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
});
