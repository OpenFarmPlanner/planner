import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useScrollTopOnSelection } from '../hooks/useScrollTopOnSelection';

function Pane({ selectedId }: { selectedId: number | null }) {
  const paneRef = useScrollTopOnSelection(selectedId);
  return <div data-testid="pane" ref={paneRef} />;
}

const scrolledPane = () => {
  const view = render(<Pane selectedId={1} />);
  screen.getByTestId('pane').scrollTop = 300;
  return view;
};

describe('useScrollTopOnSelection', () => {
  it('starts another item at the top', () => {
    const { rerender } = scrolledPane();

    rerender(<Pane selectedId={2} />);

    expect(screen.getByTestId('pane').scrollTop).toBe(0);
  });

  it('keeps the position for the same item, also after it was missing for a moment', () => {
    const { rerender } = scrolledPane();

    rerender(<Pane selectedId={1} />);
    rerender(<Pane selectedId={null} />);
    rerender(<Pane selectedId={1} />);

    expect(screen.getByTestId('pane').scrollTop).toBe(300);
  });
});
