import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CropSpeciesChangeCreateDialog from '../components/CropSpeciesChangeCreateDialog';
import CropSpeciesChangeDialog from '../components/CropSpeciesChangeDialog';
import CropSpeciesChangesPanel from '../components/CropSpeciesChangesPanel';
import { decodeSpeciesChangeChoice, encodeSpeciesChangeChoice } from '../components/cropSpeciesChangeDisplay';
import type {
  CropSpeciesChange,
  CropSpeciesChangePreview,
  CropSpeciesChangePreviewEntry,
} from '../../api/types';

const speciesChangeApi = vi.hoisted(() => ({
  speciesChanges: vi.fn(),
  speciesChange: vi.fn(),
  createSpeciesChange: vi.fn(),
  speciesChangePreview: vi.fn(),
  setSpeciesChangeEntries: vi.fn(),
  commitSpeciesChange: vi.fn(),
  revertSpeciesChange: vi.fn(),
  cancelSpeciesChange: vi.fn(),
}));

const speciesApi = vi.hoisted(() => ({ list: vi.fn() }));
const snackbar = vi.hoisted(() => vi.fn());

vi.mock('../../utils/globalSnackbar', () => ({ showGlobalSnackbar: snackbar }));

vi.mock('../../api/api', async () => {
  const actual = await vi.importActual<typeof import('../../api/api')>('../../api/api');
  return {
    ...actual,
    publicCropAPI: { ...actual.publicCropAPI, ...speciesChangeApi },
    cropSpeciesAPI: { ...actual.cropSpeciesAPI, ...speciesApi },
  };
});

const SALAT = { id: 1, name: 'Salat', display_name: 'Salat', status: 'published' as const };
const KOPF = { id: 2, name: 'Kopfsalat', display_name: 'Kopfsalat', status: 'published' as const };
const ROEMER = { id: 3, name: 'Römersalat', display_name: 'Römersalat', status: 'published' as const };

const change = (overrides: Partial<CropSpeciesChange> = {}): CropSpeciesChange => ({
  id: 9,
  change_type: 'split',
  status: 'draft',
  reason: 'Kopf- und Römersalat sind eigene Kulturarten.',
  input_species: [SALAT],
  output_species: [KOPF, ROEMER],
  created_by: 'Mira',
  committed_by: null,
  reverted_by: null,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T10:00:00Z',
  committed_at: null,
  reverted_at: null,
  entry_counts: { move: 1, unmapped: 1 },
  ...overrides,
});

const entry = (overrides: Partial<CropSpeciesChangePreviewEntry> = {}): CropSpeciesChangePreviewEntry => ({
  id: 100,
  public_crop_id: 50,
  status: 'published',
  is_general: false,
  display_name: 'Salat (Little Gem)',
  new_display_name: 'Römersalat (Little Gem)',
  crop_species_id: 1,
  action: '',
  target_species_id: null,
  suggested_species_id: 3,
  general_entry_after: null,
  conflicting_public_crop_id: null,
  imported_crop_count: 4,
  imported_project_count: 3,
  source_crop: null,
  pending_proposal_count: 0,
  has_parked_species_correction: false,
  ...overrides,
});

const preview = (overrides: Partial<CropSpeciesChangePreview> = {}): CropSpeciesChangePreview => ({
  change_id: 9,
  status: 'draft',
  input_species: [SALAT],
  output_species: [KOPF, ROEMER],
  entries: [entry()],
  totals: {
    entries: 1, moved: 0, withdrawn: 0, kept: 0, unmapped: 1, drafts: 0,
    imported_crops: 4, source_crops: 0, projects: 3, pending_proposals: 0,
  },
  blockers: [{ code: 'unmapped_entry', public_crop_id: 50 }],
  can_commit: false,
  ...overrides,
});

const renderDialog = () => render(
  <CropSpeciesChangeDialog changeId={9} formatDate={(value) => value ?? ''} onClose={vi.fn()} onChanged={vi.fn()} />,
);

beforeEach(() => {
  Object.values(speciesChangeApi).forEach((mock) => mock.mockReset());
});

describe('crop species change mapping values', () => {
  it('round-trips a move with its target and the plain actions', () => {
    expect(encodeSpeciesChangeChoice('move', 3)).toBe('move:3');
    expect(decodeSpeciesChangeChoice(50, 'move:3')).toEqual({ public_crop: 50, action: 'move', target_species: 3 });
    expect(decodeSpeciesChangeChoice(50, 'withdraw')).toEqual({ public_crop: 50, action: 'withdraw', target_species: null });
    expect(encodeSpeciesChangeChoice('', null)).toBe('');
  });
});

describe('CropSpeciesChangeDialog (#2762)', () => {
  it('names what blocks a draft and offers the suggested crop species', async () => {
    speciesChangeApi.speciesChange.mockResolvedValue({ data: change() });
    speciesChangeApi.speciesChangePreview.mockResolvedValue({ data: preview() });

    renderDialog();

    const blockers = await screen.findByTestId('crop-species-change-blockers');
    expect(within(blockers).getByText('„Salat (Little Gem)“ ist noch nicht zugeordnet.')).toBeInTheDocument();
    expect(screen.getByText('Vorschlag: Römersalat')).toBeInTheDocument();
    expect(screen.getByText('4-mal in Projekte importiert.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ausführen' })).toBeDisabled();
  });

  it('saves the mapping before it can be applied, then applies it after confirmation', async () => {
    const user = userEvent.setup();
    speciesChangeApi.speciesChange.mockResolvedValue({ data: change() });
    speciesChangeApi.speciesChangePreview.mockResolvedValue({ data: preview() });
    const mapped = preview({
      entries: [entry({ action: 'move', target_species_id: 3 })],
      totals: { ...preview().totals, moved: 1, unmapped: 0 },
      blockers: [],
      can_commit: true,
    });
    speciesChangeApi.setSpeciesChangeEntries.mockResolvedValue({ data: mapped });
    speciesChangeApi.commitSpeciesChange.mockResolvedValue({ data: change({ status: 'committed' }) });

    renderDialog();

    await user.click(await screen.findByRole('combobox', { name: 'Zuordnung' }));
    await user.click(screen.getByRole('option', { name: 'Zu „Römersalat“ verschieben' }));
    // The preview still describes the stored mapping until it is saved.
    expect(screen.getByRole('button', { name: 'Ausführen' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Zuordnung speichern' }));
    expect(speciesChangeApi.setSpeciesChangeEntries).toHaveBeenCalledWith(9, [
      { public_crop: 50, action: 'move', target_species: 3 },
    ]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ausführen' })).toBeEnabled());
    expect(screen.queryByTestId('crop-species-change-blockers')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ausführen' }));
    const confirm = await screen.findByRole('dialog', { name: 'Kulturart-Änderung ausführen?' });
    expect(within(confirm).getByText(/Betroffene Projekte \(3\) werden benachrichtigt/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Ausführen' }));

    await waitFor(() => expect(speciesChangeApi.commitSpeciesChange).toHaveBeenCalledWith(9));
  });

  it('tells the moderator that committing a swap switches linked crops automatically', async () => {
    const user = userEvent.setup();
    speciesChangeApi.speciesChange.mockResolvedValue({
      data: change({ change_type: 'swap', output_species: [KOPF] }),
    });
    speciesChangeApi.speciesChangePreview.mockResolvedValue({
      data: preview({
        output_species: [KOPF],
        entries: [entry({ action: 'move', target_species_id: 2, suggested_species_id: 2 })],
        totals: { ...preview().totals, moved: 1, unmapped: 0 },
        blockers: [],
        can_commit: true,
      }),
    });

    renderDialog();

    expect(await screen.findByText(/Beim Ersetzen werden ihre verknüpften Kulturen automatisch umgestellt/))
      .toBeInTheDocument();
    expect(screen.queryByText(/Deren Kulturen behalten ihre Kulturart/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ausführen' }));
    const confirm = await screen.findByRole('dialog', { name: 'Kulturart-Änderung ausführen?' });
    expect(within(confirm).getByText(
      /verknüpfte Kulturen werden automatisch umgestellt, außer in Projekten, die Änderungen zuerst bestätigen/,
    )).toBeInTheDocument();
  });

  it('does not offer to keep an entry on the crop species a swap retires (#2762)', async () => {
    const user = userEvent.setup();
    speciesChangeApi.speciesChange.mockResolvedValue({
      data: change({ change_type: 'swap', output_species: [KOPF] }),
    });
    speciesChangeApi.speciesChangePreview.mockResolvedValue({
      data: preview({
        output_species: [KOPF],
        entries: [entry({ action: 'move', target_species_id: 2 })],
        blockers: [],
        can_commit: true,
      }),
    });

    renderDialog();

    await user.click(await screen.findByRole('combobox', { name: 'Zuordnung' }));
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['Zu „Kopfsalat“ verschieben', 'Aus der Bibliothek entfernen']);
  });

  it('explains why an older draft cannot keep an entry on a retired species', async () => {
    speciesChangeApi.speciesChange.mockResolvedValue({
      data: change({ change_type: 'swap', output_species: [KOPF] }),
    });
    speciesChangeApi.speciesChangePreview.mockResolvedValue({
      data: preview({
        output_species: [KOPF],
        entries: [entry({ action: 'keep' })],
        blockers: [{ code: 'kept_on_retired_species', public_crop_id: 50, species_id: 1 }],
      }),
    });

    renderDialog();

    const blockers = await screen.findByTestId('crop-species-change-blockers');
    expect(within(blockers).getByText(
      '„Salat (Little Gem)“ kann nicht bei „Salat“ bleiben, weil diese Kulturart danach nicht mehr wählbar ist. '
      + 'Verschiebe den Eintrag oder entferne ihn aus der Bibliothek.',
    )).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Zuordnung' })).toHaveTextContent('Bei „Salat“ belassen');
  });

  it('names the entry when saving a mapping that keeps it on a retired species is refused (#2762)', async () => {
    const user = userEvent.setup();
    speciesChangeApi.speciesChange.mockResolvedValue({ data: change({ change_type: 'swap', output_species: [KOPF] }) });
    speciesChangeApi.speciesChangePreview.mockResolvedValue({
      data: preview({ output_species: [KOPF], entries: [entry({ action: 'move', target_species_id: 2 })], blockers: [] }),
    });
    speciesChangeApi.setSpeciesChangeEntries.mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { code: 'keep_on_retired_species', public_crop_id: 50 } },
    });

    renderDialog();
    await user.click(await screen.findByRole('combobox', { name: 'Zuordnung' }));
    await user.click(screen.getByRole('option', { name: 'Aus der Bibliothek entfernen' }));
    await user.click(screen.getByRole('button', { name: 'Zuordnung speichern' }));

    await waitFor(() => expect(snackbar).toHaveBeenCalledWith({
      message: '„Salat (Little Gem)“ kann nicht bei „Salat“ bleiben, weil diese Kulturart danach nicht mehr wählbar ist. '
        + 'Verschiebe den Eintrag oder entferne ihn aus der Bibliothek.',
      severity: 'error',
    }));
  });

  it('keeps a committed change from being reverted once its entries were edited', async () => {
    speciesChangeApi.speciesChange.mockResolvedValue({
      data: change({
        status: 'committed',
        committed_by: 'Mira',
        committed_at: '2026-12-02T10:00:00Z',
        revert_blockers: [{ code: 'entry_edited_since', public_crop_id: 50 }],
      }),
    });
    speciesChangeApi.speciesChangePreview.mockResolvedValue({
      data: preview({
        status: 'committed',
        entries: [entry({ action: 'move', target_species_id: 3, crop_species_id: 3 })],
        blockers: [],
      }),
    });

    renderDialog();

    const blockers = await screen.findByTestId('crop-species-change-revert-blockers');
    expect(within(blockers).getByText('„Salat (Little Gem)“ wurde seit der Ausführung geändert.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rückgängig machen' })).toBeDisabled();
    expect(screen.queryByRole('combobox', { name: 'Zuordnung' })).not.toBeInTheDocument();
  });
});

describe('CropSpeciesChangesPanel (#2762)', () => {
  it('lists the changes with their kind, status and species', async () => {
    speciesChangeApi.speciesChanges.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [change()] },
    });

    render(<CropSpeciesChangesPanel formatDate={() => '01.12.2026'} />);

    const row = await screen.findByTestId('crop-species-change-9');
    expect(within(row).getByText('Aufteilen')).toBeInTheDocument();
    expect(within(row).getByText('Entwurf')).toBeInTheDocument();
    expect(within(row).getByText('Salat → Kopfsalat, Römersalat')).toBeInTheDocument();
    expect(within(row).getByText('01.12.2026 · 2 Einträge')).toBeInTheDocument();
  });
});

describe('CropSpeciesChangeCreateDialog (#2762)', () => {
  it('asks for the species each kind of change needs before creating a draft', async () => {
    const user = userEvent.setup();
    speciesApi.list.mockResolvedValue({ data: { count: 3, next: null, previous: null, results: [SALAT, KOPF, ROEMER] } });
    const onCreated = vi.fn();

    render(<CropSpeciesChangeCreateDialog onClose={vi.fn()} onCreated={onCreated} />);

    await user.click(screen.getByRole('button', { name: 'Entwurf anlegen' }));
    expect(screen.getByText('Wähle eine bisherige Kulturart.')).toBeInTheDocument();
    expect(screen.getByText('Wähle mindestens zwei neue Kulturarten.')).toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: /Zusammenführen/ }));
    expect(screen.getByRole('combobox', { name: 'Bisherige Kulturarten' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Neue Kulturart' })).toBeInTheDocument();
    expect(speciesChangeApi.createSpeciesChange).not.toHaveBeenCalled();
  });
});
