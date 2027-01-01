import { Box } from '@mui/material';
import { alpha } from '@mui/material/styles';
import type { Theme } from '@mui/material/styles';
import type { ReactElement, ReactNode } from 'react';
import { findMatchRanges, type MatchRange } from '../search/searchText';

interface HighlightedTextProps {
  text: string;
  /**
   * What to mark inside `text`: one needle, already trimmed and lower-cased, or
   * the normalized terms of a search that follows `docs/search.md` (accents do
   * not matter). Without a hit `text` renders unchanged.
   */
  query: string | readonly string[];
}

const matchSx = {
  bgcolor: (theme: Theme) => alpha(theme.palette.primary.main, 0.16),
  color: 'primary.dark',
  fontWeight: 700,
  borderRadius: 0.5,
};

/**
 * Occurrences of `needle` in the lower-cased `text`, as offsets of the original.
 * A lowercasing that changes the string length (Turkish dotted capital I, for
 * one) would shift those offsets onto the wrong characters, so that case marks
 * nothing.
 */
function findLiteralRanges(text: string, needle: string): MatchRange[] {
  const lowerText = text.toLowerCase();
  const ranges: MatchRange[] = [];
  if (!needle || lowerText.length !== text.length) {
    return ranges;
  }
  for (let start = lowerText.indexOf(needle); start !== -1; start = lowerText.indexOf(needle, start + needle.length)) {
    ranges.push({ start, end: start + needle.length });
  }
  return ranges;
}

/** Renders `text` with every hit of `query` marked. */
export function HighlightedText({ text, query }: HighlightedTextProps): ReactElement {
  const ranges = typeof query === 'string' ? findLiteralRanges(text, query) : findMatchRanges(text, query);
  if (ranges.length === 0) {
    // An own element: a bare text node breaks on translated pages (docs/i18n.md).
    return <span>{text}</span>;
  }

  const segments: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end } of ranges) {
    if (start > cursor) {
      segments.push(<span key={`text-${cursor}`}>{text.slice(cursor, start)}</span>);
    }
    segments.push(
      <Box component="mark" key={start} sx={matchSx}>
        {text.slice(start, end)}
      </Box>,
    );
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push(<span key={`text-${cursor}`}>{text.slice(cursor)}</span>);
  }

  return <span>{segments}</span>;
}
