import { useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Crop } from '../api/types';
import { PublicCropBatchActions } from '../crop-library/components/PublicCropBatchSelection';
import { CropBulkSelectionActions, CropBulkSelectionRow } from '../crops/CropBulkSelectionControls';
import { CropSelectionButton } from '../crops/CropSelectionButton';
import { useProjectCropSelection, type ProjectCropSelection } from '../crops/useProjectCropSelection';
import i18n from '../i18n';

const crops: Crop[] = [
  { id: 1, name: 'Tomate', source_public_crop: 10, public_update_available: true },
  { id: 2, name: 'Möhre' },
  { id: 3, name: 'Salat', variety: 'Gold', updated_at: '2026-12-01T00:00:00Z', display_color: '#aa3300' },
];

function Harness({ onResetColors }: { onResetColors?: () => void }) {
  const selection = useProjectCropSelection(7, crops);
  return <SelectionView selection={selection} onResetColors={onResetColors} />;
}

function SelectionView({ selection, onResetColors }: {
  selection: ProjectCropSelection;
  onResetColors?: () => void;
}) {
  return (
    <>
      <CropSelectionButton label="mode" active={Boolean(selection.selected)} controlsId={selection.controlsId}
        buttonRef={selection.selectionButton} onClick={selection.toggle} />
      {selection.selected ? (
        <>
          <CropBulkSelectionActions selection={selection} visibleIds={crops.map(crop => crop.id!)}
            onResetColors={onResetColors} />
          <ul>
            {crops.map(crop => (
              <CropBulkSelectionRow key={crop.id} selection={selection} crop={crop}><span>{crop.name}</span></CropBulkSelectionRow>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

async function startSelection() {
  const user = userEvent.setup();
  render(<Harness onResetColors={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'mode' }));
  return user;
}

beforeEach(async () => {
  await i18n.changeLanguage('de');
});

describe('CropBulkSelectionActions', () => {
  it('selects and clears all visible crops through a tri-state checkbox', async () => {
    const user = await startSelection();
    const selectAll = screen.getByRole('checkbox', { name: 'Sichtbare Kulturen auswählen (3)' });
    expect(selectAll).not.toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('0 ausgewählt');

    await user.click(screen.getByRole('checkbox', { name: 'Möhre auswählen' }));
    expect(selectAll).toHaveAttribute('data-indeterminate', 'true');
    expect(selectAll).toHaveAttribute('aria-checked', 'mixed');
    expect(screen.getByRole('status')).toHaveTextContent('1 ausgewählt');

    await user.click(selectAll);
    const clearAll = screen.getByRole('checkbox', { name: 'Sichtbare Kulturen abwählen (3)' });
    expect(clearAll).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('3 ausgewählt');

    clearAll.focus();
    await user.keyboard(' ');
    expect(screen.getByRole('checkbox', { name: 'Sichtbare Kulturen auswählen (3)' })).not.toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('0 ausgewählt');
  });

  it('explains the disabled main action on hover and keyboard focus', async () => {
    const user = await startSelection();
    await user.click(screen.getByRole('checkbox', { name: 'Möhre auswählen' }));
    const update = screen.getByTestId('crop-bulk-library-update-action');
    expect(update).toBeDisabled();
    expect(update).toHaveTextContent('Aus Bibliothek übernehmen (0)');

    await user.hover(update.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Keine der ausgewählten Kulturen hat eine ausstehende Aktualisierung',
    );
    await user.unhover(update.parentElement!);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());

    screen.getByRole('button', { name: 'Auswahl abbrechen' }).focus();
    await user.tab();
    expect(update.parentElement).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Keine der ausgewählten Kulturen hat eine ausstehende Aktualisierung',
    );

    await user.click(screen.getByRole('checkbox', { name: 'Tomate auswählen' }));
    expect(update).toBeEnabled();
    expect(update).toHaveTextContent('Aus Bibliothek übernehmen (1)');
  });

  it('keeps the bar controls reachable with Tab and ends selection mode with focus on the mode button', async () => {
    const user = await startSelection();
    await user.click(screen.getByRole('checkbox', { name: 'Tomate auswählen' }));
    screen.getByRole('checkbox', { name: /Sichtbare Kulturen/ }).focus();

    await user.tab();
    expect(screen.getByRole('button', { name: 'Löschen' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Weitere Aktionen' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Auswahl abbrechen' })).toHaveFocus();
    await user.tab();
    expect(screen.getByTestId('crop-bulk-library-update-action')).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Auswahl abbrechen' }));
    await act(() => new Promise(resolve => requestAnimationFrame(resolve)));
    expect(screen.queryByTestId('crop-selection-action-bar')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'mode' })).toHaveFocus();
  });

  it('offers the crop color for selected varieties with their own color in the overflow menu', async () => {
    const onResetColors = vi.fn();
    const user = userEvent.setup();
    render(<Harness onResetColors={onResetColors} />);
    await user.click(screen.getByRole('button', { name: 'mode' }));

    await user.click(screen.getByRole('checkbox', { name: 'Tomate auswählen' }));
    await user.click(screen.getByRole('button', { name: 'Weitere Aktionen' }));
    const disabledItem = screen.getByRole('menuitem', { name: 'Farbe der Kultur verwenden (0)' });
    expect(disabledItem).toHaveAttribute('aria-disabled', 'true');
    await user.hover(disabledItem.parentElement!);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Keine der ausgewählten Sorten hat eine eigene Farbe.',
    );
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('checkbox', { name: 'Salat (Gold) auswählen' }));
    await user.click(screen.getByRole('button', { name: 'Weitere Aktionen' }));
    await user.click(screen.getByRole('menuitem', { name: 'Farbe der Kultur verwenden (1)' }));
    expect(onResetColors).toHaveBeenCalledTimes(1);
  });
});

const beanVarieties: Crop[] = [
  { id: 11, name: 'Bohne', variety: 'Blauhilde', crop_species: 5 },
  { id: 12, name: 'Bohne', variety: 'Cobra', crop_species: 5 },
];

function GroupHarness() {
  const selection = useProjectCropSelection(7, beanVarieties);
  const [started, setStarted] = useState(false);
  if (!started) return <button type="button" onClick={() => { selection.toggle(); setStarted(true); }}>start</button>;
  return (
    <ul>
      <CropBulkSelectionRow selection={selection} crop={null} groupCropIds={[11, 12]} groupLabel="Bohne">
        <span>Bohne</span>
      </CropBulkSelectionRow>
      <CropBulkSelectionRow selection={selection} crop={beanVarieties[0]}>
        <span>Blauhilde</span>
      </CropBulkSelectionRow>
    </ul>
  );
}

describe('CropBulkSelectionRow', () => {
  it('shows and changes the selection of a Kultur row without its own crop', async () => {
    const user = userEvent.setup();
    render(<GroupHarness />);
    await user.click(screen.getByRole('button', { name: 'start' }));
    const group = screen.getByRole('checkbox', { name: 'Bohne auswählen' });
    expect(group).not.toBeChecked();

    await user.click(screen.getByRole('checkbox', { name: 'Bohne (Blauhilde) auswählen' }));
    expect(group).toHaveAttribute('data-indeterminate', 'true');
    expect(group).toHaveAttribute('aria-checked', 'mixed');

    await user.click(group);
    expect(group).toBeChecked();
    expect(group).toHaveAttribute('data-indeterminate', 'false');

    await user.click(group);
    expect(group).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Bohne (Blauhilde) auswählen' })).not.toBeChecked();
  });
});

describe('PublicCropBatchActions', () => {
  it('uses the same bar with a tri-state checkbox and Importieren as main action', async () => {
    const user = userEvent.setup();
    const toggleVisible = vi.fn();
    const cancel = vi.fn();
    render(
      <PublicCropBatchActions
        batch={{
          controlsId: 'batch-controls',
          visibleParents: [{ id: 1 }, { id: 2 }],
          selectedVisible: 1,
          selection: { selected: new Map([[1, { id: 1 }]]) },
          toggleVisible,
          cancel,
          openPreview: vi.fn(),
        } as never}
      />,
    );
    const bar = screen.getByTestId('crop-selection-action-bar');
    const selectAll = within(bar).getByRole('checkbox', { name: 'Sichtbare Kulturen auswählen (2)' });
    expect(selectAll).toHaveAttribute('data-indeterminate', 'true');
    expect(within(bar).getByRole('status')).toHaveTextContent('1 ausgewählt');
    expect(within(bar).getByRole('button', { name: 'Importieren' })).toBeEnabled();
    expect(within(bar).queryByRole('button', { name: 'Löschen' })).not.toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: 'Weitere Aktionen' })).not.toBeInTheDocument();

    await user.click(selectAll);
    expect(toggleVisible).toHaveBeenCalledTimes(1);
    await user.click(within(bar).getByRole('button', { name: 'Auswahl abbrechen' }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
