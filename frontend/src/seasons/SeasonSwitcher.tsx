import { useEffect, useId, useRef, useState, type Ref } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Divider,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  IconButton,
  Menu,
  MenuItem,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import axios from 'axios';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import CheckIcon from '@mui/icons-material/Check';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import type { ParcelRotationConfirmation, Season, SeasonCreationOptions } from '../api/types';
import { seasonAPI } from '../api/api';
import { useTranslation } from '../i18n';
import type { UseActiveSeasonReturn } from './useActiveSeason';
import { SeasonRowActionsMenu } from './SeasonRowActionsMenu';
import { SeasonRenameDialog } from './SeasonRenameDialog';
import { SeasonPeriodEditDialog } from './SeasonPeriodEditDialog';
import { FirstSeasonDialog } from './FirstSeasonDialog';
import { ParcelRotationCopyPreview, ParcelRotationCopyToggle } from './ParcelRotationCopyPreview';
import { SeasonCopyCheckbox, SeasonCopyPreviewSection } from './SeasonCopyPreviewSection';
import { seasonCopyDialogActionsSx, seasonCopyDialogContentSx, seasonCopyDialogSlotProps, seasonCopyDialogTitleSx } from './seasonCopyDialogLayout';
import { SeasonCopyUnplacedLayouts } from './SeasonCopyUnplacedLayouts';
import { SeasonPatternHintButton } from './SeasonPatternHintButton';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { computeSeasonLabel, formatSeasonPeriod } from './formatSeasonDate';
import { addDaysIso, analyzePeriodTransition, computeManualSeasonEnd } from './seasonPeriodMath';
import { defaultManualSeasonStart, manualSeasonStartDate, type ManualSeasonStart } from './seasonManualStart';
import { SeasonManualStartField } from './SeasonManualStartField';
import { SEASON_SWITCHER_EMOJI } from '../navigation/navigationIconEmoji';
import { NavEmojiIcon } from '../navigation/NavEmojiIcon';
import { DeleteUndoSnackbar } from '../components/data-grid/DeleteUndoSnackbar';
import { extractApiErrorCode, extractApiErrorMessage } from '../api/errors';
import { TruncatedTextWithTooltip } from '../components/TruncatedTextWithTooltip';
import { focusFirstInvalidField } from '../utils/formValidation';

interface SeasonSwitcherProps {
  buttonRef?: Ref<HTMLButtonElement>;
  controller: UseActiveSeasonReturn;
  onOpenProjectSettings: () => void;
  onOpenCreateSuggestion: () => void;
  onOpenCopyData: (targetSeasonId: number) => void;
  isPhone?: boolean;
  buttonPx?: number;
}

interface SeasonConflictPayload {
  code?: string | string[];
  conflict_count?: number | string | Array<number | string>;
  conflicts?: Array<{ label?: string }>;
}

interface SeasonCreateSuggestionDialogProps {
  controller: UseActiveSeasonReturn;
  open: boolean;
  onClose: () => void;
  /** Route to open once the created season is active. */
  destination?: string;
  /**
   * Close the dialog (no season is created) and open the project settings page
   * scrolled to the season-pattern section.
   */
  onEditSeasonPattern: () => void;
}

/** Codes of `CropLayoutCapacityConflict`: the copies have no room on the growing area. */
const LAYOUT_CONFLICT_CODES = new Set([
  'layout_overlapping_footprint', 'layout_bed_capacity', 'layout_parent_capacity',
]);

function getSeasonCreateErrorMessage(
  error: unknown,
  fallbackMessage: string,
  suggestedPeriod: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (axios.isAxiosError(error)) {
    const data = error.response?.data as SeasonConflictPayload | undefined;
    const code = data ? (Array.isArray(data.code) ? data.code[0] : data.code) : undefined;
    if (code === 'source_season_not_found' || code === 'season_copy_source_not_earlier') {
      return t('navigation:seasonSwitcher.copyDialog.earlierSourceUnavailable');
    }
    if (code === 'season_transition_period_changed') {
      return t('navigation:seasonSwitcher.suggestion.transitionPeriodChanged');
    }
    if (code === 'parcel_rotation_preview_changed') {
      return t('hierarchy:parcelRotation.previewChanged');
    }
    if (data && code === 'season_unassigned_data_outside_period') {
      const examples = data.conflicts
        ?.map((conflict) => conflict.label)
        .filter((label): label is string => Boolean(label))
        .join(', ');
      const conflictCount = Array.isArray(data.conflict_count)
        ? data.conflict_count[0]
        : data.conflict_count;
      return t('navigation:seasonSwitcher.suggestion.outOfRangeError', {
        count: Number(conflictCount ?? data.conflicts?.length ?? 0),
        period: suggestedPeriod,
        examples: examples || t('navigation:seasonSwitcher.suggestion.outOfRangeFallbackExamples'),
      });
    }
  }
  return extractApiErrorMessage(error, t, fallbackMessage);
}

export function SeasonCreateSuggestionDialog(props: SeasonCreateSuggestionDialogProps) {
  const { controller, open, onClose, destination } = props;
  const options = controller.seasonCreationOptions;
  if (options?.first_season) {
    return open ? <FirstSeasonDialog
      defaultMonth={options.start_month}
      existingDay={options.start_day}
      onClose={onClose}
      onCreate={async (year, month) => {
        const season = await controller.createFirstSeason(year, month);
        onClose();
        controller.switchSeason(season.id, destination);
      }}
    /> : null;
  }
  return <SuggestedSeasonDialog {...props} />;
}

function SuggestedSeasonDialog({
  controller,
  open,
  onClose,
  destination,
  onEditSeasonPattern,
}: SeasonCreateSuggestionDialogProps) {
  const { t } = useTranslation(['navigation', 'common', 'hierarchy']);
  const {
    dueSuggestion, seasonCreationOptions,
    switchSeason, createSeason, createTransitionSeasons, reload,
  } = controller;
  // null until the user decides; the default depends on the period (#3350).
  const [copyChoice, setCopyChoice] = useState<boolean | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<number | null>(null);
  const [rotateParcelsChoice, setRotateParcelsChoice] = useState<boolean | null>(null);
  const [useActualDates, setUseActualDates] = useState(false);
  const [copyPreviewRevision, setCopyPreviewRevision] = useState(0);
  const sourceInputId = useId();
  const gapErrorId = useId();
  const [creatingSuggested, setCreatingSuggested] = useState(false);
  const creatingSuggestedRef = useRef(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [gapChoice, setGapChoice] = useState<'adopt' | 'transition' | 'manual' | ''>('');
  const [gapChoiceError, setGapChoiceError] = useState(false);
  const [manualStartRequiredError, setManualStartRequiredError] = useState(false);
  const [invalidFocusRequest, setInvalidFocusRequest] = useState<{ seq: number; target: 'gap' | 'manualStart' | 'source' } | null>(null);
  const gapFieldRef = useRef<HTMLDivElement | null>(null);
  const manualStartFieldRef = useRef<HTMLDivElement | null>(null);
  const manualStartInputRef = useRef<HTMLInputElement | null>(null);
  const sourceFieldRef = useRef<HTMLDivElement | null>(null);
  // Month-first, with an exact date as the exception (#1728).
  const [manualStart, setManualStart] = useState<ManualSeasonStart | null>(null);
  const manualStartDate = manualSeasonStartDate(manualStart);
  const [remoteCopyOptions, setRemoteCopyOptions] = useState<{
    key: string;
    start: string;
    options: SeasonCreationOptions | null;
    lastSuccessfulOptions: SeasonCreationOptions | null;
  } | null>(null);

  const showSuggestion = Boolean(dueSuggestion?.start_date && dueSuggestion?.end_date);
  const suggestedLabel = showSuggestion ? computeSeasonLabel(dueSuggestion!.start_date!, dueSuggestion!.end_date!) : '';
  const suggestedPeriod = showSuggestion
    ? formatSeasonPeriod(dueSuggestion!.start_date!, dueSuggestion!.end_date!)
    : '';

  // A gap or overlap between the latest existing season and the season the
  // pattern would create next — the user must decide explicitly how to bridge
  // it before anything is created (see docs/seasons-architecture.md).
  const transition = seasonCreationOptions?.transition ?? null;
  const lastSeason = seasonCreationOptions?.last_season ?? null;
  const needsGapDecision = Boolean(
    transition && lastSeason && seasonCreationOptions?.due_period && showSuggestion,
  );

  const seamlessPeriod = seasonCreationOptions?.seamless_period ?? null;
  const duePeriod = seasonCreationOptions?.due_period ?? null;
  const followupLabel = duePeriod ? computeSeasonLabel(duePeriod.start_date, duePeriod.end_date) : '';
  const manualEndDate = manualStartDate && seasonCreationOptions
    ? computeManualSeasonEnd(
      manualStartDate,
      seasonCreationOptions.start_day,
      seasonCreationOptions.start_month,
    )
    : '';
  const manualValid = Boolean(manualStartDate && manualEndDate && manualEndDate > manualStartDate);
  // Default for the manual option: the date that closes the gap / avoids the
  // overlap completely, so the field starts on the seamless join instead of
  // empty or on the pattern-computed date.
  const seamlessStartDate = lastSeason ? addDaysIso(lastSeason.end_date, 1) : '';
  const manualResidual = manualValid && lastSeason
    ? analyzePeriodTransition(lastSeason.end_date, manualStartDate)
    : null;

  const choosingCopy = !needsGapDecision || gapChoice === 'adopt' || gapChoice === 'transition'
    || (gapChoice === 'manual' && manualValid);
  const previewStart = gapChoice === 'manual' && manualValid ? manualStartDate : '';
  const previewChoice = !needsGapDecision ? 'adopt' : gapChoice;
  const eligibilityOptions = previewStart
    ? (remoteCopyOptions?.start === previewStart ? remoteCopyOptions.lastSuccessfulOptions : null)
    : seasonCreationOptions;
  // The transition option also creates the follow-up season, which is the "adopt" period.
  const restoredSeasons = (previewChoice === 'transition' ? ['transition', 'adopt'] as const
    : previewChoice ? [previewChoice] : [])
    .flatMap(choice => eligibilityOptions?.restored_seasons?.[choice] ?? []);
  const restoredPlanCount = restoredSeasons.reduce((sum, season) => sum + season.planting_plan_count, 0);
  const copyFromPrevious = copyChoice ?? restoredSeasons.length === 0;
  const actualDateBasis = copyFromPrevious && useActualDates;
  const availableSources = previewChoice ? eligibilityOptions?.copy_sources?.[previewChoice] ?? [] : [];
  const selectedSource = selectedSourceId === null ? availableSources[0]
    : availableSources.find(source => source.id === selectedSourceId);
  const copySourceChanged = availableSources.length > 0 && !selectedSource;
  const groupOptions = previewChoice ? eligibilityOptions?.parcel_rotation?.[previewChoice] : null;
  const rotateParcels = Boolean(copyFromPrevious && selectedSource && selectedSource === availableSources[0]
    && groupOptions?.eligible && groupOptions.mappings.length > 0
    && (rotateParcelsChoice ?? true));
  const explicitSourceId = copyFromPrevious && (actualDateBasis || rotateParcels || selectedSourceId !== null)
    ? selectedSource?.id : undefined;
  // A new revision also distinguishes on → off → on before the first response settles.
  const requestKey = open && choosingCopy && previewChoice && (previewStart || explicitSourceId !== undefined)
    ? [previewChoice, previewStart || duePeriod?.start_date, manualEndDate || duePeriod?.end_date,
      seamlessPeriod?.start_date, seamlessPeriod?.end_date, explicitSourceId, actualDateBasis,
      rotateParcels, copyPreviewRevision].join(':')
    : null;

  useEffect(() => {
    if (!requestKey || !previewChoice) return;
    // Option-dependent previews are abortable and bypass the list cache. A
    // retry or a reopened dialog must fetch a current confirmation fingerprint.
    const request = new AbortController();
    const accept = (options: SeasonCreationOptions | null) => {
      if (request.signal.aborted) return;
      setRemoteCopyOptions(previous => ({
        key: requestKey, start: previewStart, options,
        lastSuccessfulOptions: options ?? (previous?.start === previewStart ? previous.lastSuccessfulOptions : null),
      }));
    };
    seasonAPI.creationOptions({
      ...(previewStart ? { manual_start_date: previewStart } : {}),
      ...(actualDateBasis ? { use_actual_dates: true } : {}),
      ...(rotateParcels ? { rotate_parcels: true } : {}),
      ...(explicitSourceId === undefined ? {} : { source_season_id: explicitSourceId, copy_target: previewChoice }),
    }, request.signal)
      .then(({ data }) => accept(explicitSourceId === undefined || data.copy_source_season_id === explicitSourceId
        ? data : null))
      .catch(() => accept(null));
    return () => request.abort();
  }, [requestKey, previewChoice, previewStart, actualDateBasis, explicitSourceId, rotateParcels]);

  const remoteResult = remoteCopyOptions?.key === requestKey ? remoteCopyOptions : null;
  const copyOptions = requestKey ? remoteResult?.options : seasonCreationOptions;
  const activeCopyPreview = previewChoice && selectedSource
    ? copyOptions?.copy_preview?.[previewChoice] ?? null : null;
  const pendingRotation = groupOptions && {
    ...groupOptions, enabled: false, fingerprint: null, moves: [], crop_rotation: undefined,
    issues: [],
  };
  const parcelRotation = previewChoice
    ? copyOptions?.parcel_rotation?.[previewChoice] ?? pendingRotation : null;
  const rotationFingerprint = rotateParcels ? parcelRotation?.fingerprint : null;
  const rotationWithoutBedCount = rotateParcels ? (parcelRotation?.without_bed_plans?.length ?? 0) : 0;
  const rotationSkippedIndividualCount = rotateParcels
    ? (parcelRotation?.skipped_individual_plans?.length ?? 0) : 0;
  const copyFromLabel = selectedSource?.label ?? '';
  const followupCopyPreview = activeCopyPreview ? copyOptions?.copy_preview?.transition_followup : null;
  const checkingCopyOptions = Boolean(requestKey && !remoteResult);
  const copyPreviewError = Boolean(remoteResult && !remoteResult.options);
  const continuingCopyCount = activeCopyPreview?.continuing_count ?? 0;
  const unconfiguredCopyCount = activeCopyPreview?.unconfigured_perennial_count ?? 0;
  const excludedFromCopyCount = continuingCopyCount + unconfiguredCopyCount;
  // The API totals leave dropped individual plantings out; the sentence must not (#3237).
  const activePreviewTotal = (activeCopyPreview?.total ?? 0) - excludedFromCopyCount
    + rotationSkippedIndividualCount;
  const followupPreviewTotal = (followupCopyPreview?.total ?? 0) - excludedFromCopyCount
    + rotationSkippedIndividualCount;
  const unavailableAreaCount = activeCopyPreview?.unavailable_area_count ?? 0;
  const outsidePeriodCount = (activeCopyPreview?.skipped ?? 0) - unavailableAreaCount;
  // The "partial" sentence gives the period as the only reason.
  const otherReasonCount = rotationSkippedIndividualCount + unavailableAreaCount;
  const copyPreviewKey = otherReasonCount > 0 ? 'copyPreviewSome'
    : outsidePeriodCount > 0 ? 'copyPreviewPartial' : 'copyPreviewAll';
  const unplacedLayoutPlans = previewChoice && activeCopyPreview
    ? copyOptions?.unplaced_layout_plans?.[previewChoice] ?? [] : [];

  const resetTransientState = () => {
    setCreateError(null);
    setCopyChoice(null);
    setSelectedSourceId(null);
    setRotateParcelsChoice(null);
    setUseActualDates(false);
    setGapChoice('');
    setGapChoiceError(false);
    setManualStart(null);
    setManualStartRequiredError(false);
    setInvalidFocusRequest(null);
    setRemoteCopyOptions(null);
  };

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setGapChoiceError(false);
      setManualStartRequiredError(false);
      setInvalidFocusRequest(null);
    }
  }

  useEffect(() => {
    if (!invalidFocusRequest) {
      return;
    }
    focusFirstInvalidField([
      invalidFocusRequest.target === 'gap' && {
        focusTarget: gapFieldRef.current?.querySelector<HTMLInputElement>('input[type="radio"]') ?? null,
        scrollTarget: gapFieldRef.current,
      },
      invalidFocusRequest.target === 'manualStart' && {
        focusTarget: manualStartInputRef.current,
        scrollTarget: manualStartFieldRef.current,
      },
      invalidFocusRequest.target === 'source' && {
        focusTarget: sourceFieldRef.current?.querySelector<HTMLElement>('[role="combobox"]') ?? null,
        scrollTarget: sourceFieldRef.current,
      },
    ]);
  }, [invalidFocusRequest]);

  const updateManualStart = (start: ManualSeasonStart) => {
    if (manualSeasonStartDate(start) !== manualStartDate) setRemoteCopyOptions(null);
    if (manualStartRequiredError && (!start.exact || start.exactDate !== '')) {
      setManualStartRequiredError(false);
    }
    setManualStart(start);
  };

  const handleClose = () => {
    if (!creatingSuggestedRef.current) {
      resetTransientState();
      onClose();
    }
  };

  const handleEditSeasonPattern = () => {
    if (!creatingSuggestedRef.current) {
      resetTransientState();
      onEditSeasonPattern();
    }
  };

  const resolveCreatePeriod = (): { start: string; end: string } | null => {
    if (!dueSuggestion?.start_date || !dueSuggestion.end_date) {
      return null;
    }
    if (!needsGapDecision) {
      return { start: dueSuggestion.start_date, end: dueSuggestion.end_date };
    }
    if (gapChoice === 'adopt') {
      return { start: dueSuggestion.start_date, end: dueSuggestion.end_date };
    }
    if (gapChoice === 'transition' && seamlessPeriod) {
      return { start: seamlessPeriod.start_date, end: seamlessPeriod.end_date };
    }
    if (gapChoice === 'manual' && manualValid) {
      return { start: manualStartDate, end: manualEndDate };
    }
    return null;
  };

  // The transition option creates two seasons: the gap-filling transition
  // season plus the regular follow-up season the pattern computes next.
  const isTransitionTwoSeason = needsGapDecision && gapChoice === 'transition';
  // A manual start must not be submitted before it is known what comes back with it.
  const previewBlocking = (checkingCopyOptions && !eligibilityOptions) || (copyFromPrevious && (
    checkingCopyOptions
    || copyPreviewError
    || Boolean(selectedSource && !activeCopyPreview)
    || (rotateParcels && !rotationFingerprint)
  ));
  const missingTransitionPrerequisite = isTransitionTwoSeason && (!seamlessPeriod || !duePeriod);
  const submitDisabled = creatingSuggested || previewBlocking || missingTransitionPrerequisite;
  const submitDisabledTooltip = creatingSuggested
    ? t('common:disabledReasons.busy')
    : copyFromPrevious && copyPreviewError
      ? t('navigation:seasonSwitcher.copyDialog.previewError')
      : previewBlocking
        ? t('common:messages.loading')
        : '';

  const handleCreateSuggested = async () => {
    if (submitDisabled || creatingSuggestedRef.current) return;
    const missingGapChoice = needsGapDecision && gapChoice === '';
    const invalidManualStart = needsGapDecision && gapChoice === 'manual' && !manualValid;
    const invalidCopySource = copyFromPrevious && copySourceChanged;
    if (missingGapChoice || invalidManualStart || invalidCopySource) {
      setGapChoiceError(missingGapChoice);
      setManualStartRequiredError(invalidManualStart && Boolean(manualStart?.exact && !manualStart.exactDate));
      setInvalidFocusRequest((prev) => ({
        seq: (prev?.seq ?? 0) + 1,
        target: missingGapChoice ? 'gap' : invalidManualStart ? 'manualStart' : 'source',
      }));
      return;
    }
    const period = isTransitionTwoSeason ? null : resolveCreatePeriod();
    if (!isTransitionTwoSeason && !period) {
      return;
    }
    creatingSuggestedRef.current = true;
    setCreatingSuggested(true);
    setCreateError(null);
    const copySourceId = copyFromPrevious && activeCopyPreview ? selectedSource?.id : undefined;
    try {
      const rotation: ParcelRotationConfirmation | undefined = rotationFingerprint
        ? { rotate_parcels: true, parcel_rotation_fingerprint: rotationFingerprint } : undefined;
      let seasonToActivate: Season;
      if (isTransitionTwoSeason && seamlessPeriod && duePeriod) {
        // One server call creates both seasons and distributes the selected
        // source's plans across them (each plan routed to the season its
        // shifted planting date lands in).
        const periods = {
          expected_transition: seamlessPeriod, expected_followup: duePeriod,
        };
        const result = rotation
          ? await createTransitionSeasons(copySourceId !== undefined, copySourceId, actualDateBasis, periods, rotation)
          : await createTransitionSeasons(copySourceId !== undefined, copySourceId, actualDateBasis, periods);
        seasonToActivate = result.followup_season;
      } else {
        if (!period) {
          return;
        }
        seasonToActivate = rotation && copySourceId !== undefined
          ? await createSeason(period.start, period.end, copySourceId, actualDateBasis, rotation)
          : actualDateBasis && copySourceId !== undefined
          ? await createSeason(period.start, period.end, copySourceId, true)
          : await createSeason(period.start, period.end, copySourceId);
      }
      resetTransientState();
      onClose();
      if (destination) switchSeason(seasonToActivate.id, destination);
      else switchSeason(seasonToActivate.id);
    } catch (error) {
      const code = extractApiErrorCode(error);
      if (code === 'season_copy_source_not_earlier' || code === 'source_season_not_found') {
        if (copyFromPrevious && selectedSource) setSelectedSourceId(selectedSource.id);
        setRemoteCopyOptions(null);
        setCopyPreviewRevision(current => current + 1);
        void reload();
      }
      if (code === 'season_transition_period_changed') {
        setGapChoice('');
        setGapChoiceError(false);
        setRemoteCopyOptions(null);
        void reload();
      }
      if (code === 'parcel_rotation_preview_changed') {
        setRemoteCopyOptions(null);
        setCopyPreviewRevision(current => current + 1);
      }
      const copiesBesideRestored = copySourceId !== undefined && restoredPlanCount > 0
        && code !== undefined && LAYOUT_CONFLICT_CODES.has(code);
      setCreateError(copiesBesideRestored
        ? t('navigation:seasonSwitcher.suggestion.restored.copyConflict')
        : getSeasonCreateErrorMessage(
          error,
          t('navigation:seasonSwitcher.suggestion.createError'),
          suggestedPeriod,
          t,
        ));
    } finally {
      creatingSuggestedRef.current = false;
      setCreatingSuggested(false);
    }
  };

  return (
    <Dialog open={open && showSuggestion} onClose={handleClose} fullWidth maxWidth="sm" scroll="paper" slotProps={seasonCopyDialogSlotProps}>
      <Box
        component="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void handleCreateSuggested();
        }}
        sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}
      >
        <DialogTitle sx={seasonCopyDialogTitleSx}>{t('navigation:seasonSwitcher.suggestion.confirmTitle', { label: suggestedLabel })}</DialogTitle>
        <DialogContent sx={seasonCopyDialogContentSx}>
          <Stack spacing={2}>
            <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
              <Typography variant="body2" color="text.secondary">
                {suggestedPeriod}
              </Typography>
              <SeasonPatternHintButton onEditSeasonPattern={handleEditSeasonPattern} />
            </Stack>
            {createError ? <Alert severity="error">{createError}</Alert> : null}

            {needsGapDecision && transition && lastSeason ? (
              <Stack spacing={1.5}>
                <Alert severity="warning" icon={<WarningAmberIcon fontSize="small" />}>
                  {t(`navigation:seasonSwitcher.suggestion.gap.intro.${transition.kind}`, {
                    label: lastSeason.label,
                    period: formatSeasonPeriod(transition.start_date, transition.end_date),
                  })}
                </Alert>
                <FormControl ref={gapFieldRef} error={gapChoiceError} disabled={creatingSuggested}>
                  <FormLabel sx={{ typography: 'body2', mb: 0.5 }}>
                    {t('navigation:seasonSwitcher.suggestion.gap.chooseLabel')}
                  </FormLabel>
                  <RadioGroup
                    aria-invalid={gapChoiceError || undefined}
                    aria-describedby={gapChoiceError ? gapErrorId : undefined}
                    value={gapChoice}
                    onChange={(event) => {
                      const choice = event.target.value as typeof gapChoice;
                      setGapChoice(choice);
                      setGapChoiceError(false);
                      setManualStartRequiredError(false);
                      setCopyPreviewRevision(current => current + 1);
                      if (choice === 'manual' && !manualStart && seamlessStartDate) {
                        updateManualStart(defaultManualSeasonStart(seamlessStartDate));
                      }
                    }}
                  >
                    <FormControlLabel
                      value="adopt"
                      control={<Radio />}
                      sx={{ alignItems: 'flex-start', mt: 0.5 }}
                      label={(
                        <Stack sx={{ pt: 0.75 }}>
                          <Typography variant="body2">
                            {t(`navigation:seasonSwitcher.suggestion.gap.adopt.${transition.kind}`)}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {formatSeasonPeriod(dueSuggestion!.start_date!, dueSuggestion!.end_date!)}
                          </Typography>
                        </Stack>
                      )}
                    />
                    <FormControlLabel
                      value="transition"
                      control={<Radio />}
                      sx={{ alignItems: 'flex-start', mt: 0.5 }}
                      label={(
                        <Stack sx={{ pt: 0.75 }}>
                          <Typography variant="body2">
                            {t('navigation:seasonSwitcher.suggestion.gap.transition')}
                          </Typography>
                          {seamlessPeriod && duePeriod ? (
                            <Typography variant="caption" color="text.secondary">
                              {t('navigation:seasonSwitcher.suggestion.gap.transitionTwoSeasons', {
                                transitionPeriod: formatSeasonPeriod(seamlessPeriod.start_date, seamlessPeriod.end_date),
                                followupLabel,
                                followupPeriod: formatSeasonPeriod(duePeriod.start_date, duePeriod.end_date),
                              })}
                            </Typography>
                          ) : null}
                        </Stack>
                      )}
                    />
                    <FormControlLabel
                      value="manual"
                      control={<Radio />}
                      sx={{ alignItems: 'flex-start', mt: 0.5 }}
                      label={(
                        <Stack sx={{ pt: 0.75 }}>
                          <Typography variant="body2">
                            {t('navigation:seasonSwitcher.suggestion.gap.manual')}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {t('navigation:seasonSwitcher.suggestion.gap.manualCaption')}
                          </Typography>
                        </Stack>
                      )}
                    />
                  </RadioGroup>
                  {gapChoiceError ? (
                    <FormHelperText id={gapErrorId} error sx={{ mx: 0 }}>
                      {t('navigation:seasonSwitcher.suggestion.gap.choiceRequired')}
                    </FormHelperText>
                  ) : null}
                </FormControl>
                {gapChoice === 'manual' && manualStart ? (
                  <Stack spacing={1} sx={{ pl: 4 }}>
                    <SeasonManualStartField value={manualStart} onChange={updateManualStart}
                      disabled={creatingSuggested} lastSeasonEnd={lastSeason.end_date}
                      seamlessDate={seamlessStartDate}
                      showExactDateError={manualStartRequiredError}
                      fieldRef={manualStartFieldRef} inputRef={manualStartInputRef} />
                    {manualValid ? (
                      <>
                        <Typography variant="body2" color="text.secondary">
                          {t('navigation:seasonSwitcher.suggestion.gap.manualPeriod', {
                            period: formatSeasonPeriod(manualStartDate, manualEndDate),
                          })}
                        </Typography>
                        {manualResidual === null ? (
                          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'flex-start', color: 'success.main' }}>
                            <CheckCircleOutlineIcon fontSize="small" sx={{ mt: 0.25 }} />
                            <Typography variant="body2">
                              {t(`navigation:seasonSwitcher.suggestion.gap.residualClosed.${transition.kind}`)}
                            </Typography>
                          </Stack>
                        ) : (
                          <Stack direction="row" spacing={0.75} sx={{ alignItems: 'flex-start', color: 'warning.dark' }}>
                            <WarningAmberIcon fontSize="small" sx={{ mt: 0.25 }} />
                            <Typography variant="body2">
                              {t(`navigation:seasonSwitcher.suggestion.gap.residualRemains.${manualResidual.kind}`, {
                                period: formatSeasonPeriod(manualResidual.start_date, manualResidual.end_date),
                              })}
                            </Typography>
                          </Stack>
                        )}
                      </>
                    ) : null}
                  </Stack>
                ) : null}
              </Stack>
            ) : null}

            {restoredSeasons.length > 0 ? (
              <Alert severity={copyFromPrevious && selectedSource && restoredPlanCount > 0 ? 'warning' : 'info'}
                data-testid="season-restore-notice">
                {restoredSeasons.map(season => (
                  <Box key={season.label + season.planting_plan_count} component="span" sx={{ display: 'block' }}>
                    {season.planting_plan_count > 0
                      ? t('navigation:seasonSwitcher.suggestion.restored.withPlans', {
                        label: season.label, count: season.planting_plan_count,
                      })
                      : t('navigation:seasonSwitcher.suggestion.restored.empty', { label: season.label })}
                  </Box>
                ))}
              </Alert>
            ) : null}

            {availableSources.length > 0 ? (
              <Stack
                spacing={1}
                sx={{
                  borderRadius: 1,
                  bgcolor: 'success.50',
                  p: 1.5,
                  overflowWrap: 'anywhere',
                }}
              >
                <FormControlLabel
                  sx={{ alignItems: 'flex-start', m: 0 }}
                  control={(
                    <Checkbox
                      checked={copyFromPrevious}
                      disabled={creatingSuggested}
                      onChange={(event) => {
                        setCopyChoice(event.target.checked);
                        if (!event.target.checked) setUseActualDates(false);
                        setCopyPreviewRevision(current => current + 1);
                      }}
                      sx={{ pt: 0 }}
                    />
                  )}
                  label={(
                    <Typography variant="body2">
                      {t('navigation:seasonSwitcher.suggestion.copyCheckbox')}
                    </Typography>
                  )}
                />
                {copyFromPrevious && (
                  <Stack spacing={1}>
                    <TextField
                      ref={sourceFieldRef}
                      id={sourceInputId}
                      select fullWidth size="small"
                      label={t('navigation:seasonSwitcher.copyDialog.selectSource')}
                      value={selectedSource?.id ?? ''}
                      disabled={creatingSuggested}
                      error={copySourceChanged}
                      helperText={copySourceChanged
                        ? t('navigation:seasonSwitcher.copyDialog.earlierSourceUnavailable') : undefined}
                      onChange={event => {
                        setSelectedSourceId(Number(event.target.value));
                        setCreateError(null);
                        setCopyPreviewRevision(current => current + 1);
                      }}
                      sx={{ '& .MuiSelect-select.MuiSelect-outlined': { whiteSpace: 'normal', overflowWrap: 'anywhere' } }}
                    >
                      {availableSources.map(source => (
                        <MenuItem key={source.id} value={source.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                          {source.label}
                        </MenuItem>
                      ))}
                    </TextField>
                    <SeasonCopyCheckbox label={t('navigation:seasonSwitcher.copyDialog.useActualDates')}
                      help={t('navigation:seasonSwitcher.copyDialog.selectedSourceDatesHelp')}
                      checked={useActualDates} disabled={creatingSuggested || copySourceChanged}
                      onChange={checked => {
                        setUseActualDates(checked);
                        setCopyPreviewRevision(current => current + 1);
                      }} />
                    <ParcelRotationCopyToggle report={parcelRotation} checked={rotateParcels}
                      disabled={creatingSuggested || checkingCopyOptions} onChange={checked => {
                        setCreateError(null);
                        setRotateParcelsChoice(checked);
                        setCopyPreviewRevision(current => current + 1);
                      }} />
                  </Stack>
                )}
              </Stack>
            ) : !checkingCopyOptions && choosingCopy && copyOptions ? (
              <Alert severity="info">{t('navigation:seasonSwitcher.copyDialog.noEarlierSource')}</Alert>
            ) : null}
            {copyFromPrevious && selectedSource && choosingCopy ? (
              <SeasonCopyPreviewSection>
                {checkingCopyOptions && (
                  <Typography role="status" variant="body2">{t('common:messages.loading')}</Typography>
                )}
                {copyPreviewError && (
                  <Alert severity="error" action={
                    <Button type="button" color="inherit" onClick={() => setCopyPreviewRevision(current => current + 1)}>
                      {t('common:runtime.retryAction')}
                    </Button>
                  }>
                    {t('navigation:seasonSwitcher.copyDialog.previewError')}
                  </Alert>
                )}
                {activeCopyPreview && activePreviewTotal > 0 ? (
                  <Typography
                    variant="body2"
                    color={copyPreviewKey === 'copyPreviewAll' ? 'text.secondary' : 'warning.dark'}
                  >
                    {t(`navigation:seasonSwitcher.suggestion.gap.${copyPreviewKey}`, {
                      ...activeCopyPreview,
                      count: activePreviewTotal,
                      label: copyFromLabel,
                    })}
                  </Typography>
                ) : null}
                {rotationWithoutBedCount > 0 ? (
                  <Typography variant="body2" color="text.secondary" data-testid="guided-copy-without-bed">
                    {t('navigation:seasonSwitcher.copyDialog.totals.withoutBed', { count: rotationWithoutBedCount })}
                  </Typography>
                ) : null}
                {otherReasonCount > 0 && outsidePeriodCount > 0 ? (
                  <Typography variant="body2" color="warning.dark">
                    {t('navigation:seasonSwitcher.copyDialog.skippedPlans', { count: outsidePeriodCount })}
                  </Typography>
                ) : null}
                {unavailableAreaCount > 0 ? (
                  <Typography variant="body2" color="warning.dark">
                    {t('navigation:seasonSwitcher.copyDialog.unavailableAreaPlans', { count: unavailableAreaCount })}
                  </Typography>
                ) : null}
                {continuingCopyCount > 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    {t('navigation:seasonSwitcher.copyDialog.continuingPlans', { count: continuingCopyCount })}
                  </Typography>
                ) : null}
                {unconfiguredCopyCount > 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    {t('navigation:seasonSwitcher.copyDialog.unconfiguredPerennials', { count: unconfiguredCopyCount })}
                  </Typography>
                ) : null}
                <SeasonCopyUnplacedLayouts plans={unplacedLayoutPlans} testId="guided-copy-unplaced-layouts" />
                {isTransitionTwoSeason && followupCopyPreview && followupPreviewTotal > 0 ? (
                  <Typography
                    variant="body2"
                    color={followupCopyPreview.skipped > 0 ? 'warning.dark' : 'text.secondary'}
                  >
                    {t('navigation:seasonSwitcher.suggestion.gap.copyPreviewFollowup', {
                      ...followupCopyPreview,
                      count: followupPreviewTotal,
                      label: followupLabel,
                    })}
                  </Typography>
                ) : null}
                <ParcelRotationCopyPreview report={parcelRotation} checked={rotateParcels} showCropRotation />
              </SeasonCopyPreviewSection>
            ) : (
              <>
                {checkingCopyOptions && (
                  <Typography role="status" variant="body2">{t('common:messages.loading')}</Typography>
                )}
                {copyPreviewError && (
                  <Alert severity="error" action={
                    <Button type="button" color="inherit" onClick={() => setCopyPreviewRevision(current => current + 1)}>
                      {t('common:runtime.retryAction')}
                    </Button>
                  }>
                    {t('navigation:seasonSwitcher.copyDialog.previewError')}
                  </Alert>
                )}
              </>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={seasonCopyDialogActionsSx}>
          <DisabledActionTooltip title={creatingSuggested ? t('common:disabledReasons.busy') : ''}>
            <Button type="button" onClick={handleClose} disabled={creatingSuggested}>
              {t('common:actions.cancel')}
            </Button>
          </DisabledActionTooltip>
          <DisabledActionTooltip title={submitDisabledTooltip}>
            <Button type="submit" variant="contained" disabled={submitDisabled}>
              {t('navigation:seasonSwitcher.suggestion.create')}
            </Button>
          </DisabledActionTooltip>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

export function SeasonSwitcher({
  buttonRef,
  controller,
  onOpenProjectSettings,
  onOpenCreateSuggestion,
  onOpenCopyData,
  isPhone = false,
  buttonPx,
}: SeasonSwitcherProps) {
  const { t } = useTranslation(['navigation', 'common']);
  const {
    seasons, activeSeason, dueSuggestion, seasonCreationOptions, pendingDeletions,
    switchSeason, renameSeason, updateSeasonPeriod, deleteSeason,
    undoPendingDeletion, closePendingDeletionSnackbar,
  } = controller;

  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [rowMenuAnchor, setRowMenuAnchor] = useState<HTMLElement | null>(null);
  const [rowMenuSeasonId, setRowMenuSeasonId] = useState<number | null>(null);
  const [renameSeasonTarget, setRenameSeasonTarget] = useState<Season | null>(null);
  const [periodEditTarget, setPeriodEditTarget] = useState<Season | null>(null);
  const rowMenuSeason = seasons.find((season) => season.id === rowMenuSeasonId) ?? null;
  const showSuggestion = Boolean(dueSuggestion?.due && dueSuggestion?.start_date && dueSuggestion?.end_date);
  const suggestedLabel = showSuggestion ? computeSeasonLabel(dueSuggestion!.start_date!, dueSuggestion!.end_date!) : '';
  const suggestedPeriod = showSuggestion
    ? formatSeasonPeriod(dueSuggestion!.start_date!, dueSuggestion!.end_date!)
    : '';

  const closeMenu = () => setMenuAnchor(null);

  const handleOpenSuggestionDialog = () => {
    closeMenu();
    onOpenCreateSuggestion();
  };

  return (
    <>
      <Button
        ref={buttonRef}
        aria-label={t('navigation:seasonSwitcher.ariaLabel')}
        aria-controls={menuAnchor ? 'season-switcher-menu' : undefined}
        aria-haspopup="menu"
        aria-expanded={Boolean(menuAnchor)}
        onClick={(event) => setMenuAnchor(event.currentTarget)}
        size="small"
        sx={{
          color: 'text.primary',
          textTransform: 'none',
          maxWidth: { xs: 76, sm: 180 },
          minWidth: 0,
          px: buttonPx ?? (isPhone ? 0.75 : 1),
        }}
        startIcon={!isPhone ? <NavEmojiIcon emoji={SEASON_SWITCHER_EMOJI} /> : undefined}
        endIcon={!isPhone ? <KeyboardArrowDownIcon fontSize="small" /> : undefined}
      >
        <TruncatedTextWithTooltip text={activeSeason?.label ?? '–'} />
      </Button>

      <Menu
        id="season-switcher-menu"
        anchorEl={menuAnchor}
        open={Boolean(menuAnchor)}
        onClose={closeMenu}
        slotProps={{ paper: { sx: { width: { xs: 'min(320px, calc(100vw - 32px))', sm: 340 }, maxWidth: 'calc(100vw - 32px)' } } }}
      >
        <Box sx={{ px: 2, pt: 1, pb: 0.5 }}>
          <Typography variant="overline" color="text.secondary">{t('navigation:seasonSwitcher.sectionTitle')}</Typography>
        </Box>

        {seasons.map((season) => {
          const isActive = season.id === activeSeason?.id;
          return (
            <MenuItem key={season.id} selected={isActive} onClick={() => { closeMenu(); switchSeason(season.id); }}>
              <Stack sx={{ flex: 1, minWidth: 0 }}>
                <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                  <Typography sx={{ fontWeight: isActive ? 700 : 500, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                    {season.label}
                  </Typography>
                  {isActive ? <CheckIcon fontSize="small" color="primary" /> : null}
                </Stack>
                <Typography variant="caption" color="text.secondary" noWrap>
                  {formatSeasonPeriod(season.start_date, season.end_date)}
                  {' · '}
                  {t('navigation:seasonSwitcher.planCount', { count: season.planting_plan_count })}
                </Typography>
              </Stack>
              <IconButton
                size="small"
                aria-label={t('navigation:seasonSwitcher.menu.openAria')}
                onClick={(event) => {
                  event.stopPropagation();
                  setRowMenuAnchor(event.currentTarget);
                  setRowMenuSeasonId(season.id);
                }}
                sx={{ color: 'text.disabled', ml: 1 }}
              >
                <MoreVertIcon fontSize="small" />
              </IconButton>
            </MenuItem>
          );
        })}

        {showSuggestion ? (
          <>
            <Divider sx={{ my: 0.5 }} />
            <MenuItem onClick={handleOpenSuggestionDialog}>
              <Stack direction="row" spacing={1} sx={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
                <Box
                  component="span"
                  aria-hidden="true"
                  sx={{
                    mt: 0.25,
                    width: 2,
                    height: 2,
                    borderRadius: '50%',
                    bgcolor: 'success.main',
                    color: 'success.contrastText',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    typography: 'caption',
                    fontWeight: 700,
                    flex: '0 0 auto',
                  }}
                >
                  +
                </Box>
                <Stack sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 500 }}>
                    {seasonCreationOptions?.first_season ? t('navigation:firstSeason.title')
                      : t('navigation:seasonSwitcher.suggestion.title', { label: suggestedLabel })}
                  </Typography>
                  {!seasonCreationOptions?.first_season && <Typography variant="caption" color="text.secondary" noWrap>
                    {suggestedPeriod}
                  </Typography>}
                </Stack>
              </Stack>
              <Button
                size="small"
                variant="contained"
                onClick={(event) => {
                  event.stopPropagation();
                  handleOpenSuggestionDialog();
                }}
                sx={{ ml: 1, flex: '0 0 auto' }}
              >
                {t('navigation:seasonSwitcher.suggestion.create')}
              </Button>
            </MenuItem>
          </>
        ) : null}

        <Divider sx={{ my: 0.5 }} />
        <MenuItem onClick={() => { closeMenu(); onOpenProjectSettings(); }} sx={{ whiteSpace: 'normal' }}>
          {t('navigation:seasonSwitcher.settingsLink')}
        </MenuItem>
      </Menu>

      <SeasonRowActionsMenu
        anchorEl={rowMenuAnchor}
        onClose={() => { setRowMenuAnchor(null); setRowMenuSeasonId(null); }}
        onCopyDataFrom={() => {
          if (rowMenuSeason) {
            closeMenu();
            onOpenCopyData(rowMenuSeason.id);
          }
        }}
        onRename={() => { if (rowMenuSeason) { setRenameSeasonTarget(rowMenuSeason); } }}
        onEditPeriod={() => { if (rowMenuSeason) { setPeriodEditTarget(rowMenuSeason); } }}
        onDelete={() => { if (rowMenuSeason) { void deleteSeason(rowMenuSeason); closeMenu(); } }}
      />

      <SeasonRenameDialog
        open={renameSeasonTarget !== null}
        season={renameSeasonTarget}
        onClose={() => setRenameSeasonTarget(null)}
        onConfirm={renameSeason}
      />

      <SeasonPeriodEditDialog
        open={periodEditTarget !== null}
        season={periodEditTarget}
        onClose={() => setPeriodEditTarget(null)}
        onConfirm={updateSeasonPeriod}
      />

      {pendingDeletions.map((deletion, index) => (
        <DeleteUndoSnackbar
          key={deletion.id}
          open={deletion.visible}
          message={deletion.message}
          undoLabel={t('navigation:seasonSwitcher.undo')}
          offsetIndex={index}
          testId={`season-delete-undo-snackbar-${deletion.id}`}
          onClose={() => closePendingDeletionSnackbar(deletion.id)}
          onUndo={() => void undoPendingDeletion(deletion.id)}
        />
      ))}
    </>
  );
}
