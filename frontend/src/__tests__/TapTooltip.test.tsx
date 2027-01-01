import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { TapTooltip } from '../components/TapTooltip';

function Hint() {
  return (
    <>
      <TapTooltip title="Why this matters">
        <span tabIndex={0}>icon</span>
      </TapTooltip>
      <p>elsewhere</p>
    </>
  );
}

const closed = () => waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());

describe('TapTooltip (#3344)', () => {
  it('opens on a short tap and closes on a second tap or a tap elsewhere', async () => {
    const user = userEvent.setup();
    render(<Hint />);
    const icon = screen.getByText('icon');

    await user.pointer({ keys: '[TouchA]', target: icon });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Why this matters');
    await user.pointer({ keys: '[TouchA]', target: screen.getByText('elsewhere') });
    await closed();

    await user.pointer({ keys: '[TouchA]', target: icon });
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.pointer({ keys: '[TouchA]', target: icon });
    await closed();
  });

  it('opens nothing when a scroll takes the pointer away', () => {
    render(<Hint />);
    const icon = screen.getByText('icon');
    fireEvent.pointerDown(icon, { pointerType: 'touch' });
    fireEvent.touchStart(icon);
    fireEvent.pointerCancel(icon, { pointerType: 'touch' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('keeps hover, keyboard focus and Escape for mouse and keyboard', async () => {
    const user = userEvent.setup();
    render(<Hint />);
    const icon = screen.getByText('icon');

    await user.hover(icon);
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.unhover(icon);
    await closed();

    // A mouse click pins nothing.
    await user.click(icon);
    await user.unhover(icon);
    await closed();
    (document.activeElement as HTMLElement).blur();

    await user.tab();
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.keyboard('{Escape}');
    await closed();
  });
});
