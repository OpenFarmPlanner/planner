import { normalizeSearchText } from '../search/searchText';
import { MANUAL_CHAPTER_IDS, type ManualChapterId } from './manualChapters';

/** Fenced block that stands for the shortcut reference (`shortcutReference.ts`). */
export const SHORTCUT_REFERENCE_BLOCK = 'ofp-shortcuts';

/** Prefix of a link to another chapter: `manual:<chapter>` or `manual:<chapter>#<section>`. */
const MANUAL_LINK_PREFIX = 'manual:';

/** A stable, ASCII anchor for a section heading ("Auswahl & Gruppen" → "auswahl-gruppen"). */
export function manualHeadingId(heading: string): string {
  return normalizeSearchText(heading).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export interface ManualLinkTarget {
  chapter: ManualChapterId;
  section: string | null;
}

/** The chapter and section a `manual:` link points to, or null for any other link. */
export function parseManualLink(href: string | undefined): ManualLinkTarget | null {
  if (!href?.startsWith(MANUAL_LINK_PREFIX)) return null;
  const [chapter, section] = href.slice(MANUAL_LINK_PREFIX.length).split('#', 2);
  if (!(MANUAL_CHAPTER_IDS as readonly string[]).includes(chapter)) return null;
  return { chapter: chapter as ManualChapterId, section: section || null };
}

/** One searchable part of a chapter: its introduction or a section under a heading. */
export interface ManualSection {
  heading: string | null;
  anchor: string | null;
  text: string;
}

const HEADING = /^(#{2,3})\s+(.+?)\s*#*\s*$/;
const FENCE = /^```\s*([\w-]*)\s*$/;

/** Markdown inline syntax reduced to its visible text. */
function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(\*|_)(.+?)\1/g, '$2')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\|?\s*:?-{3,}.*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * Splits a chapter into its introduction and its `##`/`###` sections, as plain
 * text. `expandBlock` supplies the text of a fenced directive block, such as
 * the localized shortcut reference, so it is searchable like prose.
 */
export function splitManualSections(
  markdown: string,
  expandBlock: (name: string) => string = () => '',
): ManualSection[] {
  const sections: ManualSection[] = [];
  let current: { heading: string | null; lines: string[] } = { heading: null, lines: [] };
  let fence: string | null = null;
  const flush = () => {
    const text = markdownToPlainText(current.lines.join('\n'));
    if (current.heading !== null || text) {
      sections.push({
        heading: current.heading,
        anchor: current.heading === null ? null : manualHeadingId(current.heading),
        text,
      });
    }
  };
  for (const line of markdown.split('\n')) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) {
        fence = fenceMatch[1];
        if (fence) current.lines.push(expandBlock(fence));
      } else {
        fence = null;
      }
      continue;
    }
    if (fence !== null) continue;
    const headingMatch = HEADING.exec(line);
    if (headingMatch) {
      flush();
      current = { heading: markdownToPlainText(headingMatch[2]), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  flush();
  return sections;
}
