import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import type { Crop, CropBulkLibraryUpdatePreview, CropBulkLibraryUpdateResult } from '../api/types';
import { CropBulkLibraryUpdateDialog } from '../crops/CropBulkLibraryUpdateDialog';
import { CropBulkSelectionActions } from '../crops/CropBulkSelectionControls';
import { useProjectCropSelection } from '../crops/useProjectCropSelection';
import { getBatchSummary } from '../pages/cropsHistoryUtils';
import i18n from '../i18n';
import { UsCustomaryProject } from './helpers/unitSystem';

const api = vi.hoisted(() => ({
  bulkLibraryUpdatePreview: vi.fn(),
  bulkLibraryUpdate: vi.fn(),
}));

vi.mock('../api/api', () => ({ cropAPI: api }));

function makePreview(overrides: Partial<CropBulkLibraryUpdatePreview> = {}): CropBulkLibraryUpdatePreview {
  return {
    preview_token: 'tok-safe',
    summary: {
      selected_count: 3,
      eligible_count: 2,
      up_to_date_count: 0,
      rejected_count: 0,
      unlinked_count: 1,
      unavailable_count: 0,
      error_count: 0,
      safe_update_count: 2,
      safe_fill_count: 1,
      protected_pin_count: 1,
      conflict_count: 0,
      crops_with_conflicts_count: 0,
    },
    items: [
      {
        crop_id: 10,
        crop_name: 'Tomate',
        variety: '',
        is_variety: false,
        parent_crop_id: null,
        status: 'eligible',
        unavailable_reason: null,
        error_code: null,
        public_crop_id: 100,
        public_crop_name: 'Tomate',
        local_version: 1,
        public_version: 2,
        has_trusted_baseline: true,
        inherits_from_parent_update: false,
        safe_update_count: 1,
        safe_fill_count: 1,
        protected_pin_count: 1,
        conflict_count: 0,
        groups: [
          {
            group: 'growth_duration_pre_cultivation_days',
            fields: ['growth_duration_pre_cultivation_days'],
            classification: 'safe_update',
            conflict_reason: null,
            pinnable: true,
            pin_blocked_reason: null,
            local_inherited: false,
            writes_library_value: true,
            changes: [{
              field: 'growth_duration_pre_cultivation_days',
              local_value: 60,
              public_value: 70,
              baseline_value: 60,
              pinnable: true,
              pin_blocked_reason: null,
              local_inherited: false,
            }],
          },
          {
            group: 'sowing_depth',
            fields: ['sowing_depth_m', 'sowing_depth_max_m'],
            classification: 'safe_fill',
            conflict_reason: null,
            pinnable: false,
            pin_blocked_reason: 'empty',
            local_inherited: false,
            writes_library_value: true,
            changes: [
              {
                field: 'sowing_depth_m',
                local_value: null,
                public_value: 0.01,
                baseline_value: null,
                pinnable: false,
                pin_blocked_reason: 'empty',
                local_inherited: false,
              },
              {
                field: 'sowing_depth_max_m',
                local_value: null,
                public_value: 0.02,
                baseline_value: null,
                pinnable: false,
                pin_blocked_reason: 'empty',
                local_inherited: false,
              },
            ],
          },
          {
            group: 'harvest_duration_days',
            fields: ['harvest_duration_days'],
            classification: 'protected_pin',
            conflict_reason: null,
            pinnable: false,
            pin_blocked_reason: null,
            local_inherited: false,
            writes_library_value: true,
            changes: [{
              field: 'harvest_duration_days',
              local_value: 45,
              public_value: 50,
              baseline_value: 40,
              pinnable: true,
              pin_blocked_reason: null,
              local_inherited: false,
            }],
          },
        ],
      },
      {
        crop_id: 11,
        crop_name: 'Paprika',
        variety: 'Pusztagold',
        is_variety: true,
        parent_crop_id: null,
        status: 'eligible',
        unavailable_reason: null,
        error_code: null,
        public_crop_id: 101,
        public_crop_name: 'Paprika (Pusztagold)',
        local_version: 1,
        public_version: 2,
        has_trusted_baseline: true,
        inherits_from_parent_update: false,
        safe_update_count: 1,
        safe_fill_count: 0,
        protected_pin_count: 0,
        conflict_count: 0,
        groups: [
          {
            group: 'growth_duration_pre_cultivation_days',
            fields: ['growth_duration_pre_cultivation_days'],
            classification: 'safe_update',
            conflict_reason: null,
            pinnable: true,
            pin_blocked_reason: null,
            local_inherited: false,
            writes_library_value: true,
            changes: [{
              field: 'growth_duration_pre_cultivation_days',
              local_value: 75,
              public_value: 80,
              baseline_value: 75,
              pinnable: true,
              pin_blocked_reason: null,
              local_inherited: false,
            }],
          },
        ],
      },
      {
        crop_id: 12,
        crop_name: 'Eigener Kohl',
        variety: '',
        is_variety: false,
        parent_crop_id: null,
        status: 'unlinked',
        unavailable_reason: null,
        error_code: null,
        public_crop_id: null,
        public_crop_name: null,
        local_version: null,
        public_version: null,
        has_trusted_baseline: false,
        inherits_from_parent_update: false,
        safe_update_count: 0,
        safe_fill_count: 0,
        protected_pin_count: 0,
        conflict_count: 0,
        groups: [],
      },
    ],
    ...overrides,
  };
}

function makeConflictPreview(): CropBulkLibraryUpdatePreview {
  const base = makePreview();
  return {
    ...base,
    preview_token: 'tok-conflict',
    summary: {
      ...base.summary,
      conflict_count: 2,
      crops_with_conflicts_count: 1,
    },
    items: [
      {
        ...base.items[0],
        conflict_count: 2,
        groups: [
          ...base.items[0].groups,
          {
            group: 'expected_yield',
            fields: ['expected_yield'],
            classification: 'conflict',
            conflict_reason: 'both_changed',
            pinnable: true,
            pin_blocked_reason: null,
            local_inherited: false,
            writes_library_value: true,
            changes: [{
              field: 'expected_yield',
              local_value: 6.5,
              public_value: 5.0,
              baseline_value: 4.0,
              pinnable: true,
              pin_blocked_reason: null,
              local_inherited: false,
            }],
          },
          {
            group: 'notes',
            fields: ['notes'],
            classification: 'conflict',
            conflict_reason: 'locally_cleared',
            pinnable: false,
            pin_blocked_reason: 'empty',
            local_inherited: false,
            writes_library_value: true,
            changes: [{
              field: 'notes',
              local_value: '',
              public_value: 'Sonniger Standort',
              baseline_value: 'Alter Hinweis',
              pinnable: false,
              pin_blocked_reason: 'empty',
              local_inherited: false,
            }],
          },
        ],
      },
      ...base.items.slice(1),
    ],
  };
}

function makeResult(overrides: Partial<CropBulkLibraryUpdateResult> = {}): CropBulkLibraryUpdateResult {
  return {
    batch_id: 55,
    updated_count: 2,
    skipped_count: 1,
    conflict_count: 0,
    failed_count: 0,
    applied_safe_updates: 2,
    applied_safe_fills: 1,
    applied_conflict_library: 0,
    kept_local_conflicts: 0,
    pinned_conflicts: 0,
    protected_pins: 1,
    outcomes: [],
    ...overrides,
  };
}

function SelectionBarHarness({ crops, initialIds }: { crops: Crop[]; initialIds: number[] }) {
  const selection = useProjectCropSelection(7, crops);
  if (!selection.selected) {
    return <button type="button" onClick={() => {
      selection.toggle();
    }}>start</button>;
  }
  return (
    <>
      <button type="button" onClick={() => selection.setSelected(initialIds, true)}>pick</button>
      <CropBulkSelectionActions selection={selection} visibleIds={crops.map((c) => c.id!)} />
      {selection.libraryUpdateTarget ? (
        <span data-testid="opened-target">{selection.libraryUpdateTarget.crop_ids.join(',')}</span>
      ) : null}
    </>
  );
}

beforeEach(async () => {
  api.bulkLibraryUpdatePreview.mockReset();
  api.bulkLibraryUpdate.mockReset();
  await i18n.changeLanguage('de');
});

describe('CropBulkSelectionActions bulk library update trigger', () => {
  it('shows eligible count, disables when 0, and opens with selected IDs when eligible > 0', () => {
    const crops: Crop[] = [
      { id: 1, name: 'Tomate', source_public_crop: 10, public_update_available: true },
      { id: 2, name: 'Möhre', source_public_crop: 11, public_update_available: false },
      { id: 3, name: 'Eigene Kultur' },
    ];
    render(<SelectionBarHarness crops={crops} initialIds={[1, 2, 3]} />);
    fireEvent.click(screen.getByText('start'));

    const actionBtn = screen.getByTestId('crop-bulk-library-update-action');
    expect(actionBtn).toBeDisabled();
    expect(actionBtn).toHaveTextContent('Aus Bibliothek übernehmen (0)');

    fireEvent.click(screen.getByText('pick'));
    expect(actionBtn).not.toBeDisabled();
    expect(actionBtn).toHaveTextContent('Aus Bibliothek übernehmen (1)');

    fireEvent.click(actionBtn);
    expect(screen.getByTestId('opened-target')).toHaveTextContent('1,2,3');
  });
});

describe('CropBulkLibraryUpdateDialog', () => {
  it('omits conflict controls when there are no conflicts, supports expandable details and single confirmation', async () => {
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: makePreview() });
    api.bulkLibraryUpdate.mockResolvedValue({ data: makeResult() });
    const onComplete = vi.fn();
    const onClose = vi.fn();

    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }}
        onClose={onClose}
        onComplete={onComplete}
      />,
    );

    await screen.findByTestId('bulk-library-summary');
    expect(screen.queryByTestId('bulk-library-conflict-strategy')).not.toBeInTheDocument();
    expect(screen.getByTestId('bulk-library-skipped-summary')).toHaveTextContent('1 nicht verknüpft');
    expect(screen.getByTestId('bulk-library-pull-only-note')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /teilen|veröffentlichen/i })).not.toBeInTheDocument();

    // Expand proposed details and check logical sowing_depth range formatting.
    fireEvent.click(screen.getByTestId('bulk-library-details-toggle'));
    const details = await screen.findByTestId('bulk-library-details-panel');
    expect(details).toHaveTextContent('Tomate');
    expect(details).toHaveTextContent('Saattiefe (cm)');
    expect(details).toHaveTextContent('1–2 cm');
    expect(details).toHaveTextContent('Eigener Kohl');

    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(api.bulkLibraryUpdate).toHaveBeenCalledWith(expect.objectContaining({
      expected_project_id: 7,
      crop_ids: [10, 11, 12],
      preview_token: 'tok-safe',
      conflict_strategy: 'keep_local',
    }));
  });

  it('takes a conflict that is only rounding from the library without asking (#3231)', async () => {
    const preview = makeConflictPreview();
    const conflict = preview.items[0].groups.find((group) => group.group === 'expected_yield')!;
    // 6.5 and 6.4994 kg/m² both read 1.33 lb/ft².
    conflict.changes[0].public_value = 6.4994;
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: preview });
    api.bulkLibraryUpdate.mockResolvedValue({ data: makeResult() });
    const crops = [{ id: 10, name: 'Tomate', harvest_method: 'per_sqm' }] as Crop[];
    render(
      <UsCustomaryProject>
        <CropBulkLibraryUpdateDialog target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }} crops={crops}
          onClose={vi.fn()} onComplete={vi.fn()} />
      </UsCustomaryProject>,
    );

    await screen.findByTestId('bulk-library-conflict-strategy');
    fireEvent.click(screen.getByRole('radio', { name: /Einzeln entscheiden/i }));
    expect(await screen.findByTestId('bulk-library-decision-10-notes-library')).toBeInTheDocument();
    expect(screen.queryByTestId('bulk-library-decision-10-expected_yield-library')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    await waitFor(() => expect(api.bulkLibraryUpdate).toHaveBeenCalledWith(expect.objectContaining({
      conflict_strategy: 'individual',
      decisions: [{ crop_id: 10, groups: { expected_yield: 'take_library', notes: 'keep_local' } }],
    })));
  });

  it('cannot be started when only a pinned value differs by rounding (#3231)', async () => {
    const preview = makeConflictPreview();
    const [crop] = preview.items;
    const group = crop.groups.find((item) => item.group === 'expected_yield')!;
    group.classification = 'protected_pin';
    group.changes[0].public_value = 6.4994;
    api.bulkLibraryUpdatePreview.mockResolvedValue({
      data: {
        ...preview,
        summary: { ...preview.summary, safe_update_count: 0, safe_fill_count: 0, protected_pin_count: 1, conflict_count: 0, crops_with_conflicts_count: 0 },
        items: [{ ...crop, groups: [group], safe_update_count: 0, safe_fill_count: 0, protected_pin_count: 1, conflict_count: 0 }],
      },
    });
    const crops = [{ id: 10, name: 'Tomate', harvest_method: 'per_sqm' }] as Crop[];
    render(
      <UsCustomaryProject>
        <CropBulkLibraryUpdateDialog target={{ expected_project_id: 7, crop_ids: [10] }} crops={crops}
          onClose={vi.fn()} onComplete={vi.fn()} />
      </UsCustomaryProject>,
    );
    await screen.findByTestId('bulk-library-summary');
    expect(screen.getByTestId('bulk-library-confirm-button')).toBeDisabled();
  });

  it('defaults to keep_local for conflicts, preserves individual decisions across strategy switches, and submits mixed decisions', async () => {
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: makeConflictPreview() });
    api.bulkLibraryUpdate.mockResolvedValue({ data: makeResult({ pinned_conflicts: 1, applied_conflict_library: 1 }) });
    const onComplete = vi.fn();

    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }}
        onClose={vi.fn()}
        onComplete={onComplete}
      />,
    );

    await screen.findByTestId('bulk-library-conflict-strategy');
    const keepLocalRadio = screen.getByRole('radio', { name: /Lokale Werte behalten/i });
    const takeLibraryRadio = screen.getByRole('radio', { name: /Bibliothekswerte übernehmen/i });
    const individualRadio = screen.getByRole('radio', { name: /Einzeln entscheiden/i });
    expect(keepLocalRadio).toBeChecked();

    // Switch to individual review and choose pin for expected_yield, library for notes.
    fireEvent.click(individualRadio);
    await screen.findByTestId('bulk-library-individual-review');

    // Locally cleared empty notes cannot be pinned (disabled option).
    const notesPinCard = screen.getByTestId('bulk-library-decision-10-notes-pin');
    expect(notesPinCard).toHaveAttribute('data-disabled', 'true');

    fireEvent.click(screen.getByTestId('bulk-library-decision-10-expected_yield-pin'));
    fireEvent.click(screen.getByTestId('bulk-library-decision-10-notes-library'));
    expect(screen.getByTestId('bulk-library-decision-10-expected_yield-pin')).toHaveAttribute('data-selected', 'true');

    // Switch away to take_library and back to individual: choices must be preserved!
    fireEvent.click(takeLibraryRadio);
    expect(screen.queryByTestId('bulk-library-individual-review')).not.toBeInTheDocument();
    fireEvent.click(individualRadio);
    expect(screen.getByTestId('bulk-library-decision-10-expected_yield-pin')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('bulk-library-decision-10-notes-library')).toHaveAttribute('data-selected', 'true');

    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
    expect(api.bulkLibraryUpdate).toHaveBeenCalledWith(expect.objectContaining({
      conflict_strategy: 'individual',
      decisions: [{
        crop_id: 10,
        groups: {
          expected_yield: 'keep_local_and_pin',
          notes: 'take_library',
        },
      }],
    }));
  });

  it('puts the focus on the radio of a clicked value box, so arrow keys stay in the row (#3434)', async () => {
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: makeConflictPreview() });
    const user = userEvent.setup();
    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }}
        onClose={vi.fn()}
        onComplete={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole('radio', { name: /Einzeln entscheiden/i }));
    const box = await screen.findByTestId('bulk-library-decision-10-expected_yield-keep');
    const radio = within(box).getByRole('radio');

    await user.click(box);
    expect(radio).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    const pin = within(screen.getByTestId('bulk-library-decision-10-expected_yield-pin')).getByRole('radio');
    expect(pin).toHaveFocus();
    expect(pin).toBeChecked();
  });

  it('cancels without mutations, handles stale preview & network retry with same request_id, and shows partial outcomes', async () => {
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: makePreview() });
    const onClose = vi.fn();
    const { unmount } = render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }}
        onClose={onClose}
        onComplete={vi.fn()}
      />,
    );
    await screen.findByTestId('bulk-library-summary');
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.bulkLibraryUpdate).not.toHaveBeenCalled();
    unmount();

    // Retry keeps exact same request_id after transient error, then displays partial conflict outcome.
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: makePreview() });
    api.bulkLibraryUpdate
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({
        data: makeResult({
          updated_count: 1,
          conflict_count: 1,
          outcomes: [{
            crop_id: 10,
            crop_name: 'Tomate',
            variety: '',
            status: 'conflict',
            reason: 'crop_name_conflict',
            applied_groups: [],
            kept_local_groups: [],
            pinned_groups: [],
            protected_pin_groups: [],
            remaining_conflict_count: 1,
          }],
        }),
      });
    const onPartialRefresh = vi.fn();
    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }}
        onClose={vi.fn()}
        onComplete={vi.fn()}
        onPartialRefresh={onPartialRefresh}
      />,
    );
    await screen.findByTestId('bulk-library-summary');
    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    await screen.findByTestId('bulk-library-unknown-outcome');

    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    const partial = await screen.findByTestId('bulk-library-partial-outcome');
    expect(within(partial).getByText(/Tomate/)).toBeInTheDocument();
    expect(onPartialRefresh).toHaveBeenCalledTimes(1);
    const firstReqId = api.bulkLibraryUpdate.mock.calls[0][0].request_id;
    const secondReqId = api.bulkLibraryUpdate.mock.calls[1][0].request_id;
    expect(firstReqId).toBe(secondReqId);
  });

  it('formats grouped history summary and undo label for bulk library updates', () => {
    const t = i18n.getFixedT('de', 'crops');
    expect(getBatchSummary({
      id: 1,
      history_date: '2026-12-10T00:00:00Z',
      is_batch: true,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'public_library_bulk_update', updated_count: 3 },
      changes: [],
    }, t)).toBe('3 Kulturen aus der Kulturbibliothek aktualisiert');

    expect(getBatchSummary({
      id: 2,
      history_date: '2026-12-10T00:00:00Z',
      is_batch: true,
      batch_operation_type: 'batch_reverted',
      batch_context: { reverted_operation_type: 'crop_import', source: 'public_library_bulk_update' },
      changes: [],
    }, t)).toBe('Aktualisierung aus der Kulturbibliothek rückgängig gemacht');
  });

  it('shows out-of-range fields in bulk preview, details, conflict review, and apply outcome counted separately', async () => {
    const blockedPreview = makeConflictPreview();
    blockedPreview.items[0].groups[0].changes[0].pull_blocked_reason = 'library_value_out_of_range';
    blockedPreview.items[0].groups[3].changes[0].pull_blocked_reason = 'library_value_out_of_range';
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: blockedPreview });
    api.bulkLibraryUpdate.mockResolvedValue({
      data: makeResult({
        updated_count: 2,
        skipped_count: 1,
        conflict_count: 0,
        failed_count: 0,
        applied_safe_updates: 1,
        blocked_fields_count: 1,
        outcomes: [
          {
            crop_id: 10,
            crop_name: 'Tomate',
            variety: '',
            status: 'updated',
            reason: null,
            applied_groups: ['sowing_depth'],
            kept_local_groups: [],
            pinned_groups: [],
            protected_pin_groups: ['harvest_duration_days'],
            remaining_conflict_count: 0,
            blocked_fields: ['growth_duration_pre_cultivation_days'],
          },
        ],
      }),
    });
    const onComplete = vi.fn();
    const onPartialRefresh = vi.fn();

    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }}
        onClose={vi.fn()}
        onComplete={onComplete}
        onPartialRefresh={onPartialRefresh}
      />,
    );

    const blockedAlert = await screen.findByTestId('bulk-library-blocked-preview');
    expect(blockedAlert).toHaveTextContent('2 Felder nicht übernommen.');
    expect(blockedAlert).toHaveTextContent('Tomate');
    expect(blockedAlert).toHaveTextContent('Wachstumsdauer (Tage)');
    expect(screen.getByTestId('bulk-library-summary')).toHaveTextContent('Nicht übernommene Felder');

    fireEvent.click(screen.getByTestId('bulk-library-details-toggle'));
    const detailBlocked = await screen.findByTestId('bulk-library-detail-blocked-10-growth_duration_pre_cultivation_days');
    expect(detailBlocked).toHaveTextContent('Wird nicht übernommen: Der Wert in der Kulturbibliothek liegt außerhalb des erlaubten Bereichs.');
    expect(screen.getByTestId('bulk-library-details-panel')).toHaveTextContent('Nicht übernommen');

    fireEvent.click(screen.getByRole('radio', { name: /Einzeln entscheiden/i }));
    await screen.findByTestId('bulk-library-individual-review');
    expect(screen.getByTestId('bulk-library-decision-10-expected_yield-library')).toHaveAttribute('data-disabled', 'true');
    expect(screen.getByTestId('bulk-library-pull-blocked-hint-10-expected_yield'))
      .toHaveTextContent('Wird nicht übernommen: Der Wert in der Kulturbibliothek liegt außerhalb des erlaubten Bereichs.');

    fireEvent.click(screen.getByRole('button', { name: 'Alle aus Bibliothek' }));
    expect(screen.getByTestId('bulk-library-decision-10-expected_yield-keep')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('bulk-library-decision-10-notes-library')).toHaveAttribute('data-selected', 'true');

    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    const partial = await screen.findByTestId('bulk-library-partial-outcome');
    expect(onComplete).not.toHaveBeenCalled();
    expect(onPartialRefresh).toHaveBeenCalledTimes(1);
    expect(partial).toHaveTextContent('1 Feld nicht übernommen.');
    expect(partial).toHaveTextContent('2 aktualisiert · 1 übersprungen.');
    const blockedOutcomes = within(partial).getByTestId('bulk-library-blocked-outcomes');
    expect(blockedOutcomes).toHaveTextContent('Tomate');
    expect(blockedOutcomes).toHaveTextContent('Wachstumsdauer (Tage)');
    expect(blockedOutcomes).toHaveTextContent('Der Wert in der Kulturbibliothek liegt außerhalb des erlaubten Bereichs.');
  });

  it('uses warning severity when a bulk apply only skips out-of-range fields with no errors or conflicts', async () => {
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: makePreview() });
    api.bulkLibraryUpdate.mockResolvedValue({
      data: makeResult({
        updated_count: 0,
        skipped_count: 1,
        conflict_count: 0,
        failed_count: 0,
        applied_safe_updates: 0,
        blocked_fields_count: 1,
        outcomes: [
          {
            crop_id: 10,
            crop_name: 'Tomate',
            variety: '',
            status: 'skipped',
            reason: 'kept_local',
            applied_groups: [],
            kept_local_groups: ['notes'],
            pinned_groups: [],
            protected_pin_groups: [],
            remaining_conflict_count: 1,
            blocked_fields: ['growth_duration_pre_cultivation_days'],
          },
        ],
      }),
    });

    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10] }}
        onClose={vi.fn()}
        onComplete={vi.fn()}
      />,
    );

    await screen.findByTestId('bulk-library-summary');
    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    const partial = await screen.findByTestId('bulk-library-partial-outcome');
    expect(within(partial).getByRole('alert')).toHaveClass('MuiAlert-colorWarning');
    expect(partial).toHaveTextContent('1 Feld nicht übernommen.');
  });

  it('announces how many crops change with the choice and names each skipped crop once (#3366)', async () => {
    const preview = makeConflictPreview();
    preview.summary.selected_count = 3;
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: preview });
    const outcome = {
      variety: '', applied_groups: [], pinned_groups: [], protected_pin_groups: [],
      remaining_conflict_count: 0,
    };
    api.bulkLibraryUpdate.mockResolvedValue({
      data: makeResult({
        updated_count: 1,
        skipped_count: 2,
        kept_local_conflicts: 1,
        blocked_fields_count: 1,
        outcomes: [
          {
            ...outcome, crop_id: 11, crop_name: 'Mangold', status: 'skipped',
            reason: 'unlinked', kept_local_groups: [],
          },
          {
            ...outcome, crop_id: 12, crop_name: 'Kohl', status: 'skipped', reason: 'kept_local',
            kept_local_groups: ['notes'], blocked_fields: ['growth_duration_pre_cultivation_days'],
          },
        ],
      }),
    });

    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10, 11, 12] }}
        onClose={vi.fn()}
        onComplete={vi.fn()}
      />,
    );

    const count = await screen.findByTestId('bulk-library-change-count');
    expect(count).toHaveTextContent('2 von 3 Kulturen werden aktualisiert.');

    fireEvent.click(screen.getByTestId('bulk-library-confirm-button'));
    const partial = await screen.findByTestId('bulk-library-partial-outcome');
    expect(partial).toHaveTextContent('1 aktualisiert · 2 übersprungen · 1 eigener Wert behalten.');
    expect(partial).not.toHaveTextContent('Konflikte');
    expect(partial).not.toHaveTextContent('fehlgeschlagen');
    const skipped = within(partial).getByTestId('bulk-library-skipped-outcomes');
    expect(skipped).toHaveTextContent('Mangold: Nicht mit der Kulturbibliothek verknüpft');
    expect(skipped).toHaveTextContent('Kohl: 1 eigener Wert behalten · ');
    expect(skipped).toHaveTextContent('Wachstumsdauer (Tage) — Der Wert in der Kulturbibliothek');
    expect(within(partial).getAllByText('Kohl')).toHaveLength(1);
    expect(within(partial).queryByTestId('bulk-library-blocked-outcomes')).not.toBeInTheDocument();
  });

  it('counts only applicable values, so a run that would write nothing cannot be started (#3236)', async () => {
    const preview = makeConflictPreview();
    const [crop] = preview.items;
    // Only a skipped safe value and conflicts are left; every conflict is skipped too.
    const groups = [crop.groups[0], ...crop.groups.filter((group) => group.classification === 'conflict')];
    for (const group of groups) {
      group.changes[0].pull_blocked_reason = 'library_value_out_of_range';
      group.writes_library_value = false;
    }
    api.bulkLibraryUpdatePreview.mockResolvedValue({
      data: {
        ...preview,
        summary: { ...preview.summary, safe_update_count: 0, safe_fill_count: 0, protected_pin_count: 0 },
        items: [{ ...crop, groups, safe_update_count: 0, safe_fill_count: 0 }],
      },
    });

    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10] }}
        onClose={vi.fn()}
        onComplete={vi.fn()}
      />,
    );

    const summary = await screen.findByTestId('bulk-library-summary');
    expect(within(summary).getByText('Sicher aktualisierte Werte').nextElementSibling).toHaveTextContent('0');
    expect(within(summary).getByText('Nicht übernommene Felder').nextElementSibling).toHaveTextContent('3');
    const confirm = screen.getByTestId('bulk-library-confirm-button');
    expect(confirm).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: /Bibliothekswerte übernehmen/i }));
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveClass('MuiButton-colorPrimary');
    const user = userEvent.setup();
    await user.hover(confirm.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip'))
      .toHaveTextContent('Mit der aktuellen Einstellung würden keine Änderungen übernommen');
  });

  it('lets an option that cannot be chosen fill its column like the others (#3236)', async () => {
    const preview = makeConflictPreview();
    preview.items[0].groups[3].changes[0].pull_blocked_reason = 'library_value_out_of_range';
    api.bulkLibraryUpdatePreview.mockResolvedValue({ data: preview });

    render(
      <CropBulkLibraryUpdateDialog
        target={{ expected_project_id: 7, crop_ids: [10] }}
        onClose={vi.fn()}
        onComplete={vi.fn()}
      />,
    );

    await screen.findByTestId('bulk-library-summary');
    fireEvent.click(screen.getByRole('radio', { name: /Einzeln entscheiden/i }));
    expect(await screen.findByTestId('bulk-library-decision-10-expected_yield-library'))
      .toHaveStyle({ flexGrow: '1' });
    expect(screen.getByTestId('bulk-library-decision-10-notes-pin')).toHaveStyle({ flexGrow: '1' });
  });

  it.each([
    [1, 1, 'Umgang mit 1 abweichendem lokalen Wert (1 Kultur)'],
    [2, 1, 'Umgang mit 2 abweichenden lokalen Werten (1 Kultur)'],
    [2, 2, 'Umgang mit 2 abweichenden lokalen Werten (2 Kulturen)'],
  ] as const)(
    'pluralizes conflict count (%i) and crop count (%i) independently in the conflict heading (#3345)',
    async (conflictCount, cropsWithConflictsCount, expectedHeading) => {
      const preview = makeConflictPreview();
      api.bulkLibraryUpdatePreview.mockResolvedValue({
        data: {
          ...preview,
          summary: {
            ...preview.summary,
            conflict_count: conflictCount,
            crops_with_conflicts_count: cropsWithConflictsCount,
          },
        },
      });

      render(
        <CropBulkLibraryUpdateDialog
          target={{ expected_project_id: 7, crop_ids: [10] }}
          onClose={vi.fn()}
          onComplete={vi.fn()}
        />,
      );

      const strategyBox = await screen.findByTestId('bulk-library-conflict-strategy');
      expect(within(strategyBox).getByText(expectedHeading)).toBeInTheDocument();
    },
  );
});
