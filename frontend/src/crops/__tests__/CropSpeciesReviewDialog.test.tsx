import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CropSpeciesReviewItem, CropSpeciesReviewOption } from '../../api/types';
import CropSpeciesReviewDialog from '../speciesReview/CropSpeciesReviewDialog';
import {
  applyAllSuggestions,
  buildDecisions,
  initialReviewState,
  rowError,
} from '../speciesReview/speciesReviewModel';

const reviewApi = vi.hoisted(() => ({
  speciesReview: vi.fn(),
  speciesReviewOption: vi.fn(),
  applySpeciesReview: vi.fn(),
}));

vi.mock('../../api/api', async () => {
  const actual = await vi.importActual<typeof import('../../api/api')>('../../api/api');
  return { ...actual, cropAPI: { ...actual.cropAPI, ...reviewApi } };
});

const SALAT = { id: 1, display_name: 'Salat', rename_to: 'Salat' };
const ROEMER = { id: 3, display_name: 'Römersalat', rename_to: 'Römersalat' };
const KOPF = { id: 2, display_name: 'Kopfsalat', rename_to: 'Kopfsalat' };

const option = (overrides: Partial<CropSpeciesReviewOption> = {}): CropSpeciesReviewOption => ({
  species: ROEMER,
  new_display_name: 'Römersalat (Little Gem)',
  rename_conflict: false,
  general_crop: { name: 'Römersalat', source: 'library' },
  changed_values: [],
  blocked_reason: null,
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
  library_entry: { id: 50, display_name: 'Römersalat (Little Gem)' },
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
  library_entry: { id: 49, display_name: 'Salat' },
  suggested_species_id: null,
  options: [
    option({ species: KOPF, new_display_name: 'Kopfsalat', general_crop: null }),
    option({ new_display_name: 'Römersalat', general_crop: null }),
  ],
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
      { crop_id: 41, action: 'keep' },
      { crop_id: 40, action: 'apply', species_id: 2, rename: false, variety_ids: [43] },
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
    expect(rowError(items[0], { ...state[41], choice: 'other' })).toBe('chooseSpecies');
    expect(rowError(items[0], { ...state[41], choice: 'other', otherOption: option({ blocked_reason: 'invalid_specific_properties' }) }))
      .toBe('blocked');
    expect(rowError(items[0], { ...state[41], choice: 'keep' })).toBeNull();
  });
});

describe('CropSpeciesReviewDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reviewApi.speciesReview.mockResolvedValue({ data: { items: [item(), GENERAL] } });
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
        { crop_id: 41, action: 'apply', species_id: 3, rename: true, variety_ids: [] },
        { crop_id: 40, action: 'keep' },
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
    await choose(user, 40, /Zu Kopfsalat wechseln/);
    const row = screen.getByTestId('species-review-row-40');
    await user.click(within(row).getByRole('checkbox', { name: /Sorten mitnehmen: Salat \(Maikönig\)/ }));
    await user.click(screen.getByRole('button', { name: 'Anwenden' }));

    await waitFor(() => expect(reviewApi.applySpeciesReview).toHaveBeenCalled());
    expect(reviewApi.applySpeciesReview.mock.calls[0][0].decisions).toEqual([
      { crop_id: 40, action: 'apply', species_id: 2, rename: true, variety_ids: [] },
    ]);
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
