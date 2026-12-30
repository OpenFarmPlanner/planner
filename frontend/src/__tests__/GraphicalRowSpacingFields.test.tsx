import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GraphicalRowSpacingFields } from '../pages/GraphicalRowSpacingFields';
import { UsCustomaryProject } from './helpers/unitSystem';

describe('GraphicalRowSpacingFields in a US customary project (#3231)', () => {
  it('refuses a spacing below the stored minimum of 1 mm', () => {
    const change = vi.fn();
    render(<UsCustomaryProject>
      <GraphicalRowSpacingFields values={{ inRowSpacingM: 0.1, rowSpacingM: 0.25 }} onChange={change} />
    </UsCustomaryProject>);
    const input = screen.getAllByRole('textbox')[0];
    fireEvent.change(input, { target: { value: '0,03' } });
    expect(change).toHaveBeenLastCalledWith('inRowSpacingM', null);
    fireEvent.change(input, { target: { value: '0,04' } });
    expect(change).toHaveBeenLastCalledWith('inRowSpacingM', 0.001016);
  });
});
