import { useState } from 'react';
import { Button } from '@mui/material';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { tooltipOf } from './helpers/disabledActionTooltip';

function BusyButton() {
  const [busy, setBusy] = useState(false);
  return (
    <DisabledActionTooltip title={busy ? 'Aktion wird gerade verarbeitet.' : ''}>
      <Button disabled={busy} onClick={() => setBusy(true)}>
        {busy ? 'Wird bestätigt…' : 'Akzeptieren'}
      </Button>
    </DisabledActionTooltip>
  );
}

describe('DisabledActionTooltip (#3036)', () => {
  it('does not leak open state when hovered while title is empty before disabling', async () => {
    const user = userEvent.setup();
    render(<BusyButton />);
    const button = screen.getByRole('button', { name: 'Akzeptieren' });
    const wrapper = button.parentElement as HTMLElement;

    // Hover past MUI's 100 ms enterDelay while title is empty.
    await user.hover(button);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(wrapper).not.toHaveAttribute('aria-describedby');

    // Moving away and later disabling with a non-empty title must not pop open spontaneously.
    await user.pointer({ target: document.body });
    await user.click(button);
    const busyButton = screen.getByRole('button', { name: 'Wird bestätigt…' });
    expect(busyButton).toBeDisabled();
    expect(wrapper).not.toHaveAttribute('aria-describedby');

    // Hovering the disabled button wrapper still opens its tooltip reliably.
    expect(await tooltipOf(user, busyButton)).toHaveTextContent('Aktion wird gerade verarbeitet.');
  });
});
