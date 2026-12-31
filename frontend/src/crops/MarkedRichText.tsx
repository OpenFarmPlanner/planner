import { useMemo } from 'react';
import { Box } from '@mui/material';
import type { Theme } from '@mui/material/styles';
import { RichTextViewer } from '../components/data-grid/RichTextViewer';
import { textChangeMarkSx } from '../components/text/textChangeMarks';
import { noteChangePlugin, type NoteChangeMarkup } from './noteChangeMarkup';

interface MarkedRichTextProps {
  value: string;
  markup: NoteChangeMarkup;
  tint: (theme: Theme) => string;
}

/** A note in `RichTextViewer` with its changed words marked. */
export function MarkedRichText({ value, markup, tint }: MarkedRichTextProps) {
  const { kind, ranges, anchor, excerptStart, labels: { start, end, omitted } } = markup;
  // Parsing a long note is costly, so it is repeated only when the marks change.
  const content = useMemo(() => (
    <RichTextViewer
      value={value}
      rehypePlugins={[noteChangePlugin({ kind, ranges, anchor, excerptStart, labels: { start, end, omitted } })]}
    />
  ), [value, kind, ranges, anchor, excerptStart, start, end, omitted]);
  return <Box sx={textChangeMarkSx(tint)}>{content}</Box>;
}
