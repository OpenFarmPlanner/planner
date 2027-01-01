import type { ReactElement, ReactNode } from 'react';
import { Box, Chip } from '@mui/material';

import { useTranslation } from '../i18n';
import { synonymChipSx, synonymUnderlineSx } from './searchStyles';
import { SYNONYM_HINT_KEY } from './synonymRowName';

/**
 * A name that matched only through a synonym: dotted underline plus the
 * "Synonym: …" chip, which drops below the name where the row is too narrow.
 */
export function SynonymHintedName({ synonym, children }: { synonym: string; children: ReactNode }): ReactElement {
  const { t } = useTranslation();
  return (
    <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 0.75, minWidth: 0 }}>
      <Box component="span" sx={{ ...synonymUnderlineSx, minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Box>
      <Chip component="span" size="small" label={t(SYNONYM_HINT_KEY, { name: synonym })} sx={synonymChipSx} />
    </Box>
  );
}
