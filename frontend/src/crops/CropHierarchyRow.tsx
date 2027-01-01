import { useRef } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { Box, ListItemButton, ListItemText, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { CropHierarchyExpandToggle } from './CropHierarchyExpandToggle';
import { HighlightedText } from '../components/HighlightedText';
import { SynonymHintedName } from '../search/SynonymHintedName';
import { compactCropChevronButtonSx, CROP_LIBRARY_STATUS_ICON_SLOT } from './cropHierarchyRowSx';
import { handleCropHierarchyExpandKey, type CropListItemProps } from './useCropListKeyboardNavigation';

interface CropHierarchyRowProps {
  depth: number;
  hasChildren: boolean;
  isExpanded: boolean;
  onToggleExpand: () => void;
  expandLabel: string;
  collapseLabel: string;
  isSelected: boolean;
  isClickable: boolean;
  detailsButton?: boolean;
  primary: string;
  isPrimaryEmphasized: boolean;
  secondary?: string;
  varietyCount?: number;
  /**
   * Shows "(0)" on a row that has no varieties instead of no count at all.
   * The Kultur search list needs every group header to carry its Sorten
   * count; plain browsing lists stay quieter and leave an empty group
   * uncounted.
   */
  showZeroVarietyCount?: boolean;
  /** Rows with horizontal arrow navigation do not need a separate chevron Tab stop. */
  expandTabIndex?: number;
  keyboardExpand?: boolean;
  /**
   * What to mark inside `primary` (see `HighlightedText`). Left unset, the row
   * renders plain text.
   */
  highlightQuery?: string | readonly string[];
  /** The other name a search hit came through, shown below `primary` as a hint. */
  synonym?: string;
  ariaLabel?: string;
  onClick: () => void;
  onDoubleClick: (event: MouseEvent) => void;
  itemProps?: Partial<CropListItemProps>;
  /**
   * Handles Enter/Space on the row itself. Returning `true` marks the key
   * press as fully handled and suppresses the selection click it would
   * otherwise produce — see the `onKeyDown` comment below.
   */
  onKeyboardActivate?: () => boolean;
  endAdornment?: ReactNode;
  /**
   * A fixed-width status column after the name and before the "(N)" count —
   * the private crop list puts its library status icon here. On the right it
   * stays in one column regardless of tree depth and name length. The public
   * library list leaves it unset.
   */
  statusAdornment?: ReactNode;
  /**
   * When true, `endAdornment` (the pending-suggestion hourglass) takes the
   * slot the "(N)" count normally occupies instead of following it, so the
   * icon lines up with rows that have no count at all. The count still shows
   * alongside the icon once there is more than one variety, so that
   * information isn't lost.
   */
  isPendingSuggestion?: boolean;
}

/**
 * Compact list row for the crop hierarchy tree, shared by the desktop lists
 * in CropDetail (private "Crops" page) and PublicCropLibraryPage (public
 * crop library) so their row markup and spacing can't drift apart.
 */
export function CropHierarchyRow({
  depth,
  hasChildren,
  isExpanded,
  onToggleExpand,
  expandLabel,
  collapseLabel,
  isSelected,
  isClickable,
  detailsButton = false,
  primary,
  isPrimaryEmphasized,
  secondary,
  varietyCount,
  showZeroVarietyCount = false,
  expandTabIndex,
  keyboardExpand = false,
  highlightQuery,
  synonym,
  ariaLabel,
  onClick,
  onDoubleClick,
  itemProps = {},
  onKeyboardActivate,
  endAdornment,
  statusAdornment,
  isPendingSuggestion = false,
}: CropHierarchyRowProps) {
  const { onKeyDown: itemOnKeyDown, ...listItemProps } = itemProps;
  // MUI's ButtonBase answers Enter (and Space) on a non-native button with a
  // programmatic `.click()` on the row, so a caller that wants those keys to
  // mean something other than "select" only ever sees the click. This records
  // that the click about to arrive came from the keyboard; any pointer
  // interaction clears it first, so a stale flag can never divert a real tap.
  const keyboardActivationRef = useRef(false);
  const name = highlightQuery ? <HighlightedText text={primary} query={highlightQuery} /> : primary;
  const hasCount = typeof varietyCount === 'number' && (varietyCount > 0 || showZeroVarietyCount);
  const countLabel = hasCount ? (
    <Typography
      component="span"
      sx={{
        fontSize: { xs: '0.72rem', lg: '0.76rem' },
        color: 'text.disabled',
        flexShrink: 0,
        ml: 1,
      }}
    >
      {`(${varietyCount})`}
    </Typography>
  ) : null;
  return (
    <ListItemButton
      {...listItemProps}
      role={isClickable ? (detailsButton ? 'button' : 'option') : 'presentation'}
      aria-label={ariaLabel}
      aria-selected={isClickable && !detailsButton ? isSelected : undefined}
      aria-current={detailsButton && isSelected ? 'true' : undefined}
      aria-expanded={hasChildren ? isExpanded : undefined}
      selected={isSelected}
      disabled={!isClickable}
      onKeyDown={(event) => {
        itemOnKeyDown?.(event);
        if (keyboardExpand && hasChildren) handleCropHierarchyExpandKey(event, isExpanded, onToggleExpand);
        // Only the row's own key presses count; Enter on the nested chevron
        // bubbles through here but is the chevron's to handle.
        if (event.target !== event.currentTarget) {
          return;
        }
        keyboardActivationRef.current = event.key === 'Enter' || event.key === ' ';
      }}
      onPointerDown={() => {
        keyboardActivationRef.current = false;
      }}
      onClick={() => {
        const isKeyboardActivation = keyboardActivationRef.current;
        keyboardActivationRef.current = false;
        if (isKeyboardActivation && onKeyboardActivate?.()) {
          return;
        }
        onClick();
      }}
      onDoubleClick={onDoubleClick}
      sx={{
        borderRadius: 1.5,
        ml: `calc(${depth * 1.75}rem)`,
        pl: { xs: 0.75, lg: 0.875 },
        pr: { xs: 0.875, lg: 1 },
        py: { xs: 0.1875, lg: 0.25 },
        mb: { xs: 0.125, lg: 0.1875 },
        alignItems: 'center',
        border: '1px solid transparent',
        '&:hover': { bgcolor: 'surface.surfaceHoverBackground', borderColor: 'surface.surfaceBorder' },
        '&.Mui-selected': {
          bgcolor: (theme: Theme) => alpha(theme.palette.primary.main, 0.12),
          borderColor: (theme: Theme) => alpha(theme.palette.primary.main, 0.32),
        },
        '&.Mui-selected:hover': { bgcolor: (theme: Theme) => alpha(theme.palette.primary.main, 0.16) },
      }}
    >
      <CropHierarchyExpandToggle
        hasChildren={hasChildren}
        isExpanded={isExpanded}
        onToggle={onToggleExpand}
        expandLabel={expandLabel}
        collapseLabel={collapseLabel}
        tabIndex={expandTabIndex}
        sx={compactCropChevronButtonSx}
      />
      <ListItemText
        primary={synonym ? <SynonymHintedName synonym={synonym}>{name}</SynonymHintedName> : name}
        secondary={secondary}
        sx={{ my: 0 }}
        slotProps={{
          primary: {
            sx: {
              fontSize: { xs: '0.9rem', lg: '0.95rem' },
              fontWeight: isPrimaryEmphasized ? 700 : 500,
              lineHeight: 1.2,
            },
          },

          secondary: {
            sx: {
              fontSize: { xs: '0.74rem', lg: '0.78rem' },
              color: 'text.secondary',
              lineHeight: 1.1,
            },
          }
        }} />
      {statusAdornment ? (
        <Box
          component="span"
          sx={{
            display: 'inline-flex',
            justifyContent: 'center',
            width: CROP_LIBRARY_STATUS_ICON_SLOT,
            flexShrink: 0,
            ml: 0.5,
          }}
        >
          {statusAdornment}
        </Box>
      ) : null}
      {isPendingSuggestion ? (
        <>
          {endAdornment}
          {typeof varietyCount === 'number' && varietyCount > 1 ? countLabel : null}
        </>
      ) : (
        <>
          {countLabel}
          {endAdornment}
        </>
      )}
    </ListItemButton>
  );
}
