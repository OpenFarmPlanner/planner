import { describe, expect, it } from 'vitest';
import {
  MANUAL_CHAPTER_IDS,
  MANUAL_LANGUAGES,
  PAGE_HELP_MANUAL_CHAPTERS,
  manualChapterFromPageId,
  manualChapterPath,
  manualPageId,
  type ManualChapterId,
  type ManualLanguage,
} from '../manualChapters';
import { SHORTCUT_REFERENCE_BLOCK, manualHeadingId, parseManualLink, splitManualSections } from '../manualMarkdown';
import { buildManualSearchIndex, searchManual } from '../manualSearch';

const HOME_LOCALES = import.meta.glob<{
  landing: { actions: { demoShort: string } };
  closing: { startDemo: string };
}>('../../i18n/locales/*/home.json', { import: 'default', eager: true });

const CROPS_LOCALES = import.meta.glob<{
  library: {
    contributions: { status: { live: string } };
    moderation: {
      trust: {
        listTitle: string;
        levels: { new: string; established: string };
      };
      policy: { switchLabel: string };
    };
  };
}>('../../i18n/locales/*/crops.json', { import: 'default', eager: true });

const CONTENT = import.meta.glob<string>('../content/*/*.md', { query: '?raw', import: 'default', eager: true });

function chapterText(language: ManualLanguage, chapter: ManualChapterId): string {
  return CONTENT[`../content/${language}/${chapter}.md`] ?? '';
}

function headings(markdown: string): string[] {
  return splitManualSections(markdown).flatMap((section) => (section.heading === null ? [] : [section.heading]));
}

const LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;

describe('manual chapters', () => {
  it('has every chapter in every language and nothing else', () => {
    const expected = MANUAL_LANGUAGES.flatMap((language) => MANUAL_CHAPTER_IDS.map((chapter) => (
      `../content/${language}/${chapter}.md`
    )));
    expect(Object.keys(CONTENT).sort()).toEqual([...expected].sort());
    for (const path of expected) {
      expect(CONTENT[path].trim(), path).not.toBe('');
    }
  });

  it.each(MANUAL_LANGUAGES)('keeps the German chapter structure in %s', (language) => {
    for (const chapter of MANUAL_CHAPTER_IDS) {
      const text = chapterText(language, chapter);
      // The page renders the chapter title as its only H1.
      expect(text, `${language}/${chapter}`).not.toMatch(/^# /m);
      const sectionHeadings = headings(text);
      expect(sectionHeadings.length, `${language}/${chapter}`).toBe(headings(chapterText('de', chapter)).length);
      const anchors = sectionHeadings.map(manualHeadingId);
      expect(anchors.every(Boolean), `${language}/${chapter}`).toBe(true);
      expect(new Set(anchors).size, `${language}/${chapter} has duplicate headings`).toBe(anchors.length);
    }
  });

  it.each(MANUAL_LANGUAGES)('links only to existing chapters and sections in %s', (language) => {
    for (const chapter of MANUAL_CHAPTER_IDS) {
      for (const [, href] of chapterText(language, chapter).matchAll(LINK)) {
        if (/^https:\/\//.test(href)) continue;
        const target = parseManualLink(href);
        expect(target, `${language}/${chapter}: ${href}`).not.toBeNull();
        if (target?.section) {
          const anchors = headings(chapterText(language, target.chapter)).map(manualHeadingId);
          expect(anchors, `${language}/${chapter}: ${href}`).toContain(target.section);
        }
      }
    }
  });

  it.each(MANUAL_LANGUAGES)('lists the shortcuts from their definitions in %s', (language) => {
    expect(chapterText(language, 'shortcuts-and-gestures')).toContain(`\`\`\`${SHORTCUT_REFERENCE_BLOCK}\n\`\`\``);
  });
});

describe('manual paths', () => {
  it('gives every chapter a distinct, slashless ASCII path per language', () => {
    const paths = MANUAL_LANGUAGES.flatMap((language) => MANUAL_CHAPTER_IDS.map((chapter) => manualChapterPath(chapter, language)));
    expect(new Set(paths).size).toBe(paths.length);
    for (const path of paths) {
      expect(path).toMatch(/^\/[a-z0-9/-]+[a-z0-9]$/);
    }
    expect(manualChapterPath('overview', 'de')).toBe('/handbuch');
    expect(manualChapterPath('graphic', 'en')).toBe('/en/manual/graphic');
  });

  it('round-trips chapters through their public page ids', () => {
    for (const chapter of MANUAL_CHAPTER_IDS) {
      expect(manualChapterFromPageId(manualPageId(chapter))).toBe(chapter);
    }
    expect(manualChapterFromPageId('about')).toBeNull();
    expect(manualChapterFromPageId('manual-overview')).toBeNull();
  });

  it('links every page help to an existing chapter', () => {
    for (const chapter of Object.values(PAGE_HELP_MANUAL_CHAPTERS)) {
      expect(MANUAL_CHAPTER_IDS).toContain(chapter);
    }
  });
});

describe('getting started demo launch', () => {
  it.each(MANUAL_LANGUAGES)('names the current homepage demo buttons in %s', (language) => {
    const home = HOME_LOCALES[`../../i18n/locales/${language}/home.json`];
    const text = chapterText(language, 'getting-started');
    expect(text).toContain(`**${home.landing.actions.demoShort}**`);
  });
});

describe('manual markdown helpers', () => {
  it('builds ASCII anchors from headings', () => {
    expect(manualHeadingId('Saisonale Zeiträume')).toBe('saisonale-zeitraume');
    expect(manualHeadingId('Auswahl & Gruppen')).toBe('auswahl-gruppen');
  });

  it('parses manual links only', () => {
    expect(parseManualLink('manual:graphic#auswahlen')).toEqual({ chapter: 'graphic', section: 'auswahlen' });
    expect(parseManualLink('manual:crops')).toEqual({ chapter: 'crops', section: null });
    expect(parseManualLink('manual:unknown')).toBeNull();
    expect(parseManualLink('https://example.org')).toBeNull();
  });

  it('expands the shortcut reference block for search and skips other code', () => {
    const sections = splitManualSections(
      'Intro\n\n## Keys\n\n```ofp-shortcuts\n```\n\n```text\nhidden\n```\n',
      (block) => (block === SHORTCUT_REFERENCE_BLOCK ? 'Open page help Alt+H' : ''),
    );
    expect(sections).toEqual([
      { heading: null, anchor: null, text: 'Intro' },
      { heading: 'Keys', anchor: 'keys', text: 'Open page help Alt+H' },
    ]);
  });
});

describe('manual search', () => {
  const chapters = Object.fromEntries(MANUAL_CHAPTER_IDS.map((chapter) => [chapter, chapterText('de', chapter)])) as Record<
    ManualChapterId,
    string
  >;
  const index = buildManualSearchIndex(chapters, (chapter) => chapter);

  it('finds sections that contain every term, headings first', () => {
    const hits = searchManual(index, 'beete anlegen');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].entry.chapter).toBe('growing-areas');
    expect(hits[0].entry.heading).toBe('Parzellen und Beete anlegen');
    for (const hit of hits) {
      const text = `${hit.entry.chapterTitle} ${hit.entry.heading ?? ''} ${hit.entry.text}`.toLowerCase();
      expect(text).toContain('beete');
      expect(text).toContain('anlegen');
    }
  });

  it('ignores case and diacritics and returns nothing for an empty query', () => {
    expect(searchManual(index, 'JUNGPFLANZENBEDARF').length).toBeGreaterThan(0);
    expect(searchManual(index, 'zeitraume').some((hit) => hit.entry.anchor === 'saisonale-zeitraume')).toBe(true);
    expect(searchManual(index, '   ')).toEqual([]);
  });

  it('indexes the practical-guide chapters and crop task templates', () => {
    expect(searchManual(index, 'bachwiese').map((hit) => hit.entry.chapter)).toEqual(
      expect.arrayContaining(['season-cycle', 'moving-from-spreadsheets']),
    );
    expect(searchManual(index, 'aufgabenvorlagen').some((hit) => hit.entry.chapter === 'crops')).toBe(true);
    expect(searchManual(index, 'projektrollen').some((hit) => hit.entry.chapter === 'working-as-a-team')).toBe(true);
  });

  it('ranks word-start hits like API ahead of incidental mid-word matches like Kapitel', () => {
    const topFive = searchManual(index, 'API', 5);
    expect(topFive.some((hit) => hit.entry.chapter === 'import-and-export' && hit.entry.heading === 'Programmierschnittstelle')).toBe(true);
  });

  it.each(MANUAL_LANGUAGES)(
    'finds the risk-based contributions and contributor trust section in %s',
    (language) => {
      const cropsLocale = CROPS_LOCALES[`../../i18n/locales/${language}/crops.json`];
      const langChapters = Object.fromEntries(
        MANUAL_CHAPTER_IDS.map((chapter) => [chapter, chapterText(language, chapter)]),
      ) as Record<ManualChapterId, string>;
      const langIndex = buildManualSearchIndex(langChapters, (chapter) => chapter);
      const expectedAnchor = manualHeadingId(headings(chapterText(language, 'crops'))[7]);
      const singularLevelTerm: Record<ManualLanguage, string> = {
        de: 'Beitragsstufe',
        en: 'Contribution level',
        fr: 'Niveau de contribution',
        es: 'Nivel de contribución',
        it: 'Livello di contributo',
        pt: 'Nível de contribuição',
        nl: 'Bijdrageniveau',
        sv: 'Bidragsnivå',
      };
      const queries = [
        cropsLocale.library.contributions.status.live,
        singularLevelTerm[language],
        cropsLocale.library.moderation.trust.levels.established,
      ];
      for (const query of queries) {
        const hits = searchManual(langIndex, query);
        expect(
          hits.some((hit) => hit.entry.chapter === 'crops' && hit.entry.anchor === expectedAnchor),
          `${language}: ${query}`,
        ).toBe(true);
      }
      // Moderator controls are explained in the moderator guide (#3214).
      const moderatorQueries = [
        cropsLocale.library.moderation.trust.listTitle,
        cropsLocale.library.moderation.policy.switchLabel,
      ];
      for (const query of moderatorQueries) {
        const hits = searchManual(langIndex, query);
        expect(
          hits.some((hit) => hit.entry.chapter === 'library-moderation'),
          `${language}: ${query}`,
        ).toBe(true);
      }
    },
  );
});

describe('practical getting-started guide', () => {
  it.each(MANUAL_LANGUAGES)('uses the same fictional farm across season-cycle and moving-from-spreadsheets in %s', (language) => {
    expect(chapterText(language, 'season-cycle')).toContain('Bachwiese');
    expect(chapterText(language, 'moving-from-spreadsheets')).toContain('Bachwiese');
  });
});
