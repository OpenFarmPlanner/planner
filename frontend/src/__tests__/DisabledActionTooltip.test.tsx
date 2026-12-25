import { useState } from 'react';
import { Button, MenuItem, MenuList } from '@mui/material';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DisabledActionTooltip, DisabledMenuItemTooltip } from '../components/DisabledActionTooltip';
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

describe('DisabledActionTooltip', () => {
  it('surfaces the explanation from the wrapper of a disabled control', async () => {
    render(
      <DisabledActionTooltip title="Bitte zuerst auswählen">
        <Button disabled>Speichern</Button>
      </DisabledActionTooltip>,
    );

    fireEvent.mouseOver(screen.getByText('Speichern').parentElement as HTMLElement);

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Bitte zuerst auswählen');
  });

  it('surfaces the explanation from the block wrapper of a disabled menu item', async () => {
    render(
      <MenuList>
        <DisabledMenuItemTooltip title="Keine Daten zum Kopieren">
          <MenuItem disabled>Zeile kopieren</MenuItem>
        </DisabledMenuItemTooltip>
      </MenuList>,
    );

    fireEvent.mouseOver(screen.getByText('Zeile kopieren').parentElement as HTMLElement);

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Keine Daten zum Kopieren');
  });
});
