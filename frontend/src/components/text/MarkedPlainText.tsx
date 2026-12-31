import { Fragment, type ReactNode } from 'react';
import { Box } from '@mui/material';
import type { TextRange } from '../../utils/textComparison';
import { TEXT_CHANGE_LABEL_CLASS, type TextChangeKind, type TextChangeLabels } from './textChangeMarks';

interface MarkedPlainTextProps {
  text: string;
  ranges: readonly TextRange[];
  kind: TextChangeKind;
  labels: TextChangeLabels;
}

/** Plain text with its added or removed words marked; style with `textChangeMarkSx`. */
export function MarkedPlainText({ text, ranges, kind, labels }: MarkedPlainTextProps) {
  const parts: ReactNode[] = [];
  let offset = 0;
  ranges.forEach((range) => {
    parts.push(<Fragment key={`text-${offset}`}>{text.slice(offset, range.start)}</Fragment>);
    parts.push(
      <Box component={kind === 'added' ? 'ins' : 'del'} data-change={kind} key={`mark-${range.start}`}>
        <span className={TEXT_CHANGE_LABEL_CLASS}>{`${labels.start} `}</span>
        {text.slice(range.start, range.end)}
        <span className={TEXT_CHANGE_LABEL_CLASS}>{` ${labels.end}`}</span>
      </Box>,
    );
    offset = range.end;
  });
  return <>{parts}{text.slice(offset)}</>;
}
