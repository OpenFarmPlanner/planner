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
  rejectPublicUpdate: vi.fn(),
  snackbar: vi.fn(),
}));

vi.mock('../utils/globalSnackbar', () => ({ showGlobalSnackbar: apiMocks.snackbar }));
vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, publicUpdate: apiMocks.publicUpdate, rejectPublicUpdate: apiMocks.rejectPublicUpdate },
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
const rowOf = (name: string) => screen.getByText(name, { exact: false }).closest('li') as HTMLElement;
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

  it('disables the row actions until the refreshed statuses arrive', async () => {
    setup();
    await screen.findByText(text.batchImport.rowStatus.linkedUpdate);
    let resolveRefresh: (value: unknown) => void = () => undefined;
    apiMocks.listAll.mockReturnValue(new Promise((resolve) => { resolveRefresh = resolve; }));
    await userEvent.click(updateButton('Tomato (Roma)')!);
    await userEvent.click(await screen.findByRole('button', { name: text.publicUpdate.apply }));
    await waitFor(() => expect(apiMocks.listAll).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(text.publicUpdate.dialogTitle)).toBeNull());

    const review = within(rowOf('Tomato (Beef)'))
      .getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Tomato (Beef)') });
    await waitFor(() => expect(review).toBeDisabled());
    expect(updateButton('Tomato (Roma)')).toBeDisabled();

    resolveRefresh({ results: [parent, { ...behind, project_import_status: status(12, true) }, current, missing] });
    await waitFor(() => expect(within(rowOf('Tomato (Beef)'))
      .getByRole('button', { name: text.batchImport.reviewNamed.replace('{{name}}', 'Tomato (Beef)') })).toBeEnabled());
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
