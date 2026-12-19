import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirstSeasonDialog } from '../FirstSeasonDialog';

describe('FirstSeasonDialog', () => {
  it('keeps Create enabled for an invalid year, focuses the year field on submit, and submits once corrected', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <FirstSeasonDialog
        defaultYear={2026}
        defaultMonth={1}
        existingDay={1}
        onCreate={onCreate}
        onClose={vi.fn()}
      />,
    );

    const yearInput = screen.getByRole('textbox', { name: 'Startjahr' });
    const submit = screen.getByRole('button', { name: 'Anlegen' });

    expect(yearInput).toHaveValue('2026');
    expect(yearInput).toHaveAttribute('aria-invalid', 'false');
    expect(yearInput.closest('form')).toHaveAttribute('novalidate');
    expect(submit).toBeEnabled();

    await user.clear(yearInput);
    await user.type(yearInput, '0');
    expect(submit).toBeEnabled();
    expect(screen.getByText('Gib ein Jahr zwischen 1 und 9998 ein.')).toBeInTheDocument();

    await user.click(submit);
    expect(onCreate).not.toHaveBeenCalled();
    expect(yearInput).toHaveAttribute('aria-invalid', 'true');
    expect(yearInput).toHaveFocus();
    expect(yearInput).toHaveValue('0');

    await user.clear(yearInput);
    await user.type(yearInput, '2027{Enter}');
    expect(screen.queryByText('Gib ein Jahr zwischen 1 und 9998 ein.')).not.toBeInTheDocument();
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(2027, 1);
  });

  it('prevents double submission while creating', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn(() => new Promise<void>(() => {}));
    render(
      <FirstSeasonDialog
        defaultYear={2026}
        defaultMonth={3}
        existingDay={1}
        onCreate={onCreate}
        onClose={vi.fn()}
      />,
    );

    const submit = screen.getByRole('button', { name: 'Anlegen' });
    await user.dblClick(submit);

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(submit).toBeDisabled();
  });
});
