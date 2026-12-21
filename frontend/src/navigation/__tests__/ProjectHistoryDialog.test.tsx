import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import i18n from '../../i18n';
import { ProjectHistoryDialog } from '../ProjectHistoryDialog';
import type { CropHistoryEntry } from '../../api/types';

const t = i18n.getFixedT('de', 'navigation');
const tCrops = i18n.getFixedT('de', 'crops');
const restoreVersionLabel = 'Zu dieser Version wechseln';
const currentVersionLabel = 'Aktuelle Version';

function entry(partial: Partial<CropHistoryEntry>): CropHistoryEntry {
  return {
    history_id: Math.floor(Math.random() * 1e6),
    history_date: '2026-08-30T12:37:00.000Z',
    history_type: 'project_snapshot',
    history_user: 'Martin',
    summary: '',
    actor_label: 'Martin',
    ...partial,
  };
}

function renderDialog(
  items: CropHistoryEntry[],
  { onRestore = vi.fn(), onRevertBatch = vi.fn(), isPhonePortrait = false } = {},
) {
  render(
    <MemoryRouter>
      <ProjectHistoryDialog
        open
        items={items}
        isPhonePortrait={isPhonePortrait}
        formatTimestamp={(value) => new Date(value).toLocaleString('de-DE')}
        onClose={vi.fn()}
        onRestore={onRestore}
        onRevertBatch={onRevertBatch}
        t={t}
        tCrops={tCrops}
      />
    </MemoryRouter>,
  );
  return { onRestore, onRevertBatch };
}

describe('ProjectHistoryDialog', () => {
  it.each([false, true])('uses the recorded actor or localized unknown with phone layout %s', (isPhonePortrait) => {
    renderDialog([
      entry({ object_type: 'crop', object_display_name: 'Legacy', actor_label: null, history_user: null }),
      entry({ object_type: 'crop', object_display_name: 'Imported', actor_label: null, history_user: 'Library editor' }),
    ], { isPhonePortrait });

    expect(screen.getByText(t('commandPalette.historyBy', { actor: 'Unbekannter Benutzer' }))).toBeVisible();
    expect(screen.getByText(t('commandPalette.historyBy', { actor: 'Library editor' }))).toBeVisible();
  });

  it('labels plans created through MCP without crop caption and uses change-undo wording', async () => {
    const user = userEvent.setup();
    const origin = { kind: 'mcp_connection' as const, name: 'Claude' };
    const created = entry({ is_batch: true, batch_id: 21, batch_operation_type: 'crop_import',
      actor_origin: origin,
      batch_context: { source: 'planting_plan_import', created_count: 3, updated_count: 0 },
      children: [
        entry({ object_type: 'planting_plan', object_id: 90, action: 'created', actor_origin: origin }),
        entry({ object_type: 'planting_plan', object_id: 91, action: 'created', actor_origin: origin }),
        entry({ object_type: 'planting_plan', object_id: 92, action: 'created', actor_origin: origin }),
      ] });
    const { onRevertBatch } = renderDialog([created, entry({ object_type: 'crop', object_display_name: 'Manual' })]);

    expect(screen.getByText('3 Anbaupläne angelegt')).toBeVisible();
    expect(screen.queryByText(/Kulturen erstellt|Kultur erstellt|Kulturen aktualisiert|Kultur aktualisiert/)).not.toBeInTheDocument();
    expect(screen.getByText(t('commandPalette.historyBy', { actor: 'Martin über Claude' }))).toBeVisible();
    expect(screen.getByText(t('commandPalette.historyBy', { actor: 'Martin' }))).toBeVisible();
    await user.click(screen.getByRole('button', { name: t('globalMenu.moreActions') }));
    await user.click(screen.getByRole('menuitem', { name: 'Nur diese Änderung rückgängig machen' }));
    expect(onRevertBatch).toHaveBeenCalledWith(created);
  });

  it('labels a planting-plan file import without crop caption and keeps import-undo wording', async () => {
    const user = userEvent.setup();
    const imported = entry({ is_batch: true, batch_id: 25, batch_operation_type: 'crop_import',
      batch_context: { source: 'planting_plan_import', created_count: 3, updated_count: 0 },
      children: [
        entry({ object_type: 'planting_plan', object_id: 95, action: 'created' }),
        entry({ object_type: 'planting_plan', object_id: 96, action: 'created' }),
        entry({ object_type: 'planting_plan', object_id: 97, action: 'created' }),
      ] });
    const { onRevertBatch } = renderDialog([imported]);

    expect(screen.getByText('3 Anbaupläne importiert')).toBeVisible();
    expect(screen.queryByText(/Kulturen erstellt|Kulturen aktualisiert/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Importaktionen' }));
    await user.click(screen.getByRole('menuitem', { name: 'Nur diesen Import rückgängig machen' }));
    expect(onRevertBatch).toHaveBeenCalledWith(imported);
  });

  it('labels a plan changed through a connection without crop caption as one undoable change', async () => {
    const user = userEvent.setup();
    const origin = { kind: 'api_token' as const, name: 'Planungsskript' };
    const changed = entry({ is_batch: true, batch_id: 22, batch_operation_type: 'crop_import',
      actor_origin: origin,
      batch_context: { source: 'planting_plan_update', created_count: 0, updated_count: 1 },
      children: [
        entry({ object_type: 'planting_plan', object_id: 91, action: 'updated', actor_origin: origin,
          object_display_name: 'Kopfsalat / Beet 1' }),
      ] });
    const { onRevertBatch } = renderDialog([changed]);

    expect(screen.getByText('Anbauplan bearbeitet')).toBeVisible();
    expect(screen.queryByText(/Kulturen erstellt|Kultur aktualisiert/)).not.toBeInTheDocument();
    expect(screen.getByText(t('commandPalette.historyBy', { actor: 'Martin über Planungsskript' }))).toBeVisible();
    await user.click(screen.getByRole('button', { name: t('globalMenu.moreActions') }));
    await user.click(screen.getByRole('menuitem', { name: 'Nur diese Änderung rückgängig machen' }));
    expect(onRevertBatch).toHaveBeenCalledWith(changed);
  });

  it('omits the crop caption for growing-area imports but keeps it for library bulk updates', () => {
    renderDialog([
      entry({ is_batch: true, batch_id: 23, batch_operation_type: 'crop_import',
        batch_context: { source: 'growing_area_import', created_count: 4, updated_count: 0 } }),
      entry({ is_batch: true, batch_id: 24, batch_operation_type: 'crop_import',
        batch_context: { source: 'public_library_bulk_update', created_count: 0, updated_count: 2 } }),
    ]);

    expect(screen.getByText('4 Anbauflächen importiert')).toBeVisible();
    expect(screen.queryByText('4 neue Kulturen erstellt · 0 Kulturen aktualisiert')).not.toBeInTheDocument();
    expect(screen.getByText('0 neue Kulturen erstellt · 2 Kulturen aktualisiert')).toBeVisible();
  });

  it('labels the undo of connection-created plans with count and only the person who clicked undo', () => {
    renderDialog([
      entry({ is_batch: true, batch_id: 26, batch_operation_type: 'batch_reverted',
        batch_context: {
          reverted_operation_type: 'crop_import',
          source: 'planting_plan_import',
          created_count: 3,
          reverted_from_connection: true,
        } }),
      entry({ is_batch: true, batch_id: 27, batch_operation_type: 'batch_reverted',
        batch_context: {
          reverted_operation_type: 'crop_import',
          source: 'planting_plan_import',
          created_count: 2,
        } }),
    ]);

    expect(screen.getByText('Anlegen von 3 Anbauplänen rückgängig gemacht')).toBeVisible();
    expect(screen.getByText('Anbauplan-Import rückgängig gemacht')).toBeVisible();
    expect(screen.getAllByText(t('commandPalette.historyBy', { actor: 'Martin' }))).toHaveLength(2);
  });

  it('names the crop library for the automatic undo of a reverted crop species swap (#2762)', () => {
    renderDialog([
      entry({ is_batch: true, batch_id: 28, batch_operation_type: 'batch_reverted',
        actor_label: null, history_user: null, actor_kind: 'crop_library',
        batch_context: {
          source: 'library_species_review', automatic: true,
          reverted_operation_type: 'crop_import', created_count: 0, updated_count: 2,
        },
        children: [] }),
    ]);

    expect(screen.getByText(t('commandPalette.historyBy', { actor: 'Kulturbibliothek' }))).toBeVisible();
    expect(screen.queryByText(t('commandPalette.historyBy', { actor: 'Unbekannter Benutzer' })))
      .not.toBeInTheDocument();
  });

  it('retains the legacy season undo as a secondary action', async () => {
    const user = userEvent.setup();
    const season = entry({ is_batch: true, batch_id: 8, batch_operation_type: 'season_delete',
      batch_context: { season_label: '2026' } });
    const { onRevertBatch, onRestore } = renderDialog([season]);
    await user.click(screen.getByRole('button', { name: 'Mehr' }));
    await user.click(screen.getByRole('menuitem', { name: 'Diese Aktion rückgängig machen' }));
    expect(onRevertBatch).toHaveBeenCalledWith(season);
    expect(onRestore).not.toHaveBeenCalled();
  });
  it('keeps selective import undo in the menu and full restore on the main row', async () => {
    const user = userEvent.setup();
    const imported = entry({ is_batch: true, batch_id: 14, batch_operation_type: 'crop_import',
      batch_context: { created_count: 2, updated_count: 1 }, children: [
        entry({ object_type: 'crop', object_id: 70, object_display_name: 'Carrot', action: 'created' }),
        entry({ object_type: 'crop', object_id: 71, object_display_name: 'Leek', action: 'updated' }),
      ] });
    const { onRestore, onRevertBatch } = renderDialog([imported]);
    expect(screen.getByText('3 Kulturen importiert')).toBeInTheDocument();
    expect(screen.getByText('2 neue Kulturen erstellt · 1 Kultur aktualisiert')).toBeInTheDocument();
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: restoreVersionLabel }));
    expect(onRestore).toHaveBeenCalledWith(imported);
    expect(onRevertBatch).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Betroffene Datensätze' }));
    expect(screen.getByText(/Carrot/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Carrot/ })).toHaveAttribute('href', '/app/crops?cropId=70');
    expect(screen.getByText(/Leek/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Importaktionen' }));
    await user.click(screen.getByRole('menuitem', { name: 'Nur diesen Import rückgängig machen' }));
    expect(onRevertBatch).toHaveBeenCalledWith(imported);
  });
  it('renders a cascade as one summarized row with a single undo action', async () => {
    const user = userEvent.setup();
    const batchEntry = entry({
      is_batch: true,
      batch_id: 7,
      batch_operation_type: 'season_delete',
      batch_context: { season_label: '25/26' },
      children: [
        entry({ object_type: 'season', action: 'deleted' }),
        entry({ object_type: 'planting_plan', object_display_name: 'Salat / Beet 1', action: 'deleted' }),
        entry({ object_type: 'planting_plan', object_display_name: 'Karotte / Beet 2', action: 'deleted' }),
      ],
    });
    const { onRestore } = renderDialog([batchEntry]);

    expect(screen.getByText('Saison 25/26 gelöscht: 2 Anbaupläne gelöscht')).toBeInTheDocument();
    // One summary row, no individual child rows.
    expect(screen.queryByText(/Salat \/ Beet 1/)).not.toBeInTheDocument();

    const buttons = screen.getAllByRole('button', { name: restoreVersionLabel });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]);
    expect(onRestore).toHaveBeenCalledWith(batchEntry);
  });

  it('shows a "revert of a revert" entry with the same restore button', async () => {
    const user = userEvent.setup();
    const revertEntry = entry({
      is_batch: true,
      batch_id: 9,
      batch_operation_type: 'batch_reverted',
      batch_context: { reverted_operation_type: 'season_delete', season_label: '25/26' },
      children: [entry({ object_type: 'season', action: 'restored' })],
    });
    const { onRestore } = renderDialog([revertEntry]);

    expect(screen.getByText('Wiederhergestellt: Saison 25/26 gelöscht')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: restoreVersionLabel }));
    expect(onRestore).toHaveBeenCalledWith(revertEntry);
  });

  it('lists ungrouped revisions flat with the localized restore action', () => {
    renderDialog([
      entry({ object_type: 'crop', object_display_name: 'Newest', action: 'updated' }),
      entry({ object_type: 'crop', object_display_name: 'Bijella', action: 'updated' }),
    ]);

    expect(screen.getByText(/Bijella/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: restoreVersionLabel }).length).toBeGreaterThan(0);
  });

  it('shows a badge instead of the restore action on the current version only', async () => {
    const user = userEvent.setup();
    const older = entry({ object_type: 'crop', object_display_name: 'Older', action: 'updated' });
    const { onRestore } = renderDialog([
      entry({ object_type: 'crop', object_display_name: 'Newest', action: 'updated', is_current_version: true }),
      older,
      entry({ object_type: 'crop', object_display_name: 'Oldest', action: 'created' }),
    ]);

    const [currentRow, ...otherRows] = screen.getAllByRole('listitem');
    expect(within(currentRow).getByText(currentVersionLabel)).toBeInTheDocument();
    expect(within(currentRow).queryByRole('button')).not.toBeInTheDocument();
    expect(otherRows).toHaveLength(2);
    for (const row of otherRows) {
      expect(within(row).getByRole('button', { name: restoreVersionLabel })).toBeInTheDocument();
      expect(within(row).queryByText(currentVersionLabel)).not.toBeInTheDocument();
    }

    await user.click(within(otherRows[0]).getByRole('button', { name: restoreVersionLabel }));
    expect(onRestore).toHaveBeenCalledWith(older);
  });

  it('does not infer the current version from list position', () => {
    renderDialog([
      entry({ object_type: 'crop', object_display_name: 'Newest', action: 'updated' }),
      entry({ object_type: 'crop', object_display_name: 'Older', action: 'updated' }),
    ]);

    expect(screen.queryByText(currentVersionLabel)).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: restoreVersionLabel })).toHaveLength(2);
  });
});
