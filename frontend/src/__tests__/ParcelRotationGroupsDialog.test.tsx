import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bed, Field } from '../api/types';
import { ParcelRotationGroupsDialog } from '../components/hierarchy/rotation/ParcelRotationGroupsDialog';
import { tooltipOf } from './helpers/disabledActionTooltip';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    parcelRotationAPI: {
      ...actual.parcelRotationAPI,
      create: mocks.create,
      update: mocks.update,
      remove: mocks.remove,
    },
  };
});

const FIELDS: Field[] = [
  { id: 10, name: 'Nord', location: 1 },
  { id: 11, name: 'Süd', location: 1 },
  { id: 12, name: 'Ost', location: 1 },
];

const BEDS: Bed[] = [
  { id: 101, name: 'N 1', field: 10 },
  { id: 102, name: 'N 2', field: 10 },
  { id: 201, name: 'S 1', field: 11 },
  { id: 202, name: 'S 2', field: 11 },
  { id: 301, name: 'O 1', field: 12 },
];

describe('ParcelRotationGroupsDialog (#2711)', () => {
  beforeEach(() => {
    mocks.create.mockReset();
    mocks.update.mockReset();
    mocks.remove.mockReset();
    mocks.create.mockResolvedValue({ data: { id: 1 } });
  });

  it('keeps Save enabled, shows all missing-field errors at once, focuses first invalid field, and submits on Enter', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onChanged = vi.fn();

    render(
      <ParcelRotationGroupsDialog
        groups={[]}
        fields={FIELDS}
        beds={BEDS}
        onClose={onClose}
        onChanged={onChanged}
      />,
    );

    const nameInput = screen.getByRole('textbox', { name: 'Gruppenname' });
    const addParcel = screen.getByRole('combobox', { name: 'Parzelle hinzufügen' });
    const saveButton = screen.getByRole('button', { name: 'Speichern' });

    expect(saveButton).toBeEnabled();
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Gib einen Gruppennamen ein.')).not.toBeInTheDocument();
    expect(screen.queryByText('Füge mindestens eine Parzelle hinzu.')).not.toBeInTheDocument();

    await user.click(saveButton);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput).toHaveAccessibleDescription('Gib einen Gruppennamen ein.');
    expect(screen.getByText('Füge mindestens eine Parzelle hinzu.')).toBeInTheDocument();
    expect(nameInput).toHaveFocus();

    await user.type(nameInput, 'Nord–Süd');
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Gib einen Gruppennamen ein.')).not.toBeInTheDocument();

    // Pressing Enter in the name input triggers the same validation and moves focus to the parcel select.
    await user.keyboard('{Enter}');
    expect(mocks.create).not.toHaveBeenCalled();
    expect(addParcel).toHaveFocus();

    await user.click(addParcel);
    await user.click(screen.getByRole('option', { name: 'Nord' }));
    expect(screen.queryByText('Füge mindestens eine Parzelle hinzu.')).not.toBeInTheDocument();

    await user.click(nameInput);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({
      name: 'Nord–Süd',
      parcels: [{ id: 10, bed_ids: [101, 102] }],
    }));
    expect(onChanged).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('saves groups with unequal bed counts without an error or warning alert', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onChanged = vi.fn();

    render(
      <ParcelRotationGroupsDialog
        groups={[]}
        fields={FIELDS}
        beds={BEDS}
        parcelId={10}
        onClose={onClose}
        onChanged={onChanged}
      />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Gruppenname' }), 'Gemischt');
    await user.click(screen.getByRole('combobox', { name: 'Parzelle hinzufügen' }));
    await user.click(screen.getByRole('option', { name: 'Ost' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const saveButton = screen.getByRole('button', { name: 'Speichern' });
    expect(saveButton).toBeEnabled();

    await user.click(saveButton);
    await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({
      name: 'Gemischt',
      parcels: [
        { id: 10, bed_ids: [101, 102] },
        { id: 12, bed_ids: [301] },
      ],
    }));
    expect(onChanged).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps Save disabled with an explanation when no parcels are available to add', async () => {
    const user = userEvent.setup();

    render(
      <ParcelRotationGroupsDialog
        groups={[]}
        fields={[]}
        beds={[]}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    const saveButton = screen.getByRole('button', { name: 'Speichern' });
    expect(saveButton).toBeDisabled();
    expect(await tooltipOf(user, saveButton)).toHaveTextContent(
      'Keine freien Parzellen für diese Rotationsgruppe verfügbar.',
    );
  });

  it('shows "Neue Gruppe" in the group field until a group is chosen (#3237)', () => {
    const group = {
      id: 1, name: 'Nord–Süd', valid: true,
      parcels: [
        { id: 10, name: 'Nord', beds: [] },
        { id: 11, name: 'Süd', beds: [] },
      ],
    };
    const props = { groups: [group], fields: FIELDS, beds: BEDS, onClose: vi.fn(), onChanged: vi.fn() };

    const { unmount } = render(<ParcelRotationGroupsDialog {...props} />);
    expect(screen.getByRole('combobox', { name: 'Rotationsgruppe' })).toHaveTextContent('Neue Gruppe');
    unmount();

    render(<ParcelRotationGroupsDialog {...props} parcelId={10} />);
    expect(screen.getByRole('combobox', { name: 'Rotationsgruppe' })).toHaveTextContent('Nord–Süd');
  });
});
