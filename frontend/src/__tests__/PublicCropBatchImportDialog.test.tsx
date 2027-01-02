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
  has_local_changes: false, changes: [{ field: 'growth_duration_pre_cultivation_days', local_value: 70, public_value: 80 }],
};

const setup = (entries: PublicCrop[] = [parent, behind, current, missing]) => {
  apiMocks.listAll.mockResolvedValue({ results: entries });
  return render(<MemoryRouter><PublicCropBatchImportDialog open projectId={42} initialParents={[parent]}
    onClose={vi.fn()} onComplete={vi.fn()} onRequestStarted={vi.fn()} /></MemoryRouter>);
};
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-batch-row]')];
const rowOf = (name: string) => (rows().find(row => row.dataset.batchName === name)
  ?? rows().find(row => row.dataset.batchName?.includes(name))) as HTMLElement;
const openVarieties = async () => {
  await waitFor(() => expect(document.querySelector('[aria-expanded]')).not.toBeNull());
  for (const toggle of document.querySelectorAll<HTMLElement>('button[aria-expanded="false"]')) {
    await userEvent.click(toggle);
  }
};
const importButton = () => screen.getByRole('button', { name: /(^| )importieren$/i });
/** The preview is ready once the button names the number of entries. */
const readyEntries = async (count: number) => screen.findByRole('button', {
  name: (count === 1 ? text.batchImport.importEntries_one : text.batchImport.importEntries_other).replace('{{count}}', String(count)),
});
const sectionHeadings = () => screen.getAllByRole('heading', { level: 3 }).map(node => node.textContent);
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
    await openVarieties();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    expect(screen.getAllByRole('button', { name: / aktualisieren$/ })).toHaveLength(1);
    expect(updateButton('Tomato (Roma)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /3 Sorten: Beef, Cherry, Roma/ })).toHaveTextContent('1 Aktualisierung verfügbar');
    expect(within(rowOf('Tomato (Cherry)')).queryByRole('button', { name: /aktualisieren/ })).toBeNull();
    expect(within(rowOf('Tomato (Beef)')).queryByRole('button', { name: /aktualisieren/ })).toBeNull();
    expect(apiMocks.publicUpdate).not.toHaveBeenCalled();
  });

  it('keeps the selection and project values when the comparison is cancelled', async () => {
    setup();
    await openVarieties();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    const button = importButton();
    await userEvent.click(updateButton('Tomato (Roma)')!);
    await screen.findByText(text.publicUpdate.dialogTitle);
    expect(apiMocks.publicUpdate).toHaveBeenCalledWith(12);

    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByText(text.publicUpdate.dialogTitle)).toBeNull());
    expect(apiMocks.importToProject).not.toHaveBeenCalled();
    expect(apiMocks.listAll).toHaveBeenCalledTimes(1);
    expect(button).toBeEnabled();
    expect(updateButton('Tomato (Roma)')).toHaveFocus();
  });

  it('updates only that row, refreshes the statuses in place and keeps the rest of the preview', async () => {
    setup();
    await openVarieties();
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
    expect(screen.getByRole('checkbox', { name: /Sorten einbeziehen/ })).toBeChecked();
    expect(rowOf('Tomato (Beef)')).toBeInTheDocument();
    await waitFor(() => expect(rowOf('Tomato (Roma)')).toHaveFocus());
  });

  it('keeps the other rows\' choices and returns focus to the row after keeping a value local', async () => {
    setup();
    await openVarieties();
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
      2, 'update', { unpinFields: [], pinFields: ['growth_duration_pre_cultivation_days'], baseVersion: 5, targetCropId: 12 },
    ));
    await waitFor(() => expect(rowOf('Tomato (Roma)')).toHaveFocus());
    expect(actionBox('Tomato (Beef)')).toHaveTextContent(text.batchImport.skip);
  });

  it('disables the row actions until the refreshed statuses arrive', async () => {
    setup();
    await openVarieties();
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
    await openVarieties();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    expect(importButton()).toBeDisabled();

    updateButton('Tomato (Roma)')!.focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByText(text.publicUpdate.dialogTitle);
    expect(apiMocks.publicUpdate).toHaveBeenCalledWith(12);
  });

  it('closes the open comparison and shows the error when the project changes before applying', async () => {
    setup();
    await openVarieties();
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
    await openVarieties();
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
  return within(row).getByRole('combobox', { name: actionName(row.dataset.batchName!) });
};
const choose = async (name: string, label: string) => {
  await userEvent.click(actionBox(name));
  await userEvent.click(await screen.findByRole('option', { name: label }));
};

describe('PublicCropBatchImportDialog row actions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.localStorage.setItem('activeProjectId', '42');
    apiMocks.importPreview.mockImplementation(async (id: number) => ({
      data: { candidates: id === 20 || id === 21 ? [candidate] : [] },
    }));
    apiMocks.publicSyncPreview.mockImplementation(async (_target: number, publicId: number) => publicId === 20
      ? syncPreview(20, [
        { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 78, pushable: true, pinnable: true },
        { field: 'notes', local_value: 'Private', public_value: 'Shared', pushable: false, pinnable: true },
        { field: 'harvest_duration_days', local_value: null, public_value: 20, pushable: false },
      ])
      : syncPreview(21, [{ field: 'name', local_value: 'Local', public_value: 'Kale', pushable: false }]));
    apiMocks.importBatch.mockResolvedValue({ data: { groups: [] } });
  });

  it('shows a selection instead of Prüfen for entries without a possible match', async () => {
    setupNew([newParent, newVariety, cucumber], [newParent, cucumber]);
    await readyEntries(3);
    expect(sectionHeadings()).toEqual(['Bereit (2)']);
    expect(screen.queryByRole('button', { name: /prüfen/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Werte/ })).toBeNull();
    for (const name of ['Strawberry', 'Cucumber']) {
      expect(actionBox(name)).toHaveTextContent(text.batchImport.linkShort);
      expect(rowOf(name)).toHaveTextContent(text.batchImport.newInProject);
    }
    await userEvent.click(actionBox('Cucumber'));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(
      ['Verknüpfen', 'Einmalig importieren', 'Überspringen']);
  });

  it('updates the counts at once and blocks and frees the varieties of a skipped parent', async () => {
    setupNew([newParent, newVariety], [newParent]);
    await readyEntries(2);
    const toggle = screen.getByRole('button', { name: /^1 Sorte: Elsanta/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(rowOf('Elsanta')).toBeUndefined();

    await choose('Strawberry', text.batchImport.skip);
    expect(sectionHeadings()).toEqual(['Bereit (0)']);
    expect(importButton()).toBeDisabled();
    expect(toggle).toHaveTextContent('1 Sorte wird ebenfalls übersprungen');
    expect(rowOf('Strawberry')).not.toHaveTextContent(text.batchImport.newInProject);
    await userEvent.click(toggle);
    const varietyRow = rowOf('Elsanta');
    expect(within(varietyRow).getByText(text.batchImport.parentSkipped)).toBeInTheDocument();
    expect(within(varietyRow).queryByRole('combobox')).toBeNull();

    await choose('Strawberry', text.batchImport.copy);
    await readyEntries(2);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(rowOf('Elsanta')).getByRole('combobox')).toBeInTheDocument();
    expect(toggle).not.toHaveTextContent('abweichend');
    await choose('Elsanta', text.batchImport.skip);
    expect(toggle).toHaveTextContent('1 abweichend');
  });

  it('is operable with the keyboard', async () => {
    setupNew([cucumber], [cucumber]);
    await readyEntries(1);
    actionBox('Cucumber').focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(actionBox('Cucumber')).toHaveTextContent(text.batchImport.copy));
  });

  it('imports one linked entry, one one-time entry and a skipped variety and counts them', async () => {
    setupNew([newParent, newVariety, cucumber], [newParent, cucumber]);
    await readyEntries(3);
    await choose('Cucumber', text.batchImport.copy);
    await openVarieties();
    await choose('Elsanta', text.batchImport.skip);
    apiMocks.importBatch.mockResolvedValue({ data: { groups: [
      { parent_id: 10, entries: [{ public_crop_id: 10, operation: 'created' }] },
      { parent_id: 12, entries: [{ public_crop_id: 12, operation: 'copied' }] },
    ] } });
    await userEvent.click(await readyEntries(2));
    await screen.findByText('Importiert (2)');
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([
      { parent_id: 12, decisions: [{ public_crop_id: 12, base_version: 1, link_to_library: false }] },
      { parent_id: 10, decisions: [{ public_crop_id: 10, base_version: 1, link_to_library: true }] },
    ]);
    expect(screen.getByText('Übersprungen (1)')).toBeInTheDocument();
  });

  it('names an entry on a merged or replaced crop species instead of offering a retry (#2762)', async () => {
    setupNew([newParent, newVariety, cucumber], [newParent, cucumber]);
    await readyEntries(3);
    apiMocks.importBatch.mockResolvedValue({ data: { groups: [
      { parent_id: 10, entries: [{ public_crop_id: 10, operation: 'created' }] },
      { parent_id: 12, error_code: 'crop_species_retired' },
    ] } });
    await userEvent.click(importButton());

    expect(await screen.findByText(text.importSpeciesRetired.replace('{{name}}', 'Cucumber'))).toBeInTheDocument();
    expect(screen.getByText(text.batchImport.failedCount.replace('{{count}}', '1'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: text.batchImport.retryFailed })).toBeNull();
  });

  it('offers all three actions as batch default and keeps individual choices and rows in review', async () => {
    setupNew([newParent, cucumber, matchedParent, reviewParent], [newParent, cucumber, matchedParent, reviewParent]);
    await readyEntries(3);
    await choose('Cucumber', text.batchImport.skip);
    const batchDefault = screen.getByRole('combobox', { name: text.batchImport.forAllNamed });
    await userEvent.click(batchDefault);
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(
      ['Verknüpfen', 'Einmalig importieren', 'Überspringen']);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(actionBox('Strawberry')).toHaveTextContent(text.batchImport.copy);
    expect(actionBox('Cucumber')).toHaveTextContent(text.batchImport.skip);
    expect(actionBox('Chard')).toHaveTextContent(text.batchImport.copy);
    expect(rowOf('Kale')).toHaveTextContent(text.batchImport.rowStatus.needsReview);
    expect(sectionHeadings()).toEqual(['Entscheidung nötig (1)', 'Bereit (2)']);
    expect(screen.getByText('Kale wird ohne Entscheidung ausgelassen.')).toBeInTheDocument();
  });

  it('names the value result of a matched entry and follows the batch default', async () => {
    setupNew([matchedParent], [matchedParent]);
    await readyEntries(1);
    const result = 'Ergänzt deine Kultur: 1 Feld neu, 2 eigene Werte bleiben';
    expect(rowOf('Chard')).toHaveTextContent(result);
    expect(rowOf('Chard')).not.toHaveTextContent(/Unterschiede/);
    expect(actionBox('Chard')).toHaveTextContent(text.batchImport.linkShort);
    await userEvent.click(screen.getByRole('combobox', { name: text.batchImport.forAllNamed }));
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(rowOf('Chard')).toHaveTextContent(result);
    expect(actionBox('Chard')).toHaveTextContent(text.batchImport.copy);
  });

  it('chooses values without fixing the action and resets to the preselection (#2922)', async () => {
    setupNew([matchedParent, reviewParent], [matchedParent, reviewParent]);
    await readyEntries(1);
    const chooseForAll = async (label: string) => {
      await userEvent.click(screen.getByRole('combobox', { name: text.batchImport.forAllNamed }));
      await userEvent.click(screen.getByRole('option', { name: label }));
    };
    const link = () => within(rowOf('Chard')).queryByRole('button', { name: /Werte für Chard/ });
    expect(within(rowOf('Kale')).getByText(/Unterschiede \(1\)/)).toBeInTheDocument();
    expect(within(rowOf('Kale')).queryByRole('combobox')).toBeNull();
    await chooseForAll(text.batchImport.copy);
    expect(link()).toHaveTextContent('Werte auswählen');

    // Only the value comparison for the current action: no target, mode or skip.
    await userEvent.click(link()!);
    const dialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    await within(dialog).findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    expect(within(dialog).queryByRole('radio', { name: text.batchImport.copy })).toBeNull();
    expect(within(dialog).queryByRole('radio', { name: text.batchImport.link })).toBeNull();
    expect(within(dialog).queryByRole('combobox')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: text.batchImport.skip })).toBeNull();
    expect(within(dialog).getByText(text.importDecision.copyHelp)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(link()).toHaveFocus());
    expect(link()).toHaveTextContent('Werte auswählen');

    // Confirming the unchanged preselection is already an own selection.
    await userEvent.click(link()!);
    const second = await screen.findByRole('dialog', { name: text.importDecision.title });
    await within(second).findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    await userEvent.click(within(second).getByRole('button', { name: text.batchImport.applySelection }));
    await waitFor(() => expect(link()).toHaveTextContent('Werte ändern'));
    expect(link()).toHaveFocus();
    expect(rowOf('Chard')).toHaveTextContent('Eigene Auswahl: 1 Feld neu, 2 eigene Werte bleiben');

    // It does not fix the action.
    await chooseForAll(text.batchImport.skip);
    expect(actionBox('Chard')).toHaveTextContent(text.batchImport.skip);
    expect(link()).toBeNull();
    expect(rowOf('Chard')).not.toHaveTextContent(/Eigene Auswahl/);
    await chooseForAll(text.batchImport.linkShort);
    expect(rowOf('Chard')).toHaveTextContent('Eigene Auswahl:');

    await userEvent.click(link()!);
    const third = await screen.findByRole('dialog', { name: text.importDecision.title });
    await userEvent.click(within(third).getByRole('button', { name: text.batchImport.resetSelection }));
    await waitFor(() => expect(link()).toHaveTextContent('Werte auswählen'));
    expect(rowOf('Chard')).not.toHaveTextContent(/Eigene Auswahl/);
    expect(apiMocks.importBatch).not.toHaveBeenCalled();
  });

  it('keeps a value selection across action changes and imports exactly the chosen fields (#2922)', async () => {
    setupNew([matchedParent], [matchedParent]);
    await readyEntries(1);
    await userEvent.click(within(rowOf('Chard')).getByRole('button', { name: 'Werte für Chard auswählen' }));
    const dialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    const growth = await within(dialog).findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    await userEvent.click(growth.querySelector<HTMLInputElement>('input[value="library"]')!);
    await userEvent.click(within(dialog).getByRole('button', { name: text.batchImport.applySelection }));
    const result = 'Eigene Auswahl: 1 Feld neu, 1 eigener Wert bleibt, 1 eigener Wert wird ersetzt';
    await waitFor(() => expect(rowOf('Chard')).toHaveTextContent(result));

    for (const action of [text.batchImport.copy, text.batchImport.skip, text.batchImport.linkShort]) {
      await choose('Chard', action);
      expect(screen.queryByRole('dialog', { name: text.importDecision.title })).toBeNull();
    }
    expect(rowOf('Chard')).toHaveTextContent(result);
    apiMocks.importBatch.mockResolvedValue({
      data: { groups: [{ parent_id: 20, entries: [{ public_crop_id: 20, operation: 'linked' }] }] },
    });
    await userEvent.click(importButton());
    await screen.findByText('Bestehende Einträge verknüpft (1)');
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([{
      parent_id: 20,
      decisions: [{
        public_crop_id: 20, base_version: 3, link_to_library: true, target_id: 200,
        expected_updated_at: '2026-12-01T10:00:00+00:00',
        pull_fields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days'], pin_fields: ['notes'], push_fields: [],
      }],
    }]);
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
          { field: 'growth_duration_pre_cultivation_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
          { field: 'harvest_duration_days', local_value: 21, public_value: 30, pushable: false, pinnable: true },
          { field: 'row_spacing_m', local_value: 0.45, public_value: 0.6, pushable: false, pinnable: true },
        ],
      },
    });
    apiMocks.importBatch.mockResolvedValue({
      data: { groups: [{ parent_id: 22, entries: [{ public_crop_id: 22, operation: 'linked' }] }] },
    });

    setupNew([broccoli], [broccoli]);
    await screen.findByRole('heading', { name: 'Entscheidung nötig (1)' });
    expect(apiMocks.publicSyncPreview).not.toHaveBeenCalled();

    // Resolve via "Prüfen" -> "Einmalig importieren".
    await userEvent.click(within(rowOf('Broccoli')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Broccoli') }));
    const firstDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    await within(firstDialog).findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    await userEvent.click(within(firstDialog).getByRole('radio', { name: text.batchImport.copy }));
    await userEvent.click(within(firstDialog).getByRole('button', { name: text.batchImport.applySelection }));

    await waitFor(() => expect(rowOf('Broccoli')).toHaveTextContent(
      'Ergänzt deine Kultur: 2 Felder neu, 3 eigene Werte bleiben',
    ));
    expect(actionBox('Broccoli')).toHaveTextContent(text.batchImport.copy);
    expect(sectionHeadings()).toEqual(['Bereit (1)']);
    const reviewAgain = () => within(rowOf('Broccoli')).getByRole('button', {
      name: text.batchImport.reviewNamed.replace('{{name}}', 'Broccoli'),
    });
    expect(reviewAgain()).toHaveFocus();
    expect(within(rowOf('Broccoli')).queryByRole('button', { name: /Werte/ })).toBeNull();

    // The action chosen there is changed in the row, without a dialog.
    await choose('Broccoli', text.batchImport.linkShort);
    expect(rowOf('Broccoli')).toHaveTextContent('Ergänzt deine Kultur: 2 Felder neu, 3 eigene Werte bleiben');

    // Choose a library value for one filled field -> adds "1 eigener Wert wird ersetzt".
    await userEvent.click(reviewAgain());
    const secondDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(within(secondDialog).getByRole('radio', { name: text.batchImport.link })).toBeChecked();
    const growthRow = await within(secondDialog).findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    await userEvent.click(growthRow.querySelector<HTMLInputElement>('input[value="library"]')!);
    await userEvent.click(within(secondDialog).getByRole('button', { name: text.batchImport.applySelection }));

    await waitFor(() => expect(rowOf('Broccoli')).toHaveTextContent(
      'Ergänzt deine Kultur: 2 Felder neu, 2 eigene Werte bleiben, 1 eigener Wert wird ersetzt',
    ));

    // Confirm the submitted batch payload matches the displayed counts (3 pulled = 2 filled + 1 replaced, 2 pinned = 2 kept).
    await userEvent.click(importButton());
    await screen.findByText('Bestehende Einträge verknüpft (1)');
    expect(apiMocks.importBatch.mock.calls[0][0].groups).toEqual([{
      parent_id: 22,
      decisions: [{
        public_crop_id: 22,
        base_version: 2,
        link_to_library: true,
        target_id: 220,
        expected_updated_at: '2026-12-01T10:00:00+00:00',
        pull_fields: ['propagation_duration_days', 'yield_per_sqm', 'growth_duration_pre_cultivation_days'],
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
          { field: 'growth_duration_pre_cultivation_days', local_value: 50, public_value: 60, pushable: false, pinnable: true },
        ] : targetId === 231 ? [
          { field: 'propagation_duration_days', local_value: null, public_value: 20, pushable: false },
        ] : [],
      },
    }));

    setupNew([lettuce], [lettuce]);
    await screen.findByRole('heading', { name: 'Entscheidung nötig (1)' });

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
    // A row resolved through "Prüfen" keeps that link for later changes.
    const selectBtn = reviewBtn;

    await pickTargetAndApply(reviewBtn, 'Kopfsalat A', 'growth_duration_pre_cultivation_days');
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent(
      'Ergänzt deine Kultur: 2 Felder neu, 1 eigener Wert bleibt',
    ));

    await pickTargetAndApply(selectBtn, 'Kopfsalat B', 'propagation_duration_days');
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent(
      'Ergänzt deine Kultur: 1 Feld neu',
    ));
    expect(rowOf('Lettuce')).not.toHaveTextContent(/eigener Wert/);

    await pickTargetAndApply(selectBtn, 'Kopfsalat Identisch');
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent(
      text.batchImport.valueResult.none,
    ));

    await pickTargetAndApply(selectBtn, text.importConflictDialog.importAsNew);
    await waitFor(() => expect(rowOf('Lettuce')).toHaveTextContent(text.batchImport.newInProject));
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
        { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 78, pushable: true, pinnable: true },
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
    await readyEntries(3);
    expect(sectionHeadings()).toEqual(['Entscheidung nötig (1)', 'Bereit (2)']);
    await openVarieties();

    const varietyFullName = `Ackerbohne (${beanVariety.variety})`;
    const beanRow = rowOf('Ackerbohne');
    const varietyRow = rowOf(varietyFullName);

    // Identical matched rows show "Keine abweichenden Werte", inline select with accessible name, and no "Werte auswählen".
    for (const [row, fullName] of [[beanRow, 'Ackerbohne'], [varietyRow, varietyFullName]] as const) {
      expect(within(row).getByText(text.batchImport.valueResult.none)).toBeInTheDocument();
      expect(within(row).queryByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', fullName) })).toBeNull();
      expect(within(row).queryByRole('button', { name: /Werte/ })).toBeNull();
      expect(within(row).queryByRole('button', { name: /prüfen/i })).toBeNull();
      expect(within(row).getByRole('combobox', { name: actionName(fullName) })).toHaveTextContent(text.batchImport.linkShort);
    }

    // Only the three row actions are offered — never "Als neue Kultur importieren".
    await userEvent.click(actionBox(varietyFullName));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
      text.batchImport.linkShort, text.batchImport.copy, text.batchImport.skip,
    ]);
    expect(screen.queryByRole('option', { name: text.importConflictDialog.importAsNew })).toBeNull();
    await userEvent.keyboard('{Escape}');

    // Matched row with differences still has "Werte auswählen"; needs-review row still has "Prüfen" even with 0 diffs.
    expect(within(rowOf('Chard')).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Chard') })).toBeInTheDocument();
    expect(within(rowOf('Erbse')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Erbse') })).toBeInTheDocument();
    expect(within(rowOf('Erbse')).queryByRole('combobox')).toBeNull();

    // Without individual choices, identical matches follow "Standardaktion", including "Überspringen".
    const batchDefault = screen.getByRole('combobox', { name: text.batchImport.forAllNamed });
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);
    expect(actionBox(varietyFullName)).toHaveTextContent(text.batchImport.copy);

    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.skip }));
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.skip);
    expect(within(rowOf(varietyFullName)).getByText(text.batchImport.parentSkipped)).toBeInTheDocument();
    expect(within(rowOf(varietyFullName)).queryByRole('combobox')).toBeNull();
    expect(within(rowOf('Ackerbohne')).queryByText(text.batchImport.valueResult.none)).toBeNull();

    // Keyboard selection works on the identical matched row.
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.linkShort }));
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

    await readyEntries(2);
    await openVarieties();
    await choose('Ackerbohne', text.batchImport.copy);

    // Changing Standardaktion leaves the individual choice untouched while unchosen rows follow it.
    await userEvent.click(screen.getByRole('combobox', { name: text.batchImport.forAllNamed }));
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.skip }));
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);
    expect(actionBox('Ackerbohne (Hangdown)')).toHaveTextContent(text.batchImport.skip);

    // Toggling "Sorten einbeziehen" off and on keeps the individual choice on Ackerbohne.
    const includeVarieties = screen.getByRole('checkbox', { name: /Sorten einbeziehen/ });
    await userEvent.click(includeVarieties);
    await waitFor(() => expect(rowOf('Ackerbohne (Hangdown)')).toBeUndefined());
    expect(actionBox('Ackerbohne')).toHaveTextContent(text.batchImport.copy);
    await userEvent.click(includeVarieties);
    await waitFor(() => expect(rowOf('Ackerbohne (Hangdown)')).toBeDefined());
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
    await readyEntries(2);

    // Skipping the identical matched general crop blocks its variety with the existing explanation.
    await choose('Ackerbohne', text.batchImport.skip);
    expect(sectionHeadings()).toEqual(['Bereit (0)']);
    await openVarieties();
    const varietyRow = rowOf('Ackerbohne (Hangdown)');
    expect(within(varietyRow).getByText(text.batchImport.parentSkipped)).toBeInTheDocument();
    expect(within(varietyRow).queryByRole('combobox')).toBeNull();

    // Selecting "Importieren und verknüpfen" frees the variety and links the existing target with no changed fields.
    await choose('Ackerbohne', text.batchImport.linkShort);
    await readyEntries(2);
    expect(within(rowOf('Ackerbohne (Hangdown)')).getByRole('combobox')).toBeInTheDocument();

    await userEvent.click(importButton());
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
          { field: 'growth_duration_pre_cultivation_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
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
    await readyEntries(3);
    expect(sectionHeadings()).toEqual(['Bereit (1)']);
    expect(screen.getByRole('button', { name: /^2 Sorten: Calabrese, Marathon/ })).toBeInTheDocument();
    await openVarieties();

    const broccoliRow = rowOf('Brokkoli');
    expect(broccoliRow).toHaveTextContent('Ergänzt deine Kultur: 1 Feld neu, 2 eigene Werte bleiben');
    expect(within(broccoliRow).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Brokkoli') })).toBeInTheDocument();
    expect(actionBox('Brokkoli (Calabrese)')).toHaveTextContent(text.batchImport.linkShort);
    expect(actionBox('Brokkoli (Marathon)')).toHaveTextContent(text.batchImport.linkShort);

    // Follows Standardaktion (copy / skip / link).
    const batchDefault = screen.getByRole('combobox', { name: text.batchImport.forAllNamed });
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.copy }));
    expect(actionBox('Brokkoli')).toHaveTextContent(text.batchImport.copy);
    await userEvent.click(batchDefault);
    await userEvent.click(screen.getByRole('option', { name: text.batchImport.linkShort }));

    await userEvent.click(importButton());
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
          pin_fields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days'],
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
    await screen.findByRole('heading', { name: 'Entscheidung nötig (3)' });
    const question = (reason: string, name: string) => reason.replace('{{name}}', name).replace('{{names}}', name);
    const synonym = question(text.batchImport.reviewReason.synonym, 'Paradeiser');
    const ambiguous = question(text.batchImport.reviewReason.ambiguousName, 'Endivie');
    const multiple = question(text.batchImport.reviewReason.multipleMatches, 'Erbse, Pal-Erbse');
    expect(importButton()).toBeDisabled();

    // Synonym/regional-name match shows synonym question in row and dialog.
    expect(rowOf('Tomate')).toHaveTextContent(synonym);
    expect(rowOf('Tomate')).not.toHaveTextContent(text.batchImport.rowStatus.needsReview);
    await userEvent.click(within(rowOf('Tomate')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Tomate') }));
    const synonymDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(synonymDialog).toHaveTextContent(synonym);
    expect(synonymDialog).not.toHaveTextContent(text.importDecision.existing);
    await userEvent.click(within(synonymDialog).getByRole('button', { name: 'Abbrechen' }));

    // Ambiguous official name does not claim a synonym.
    expect(rowOf('Endivie')).toHaveTextContent(ambiguous);
    expect(rowOf('Endivie')).not.toHaveTextContent(synonym);
    await userEvent.click(within(rowOf('Endivie')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Endivie') }));
    const ambiguousDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(ambiguousDialog).toHaveTextContent(ambiguous);
    expect(ambiguousDialog).not.toHaveTextContent(synonym);
    await userEvent.click(within(ambiguousDialog).getByRole('button', { name: 'Abbrechen' }));

    // Multiple matches show the multi-match question and do not auto-select a target.
    expect(rowOf('Erbse')).toHaveTextContent(multiple);
    await userEvent.click(within(rowOf('Erbse')).getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Erbse') }));
    const multiDialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    expect(multiDialog).toHaveTextContent(multiple);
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
          { field: 'growth_duration_pre_cultivation_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
        ],
      },
    });
    apiMocks.importBatch.mockResolvedValue({
      data: { groups: [{ parent_id: 70, entries: [{ public_crop_id: 70, operation: 'linked' }] }] },
    });

    setupNew([broccoli], [broccoli]);
    await readyEntries(1);
    expect(rowOf('Brokkoli')).toHaveTextContent('Ergänzt deine Kultur: 1 Feld neu, 1 eigener Wert bleibt');
    expect(rowOf('Brokkoli')).not.toHaveTextContent(/ersetzt/);

    // Confirming the preselection and switching the action in the row never counts the aligned name.
    await userEvent.click(within(rowOf('Brokkoli')).getByRole('button', { name: text.batchImport.selectValuesNamed.replace('{{name}}', 'Brokkoli') }));
    const dialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    await within(dialog).findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    await userEvent.click(within(dialog).getByRole('button', { name: text.batchImport.applySelection }));
    await choose('Brokkoli', text.batchImport.copy);
    await choose('Brokkoli', text.batchImport.linkShort);
    expect(rowOf('Brokkoli')).toHaveTextContent('Eigene Auswahl: 1 Feld neu, 1 eigener Wert bleibt');
    expect(rowOf('Brokkoli')).not.toHaveTextContent(/ersetzt/);

    await userEvent.click(importButton());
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
        pin_fields: ['growth_duration_pre_cultivation_days'],
        push_fields: [],
      }],
    }]);
  });

  const kaleVariety = { id: 23, name: 'Kale', variety: 'Winterbor', crop_species: 21, version: 1 } as PublicCrop;
  const chardVariety = { id: 24, name: 'Chard', variety: 'Lucullus', crop_species: 20, version: 3 } as PublicCrop;
  const reviewVarietyCandidates = () => apiMocks.importPreview.mockImplementation(async (id: number) => ({
    data: { candidates: id === 24 ? [{ ...candidate, id: 240, species_match: false, match_type: 'alias' as const }]
      : id === 20 || id === 21 ? [candidate] : [] },
  }));

  it('names what waits for a decision and counts the crops of each group (#2922)', async () => {
    setupNew([reviewParent, kaleVariety, cucumber], [reviewParent, cucumber]);
    await readyEntries(1);
    expect(sectionHeadings()).toEqual(['Entscheidung nötig (1)', 'Bereit (1)']);
    expect(screen.getByRole('button', { name: /1 Sorte wartet auf diese Entscheidung/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Kale und 1 Sorte werden ohne Entscheidung ausgelassen.')).toBeInTheDocument();
    await openVarieties();
    expect(within(rowOf('Winterbor')).getByText(text.batchImport.parentNeedsReview)).toBeInTheDocument();
    expect(within(rowOf('Winterbor')).queryByRole('combobox')).toBeNull();
    expect(within(rowOf('Winterbor')).queryByRole('button')).toBeNull();
  });

  it('opens a crop whose variety needs its own review and keeps it open (#2922)', async () => {
    reviewVarietyCandidates();
    setupNew([matchedParent, chardVariety], [matchedParent]);
    await readyEntries(1);
    expect(sectionHeadings()).toEqual(['Entscheidung nötig (1)']);
    const toggle = screen.getByRole('button', { name: /^1 Sorte: Lucullus/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(rowOf('Lucullus')).toHaveTextContent('Ist das deine Kultur „Chard“? Nur über ein Synonym gefunden.');
    expect(screen.getByText('1 Sorte wird ohne Entscheidung ausgelassen.')).toBeInTheDocument();

    // Skipping the general crop blocks the variety; nothing is left to decide.
    await choose('Chard', text.batchImport.skip);
    expect(sectionHeadings()).toEqual(['Bereit (0)']);
    expect(toggle.isConnected).toBe(false);
    expect(actionBox('Chard')).toHaveFocus();
    const reopened = screen.getByRole('button', { name: /1 Sorte wird ebenfalls übersprungen/ });
    expect(reopened).toHaveAttribute('aria-expanded', 'true');
    reopened.focus();
    await userEvent.keyboard('{Enter}');
    expect(rowOf('Lucullus')).toBeUndefined();
    await userEvent.keyboard(' ');
    expect(rowOf('Lucullus')).toBeDefined();
  });

  it('asks for a review again when a reviewed one-time import is linked and a kept value cannot be pinned (#2922)', async () => {
    setupNew([reviewParent], [reviewParent]);
    apiMocks.publicSyncPreview.mockImplementation(async () => syncPreview(21, [
      { field: 'notes', local_value: 'Private', public_value: 'Shared', pushable: false, pinnable: false },
    ]));
    await screen.findByRole('heading', { name: 'Entscheidung nötig (1)' });
    const review = () => within(rowOf('Kale')).getByRole('button', {
      name: text.batchImport.reviewNamed.replace('{{name}}', 'Kale'),
    });
    await userEvent.click(review());
    const dialog = await screen.findByRole('dialog', { name: text.importDecision.title });
    await userEvent.click(within(dialog).getByRole('radio', { name: text.batchImport.copy }));
    await within(dialog).findByTestId('public-crop-sync-row-notes');
    await userEvent.click(within(dialog).getByRole('button', { name: text.batchImport.applySelection }));
    await readyEntries(1);

    await choose('Kale', text.batchImport.linkShort);
    expect(sectionHeadings()).toEqual(['Entscheidung nötig (1)']);
    expect(within(rowOf('Kale')).queryByRole('combobox')).toBeNull();
    expect(review()).toHaveFocus();
    expect(importButton()).toBeDisabled();
  });
});
