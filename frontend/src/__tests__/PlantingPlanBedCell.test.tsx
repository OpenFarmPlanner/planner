import { useRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDialogEditCellRequests, DialogEditCellContext } from '../components/data-grid/DialogEditCellContext';
import { PlantingPlanBedCell } from '../components/planting-plans/PlantingPlanBedCell';
import type { BedPickerOption, BedPickerResult } from '../components/planting-plans/bedPickerOptions';

vi.mock('../components/planting-plans/rotation/useRotationQueries', () => ({
  useBedSuggestions: () => ({
    data: {
      results: [
        { bed_id: 10, has_enough_area: true, free_area_sqm: 18.8, status: 'ok', findings: [] },
        { bed_id: 11, has_enough_area: true, free_area_sqm: 18.8, status: 'ok', findings: [] },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock('../components/planting-plans/rotation/RotationCheckPanel', () => ({
  RotationCheckPanel: ({ bedLabel }: { bedLabel: string }) => (
    <div data-testid="rotation-check-panel">Rotation details for {bedLabel}</div>
  ),
}));

vi.mock('../components/planting-plans/rotation/useFamilyNameResolver', () => ({
  useFamilyNameResolver: () => (_key: string | null | undefined, fallback?: string | null) => fallback ?? '',
}));

const bedOptions: BedPickerResult[] = [
  { kind: 'location', id: 1, name: 'Hofgarten', locationId: 1, fieldId: null, locationName: 'Hofgarten', fieldName: '', areaSqm: null, searchText: 'hofgarten' },
  { kind: 'field', id: 2, name: 'Frühbeete Nord', locationId: 1, fieldId: 2, locationName: 'Hofgarten', fieldName: 'Frühbeete Nord', areaSqm: null, searchText: 'hofgarten frühbeete nord' },
  { kind: 'bed', id: 10, name: 'Salat 1', locationId: 1, fieldId: 2, locationName: 'Hofgarten', fieldName: 'Frühbeete Nord', areaSqm: 18.8, searchText: 'hofgarten frühbeete nord salat 1' },
  { kind: 'bed', id: 11, name: 'Salat 2', locationId: 1, fieldId: 2, locationName: 'Hofgarten', fieldName: 'Frühbeete Nord', areaSqm: 18.8, searchText: 'hofgarten frühbeete nord salat 2' },
];

const selectedBed: BedPickerOption = bedOptions[2] as BedPickerOption;

function BedCellHarness({
  editing = false,
  readOnly = false,
  rotationReadOnly,
  assigned = true,
  rotationStatus = null,
  onSelect = vi.fn().mockResolvedValue(true),
  onAccept = vi.fn().mockResolvedValue(undefined),
  openOnCellClick = false,
}: {
  editing?: boolean;
  readOnly?: boolean;
  rotationReadOnly?: boolean;
  assigned?: boolean;
  rotationStatus?: 'conflict' | 'accepted' | 'info' | null;
  onSelect?: (bedId: number, freeAreaSqm: number | null) => Promise<boolean>;
  onAccept?: (accepted: boolean) => Promise<void>;
  openOnCellClick?: boolean;
}) {
  const [requests] = useState(createDialogEditCellRequests);
  const cellRef = useRef<HTMLDivElement>(null);

  return (
    <DialogEditCellContext.Provider value={requests}>
      <div
        ref={cellRef}
        role="gridcell"
        data-field="bed"
        onClick={(event) => {
          if (!openOnCellClick || readOnly) return;
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('button, input, a[href]')) return;
          requests.open(1, 'bed');
        }}
      >
        <PlantingPlanBedCell
          rowId={1}
          field="bed"
          hasFocus
          readOnly={readOnly}
          rotationReadOnly={rotationReadOnly}
          editing={editing}
          path={assigned
            ? { locationName: 'Hofgarten', fieldName: 'Frühbeete Nord', name: 'Salat 1' }
            : { locationName: '', fieldName: '', name: '' }}
          options={bedOptions}
          selected={assigned ? selectedBed : undefined}
          rotation={{
            bedId: assigned ? 10 : null,
            cropId: 5,
            plantingDate: '2026-04-10',
            endDate: '2026-06-01',
            areaSqm: 2,
            planId: 1,
            cultivationType: 'pre_cultivation',
            growingMethodId: null,
            cultureLabel: 'Salat',
            status: rotationStatus,
            findings: rotationStatus === 'conflict' ? [{
              family_key: 'Asteraceae',
              family_name: 'Korbblütler',
              earliest_year: 2029,
              required_break_years: 3,
              actual_break_years: 0,
              prior_plan_id: 99,
              prior_crop_name: 'Salat',
              prior_season_year: 2025,
              kind: 'conflict',
            } as never] : null,
          }}
          onSelect={onSelect}
          onAccept={onAccept}
        />
      </div>
    </DialogEditCellContext.Provider>
  );
}

describe('PlantingPlanBedCell', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows no edit frame or dropdown arrow when the row is not being edited', () => {
    render(<BedCellHarness editing={false} />);
    expect(screen.getByText('Salat 1')).toBeInTheDocument();
    expect(screen.queryByTestId('bed-cell-dropdown-arrow')).not.toBeInTheDocument();
  });

  it('shows the dropdown arrow while the row is being edited and unlocked, for both placeholder and assigned bed', () => {
    const { rerender } = render(<BedCellHarness editing assigned={false} />);
    expect(screen.getByText('Anbaufläche wählen')).toBeInTheDocument();
    expect(screen.getByTestId('bed-cell-dropdown-arrow')).toBeInTheDocument();

    rerender(<BedCellHarness editing assigned />);
    expect(screen.getByText('Salat 1')).toBeInTheDocument();
    expect(screen.getByTestId('bed-cell-dropdown-arrow')).toBeInTheDocument();
  });

  it('shows neither edit frame nor dropdown arrow for a locked growing area even while editing', () => {
    render(<BedCellHarness editing readOnly />);
    expect(screen.getByText('Salat 1')).toBeInTheDocument();
    expect(screen.queryByTestId('bed-cell-dropdown-arrow')).not.toBeInTheDocument();
  });

  it('keeps rotation conflict details reachable when only the bed choice is locked (#3309)', async () => {
    const user = userEvent.setup();
    render(<BedCellHarness editing readOnly rotationReadOnly={false} openOnCellClick rotationStatus="conflict" />);

    expect(screen.queryByTestId('bed-cell-dropdown-arrow')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('rotation-status-button'));
    expect(screen.getByTestId('rotation-check-panel')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' })).not.toBeInTheDocument();
  });

  it('opens the picker with focus in the search field on single click and keeps it open on a trailing double click without removing scope or selecting a bed', async () => {
    const onSelect = vi.fn().mockResolvedValue(true);
    render(<BedCellHarness editing openOnCellClick onSelect={onSelect} />);

    // First click opens the picker with focus in the search combobox.
    fireEvent.click(screen.getByRole('gridcell'), { detail: 1 });
    const search = screen.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' });
    expect(search).toHaveFocus();
    const scopeChip = screen.getByRole('button', { name: 'Filter „Frühbeete Nord“ entfernen' });
    expect(scopeChip).toBeInTheDocument();

    // Second click of a double-click gesture landing on the newly mounted scope chip or an option
    // must neither remove the scope nor select a bed nor dismiss the picker.
    fireEvent.mouseDown(scopeChip);
    fireEvent.click(scopeChip, { detail: 2 });
    fireEvent.doubleClick(scopeChip);

    expect(screen.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Filter „Frühbeete Nord“ entfernen' })).toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('keeps the picker open on Escape and restores focus to the cell text span', async () => {
    const user = userEvent.setup();
    render(<BedCellHarness editing openOnCellClick />);

    fireEvent.click(screen.getByRole('gridcell'), { detail: 1 });
    const search = screen.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' });
    expect(search).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' })).not.toBeInTheDocument();
    expect(screen.getByText('Salat 1').closest('span[tabindex]')).toHaveFocus();
  });

  it('opens only the rotation details dialog when clicking the rotation icon once in an edited row', async () => {
    const user = userEvent.setup();
    render(<BedCellHarness editing openOnCellClick rotationStatus="conflict" />);

    const rotationButton = screen.getByTestId('rotation-status-button');
    await user.click(rotationButton);

    expect(screen.getByTestId('rotation-check-panel')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' })).not.toBeInTheDocument();
  });
});
