import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { GridRenderEditCellParams } from '@mui/x-data-grid';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DateEditCell } from '../components/data-grid/DateEditCell';
import i18n from '../i18n/config';
import { EditCellNavigationContext } from '../components/data-grid/EditCellNavigationContext';

const renderDateEditCell = (
  value: Date | string | null = new Date('2026-04-10T00:00:00'),
  editCellNavigation: ComponentProps<typeof EditCellNavigationContext.Provider>['value'] = null,
) => {
  const setEditCellValue = vi.fn().mockResolvedValue(true);
  const onCommitted = vi.fn();

  render(
    <EditCellNavigationContext.Provider value={editCellNavigation}>
      <DateEditCell
        {...({
          id: 1,
          field: 'planting_date',
          value,
          hasFocus: true,
          api: { setEditCellValue },
          onCommitted,
        } as unknown as GridRenderEditCellParams)}
      />
    </EditCellNavigationContext.Provider>,
  );

  return {
    input: screen.getByRole('textbox') as HTMLInputElement,
    setEditCellValue,
    onCommitted,
  };
};

const expectSelection = async (input: HTMLInputElement, start: number, end: number): Promise<void> => {
  await waitFor(() => {
    expect(input.selectionStart).toBe(start);
    expect(input.selectionEnd).toBe(end);
  });
};

describe('DateEditCell', () => {
  it('shows German date text and keeps a calendar button available', async () => {
    const { input } = renderDateEditCell();

    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveDisplayValue('10.04.2026');
    expect(screen.getByRole('button', { name: 'Kalender öffnen' })).toBeInTheDocument();
    await expectSelection(input, 0, 2);
  });

  it('preserves a full selection made immediately after opening the editor', async () => {
    const { input } = renderDateEditCell();
    input.select();
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  it('moves the active date segment with left and right arrows', async () => {
    const { input } = renderDateEditCell();
    await expectSelection(input, 0, 2);

    fireEvent.keyDown(input, { key: 'ArrowRight' });
    await expectSelection(input, 3, 5);

    fireEvent.keyDown(input, { key: 'ArrowRight' });
    await expectSelection(input, 6, 10);

    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    await expectSelection(input, 3, 5);
  });

  it.each([
    ['de', '10.04.2026', 'TT.MM.JJJJ'],
    ['en', '10/04/2026', 'DD/MM/YYYY'],
    ['fr', '10/04/2026', 'JJ/MM/AAAA'],
    ['es', '10/04/2026', 'DD/MM/AAAA'],
    ['it', '10/04/2026', 'GG/MM/AAAA'],
    ['pt', '10/04/2026', 'DD/MM/AAAA'],
    ['nl', '10-04-2026', 'DD-MM-JJJJ'],
    ['sv', '2026-04-10', 'ÅÅÅÅ-MM-DD'],
  ])('shows the date and placeholder in the notation of %s', async (language, text, placeholder) => {
    await act(async () => { await i18n.changeLanguage(language); });
    const { input } = renderDateEditCell();

    expect(input).toHaveDisplayValue(text);
    expect(input).toHaveAttribute('placeholder', placeholder);
  });

  it('selects and changes the Swedish segments in the order year, month, day', async () => {
    await act(async () => { await i18n.changeLanguage('sv'); });
    const { input, setEditCellValue } = renderDateEditCell();
    await expectSelection(input, 0, 4);

    fireEvent.keyDown(input, { key: 'ArrowRight' });
    await expectSelection(input, 5, 7);
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    await expectSelection(input, 8, 10);
    fireEvent.keyDown(input, { key: 'ArrowUp' });

    await waitFor(() => expect(input).toHaveDisplayValue('2026-04-11'));
    expect(setEditCellValue).toHaveBeenLastCalledWith(expect.objectContaining({ value: new Date(2026, 3, 11) }));
    await expectSelection(input, 8, 10);
  });

  it('scrolls a cut-off text to the selected segment', async () => {
    const { input } = renderDateEditCell();
    Object.defineProperty(input, 'scrollWidth', { value: 83 });
    Object.defineProperty(input, 'clientWidth', { value: 53 });

    fireEvent.keyDown(input, { key: 'ArrowRight' });
    await waitFor(() => expect(input.scrollLeft).toBe(15));
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    await waitFor(() => expect(input.scrollLeft).toBe(30));
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    await waitFor(() => expect(input.scrollLeft).toBe(0));
  });

  it.each([
    ['en', '2/4/2026'],
    ['sv', '2026-04-02'],
  ])('commits 2 April typed as %s text %s', async (language, typed) => {
    await act(async () => { await i18n.changeLanguage(language); });
    const { input, setEditCellValue } = renderDateEditCell();

    fireEvent.change(input, { target: { value: typed } });

    await waitFor(() => expect(setEditCellValue).toHaveBeenLastCalledWith(
      expect.objectContaining({ value: new Date(2026, 3, 2) }),
    ));
  });

  it.each([
    ['day', 'ArrowUp', 0, 2, '2026-04-11'],
    ['day', 'ArrowDown', 0, 2, '2026-04-09'],
    ['month', 'ArrowUp', 3, 5, '2026-05-10'],
    ['month', 'ArrowDown', 3, 5, '2026-03-10'],
    ['year', 'ArrowUp', 6, 10, '2027-04-10'],
    ['year', 'ArrowDown', 6, 10, '2025-04-10'],
  ])('changes the %s segment with %s', async (_segment, key, start, end, expectedDate) => {
    const { input, setEditCellValue, onCommitted } = renderDateEditCell();
    input.setSelectionRange(start, end);

    fireEvent.keyDown(input, { key });

    await waitFor(() => {
      expect(setEditCellValue).toHaveBeenCalledWith({
        id: 1,
        field: 'planting_date',
        value: new Date(`${expectedDate}T00:00:00`),
      });
    });
    expect(onCommitted).toHaveBeenCalledWith(new Date(`${expectedDate}T00:00:00`));
    await expectSelection(input, start, end);
  });

  it('keeps dates valid when changing months', async () => {
    const { input, setEditCellValue } = renderDateEditCell(new Date('2026-01-31T00:00:00'));
    input.setSelectionRange(3, 5);

    fireEvent.keyDown(input, { key: 'ArrowUp' });

    await waitFor(() => {
      expect(setEditCellValue).toHaveBeenCalledWith({
        id: 1,
        field: 'planting_date',
        value: new Date('2026-02-28T00:00:00'),
      });
    });
  });

  it('keeps direct German date typing working', async () => {
    const { input, setEditCellValue, onCommitted } = renderDateEditCell();

    fireEvent.change(input, { target: { value: '12.05.2026' } });

    expect(input).toHaveDisplayValue('12.05.2026');
    await waitFor(() => {
      expect(setEditCellValue).toHaveBeenCalledWith({
        id: 1,
        field: 'planting_date',
        value: new Date('2026-05-12T00:00:00'),
      });
    });
    expect(onCommitted).toHaveBeenCalledWith(new Date('2026-05-12T00:00:00'));
  });

  it('passes invalid directly typed dates for validation without committing', async () => {
    const { input, setEditCellValue, onCommitted } = renderDateEditCell();

    fireEvent.change(input, { target: { value: '32.13.2026' } });

    expect(input).toHaveDisplayValue('32.13.2026');
    await waitFor(() => {
      expect(setEditCellValue).toHaveBeenCalledWith({
        id: 1,
        field: 'planting_date',
        value: '32.13.2026',
      });
    });
    expect(onCommitted).not.toHaveBeenCalled();
  });

  it('delegates Tab navigation to the owning grid', () => {
    const editCellNavigation = vi.fn().mockReturnValue(true);
    const { input, setEditCellValue } = renderDateEditCell(
      new Date('2026-04-10T00:00:00'),
      editCellNavigation,
    );

    fireEvent.keyDown(input, { key: 'Tab' });

    expect(editCellNavigation).toHaveBeenCalledWith(expect.objectContaining({
      id: 1,
      field: 'planting_date',
      event: expect.objectContaining({ key: 'Tab' }),
    }));
    expect(setEditCellValue).not.toHaveBeenCalled();
  });

  it('keeps Ctrl+A inside the date input instead of bubbling to grid shortcuts', () => {
    const documentKeyDown = vi.fn();
    document.addEventListener('keydown', documentKeyDown);
    const { input } = renderDateEditCell();

    try {
      fireEvent.keyDown(input, { key: 'a', ctrlKey: true });

      expect(documentKeyDown).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', documentKeyDown);
    }
  });

  it('opens the native picker from the calendar button', () => {
    const showPicker = vi.fn();
    renderDateEditCell();
    const pickerInput = document.querySelector('input[type="date"]') as HTMLInputElement;
    pickerInput.showPicker = showPicker;

    fireEvent.click(screen.getByRole('button', { name: 'Kalender öffnen' }));

    expect(showPicker).toHaveBeenCalledTimes(1);
  });

  it('keeps an external live-linked value update when the cell later receives focus', () => {
    const api = { setEditCellValue: vi.fn().mockResolvedValue(true) };
    const { rerender } = render(
      <DateEditCell
        {...({
          id: 1,
          field: 'sowing_date',
          value: new Date('2026-05-01T00:00:00'),
          hasFocus: false,
          api,
        } as unknown as GridRenderEditCellParams)}
      />,
    );

    // Partner cell updates sowing_date while unfocused.
    rerender(
      <DateEditCell
        {...({
          id: 1,
          field: 'sowing_date',
          value: new Date('2022-12-19T00:00:00'),
          hasFocus: false,
          api,
        } as unknown as GridRenderEditCellParams)}
      />,
    );
    expect(screen.getByRole('textbox')).toHaveDisplayValue('19.12.2022');

    // Focusing the cell (e.g. via Shift+Tab) must keep 19.12.2022 instead of reverting to 01.05.2026.
    rerender(
      <DateEditCell
        {...({
          id: 1,
          field: 'sowing_date',
          value: new Date('2022-12-19T00:00:00'),
          hasFocus: true,
          api,
        } as unknown as GridRenderEditCellParams)}
      />,
    );
    expect(screen.getByRole('textbox')).toHaveDisplayValue('19.12.2022');
  });

  it('supports Dutch dash notation, placeholder and arrow keys', async () => {
    const { default: i18n } = await import('../i18n');
    await i18n.changeLanguage('nl');
    try {
      const { input, setEditCellValue, onCommitted } = renderDateEditCell(new Date('2026-01-31T00:00:00'));

      expect(input).toHaveDisplayValue('31-01-2026');
      expect(input).toHaveAttribute('placeholder', 'DD-MM-JJJJ');

      fireEvent.change(input, { target: { value: '31-1-2006' } });
      await waitFor(() => {
        expect(setEditCellValue).toHaveBeenCalledWith({
          id: 1,
          field: 'planting_date',
          value: new Date(2006, 0, 31),
        });
      });
      expect(onCommitted).toHaveBeenCalledWith(new Date(2006, 0, 31));

      fireEvent.change(input, { target: { value: '31-01-2006' } });
      input.setSelectionRange(3, 5);
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      await waitFor(() => {
        expect(setEditCellValue).toHaveBeenLastCalledWith({
          id: 1,
          field: 'planting_date',
          value: new Date(2006, 1, 28),
        });
      });
      expect(input).toHaveDisplayValue('28-02-2006');
    } finally {
      await i18n.changeLanguage('de');
    }
  });

  it('supports French slash notation, placeholder and arrow keys', async () => {
    const { default: i18n } = await import('../i18n');
    await i18n.changeLanguage('fr');
    try {
      const { input, setEditCellValue, onCommitted } = renderDateEditCell(new Date('2026-01-31T00:00:00'));

      expect(input).toHaveDisplayValue('31/01/2026');
      expect(input).toHaveAttribute('placeholder', 'JJ/MM/AAAA');

      fireEvent.change(input, { target: { value: '31/1/2006' } });
      await waitFor(() => {
        expect(setEditCellValue).toHaveBeenCalledWith({
          id: 1,
          field: 'planting_date',
          value: new Date(2006, 0, 31),
        });
      });
      expect(onCommitted).toHaveBeenCalledWith(new Date(2006, 0, 31));

      fireEvent.change(input, { target: { value: '31/01/2006' } });
      input.setSelectionRange(6, 10);
      fireEvent.keyDown(input, { key: 'ArrowUp' });
      await waitFor(() => {
        expect(setEditCellValue).toHaveBeenLastCalledWith({
          id: 1,
          field: 'planting_date',
          value: new Date(2007, 0, 31),
        });
      });
      expect(input).toHaveDisplayValue('31/01/2007');
    } finally {
      await i18n.changeLanguage('de');
    }
  });

  it('announces a hint with the field and shows it only while the field has focus', async () => {
    const hint = 'Empfohlen: März bis Mai';
    const params = {
      id: 1, field: 'planting_date', value: null, hasFocus: true, api: { setEditCellValue: vi.fn() }, hint,
    } as unknown as ComponentProps<typeof DateEditCell>;
    render(<><DateEditCell {...params} /><button type="button">next</button></>);
    const input = screen.getByRole('textbox');

    expect(input).toHaveAccessibleDescription(hint);
    await waitFor(() => expect(screen.getByTestId('date-edit-hint')).toHaveTextContent(hint));

    act(() => screen.getByRole('button', { name: 'next' }).focus());
    await waitFor(() => expect(screen.queryByTestId('date-edit-hint')).not.toBeInTheDocument());
  });

  it('adds nothing without a hint', () => {
    const { input } = renderDateEditCell();
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByTestId('date-edit-hint')).not.toBeInTheDocument();
  });

  it('reads typed slashes as day, month, year in English', async () => {
    await act(async () => { await i18n.changeLanguage('en'); });
    const { input, setEditCellValue, onCommitted } = renderDateEditCell(new Date('2026-01-31T00:00:00'));

    expect(input).toHaveDisplayValue('31/01/2026');
    expect(input).toHaveAttribute('placeholder', 'DD/MM/YYYY');

    fireEvent.change(input, { target: { value: '1/2/2006' } });
    await waitFor(() => {
      expect(setEditCellValue).toHaveBeenCalledWith({
        id: 1,
        field: 'planting_date',
        value: new Date(2006, 1, 1),
      });
    });
    expect(onCommitted).toHaveBeenCalledWith(new Date(2006, 1, 1));
  });
});
