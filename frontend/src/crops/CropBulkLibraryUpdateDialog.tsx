import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import PushPinIcon from '@mui/icons-material/PushPin';
import PushPinOutlinedIcon from '@mui/icons-material/PushPinOutlined';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/material';
import type { Theme } from '@mui/material/styles';
import type { TFunction } from 'i18next';
import { cropAPI } from '../api/api';
import type {
  Crop,
  BulkLibraryApplyDecision,
  BulkLibraryConflictStrategy,
  BulkLibraryFieldGroup,
  BulkLibraryGroupDecision,
  BulkLibraryPreviewItem,
  CropBulkLibraryUpdatePreview,
  CropBulkLibraryUpdateResult,
  CultivationType,
  PublicCropSyncPinBlockedReason,
  BulkLibraryCropOutcome,
} from '../api/types';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { useTranslation } from '../i18n';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { handleValueBoxClick } from './handleValueBoxClick';
import { getPublicCropFormUnitFieldLabel } from '../crop-library/components/publicCropLibrary/formatters';
import { countChangingCrops } from './bulkLibraryChangeCount';
import { formatBulkLibraryGroupValue, getBulkLibraryGroupLabel } from './bulkLibraryUpdateFormatters';
import { MAX_BULK_LIBRARY_UPDATE_CROPS } from './CropBulkSelectionControls';
import { getSyncPullBlockedReasonKey, isGroupPullBlocked, isPullBlocked, type PublicCropSyncChoice } from './publicCropSync';
import { syncColumnAccent, syncColumnTextColor, syncColumnTint } from './publicCropSyncStyles';
import type { CropLibraryUpdateTarget } from './useProjectCropSelection';
import { useMeasurements } from '../hooks/useMeasurements';
import type { Measurements } from '../utils/measurements';
import type { PublicCropValues } from '../crop-library/components/publicCropLibrary/formatters';
import { splitBulkLibraryRounding } from './bulkLibraryRounding';
import { comparisonSides } from './cropMeasurements';
import { comparedGrowthDurationTypes, cropGrowthDurationTypes } from './growthDurations';
import { getEffectiveCropValue } from './varietyValueSource';

type BulkLibraryErrorKind = 'unavailable' | 'stale' | 'projectChanged' | 'limit' | 'throttled';

interface ApiErrorShape {
  response?: {
    status?: number;
    data?: {
      code?: string;
      preview?: CropBulkLibraryUpdatePreview;
    };
  };
}

function classifyError(error: unknown): BulkLibraryErrorKind {
  const response = (error as ApiErrorShape)?.response;
  const code = response?.data?.code;
  if (code === 'bulk_library_update_limit') return 'limit';
  if (code === 'bulk_library_update_project_changed') return 'projectChanged';
  if (code === 'bulk_library_update_stale_preview' || response?.status === 409) return 'stale';
  if (response?.status === 429) return 'throttled';
  return 'unavailable';
}

function formatItemDisplayName(item: Pick<BulkLibraryPreviewItem, 'crop_name' | 'variety'>, fallback: string): string {
  const base = item.crop_name?.trim() || fallback;
  const variety = item.variety?.trim();
  return variety ? `${base} (${variety})` : base;
}

const PIN_BLOCKED_KEYS: Record<PublicCropSyncPinBlockedReason, string> = {
  identity: 'library.sync.notPinnableIdentity',
  species_invariant: 'library.sync.notPinnableSpeciesInvariant',
  empty: 'library.sync.emptyLocalValue',
  own_names: 'plantHealth.officialHelper',
};

const DECISION_TO_PALETTE_CHOICE: Record<BulkLibraryGroupDecision, PublicCropSyncChoice> = {
  take_library: 'library',
  keep_local: 'mine',
  keep_local_and_pin: 'local',
};

const VISUALLY_HIDDEN_STYLE = {
  position: 'absolute',
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  border: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

const OPTION_CARD_SX = {
  position: 'relative',
  display: 'flex',
  alignItems: 'flex-start',
  gap: 0.75,
  minWidth: 0,
  // Fills the tooltip wrapper of an option that cannot be chosen (a flex box).
  flexGrow: 1,
  minHeight: 44,
  px: 1,
  py: 0.75,
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: 1,
  cursor: 'pointer',
  color: 'text.primary',
  transition: (theme: Theme) => theme.transitions.create(['background-color', 'border-color']),
  ...Object.fromEntries((['take_library', 'keep_local', 'keep_local_and_pin'] as const).map((decision) => {
    const paletteChoice = DECISION_TO_PALETTE_CHOICE[decision];
    return [
      `&[data-decision="${decision}"]`,
      {
        '&:hover': { bgcolor: (theme: Theme) => syncColumnTint(theme, paletteChoice, theme.palette.action.hoverOpacity) },
        '&:has(input:focus-visible)': {
          outline: '2px solid',
          outlineColor: (theme: Theme) => syncColumnTextColor(theme, paletteChoice),
          outlineOffset: 1,
        },
        '&[data-selected="true"]': {
          borderColor: (theme: Theme) => syncColumnAccent(theme, paletteChoice),
          bgcolor: (theme: Theme) => syncColumnTint(theme, paletteChoice),
        },
        '& [data-check-slot]': { color: (theme: Theme) => syncColumnTextColor(theme, paletteChoice) },
      },
    ];
  })),
  '&[data-disabled="true"]': {
    cursor: 'default',
    color: 'text.disabled',
    '&:hover': { bgcolor: 'transparent' },
  },
} as const;

function DecisionCard({
  name,
  decision,
  checked,
  disabled,
  label,
  onSelect,
  children,
  testId,
}: {
  name: string;
  decision: BulkLibraryGroupDecision;
  checked: boolean;
  disabled: boolean;
  label: string;
  onSelect: () => void;
  children: ReactNode;
  testId: string;
}) {
  return (
    <Box
      sx={OPTION_CARD_SX}
      data-selected={checked}
      data-disabled={disabled}
      data-decision={decision}
      data-testid={testId}
      onClick={(event) => handleValueBoxClick(event, { disabled, checked, onSelect })}
    >
      <input
        type="radio"
        name={name}
        value={decision}
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={onSelect}
        style={VISUALLY_HIDDEN_STYLE}
      />
      <Box component="span" aria-hidden data-check-slot sx={{ display: 'inline-flex', flexShrink: 0, width: '1rem', mt: 0.25 }}>
        {checked ? <CheckCircleIcon sx={{ fontSize: '1rem' }} /> : null}
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>{children}</Box>
    </Box>
  );
}

function ConflictGroupReviewRow({
  cropId,
  group,
  decision,
  disabled,
  cropValues,
  growthDurationTypes,
  measurements,
  t,
  onChange,
}: {
  cropId: number;
  group: BulkLibraryFieldGroup;
  decision: BulkLibraryGroupDecision;
  disabled: boolean;
  cropValues: PublicCropValues | undefined;
  growthDurationTypes: readonly CultivationType[];
  measurements: Measurements;
  t: TFunction<'crops'>;
  onChange: (next: BulkLibraryGroupDecision) => void;
}) {
  const radioId = useId();
  const radioName = `bulk-library-${cropId}-${group.group}-${radioId}`;
  const label = getBulkLibraryGroupLabel(group, t, measurements, growthDurationTypes);
  const libraryText = formatBulkLibraryGroupValue(group, 'public', t, measurements, cropValues);
  const localText = formatBulkLibraryGroupValue(group, 'local', t, measurements, cropValues);
  const pinBlockedKey = !group.pinnable && group.pin_blocked_reason
    ? PIN_BLOCKED_KEYS[group.pin_blocked_reason] ?? 'library.sync.notPinnableIdentity'
    : null;
  const blockedChanges = group.changes.filter((change) => isPullBlocked(change));
  const allPullBlocked = isGroupPullBlocked(group);
  const pullBlockedKey = blockedChanges.length > 0
    ? getSyncPullBlockedReasonKey(blockedChanges[0])
    : null;

  const libraryCard = (
    <DecisionCard
      name={radioName}
      decision="take_library"
      checked={decision === 'take_library' && !allPullBlocked}
      disabled={disabled || allPullBlocked}
      label={`${label}: ${t('library.bulkUpdate.decisionTakeLibrary')}`}
      onSelect={() => onChange('take_library')}
      testId={`bulk-library-decision-${cropId}-${group.group}-library`}
    >
      <Typography variant="caption" sx={{ display: 'flex', alignItems: 'center', gap: 0.25, fontWeight: 600, color: (theme) => syncColumnTextColor(theme, 'library') }}>
        <ArrowDownwardIcon aria-hidden sx={{ fontSize: '0.875rem' }} />
        {t('library.bulkUpdate.decisionTakeLibrary')}
      </Typography>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{libraryText}</Typography>
    </DecisionCard>
  );

  const pinCard = (
    <DecisionCard
      name={radioName}
      decision="keep_local_and_pin"
      checked={decision === 'keep_local_and_pin'}
      disabled={disabled || !group.pinnable}
      label={`${label}: ${t('library.bulkUpdate.decisionKeepLocalPin')}`}
      onSelect={() => onChange('keep_local_and_pin')}
      testId={`bulk-library-decision-${cropId}-${group.group}-pin`}
    >
      <Typography variant="caption" sx={{ display: 'flex', alignItems: 'center', gap: 0.25, fontWeight: 600, color: (theme) => syncColumnTextColor(theme, 'local') }}>
        <PushPinOutlinedIcon aria-hidden sx={{ fontSize: '0.875rem' }} />
        {t('library.bulkUpdate.decisionKeepLocalPin')}
      </Typography>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{localText}</Typography>
    </DecisionCard>
  );

  return (
    <Box
      data-testid={`bulk-library-conflict-row-${cropId}-${group.group}`}
      sx={{ py: 1, borderTop: '1px solid', borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}
    >
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 0.75, mb: 0.75 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{label}</Typography>
        {group.conflict_reason ? (
          <Chip
            size="small"
            variant="outlined"
            color="warning"
            label={t(`library.bulkUpdate.conflictReasons.${group.conflict_reason}`)}
          />
        ) : null}
        {group.local_inherited ? (
          <Typography variant="caption" color="text.secondary">
            {t('library.sync.inheritedFromCrop')}
          </Typography>
        ) : null}
      </Stack>
      <Box
        role="radiogroup"
        aria-label={t('library.sync.choiceAriaLabel', { field: label })}
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' },
          gap: 1,
        }}
      >
        {allPullBlocked && pullBlockedKey ? (
          <DisabledActionTooltip fullWidth title={t(pullBlockedKey)}>
            {libraryCard}
          </DisabledActionTooltip>
        ) : libraryCard}

        <DecisionCard
          name={radioName}
          decision="keep_local"
          checked={decision === 'keep_local'}
          disabled={disabled}
          label={`${label}: ${t('library.bulkUpdate.decisionKeepLocal')}`}
          onSelect={() => onChange('keep_local')}
          testId={`bulk-library-decision-${cropId}-${group.group}-keep`}
        >
          <Typography variant="caption" sx={{ display: 'block', fontWeight: 600, color: (theme) => syncColumnTextColor(theme, 'mine') }}>
            {t('library.bulkUpdate.decisionKeepLocal')}
          </Typography>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{localText}</Typography>
        </DecisionCard>

        {pinBlockedKey ? (
          <DisabledActionTooltip fullWidth title={t(pinBlockedKey)}>
            {pinCard}
          </DisabledActionTooltip>
        ) : pinCard}
      </Box>
      {pullBlockedKey ? (
        <Typography
          variant="caption"
          data-testid={`bulk-library-pull-blocked-hint-${cropId}-${group.group}`}
          sx={{ display: 'block', mt: 0.5, color: 'warning.dark' }}
        >
          {allPullBlocked
            ? t(pullBlockedKey)
            : `${blockedChanges.map((change) => getPublicCropFormUnitFieldLabel(change.field, t, measurements)).join(', ')} — ${t(pullBlockedKey)}`}
        </Typography>
      ) : null}
    </Box>
  );
}

function SummaryMetric({ label, value, highlight }: {
  label: string;
  value: number;
  highlight?: 'pin' | 'warning';
}) {
  return (
    <Box sx={{ display: 'contents' }}>
      <Typography
        component="dt"
        variant="body2"
        sx={{
          color: highlight === 'pin' ? 'libraryLocal.main' : highlight === 'warning' ? 'warning.dark' : 'text.secondary',
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
        }}
      >
        {highlight === 'pin' ? <PushPinIcon aria-hidden sx={{ fontSize: '0.95rem' }} /> : null}
        {label}
      </Typography>
      <Typography
        component="dd"
        variant="body2"
        sx={{
          m: 0,
          fontWeight: 600,
          textAlign: 'right',
          color: highlight === 'pin' ? 'libraryLocal.main' : highlight === 'warning' ? 'warning.dark' : 'text.primary',
        }}
      >
        {value}
      </Typography>
    </Box>
  );
}

export function CropBulkLibraryUpdateDialog({
  target,
  crops,
  onClose,
  onComplete,
  onPartialRefresh,
}: {
  target: CropLibraryUpdateTarget;
  /** The project's crops: their harvest method names the unit of a yield. */
  crops?: readonly Crop[];
  onClose: () => void;
  onComplete: (result: CropBulkLibraryUpdateResult) => void;
  onPartialRefresh?: () => void;
}) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  const cropValuesFor = (cropId: number): PublicCropValues | undefined => {
    const crop = crops?.find((candidate) => candidate.id === cropId);
    return crop && { harvest_method: getEffectiveCropValue(crop, 'harvest_method') };
  };
  const growthDurationTypesFor = (item: BulkLibraryPreviewItem): CultivationType[] => {
    const crop = crops?.find((candidate) => candidate.id === item.crop_id);
    const { local, library } = comparisonSides(item.groups.flatMap((group) => group.changes), crop && {
      cultivation_types: cropGrowthDurationTypes(crop),
    });
    return comparedGrowthDurationTypes(local, library);
  };
  const titleId = useId();
  const strategyLabelId = useId();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadedPreview, setPreview] = useState<CropBulkLibraryUpdatePreview | null>(null);
  const { shown: preview, hidden: hiddenGroups } = useMemo(
    () => (loadedPreview ? splitBulkLibraryRounding(loadedPreview, measurements) : { shown: null, hidden: {} }),
    [loadedPreview, measurements],
  );
  const [error, setError] = useState<BulkLibraryErrorKind | null>(null);
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [conflictStrategy, setConflictStrategy] = useState<BulkLibraryConflictStrategy>('keep_local');
  // Preserve individually chosen conflict decisions even if the user toggles strategies.
  const [individualDecisions, setIndividualDecisions] = useState<Record<number, Record<string, BulkLibraryGroupDecision>>>({});
  const [partialResult, setPartialResult] = useState<CropBulkLibraryUpdateResult | null>(null);
  const submitting = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    cropAPI.bulkLibraryUpdatePreview(target, controller.signal)
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setPreview(data);
        setError(null);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(classifyError(err));
        }
      });
    return () => controller.abort();
  }, [target, reloadNonce]);

  const refreshPreview = () => {
    setPreview(null);
    setError(null);
    setUnknownOutcome(false);
    setPartialResult(null);
    setRequestId(crypto.randomUUID());
    setReloadNonce((n) => n + 1);
  };

  const eligibleItems = useMemo(
    () => (preview?.items ?? []).filter((item) => item.status === 'eligible'),
    [preview],
  );
  const conflictItems = useMemo(
    () => eligibleItems.filter((item) => item.conflict_count > 0),
    [eligibleItems],
  );
  const skippedItems = useMemo(
    () => (preview?.items ?? []).filter((item) => item.status !== 'eligible'),
    [preview],
  );

  const hasConflicts = (preview?.summary.conflict_count ?? 0) > 0;

  const getDecisionForGroup = (cropId: number, groupName: string): BulkLibraryGroupDecision => (
    individualDecisions[cropId]?.[groupName] ?? 'keep_local'
  );

  const setGroupDecision = (cropId: number, groupName: string, decision: BulkLibraryGroupDecision) => {
    setIndividualDecisions((prev) => ({
      ...prev,
      [cropId]: {
        ...(prev[cropId] ?? {}),
        [groupName]: decision,
      },
    }));
  };

  const setAllCropConflicts = (item: BulkLibraryPreviewItem, decision: BulkLibraryGroupDecision) => {
    const updates: Record<string, BulkLibraryGroupDecision> = {};
    for (const group of item.groups) {
      if (group.classification !== 'conflict') continue;
      const allPullBlocked = isGroupPullBlocked(group);
      if (decision === 'keep_local_and_pin' && !group.pinnable) {
        updates[group.group] = 'keep_local';
      } else if (decision === 'take_library' && allPullBlocked) {
        updates[group.group] = 'keep_local';
      } else {
        updates[group.group] = decision;
      }
    }
    setIndividualDecisions((prev) => ({
      ...prev,
      [item.crop_id]: {
        ...(prev[item.crop_id] ?? {}),
        ...updates,
      },
    }));
  };

  const blockedPreviewItems = useMemo(
    () => eligibleItems.flatMap((item) => {
      const blockedChanges = item.groups.flatMap((group) => group.changes.filter((change) => isPullBlocked(change)));
      if (blockedChanges.length === 0) return [];
      return [{
        cropId: item.crop_id,
        displayName: formatItemDisplayName(item, `#${item.crop_id}`),
        fieldLabels: blockedChanges.map((change) => getPublicCropFormUnitFieldLabel(change.field, t, measurements)),
        count: blockedChanges.length,
      }];
    }),
    [eligibleItems, measurements, t],
  );
  const blockedFieldCount = useMemo(
    () => blockedPreviewItems.reduce((total, entry) => total + entry.count, 0),
    [blockedPreviewItems],
  );

  const effectiveWork = useMemo(() => {
    if (!preview) {
      return { applyCount: 0, pinCount: 0, overwriteConflicts: false, hasInheritingSync: false };
    }
    let applyCount = preview.summary.safe_update_count + preview.summary.safe_fill_count;
    let pinCount = 0;
    let overwriteConflicts = false;
    const hasInheritingSync = eligibleItems.some((item) => item.inherits_from_parent_update);

    if (hasConflicts) {
      if (conflictStrategy === 'take_library') {
        const applicable = conflictItems
          .flatMap((item) => item.groups)
          .filter((group) => group.classification === 'conflict' && !isGroupPullBlocked(group))
          .length;
        applyCount += applicable;
        overwriteConflicts = applicable > 0;
      } else if (conflictStrategy === 'individual') {
        for (const item of conflictItems) {
          for (const group of item.groups) {
            if (group.classification !== 'conflict') continue;
            const choice = individualDecisions[item.crop_id]?.[group.group] ?? 'keep_local';
            if (choice === 'take_library' && !isGroupPullBlocked(group)) {
              applyCount += 1;
              overwriteConflicts = true;
            } else if (choice === 'keep_local_and_pin') {
              pinCount += 1;
            }
          }
        }
      }
    }

    return { applyCount, pinCount, overwriteConflicts, hasInheritingSync };
  }, [preview, eligibleItems, hasConflicts, conflictStrategy, conflictItems, individualDecisions]);

  const nothingToApply = Boolean(
    preview
    && preview.summary.eligible_count > 0
    && effectiveWork.applyCount === 0
    && effectiveWork.pinCount === 0
    && !effectiveWork.hasInheritingSync
    // Pinned and blocked hidden groups are never applied.
    && !Object.values(hiddenGroups).flat().some((group) => (
      group.classification !== 'protected_pin' && !isGroupPullBlocked(group)
    )),
  );

  const changingCount = countChangingCrops(eligibleItems, hiddenGroups, (cropId, groupName) => (
    conflictStrategy === 'individual' ? getDecisionForGroup(cropId, groupName) : conflictStrategy
  ));

  const handleApply = async () => {
    if (submitting.current || !preview?.preview_token || preview.summary.eligible_count === 0) return;
    submitting.current = true;
    setBusy(true);
    setUnknownOutcome(false);

    const isConflict = (group: BulkLibraryFieldGroup) => group.classification === 'conflict';
    const hiddenConflicts = Object.values(hiddenGroups).flat().some(isConflict);
    const shownStrategy = hasConflicts ? conflictStrategy : 'keep_local';
    // Hidden groups read like the library already, so they take its exact values.
    const strategy = hiddenConflicts && shownStrategy === 'keep_local' ? 'individual' : shownStrategy;
    const decisions: BulkLibraryApplyDecision[] | undefined = strategy === 'individual'
      ? eligibleItems
        .map((item) => ({
          crop_id: item.crop_id,
          groups: Object.fromEntries([
            ...item.groups.filter(isConflict).map((group) => [
              group.group,
              shownStrategy === 'individual' ? getDecisionForGroup(item.crop_id, group.group) : 'keep_local',
            ]),
            ...(hiddenGroups[item.crop_id] ?? []).filter(isConflict).map((group) => [
              group.group, isGroupPullBlocked(group) ? 'keep_local' : 'take_library',
            ]),
          ]),
        }))
        .filter(({ groups }) => Object.keys(groups).length > 0)
      : undefined;

    try {
      const { data } = await cropAPI.bulkLibraryUpdate({
        ...target,
        request_id: requestId,
        preview_token: preview.preview_token,
        conflict_strategy: strategy,
        ...(decisions ? { decisions } : {}),
      });
      const hasBlockedFields = (data.blocked_fields_count ?? 0) > 0
        || data.outcomes.some((outcome) => (outcome.blocked_fields?.length ?? 0) > 0);
      if (data.conflict_count > 0 || data.failed_count > 0 || hasBlockedFields) {
        setPartialResult(data);
        onPartialRefresh?.();
      } else {
        onComplete(data);
      }
    } catch (err) {
      const kind = classifyError(err);
      if (kind === 'unavailable' || kind === 'throttled') {
        // Keep exact request_id and preview_token so retry replays idempotently.
        setUnknownOutcome(true);
      } else {
        const refreshed = (err as ApiErrorShape)?.response?.data?.preview;
        if (kind === 'stale' && refreshed) {
          setPreview(refreshed);
          setRequestId(crypto.randomUUID());
        } else {
          setPreview(null);
        }
        setError(kind);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const skippedSummaryParts = useMemo(() => {
    if (!preview) return [];
    const s = preview.summary;
    const parts: string[] = [];
    if (s.up_to_date_count > 0) parts.push(t('library.bulkUpdate.skippedUpToDate', { count: s.up_to_date_count }));
    if (s.rejected_count > 0) parts.push(t('library.bulkUpdate.skippedRejected', { count: s.rejected_count }));
    if (s.unlinked_count > 0) parts.push(t('library.bulkUpdate.skippedUnlinked', { count: s.unlinked_count }));
    if (s.unavailable_count > 0) parts.push(t('library.bulkUpdate.skippedUnavailable', { count: s.unavailable_count }));
    if (s.error_count > 0) parts.push(t('library.bulkUpdate.skippedError', { count: s.error_count }));
    return parts;
  }, [preview, t]);

  const confirmDisabled = busy
    || !preview?.preview_token
    || preview.summary.eligible_count === 0
    || nothingToApply
    || Boolean(error && !unknownOutcome);

  const confirmDisabledTooltip = busy
    ? t('common:disabledReasons.busy')
    : nothingToApply
      ? t('library.bulkUpdate.nothingToApplyTooltip')
      : '';

  const problemOutcomes = partialResult
    ? partialResult.outcomes.filter((outcome) => outcome.status === 'conflict' || outcome.status === 'failed')
    : [];
  const blockedOutcomes = partialResult
    ? partialResult.outcomes.filter((outcome) => (outcome.blocked_fields?.length ?? 0) > 0)
    : [];
  const blockedOutcomeTotal = partialResult
    ? (partialResult.blocked_fields_count
      ?? blockedOutcomes.reduce((sum, outcome) => sum + (outcome.blocked_fields?.length ?? 0), 0))
    : 0;
  const skippedOutcomes = partialResult
    ? partialResult.outcomes.filter((outcome) => outcome.status === 'skipped')
    : [];
  // A skipped crop names its blocked fields in its own entry, so it is listed once.
  const blockedListOutcomes = blockedOutcomes.filter((outcome) => outcome.status !== 'skipped');
  const resultParts = partialResult
    ? ([
      ['resultUpdated', partialResult.updated_count],
      ['resultSkipped', partialResult.skipped_count],
      ['resultKept', partialResult.kept_local_conflicts],
      ['resultFailed', partialResult.conflict_count + partialResult.failed_count],
    ] as const).filter(([, count]) => count > 0)
      .map(([key, count]) => t(`library.bulkUpdate.${key}`, { count }))
    : [];
  const blockedText = (outcome: BulkLibraryCropOutcome) => (
    `${(outcome.blocked_fields ?? [])
      .map((field) => getPublicCropFormUnitFieldLabel(field, t, measurements))
      .join(', ')} — ${t('library.sync.notPullableOutOfRangeReason')}`
  );
  const skippedReason = (outcome: BulkLibraryCropOutcome) => {
    const kept = outcome.kept_local_groups.length;
    const reason = outcome.reason === 'kept_local'
      ? t('library.bulkUpdate.resultKept', { count: kept })
      : outcome.reason === 'blocked'
        ? null
        : t(`library.bulkUpdate.itemStatus.${outcome.reason ?? 'error'}`, {
          defaultValue: t('library.bulkUpdate.itemStatus.error'),
        });
    const blocked = outcome.blocked_fields?.length ? blockedText(outcome) : null;
    return [reason, blocked].filter(Boolean).join(' · ');
  };
  const partialSeverity = partialResult
    && (partialResult.updated_count > 0
      || (partialResult.failed_count === 0 && partialResult.conflict_count === 0 && blockedOutcomeTotal > 0))
    ? 'warning'
    : 'error';

  return (
    <Dialog
      open
      fullWidth
      maxWidth={hasConflicts && conflictStrategy === 'individual' ? 'md' : 'sm'}
      aria-labelledby={titleId}
      onClose={busy ? undefined : onClose}
      data-testid="crop-bulk-library-update-dialog"
    >
      <DialogTitle id={titleId}>{t('library.bulkUpdate.dialogTitle')}</DialogTitle>
      <DialogContent sx={{ pt: 1 }}>
        <Stack spacing={1.5}>
          {partialResult ? (
            <Stack spacing={1.25} data-testid="bulk-library-partial-outcome">
              <Alert severity={partialSeverity}>
                {`${resultParts.join(' · ')}.`}
                {blockedOutcomeTotal > 0 ? (
                  <>
                    {' '}
                    {t('library.bulkUpdate.blockedOutcomeCount', { count: blockedOutcomeTotal })}
                  </>
                ) : null}
              </Alert>
              {problemOutcomes.length > 0 ? (
                <Box component="ul" sx={{ m: 0, pl: 2.5, typography: 'body2' }}>
                  {problemOutcomes.map((outcome) => (
                    <Box component="li" key={outcome.crop_id} sx={{ overflowWrap: 'anywhere' }}>
                      <strong>{formatItemDisplayName(outcome, `#${outcome.crop_id}`)}</strong>
                      {': '}
                      {t(`library.bulkUpdate.outcomeReasons.${outcome.reason ?? 'validation_error'}`, {
                        defaultValue: t('library.bulkUpdate.outcomeReasons.validation_error'),
                      })}
                    </Box>
                  ))}
                </Box>
              ) : null}
              {skippedOutcomes.length > 0 ? (
                <Box data-testid="bulk-library-skipped-outcomes">
                  <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                    {t('library.bulkUpdate.skippedDetailsTitle')}
                  </Typography>
                  <Box component="ul" sx={{ m: 0, pl: 2.5, typography: 'body2' }}>
                    {skippedOutcomes.map((outcome) => (
                      <Box component="li" key={outcome.crop_id} sx={{ overflowWrap: 'anywhere' }}>
                        <strong>{formatItemDisplayName(outcome, `#${outcome.crop_id}`)}</strong>
                        {': '}
                        {skippedReason(outcome)}
                      </Box>
                    ))}
                  </Box>
                </Box>
              ) : null}
              {blockedListOutcomes.length > 0 ? (
                <Box data-testid="bulk-library-blocked-outcomes">
                  <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                    {t('library.bulkUpdate.summary.blockedFields')}
                  </Typography>
                  <Box component="ul" sx={{ m: 0, pl: 2.5, typography: 'body2' }}>
                    {blockedListOutcomes.map((outcome) => (
                      <Box component="li" key={`blocked-${outcome.crop_id}`} sx={{ overflowWrap: 'anywhere' }}>
                        <strong>{formatItemDisplayName(outcome, `#${outcome.crop_id}`)}</strong>
                        {': '}
                        {blockedText(outcome)}
                      </Box>
                    ))}
                  </Box>
                </Box>
              ) : null}
            </Stack>
          ) : (
            <>
              {error ? (
                <Alert
                  severity="warning"
                  data-testid="bulk-library-error-alert"
                  action={error !== 'limit' && error !== 'projectChanged' ? (
                    <Button color="inherit" size="small" onClick={refreshPreview}>
                      {t('restoreDialog.preview.refresh')}
                    </Button>
                  ) : undefined}
                >
                  {t(`library.bulkUpdate.errors.${error}`, error === 'limit' ? {
                    limit: formatLocalizedNumber(
                      MAX_BULK_LIBRARY_UPDATE_CROPS,
                      resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language),
                      { maximumFractionDigits: 0 },
                    ),
                  } : undefined)}
                </Alert>
              ) : null}

              {!preview && !error ? (
                <Stack direction="row" spacing={1} role="status" sx={{ alignItems: 'center', py: 1 }}>
                  <CircularProgress size={16} color="inherit" />
                  <Typography variant="body2" color="text.secondary">
                    {t('library.bulkUpdate.loadingPreview')}
                  </Typography>
                </Stack>
              ) : null}

              {preview ? (
                <>
                  <Box
                    data-testid="bulk-library-summary"
                    sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 2, py: 1.25 }}
                  >
                    <Box
                      component="dl"
                      sx={{
                        m: 0,
                        display: 'grid',
                        gridTemplateColumns: 'minmax(0, 1fr) auto',
                        columnGap: 2,
                        rowGap: 0.5,
                      }}
                    >
                      <SummaryMetric label={t('library.bulkUpdate.summary.selected')} value={preview.summary.selected_count} />
                      <SummaryMetric label={t('library.bulkUpdate.summary.eligible')} value={preview.summary.eligible_count} />
                      <SummaryMetric label={t('library.bulkUpdate.summary.safeUpdates')} value={preview.summary.safe_update_count} />
                      <SummaryMetric label={t('library.bulkUpdate.summary.safeFills')} value={preview.summary.safe_fill_count} />
                      {preview.summary.protected_pin_count > 0 ? (
                        <SummaryMetric
                          label={t('library.bulkUpdate.summary.protectedPins')}
                          value={preview.summary.protected_pin_count}
                          highlight="pin"
                        />
                      ) : null}
                      {preview.summary.conflict_count > 0 ? (
                        <SummaryMetric
                          label={t('library.bulkUpdate.summary.conflicts')}
                          value={preview.summary.conflict_count}
                          highlight="warning"
                        />
                      ) : null}
                      {blockedFieldCount > 0 ? (
                        <SummaryMetric
                          label={t('library.bulkUpdate.summary.blockedFields')}
                          value={blockedFieldCount}
                          highlight="warning"
                        />
                      ) : null}
                    </Box>

                    {skippedSummaryParts.length > 0 ? (
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        data-testid="bulk-library-skipped-summary"
                        sx={{ display: 'block', mt: 1, pt: 1, borderTop: '1px solid', borderColor: 'divider' }}
                      >
                        {t('library.bulkUpdate.skippedPrefix', { items: skippedSummaryParts.join(' · ') })}
                      </Typography>
                    ) : null}
                  </Box>

                  {blockedPreviewItems.length > 0 ? (
                    <Alert severity="warning" data-testid="bulk-library-blocked-preview">
                      <Typography variant="body2" sx={{ fontWeight: 500, mb: 0.5 }}>
                        {t('library.bulkUpdate.blockedOutcomeCount', { count: blockedFieldCount })}
                      </Typography>
                      <Box component="ul" sx={{ m: 0, pl: 2, typography: 'body2' }}>
                        {blockedPreviewItems.map((entry) => (
                          <Box component="li" key={entry.cropId} sx={{ overflowWrap: 'anywhere' }}>
                            <strong>{entry.displayName}</strong>
                            {': '}
                            {entry.fieldLabels.join(', ')}
                            {' — '}
                            {t('library.sync.notPullableOutOfRangeReason')}
                          </Box>
                        ))}
                      </Box>
                    </Alert>
                  ) : null}

                  {preview.summary.eligible_count === 0 ? (
                    <Alert severity="info" data-testid="bulk-library-none-eligible">
                      {t('library.bulkUpdate.noneEligible')}
                    </Alert>
                  ) : null}

                  {hasConflicts ? (
                    <Box
                      data-testid="bulk-library-conflict-strategy"
                      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 2, py: 1.5 }}
                    >
                      <FormControl component="fieldset" fullWidth>
                        <FormLabel id={strategyLabelId} sx={{ typography: 'subtitle2', color: 'text.primary', mb: 0.5 }}>
                          {t('library.bulkUpdate.conflictStrategyTitle', {
                            count: preview.summary.conflict_count,
                            crops: t('library.batchImport.cropCount', {
                              count: preview.summary.crops_with_conflicts_count,
                            }),
                          })}
                        </FormLabel>
                        <Typography variant="caption" color="text.secondary" sx={{ mb: 1 }}>
                          {t('library.bulkUpdate.conflictStrategyScope')}
                        </Typography>
                        <RadioGroup
                          aria-labelledby={strategyLabelId}
                          value={conflictStrategy}
                          onChange={(event) => setConflictStrategy(event.target.value as BulkLibraryConflictStrategy)}
                        >
                          <FormControlLabel
                            value="keep_local"
                            disabled={busy}
                            control={<Radio size="small" />}
                            label={(
                              <Box>
                                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                                  {t('library.bulkUpdate.strategyKeepLocal')}
                                </Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {t('library.bulkUpdate.strategyKeepLocalHint')}
                                </Typography>
                              </Box>
                            )}
                            sx={{ alignItems: 'flex-start', mb: 0.5 }}
                          />
                          <FormControlLabel
                            value="take_library"
                            disabled={busy}
                            control={<Radio size="small" />}
                            label={(
                              <Box>
                                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                                  {t('library.bulkUpdate.strategyTakeLibrary')}
                                </Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {t('library.bulkUpdate.strategyTakeLibraryHint')}
                                </Typography>
                              </Box>
                            )}
                            sx={{ alignItems: 'flex-start', mb: 0.5 }}
                          />
                          <FormControlLabel
                            value="individual"
                            disabled={busy}
                            control={<Radio size="small" />}
                            label={(
                              <Box>
                                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                                  {t('library.bulkUpdate.strategyIndividual')}
                                </Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {t('library.bulkUpdate.strategyIndividualHint')}
                                </Typography>
                              </Box>
                            )}
                            sx={{ alignItems: 'flex-start' }}
                          />
                        </RadioGroup>
                      </FormControl>

                      {conflictStrategy === 'individual' ? (
                        <Stack spacing={1.5} sx={{ mt: 1.5 }} data-testid="bulk-library-individual-review">
                          <Divider />
                          {conflictItems.map((item) => {
                            const displayName = formatItemDisplayName(item, `#${item.crop_id}`);
                            const conflictGroups = item.groups.filter((group) => group.classification === 'conflict');
                            return (
                              <Box
                                key={item.crop_id}
                                data-testid={`bulk-library-individual-crop-${item.crop_id}`}
                                sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1 }}
                              >
                                <Stack
                                  direction={{ xs: 'column', sm: 'row' }}
                                  useFlexGap
                                  sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' }, gap: 0.75, mb: 0.75 }}
                                >
                                  <Typography variant="subtitle2">{displayName}</Typography>
                                  <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 0.5 }}>
                                    <Button
                                      size="small"
                                      variant="text"
                                      disabled={busy}
                                      onClick={() => setAllCropConflicts(item, 'take_library')}
                                    >
                                      {t('library.bulkUpdate.cropAllLibrary')}
                                    </Button>
                                    <Button
                                      size="small"
                                      variant="text"
                                      disabled={busy}
                                      onClick={() => setAllCropConflicts(item, 'keep_local')}
                                    >
                                      {t('library.bulkUpdate.cropAllKeepLocal')}
                                    </Button>
                                  </Stack>
                                </Stack>
                                {conflictGroups.map((group) => (
                                  <ConflictGroupReviewRow
                                    key={group.group}
                                    cropId={item.crop_id}
                                    group={group}
                                    decision={getDecisionForGroup(item.crop_id, group.group)}
                                    disabled={busy}
                                    cropValues={cropValuesFor(item.crop_id)}
                                    growthDurationTypes={growthDurationTypesFor(item)}
                                    measurements={measurements}
                                    t={t}
                                    onChange={(next) => setGroupDecision(item.crop_id, group.group, next)}
                                  />
                                ))}
                              </Box>
                            );
                          })}
                        </Stack>
                      ) : null}
                    </Box>
                  ) : null}

                  {preview.items.length > 0 ? (
                    <Box>
                      <Button
                        size="small"
                        variant="text"
                        color="inherit"
                        endIcon={detailsOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                        aria-expanded={detailsOpen}
                        data-testid="bulk-library-details-toggle"
                        onClick={() => setDetailsOpen((open) => !open)}
                      >
                        {t(detailsOpen ? 'library.bulkUpdate.hideDetails' : 'library.bulkUpdate.showDetails')}
                      </Button>
                      <Collapse in={detailsOpen}>
                        <Stack spacing={1} sx={{ mt: 1 }} data-testid="bulk-library-details-panel">
                          {eligibleItems.map((item) => {
                            if (item.groups.length === 0 && hiddenGroups[item.crop_id] && !item.inherits_from_parent_update) return null;
                            const displayName = formatItemDisplayName(item, `#${item.crop_id}`);
                            return (
                              <Box
                                key={item.crop_id}
                                sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1 }}
                              >
                                <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                                  {displayName}
                                </Typography>
                                {item.inherits_from_parent_update && item.groups.length === 0 ? (
                                  <Typography variant="caption" color="text.secondary">
                                    {t('library.bulkUpdate.inheritsFromParentNote')}
                                  </Typography>
                                ) : (
                                  <Box component="ul" sx={{ m: 0, pl: 2, typography: 'body2' }}>
                                    {item.groups.map((group) => {
                                      const blockedChanges = group.changes.filter((change) => isPullBlocked(change));
                                      const allPullBlocked = isGroupPullBlocked(group);
                                      const pullBlockedKey = blockedChanges.length > 0
                                        ? getSyncPullBlockedReasonKey(blockedChanges[0])
                                        : null;
                                      return (
                                        <Box component="li" key={group.group} sx={{ mb: 0.5, overflowWrap: 'anywhere' }}>
                                          <strong>{getBulkLibraryGroupLabel(group, t, measurements, growthDurationTypesFor(item))}</strong>
                                          {': '}
                                          {group.local_inherited
                                            ? t('library.bulkUpdate.inheritedValue', {
                                              value: formatBulkLibraryGroupValue(group, 'local', t, measurements, cropValuesFor(item.crop_id)),
                                            })
                                            : formatBulkLibraryGroupValue(group, 'local', t, measurements, cropValuesFor(item.crop_id))}
                                          {' → '}
                                          {formatBulkLibraryGroupValue(group, 'public', t, measurements, cropValuesFor(item.crop_id))}
                                          {' · '}
                                          <Typography
                                            component="span"
                                            variant="caption"
                                            sx={{
                                              color: allPullBlocked
                                                ? 'warning.dark'
                                                : group.classification === 'protected_pin'
                                                  ? 'libraryLocal.main'
                                                  : group.classification === 'conflict'
                                                    ? 'warning.dark'
                                                    : 'text.secondary',
                                            }}
                                          >
                                            {t(allPullBlocked
                                              ? 'library.bulkUpdate.classifications.pull_blocked'
                                              : `library.bulkUpdate.classifications.${group.classification}`)}
                                          </Typography>
                                          {pullBlockedKey ? (
                                            <Typography
                                              component="span"
                                              variant="caption"
                                              data-testid={`bulk-library-detail-blocked-${item.crop_id}-${group.group}`}
                                              sx={{ display: 'block', color: 'warning.dark' }}
                                            >
                                              {allPullBlocked
                                                ? t(pullBlockedKey)
                                                : `${blockedChanges.map((change) => getPublicCropFormUnitFieldLabel(change.field, t, measurements)).join(', ')} — ${t(pullBlockedKey)}`}
                                            </Typography>
                                          ) : null}
                                        </Box>
                                      );
                                    })}
                                  </Box>
                                )}
                              </Box>
                            );
                          })}
                          {skippedItems.length > 0 ? (
                            <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1 }}>
                              <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                                {t('library.bulkUpdate.skippedDetailsTitle')}
                              </Typography>
                              <Box component="ul" sx={{ m: 0, pl: 2, typography: 'body2', color: 'text.secondary' }}>
                                {skippedItems.map((item) => (
                                  <li key={item.crop_id}>
                                    {formatItemDisplayName(item, `#${item.crop_id}`)}
                                    {' — '}
                                    {t(`library.bulkUpdate.itemStatus.${item.unavailable_reason ?? item.status}`, {
                                      defaultValue: t('library.bulkUpdate.itemStatus.error'),
                                    })}
                                  </li>
                                ))}
                              </Box>
                            </Box>
                          ) : null}
                        </Stack>
                      </Collapse>
                    </Box>
                  ) : null}

                  {preview.summary.eligible_count > 0 ? (
                    <Typography variant="body2" role="status" sx={{ fontWeight: 600 }} data-testid="bulk-library-change-count">
                      {t('library.bulkUpdate.changeCount', {
                        count: changingCount,
                        crops: t('library.batchImport.cropCount', { count: preview.summary.selected_count }),
                      })}
                    </Typography>
                  ) : null}

                  <Typography variant="caption" color="text.secondary" data-testid="bulk-library-pull-only-note">
                    {t('library.bulkUpdate.pullOnlyNotice')}
                  </Typography>
                </>
              ) : null}

              {unknownOutcome ? (
                <Alert severity="warning" data-testid="bulk-library-unknown-outcome">
                  {t('library.bulkUpdate.outcomeUnknown')}
                </Alert>
              ) : null}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, pt: 1, flexWrap: 'wrap', gap: 1 }}>
        {partialResult ? (
          <Button variant="contained" onClick={onClose}>
            {t('common:actions.close')}
          </Button>
        ) : (
          <>
            {/* autoFocus on Cancel so a reflexive Enter never applies batch updates. */}
            <Button autoFocus variant="outlined" disabled={busy} onClick={onClose}>
              {t('common:actions.cancel')}
            </Button>
            <DisabledActionTooltip title={confirmDisabledTooltip}>
              <Button
                variant="contained"
                color={effectiveWork.overwriteConflicts ? 'warning' : 'primary'}
                disabled={confirmDisabled}
                loading={busy}
                loadingPosition="start"
                data-testid="bulk-library-confirm-button"
                onClick={() => void handleApply()}
              >
                <span>
                  {busy
                    ? t('library.bulkUpdate.applying')
                    : unknownOutcome
                      ? t('library.bulkUpdate.retry')
                      : t('library.bulkUpdate.confirm')}
                </span>
              </Button>
            </DisabledActionTooltip>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
