import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GraphicalParentAreaLink } from '../pages/GraphicalParentAreaLink';
import { GraphicalDimensionToolbar } from '../pages/GraphicalAreaDraftPanel';

describe('GraphicalParentAreaLink', () => {
  it('renders localized labels for location, field and bed and invokes onSelect', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <GraphicalParentAreaLink parent={{ type: 'field', name: 'Nordparzelle', onSelect }} />,
    );
    const fieldLink = screen.getByRole('button', { name: 'Parzelle: Nordparzelle' });
    fireEvent.click(fieldLink);
    expect(onSelect).toHaveBeenCalledTimes(1);

    rerender(<GraphicalParentAreaLink parent={{ type: 'bed', name: 'Beet 1', onSelect }} />);
    expect(screen.getByRole('button', { name: 'Beet: Beet 1' })).toBeVisible();

    rerender(<GraphicalParentAreaLink parent={{ type: 'location', name: 'Hofgarten', onSelect }} />);
    expect(screen.getByRole('button', { name: 'Standort: Hofgarten' })).toBeVisible();
  });

  it('shows the parent parcel link inside GraphicalDimensionToolbar for a selected bed', () => {
    const onSelectParent = vi.fn();
    render(
      <GraphicalDimensionToolbar
        name="Beet 1"
        parentArea={{ type: 'field', name: 'Volle Parzelle', onSelect: onSelectParent }}
        values={{ lengthM: 10, widthM: 9 }}
        notice={null}
        saving={false}
        error={null}
        unchanged
        focusInputs={false}
        onChange={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
        onEscape={vi.fn()}
      />,
    );
    const link = screen.getByRole('button', { name: 'Parzelle: Volle Parzelle' });
    expect(link).toBeVisible();
    fireEvent.click(link);
    expect(onSelectParent).toHaveBeenCalledTimes(1);
  });
});
