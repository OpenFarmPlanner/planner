import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicCropUpdateDialog } from '../crops/PublicCropUpdateDialog';
import { usePublicCropUpdate } from '../crops/usePublicCropUpdate';
import type { Crop, CropPublicUpdate } from '../api/types';
import translations from '@/test-utils/translations';
import { tooltipOf } from './helpers/disabledActionTooltip';

const apiMocks = vi.hoisted(() => ({
  publicUpdate: vi.fn(),
  rejectPublicUpdate: vi.fn(),
  importToProject: vi.fn(),
  snackbar: vi.fn(),
}));

vi.mock('../utils/globalSnackbar', () => ({ showGlobalSnackbar: apiMocks.snackbar }));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: {
      ...actual.cropAPI,
      publicUpdate: apiMocks.publicUpdate,
      rejectPublicUpdate: apiMocks.rejectPublicUpdate,
    },
    publicCropAPI: { ...actual.publicCropAPI, importToProject: apiMocks.importToProject },
  };
});

const t = translations.crops.library;

const importedCrop: Crop = {
  id: 7,
  name: 'Karotte',
  variety: 'Nantes',
  origin_type: 'imported',
  source_public_crop: 42,
  public_update_available: true,
};

const varietyRenameUpdate: CropPublicUpdate = {
  available: true,
  public_crop_id: 42,
  public_crop_name: 'Karotte (Nantes II)',
  public_version: 2,
  local_version: 1,
  has_local_changes: false,
  changes: [
    {
      field: 'variety', local_value: 'Nantes', public_value: 'Nantes II',
      pinnable: false, pin_blocked_reason: 'identity',
    },
    { field: 'growth_duration_pre_cultivation_days', local_value: 70, public_value: 80, pinnable: true },
  ],
};

/** The dialog is opened from the badge-row action button; here a plain trigger stands in for it. */
function DialogHarness({ crop, onUpdated }: { crop: Crop; onUpdated?: () => void }) {
  const controller = usePublicCropUpdate(crop, onUpdated);
  return (
    <>
      <button type="button" onClick={controller.openDiff}>open</button>
      <PublicCropUpdateDialog crop={crop} controller={controller} />
    </>
  );
}

describe('PublicCropUpdateDialog', () => {
  beforeEach(() => {
    apiMocks.publicUpdate.mockReset();
    apiMocks.rejectPublicUpdate.mockReset();
    apiMocks.importToProject.mockReset();
    apiMocks.snackbar.mockReset();
  });

  const openDialog = async (
    update: CropPublicUpdate = varietyRenameUpdate,
    crop: Crop = importedCrop,
  ) => {
    apiMocks.publicUpdate.mockResolvedValue({ data: update });
    const onUpdated = vi.fn();
    render(<DialogHarness crop={crop} onUpdated={onUpdated} />);
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    await screen.findByText(t.publicUpdate.dialogTitle);
    return onUpdated;
  };

  it.each([
    ['fills a phone screen', '(max-width:599.95px)', true],
    ['stays a centred dialog on wider screens', '(min-width:600px)', false],
  ])('%s', async (_name, matching, fullScreen) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes(matching), media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(),
      addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
    await openDialog();

    expect(screen.getByRole('dialog').classList.contains('MuiDialog-paperFullScreen')).toBe(fullScreen);
    vi.unstubAllGlobals();
  });

  it('stays closed until it is opened', () => {
    apiMocks.publicUpdate.mockResolvedValue({ data: varietyRenameUpdate });
    render(<DialogHarness crop={importedCrop} />);
    expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull();
  });

  const row = (field: string) => screen.getByTestId(`public-crop-sync-row-${field}`);
  const radio = (field: string, name: string) => within(row(field)).getByRole('radio', { name });
  const summary = () => screen.getByTestId('public-crop-sync-summary');
  const takeLibrary = t.sync.chooseLibrary;
  const keepLocal = t.sync.chooseLocal;

  it('calls out a variety rename and lists it with the other differences in the shared panel', async () => {
    await openDialog();

    expect(screen.getByTestId('crop-public-update-variety-change'))
      .toHaveTextContent('Sortenname geändert: „Nantes“ → „Nantes II“');
    expect(within(row('growth_duration_pre_cultivation_days')).getByText('80')).toBeInTheDocument();
    expect(within(row('growth_duration_pre_cultivation_days')).getByText('70')).toBeInTheDocument();
    // The rename is the library's identity: it cannot be kept locally.
    expect(radio('variety', takeLibrary)).toBeChecked();
    expect(radio('variety', keepLocal)).toBeDisabled();
  });

  it('shows localized field names instead of translation keys for light, water and winter-hardiness rows', async () => {
    await openDialog({
      ...varietyRenameUpdate,
      changes: [
        { field: 'light_requirement', local_value: null, public_value: ['full_sun'], pinnable: false, pin_blocked_reason: 'empty' },
        { field: 'water_requirement', local_value: 'low', public_value: 'medium', pinnable: true },
        { field: 'winter_hardiness', local_value: null, public_value: 'hardy', pinnable: false, pin_blocked_reason: 'empty' },
      ],
    });

    expect(within(row('light_requirement')).getByText(translations.crops.siteHealth.fields.light_requirement)).toBeInTheDocument();
    expect(within(row('water_requirement')).getByText(translations.crops.siteHealth.fields.water_requirement)).toBeInTheDocument();
    expect(within(row('winter_hardiness')).getByText(translations.crops.siteHealth.fields.winter_hardiness)).toBeInTheDocument();
    expect(screen.queryByText(/library\.publishWizard\.comparison\.fields\./)).not.toBeInTheDocument();
  });

  it('shows the two columns of the sync dialog without a sharing column', async () => {
    await openDialog();

    expect(screen.getByTestId('public-crop-sync-heading-library')).toHaveTextContent('Bibliothek');
    expect(screen.getByTestId('public-crop-sync-heading-local')).toHaveTextContent('Nur lokal');
    expect(screen.queryByTestId('public-crop-sync-heading-mine')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: t.sync.chooseMine })).not.toBeInTheDocument();
    expect(screen.queryByText(t.linkExisting.keepLocalDescription)).not.toBeInTheDocument();
  });

  it('uses the resolved project label when the library update omits its name', async () => {
    apiMocks.rejectPublicUpdate.mockResolvedValue({ data: {} });
    await openDialog({ ...varietyRenameUpdate, public_crop_name: undefined }, { ...importedCrop, crop_display_name: 'Carrot' });
    expect(screen.getByText(t.publicUpdate.dialogDescription.replace('{{name}}', 'Carrot'))).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.reject }));
    await waitFor(() => expect(apiMocks.snackbar).toHaveBeenCalledWith({
      message: t.publicUpdate.rejected.replace('{{name}}', 'Carrot'), severity: 'info',
    }));
  });

  it('applies nothing until the user confirms', async () => {
    const onUpdated = await openDialog();

    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

    await waitFor(() => expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull());
    expect(apiMocks.importToProject).not.toHaveBeenCalled();
    expect(apiMocks.rejectPublicUpdate).not.toHaveBeenCalled();
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it('applies the update through the shared import/update model once confirmed', async () => {
    apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
    const onUpdated = await openDialog();

    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

    await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
      42, 'update', { unpinFields: [], pinFields: [], baseVersion: 2, targetCropId: 7 },
    ));
    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
  });

  it('targets the reviewed crop id on preview, apply with pin and decline', async () => {
    const kultur: Crop = {
      id: 101,
      name: 'Tomate',
      variety: '',
      origin_type: 'imported',
      source_public_crop: 42,
      public_update_available: true,
    };
    const update: CropPublicUpdate = {
      available: true,
      public_crop_id: 42,
      public_crop_name: 'Tomate',
      public_version: 3,
      local_version: 1,
      has_local_changes: true,
      changes: [
        {
          field: 'botanical_name', local_value: 'Solanum lycopersicum', public_value: '',
          locally_changed: true, can_keep_local: true, pinnable: true,
        },
        { field: 'growth_duration_pre_cultivation_days', local_value: 70, public_value: 80, pinnable: true },
      ],
    };
    apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
    apiMocks.rejectPublicUpdate.mockResolvedValue({ data: {} });
    await openDialog(update, kultur);

    expect(apiMocks.publicUpdate).toHaveBeenCalledWith(101);
    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));
    await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
      42, 'update', { unpinFields: [], pinFields: ['botanical_name'], baseVersion: 3, targetCropId: 101 },
    ));
    await waitFor(() => expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull());

    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    await screen.findByText(t.publicUpdate.dialogTitle);
    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.reject }));
    await waitFor(() => expect(apiMocks.rejectPublicUpdate).toHaveBeenCalledWith(101));
  });

  it('discards stale preview responses and resets the dialog when the active crop changes', async () => {
    const cropA: Crop = { ...importedCrop, id: 101, name: 'Tomate', variety: '' };
    const cropB: Crop = { ...importedCrop, id: 202, name: 'Tomate', variety: 'Roma' };
    let resolveA: (value: { data: CropPublicUpdate }) => void = () => undefined;
    apiMocks.publicUpdate.mockImplementationOnce(
      () => new Promise<{ data: CropPublicUpdate }>((resolve) => { resolveA = resolve; }),
    );

    const { rerender } = render(<DialogHarness crop={cropA} />);
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    expect(apiMocks.publicUpdate).toHaveBeenCalledWith(101);

    // Switch to Crop B before Crop A's preview resolves.
    rerender(<DialogHarness crop={cropB} />);
    resolveA({ data: varietyRenameUpdate });
    await waitFor(() => expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull());
    expect(apiMocks.importToProject).not.toHaveBeenCalled();

    // Open Crop B's preview, then switch back to Crop A: dialog must close immediately.
    apiMocks.publicUpdate.mockResolvedValueOnce({ data: varietyRenameUpdate });
    await userEvent.click(screen.getByRole('button', { name: 'open' }));
    await screen.findByText(t.publicUpdate.dialogTitle);
    expect(apiMocks.publicUpdate).toHaveBeenLastCalledWith(202);

    rerender(<DialogHarness crop={cropA} />);
    await waitFor(() => expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull());
  });

  it('confirms in the primary colour and shows a summary instead of a warning box', async () => {
    await openDialog({ ...varietyRenameUpdate, has_local_changes: true });

    const apply = screen.getByRole('button', { name: t.publicUpdate.apply });
    expect(apply).toHaveClass('MuiButton-colorPrimary');
    expect(apply).not.toHaveClass('MuiButton-colorError');
    expect(screen.queryByText(t.importConflictDialog.updateWarning)).not.toBeInTheDocument();
    expect(document.querySelector('.MuiAlert-colorWarning')).toBeNull();
    expect(summary()).toHaveTextContent('2 Werte werden in deine Kultur übernommen.');
  });

  it('records a rejection without copying anything into the local crop', async () => {
    apiMocks.rejectPublicUpdate.mockResolvedValue({ data: {} });
    const onUpdated = await openDialog();

    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.reject }));

    await waitFor(() => expect(apiMocks.rejectPublicUpdate).toHaveBeenCalledWith(7));
    expect(apiMocks.importToProject).not.toHaveBeenCalled();
    await waitFor(() => expect(onUpdated).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull());
  });

  it('lets the user reverse a rejection: the declined version stays applyable', async () => {
    await openDialog(
      { ...varietyRenameUpdate, is_rejected: true },
      { ...importedCrop, public_update_available: false, public_update_rejected: true },
    );

    expect(screen.getByTestId('crop-public-update-rejected-hint')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.publicUpdate.reject })).toBeDisabled();
    expect(screen.getByRole('button', { name: t.publicUpdate.apply })).toBeEnabled();
  });

  describe('choices per value', () => {
    const mixedUpdate: CropPublicUpdate = {
      ...varietyRenameUpdate,
      has_local_changes: true,
      changes: [
        {
          field: 'growth_duration_pre_cultivation_days', local_value: 75, public_value: 60,
          locally_changed: true, can_keep_local: true, pinnable: true,
        },
        {
          field: 'harvest_duration_days', local_value: 30, public_value: 40,
          locally_changed: false, can_keep_local: false, pinnable: true,
        },
        {
          field: 'expected_yield', local_value: 2, public_value: 3,
          locally_changed: true, can_keep_local: true, pinnable: true,
        },
      ],
    };

    it('preselects the library value and counts the own values it replaces', async () => {
      await openDialog(mixedUpdate);

      ['growth_duration_pre_cultivation_days', 'harvest_duration_days', 'expected_yield']
        .forEach((field) => expect(radio(field, takeLibrary)).toBeChecked());
      expect(summary()).toHaveTextContent(
        '3 Werte werden in deine Kultur übernommen, davon ersetzen 2 deine eigenen Werte.',
      );
    });

    it('keeps a locally changed value with "Nur lokal" and pins it', async () => {
      apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
      await openDialog(mixedUpdate);

      await userEvent.click(radio('growth_duration_pre_cultivation_days', keepLocal));

      expect(summary()).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 1 Wert bleibt nur lokal.',
      );
      await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

      await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
        42, 'update', { unpinFields: [], pinFields: ['growth_duration_pre_cultivation_days'], baseVersion: 2, targetCropId: 7 },
      ));
    });

    it('also keeps a value only the library changed, and applies the others', async () => {
      apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
      await openDialog(mixedUpdate);

      await userEvent.click(radio('harvest_duration_days', keepLocal));

      expect(summary()).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, davon ersetzen 2 deine eigenen Werte. 1 Wert bleibt nur lokal.',
      );
      await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

      await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
        42, 'update', { unpinFields: [], pinFields: ['harvest_duration_days'], baseVersion: 2, targetCropId: 7 },
      ));
    });

    it('moves a kept value back to the library with a second click', async () => {
      await openDialog(mixedUpdate);

      await userEvent.click(radio('growth_duration_pre_cultivation_days', keepLocal));
      await userEvent.click(radio('growth_duration_pre_cultivation_days', takeLibrary));

      expect(summary()).toHaveTextContent(
        '3 Werte werden in deine Kultur übernommen, davon ersetzen 2 deine eigenen Werte.',
      );
    });

    it('sets every value with the column shortcuts, leaving a field that cannot be kept on the library side', async () => {
      apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
      await openDialog({
        ...mixedUpdate,
        changes: [
          { field: 'variety', local_value: 'Nantes', public_value: 'Nantes II', pinnable: false, pin_blocked_reason: 'identity' },
          ...mixedUpdate.changes!,
        ],
      });

      await userEvent.click(screen.getByRole('button', { name: t.sync.allLocal }));

      expect(radio('variety', takeLibrary)).toBeChecked();
      expect(summary()).toHaveTextContent('1 Wert wird in deine Kultur übernommen. 3 Werte bleiben nur lokal.');
      await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));
      await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
        42, 'update', {
          unpinFields: [],
          pinFields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days', 'expected_yield'],
          baseVersion: 2,
          targetCropId: 7,
        },
      ));
    });

    it('takes every value again with "Alle aus Bibliothek"', async () => {
      await openDialog(mixedUpdate);
      await userEvent.click(screen.getByRole('button', { name: t.sync.allLocal }));
      expect(summary()).toHaveTextContent('3 Werte bleiben nur lokal.');

      await userEvent.click(screen.getByRole('button', { name: t.sync.allLibrary }));

      expect(summary()).toHaveTextContent(
        '3 Werte werden in deine Kultur übernommen, davon ersetzen 2 deine eigenen Werte.',
      );
    });

    it('keeps every project value and still marks the version as reviewed when all values stay local', async () => {
      apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
      const onUpdated = await openDialog(mixedUpdate);

      await userEvent.click(screen.getByRole('button', { name: t.sync.allLocal }));
      await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

      await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
        42, 'update', {
          unpinFields: [],
          pinFields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days', 'expected_yield'],
          baseVersion: 2,
          targetCropId: 7,
        },
      ));
      await waitFor(() => expect(onUpdated).toHaveBeenCalled());
    });

    it('starts again from the preselection when the dialog is reopened', async () => {
      await openDialog(mixedUpdate);
      await userEvent.click(radio('growth_duration_pre_cultivation_days', keepLocal));
      await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
      await waitFor(() => expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull());

      await userEvent.click(screen.getByRole('button', { name: 'open' }));
      await screen.findByText(t.publicUpdate.dialogTitle);

      expect(radio('growth_duration_pre_cultivation_days', takeLibrary)).toBeChecked();
    });

    it('is operable by keyboard with a clear name per choice', async () => {
      await openDialog(mixedUpdate);

      const group = within(row('growth_duration_pre_cultivation_days'))
        .getByRole('radiogroup', { name: 'Welcher Wert gilt für „Wachstumsdauer (Tage)“?' });
      const library = within(group).getByRole('radio', { name: takeLibrary });
      library.focus();
      await userEvent.keyboard('{ArrowRight}');

      expect(within(group).getByRole('radio', { name: keepLocal })).toBeChecked();
      expect(summary()).toHaveTextContent('1 Wert bleibt nur lokal');
    });
  });

  describe('a library value that is empty', () => {
    const emptiedUpdate: CropPublicUpdate = {
      ...varietyRenameUpdate,
      has_local_changes: true,
      changes: [
        {
          field: 'cultivation_types', local_value: ['direct_sowing'], public_value: [],
          locally_changed: true, can_keep_local: true, pinnable: true,
        },
        { field: 'growth_duration_pre_cultivation_days', local_value: 70, public_value: 80, pinnable: true },
      ],
    };

    it('preselects the project value, so confirming alone never replaces it with an empty one', async () => {
      apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
      await openDialog(emptiedUpdate);

      expect(radio('cultivation_types', keepLocal)).toBeChecked();
      expect(radio('growth_duration_pre_cultivation_days', takeLibrary)).toBeChecked();
      expect(summary()).toHaveTextContent('1 Wert wird in deine Kultur übernommen. 1 Wert bleibt nur lokal.');
      await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

      await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
        42, 'update', { unpinFields: [], pinFields: ['cultivation_types'], baseVersion: 2, targetCropId: 7 },
      ));
    });

    it('still lets the user take the empty library value on purpose', async () => {
      await openDialog(emptiedUpdate);

      await userEvent.click(radio('cultivation_types', takeLibrary));

      expect(summary()).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.',
      );
    });

    it('keeps a field that cannot be pinned on the library side and explains why', async () => {
      const user = userEvent.setup();
      await openDialog({
        ...emptiedUpdate,
        changes: [{
          field: 'notes', local_value: '', public_value: 'Neu', locally_changed: false,
          pinnable: false, pin_blocked_reason: 'empty',
        }],
      });

      expect(radio('notes', takeLibrary)).toBeChecked();
      expect(radio('notes', keepLocal)).toBeDisabled();
      const option = row('notes').querySelector('[data-choice="local"]') as HTMLElement;
      expect(await tooltipOf(user, option)).toHaveTextContent(t.sync.emptyLocalValue.slice(0, 40));
    });
  });

  describe('pinned values', () => {
    const pinnedUpdate: CropPublicUpdate = {
      ...varietyRenameUpdate,
      changes: [{ field: 'growth_duration_pre_cultivation_days', local_value: 70, public_value: 80, pinnable: true }],
      pinned_changes: [{
        field: 'harvest_duration_days', local_value: 30, previous_public_value: 20, public_value: 25,
      }],
    };

    it('lists a pinned field the library changed in the same list, kept local by default', async () => {
      await openDialog(pinnedUpdate);

      expect(within(row('harvest_duration_days')).getByTestId('public-crop-sync-pinned-hint-harvest_duration_days'))
        .toHaveTextContent(t.sync.previouslyPinned);
      expect(within(row('harvest_duration_days')).getByText('25')).toBeInTheDocument();
      expect(within(row('harvest_duration_days')).getByText('30')).toBeInTheDocument();
      expect(radio('harvest_duration_days', keepLocal)).toBeChecked();
      expect(summary()).toHaveTextContent('1 Wert wird in deine Kultur übernommen. 1 Wert bleibt nur lokal.');
    });

    it('releases the pin and takes the new value when the library column is chosen', async () => {
      apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
      await openDialog(pinnedUpdate);

      await userEvent.click(radio('harvest_duration_days', takeLibrary));

      expect(summary()).toHaveTextContent(
        '2 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.',
      );
      await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

      await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
        42, 'update', { unpinFields: ['harvest_duration_days'], pinFields: [], baseVersion: 2, targetCropId: 7 },
      ));
    });

    it('changes nothing for a pinned value that stays on "Nur lokal"', async () => {
      apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
      await openDialog(pinnedUpdate);

      await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

      await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
        42, 'update', { unpinFields: [], pinFields: [], baseVersion: 2, targetCropId: 7 },
      ));
    });

    it('shows no pin hint when no pinned field changed', async () => {
      await openDialog();

      expect(screen.queryByTestId('public-crop-sync-pinned-hint-harvest_duration_days')).not.toBeInTheDocument();
      expect(screen.queryByTestId('public-crop-sync-local-info')).not.toBeInTheDocument();
    });
  });

  it('closes without applying when the library moved on since the dialog loaded', async () => {
    apiMocks.importToProject.mockRejectedValue({
      isAxiosError: true,
      response: { status: 409, data: { code: 'stale_public_crop_version' } },
    });
    const onUpdated = await openDialog();

    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

    await waitFor(() => expect(screen.queryByText(t.publicUpdate.dialogTitle)).toBeNull());
    expect(onUpdated).toHaveBeenCalled();
    expect(apiMocks.snackbar).toHaveBeenCalledWith({ message: t.publicUpdate.staleError, severity: 'info' });
  });

  it('explains a refused pin with the localized message', async () => {
    apiMocks.importToProject.mockRejectedValue({
      isAxiosError: true,
      response: { status: 400, data: { code: 'library_pin_field_not_in_update' } },
    });
    await openDialog();

    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));

    await waitFor(() => expect(apiMocks.snackbar).toHaveBeenCalledWith({
      message: translations.crops.library.pin.errors.library_pin_field_not_in_update, severity: 'error',
    }));
    expect(screen.getByText(t.publicUpdate.dialogTitle)).toBeInTheDocument();
  });

  it('uses the localized library entry name in the dialog description and applied snackbar', async () => {
    const localizedCrop: Crop = {
      ...importedCrop,
      name: 'Blattsenf',
      crop_display_name: 'Bladmosterd',
      variety: 'Red Giant',
    };
    const localizedUpdate: CropPublicUpdate = {
      ...varietyRenameUpdate,
      public_crop_name: 'Bladmosterd (Red Giant)',
      changes: [
        { field: 'growth_duration_pre_cultivation_days', local_value: 45, public_value: 50, pinnable: true },
      ],
    };

    apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
    await openDialog(localizedUpdate, localizedCrop);

    expect(screen.getByText(/Bladmosterd \(Red Giant\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Blattsenf/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));
    await waitFor(() => expect(apiMocks.snackbar).toHaveBeenCalledWith({
      message: expect.stringContaining('Bladmosterd (Red Giant)'),
      severity: 'success',
    }));
  });

  it('uses the localized library entry name in the declined snackbar', async () => {
    const localizedCrop: Crop = {
      ...importedCrop,
      name: 'Blattsenf',
      crop_display_name: 'Bladmosterd',
      variety: 'Red Giant',
    };
    const localizedUpdate: CropPublicUpdate = {
      ...varietyRenameUpdate,
      public_crop_name: 'Bladmosterd (Red Giant)',
      changes: [
        { field: 'growth_duration_pre_cultivation_days', local_value: 45, public_value: 50, pinnable: true },
      ],
    };

    apiMocks.rejectPublicUpdate.mockResolvedValue({ data: {} });
    await openDialog(localizedUpdate, localizedCrop);
    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.reject }));

    await waitFor(() => expect(apiMocks.snackbar).toHaveBeenCalledWith({
      message: expect.stringContaining('Bladmosterd (Red Giant)'),
      severity: 'info',
    }));
  });

  it('shows an out-of-range library field as not taken over without silently pinning it', async () => {
    apiMocks.importToProject.mockResolvedValue({ data: { operation: 'updated' } });
    await openDialog({
      ...varietyRenameUpdate,
      changes: [
        {
          field: 'growth_duration_pre_cultivation_days',
          local_value: 60,
          public_value: 4000,
          pinnable: true,
          pin_blocked_reason: null,
          pull_blocked_reason: 'library_value_out_of_range',
        },
        {
          field: 'harvest_duration_days',
          local_value: 20,
          public_value: 30,
          pinnable: true,
          pin_blocked_reason: null,
          pull_blocked_reason: null,
        },
      ],
    });

    expect(radio('growth_duration_pre_cultivation_days', takeLibrary)).toBeDisabled();
    expect(radio('growth_duration_pre_cultivation_days', takeLibrary)).not.toBeChecked();
    expect(radio('growth_duration_pre_cultivation_days', keepLocal)).toBeEnabled();
    expect(screen.getByTestId('public-crop-sync-pull-blocked-hint-growth_duration_pre_cultivation_days'))
      .toHaveTextContent(t.sync.notPullableOutOfRange);
    expect(radio('harvest_duration_days', takeLibrary)).toBeChecked();
    expect(summary()).toHaveTextContent('1 Wert wird in deine Kultur übernommen. 1 Wert wird nicht übernommen.');

    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));
    await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
      42, 'update', { unpinFields: [], pinFields: [], baseVersion: 2, targetCropId: 7 },
    ));
  });

  it('marks a value a moderator did not accept and keeps it local by default (#3232)', async () => {
    apiMocks.importToProject.mockResolvedValue({ data: importedCrop });
    await openDialog({
      ...varietyRenameUpdate,
      changes: [
        {
          field: 'growth_duration_pre_cultivation_days', local_value: 70, public_value: 80, locally_changed: true, pinnable: true,
          not_accepted: true, moderator_note: 'Zu kurz.',
        },
        { field: 'harvest_duration_days', local_value: 20, public_value: 30, pinnable: true },
      ],
    });

    expect(within(row('growth_duration_pre_cultivation_days')).getByText(t.sync.notAccepted)).toBeInTheDocument();
    expect(screen.getByTestId('public-crop-sync-moderator-note-growth_duration_pre_cultivation_days')).toHaveTextContent('Zu kurz.');
    expect(radio('growth_duration_pre_cultivation_days', keepLocal)).toBeChecked();
    expect(radio('harvest_duration_days', takeLibrary)).toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: t.publicUpdate.apply }));
    await waitFor(() => expect(apiMocks.importToProject).toHaveBeenCalledWith(
      42, 'update',
      { unpinFields: [], pinFields: ['growth_duration_pre_cultivation_days'], baseVersion: 2, targetCropId: 7 },
    ));
  });

  it('shows the general moderator note once above the list and keeps field notes on their own fields (#3361)', async () => {
    await openDialog({
      ...varietyRenameUpdate,
      moderator_notes: [
        { note: 'Danke, die Wachstumsdauer passt gut.', fields: ['distance_within_row_m', 'row_spacing_m'] },
      ],
      changes: [
        {
          field: 'distance_within_row_m', local_value: 0.35, public_value: 0.3, locally_changed: true, pinnable: true,
          not_accepted: true, moderator_note: 'Welche Quelle?',
        },
        {
          field: 'row_spacing_m', local_value: 0.4, public_value: 0.3, locally_changed: true, pinnable: true,
          not_accepted: true, moderator_note: '',
        },
        { field: 'harvest_duration_days', local_value: 20, public_value: 30, pinnable: true },
      ],
    });

    const generalBox = screen.getByTestId('public-crop-sync-general-notes');
    expect(generalBox).toHaveTextContent('Rückmeldung der Moderation');
    expect(generalBox).toHaveTextContent('Danke, die Wachstumsdauer passt gut.');
    expect(screen.getAllByText('Danke, die Wachstumsdauer passt gut.')).toHaveLength(1);
    expect(screen.getByTestId('public-crop-sync-moderator-note-distance_within_row_m'))
      .toHaveTextContent('Rückmeldung der Moderation: Welche Quelle?');
    expect(screen.queryByTestId('public-crop-sync-moderator-note-row_spacing_m')).not.toBeInTheDocument();
  });

  it('renders nothing above the list when there is no general moderator note (#3361)', async () => {
    await openDialog({
      ...varietyRenameUpdate,
      moderator_notes: [],
      changes: [
        {
          field: 'growth_duration_pre_cultivation_days', local_value: 70, public_value: 80, locally_changed: true, pinnable: true,
          not_accepted: true, moderator_note: '',
        },
      ],
    });

    expect(screen.queryByTestId('public-crop-sync-general-notes')).not.toBeInTheDocument();
    expect(screen.queryByTestId('public-crop-sync-moderator-note-growth_duration_pre_cultivation_days')).not.toBeInTheDocument();
  });
});
