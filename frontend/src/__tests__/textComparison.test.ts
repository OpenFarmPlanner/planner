import { describe, expect, it } from 'vitest';
import { compareTexts, findExcerptStart, MAX_COMPARED_LENGTH, MAX_WORD_EDITS } from '../utils/textComparison';

const compare = (before: string, after: string) => {
  const result = compareTexts(before, after);
  return {
    status: result.status,
    removed: result.removed.map(({ start, end }) => before.slice(start, end)),
    added: result.added.map(({ start, end }) => after.slice(start, end)),
  };
};

const changed = (removed: string[], added: string[]) => ({ status: 'changed', removed, added });

describe('compareTexts', () => {
  it('finds added, removed and replaced words', () => {
    expect(compare('Vlies auflegen.', 'Vlies erst abends auflegen.')).toEqual(changed([], ['erst abends']));
    expect(compare('Vlies erst abends auflegen.', 'Vlies auflegen.')).toEqual(changed(['erst abends'], []));
    expect(compare('Die Ernte ist früh.', 'Die Ernte ist spät.')).toEqual(changed(['früh'], ['spät']));
  });

  it('marks an added sentence as one whole sentence', () => {
    expect(compare('Der Boden. Die Ernte ist früh.', 'Der Boden. Die Pflanze mag Sonne. Die Ernte ist früh.'))
      .toEqual(changed([], ['Die Pflanze mag Sonne.']));
    expect(compare('Gießen. Mulchen.', 'Gießen. Mulchen. Danach hacken.')).toEqual(changed([], ['Danach hacken.']));
  });

  it('keeps umlauts, apostrophes, hyphens and numbers together as words', () => {
    expect(compare('Über Nacht wässern.', 'Über Mittag wässern.')).toEqual(changed(['Nacht'], ['Mittag']));
    expect(compare("So geht's gut.", "So geht’s gut.")).toEqual(changed(["geht's"], ['geht’s']));
    expect(compare('Eine Sorten-Auswahl hilft.', 'Eine Sorten-Liste hilft.'))
      .toEqual(changed(['Sorten-Auswahl'], ['Sorten-Liste']));
    expect(compare('Abstand 40 cm, Tiefe 0,75 m.', 'Abstand 40 cm, Tiefe 0,85 m.'))
      .toEqual(changed(['0,75'], ['0,85']));
    expect(compare('Abstand 40 cm.', 'Abstand 40 mm.')).toEqual(changed(['cm'], ['mm']));
  });

  it('counts repeated words and marks punctuation on its own', () => {
    expect(compare('sehr sehr gut', 'sehr sehr sehr gut')).toEqual(changed([], ['sehr']));
    expect(compare('Erst säen, dann gießen', 'Erst säen; dann gießen')).toEqual(changed([','], [';']));
  });

  it('ignores whitespace and line breaks', () => {
    expect(compare('Erst säen.\nDann gießen.', 'Erst  säen.\n\nDann gießen.\n'))
      .toEqual({ status: 'same-words', removed: [], added: [] });
    expect(compare('Erst säen.\nDann gießen.', 'Erst säen.\nSpäter gießen.')).toEqual(changed(['Dann'], ['Später']));
  });

  it('treats composed and decomposed umlauts alike', () => {
    expect(compareTexts('früh', 'früh'.normalize('NFD')).status).toBe('same-words');
  });

  it('reports identical texts and never compares with an empty earlier text', () => {
    expect(compareTexts('Gleich.', 'Gleich.').status).toBe('same-words');
    expect(compare('', 'Neue Notiz.')).toEqual({ status: 'unrelated', removed: [], added: [] });
    expect(compare('  \n', 'Neue Notiz.').status).toBe('unrelated');
    expect(compareTexts('', '').status).toBe('unrelated');
  });

  it('marks every word of a removed note', () => {
    expect(compare('Vlies auflegen.', '')).toEqual(changed(['Vlies auflegen.'], []));
  });

  it('does not compare texts with too little in common, such as two languages', () => {
    expect(compare('Water regularly during dry spells.', 'Bei Trockenheit regelmäßig gießen.').status)
      .toBe('unrelated');
  });

  it('still compares a heavily extended or shortened text', () => {
    const start = 'Ab März vorziehen und warm stellen.';
    const rest = ' Danach viele ganz neue Sätze mit ganz anderen Wörtern über Boden, Licht und Wasser.';
    expect(compare(start, start + rest).status).toBe('changed');
    expect(compare(start + rest, start).status).toBe('changed');
  });

  it('says where the change starts on both sides', () => {
    expect(compareTexts('Erst säen. Dann gießen.', 'Erst säen.  Später gießen.').firstChange)
      .toEqual({ before: 11, after: 12 });
  });

  it('gives up on marking beyond the work limit but keeps the place of the change', () => {
    const common = Array.from({ length: 5000 }, (_, index) => `w${index}`);
    const before = common.join(' ');
    const after = common.map((word, index) => (index % 2 === 1 && index < 2 * MAX_WORD_EDITS ? `x${index}` : word))
      .join(' ');
    expect(compareTexts(before, after)).toEqual({
      status: 'too-large', removed: [], added: [], firstChange: { before: 3, after: 3 },
    });
    expect(compareTexts('a'.repeat(MAX_COMPARED_LENGTH + 1), 'a').status).toBe('too-large');
  });

  it('marks a long appended section without hitting the work limit', () => {
    const before = 'Kurz notiert.';
    const appended = 'neu '.repeat(MAX_WORD_EDITS * 2).trim();
    expect(compare(before, `${before} ${appended}`)).toEqual(changed([], [appended]));
  });
});

describe('findExcerptStart', () => {
  const text = 'Erster Satz steht hier. Zweiter Satz folgt. Dritter Satz beendet alles.';

  it('starts a few words before the change, at a sentence start when one is near', () => {
    expect(text.slice(findExcerptStart(text, text.indexOf('beendet')))).toBe('Dritter Satz beendet alles.');
    expect(text.slice(findExcerptStart(text, text.length))).toBe('Satz beendet alles.');
  });

  it('starts at a new line, and keeps a word before a change after a very long one', () => {
    const lines = 'Eine lange Zeile davor\nPunkt eins\nPunkt zwei';
    expect(lines.slice(findExcerptStart(lines, lines.indexOf('zwei')))).toBe('Punkt zwei');
    const long = 'Anfang Donaudampfschifffahrtsgesellschaft neu';
    expect(long.slice(findExcerptStart(long, long.indexOf('neu')))).toBe('Donaudampfschifffahrtsgesellschaft neu');
  });

  it('keeps only the word before the change for a narrow column', () => {
    expect(text.slice(findExcerptStart(text, text.indexOf('beendet'), 0))).toBe('Satz beendet alles.');
  });

  it('keeps the whole text for a change at the start', () => {
    expect(findExcerptStart(text, 0)).toBe(0);
    expect(findExcerptStart(text, text.indexOf('Satz'))).toBe(0);
  });
});
