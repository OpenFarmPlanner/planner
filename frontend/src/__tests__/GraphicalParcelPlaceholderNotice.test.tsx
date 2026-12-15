import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GraphicalParcelPlaceholderNotice } from '../pages/GraphicalParcelPlaceholderNotice';
import { GraphicalDimensionToolbar } from '../pages/GraphicalAreaDraftPanel';
import { GraphicalDisplayLegend } from '../pages/GraphicalDisplayLegend';
import type { ParcelPlaceholderKind } from '../pages/graphicalAreaGeometry';

describe('GraphicalParcelPlaceholderNotice', () => {
  it.each<[ParcelPlaceholderKind, string]>([
    ['noDimensions', 'Keine Maße erfasst'],
    ['missingWidth', 'Breite fehlt'],
    ['missingLength', 'Länge fehlt'],
    ['areaOnly', 'Nur die Fläche ist erfasst'],
  ])('renders the neutral editable notice and action button for %s', (kind, expectedTitle) => {
    const onEnterDimensions = vi.fn();
    render(
      <GraphicalParcelPlaceholderNotice
        kind={kind}
        canEditAreas
        onEnterDimensions={onEnterDimensions}
      />,
    );

    const notice = screen.getByTestId('parcel-placeholder-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).not.toHaveAttribute('role', 'alert');
    expect(screen.getByText(expectedTitle)).toBeInTheDocument();
    expect(
      screen.getByText(
        'Die Form ist ein Platzhalter und nicht maßstabsgetreu. Mit Länge und Breite zeichnen wir die Parzelle im richtigen Maßstab.',
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Maße eintragen' }));
    expect(onEnterDimensions).toHaveBeenCalledTimes(1);
  });

  it('omits the button and uses the read-only wording without edit permission', () => {
    render(
      <GraphicalParcelPlaceholderNotice
        kind="noDimensions"
        canEditAreas={false}
        onEnterDimensions={vi.fn()}
      />,
    );

    expect(screen.getByText('Keine Maße erfasst')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Die Form ist ein Platzhalter und nicht maßstabsgetreu. Länge und Breite kann jemand mit Bearbeitungsrecht für Anbauflächen eintragen.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Maße eintragen' })).not.toBeInTheDocument();
  });

  it('omits the button in Edit areas when onEnterDimensions is not provided', () => {
    render(
      <GraphicalParcelPlaceholderNotice
        kind="missingWidth"
        canEditAreas
      />,
    );

    expect(screen.getByText('Breite fehlt')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Maße eintragen' })).not.toBeInTheDocument();
  });
});

describe('GraphicalDimensionToolbar missing-input focus (#2631)', () => {
  const baseProps = {
    name: 'Nordparzelle',
    notice: null,
    saving: false,
    error: null,
    unchanged: true,
    focusInputs: true,
    onChange: vi.fn(),
    onSave: vi.fn(),
    onCancel: vi.fn(),
    onEscape: vi.fn(),
  };

  it('focuses width when length is already recorded and width is missing', () => {
    render(
      <GraphicalDimensionToolbar
        {...baseProps}
        values={{ lengthM: 20, widthM: null }}
      />,
    );

    expect(screen.getByLabelText(/Breite/)).toHaveFocus();
  });

  it('focuses length when both sides are missing or only width is recorded', () => {
    const { rerender } = render(
      <GraphicalDimensionToolbar
        {...baseProps}
        values={{ lengthM: null, widthM: null }}
      />,
    );
    expect(screen.getByLabelText(/Länge/)).toHaveFocus();

    rerender(
      <GraphicalDimensionToolbar
        {...baseProps}
        values={{ lengthM: null, widthM: 12 }}
      />,
    );
    expect(screen.getByLabelText(/Länge/)).toHaveFocus();
  });
});

describe('GraphicalDisplayLegend placeholder entry (#2631)', () => {
  const baseLegendProps = {
    mode: 'crops' as const,
    compact: false,
    hasBoundary: false,
    hasBeds: true,
    freeSite: false,
    freeParcel: false,
    geometryOutlines: new Set<never>(),
    hasStems: false,
    hasCanopies: false,
  };

  it('shows the placeholder parcel entry only when placeholder parcels exist', () => {
    const { rerender } = render(<GraphicalDisplayLegend {...baseLegendProps} hasPlaceholderParcels={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Legende' }));
    expect(screen.queryByText('Parzelle ohne Maße: Platzhalter, nicht maßstabsgetreu')).not.toBeInTheDocument();

    rerender(<GraphicalDisplayLegend {...baseLegendProps} hasPlaceholderParcels />);
    expect(screen.getByText('Parzelle ohne Maße: Platzhalter, nicht maßstabsgetreu')).toBeInTheDocument();
  });
});
