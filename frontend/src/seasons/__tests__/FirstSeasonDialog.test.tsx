import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirstSeasonDialog } from '../FirstSeasonDialog';

describe('FirstSeasonDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 5, 15));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const renderOn = (today: Date, startMonth: number) => {
    vi.setSystemTime(today);
    render(<FirstSeasonDialog defaultMonth={startMonth} existingDay={1} onCreate={vi.fn()} onClose={vi.fn()} />);
    return screen.getByRole('textbox', { name: 'Startjahr' });
  };

  it.each([
    ['28 December, January start', new Date(2026, 11, 28), 1, '2027'],
    ['15 June, January start', new Date(2026, 5, 15), 1, '2026'],
    ['last day before the limit', new Date(2026, 8, 30), 1, '2026'],
    ['first day within the limit', new Date(2026, 9, 1), 1, '2027'],
    ['August, October start', new Date(2026, 7, 10), 10, '2026'],
    ['June, October start', new Date(2026, 5, 30), 10, '2025'],
    ['July, October start', new Date(2026, 6, 1), 10, '2026'],
    ['October, October start', new Date(2026, 9, 1), 10, '2026'],
  ])('suggests the season to plan (%s)', (_case, today, startMonth, expected) => {
    expect(renderOn(today, startMonth)).toHaveValue(expected);
  });

  it('follows a changed start month only until a year is typed', async () => {
    const user = userEvent.setup();
    const yearInput = renderOn(new Date(2026, 11, 28), 1);
    const chooseMonth = async (name: string) => {
      await user.click(screen.getByRole('combobox', { name: 'Jährlicher Saisonbeginn' }));
      await user.click(screen.getByRole('option', { name }));
    };

    await chooseMonth('Oktober');
    expect(yearInput).toHaveValue('2026');

    await user.clear(yearInput);
    await user.type(yearInput, '2030');
    await chooseMonth('Januar');
    expect(yearInput).toHaveValue('2030');
  });

  it('keeps Create enabled for an invalid year, focuses the year field on submit, and submits once corrected', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <FirstSeasonDialog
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
