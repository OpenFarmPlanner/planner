import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ExistingCropLinkDialog, type CropLinkCandidate } from '../crops/ExistingCropLinkDialog';
import { preselectedImportTarget } from '../crops/importTargetPreselection';
import type { PublicCrop } from '../api/types';
import i18n from '../i18n';

const { preview, link, copy, importNew } = vi.hoisted(() => ({ preview: vi.fn(), link: vi.fn(), copy: vi.fn(), importNew: vi.fn() }));
vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return { ...actual,
    cropAPI: { ...actual.cropAPI, publicSyncPreview: preview, linkPublicCrop: link, copyPublicCrop: copy },
    publicCropAPI: { ...actual.publicCropAPI, importToProject: importNew },
  };
});
const t = i18n.getFixedT('de', 'crops');
const publicCrop = { id: 77, name: 'Tomato', variety: '', version: 4 } as PublicCrop;
const candidate: CropLinkCandidate = { id: 1, name: 'Tomato', variety: '', source_public_crop: null, species_match: true };
const button = (mode: 'copy' | 'link' = 'link') => screen.getByRole('button', { name: t(`library.importDecision.${mode}`) });
const contribution = { pushFields: [], acceptedPublicLibraryTerms: false };

const nameOnly: CropLinkCandidate = { id: 5, name: 'Paradeiser', variety: '', source_public_crop: null, species_match: false };

function setup(candidates = [candidate], termsAlreadyAccepted = true, entry = publicCrop) {
  const onLinked = vi.fn();
  const onClose = vi.fn();
  render(<MemoryRouter><ExistingCropLinkDialog publicCrop={entry} candidates={candidates}
    termsAlreadyAccepted={termsAlreadyAccepted} onClose={onClose} onLinked={onLinked} /></MemoryRouter>);
  return { onLinked, onClose };
}

describe('ExistingCropLinkDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.setItem('activeProjectId', '42');
    preview.mockResolvedValue({ data: { public_version: 4, crop_updated_at: '2026-11-14T12:00:00Z', changes: [
      { field: 'growth_duration_pre_cultivation_days', local_value: 90, public_value: 80, pushable: true, pinnable: true },
      { field: 'notes', local_value: 'Private notes', public_value: '', pushable: true, pinnable: true },
    ] } });
    link.mockResolvedValue({ data: { id: 1, name: 'Tomato' } });
    copy.mockResolvedValue({ data: { id: 1, name: 'Tomato' } });
    importNew.mockResolvedValue({ data: { crop: { id: 3, name: 'Tomato' } } });
  });

  it('explains one stable match and defaults to linking without sharing private values', async () => {
    const { onLinked } = setup();
    expect(screen.getByRole('combobox')).toHaveTextContent('Tomato');
    expect(screen.getByText(t('library.importDecision.existing'))).toBeVisible();
    expect(screen.getByText(t('library.importDecision.linkHelp'))).toBeVisible();
    expect(screen.getAllByRole('radio')[0]).toHaveAccessibleName(t('library.importDecision.link'));
    expect(screen.getAllByRole('radio')[0]).toBeChecked();
    await waitFor(() => expect(button()).toBeEnabled());
    expect(copy).not.toHaveBeenCalled();
    fireEvent.click(button());
    await waitFor(() => expect(link).toHaveBeenCalledWith(1, 77, ['growth_duration_pre_cultivation_days'], 4, '2026-11-14T12:00:00Z', ['notes'], contribution));
    expect(onLinked).toHaveBeenCalledWith({ id: 1, name: 'Tomato' });
    expect(copy).not.toHaveBeenCalled();
    expect(screen.getByTestId('public-crop-sync-local-info')).toBeInTheDocument();
  });

  it('offers linking with the existing third local-only column and pin behavior', async () => {
    setup();
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.link') }));
    await waitFor(() => expect(button('link')).toBeEnabled());
    const notes = await screen.findByTestId('public-crop-sync-row-notes');
    fireEvent.click(notes.querySelector('input[value="local"]')!);
    expect(screen.getByTestId('public-crop-sync-local-info')).toBeInTheDocument();
    fireEvent.click(button('link'));
    await waitFor(() => expect(link).toHaveBeenCalledWith(1, 77, ['growth_duration_pre_cultivation_days'], 4, '2026-11-14T12:00:00Z', ['notes'], contribution));
    expect(copy).not.toHaveBeenCalled();
  });

  it.each(['link', 'copy'] as const)('says how many own values a %s import replaces (#3476)', async (mode) => {
    preview.mockResolvedValue({ data: { public_version: 4, crop_updated_at: '2026-11-14T12:00:00Z', changes: [
      { field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 90, pushable: true, pinnable: true },
      { field: 'harvest_duration_days', local_value: 20, public_value: 25, pushable: true, pinnable: true, local_inherited: true },
      { field: 'propagation_duration_days', local_value: null, public_value: 14, pushable: false, pinnable: false },
    ] } });
    setup();
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(screen.getByRole('radio', { name: t(`library.importDecision.${mode}`) }));
    const summary = screen.getByTestId('public-crop-sync-summary');
    expect(summary).toHaveTextContent('3 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.');

    const row = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    fireEvent.click(row.querySelector(`input[value="${mode === 'copy' ? 'mine' : 'local'}"]`)!);

    expect(summary).not.toHaveTextContent('davon ersetz');
  });

  it('offers the modes only once the preview has loaded and keeps a choice made then (#2951)', async () => {
    const loaded = await preview();
    let resolvePreview!: (value: unknown) => void;
    preview.mockReturnValue(new Promise(resolve => { resolvePreview = resolve; }));
    setup();
    const linkRadio = screen.getByRole('radio', { name: t('library.importDecision.link') });
    const copyRadio = screen.getByRole('radio', { name: t('library.importDecision.copy') });
    expect(screen.getByRole('status')).toHaveTextContent(t('library.sync.loading'));
    expect(linkRadio).toBeDisabled();
    expect(copyRadio).toBeDisabled();
    await act(async () => resolvePreview(loaded));
    expect(linkRadio).toBeEnabled();
    expect(copyRadio).toBeEnabled();
    fireEvent.click(copyRadio);
    expect(copyRadio).toBeChecked();
    expect(button('copy')).toBeEnabled();
  });

  it('offers the modes again when the preview cannot be loaded (#2951)', async () => {
    preview.mockRejectedValue(new Error('offline'));
    setup();
    expect(await screen.findByText(t('library.sync.loadError'))).toBeVisible();
    expect(screen.getByRole('radio', { name: t('library.importDecision.link') })).toBeEnabled();
    expect(screen.getByRole('radio', { name: t('library.importDecision.copy') })).toBeEnabled();
  });

  it('requires an explicit target for multiple candidates', async () => {
    setup([candidate, { ...candidate, id: 2, name: 'Another Tomato' }]);
    expect(screen.getByText(t('library.importDecision.chooseExisting'))).toBeVisible();
    expect(preview).not.toHaveBeenCalled();
    expect(button()).toBeEnabled();
    fireEvent.click(button());
    expect(link).not.toHaveBeenCalled();
    const targetCombobox = screen.getByRole('combobox');
    expect(targetCombobox).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(t('library.importDecision.targetRequired'))).toBeVisible();
    await waitFor(() => expect(targetCombobox).toHaveFocus());
    fireEvent.mouseDown(targetCombobox);
    fireEvent.click(await screen.findByRole('option', { name: 'Another Tomato' }));
    expect(screen.queryByText(t('library.importDecision.targetRequired'))).not.toBeInTheDocument();
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(button());
    await waitFor(() => expect(link).toHaveBeenCalledWith(2, 77, ['growth_duration_pre_cultivation_days'], 4, '2026-11-14T12:00:00Z', ['notes'], contribution));
  });

  it.each([
    ['the only candidate, matched by name', [nameOnly], 5],
    ['the only stable match among name-only suggestions', [nameOnly, candidate], 1],
    ['nothing for two stable matches', [candidate, { ...candidate, id: 2 }], undefined],
    ['nothing for two name-only suggestions', [nameOnly, { ...nameOnly, id: 6 }], undefined],
    ['nothing when the stable match is already linked', [{ ...candidate, source_public_crop: 9 }, nameOnly], undefined],
    ['nothing for an already linked only candidate', [{ ...nameOnly, source_public_crop: 9 }], undefined],
    ['nothing without candidates', [], undefined],
  ] as const)('preselects %s (#2308)', (_, candidates, expected) => {
    expect(preselectedImportTarget(candidates)).toBe(expected);
  });

  it('preselects a single name-only suggestion and still offers a new copy (#2308)', async () => {
    const { onLinked } = setup([nameOnly]);
    expect(screen.getByRole('combobox')).toHaveTextContent('Paradeiser');
    expect(screen.getByText(t('library.importDecision.existing'))).toBeVisible();
    await waitFor(() => expect(button()).toBeEnabled());
    expect(preview).toHaveBeenCalledWith(5, 77);
    expect(link).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: t('library.importConflictDialog.importAsNew') }));
    fireEvent.click(button());
    await waitFor(() => expect(importNew).toHaveBeenCalledWith(77, 'new', { linkToLibrary: true, baseVersion: 4, expectedProjectId: 42 }));
    expect(onLinked).toHaveBeenCalledWith({ id: 3, name: 'Tomato' });
    expect(link).not.toHaveBeenCalled();
  });

  it('preselects the stable match among name-only suggestions and respects a manual change (#2308)', async () => {
    setup([nameOnly, candidate]);
    expect(screen.getByRole('combobox')).toHaveTextContent('Tomato');
    await waitFor(() => expect(button()).toBeEnabled());
    expect(preview).toHaveBeenLastCalledWith(1, 77);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: 'Paradeiser' }));
    await waitFor(() => expect(preview).toHaveBeenLastCalledWith(5, 77));
    await waitFor(() => expect(button()).toBeEnabled());
    expect(screen.getByRole('combobox')).toHaveTextContent('Paradeiser');
    fireEvent.click(button());
    await waitFor(() => expect(link).toHaveBeenCalledWith(5, 77, ['growth_duration_pre_cultivation_days'], 4, '2026-11-14T12:00:00Z', ['notes'], contribution));
  });

  it.each([
    ['two stable matches', [candidate, { ...candidate, id: 2, name: 'Tomate' }]],
    ['a stable match linked elsewhere beside a name-only suggestion', [{ ...candidate, source_public_crop: 9 }, nameOnly]],
    ['two name-only suggestions', [nameOnly, { ...nameOnly, id: 6, name: 'Liebesapfel' }]],
  ] as const)('leaves %s for the user to choose (#2308)', (_, candidates) => {
    setup([...candidates]);
    const targetCombobox = screen.getByRole('combobox');
    expect(targetCombobox.textContent?.trim().replace('\u200b', '')).toBe('');
    expect(screen.getByText(t('library.importDecision.chooseExisting'))).toBeVisible();
    expect(button()).toBeEnabled();
    fireEvent.click(button());
    expect(targetCombobox).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(t('library.importDecision.targetRequired'))).toBeVisible();
    expect(preview).not.toHaveBeenCalled();
    expect(link).not.toHaveBeenCalled();
  });

  it('preselects a matching variety with its variety name (#2308)', async () => {
    setup([{ ...candidate, id: 8, variety: 'Roma' }], true, { ...publicCrop, variety: 'Roma' });
    expect(screen.getByRole('combobox')).toHaveTextContent('Tomato · Roma');
    await waitFor(() => expect(button()).toBeEnabled());
    expect(preview).toHaveBeenCalledWith(8, 77);
  });

  it.each(['copy', 'link'] as const)('imports a new crop using the confirmed %s mode', async mode => {
    const { onLinked } = setup([]);
    expect(screen.getByText(t('library.importDecision.newCrop'))).toBeVisible();
    if (mode === 'link') fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.link') }));
    fireEvent.click(button(mode));
    await waitFor(() => expect(importNew).toHaveBeenCalledWith(77, undefined, { linkToLibrary: mode === 'link', baseVersion: 4, expectedProjectId: 42 }));
    expect(onLinked).toHaveBeenCalledWith({ id: 3, name: 'Tomato' });
    expect(copy).not.toHaveBeenCalled();
  });

  it('explains that an already-linked target keeps its link', () => {
    setup([{ ...candidate, source_public_crop: 77 }]);
    expect(screen.getByText(t('library.importDecision.alreadyLinked'))).toBeVisible();
    expect(button('copy')).toBeDisabled();
    expect(preview).not.toHaveBeenCalled();
  });

  it('keeps the decision open after a stale confirmation and reloads its comparison', async () => {
    link.mockRejectedValueOnce(new Error('stale'));
    const { onLinked } = setup();
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(button());
    await screen.findByText(t('library.importDecision.failed'));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    expect(onLinked).not.toHaveBeenCalled();
    expect(link).toHaveBeenCalledTimes(1);
  });

  it('names an entry on a merged or replaced crop species when linking is refused (#2762)', async () => {
    link.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { code: 'crop_species_retired' } } });
    const { onLinked } = setup();
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(button());
    expect(await screen.findByText(t('library.importSpeciesRetired', { name: 'Tomato' }))).toBeVisible();
    expect(screen.queryByText(t('library.importDecision.failed'))).toBeNull();
    expect(onLinked).not.toHaveBeenCalled();
  });

  it('cancels without changing either record', () => {
    const { onClose } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(link).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    expect(importNew).not.toHaveBeenCalled();
  });
  it('binds a new import to the project shown when opening the decision', async () => {
    importNew.mockRejectedValueOnce({ isAxiosError: true, response: { data: { code: 'public_crop_import_project_changed' } } });
    const { onLinked } = setup([]);
    window.localStorage.setItem('activeProjectId', '84');
    fireEvent.click(button('copy'));
    await waitFor(() => expect(importNew).toHaveBeenCalledWith(77, undefined, {
      linkToLibrary: false, baseVersion: 4, expectedProjectId: 42,
    }));
    expect(await screen.findByText(t('library.importDecision.projectChanged'))).toBeVisible();
    expect(onLinked).not.toHaveBeenCalled();
  });

  it('preserves chosen values across import methods without pinning a one-time copy', async () => {
    setup();
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.copy') }));
    await waitFor(() => expect(button('copy')).toBeEnabled());
    const growth = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    fireEvent.click(growth.querySelector('input[value="mine"]')!);
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.link') }));
    await waitFor(() => expect(button('link')).toBeEnabled());
    expect(growth.querySelector('input[value="local"]')).toBeChecked();
    const notes = screen.getByTestId('public-crop-sync-row-notes');
    fireEvent.click(notes.querySelector('input[value="local"]')!);
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.copy') }));
    await waitFor(() => expect(button('copy')).toBeEnabled());
    expect(growth.querySelector('input[value="mine"]')).toBeChecked();
    expect(notes.querySelector('input[value="mine"]')).toBeChecked();
    expect(notes.querySelector('input[value="local"]')).not.toBeInTheDocument();
    fireEvent.click(button('copy'));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(1, 77, [], 4, '2026-11-14T12:00:00Z'));
    expect(link).not.toHaveBeenCalled();
  });

  it('retains untouched pin decisions when editing another field in copy mode', async () => {
    preview.mockResolvedValue({ data: {
      public_version: 4, crop_updated_at: '2026-11-14T12:00:00Z', changes: [
        { field: 'growth_duration_pre_cultivation_days', local_value: 90, public_value: 80, pushable: true, pinnable: true },
        { field: 'notes', local_value: 'Private notes', public_value: 'Library notes', pushable: true, pinnable: true },
        { field: 'harvest_duration_days', local_value: 20, public_value: 15, pushable: true, pinnable: true },
      ],
    } });
    setup();
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.link') }));
    for (const field of ['growth_duration_pre_cultivation_days', 'notes']) {
      fireEvent.click(screen.getByTestId(`public-crop-sync-row-${field}`).querySelector('input[value="local"]')!);
    }
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.copy') }));
    fireEvent.click(screen.getByTestId('public-crop-sync-row-harvest_duration_days').querySelector('input[value="mine"]')!);
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.link') }));
    for (const field of ['growth_duration_pre_cultivation_days', 'notes']) {
      expect(screen.getByTestId(`public-crop-sync-row-${field}`).querySelector('input[value="local"]')).toBeChecked();
    }
    expect(screen.getByTestId('public-crop-sync-row-harvest_duration_days').querySelector('input[value="local"]')).toBeChecked();
    fireEvent.click(button('link'));
    await waitFor(() => expect(link).toHaveBeenCalledWith(1, 77, [], 4, '2026-11-14T12:00:00Z', ['growth_duration_pre_cultivation_days', 'notes', 'harvest_duration_days'], contribution));
  });

  it('shares only explicitly selected fields and keeps private notes pinned', async () => {
    setup();
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days').querySelector('input[value="mine"]')!);
    expect(screen.getByTestId('public-crop-sync-row-notes').querySelector('input[value="local"]')).toBeChecked();
    fireEvent.click(button());
    await waitFor(() => expect(link).toHaveBeenCalledWith(1, 77, [], 4, '2026-11-14T12:00:00Z', ['notes'],
      { pushFields: ['growth_duration_pre_cultivation_days'], acceptedPublicLibraryTerms: false }));
  });

  it('expires an earlier share decision when returning from copy mode', async () => {
    setup();
    await waitFor(() => expect(button()).toBeEnabled());
    const growth = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    fireEvent.click(growth.querySelector('input[value="mine"]')!);
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.copy') }));
    fireEvent.click(screen.getByRole('radio', { name: t('library.importDecision.link') }));
    expect(growth.querySelector('input[value="local"]')).toBeChecked();
    fireEvent.click(button());
    await waitFor(() => expect(link).toHaveBeenCalledWith(1, 77, [], 4, '2026-11-14T12:00:00Z', ['growth_duration_pre_cultivation_days', 'notes'], contribution));
  });

  it('requires contribution consent only for an explicit public share', async () => {
    setup([candidate], false);
    await waitFor(() => expect(button()).toBeEnabled());
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days').querySelector('input[value="mine"]')!);
    expect(button()).toBeEnabled();
    const consentCheckbox = screen.getByRole('checkbox', { name: t('library.publishConfirm.acceptLicense') });
    expect(consentCheckbox).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(button());
    expect(link).not.toHaveBeenCalled();
    expect(consentCheckbox).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(t('library.publishConfirm.acceptLicenseRequired'))).toBeVisible();
    expect(screen.getByRole('link', { name: t('library.publishConfirm.privacyLinkLabel') })).toHaveAttribute('target', '_blank');
    await waitFor(() => expect(consentCheckbox).toHaveFocus());
    fireEvent.click(consentCheckbox);
    expect(screen.queryByText(t('library.publishConfirm.acceptLicenseRequired'))).not.toBeInTheDocument();
    fireEvent.click(button());
    await waitFor(() => expect(link).toHaveBeenCalledWith(1, 77, [], 4, '2026-11-14T12:00:00Z', ['notes'],
      { pushFields: ['growth_duration_pre_cultivation_days'], acceptedPublicLibraryTerms: true }));
  });

  it('shows per-row errors and focuses the first unresolved row in batch review (#2711)', async () => {
    const baseData = (await preview()).data;
    preview.mockResolvedValue({
      data: {
        ...baseData,
        changes: baseData.changes.map((change) => (
          change.field === 'growth_duration_pre_cultivation_days' ? { ...change, pinnable: false } : change
        )),
      },
    });
    const onDecision = vi.fn();
    render(
      <MemoryRouter>
        <ExistingCropLinkDialog
          publicCrop={publicCrop}
          candidates={[candidate]}
          termsAlreadyAccepted
          onClose={vi.fn()}
          onLinked={vi.fn()}
          onDecision={onDecision}
          batchReview={{ onSkip: vi.fn() }}
        />
      </MemoryRouter>,
    );
    const applyButton = screen.getByRole('button', { name: t('library.batchImport.applySelection') });
    await waitFor(() => expect(applyButton).toBeEnabled());
    fireEvent.click(applyButton);
    expect(onDecision).not.toHaveBeenCalled();
    expect(screen.getByText(t('library.batchImport.chooseValueRequired'))).toBeVisible();
    const growthRow = screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    const firstRadio = growthRow.querySelector<HTMLInputElement>('input[type="radio"]')!;
    await waitFor(() => expect(firstRadio).toHaveFocus());
    fireEvent.click(firstRadio);
    expect(screen.queryByText(t('library.batchImport.chooseValueRequired'))).not.toBeInTheDocument();
    fireEvent.click(applyButton);
    expect(onDecision).toHaveBeenCalledTimes(1);
  });

  it('allows private linking while direct contributions are restricted', async () => {
    const data = (await preview()).data;
    preview.mockResolvedValue({ data: { ...data, requires_moderation: true } });
    setup();
    await waitFor(() => expect(button()).toBeEnabled());
    expect(screen.getByText(t('library.importDecision.shareUnavailable'))).toBeVisible();
    expect(screen.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days').querySelector('input[value="mine"]')).toBeDisabled();
    fireEvent.click(button());
    await waitFor(() => expect(link).toHaveBeenCalledWith(1, 77, ['growth_duration_pre_cultivation_days'], 4, '2026-11-14T12:00:00Z', ['notes'], contribution));
  });

  it('shows batch linkHelp only when the chosen target has differing values (#2782)', async () => {
    const targetIdentical: CropLinkCandidate = { id: 10, name: 'Tomate Identisch', variety: '', source_public_crop: null, species_match: false };
    const targetDiff: CropLinkCandidate = { id: 11, name: 'Tomate Abweichend', variety: '', source_public_crop: null, species_match: false };
    preview.mockImplementation(async (targetId: number) => ({
      data: {
        public_version: 4,
        crop_updated_at: '2026-11-14T12:00:00Z',
        changes: targetId === 11
          ? [{ field: 'growth_duration_pre_cultivation_days', local_value: 90, public_value: 80, pushable: false, pinnable: true }]
          : [],
      },
    }));

    render(
      <MemoryRouter>
        <ExistingCropLinkDialog
          publicCrop={publicCrop}
          candidates={[targetIdentical, targetDiff]}
          allowSharing={false}
          onClose={vi.fn()}
          onLinked={vi.fn()}
          onDecision={vi.fn()}
          batchReview={{ onSkip: vi.fn() }}
        />
      </MemoryRouter>,
    );

    // No target selected yet -> no value-choice hint.
    expect(screen.queryByText(t('library.batchImport.linkHelp'))).not.toBeInTheDocument();

    // Target with 0 differing values -> hint stays hidden, no-differences notice is shown.
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate Identisch' }));
    await screen.findByText(t('library.sync.noChanges'));
    expect(screen.queryByText(t('library.batchImport.linkHelp'))).not.toBeInTheDocument();

    // Switching to copy mode still shows copyHelp.
    fireEvent.click(screen.getByRole('radio', { name: t('library.batchImport.copy') }));
    expect(screen.getByText(t('library.importDecision.copyHelp'))).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: t('library.batchImport.link') }));
    expect(screen.queryByText(t('library.batchImport.linkHelp'))).not.toBeInTheDocument();

    // Switching to target with differing values -> hint appears.
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate Abweichend' }));
    await screen.findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    expect(screen.getByText(t('library.batchImport.linkHelp'))).toBeVisible();

    // Switching back to identical target -> hint disappears again.
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'Tomate Identisch' }));
    await screen.findByText(t('library.sync.noChanges'));
    expect(screen.queryByText(t('library.batchImport.linkHelp'))).not.toBeInTheDocument();

    // Choosing "Import as new" still shows linkHelpNew.
    fireEvent.mouseDown(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: t('library.importConflictDialog.importAsNew') }));
    expect(screen.getByText(t('library.batchImport.linkHelpNew'))).toBeVisible();
  });


  it('chooses only the values in the values-only batch mode and offers the reset (#2922)', async () => {
    preview.mockResolvedValue({ data: { public_version: 4, crop_updated_at: '2026-11-14T12:00:00Z', changes: [
      { field: 'growth_duration_pre_cultivation_days', local_value: 90, public_value: 80, pushable: true, pinnable: true },
      { field: 'notes', local_value: 'Private notes', public_value: 'Shared', pushable: false, pinnable: true },
    ] } });
    const onApply = vi.fn();
    const onReset = vi.fn();
    render(<MemoryRouter><ExistingCropLinkDialog publicCrop={publicCrop} candidates={[candidate]} allowSharing={false}
      batchReview={{
        decision: {
          public_crop_id: 77, base_version: 4, link_to_library: true, target_id: 1,
          expected_updated_at: '2026-11-14T12:00:00Z', pull_fields: [], pin_fields: ['growth_duration_pre_cultivation_days', 'notes'],
        },
        valuesOnly: { onApply, onReset },
      }} onClose={vi.fn()} onLinked={vi.fn()} /></MemoryRouter>);
    await screen.findByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('radio', { name: t('library.batchImport.copy') })).toBeNull();
    expect(screen.queryByRole('radio', { name: t('library.batchImport.link') })).toBeNull();
    expect(screen.queryByRole('button', { name: t('library.batchImport.skip') })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: t('library.batchImport.applySelection') }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
      target: { id: 1, updatedAt: '2026-11-14T12:00:00Z' }, publicVersion: 4, libraryFields: [],
    }));
    fireEvent.click(screen.getByRole('button', { name: t('library.batchImport.resetSelection') }));
    expect(onReset).toHaveBeenCalled();
  });

  it('does not restore a kept value that cannot be pinned as kept when linking (#2922)', async () => {
    preview.mockResolvedValue({ data: { public_version: 4, crop_updated_at: '2026-11-14T12:00:00Z', changes: [
      { field: 'notes', local_value: 'Private notes', public_value: 'Shared', pushable: false, pinnable: false },
    ] } });
    const onDecision = vi.fn();
    render(<MemoryRouter><ExistingCropLinkDialog publicCrop={publicCrop} candidates={[candidate]} allowSharing={false}
      batchReview={{
        decision: {
          public_crop_id: 77, base_version: 4, link_to_library: true, target_id: 1,
          expected_updated_at: '2026-11-14T12:00:00Z', pull_fields: [], pin_fields: [],
        },
        onSkip: vi.fn(),
      }} onDecision={onDecision} onClose={vi.fn()} onLinked={vi.fn()} /></MemoryRouter>);
    const row = await screen.findByTestId('public-crop-sync-row-notes');
    expect(row.querySelector('input[value="mine"]')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: t('library.batchImport.applySelection') }));
    expect(onDecision).not.toHaveBeenCalled();
  });
});
