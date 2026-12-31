import { useMemo } from 'react';
import { Box } from '@mui/material';
import type { Theme } from '@mui/material/styles';
import ReactMarkdown from 'react-markdown';
import { markdownComponents } from '../components/data-grid/markdownComponents';
import { textChangeMarkSx } from '../components/text/textChangeMarks';
import { NOTE_REMARK_PLUGINS, noteChangePlugin, type NoteChangeMarkup } from './noteChangeMarkup';
import { richTextSx } from './markedRichTextStyles';

interface MarkedRichTextProps {
  value: string;
  markup: NoteChangeMarkup;
  tint: (theme: Theme) => string;
}

/**
 * A note as `RichTextViewer` shows it, with changed words marked. It keeps that
 * viewer's sanitizing: no raw HTML and the default URL filter.
 */
export function MarkedRichText({ value, markup, tint }: MarkedRichTextProps) {
  const { kind, ranges, anchor, excerptStart, labels: { start, end, omitted } } = markup;
  // Parsing a long note is costly, so it is repeated only when the marks change.
  const content = useMemo(() => (
    <ReactMarkdown
      remarkPlugins={NOTE_REMARK_PLUGINS}
      rehypePlugins={[noteChangePlugin({ kind, ranges, anchor, excerptStart, labels: { start, end, omitted } })]}
      components={{ ...markdownComponents, html: () => null }}
    >
      {value.trim()}
    </ReactMarkdown>
  ), [value, kind, ranges, anchor, excerptStart, start, end, omitted]);
  return (
    <Box sx={textChangeMarkSx(tint)}>
      <Box sx={richTextSx} data-testid="rich-text-viewer">
        {content}
      </Box>
    </Box>
  );
}
