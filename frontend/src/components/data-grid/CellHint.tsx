import type { ReactNode } from 'react';
import { Box } from '@mui/material';
import { cellHintUnderlineSx } from './styles';

/**
 * A table value whose tooltip adds record-specific information. `marked`
 * draws the neutral hint underline so the hint is discoverable before hovering;
 * leave it off where another affordance (bold deviation, a warning icon, a
 * locked cell) already marks the cell.
 */
export function CellHint({ marked, children }: { marked: boolean; children: ReactNode }) {
  return (
    <Box component="span" data-testid={marked ? 'cell-hint' : undefined} sx={marked ? cellHintUnderlineSx : undefined}>
      {children}
    </Box>
  );
}
