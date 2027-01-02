import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CropSpeciesReviewItem, CropSpeciesReviewOption } from '../../api/types';
import { mockPopupLayout } from '../../test-utils/mockPopupLayout';
import CropSpeciesReviewDialog from '../speciesReview/CropSpeciesReviewDialog';
import {
  applyAllSuggestions,
  buildDecisions,
  initialReviewState,
  rowError,
} from '../speciesReview/speciesReviewModel';

const speciesApi = vi.hoisted(() => ({ list: vi.fn() }));
const reviewApi = vi.hoisted(() => ({
  speciesReview: vi.fn(),
  speciesReviewOption: vi.fn(),
  applySpeciesReview: vi.fn(),
}));

vi.mock('../../api/api', async () => {
  const actual = await vi.importActual<typeof import('../../api/api')>('../../api/api');
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, ...reviewApi },
    cropSpeciesAPI: { ...actual.cropSpeciesAPI, ...speciesApi },
  };
});

const SALAT = { id: 1, display_name: 'Salat', rename_to: 'Salat' };
const ROEMER = { id: 3, display_name: 'Römersalat', rename_to: 'Römersalat' };
const KOPF = { id: 2, display_name: 'Kopfsalat', rename_to: 'Kopfsalat' };
const EISBERG = { id: 4, display_name: 'Eisbergsalat' };
const PFLUECK = { id: 5, display_name: 'Pflücksalat' };

const option = (overrides: Partial<CropSpeciesReviewOption> = {}): CropSpeciesReviewOption => ({
  species: ROEMER,
  new_display_name: 'Römersalat (Little Gem)',
  rename_conflict: false,
  general_crop: { name: 'Römersalat', source: 'library' },
  changed_values: [],
  blocked_reason: null,
  left_behind_varieties: [],
  ...overrides,
});

const item = (overrides: Partial<CropSpeciesReviewItem> = {}): CropSpeciesReviewItem => ({
  crop_id: 41,
  name: 'Salat',
  variety: 'Little Gem',
  display_name: 'Salat (Little Gem)',
  is_variety: true,
  crop_species: SALAT,
  kind: 'moved',
  change_id: 9,
  change_type: 'split',
  library_entry: { id: 50, display_name: 'Römersalat (Little Gem)', crop_species_id: 3 },
  suggested_species_id: 3,
  options: [option(), option({ species: KOPF, new_display_name: 'Kopfsalat (Little Gem)', general_crop: null })],
  group_varieties: [],
  ...overrides,
});

const GENERAL = item({
  crop_id: 40,
  name: 'Salat',
  variety: '',
  display_name: 'Salat',
  is_variety: false,
  kind: 'withdrawn',
  library_entry: { id: 49, display_name: 'Salat', crop_species_id: 1 },
  suggested_species_id: null,
  options: [KOPF, ROEMER].map((species) => option({
    species,
    new_display_name: species.display_name,
    general_crop: null,
    left_behind_varieties: [{
      crop_id: 41,
      display_name: 'Salat (Little Gem)',
      changed_values: [{ field: 'growth_duration_pre_cultivation_days', old_value: 60, new_value: null }],
    }],
  })),
  group_varieties: [{ crop_id: 43, display_name: 'Salat (Maikönig)' }],
});

const conflict = (code: string, cropId?: number) => new AxiosError('conflict', '409', undefined, undefined, {
  status: 409,
  statusText: 'Conflict',
  headers: {},
  config: { headers: new AxiosHeaders() },
  data: { code, detail: 'conflict', ...(cropId ? { crop_id: cropId } : {}) },
});

const renderDialog = () => {
  const onApplied = vi.fn();
  const onClose = vi.fn();
  render(<CropSpeciesReviewDialog projectId={7} onClose={onClose} onApplied={onApplied} />);
  return { onApplied, onClose };
};

const choose = async (user: ReturnType<typeof userEvent.setup>, cropId: number, label: RegExp) => {
  const row = await screen.findByTestId(`species-review-row-${cropId}`);
  await user.click(within(row).getByRole('combobox', { name: 'Entscheidung' }));
  await user.click(await screen.findByRole('option', { name: label }));
};

describe('speciesReviewModel', () => {
  it('applies every unblocked suggestion and leaves rows without one undecided', () => {
    const blocked = item({
      crop_id: 42,
      options: [option({ blocked_reason: 'general_crop_exists' })],
    });
    const items = [item(), GENERAL, blocked];
    const state = applyAllSuggestions(items, initialReviewState(items));

    expect(state[41].choice).toBe('species:3');
    expect(state[40].choice).toBe('');
    expect(state[42].choice).toBe('');
  });

  it('builds decisions only for decided rows and takes the shown varieties along', () => {
    const items = [item(), GENERAL];
    const state = initialReviewState(items);
    state[41] = { ...state[41], choice: 'keep' };
    state[40] = { ...state[40], choice: 'species:2', rename: false };

    expect(buildDecisions(items, state)).toEqual([
      { crop_id: 41, action: 'keep', expected_entry_species_id: 3 },
      {
        crop_id: 40, action: 'apply', expected_entry_species_id: 1, species_id: 2, rename: false, variety_ids: [43],
      },
    ]);
  });

  it('never asks to rename into a name the project already uses', () => {
    const conflicting = item({ options: [option({ rename_conflict: true })] });
    const state = initialReviewState([conflicting]);
    state[41] = { ...state[41], choice: 'species:3' };

    expect(buildDecisions([conflicting], state)[0]).toMatchObject({ rename: false, variety_ids: [] });
  });

  it('flags "another species" without a species and blocked options', () => {
    const items = [item()];
    const state = initialReviewState(items);
    expect(rowError(items[0], { ...state[41], choice: 'other' }, state)).toBe('chooseSpecies');
    expect(rowError(
      items[0],
      { ...state[41], choice: 'other', otherOption: option({ blocked_reason: 'invalid_specific_properties' }) },
      state,
    )).toBe('blocked');
    expect(rowError(items[0], { ...state[41], choice: 'keep' }, state)).toBeNull();
  });

  it('holds a general crop back while a reviewed variety it leaves behind is undecided', () => {
    const items = [item(), GENERAL];
    const state = initialReviewState(items);
    state[40] = { ...state[40], choice: 'species:2' };

    expect(rowError(GENERAL, state[40], state)).toBe('groupUndecided');
    state[41] = { ...state[41], choice: 'keep' };
    expect(rowError(GENERAL, state[40], state)).toBeNull();
    state[41] = { ...state[41], choice: 'other' };
    expect(rowError(GENERAL, state[40], state)).toBeNull();
  });
});

describe('CropSpeciesReviewDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPopupLayout();
    reviewApi.speciesReview.mockResolvedValue({ data: { items: [item(), GENERAL] } });
    speciesApi.list.mockResolvedValue({
      data: {
        count: 2,
        next: null,
        previous: null,
        results: [EISBERG, PFLUECK].map((species) => ({
          ...species, name: species.display_name, status: 'published' as const, search_names: [species.display_name],
        })),
      },
    });
    reviewApi.applySpeciesReview.mockResolvedValue({
      data: { batch_id: 77, applied_count: 1, kept_count: 1, moved_variety_count: 0, created_general_count: 1 },
    });
  });

  it('shows what the library did and what applying the suggestion changes', async () => {
    renderDialog();
    const row = await screen.findByTestId('species-review-row-41');

    expect(within(row).getByText('Kulturart: Salat')).toBeInTheDocument();
    expect(within(row).getByText('In der Kulturbibliothek steht „Römersalat (Little Gem)“ jetzt unter Römersalat.'))
      .toBeInTheDocument();
    expect(screen.getByText(/Wiederherstellungspunkt/)).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Alle Vorschläge übernehmen' }));

    expect(within(row).getByText('Erbt danach von „Römersalat“, das aus der Kulturbibliothek übernommen wird.'))
      .toBeInTheDocument();
    expect(within(row).getByRole('checkbox', { name: 'Umbenennen in „Römersalat (Little Gem)“' })).toBeChecked();
  });

  it('applies the decided rows as one request and leaves undecided rows waiting', async () => {
    const user = userEvent.setup();
    const { onApplied } = renderDialog();
    await choose(user, 41, /Vorschlag: zu Römersalat wechseln/);
    await choose(user, 40, /Beibehalten \(Salat\)/);
    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    await waitFor(() => expect(onApplied).toHaveBeenCalledWith(expect.objectContaining({ batch_id: 77 })));
    const payload = reviewApi.applySpeciesReview.mock.calls[0][0];
    expect(payload).toMatchObject({
      expected_project_id: 7,
      decisions: [
        {
          crop_id: 41, action: 'apply', expected_entry_species_id: 3, species_id: 3, rename: true, variety_ids: [],
        },
        { crop_id: 40, action: 'keep', expected_entry_species_id: 1 },
      ],
    });
    expect(payload.request_id).toEqual(expect.any(String));
  });

  it('keeps the submit enabled and explains a missing decision on submit', async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByTestId('species-review-row-41');
    const submit = screen.getByRole('button', { name: 'Anwenden' });

    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(await screen.findByText('Triff mindestens eine Entscheidung.')).toBeInTheDocument();
    expect(reviewApi.applySpeciesReview).not.toHaveBeenCalled();
  });

  it('moves the shown varieties along with a general crop unless unticked', async () => {
    const user = userEvent.setup();
    renderDialog();
    await choose(user, 41, /Beibehalten/);
    await choose(user, 40, /Zu Kopfsalat wechseln/);
    const row = screen.getByTestId('species-review-row-40');
    await user.click(within(row).getByRole('checkbox', { name: /Sorten mitnehmen: Salat \(Maikönig\)/ }));
    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    await waitFor(() => expect(reviewApi.applySpeciesReview).toHaveBeenCalled());
    expect(reviewApi.applySpeciesReview.mock.calls[0][0].decisions).toEqual([
      { crop_id: 41, action: 'keep', expected_entry_species_id: 3 },
      {
        crop_id: 40, action: 'apply', expected_entry_species_id: 1, species_id: 2, rename: true, variety_ids: [],
      },
    ]);
  });

  it('warns about reviewed varieties a general crop leaves behind and asks to decide on them', async () => {
    const user = userEvent.setup();
    renderDialog();
    await choose(user, 40, /Zu Kopfsalat wechseln/);
    const warning = screen.getByTestId('species-review-left-behind-40');

    expect(within(warning).getByText(
      'Diese Sorten bleiben bei Salat und erben dann nicht mehr von dieser Kultur: Salat (Little Gem)',
    )).toBeInTheDocument();
    expect(within(warning).getByText(/^Salat \(Little Gem\): /)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    expect(within(warning).getByText(/Entscheide auch über diese Sorten/)).toBeInTheDocument();
    expect(reviewApi.applySpeciesReview).not.toHaveBeenCalled();
  });

  it('names a variety moved along with its general crop in a conflict', async () => {
    const user = userEvent.setup();
    reviewApi.applySpeciesReview.mockRejectedValueOnce(conflict('species_review_identity_conflict', 43));
    renderDialog();
    await choose(user, 41, /Beibehalten/);
    await choose(user, 40, /Zu Kopfsalat wechseln/);
    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    expect(await screen.findByText('„Salat (Maikönig)“ kollidiert mit einer anderen Kultur des Projekts.'))
      .toBeInTheDocument();
  });

  it('falls back to the generic message for a crop it does not know', async () => {
    const user = userEvent.setup();
    reviewApi.applySpeciesReview.mockRejectedValueOnce(conflict('species_review_identity_conflict', 999));
    renderDialog();
    await choose(user, 41, /Vorschlag/);
    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    expect(await screen.findByText('Die Entscheidungen konnten nicht angewendet werden.')).toBeInTheDocument();
  });

  it('keeps the species picked last when an earlier preview answers later', async () => {
    const user = userEvent.setup();
    const pending = new Map<number, (value: { data: CropSpeciesReviewOption }) => void>();
    reviewApi.speciesReviewOption.mockImplementation((_cropId: number, speciesId: number) => (
      new Promise((resolve) => { pending.set(speciesId, resolve); })
    ));
    renderDialog();
    await choose(user, 41, /Andere Kulturart wählen/);
    const row = screen.getByTestId('species-review-row-41');
    const picker = await within(row).findByRole('combobox', { name: 'Kulturart' });

    await user.click(picker);
    await user.type(picker, 'Eisberg');
    await user.click(await screen.findByRole('option', { name: /Eisbergsalat/ }));
    await user.clear(picker);
    await user.type(picker, 'Pflück');
    await user.click(await screen.findByRole('option', { name: /Pflücksalat/ }));
    await waitFor(() => expect(pending.size).toBe(2));

    pending.get(PFLUECK.id)!({ data: option({
      species: { ...PFLUECK, rename_to: 'Pflücksalat' }, new_display_name: 'Pflücksalat (Little Gem)',
    }) });
    expect(await within(row).findByText('Umbenennen in „Pflücksalat (Little Gem)“')).toBeInTheDocument();
    pending.get(EISBERG.id)!({ data: option({
      species: { ...EISBERG, rename_to: 'Eisbergsalat' }, new_display_name: 'Eisbergsalat (Little Gem)',
    }) });

    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(within(row).getByText('Umbenennen in „Pflücksalat (Little Gem)“')).toBeInTheDocument();
    expect(within(row).queryByText(/Eisbergsalat \(Little Gem\)/)).not.toBeInTheDocument();
  });

  it('reloads the review when it changed in the meantime', async () => {
    const user = userEvent.setup();
    reviewApi.applySpeciesReview.mockRejectedValueOnce(conflict('species_review_stale'));
    renderDialog();
    await choose(user, 41, /Beibehalten/);
    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    expect(await screen.findByText('Die Prüfung hat sich inzwischen geändert und wurde neu geladen.')).toBeInTheDocument();
    expect(reviewApi.speciesReview).toHaveBeenCalledTimes(2);
  });

  it('names the crop whose new name clashes', async () => {
    const user = userEvent.setup();
    reviewApi.applySpeciesReview.mockRejectedValueOnce(conflict('species_review_identity_conflict', 41));
    renderDialog();
    await choose(user, 41, /Vorschlag/);
    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    expect(await screen.findByText('„Salat (Little Gem)“ kollidiert mit einer anderen Kultur des Projekts.'))
      .toBeInTheDocument();
  });

  it('guides to the next step when nothing waits for a decision', async () => {
    reviewApi.speciesReview.mockResolvedValue({ data: { items: [] } });
    renderDialog();

    expect(await screen.findByText('Keine Kultur wartet auf eine Entscheidung.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Anwenden' })).not.toBeInTheDocument();
  });
});
