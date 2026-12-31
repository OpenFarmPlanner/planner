/**
 * Look of added and removed words. Underline and strike-through carry the
 * meaning without colour; visually hidden labels carry it to screen readers,
 * which do not announce `<ins>` and `<del>` reliably.
 */

import { alpha, type Theme } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';

export type TextChangeKind = 'added' | 'removed';

export interface TextChangeLabels {
  start: string;
  end: string;
}

export const TEXT_CHANGE_LABEL_CLASS = 'text-change-label';

const TINT_OPACITY = 0.18;

const markSx = (tint: (theme: Theme) => string, textDecorationLine: string) => ({
  // Holds the absolutely positioned labels inside the mark.
  position: 'relative',
  color: 'inherit',
  backgroundColor: (theme: Theme) => alpha(tint(theme), TINT_OPACITY),
  textDecorationLine,
  textDecorationThickness: '0.1em',
});

export const textChangeMarkSx = (
  addedTint: (theme: Theme) => string,
  removedTint: (theme: Theme) => string = addedTint,
) => ({
  '& ins[data-change]': markSx(addedTint, 'underline'),
  '& del[data-change]': markSx(removedTint, 'line-through'),
  [`& .${TEXT_CHANGE_LABEL_CLASS}`]: { ...visuallyHidden, userSelect: 'none' },
}) as const;
