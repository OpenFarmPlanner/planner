import { createRef } from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GridEditErrorAlert } from '../components/data-grid/GridEditErrorAlert';
import { focusFirstGridEditErrorAction } from '../components/data-grid/keyboardNavigation';
import { RecordPlannedStartAction } from '../components/planting-plans/RecordPlannedStartAction';
import { mockT } from './helpers/testI18n';

vi.mock('../i18n', () => ({
  useTranslation: () => ({ t: mockT }),
}));

describe('GridEditErrorAlert and RecordPlannedStartAction (#2844)', () => {
  it('focuses the error-specific action first when present', () => {
    const alertRef = createRef<HTMLDivElement>();
    const onRecord = vi.fn();
    const onDiscard = vi.fn();

    render(
      <GridEditErrorAlert
        alertRef={alertRef}
        message="Datum liegt vor der Saison."
        action={<RecordPlannedStartAction onClick={onRecord} />}
        onDiscard={onDiscard}
      />,
    );

    let moved = false;
    act(() => {
      moved = focusFirstGridEditErrorAction(alertRef.current);
    });
    expect(moved).toBe(true);
    expect(screen.getByTestId('planting-plan-record-planned-start')).toHaveFocus();
  });

  it('focuses Discard changes when no error-specific action is provided', () => {
    const alertRef = createRef<HTMLDivElement>();

    render(
      <GridEditErrorAlert
        alertRef={alertRef}
        message="Datum liegt nach der Saison."
        onDiscard={vi.fn()}
      />,
    );

    let moved = false;
    act(() => {
      moved = focusFirstGridEditErrorAction(alertRef.current);
    });
    expect(moved).toBe(true);
    expect(screen.getByTestId('grid-edit-discard-changes')).toHaveFocus();
  });

  it('returns false when no focusable action exists', () => {
    const alertRef = createRef<HTMLDivElement>();
    render(<GridEditErrorAlert alertRef={alertRef} message="Fehler ohne Aktion." />);

    expect(focusFirstGridEditErrorAction(alertRef.current)).toBe(false);
    expect(focusFirstGridEditErrorAction(null)).toBe(false);
  });

  it('allows RecordPlannedStartAction text to wrap inside narrow mobile alerts', () => {
    render(<RecordPlannedStartAction onClick={vi.fn()} />);

    const button = screen.getByTestId('planting-plan-record-planned-start');
    const style = window.getComputedStyle(button);
    expect(style.whiteSpace).toBe('normal');
    expect(style.maxWidth).toBe('100%');
  });
});
