import { Typography } from '@mui/material';
import type { ReactNode } from 'react';

import { AppTooltip } from '../components/AppTooltip';
import { formatMoment, formatMomentWithSeconds, useWideSettingsTable } from './accountSettingsTable';

interface MomentCellProps {
  value: string | null;
  fallback: string;
}

/** A moment shortened to the minute; the full time with seconds is the tooltip. */
export default function MomentCell({ value, fallback }: MomentCellProps): ReactNode {
  const wide = useWideSettingsTable();
  const full = formatMomentWithSeconds(value);
  const text = (
    <Typography variant="body2" sx={{ whiteSpace: wide ? 'nowrap' : 'normal' }}>
      {formatMoment(value, fallback)}
    </Typography>
  );
  return full ? <AppTooltip title={full} explanatory>{text}</AppTooltip> : text;
}
