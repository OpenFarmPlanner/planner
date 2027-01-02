import { afterEach, describe, expect, it } from 'vitest';
import { earlySearchText, rememberEarlySearchField, restoreEarlySearchFocus } from '../startup/earlySearchField';

const addSearchField = (value = ''): HTMLInputElement => {
  const input = document.createElement('input');
  input.type = 'search';
  input.value = value;
  document.body.append(input);
  return input;
};

describe('earlySearchField', () => {
  afterEach(() => {
    restoreEarlySearchFocus(null);
    document.body.replaceChildren();
  });

  it('hands the typed text and the focus to the new field, once', () => {
    const early = addSearchField('bee');
    early.focus();
    rememberEarlySearchField(document);
    // Typed between the capture and the replacement.
    early.value = 'beete';
    early.remove();

    expect(earlySearchText()).toBe('beete');
    const next = addSearchField('beete');
    restoreEarlySearchFocus(next);
    expect(document.activeElement).toBe(next);
    expect(next.selectionStart).toBe(5);

    next.blur();
    expect(earlySearchText()).toBe('');
    restoreEarlySearchFocus(next);
    expect(document.activeElement).toBe(document.body);
  });

  it('leaves the focus alone when the field did not have it or something else has it by now', () => {
    addSearchField('beete');
    rememberEarlySearchField(document);
    const next = addSearchField();
    restoreEarlySearchFocus(next);
    expect(document.activeElement).toBe(document.body);

    const early = addSearchField('beete');
    early.focus();
    document.body.replaceChildren(early);
    early.focus();
    rememberEarlySearchField(document);
    early.remove();
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();
    const field = addSearchField();
    restoreEarlySearchFocus(field);
    expect(document.activeElement).toBe(button);
  });

  it('is empty on a page without a search field', () => {
    rememberEarlySearchField(document);
    expect(earlySearchText()).toBe('');
  });
});
