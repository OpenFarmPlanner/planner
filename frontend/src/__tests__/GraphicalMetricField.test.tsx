import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GraphicalMetricField } from '../pages/GraphicalMetricField';

vi.mock('../utils/numberLocalization', async importOriginal => ({
  ...await importOriginal<typeof import('../utils/numberLocalization')>(),
  getActiveFormattingLocale: () => 'de-DE',
}));

describe('GraphicalMetricField', () => {
  it('keeps an incomplete or out-of-range value local until a valid edit is committed once', () => {
    const commit = vi.fn();
    const validity = vi.fn();
    render(<GraphicalMetricField label="X (m)" value={1.5} max={4} onCommit={commit} onValidityChange={validity} />);
    const input = screen.getByRole('textbox', { name: 'X (m)' });
    expect(input).toHaveValue('1,5');
    for (const invalid of ['2,', '-1', '4,01', '2,125']) {
      fireEvent.change(input, { target: { value: invalid } });
      fireEvent.blur(input);
      expect(input).toHaveValue(invalid);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(validity).toHaveBeenLastCalledWith(false);
    }
    expect(commit).not.toHaveBeenCalled();
    input.focus();
    fireEvent.change(input, { target: { value: '2,25' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(commit).toHaveBeenCalledExactlyOnceWith(2.25);
    expect(validity).toHaveBeenLastCalledWith(true);
  });
});
