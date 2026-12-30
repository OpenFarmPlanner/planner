import { Box, Button, Chip, CircularProgress } from '@mui/material';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import SyncOutlinedIcon from '@mui/icons-material/SyncOutlined';
import SyncDisabledOutlinedIcon from '@mui/icons-material/SyncDisabledOutlined';
import LinkOffOutlinedIcon from '@mui/icons-material/LinkOffOutlined';
import RemoveIcon from '@mui/icons-material/Remove';
import ScheduleOutlinedIcon from '@mui/icons-material/ScheduleOutlined';
import { useTranslation } from '../i18n';
import { AppTooltip } from '../components/AppTooltip';
import type { Crop } from '../api/types';
import type { PublicCropUpdateController } from './usePublicCropUpdate';
import {
  resolveCropLibraryAction,
  resolveCropLibraryLabel,
  resolveCropLibraryTooltip,
  type CropLibraryActionKind,
} from './cropLibraryAction';
import { getPinnedFieldLabels } from './libraryFieldPin';
import { useMeasurements } from '../hooks/useMeasurements';

function chipIcon(kind: CropLibraryActionKind) {
  if (kind === 'updateRejected') return <SyncDisabledOutlinedIcon fontSize="small" />;
  if (kind === 'entryWithdrawn' || kind === 'entryRemoved' || kind === 'entryReplaced') {
    return <LinkOffOutlinedIcon fontSize="small" />;
  }
  if (kind === 'valuesNotAccepted') return <RemoveIcon fontSize="small" />;
  if (kind === 'proposalPending') return <ScheduleOutlinedIcon fontSize="small" />;
  return <SyncOutlinedIcon fontSize="small" />;
}

interface CropLibraryActionButtonProps {
  crop: Crop;
  controller: PublicCropUpdateController;
  /** Opens the publishing wizard (also the entry point for updating an owned entry). */
  onPublish: () => void;
  /** Opens "My contributions" when clicking a pending-proposal status chip (#2502). */
  onOpenContributions?: () => void;
  /** Opens the project's crop species review after a library species change (#2762). */
  onOpenSpeciesReview?: () => void;
  /** True while a publish/push request the wizard started is in flight. */
  isPublishing: boolean;
}

/**
 * The permanent public-library control in the crop detail badge row. See
 * `resolveCropLibraryAction`: the states with work to do render a button
 * (publish / pull / push), while "nothing to do" and "update declined" render
 * a status chip instead — the declined one clickable, so the diff behind the
 * decision stays reachable without offering an action that is no longer due.
 * Every state carries a tooltip, shown on hover and on keyboard focus.
 */
export function CropLibraryActionButton({
  crop,
  controller,
  onPublish,
  onOpenContributions,
  onOpenSpeciesReview,
  isPublishing,
}: CropLibraryActionButtonProps) {
  const { t } = useTranslation('crops');
  const measurements = useMeasurements();
  const action = resolveCropLibraryAction(crop, controller);
  const label = resolveCropLibraryLabel(action, t);
  const baseTooltip = resolveCropLibraryTooltip(action, crop, t);
  const pinnedLabels = getPinnedFieldLabels(crop, t, measurements);
  // "Aktuell" with pins: the pinned differences are deliberate, so say which.
  const tooltip = action.kind === 'upToDate' && pinnedLabels.length > 0
    ? `${baseTooltip} ${t('library.pin.statusTooltip', { fields: pinnedLabels.join(', ') })}`
    : baseTooltip;

  const handleClick = () => {
    if (action.trigger === 'publish') {
      onPublish();
    } else if (action.trigger === 'diff' && !controller.isLoading) {
      controller.openDiff();
    } else if (action.trigger === 'contributions') {
      onOpenContributions?.();
    } else if (action.trigger === 'speciesReview') {
      onOpenSpeciesReview?.();
    }
  };

  if (action.variant === 'chip') {
    // Whether the chip is interactive must not depend on `isLoading`: the two
    // branches below differ structurally, so flipping it mid-click would
    // remount the chip the user just activated and drop keyboard focus (and
    // leave the tooltip open, since the unmounted chip never fires its
    // mouse-leave). The in-flight request is handled inside `handleClick`
    // instead, and shows as a spinner in the chip's icon slot.
    const hasHandler = action.trigger !== 'contributions' || Boolean(onOpenContributions);
    const interactive = action.trigger !== null && !action.disabled && hasHandler;
    const chip = (
      <Chip
        size="small"
        variant="outlined"
        color={action.color}
        disabled={action.disabled}
        icon={controller.isLoading && interactive
          ? <CircularProgress size={14} color="inherit" />
          : chipIcon(action.kind)}
        label={label}
        onClick={interactive ? handleClick : undefined}
        data-testid="crop-detail-library-status"
        data-action-kind={action.kind}
        // A chip is the smallest control in the badge row; the interactive one
        // gets a touch-sized target rather than the 24px default.
        sx={interactive ? { minHeight: 32 } : undefined}
      />
    );

    // A clickable chip is a focusable button itself; an inert one needs the
    // focusable wrapper so its tooltip is reachable by keyboard.
    return interactive ? (
      <AppTooltip title={tooltip} describeChild>{chip}</AppTooltip>
    ) : (
      <AppTooltip title={tooltip}>
        <Box component="span" tabIndex={0} aria-label={tooltip} sx={{ display: 'inline-flex' }}>
          {chip}
        </Box>
      </AppTooltip>
    );
  }

  const loading = action.trigger === 'diff' ? controller.isLoading : isPublishing;
  // Direction of the sync: down = pull from the library, up = publish/push to it.
  const Icon = action.kind === 'pullUpdate' || action.kind === 'speciesReview'
    ? ArrowDownwardIcon
    : ArrowUpwardIcon;

  const button = (
    <Button
      size="small"
      variant="outlined"
      color={action.color === 'default' ? 'inherit' : action.color}
      data-testid="crop-detail-publish-action"
      data-action-kind={action.kind}
      startIcon={<Icon fontSize="small" />}
      loading={loading}
      loadingPosition="start"
      loadingIndicator={<CircularProgress size={14} color="inherit" />}
      disabled={action.disabled}
      onClick={handleClick}
      // Compact next to the header's "Bearbeiten" / "Anbauplan hinzufügen":
      // the theme's default 24px side padding is too wide here, so tighten the
      // sides to one 8px step and drop the label a touch. Height is unchanged.
      // 1 line at its natural width where there is room; wraps (never overflows)
      // when the badge row gets too narrow for the long German labels.
      sx={{
        px: 1,
        py: 0.25,
        fontSize: '0.75rem',
        flexShrink: 0,
        maxWidth: '100%',
        whiteSpace: 'normal',
        lineHeight: 1.25,
      }}
    >
      {label}
    </Button>
  );

  const pendingChip = action.kind === 'updateProposal' ? (() => {
    const pendingLabel = t('library.libraryAction.proposalPending');
    const pendingTooltip = t('library.libraryAction.proposalPendingTooltip');
    const clickable = Boolean(onOpenContributions);
    const chip = (
      <Chip
        size="small"
        variant="outlined"
        color="default"
        icon={<ScheduleOutlinedIcon fontSize="small" />}
        label={pendingLabel}
        onClick={clickable ? onOpenContributions : undefined}
        data-testid="crop-detail-library-status"
        data-action-kind="proposalPending"
        sx={clickable ? { minHeight: 32 } : undefined}
      />
    );
    return clickable ? (
      <AppTooltip title={pendingTooltip} describeChild>{chip}</AppTooltip>
    ) : (
      <AppTooltip title={pendingTooltip}>
        <Box component="span" tabIndex={0} aria-label={pendingTooltip} sx={{ display: 'inline-flex' }}>
          {chip}
        </Box>
      </AppTooltip>
    );
  })() : null;

  // A disabled <button> is not focusable, so its tooltip hangs off a focusable
  // wrapper that also carries it as an accessible name (hover + keyboard). An
  // enabled button is focusable itself and needs no extra wrapper.
  //
  // `describeChild` keeps the button's visible label as its accessible name;
  // without it MUI turns the tooltip text into an `aria-label` that shadows the
  // label. The tooltip stays available as an `aria-describedby` description.
  const actionControl = action.disabled ? (
    <AppTooltip title={tooltip}>
      <Box
        component="span"
        tabIndex={0}
        aria-label={tooltip}
        sx={{
          display: 'inline-flex',
          flexShrink: 0,
          maxWidth: '100%',
          borderRadius: 1,
          '&:focus-visible': { outline: (theme) => `2px solid ${theme.palette.primary.main}` },
        }}
      >
        {button}
      </Box>
    </AppTooltip>
  ) : (
    <AppTooltip title={tooltip} describeChild>{button}</AppTooltip>
  );

  if (pendingChip) {
    return (
      <Box
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 0.75,
          maxWidth: '100%',
        }}
      >
        {actionControl}
        {pendingChip}
      </Box>
    );
  }

  return actionControl;
}
