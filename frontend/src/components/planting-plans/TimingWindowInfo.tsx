import EventBusyOutlinedIcon from '@mui/icons-material/EventBusyOutlined';
import { Alert, Box, type SxProps, type Theme } from '@mui/material';
import type { ReactNode } from 'react';

import type { TimingWindowFinding, TimingWindowKind } from '../../api/types';
import { useTranslation } from '../../i18n';
import { AppTooltip } from '../AppTooltip';
import { FullCellTooltip } from '../data-grid/FullCellTooltip';
import { cellHintUnderlineSx } from '../data-grid/styles';
import { type GerminationFindings, useGerminationFindingLines } from './useGerminationFindingLines';
import { useTimingWindowLines } from './useTimingWindowLines';

const linesTitle = (lines: string[]): ReactNode => lines.map((line, index) => (
  <Box component="span" key={index} sx={{ display: 'block' }}>{line}</Box>
));

/** Scoped dotted warning underline for dates outside applicable timing windows (#2504). */
const timingWindowWarningUnderlineSx: SxProps<Theme> = {
  textDecorationLine: 'underline',
  textDecorationStyle: 'dotted',
  textDecorationColor: (theme: Theme) => theme.palette.warning.main,
  textDecorationThickness: 2,
  textUnderlineOffset: 3,
};

interface TimingWindowIconProps {
  findings: readonly TimingWindowFinding[] | null | undefined;
  /** Germination hints shown with the timing-window hints (mobile cards). */
  germinationFindings?: GerminationFindings | null;
  fontSize?: 'inherit' | 'small';
  sx?: SxProps<Theme>;
}

/**
 * The mobile cards' small date-finding icon; the tooltip lists the hints.
 * Uses warning colour when an outside-window finding is present, keeping
 * germination-only hints in neutral info colour. Renders nothing without any.
 */
export function TimingWindowIcon({ findings, germinationFindings, fontSize = 'small', sx }: TimingWindowIconProps) {
  const { t } = useTranslation('plantingPlans');
  const timingLines = useTimingWindowLines(findings);
  const germinationLines = useGerminationFindingLines(germinationFindings);
  const lines = germinationLines.length ? [...timingLines, ...germinationLines] : timingLines;
  if (lines.length === 0) {
    return null;
  }
  const severity = timingLines.length > 0 ? 'warning' : 'info';
  return (
    <AppTooltip title={linesTitle(lines)}>
      <EventBusyOutlinedIcon
        color={severity}
        fontSize={fontSize}
        role="img"
        aria-label={t('plantingPlans:timingWindow.iconAria')}
        aria-hidden={false}
        data-testid="timing-window-icon"
        data-severity={severity}
        sx={sx}
      />
    </AppTooltip>
  );
}


interface TimingWindowDateCellProps {
  findings: readonly TimingWindowFinding[] | null | undefined;
  /** The window kinds this date column shows hints for. */
  kinds: readonly TimingWindowKind[];
  /** Germination hints that belong to this date (the sowing date). */
  germinationFindings?: GerminationFindings | null;
  cellHasFocus: boolean;
  children: ReactNode;
  tooltipContent?: ReactNode;
  /** Underline the date for `tooltipContent` too, when nothing else marks that hint. */
  markTooltipContent?: boolean;
}

/**
 * A table date outside the crop's windows, or a sowing date with germination
 * hints: outside-window findings use warning colour plus an icon so colour is
 * not the only signal; germination-only and neutral date hints keep the shared
 * dotted info underline. Needs FULL_CELL_TOOLTIP_CELL_CLASS.
 */
export function TimingWindowDateCell({
  findings, kinds, germinationFindings, cellHasFocus, children, tooltipContent, markTooltipContent = false,
}: TimingWindowDateCellProps) {
  const { t } = useTranslation('plantingPlans');
  const timingLines = useTimingWindowLines(findings, kinds);
  const germinationLines = useGerminationFindingLines(germinationFindings);
  const lines = germinationLines.length ? [...timingLines, ...germinationLines] : timingLines;
  if (lines.length === 0 && !tooltipContent) {
    return <>{children}</>;
  }
  const hasTimingWarning = timingLines.length > 0;
  const marked = lines.length > 0 || (markTooltipContent && Boolean(tooltipContent));
  return (
    <FullCellTooltip
      cellHasFocus={cellHasFocus}
      describeChild={Boolean(tooltipContent)}
      touchPreview={Boolean(tooltipContent)}
      title={<>{tooltipContent}{linesTitle(lines)}</>}
    >
      {hasTimingWarning ? (
        <Box
          component="span"
          data-testid="timing-window-date"
          data-severity="warning"
          sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}
        >
          <Box component="span" sx={timingWindowWarningUnderlineSx}>{children}</Box>
          <EventBusyOutlinedIcon
            color="warning"
            role="img"
            aria-label={t('plantingPlans:timingWindow.iconAria')}
            aria-hidden={false}
            data-testid="timing-window-warning-icon"
            sx={{ fontSize: 15, flexShrink: 0 }}
          />
        </Box>
      ) : marked ? (
        <Box
          component="span"
          sx={cellHintUnderlineSx}
          data-testid={lines.length > 0 ? 'timing-window-date' : 'cell-hint'}
          data-severity={lines.length > 0 ? 'info' : undefined}
        >
          {children}
        </Box>
      ) : children}
    </FullCellTooltip>
  );
}

/** The planting-plan dialog's and expanded card's advisory warning Alert for outside-window dates. Renders nothing without findings. */
export function TimingWindowAlert({ findings }: { findings: readonly TimingWindowFinding[] | null | undefined }) {
  const lines = useTimingWindowLines(findings);
  if (lines.length === 0) {
    return null;
  }
  return (
    <Alert severity="warning" sx={{ boxShadow: 'none' }} data-testid="timing-window-alert">
      {linesTitle(lines)}
    </Alert>
  );
}
