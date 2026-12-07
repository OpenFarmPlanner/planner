import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Dialog, TextField } from '@mui/material';

import { FieldInfoButton } from '../crops/FieldInfoButton';

function FieldInDialog({ onClose, contextual = false }: { onClose: () => void; contextual?: boolean }) {
  return (
    <Dialog open onClose={onClose}>
      <TextField
        label="Growth duration (days)"
        slotProps={{
          input: {
            endAdornment: <FieldInfoButton contextual={contextual} title="Time from planting to harvest start." ariaLabel="Info about Growth duration (days)" />,
          },
        }}
      />
    </Dialog>
  );
}

describe('FieldInfoButton', () => {
  it.each([false, true])('opens on hover and keyboard focus and pins on activation (contextual: %s, #1342)', async contextual => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(<FieldInDialog contextual={contextual} onClose={close} />);
    const button = screen.getByRole('button', { name: 'Info about Growth duration (days)' });
    expect(within(button).getByTestId('InfoOutlinedIcon')).toBeInTheDocument();
    await user.hover(button);
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.unhover(button);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    await user.click(screen.getByLabelText('Growth duration (days)'));
    await user.tab();
    expect(button).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.click(button);
    await user.unhover(button);
    expect(screen.getByRole('tooltip')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    expect(button).toHaveFocus();
    expect(close).not.toHaveBeenCalled();
    await user.keyboard(' ');
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.keyboard(' ');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('stays closed while the field is hovered, focused or edited; a click pins it and keeps focus out of the input', async () => {
    const user = userEvent.setup();
    render(<FieldInDialog onClose={vi.fn()} />);

    const button = screen.getByRole('button', { name: 'Info about Growth duration (days)' });
    const input = screen.getByLabelText('Growth duration (days)');
    await user.hover(input);
    await user.click(input);
    await user.keyboard('42');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(input).toHaveValue('42');

    await user.click(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Time from planting to harvest start.');
    // The click does not move focus into the input, and the pinned help outlasts the pointer.
    expect(input).not.toHaveFocus();
    await user.unhover(button);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.getByRole('tooltip')).toBeVisible();
    await user.click(button);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('closes a pinned help on a click elsewhere and when the focus moves on', async () => {
    const user = userEvent.setup();
    render(<FieldInDialog onClose={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Info about Growth duration (days)' });
    await user.click(button);
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    button.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('tooltip')).toBeVisible();
    await user.tab({ shift: true });
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('closes on Escape without closing the dialog; a second Escape closes the dialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<FieldInDialog onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: 'Info about Growth duration (days)' }));
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledWith(expect.anything(), 'escapeKeyDown');
  });
});
