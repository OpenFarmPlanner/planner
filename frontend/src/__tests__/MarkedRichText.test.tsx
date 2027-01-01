import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RichTextViewer } from '../components/data-grid/RichTextViewer';
import { MarkedRichText } from '../crops/MarkedRichText';
import { readVisibleText, type NoteChangeMarkup } from '../crops/noteChangeMarkup';
import { compareNotes } from '../crops/noteComparison';

const LABELS = { start: 'Anfang:', end: 'Ende', omitted: 'Anfang ausgelassen.' };
const NONE: NoteChangeMarkup = { kind: 'added', ranges: [], anchor: null, excerptStart: 0, labels: LABELS };
const EVERYTHING = [
  '## Anbau', '', 'Mit **viel** Wasser und [Quelle](https://example.org/seeds).', '',
  '1. eins', '2. zwei', '3. drei', '', '- [ ] offen', '', '| a | b |', '|---|---|', '| c | d |', '',
  '> Zitat', '', '`code` ~~alt~~', '', '<b>roh</b>',
].join('\n');

const marked = (value: string, words: string, excerptStart = 0): HTMLElement => {
  const text = readVisibleText(value);
  const start = text.indexOf(words);
  const markup: NoteChangeMarkup = {
    ...NONE, ranges: [{ start, end: start + words.length }], anchor: start, excerptStart,
  };
  return render(<MarkedRichText value={value} markup={markup} tint={() => '#000000'} />).container;
};
const visible = (element: Element): string => {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll('.text-change-label').forEach((label) => label.remove());
  return copy.textContent ?? '';
};
const marks = (container: HTMLElement) => Array.from(container.querySelectorAll('ins[data-change]'), visible);

describe('MarkedRichText', () => {
  it('renders like RichTextViewer when nothing is marked', () => {
    const viewer = render(<RichTextViewer value={EVERYTHING} />).getByTestId('rich-text-viewer').outerHTML;
    cleanup();
    render(<MarkedRichText value={EVERYTHING} markup={NONE} tint={() => '#000000'} />);
    expect(screen.getByTestId('rich-text-viewer').outerHTML).toBe(viewer);
  });

  it('marks words inside a link, emphasis and a list without breaking them', () => {
    const value = 'Siehe [die Quelle hier](https://example.org) und **viel Wasser**.\n\n- erster Punkt\n- zweiter Punkt';
    const link = marked(value, 'Quelle');
    expect(marks(link)).toEqual(['Quelle']);
    expect(link.querySelector('a')).toHaveAttribute('href', 'https://example.org');
    expect(visible(link.querySelector('a') as Element)).toBe('die Quelle hier');

    const across = marked(value, 'hier und viel');
    expect(marks(across)).toEqual(['hier', ' und ', 'viel']);
    expect(visible(across.querySelector('strong') as Element)).toBe('viel Wasser');

    const list = marked(value, 'zweiter');
    expect(list.querySelectorAll('ul > li')).toHaveLength(2);
    expect(marks(list)).toEqual(['zweiter']);
    expect(list.querySelector('ul > ins')).toBeNull();
  });

  it('names the mark for screen readers', () => {
    const container = marked('Vlies auflegen.', 'auflegen');
    expect(container.querySelector('ins')).toHaveTextContent('Anfang: auflegen Ende');
  });

  it('keeps the sanitizing of the viewer', () => {
    const container = marked('[klick mich](javascript:alert(1)) <img src=x onerror="alert(2)">', 'mich');
    expect(container.querySelector('a')?.getAttribute('href') ?? '').not.toMatch(/javascript:/i);
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows raw HTML as text, marked or not', () => {
    const container = marked('<span>roh</span>', 'roh');
    expect(marks(container)).toEqual(['roh']);
    expect(visible(container)).toContain('<span>roh</span>');
  });

  it('starts a shortened text at a whole list item and keeps the numbering', () => {
    const value = 'Einleitung.\n\n1. erster Schritt\n2. zweiter Schritt\n3. dritter Schritt';
    const container = marked(value, 'dritter', readVisibleText(value).indexOf('dritter'));
    expect(container.querySelector('p')).toBeNull();
    expect(container.querySelector('ol')).toHaveAttribute('start', '3');
    expect(container.querySelectorAll('li')).toHaveLength(1);
    expect(visible(container.querySelector('li') as Element)).toBe('… dritter Schritt');
    expect(container.querySelector('li')).toHaveTextContent('Anfang ausgelassen.');
  });

  it('never starts a shortened text inside a link or emphasis', () => {
    const value = 'Davor steht viel. [Die lange Quelle](https://example.org) danach neu.';
    const container = marked(value, 'neu', readVisibleText(value).indexOf('Quelle'));
    expect(visible(container.querySelector('a') as Element)).toBe('Die lange Quelle');
    expect(visible(container.querySelector('p') as Element)).toBe('… Die lange Quelle danach neu.');
  });

  it('keeps a whole table row', () => {
    const value = '| a | b |\n|---|---|\n| c | d |\n| e | f |';
    const container = marked(value, 'f', readVisibleText(value).indexOf('f'));
    expect(Array.from(container.querySelectorAll('td'), (cell) => visible(cell)))
      .toEqual(['… e', 'f']);
  });
});

describe('compareNotes', () => {
  it('compares what is read, not the Markdown', () => {
    expect(compareNotes('Viel **Wasser** geben.', 'Viel _Wasser_ geben.', false))
      .toEqual({ library: null, own: null, hint: 'same-words' });
    expect(compareNotes('[Quelle](https://a.example)', '[Quelle](https://b.example)', false)?.hint).toBe('same-words');
  });

  it('marks removed words in the library and added ones in the own text', () => {
    const result = compareNotes('Im März säen.', 'Im April säen.', false);
    expect(result?.library).toMatchObject({ kind: 'removed', ranges: [{ start: 3, end: 7 }] });
    expect(result?.own).toMatchObject({ kind: 'added', ranges: [{ start: 3, end: 8 }] });
  });

  it('turns the marks around when the library text is the newer one', () => {
    const result = compareNotes('Im April säen.', 'Im März säen.', true);
    expect(result?.library).toMatchObject({ kind: 'added', ranges: [{ start: 3, end: 8 }] });
    expect(result?.own).toMatchObject({ kind: 'removed', ranges: [{ start: 3, end: 7 }] });
  });

  it('compares nothing when a side is empty, equal or not text', () => {
    expect(compareNotes('', 'Neu.', false)).toBeNull();
    expect(compareNotes('Alt.', '', false)).toBeNull();
    expect(compareNotes(null, 'Neu.', false)).toBeNull();
    expect(compareNotes('Gleich.', 'Gleich.', false)).toBeNull();
  });
});
