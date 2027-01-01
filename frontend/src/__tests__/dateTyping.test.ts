import { describe, expect, it } from 'vitest';
import {
  findTypedCharacter, typeDateCharacter, type DateTextSelection,
} from '../components/data-grid/dateTyping';

/** Types key by key into a text with a selection, as the editor does. */
const type = (
  keys: string, text = '', selectionStart = 0, selectionEnd = text.length, language = 'de',
) => {
  let state: DateTextSelection = { text, selectionStart, selectionEnd };
  let movedOn = false;
  for (const key of keys) {
    const next = typeDateCharacter(state, key, language, movedOn);
    ({ movedOn } = next);
    state = next;
  }
  return [state.text, state.selectionStart, state.selectionEnd];
};

describe('typeDateCharacter', () => {
  it.each([
    ['1', ['1.04.2026', 1, 1]],
    ['14', ['14.04.2026', 3, 5]],
    ['4', ['04.04.2026', 3, 5]],
    ['3', ['3.04.2026', 1, 1]],
    ['140', ['14.0.2026', 4, 4]],
    ['1406', ['14.06.2026', 6, 10]],
    ['142', ['14.02.2026', 6, 10]],
    ['14062027', ['14.06.2027', 10, 10]],
    ['14.06.2027', ['14.06.2027', 10, 10]],
    ['4.6.2027', ['04.06.2027', 10, 10]],
    ['1.6.', ['01.06.2026', 6, 10]],
    ['14..', ['14.04.2026', 6, 10]],
  ])('types %s over the day of a date', (keys, expected) => {
    expect(type(keys, '10.04.2026', 0, 2)).toEqual(expected);
  });

  it.each([
    ['02042027', ['02.04.2027', 10, 10]],
    ['4.6.2027', ['04.06.2027', 10, 10]],
    ['0204', ['02.04.', 6, 6]],
    ['14', ['14.', 3, 3]],
    ['.', ['', 0, 0]],
    ['2.4.', ['02.04.', 6, 6]],
  ])('writes %s into an empty field', (keys, expected) => {
    expect(type(keys)).toEqual(expected);
  });

  it.each([
    ['en', '14062027', '14/06/2027'],
    ['nl', '14062027', '14-06-2027'],
    ['sv', '20270614', '2027-06-14'],
    ['sv', '2027-6-4', '2027-06-04'],
  ])('writes the %s notation for %s', (language, keys, expected) => {
    expect(type(keys, '', 0, 0, language)[0]).toBe(expected);
  });

  it('types year, month and day over a Swedish date', () => {
    expect(type('20270614', '2026-04-10', 0, 4, 'sv')).toEqual(['2027-06-14', 10, 10]);
  });

  it('starts the next segment when the separator behind a full one was deleted', () => {
    expect(type('0', '14', 2, 2)).toEqual(['14.0', 4, 4]);
    expect(type('0', '2027', 4, 4, 'sv')).toEqual(['2027-0', 6, 6]);
  });

  it('leaves a correction in front of other digits, and other characters, as typed', () => {
    expect(type('1', '14.06.2026', 0, 0)).toEqual(['114.06.2026', 1, 1]);
    expect(type('x', '14.06.2026', 0, 2)).toEqual(['x.06.2026', 1, 1]);
    expect(type('.', '14.06.2026')).toEqual(['.', 1, 1]);
  });
});

describe('findTypedCharacter', () => {
  it.each([
    ['10.04.2026', '1.04.2026', 1, '1', 0, 2],
    ['14.04.2026', '1.04.2026', 1, '1', 0, 2],
    ['', '0', 1, '0', 0, 0],
    ['10.04.2026', '2', 1, '2', 0, 10],
    ['14.0', '14.06', 5, '6', 4, 4],
  ])('reads %s becoming %s', (previous, next, caret, character, selectionStart, selectionEnd) => {
    expect(findTypedCharacter(previous, next, caret))
      .toEqual({ character, replaced: { text: previous, selectionStart, selectionEnd } });
  });

  it('finds none where nothing was typed', () => {
    expect(findTypedCharacter('14.06.2026', '.06.2026', 0)).toBeNull();
    expect(findTypedCharacter('', '14.06.2026', 10)).toBeNull();
  });
});
