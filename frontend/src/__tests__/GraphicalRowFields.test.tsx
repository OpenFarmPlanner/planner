import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GraphicalRowCountField } from '../pages/GraphicalRowCountField';
import { GraphicalRowSpacingFields } from '../pages/GraphicalRowSpacingFields';

vi.mock('../i18n', () => ({ useTranslation: () => ({ t: (key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key), i18n: { language: 'de' } }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'de', resolvedLanguage: 'de' } }) }));
vi.mock('../utils/numberLocalization', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/numberLocalization')>(),
  getActiveFormattingLocale: () => 'de-DE',
}));

describe('the auto marker of row count and row spacing (#2662)', () => {
  it('marks the calculated row count as text and describes it for screen readers', () => {
    render(<GraphicalRowCountField value={7} calculated error={false} disabled={false} onChange={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'rows.fields.rowCount' });
    expect(screen.getByText('rows.autoMarker')).toBeVisible();
    expect(input).toHaveAccessibleDescription('rows.autoDescription');
  });

  it('shows no marker on a fixed row count and reports a typed count, an emptied field and an invalid entry', () => {
    const change = vi.fn();
    render(<GraphicalRowCountField value={3} calculated={false} error={false} disabled={false} onChange={change} />);
    const input = screen.getByRole('textbox', { name: 'rows.fields.rowCount' });
    expect(screen.queryByText('rows.autoMarker')).toBeNull();
    expect(input).not.toHaveAccessibleDescription('rows.autoDescription');
    fireEvent.change(input, { target: { value: '12' } });
    expect(change).toHaveBeenLastCalledWith(12);
    fireEvent.change(input, { target: { value: '' } });
    expect(change).toHaveBeenLastCalledWith(null);
    fireEvent.change(input, { target: { value: 'x' } });
    expect(change).toHaveBeenLastCalledWith('invalid');
  });

  it('marks only the calculated one of the two spacing fields', () => {
    render(<GraphicalRowSpacingFields compact rowSpacingCalculated onChange={vi.fn()}
      values={{ inRowSpacingM: 0.1, rowSpacingM: 0.643 }} />);
    expect(screen.getAllByText('rows.autoMarker')).toHaveLength(1);
    expect(screen.getByRole('textbox', { name: /rows.rowSpacing/ })).toHaveAccessibleDescription('rows.autoDescription');
    expect(screen.getByRole('textbox', { name: /rows.inRowSpacing/ })).not.toHaveAccessibleDescription('rows.autoDescription');
  });
});
