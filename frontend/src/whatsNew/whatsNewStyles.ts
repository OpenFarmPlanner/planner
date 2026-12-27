import { alpha, type SxProps, type Theme } from '@mui/material/styles';

export const whatsNewStyles = {
  releaseHeading: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    columnGap: 1.5,
    rowGap: 0.25,
    m: 0,
  } satisfies SxProps<Theme>,

  releaseDate: {
    fontWeight: 600,
    lineHeight: 1.35,
  } satisfies SxProps<Theme>,

  releaseVersion: {
    fontWeight: 500,
    whiteSpace: 'nowrap',
  } satisfies SxProps<Theme>,

  categoryHeading: {
    display: 'block',
    fontWeight: 600,
    letterSpacing: '0.08em',
    lineHeight: 1.5,
    mb: 0.5,
  } satisfies SxProps<Theme>,

  featuredRow: (theme: Theme) => ({
    pl: 1.5,
    pr: 1,
    py: 1.25,
    borderLeft: '3px solid',
    borderColor: 'primary.main',
    borderRadius: 1,
    bgcolor: alpha(theme.palette.primary.main, 0.05),
  }),

  compactRow: {
    py: 1,
    pr: 1,
  } satisfies SxProps<Theme>,

  overviewRow: {
    py: 0.75,
  } satisfies SxProps<Theme>,

  legalChangeList: {
    m: 0,
    pl: 2.25,
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
  } satisfies SxProps<Theme>,

  summaryAreas: {
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
  } satisfies SxProps<Theme>,

  summaryArea: {
    display: 'block',
    py: 0,
  } satisfies SxProps<Theme>,

  rowHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 1,
    minWidth: 0,
  } satisfies SxProps<Theme>,

  rowIndicators: {
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    flexShrink: 0,
    minHeight: 20,
  } satisfies SxProps<Theme>,

  betaBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    px: 0.75,
    py: 0.125,
    borderRadius: 1,
    bgcolor: 'action.selected',
    color: 'text.secondary',
    fontSize: '0.6875rem',
    fontWeight: 600,
    lineHeight: 1.4,
    letterSpacing: '0.02em',
  } satisfies SxProps<Theme>,

  expandButton: {
    p: 0.5,
    minWidth: { xs: 40, sm: 32 },
    minHeight: { xs: 40, sm: 32 },
    my: { xs: -1.25, sm: -0.75 },
    color: 'text.secondary',
  } satisfies SxProps<Theme>,

  unreadDotSlot: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 12,
    height: 20,
    flexShrink: 0,
  } satisfies SxProps<Theme>,

  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: '50%',
    bgcolor: 'primary.main',
  } satisfies SxProps<Theme>,

  destinationLink: {
    display: 'inline-block',
    alignSelf: 'flex-start',
    fontSize: '0.8125rem',
    fontWeight: 500,
  } satisfies SxProps<Theme>,
} as const;
