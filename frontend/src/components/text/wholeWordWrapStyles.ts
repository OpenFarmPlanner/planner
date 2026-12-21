import type { SystemStyleObject, Theme } from '@mui/system';

/**
 * Wraps text at word boundaries and hyphenates long words in the UI language
 * (the document `lang` follows it). A word is broken at an arbitrary character
 * only when it is wider than its container on its own, such as a URL.
 * `overflowWrap: 'anywhere'` is not used here: it also shrinks the container's
 * min-content width, so a card squeezes a single word into one letter per line.
 */
export const wholeWordWrapSx: SystemStyleObject<Theme> = {
  overflowWrap: 'break-word',
  hyphens: 'auto',
};
