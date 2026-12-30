import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GraphicalMetricField } from '../pages/GraphicalMetricField';
import { UsCustomaryProject } from './helpers/unitSystem';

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

  it('takes feet, uses the exact limit and commits nothing for an unchanged text', () => {
    const commit = vi.fn();
    render(<GraphicalMetricField label="X (ft)" value={1.2} max={6} onCommit={commit} onValidityChange={vi.fn()} />,
      { wrapper: UsCustomaryProject });
    const input = screen.getByRole('textbox', { name: 'X (ft)' });
    expect(input).toHaveValue('3,94');
    const enter = (text: string) => {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.blur(input);
    };
    fireEvent.blur(input);
    enter('3,94');
    expect(commit).not.toHaveBeenCalled();
    enter('2,5');
    expect(commit).toHaveBeenLastCalledWith(0.762);
    enter('19,69');
    expect(commit).toHaveBeenLastCalledWith(6);
    enter('19,7');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it('commits nothing when a value measured in feet is only visited in a metric project', () => {
    const commit = vi.fn();
    render(<GraphicalMetricField label="X (m)" value={0.762} max={4} onCommit={commit} onValidityChange={vi.fn()} />);
    fireEvent.blur(screen.getByRole('textbox', { name: 'X (m)' }));
    expect(commit).not.toHaveBeenCalled();
  });
});
