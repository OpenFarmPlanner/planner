import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Bed, Field } from '../api/types';
import { BulkBedCreateDialog } from '../components/hierarchy/BulkBedCreateDialog';
import type { BedDimensions } from '../components/hierarchy/utils/bedDimensions';
import { UsCustomaryProject } from './helpers/unitSystem';
import { translatePage } from '../test-utils/translatePage';

vi.mock('../i18n', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (key === 'dialogs.bulkCreateBeds.defaultFirstName') return 'Beet 1';
      return options && 'count' in options ? `${key}:${String(options.count)}` : key;
    },
    i18n: { language: 'de' },
  }),
}));

const FIELD: Field = { id: 10, name: 'Nordfeld', location: 1, length_m: 20, width_m: 10 };

const renderDialog = (fieldBeds: Bed[] = [], field: Field = FIELD, bedDefaults?: BedDimensions) => {
  const onCreate = vi.fn().mockResolvedValue(undefined);
  render(
    <BulkBedCreateDialog open field={field} fieldBeds={fieldBeds} bedDefaults={bedDefaults} onClose={vi.fn()} onCreate={onCreate} />,
  );
  return { dialog: screen.getByRole('dialog'), onCreate };
};

const countField = (dialog: HTMLElement): HTMLElement => (
  within(dialog).getByRole('spinbutton', { name: /dialogs.bulkCreateBeds.count/ })
);

const setDecimal = (dialog: HTMLElement, name: RegExp | string, value: string): void => {
  fireEvent.change(within(dialog).getByRole('textbox', { name }), { target: { value } });
};

describe('BulkBedCreateDialog', () => {
  it('starts with "Beet 1", the field length and no count for an empty field, and shows all missing errors on submit', () => {
    const { dialog, onCreate } = renderDialog();
    const width = within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.width/ });
    const count = countField(dialog);
    const submit = within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submit' });

    expect(within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.firstName/ })).toHaveValue('Beet 1');
    expect(within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.length/ })).toHaveValue('20');
    expect(count).toHaveValue(null);
    expect(within(dialog).queryByText(/dialogs.bulkCreateBeds.suggestion/)).not.toBeInTheDocument();
    expect(within(dialog).getByText('dialogs.bulkCreateBeds.previewEmpty')).toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(width).not.toHaveAttribute('aria-invalid', 'true');
    expect(count).not.toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(submit);
    expect(onCreate).not.toHaveBeenCalled();
    expect(width).toHaveAttribute('aria-invalid', 'true');
    expect(width).toHaveAccessibleDescription('dialogs.bulkCreateBeds.widthRequired');
    expect(count).toHaveAttribute('aria-invalid', 'true');
    expect(count).toHaveAccessibleDescription('dialogs.bulkCreateBeds.countRequired');
    expect(width).toHaveFocus();

    setDecimal(dialog, /dialogs.bulkCreateBeds.width/, '1,2');
    expect(width).not.toHaveAttribute('aria-invalid', 'true');
    expect(count).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows the saving spinner on a page translated by the browser (#2921)', () => {
    const { dialog, onCreate } = renderDialog();
    onCreate.mockReturnValue(new Promise<void>(() => {}));
    setDecimal(dialog, /dialogs.bulkCreateBeds.width/, '1,2');
    fireEvent.change(countField(dialog), { target: { value: '3' } });
    translatePage();

    fireEvent.click(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submitCount:3' }));

    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole('progressbar')).toBeInTheDocument();
  });

  it('shows the live suggestion and applies it only through the link', () => {
    const { dialog } = renderDialog();
    setDecimal(dialog, /dialogs.bulkCreateBeds.width/, '1,2');
    setDecimal(dialog, /dialogs.bulkCreateBeds.pathWidth/, '0,4');

    // floor((10 + 0.4) / (1.2 + 0.4)) = 6
    expect(within(dialog).getByText('dialogs.bulkCreateBeds.suggestion:6')).toBeInTheDocument();
    expect(countField(dialog)).toHaveValue(null);

    fireEvent.click(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.applySuggestion:6' }));

    expect(countField(dialog)).toHaveValue(6);
    expect(within(dialog).queryByRole('button', { name: /applySuggestion/ })).not.toBeInTheDocument();
  });

  it('prefills the count, continues the names and counts in existing beds', () => {
    const { dialog, onCreate } = renderDialog([
      { id: 1, name: 'E 2 1', field: 10, length_m: 20, width_m: 1 },
      { id: 2, name: 'E 2 2', field: 10, length_m: 20, width_m: 1 },
    ]);

    // free = 10 - 2 = 8 → 8 beds of 1 m
    expect(countField(dialog)).toHaveValue(8);
    expect(within(dialog).getByText('dialogs.bulkCreateBeds.suggestionRemaining:8')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /applySuggestion/ })).not.toBeInTheDocument();

    fireEvent.change(countField(dialog), { target: { value: '16' } });
    const items = within(within(dialog).getByRole('list')).getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual(['E 2 3', 'E 2 4', 'E 2 5', 'E 2 6', 'E 2 7', 'E 2 8', '…', 'E 2 16', 'E 2 17', 'E 2 18']);
    // The suggestion never overwrites the typed value; the link offers it again.
    expect(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.applySuggestion:8' })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submitCount:16' }));
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ field: 10 }));
    expect(onCreate.mock.calls[0][0].beds).toHaveLength(16);
    expect(onCreate.mock.calls[0][0].beds[15]).toEqual({ name: 'E 2 18', length_m: 20, width_m: 1 });
  });

  it('keeps both initial and edited dimensions when changing orientation', () => {
    const { dialog } = renderDialog();
    const length = within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.length/ });

    fireEvent.click(within(dialog).getByRole('radio', { name: 'dialogs.bulkCreateBeds.orientationWidth' }));
    expect(length).toHaveValue('20');

    setDecimal(dialog, /dialogs.bulkCreateBeds.length/, '7');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'dialogs.bulkCreateBeds.orientationLength' }));
    expect(length).toHaveValue('7');
  });

  it('uses project values in the preview and submits edits without reapplying a cleared default', () => {
    const { dialog, onCreate } = renderDialog(
      [{ id: 1, name: 'A 1', field: 10, length_m: 5, width_m: 2 }],
      FIELD,
      { length_m: 10, width_m: 1.23456789 },
    );
    const length = within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.length/ });
    const width = within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.width/ });
    expect(length).toHaveValue('10');
    expect(width).toHaveValue('1,23456789');
    expect(countField(dialog)).toHaveValue(6);
    expect(within(dialog).getByText('A 2')).toBeVisible();

    fireEvent.click(within(dialog).getByRole('radio', { name: 'dialogs.bulkCreateBeds.orientationWidth' }));
    expect(length).toHaveValue('10');
    setDecimal(dialog, /dialogs.bulkCreateBeds.length/, '');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'dialogs.bulkCreateBeds.orientationLength' }));
    expect(length).toHaveValue('');
    const submitSix = within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submitCount:6' });
    expect(submitSix).toBeEnabled();
    fireEvent.click(submitSix);
    expect(onCreate).not.toHaveBeenCalled();
    expect(length).toHaveAttribute('aria-invalid', 'true');
    expect(length).toHaveAccessibleDescription('dialogs.bulkCreateBeds.lengthRequired');
    expect(length).toHaveFocus();

    setDecimal(dialog, /dialogs.bulkCreateBeds.length/, '8');
    expect(length).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(countField(dialog), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submitCount:2' }));
    expect(onCreate).toHaveBeenCalledWith({
      field: 10,
      beds: [
        { name: 'A 2', length_m: 8, width_m: 1.23456789 },
        { name: 'A 3', length_m: 8, width_m: 1.23456789 },
      ],
    });
  });

  it('takes feet and keeps an untouched metric default (#3231)', () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <UsCustomaryProject>
        <BulkBedCreateDialog open field={FIELD} fieldBeds={[]} bedDefaults={{ length_m: 10, width_m: 1.2 }}
          onClose={vi.fn()} onCreate={onCreate} />
      </UsCustomaryProject>,
    );
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.length/ })).toHaveValue('32,81');
    setDecimal(dialog, /dialogs.bulkCreateBeds.width/, '2,5');
    fireEvent.change(countField(dialog), { target: { value: '1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submitCount:1' }));
    expect(onCreate).toHaveBeenCalledWith({
      field: 10, beds: [{ name: 'Beet 1', length_m: 10, width_m: 0.762 }],
    });
  });

  it('says when no room is left', () => {
    const { dialog } = renderDialog([{ id: 1, name: 'A', field: 10, length_m: 20, width_m: 10 }]);

    expect(within(dialog).getByText('dialogs.bulkCreateBeds.noSpaceLeft')).toBeInTheDocument();
    expect(countField(dialog)).toHaveValue(null);
  });

  it('hides the orientation and the hint for a field without dimensions', () => {
    const { dialog } = renderDialog([], { ...FIELD, length_m: null, width_m: null });
    setDecimal(dialog, /dialogs.bulkCreateBeds.width/, '1');

    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/dialogs.bulkCreateBeds.suggestion/)).not.toBeInTheDocument();
  });

  it('warns without blocking when the beds exceed the field area', () => {
    const { dialog } = renderDialog([{ id: 1, name: '1', field: 10, length_m: 20, width_m: 9, area_sqm: 180 }]);
    fireEvent.change(countField(dialog), { target: { value: '2' } });

    expect(within(dialog).getByText('dialogs.bulkCreateBeds.areaWarning')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submitCount:2' })).toBeEnabled();
  });

  it('blocks names that already exist in the field on submit and focuses the first-name field', () => {
    const { dialog, onCreate } = renderDialog([{ id: 2, name: '5', field: 10 }, { id: 1, name: '3', field: 10, length_m: 1, width_m: 1 }]);
    const firstName = within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.firstName/ });
    fireEvent.change(countField(dialog), { target: { value: '4' } });

    expect(within(dialog).getByText('dialogs.bulkCreateBeds.namesTaken:1')).toBeInTheDocument();
    const submit = within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submitCount:4' });
    expect(submit).toBeEnabled();

    fireEvent.click(submit);
    expect(onCreate).not.toHaveBeenCalled();
    expect(firstName).toHaveAttribute('aria-invalid', 'true');
    expect(firstName).toHaveAccessibleDescription('dialogs.bulkCreateBeds.namesTaken:1');
    expect(firstName).toHaveFocus();
  });

  it('shows a field error and focuses the first-name field when it is cleared', () => {
    const { dialog, onCreate } = renderDialog([{ id: 1, name: 'A 1', field: 10, length_m: 10, width_m: 1 }]);
    const firstName = within(dialog).getByRole('textbox', { name: /dialogs.bulkCreateBeds.firstName/ });

    fireEvent.change(firstName, { target: { value: '   ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'dialogs.bulkCreateBeds.submit' }));

    expect(onCreate).not.toHaveBeenCalled();
    expect(firstName).toHaveAttribute('aria-invalid', 'true');
    expect(firstName).toHaveAccessibleDescription('dialogs.bulkCreateBeds.firstNameRequired');
    expect(firstName).toHaveFocus();

    fireEvent.change(firstName, { target: { value: 'B 1' } });
    expect(firstName).not.toHaveAttribute('aria-invalid', 'true');
  });
});
