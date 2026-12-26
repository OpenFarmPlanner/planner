import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n';
import { ImportUndoDialog } from '../ImportUndoDialog';
import type { ProjectHistory } from '../useProjectHistory';
import type { CropHistoryEntry } from '../../api/types';

function buildEntry(partial: Partial<CropHistoryEntry>): CropHistoryEntry {
  return {
    history_id: 1,
    history_date: '2026-12-18T10:00:00.000Z',
    history_type: 'batch',
    history_user: 'Martin',
    summary: 'crop_import #1',
    is_batch: true,
    batch_id: 1,
    batch_operation_type: 'crop_import',
    ...partial,
  };
}

function buildHistory(
  entry: CropHistoryEntry,
  preview: ProjectHistory['importUndoPreview'] = { created_count: 3, updated_count: 0, conflicts: [] },
  overrides: Partial<ProjectHistory> = {},
): ProjectHistory {
  return {
    open: true,
    items: [entry],
    loading: false,
    pendingRestoreEntry: null,
    restorePreview: { status: 'loading' },
    restoreBusy: false,
    openHistory: vi.fn(),
    closeHistory: vi.fn(),
    requestRestore: vi.fn(),
    refreshRestorePreview: vi.fn(),
    cancelRestore: vi.fn(),
    restoreVersion: vi.fn(),
    revertBatch: vi.fn(),
    pendingImportUndo: entry,
    importUndoPreview: preview,
    importUndoError: null,
    importUndoListChanged: false,
    undoBusy: false,
    requestImportUndo: vi.fn(),
    cancelImportUndo: vi.fn(),
    confirmImportUndo: vi.fn(),
    pendingBatchRevert: null,
    requestBatchRevert: vi.fn(),
    ...overrides,
  };
}

function renderUndoDialog(history: ProjectHistory) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ImportUndoDialog history={history} />
    </I18nextProvider>,
  );
}

describe('ImportUndoDialog', () => {
  it('uses change wording and names planting plans for connection-created plans', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const entry = buildEntry({
      actor_origin: { kind: 'mcp_connection', name: 'Claude' },
      batch_context: { source: 'planting_plan_import', created_count: 3, updated_count: 0 },
    });
    const history = buildHistory(entry, { created_count: 3, updated_count: 0, conflicts: [] });
    renderUndoDialog(history);

    expect(screen.getByRole('heading', { name: 'Nur diese Änderung rückgängig machen' })).toBeVisible();
    expect(screen.getByText(/Nur diese Änderung wird zurückgenommen/)).toBeVisible();
    expect(screen.getByText('3 neu angelegte Anbaupläne werden entfernt.')).toBeVisible();
    expect(screen.queryByText(/Kultur/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Nur diese Änderung rückgängig machen' }));
    expect(history.confirmImportUndo).toHaveBeenCalledOnce();
  });

  it('uses import wording and names planting plans for planting-plan file imports', async () => {
    await i18n.changeLanguage('de');
    const entry = buildEntry({
      batch_context: { source: 'planting_plan_import', created_count: 1, updated_count: 0 },
    });
    renderUndoDialog(buildHistory(entry, { created_count: 1, updated_count: 0, conflicts: [] }));

    expect(screen.getByRole('heading', { name: 'Nur diesen Import rückgängig machen' })).toBeVisible();
    expect(screen.getByText(/Nur die Änderungen dieses Imports werden zurückgenommen/)).toBeVisible();
    expect(screen.getByText('1 neu angelegter Anbauplan wird entfernt.')).toBeVisible();
    expect(screen.queryByText(/Kultur/)).not.toBeInTheDocument();
  });

  it('keeps single-plan restore wording for planting-plan updates', async () => {
    await i18n.changeLanguage('de');
    const entry = buildEntry({
      actor_origin: { kind: 'api_token', name: 'Planungsskript' },
      batch_context: { source: 'planting_plan_update', created_count: 0, updated_count: 1 },
    });
    renderUndoDialog(buildHistory(entry, { created_count: 0, updated_count: 1, conflicts: [] }));

    expect(screen.getByRole('heading', { name: 'Nur diese Änderung rückgängig machen' })).toBeVisible();
    expect(screen.getByText('Der Anbauplan wird auf seinen Stand vor dieser Änderung zurückgesetzt.')).toBeVisible();
    expect(screen.queryByText(/Kultur/)).not.toBeInTheDocument();
  });

  it('names growing areas without mentioning crops for growing-area imports', async () => {
    await i18n.changeLanguage('de');
    const entry = buildEntry({
      batch_context: { source: 'growing_area_import', created_count: 3, updated_count: 0 },
    });
    renderUndoDialog(buildHistory(entry, { created_count: 3, updated_count: 0, conflicts: [] }));

    expect(screen.getByRole('heading', { name: 'Nur diesen Import rückgängig machen' })).toBeVisible();
    expect(screen.getByText('3 neu angelegte Anbauflächen werden entfernt.')).toBeVisible();
    expect(screen.queryByText(/Kultur/)).not.toBeInTheDocument();
    expect(screen.queryByText(/zurückgesetzt/)).not.toBeInTheDocument();
  });

  it('also reports restored growing areas when a growing-area import replaced a default area', async () => {
    await i18n.changeLanguage('de');
    const entry = buildEntry({
      batch_context: { source: 'growing_area_import', created_count: 1, updated_count: 0 },
    });
    renderUndoDialog(buildHistory(entry, { created_count: 1, updated_count: 1, conflicts: [] }));

    expect(screen.getByText('1 neu angelegte Anbaufläche wird entfernt.')).toBeVisible();
    expect(screen.getByText('1 bestehende Anbaufläche wird auf ihren Stand vor dem Import zurückgesetzt.')).toBeVisible();
    expect(screen.queryByText(/Kultur/)).not.toBeInTheDocument();
  });

  it('keeps crop wording for plain crop imports and library bulk updates', async () => {
    await i18n.changeLanguage('de');
    const cropEntry = buildEntry({
      batch_context: { created_count: 2, updated_count: 1 },
    });
    const { unmount } = renderUndoDialog(buildHistory(cropEntry, { created_count: 2, updated_count: 1, conflicts: [] }));

    expect(screen.getByRole('heading', { name: 'Nur diesen Import rückgängig machen' })).toBeVisible();
    expect(screen.getByText('2 neu angelegte Kulturen werden entfernt.')).toBeVisible();
    expect(screen.getByText('1 bestehende Kultur wird auf ihren Stand vor dem Import zurückgesetzt.')).toBeVisible();
    unmount();

    const libraryEntry = buildEntry({
      batch_context: { source: 'public_library_bulk_update', created_count: 0, updated_count: 3 },
    });
    renderUndoDialog(buildHistory(libraryEntry, { created_count: 0, updated_count: 3, conflicts: [] }));
    expect(screen.getByText('0 neu angelegte Kulturen werden entfernt.')).toBeVisible();
    expect(screen.getByText('3 bestehende Kulturen werden auf ihren Stand vor dem Import zurückgesetzt.')).toBeVisible();
  });

  it('shows change-already-undone notice for connection-created planting plans', async () => {
    await i18n.changeLanguage('de');
    const entry = buildEntry({
      actor_origin: { kind: 'mcp_connection', name: 'Claude' },
      batch_context: { source: 'planting_plan_import', created_count: 2, updated_count: 0 },
    });
    renderUndoDialog(buildHistory(entry, null, { importUndoError: 'already_undone' }));

    expect(screen.getByText(/Diese Änderung wurde bereits rückgängig gemacht/)).toBeVisible();
  });

  it('names crops whose inherited values change and still lets the admin confirm the undo', async () => {
    await i18n.changeLanguage('de');
    const user = userEvent.setup();
    const history = buildHistory(buildEntry({ batch_context: { created_count: 0, updated_count: 1 } }), {
      created_count: 0, updated_count: 1, conflicts: [],
      warnings: [{ code: 'inherited_values', object_type: 'crop', object_id: 7, object_display_name: 'Salat (Neu)' }],
    });
    renderUndoDialog(history);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/erben von einer Kultur, die die Rücknahme zurücksetzt/);
    expect(within(alert).getByText('Salat (Neu)')).toBeVisible();
    const confirm = screen.getByRole('button', { name: 'Nur diesen Import rückgängig machen' });
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(history.confirmImportUndo).toHaveBeenCalledOnce();
  });

  it('keeps the undo blocked when a conflict comes with an inherited-value warning', async () => {
    await i18n.changeLanguage('de');
    renderUndoDialog(buildHistory(buildEntry({ batch_context: { created_count: 0, updated_count: 1 } }), {
      created_count: 0, updated_count: 1,
      conflicts: [{ code: 'later_edit', object_type: 'crop', object_id: 3, object_display_name: 'Salat' }],
      warnings: [{ code: 'inherited_values', object_type: 'crop', object_id: 7, object_display_name: 'Salat (Neu)' }],
    }));

    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(screen.getByText(/Betroffene Datensätze wurden später bearbeitet/)).toBeVisible();
    expect(screen.getByText('Salat (Neu)')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Nur diesen Import rückgängig machen' })).toBeDisabled();
  });

  it('shows warnings before the count lines so short screens reach them first', async () => {
    await i18n.changeLanguage('de');
    renderUndoDialog(buildHistory(buildEntry({ batch_context: { created_count: 0, updated_count: 1 } }), {
      created_count: 0, updated_count: 1, conflicts: [],
      warnings: [{ code: 'inherited_values', object_type: 'crop', object_id: 7, object_display_name: 'Salat (Neu)' }],
    }));

    const alert = screen.getByRole('alert');
    const count = screen.getByText('1 bestehende Kultur wird auf ihren Stand vor dem Import zurückgesetzt.');
    expect(alert.compareDocumentPosition(count) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reads an unknown warning code as a warning that does not block the undo', async () => {
    await i18n.changeLanguage('de');
    renderUndoDialog(buildHistory(buildEntry({ batch_context: { created_count: 0, updated_count: 1 } }), {
      created_count: 0, updated_count: 1, conflicts: [],
      warnings: [{ code: 'future_warning', object_type: 'crop', object_id: 7, object_display_name: 'Salat (Neu)' }],
    }));

    expect(screen.getByRole('alert')).toHaveTextContent(/bleibt trotzdem möglich/);
    expect(screen.getByRole('button', { name: 'Nur diesen Import rückgängig machen' })).toBeEnabled();
  });

  it('says the list changed after the server named crops the earlier preview lacked', async () => {
    await i18n.changeLanguage('de');
    renderUndoDialog(buildHistory(buildEntry({ batch_context: { created_count: 0, updated_count: 1 } }), {
      created_count: 0, updated_count: 1, conflicts: [],
      warnings: [{ code: 'inherited_values', object_type: 'crop', object_id: 7, object_display_name: 'Salat (Neu)' }],
    }, { importUndoListChanged: true }));

    expect(screen.getByText(/Die Liste hat sich inzwischen geändert/)).toBeVisible();
  });
});
