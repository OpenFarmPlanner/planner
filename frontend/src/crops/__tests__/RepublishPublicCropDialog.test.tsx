import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { Crop } from '../../api/types';
import { mockPopupLayout } from '../../test-utils/mockPopupLayout';
import { RepublishPublicCropDialog } from '../RepublishPublicCropDialog';

// The species field searches the (mocked) server with a real debounce.
configure({ asyncUtilTimeout: 3000 });

const { publishPreviewMock, cropSpeciesListMock } = vi.hoisted(() => ({
  publishPreviewMock: vi.fn(),
  cropSpeciesListMock: vi.fn(),
}));

vi.mock('../../api/api', async () => {
  const actual = await vi.importActual<typeof import('../../api/api')>('../../api/api');
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, publishPreview: publishPreviewMock },
    cropSpeciesAPI: { ...actual.cropSpeciesAPI, list: cropSpeciesListMock },
  };
});

const CROP: Crop = {
  id: 7,
  name: 'Lauchzwiebel',
  variety: 'Ishikura',
  crop_species: 12,
  growth_duration_pre_cultivation_days: 70,
  harvest_duration_days: 30,
};

const previewWith = (blockingReasons: string[]) => ({
  data: {
    crop_species: blockingReasons.length ? null : { id: 12, name: 'Lauchzwiebel' },
    original_language_code: 'de',
    available_language_codes: ['de'],
    missing_required_fields: [],
    duplicates: [],
    can_publish: blockingReasons.length === 0,
    blocking_reasons: blockingReasons,
    general_crop_notice: null,
  },
});

const renderDialog = (onConfirm = vi.fn(), crop = CROP) => {
  render(
    <RepublishPublicCropDialog
      open
      crop={crop}
      originalLanguageCode="de"
      publishAsGeneral={false}
      onCancel={vi.fn()}
      onConfirm={onConfirm}
    />,
  );
  return onConfirm;
};

const confirmButton = () => screen.getByRole('button', { name: 'Wieder veröffentlichen' });

describe('RepublishPublicCropDialog', () => {
  beforeEach(() => {
    mockPopupLayout();
    publishPreviewMock.mockReset();
    cropSpeciesListMock.mockReset();
    cropSpeciesListMock.mockResolvedValue({
      data: { count: 1, next: null, previous: null, results: [{ id: 31, name: 'Lauchzwiebel', status: 'published' }] },
    });
  });

  it('confirms with the crop’s own species when it is still publishable', async () => {
    publishPreviewMock.mockResolvedValue(previewWith([]));
    const onConfirm = renderDialog();

    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(publishPreviewMock).toHaveBeenCalledWith(CROP.id, { original_language_code: 'de' });
    expect(screen.queryByLabelText(/Offizielle Kulturart/i)).not.toBeInTheDocument();

    fireEvent.click(confirmButton());
    expect(onConfirm).toHaveBeenCalledWith({});
  });

  it('submits a chosen source kind and shows a field error for an additional source without a field group', async () => {
    publishPreviewMock.mockResolvedValue(previewWith([]));
    const onConfirm = renderDialog();
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    const user = userEvent.setup();

    await user.click(screen.getByTestId('contributor-source-toggle'));
    await user.click(screen.getByRole('button', { name: 'Literatur / Merkblatt' }));
    await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));
    await user.click(within(screen.getByTestId('contributor-source-specific')).getByRole('button', { name: 'Andere' }));
    expect(confirmButton()).toBeEnabled();

    await user.click(confirmButton());
    expect(onConfirm).not.toHaveBeenCalled();
    const group = screen.getByRole('group', { name: 'Gilt für' });
    expect(group).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Wähle aus, für welche Werte die zusätzliche Quelle gilt.')).toBeVisible();
    expect(within(group).getAllByRole('button')[0]).toHaveFocus();

    await user.click(within(group).getAllByRole('button')[0]);
    expect(screen.queryByText('Wähle aus, für welche Werte die zusätzliche Quelle gilt.')).not.toBeInTheDocument();
    await user.click(confirmButton());

    const { proposedProvenance } = onConfirm.mock.calls[0][0];
    expect(Object.values(proposedProvenance).map((entry) => (entry as { sources: Array<{ kind: string }> }).sources[0].kind).sort())
      .toEqual(['other', 'reference']);
  });

  it('requires an official crop species on submit when the linked one is no longer available', async () => {
    publishPreviewMock.mockResolvedValue(previewWith(['crop_species_unavailable']));
    const onConfirm = renderDialog();

    const speciesInput = await screen.findByLabelText(/Offizielle Kulturart/i);
    expect(speciesInput).toBeRequired();
    // Prefilled with the crop's own name, like the publishing wizard.
    await waitFor(() => expect(speciesInput).toHaveValue('Lauchzwiebel'));
    expect(speciesInput).toHaveAttribute('aria-invalid', 'false');
    expect(confirmButton()).toBeEnabled();

    fireEvent.click(confirmButton());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(speciesInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Bitte wähle eine offizielle Kulturart aus.')).toBeVisible();
    await waitFor(() => expect(speciesInput).toHaveFocus());

    fireEvent.click(await screen.findByRole('option', { name: 'Lauchzwiebel' }));
    await waitFor(() => expect(screen.queryByText('Bitte wähle eine offizielle Kulturart aus.')).not.toBeInTheDocument());
    fireEvent.click(confirmButton());

    expect(onConfirm).toHaveBeenCalledWith({ cropSpeciesId: 31 });
  });

  it('prefills the species picker with the same resolved name as the confirmation', async () => {
    publishPreviewMock.mockResolvedValue(previewWith(['crop_species_unavailable']));
    renderDialog(vi.fn(), { ...CROP, crop_display_name: 'Spring onion' });
    const input = await screen.findByLabelText(/Offizielle Kulturart/i);
    await waitFor(() => expect(input).toHaveValue('Spring onion'));
    expect(screen.getByText(/Spring onion \(Ishikura\)/)).toBeInTheDocument();
  });

  it('does not block the republish when the pre-check itself fails', async () => {
    publishPreviewMock.mockRejectedValue(new Error('offline'));
    renderDialog();

    expect(await screen.findByText(/konnte nicht geprüft werden/)).toBeInTheDocument();
    expect(confirmButton()).toBeEnabled();
  });

  it('offers only backend-contributed groups and expands the main source to them (#2706)', async () => {
    const varietyWithInherited: Crop = {
      ...CROP,
      crop_family: '',
      growth_duration_pre_cultivation_days: undefined,
      harvest_duration_days: undefined,
      seed_type: 'open_pollinated',
      notes: 'Milde Sorte',
      effective_values: {
        crop_family: 'Amaryllidaceae',
        growth_duration_pre_cultivation_days: 70,
        harvest_duration_days: 30,
      },
    };
    publishPreviewMock.mockResolvedValue({
      data: {
        ...previewWith([]).data,
        contributed_provenance_groups: ['seed_type', 'notes'],
      },
    });
    const onConfirm = renderDialog(vi.fn(), varietyWithInherited);
    await waitFor(() => expect(confirmButton()).toBeEnabled());
    const user = userEvent.setup();

    await user.click(screen.getByTestId('contributor-source-toggle'));
    await user.click(screen.getByRole('button', { name: 'Eigene Erfahrung' }));
    await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte hinzufügen' }));

    const groupChips = within(screen.getByRole('group', { name: 'Gilt für' })).getAllByRole('button');
    expect(groupChips.map((chip) => chip.textContent)).toEqual(['Saatguttyp', 'Notizen']);

    await user.click(screen.getByRole('button', { name: 'Quelle für bestimmte Werte entfernen' }));
    await user.click(confirmButton());

    expect(onConfirm).toHaveBeenCalledWith({
      proposedProvenance: {
        seed_type: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
        notes: { sources: [{ kind: 'community', title: '', url: '' }], scope: '' },
      },
    });
  });
});
