import { useEffect, useId, useMemo, useState, type RefObject } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  FormControlLabel,
  FormHelperText,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import PushPinIcon from '@mui/icons-material/PushPin';
import PushPinOutlinedIcon from '@mui/icons-material/PushPinOutlined';
import type { SvgIconComponent } from '@mui/icons-material';
import type { Theme } from '@mui/material/styles';
import type { TFunction } from 'i18next';
import { useTranslation } from '../i18n';
import { FALLBACK_LANGUAGE, getLanguageDisplayName, normalizeLanguageTag } from '../i18n/languages';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { RichTextViewer } from '../components/data-grid/RichTextViewer';
import type { PublicCropModeratorNote, PublicCropSyncFieldChange } from '../api/types';
import { comparedGrowthDurationTypes } from './growthDurations';
import { ModeratorGeneralNotesBox } from '../crop-library/components/ModeratorGeneralNotesBox';
import {
  formatPublicCropValueInFormUnits,
  getPublicCropFormUnitFieldLabel,
  type PublicCropValues,
} from '../crop-library/components/publicCropLibrary/formatters';
import {
  buildUniformSyncChoices,
  canKeepSyncFieldLocally,
  countReplacedOwnSyncValues,
  getDefaultSyncChoice,
  getDefaultTargetNotesLanguage,
  getSyncPinBlockedReasonKey,
  getSyncPullBlockedReasonKey,
  getSyncPushBlockedReasonKey,
  isPullBlocked,
  splitSyncChoices,
  type PublicCropSyncChoice,
  type PublicCropSyncChoices,
} from './publicCropSync';
import { comparisonSides } from './cropMeasurements';
import { useMeasurements } from '../hooks/useMeasurements';
import type { Measurements } from '../utils/measurements';
import { wholeWordWrapSx } from '../components/text/wholeWordWrapStyles';
import { syncColumnAccent, syncColumnTextColor, syncColumnTint } from './publicCropSyncStyles';
import { MarkedRichText } from './MarkedRichText';
import type { NoteChangeMarkup } from './noteChangeMarkup';
import { compareNotes, type NoteSideChanges } from './noteComparison';
import { useChangeExcerpt } from './useChangeExcerpt';
import { useContributorTrustEnabled } from '../crop-library/contributorTrust';

interface PublicCropSyncPanelProps {
  /** Null while the differences are loading. */
  changes: PublicCropSyncFieldChange[] | null;
  /** General moderator notes from declined contributions, shown once above the list (#3361). */
  moderatorNotes?: readonly PublicCropModeratorNote[];
  choices: PublicCropSyncChoices;
  unresolvedFields?: ReadonlySet<string>;
  showUnresolvedErrors?: boolean;
  containerRef?: RefObject<HTMLDivElement | null>;
  onChoicesChange: (choices: PublicCropSyncChoices) => void;
  /** The user's library contributions are queued for moderation. */
  requiresModeration: boolean;
  loadError?: string;
  disabled?: boolean;
  /** The crop's other values, which can name the unit of a changed value. */
  cropValues?: PublicCropValues;
  /**
   * The crop does not exist yet (link on create): "mine" keeps the value in
   * the new crop instead of writing it into the entry right away.
   */
  keepMineLocally?: boolean;
  /**
   * Offer the third choice "Nur lokal" (pin the value, do not share it). Only
   * the sync of an already linked crop does; the column headings then also
   * name the direction of each choice.
   */
  allowLocal?: boolean;
  /**
   * Contributing on an already-linked crop ("Zur Bibliothek beitragen", #3365):
   * differing own values default to sharing (or "Nur lokal" when not shareable).
   */
  preferOwnValues?: boolean;
  /** Parent linking offers the library value and one choice to keep the project value. */
  libraryOrOwn?: boolean;
  /**
   * Offer "Meine Kultur" (write the project value into the entry). `false`
   * leaves the library and "Nur lokal" columns, for a flow where the library
   * entry is not edited, such as reviewing a newer library version. Only
   * meaningful together with `allowLocal`.
   */
  allowShare?: boolean;
  /** Replaces the computed summary sentence; `null` shows none. */
  summary?: string | null;
  /** Stored language of the crop's notes when imported from or shared with the library (#3069). */
  notesLanguageCode?: string;
  /** Selected target language for sharing fallback notes (#3069). */
  targetNotesLanguageCode?: string;
  /** Updates the selected target language for sharing fallback notes (#3069). */
  onTargetNotesLanguageCodeChange?: (languageCode: string) => void;
}

/** Fields whose value is free-form Markdown and may need a collapse toggle when long. */
const RICH_TEXT_SYNC_FIELDS = new Set(['notes']);
const isRichTextSyncField = (field: string): boolean => RICH_TEXT_SYNC_FIELDS.has(field);

const COLLAPSED_LINE_CLAMP = 4;
/** No column shows this many characters in the clamped lines. */
const BEYOND_CLAMP_OFFSET = 600;

const SHORT_VIEWPORT_QUERY = '@media (max-height: 599.95px)';

const ROW_SX = {
  display: 'flex',
  flexDirection: 'column',
  gap: 0.5,
  px: 1,
  py: 1,
  borderTop: '1px solid',
  borderColor: 'divider',
  // The sticky heading row already draws the line above the first row.
  '&:first-of-type': { borderTop: 0 },
} as const;

const VALUE_COLUMNS_SX = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  columnGap: 1.5,
  rowGap: 0.5,
} as const;

const THREE_VALUE_COLUMNS_SX = {
  ...VALUE_COLUMNS_SX,
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  columnGap: { xs: 0.5, sm: 1 },
} as const;

/** A list indent would leave a phone's narrow column almost no text, so markers sit in the line there. */
const VALUE_LIST_SX = {
  '&& ul, && ol': { pl: { xs: 0, sm: 3 }, listStylePosition: { xs: 'inside', sm: 'outside' } },
} as const;

const CLAMPED_VALUE_SX = {
  display: '-webkit-box',
  WebkitLineClamp: COLLAPSED_LINE_CLAMP,
  WebkitBoxOrient: 'vertical',
  overflow: 'hidden',
} as const;

/**
 * Fades the last clamped line out. A mask rather than a paper-coloured
 * overlay, so the fade also works on the tinted background of a chosen value.
 */
const FADED_VALUE_SX = {
  maskImage: 'linear-gradient(to bottom, black 60%, transparent)',
} as const;

interface SyncValueColumnProps {
  field: string;
  side: PublicCropSyncChoice;
  value: unknown;
  isRichText: boolean;
  expanded: boolean;
  onTruncatedChange: (truncated: boolean) => void;
  t: TFunction;
  measurements: Measurements;
  /** Values of the same crop and side, which can name the unit. */
  values?: PublicCropValues;
  /** The changed words of a note. */
  markup?: NoteChangeMarkup;
}

/**
 * One value column of a diff row. Plain fields render through
 * `formatPublicCropValueInFormUnits` (the crop form's units, the UI locale).
 * Rich-text fields render as Markdown. These and structured plant-health values clamp to
 * `COLLAPSED_LINE_CLAMP` lines; truncation is measured via
 * `scrollHeight`/`clientHeight` (the same technique as `OverflowTooltip`), and
 * only while collapsed — once expanded the clamp is removed, so measuring
 * would always report "not truncated" and could hide the collapse control.
 */
function SyncValueColumn({ field, side, value, isRichText, expanded, onTruncatedChange, t, measurements, values, markup }: SyncValueColumnProps) {
  const excerptStart = markup?.excerptStart ?? 0;
  const [measureElement, setMeasureElement] = useState<HTMLDivElement | null>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  useEffect(() => {
    if (!measureElement || expanded) {
      return undefined;
    }
    const measure = () => {
      const truncated = measureElement.scrollHeight > measureElement.clientHeight + 1;
      setIsTruncated(truncated);
      onTruncatedChange(truncated);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return undefined;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(measureElement);
    return () => observer.disconnect();
  }, [measureElement, expanded, excerptStart, onTruncatedChange]);

  if (!isRichText && field !== 'plant_health') {
    return (
      <Typography variant="body2" sx={wholeWordWrapSx}>
        {formatPublicCropValueInFormUnits(field, value, t, measurements, values)}
      </Typography>
    );
  }

  const text = value === null || value === undefined || value === '' ? '' : String(value);

  return (
    <Box sx={{ position: 'relative' }}>
      <Box
        ref={setMeasureElement}
        data-testid={`public-crop-sync-value-content-${side}-${field}`}
        data-clamped-value
        sx={{ ...VALUE_LIST_SX, ...(expanded ? {} : { ...CLAMPED_VALUE_SX, ...(isTruncated ? FADED_VALUE_SX : {}) }) }}
      >
        {markup ? (
          <MarkedRichText value={text} markup={markup} tint={(theme) => syncColumnAccent(theme, side)} />
        ) : isRichText ? <RichTextViewer value={text} emptyLabel={t('library.publishWizard.comparison.empty')} /> : (
          <Typography variant="body2" sx={wholeWordWrapSx}>
            {formatPublicCropValueInFormUnits(field, value, t, measurements, values)}
          </Typography>
        )}
      </Box>
    </Box>
  );
}

const SYNC_CHOICES: PublicCropSyncChoice[] = ['library', 'mine', 'local'];

/**
 * A value is the choice. Unchosen: thin neutral frame, primary text, hover in
 * the column tint — so it reads as clickable. Chosen: frame, tint and check
 * mark in the column colour, built the same way in every column.
 */
const OPTION_SX = {
  position: 'relative',
  display: 'flex',
  alignItems: 'flex-start',
  gap: 0.75,
  minWidth: 0,
  // Fills the tooltip wrapper of an option that cannot be chosen (a flex box).
  flexGrow: 1,
  px: 1,
  py: 0.75,
  border: '1px solid',
  borderColor: 'divider',
  borderRadius: 1,
  cursor: 'pointer',
  color: 'text.primary',
  transition: (theme: Theme) => theme.transitions.create(['background-color', 'border-color']),
  ...Object.fromEntries(SYNC_CHOICES.map((choice) => [
    `&[data-choice="${choice}"]`,
    {
      '&:hover': { bgcolor: (theme: Theme) => syncColumnTint(theme, choice, theme.palette.action.hoverOpacity) },
      '&:has(input:focus-visible)': {
        outline: '2px solid',
        outlineColor: (theme: Theme) => syncColumnTextColor(theme, choice),
        outlineOffset: 1,
      },
      '&[data-selected="true"]': {
        borderColor: (theme: Theme) => syncColumnAccent(theme, choice),
        bgcolor: (theme: Theme) => syncColumnTint(theme, choice),
      },
      '& [data-check-slot]': { color: (theme: Theme) => syncColumnTextColor(theme, choice) },
    },
  ])),
  '&[data-disabled="true"]': {
    cursor: 'default',
    color: 'text.disabled',
    '&:hover': { bgcolor: 'transparent' },
  },
} as const;

/** Hides the native radio visually while keeping it focusable and announced. */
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

/** Keeps the value aligned whether or not the check mark is shown. */
const CHECK_SLOT_SX = {
  display: 'inline-flex',
  flexShrink: 0,
  width: '1rem',
  mt: 0.25,
} as const;

/** Mirrors `OPTION_SX` spacing so a heading lines up with the values below it. */
const COLUMN_HEADING_SX = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: 0.75,
  minWidth: 0,
  px: 1,
  border: '1px solid',
  borderColor: 'transparent',
} as const;

const COLUMN_HEADING_CONTENT_SX = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  minWidth: 0,
} as const;

interface SyncColumnHeadingProps {
  column: PublicCropSyncChoice;
  label: string;
  actionLabel: string;
  disabled: boolean;
  onAction: () => void;
  /** Direction icon and short description, shown when the panel offers three choices. */
  icon?: SvgIconComponent;
  description?: string;
  testId?: string;
}

function SyncColumnHeading({
  column,
  label,
  actionLabel,
  disabled,
  onAction,
  icon: Icon,
  description,
  testId,
}: SyncColumnHeadingProps) {
  // Three narrow columns on a phone: the icon moves in front of the label
  // (no check-mark slot) and text wraps instead of running into the next column.
  const compact = Boolean(description);
  const columnTextColor = (theme: Theme) => syncColumnTextColor(theme, column);
  return (
    <Box
      sx={compact ? { ...COLUMN_HEADING_SX, px: { xs: 0.5, sm: 1 }, gap: { xs: 0, sm: 0.75 } } : COLUMN_HEADING_SX}
      data-testid={testId}
      data-column={column}
    >
      <Box
        component="span"
        aria-hidden
        sx={{
          ...CHECK_SLOT_SX,
          width: 'auto',
          mt: 0,
          color: columnTextColor,
          ...(compact ? { display: { xs: 'none', sm: 'inline-flex' } } : {}),
        }}
      >
        {Icon ? <Icon fontSize="small" /> : null}
      </Box>
      <Box sx={{ ...COLUMN_HEADING_CONTENT_SX, ...(compact ? { overflowWrap: 'anywhere', hyphens: 'auto' } : {}) }}>
        <Typography
          variant="subtitle2"
          component="span"
          data-testid={testId ? `${testId}-title` : undefined}
          sx={{ color: columnTextColor, lineHeight: 1.3, fontSize: compact ? { xs: '0.8125rem', sm: undefined } : undefined }}
        >
          {Icon && compact ? (
            <Icon aria-hidden fontSize="small" sx={{ display: { xs: 'inline-block', sm: 'none' }, verticalAlign: 'text-bottom', mr: 0.25 }} />
          ) : null}
          {label}
        </Typography>
        {description ? (
          <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1.3 }}>
            {description}
          </Typography>
        ) : null}
        <Button
          size="small"
          variant="text"
          disabled={disabled}
          sx={{
            minWidth: 0,
            minHeight: (theme) => theme.spacing(5),
            px: 0.5,
            ml: -0.5,
            mt: 0.25,
            textAlign: 'left',
            color: columnTextColor,
            '&:hover': { bgcolor: (theme) => syncColumnTint(theme, column, theme.palette.action.hoverOpacity) },
            ...(compact ? { fontSize: { xs: '0.75rem', sm: undefined }, lineHeight: { xs: 1.25, sm: undefined } } : {}),
          }}
          onClick={onAction}
        >
          {actionLabel}
        </Button>
      </Box>
    </Box>
  );
}

interface SyncOptionProps {
  name: string;
  value: PublicCropSyncChoice;
  checked: boolean;
  disabled: boolean;
  label: string;
  onSelect: () => void;
  children: ReactNode;
}

/**
 * One side of a diff row: the value itself is the choice. A visually hidden
 * native radio carries focus, keyboard (arrow keys within the row) and the
 * accessible name; the surrounding box only adds the larger click target.
 * Clicks on links inside a Markdown value open the link without switching
 * sides.
 */
function SyncOption({ name, value, checked, disabled, label, onSelect, children }: SyncOptionProps) {
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (disabled || checked) return;
    if (event.target instanceof Element && event.target.closest('a, input, button')) return;
    onSelect();
  };

  return (
    <Box
      sx={OPTION_SX}
      data-selected={checked}
      data-disabled={disabled}
      data-choice={value}
      data-testid={`public-crop-sync-option-${value}-${name}`}
      onClick={handleClick}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={onSelect}
        style={VISUALLY_HIDDEN_STYLE}
      />
      <Box component="span" aria-hidden data-check-slot sx={CHECK_SLOT_SX}>
        {checked ? <CheckCircleIcon sx={{ fontSize: '1rem' }} /> : null}
      </Box>
      <Box sx={{ minWidth: 0, flex: 1 }}>{children}</Box>
    </Box>
  );
}

interface SyncFieldRowProps {
  change: PublicCropSyncFieldChange;
  choice: PublicCropSyncChoice | undefined;
  disabled: boolean;
  allowLocal: boolean;
  allowShare: boolean;
  keepMineLocally: boolean;
  libraryOrOwn: boolean;
  /** Shared values of this field go to review although the user's other values publish directly (#2419). */
  showsReviewHint: boolean;
  /** Shared values of this field publish directly because nobody else uses the own entry (#2578). */
  showsOwnUnusedHint: boolean;
  t: TFunction;
  measurements: Measurements;
  localValues: PublicCropValues;
  libraryValues: PublicCropValues;
  showError?: boolean;
  onChoiceChange: (choice: PublicCropSyncChoice) => void;
  uiLanguage: string;
  loadedNotesLanguageCode?: string;
  targetNotesLanguageCode?: string;
  onTargetNotesLanguageCodeChange?: (languageCode: string) => void;
}

function SyncFieldRow({
  change, choice, disabled, allowLocal, allowShare, keepMineLocally, libraryOrOwn,
  showsReviewHint, showsOwnUnusedHint, t, measurements, localValues, libraryValues, showError = false, onChoiceChange,
  uiLanguage, loadedNotesLanguageCode, targetNotesLanguageCode, onTargetNotesLanguageCodeChange,
}: SyncFieldRowProps) {
  const label = getPublicCropFormUnitFieldLabel(
    change.field, t, measurements, comparedGrowthDurationTypes(localValues, libraryValues),
  );
  const isRichText = isRichTextSyncField(change.field);
  const [expanded, setExpanded] = useState(false);
  const [libraryTruncated, setLibraryTruncated] = useState(false);
  const [mineTruncated, setMineTruncated] = useState(false);
  const libraryIsNewer = !allowShare;
  const isNotes = change.field === 'notes';
  // Sharing as an additional language version replaces nothing, so nothing is compared (#3445).
  const addsLanguageVersion = isNotes && allowShare && !keepMineLocally && !libraryOrOwn
    && Boolean(loadedNotesLanguageCode) && loadedNotesLanguageCode !== uiLanguage
    && (targetNotesLanguageCode || getDefaultTargetNotesLanguage({
      loadedText: change.public_value,
      editedText: change.local_value,
      loadedLanguageCode: loadedNotesLanguageCode ?? '',
      uiLanguageCode: uiLanguage,
    })) !== loadedNotesLanguageCode;
  const comparison = useMemo(
    () => (isNotes && !addsLanguageVersion
      ? compareNotes(change.public_value, change.local_value, libraryIsNewer)
      : null),
    [isNotes, addsLanguageVersion, change.public_value, change.local_value, libraryIsNewer],
  );
  const firstChange = comparison?.own?.anchor ?? 0;
  const { rowRef, excerptStep } = useChangeExcerpt(comparison, expanded, firstChange > BEYOND_CLAMP_OFFSET ? 1 : 0);
  const markupFor = (changes: NoteSideChanges | null | undefined): NoteChangeMarkup | undefined => changes ? {
    kind: changes.kind,
    ranges: changes.ranges,
    anchor: changes.anchor,
    excerptStart: excerptStep > 0 && !expanded ? changes.excerptStarts[excerptStep - 1] : 0,
    labels: {
      start: t(`textChanges.${changes.kind}Start`),
      end: t(`textChanges.${changes.kind}End`),
      omitted: t('textChanges.omitted'),
    },
  } : undefined;
  const showExpandToggle = (isRichText || change.field === 'plant_health')
    && (libraryTruncated || mineTruncated || excerptStep > 0);

  const radioId = useId();
  const errorId = `${radioId}-error`;
  const radioName = `public-crop-sync-${change.field}-${radioId}`;
  const libraryValue = (
    <SyncValueColumn
      field={change.field}
      side="library"
      value={change.public_value}
      isRichText={isRichText}
      expanded={expanded}
      onTruncatedChange={setLibraryTruncated}
      t={t}
      measurements={measurements}
      values={libraryValues}
      markup={markupFor(comparison?.library)}
    />
  );
  const mineValue = (
    <SyncValueColumn
      field={change.field}
      side="mine"
      value={change.local_value}
      isRichText={isRichText}
      expanded={expanded}
      onTruncatedChange={setMineTruncated}
      t={t}
      measurements={measurements}
      values={localValues}
      markup={markupFor(comparison?.own)}
    />
  );
  const mineOption = (
    <SyncOption
      name={radioName}
      value="mine"
      checked={choice === 'mine'}
      disabled={disabled || !change.pushable}
      label={t(keepMineLocally ? 'library.linkExisting.keepLocal' : change.not_accepted ? 'library.sync.proposeAgain' : 'library.sync.chooseMine')}
      onSelect={() => onChoiceChange('mine')}
    >
      {mineValue}
      {change.not_accepted && !keepMineLocally ? (
        <Typography variant="caption" color="text.secondary" component="div" aria-hidden sx={wholeWordWrapSx}>
          {t('library.sync.proposeAgain')}
        </Typography>
      ) : null}
    </SyncOption>
  );
  const canKeepLocally = canKeepSyncFieldLocally(change);
  const pullBlocked = isPullBlocked(change);
  const showPin = allowLocal && (!libraryOrOwn || canKeepLocally);
  const showMine = allowShare && (!libraryOrOwn || !showPin);
  const pinBlockedReasonKey = getSyncPinBlockedReasonKey(change);
  const pushBlockedReasonKey = getSyncPushBlockedReasonKey(change);
  const pullBlockedReasonKey = getSyncPullBlockedReasonKey(change);
  const libraryOption = (
    <SyncOption
      name={radioName}
      value="library"
      checked={choice === 'library' && !pullBlocked}
      disabled={disabled || pullBlocked}
      label={t(keepMineLocally ? 'library.linkExisting.takeLibrary' : 'library.sync.chooseLibrary')}
      onSelect={() => onChoiceChange('library')}
    >
      {libraryValue}
    </SyncOption>
  );
  const localOption = showPin ? (
    <SyncOption
      name={radioName}
      value="local"
      checked={choice === 'local'}
      disabled={disabled || !canKeepLocally}
      label={t(libraryOrOwn ? 'library.linkExisting.keepLocal' : 'library.sync.chooseLocal')}
      onSelect={() => onChoiceChange('local')}
    >
      <SyncValueColumn
        field={change.field}
        side="local"
        value={change.local_value}
        isRichText={isRichText}
        expanded={expanded}
        onTruncatedChange={setMineTruncated}
        t={t}
        measurements={measurements}
        values={localValues}
        markup={markupFor(comparison?.own)}
      />
    </SyncOption>
  ) : null;

  return (
    <Box
      sx={ROW_SX}
      data-testid={`public-crop-sync-row-${change.field}`}
      data-invalid-scroll-target={showError ? 'true' : undefined}
    >
      <Typography component="dt" variant="body2" sx={{ fontWeight: 600, color: showError ? 'error.main' : 'text.primary' }}>
        {label}
        {allowLocal && change.pinned ? (
          <Typography
            component="span"
            variant="caption"
            data-testid={`public-crop-sync-pinned-hint-${change.field}`}
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.25, ml: 1, color: 'libraryLocal.main', fontWeight: 400 }}
          >
            <PushPinIcon aria-hidden sx={{ fontSize: '0.875rem' }} />
            {t('library.sync.previouslyPinned')}
          </Typography>
        ) : null}
        {change.not_accepted ? (
          <Typography
            component="span"
            variant="caption"
            color="text.secondary"
            data-testid={`public-crop-sync-not-accepted-hint-${change.field}`}
            sx={{ ml: 1, fontWeight: 400 }}
          >
            {t('library.sync.notAccepted')}
          </Typography>
        ) : null}
        {change.local_inherited ? (
          <Typography
            component="span"
            variant="caption"
            color="text.secondary"
            data-testid={`public-crop-sync-inherited-hint-${change.field}`}
            sx={{ ml: 1, fontWeight: 400 }}
          >
            {t('library.sync.inheritedFromCrop')}
          </Typography>
        ) : null}
        {showsReviewHint && choice === 'mine' ? (
          <Typography
            component="span"
            variant="caption"
            color="text.secondary"
            data-testid={`public-crop-sync-review-hint-${change.field}`}
            sx={{ ml: 1, fontWeight: 400 }}
          >
            {t('library.sync.goesToReview')}
          </Typography>
        ) : null}
        {showsOwnUnusedHint && choice === 'mine' ? (
          <Typography
            component="span"
            variant="caption"
            color="text.secondary"
            data-testid={`public-crop-sync-own-unused-hint-${change.field}`}
            sx={{ ml: 1, fontWeight: 400 }}
          >
            {t('library.sync.ownUnusedEntryHint')}
          </Typography>
        ) : null}
      </Typography>
      {change.moderator_note ? (
        <Typography
          component="dd"
          variant="body2"
          color="text.secondary"
          data-testid={`public-crop-sync-moderator-note-${change.field}`}
          sx={{ ...wholeWordWrapSx, m: 0, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}
        >
          {t('library.sync.moderatorNote', { note: change.moderator_note })}
        </Typography>
      ) : null}
      <Box
        ref={rowRef}
        component="dd"
        role="radiogroup"
        aria-label={t('library.sync.choiceAriaLabel', { field: label })}
        aria-invalid={showError ? 'true' : undefined}
        aria-describedby={showError ? errorId : undefined}
        sx={{ ...(allowLocal && allowShare && !libraryOrOwn ? THREE_VALUE_COLUMNS_SX : VALUE_COLUMNS_SX), m: 0 }}
      >
        {pullBlockedReasonKey ? (
          <DisabledActionTooltip fullWidth title={t(pullBlockedReasonKey)}>
            {libraryOption}
          </DisabledActionTooltip>
        ) : libraryOption}
        {showMine && (pushBlockedReasonKey ? (
          <DisabledActionTooltip fullWidth title={t(pushBlockedReasonKey)}>
            {mineOption}
          </DisabledActionTooltip>
        ) : mineOption)}
        {localOption && pinBlockedReasonKey ? (
          <DisabledActionTooltip fullWidth title={t(pinBlockedReasonKey)}>
            {localOption}
          </DisabledActionTooltip>
        ) : localOption}
      </Box>
      {comparison?.hint ? (
        <Typography
          component="dd"
          variant="caption"
          color="text.secondary"
          sx={{ m: 0 }}
          data-testid="public-crop-sync-notes-difference"
        >
          {t(comparison.hint === 'same-words' ? 'textChanges.sameWords' : 'textChanges.tooLarge')}
        </Typography>
      ) : null}
      {pullBlockedReasonKey ? (
        <Typography
          component="dd"
          variant="caption"
          sx={{ m: 0, color: 'warning.dark' }}
          data-testid={`public-crop-sync-pull-blocked-hint-${change.field}`}
        >
          {t(pullBlockedReasonKey)}
        </Typography>
      ) : null}
      {showError ? (
        <FormHelperText id={errorId} error component="dd" sx={{ m: 0 }}>
          {t('library.batchImport.chooseValueRequired')}
        </FormHelperText>
      ) : null}
      {change.field === 'notes'
        && choice === 'mine'
        && allowShare
        && !keepMineLocally
        && !libraryOrOwn
        && loadedNotesLanguageCode
        && loadedNotesLanguageCode !== uiLanguage ? (
          <RadioGroup
            row
            name={`${radioName}-notes-language`}
            aria-label={t('library.sync.notesLanguageAriaLabel')}
            value={targetNotesLanguageCode || getDefaultTargetNotesLanguage({
              loadedText: change.public_value,
              editedText: change.local_value,
              loadedLanguageCode: loadedNotesLanguageCode,
              uiLanguageCode: uiLanguage,
            })}
            onChange={(event) => onTargetNotesLanguageCodeChange?.(event.target.value)}
            data-testid="public-crop-sync-notes-language-choice"
            sx={{
              m: 0,
              mt: 0.5,
              columnGap: 2,
              rowGap: 0.25,
              '& .MuiFormControlLabel-root': {
                m: 0,
                minHeight: 36,
              },
              '& .MuiFormControlLabel-label': {
                fontSize: '0.875rem',
                overflowWrap: 'anywhere',
              },
            }}
          >
            <FormControlLabel
              value={uiLanguage}
              disabled={disabled}
              control={<Radio size="small" sx={{ p: 0.75 }} />}
              label={t('library.sync.notesLanguageAdd', {
                language: getLanguageDisplayName(uiLanguage, uiLanguage),
              })}
              data-testid="public-crop-sync-notes-language-add"
            />
            <FormControlLabel
              value={loadedNotesLanguageCode}
              disabled={disabled}
              control={<Radio size="small" sx={{ p: 0.75 }} />}
              label={t('library.sync.notesLanguageImprove', {
                language: getLanguageDisplayName(loadedNotesLanguageCode, uiLanguage),
              })}
              data-testid="public-crop-sync-notes-language-improve"
            />
          </RadioGroup>
        ) : null}
      {change.field === 'companions' ? (
        // Neighbours are rows of their own: taking the library's list replaces
        // them, and a shared pair it drops leaves the other Kultur too.
        <Typography
          component="dd"
          variant="caption"
          color="text.secondary"
          sx={{ m: 0 }}
          data-testid="public-crop-sync-companions-hint"
        >
          {t('companions.syncReplaceHint')}
        </Typography>
      ) : null}
      {showExpandToggle ? (
        <Box component="dd" sx={{ m: 0 }}>
          {/* Neutral: the only colours in the panel are the three column colours. */}
          <Button
            size="small"
            color="inherit"
            sx={{ color: 'text.secondary' }}
            onClick={() => setExpanded((previous) => !previous)}
            data-testid={`public-crop-sync-toggle-${change.field}`}
          >
            {expanded ? t('library.sync.showLessValue') : t('library.sync.showFullValue')}
          </Button>
        </Box>
      ) : null}
    </Box>
  );
}

/**
 * Field-by-field sync between a crop and a public library entry, shared by
 * the link confirmation and the "Bibliothek aktualisieren" flow of the
 * publishing wizard. Every differing field gets one row whose values are the
 * choice itself — two (library / mine), or three with "Nur lokal" for the sync
 * of a linked crop (`allowLocal`), where already pinned fields are listed too
 * so they can be released; see `publicCropSync.ts` for the preselection rules.
 */
export function PublicCropSyncPanel({
  changes,
  moderatorNotes,
  choices,
  unresolvedFields,
  showUnresolvedErrors = false,
  containerRef,
  onChoicesChange,
  requiresModeration,
  loadError,
  cropValues,
  disabled = false,
  keepMineLocally = false,
  allowLocal = false,
  preferOwnValues = false,
  libraryOrOwn = false,
  allowShare = true,
  summary: summaryOverride,
  notesLanguageCode,
  targetNotesLanguageCode,
  onTargetNotesLanguageCodeChange,
}: PublicCropSyncPanelProps) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const contributorTrustEnabled = useContributorTrustEnabled();
  const measurements = useMeasurements();
  const uiLanguage = normalizeLanguageTag(i18n?.resolvedLanguage ?? i18n?.language) ?? FALLBACK_LANGUAGE;
  const loadedNotesLanguageCode = normalizeLanguageTag(notesLanguageCode) ?? '';

  if (loadError) {
    return <Alert severity="error">{loadError}</Alert>;
  }
  if (changes === null) {
    return (
      <Stack direction="row" spacing={1} role="status" sx={{ alignItems: 'center' }}>
        <CircularProgress color="inherit" size={16} aria-hidden />
        <Typography variant="body2" color="text.secondary">{t('library.sync.loading')}</Typography>
      </Stack>
    );
  }
  if (changes.length === 0) {
    return <Alert severity="info">{t('library.sync.noChanges')}</Alert>;
  }

  const visibleFieldSet = new Set(changes.map((change) => change.field));
  const notAcceptedCount = changes.filter((change) => change.not_accepted).length;

  const { local: localValues, library: libraryValues } = comparisonSides(changes, cropValues);
  const choiceOptions = { allowLocal, preferOwnValues };
  const resolvedChanges = unresolvedFields ? changes.filter(change => !unresolvedFields.has(change.field)) : changes;
  const { pullFields, pushFields, pinFields } = splitSyncChoices(resolvedChanges, choices, choiceOptions);
  const setChoice = (field: string, choice: PublicCropSyncChoice) => {
    onChoicesChange({ ...choices, [field]: choice });
  };
  const showsReviewHints = contributorTrustEnabled && !keepMineLocally && !requiresModeration;
  const reviewedPushCount = showsReviewHints
    ? pushFields.filter(field => changes.find(change => change.field === field)?.requires_review_for_push).length
    : 0;
  const mineSummary = () => {
    if (keepMineLocally) return t('library.sync.summaryKeep', { count: pushFields.length });
    if (requiresModeration || reviewedPushCount === pushFields.length) {
      return t('library.sync.summaryPropose', { count: pushFields.length });
    }
    if (reviewedPushCount > 0) {
      return t('library.sync.summaryPushMixed', { count: pushFields.length, review: reviewedPushCount });
    }
    return t('library.sync.summaryPush', { count: pushFields.length });
  };
  const showsMineColumn = allowShare && !libraryOrOwn;
  const skippedPullCount = resolvedChanges.filter((change) => {
    if (!isPullBlocked(change)) return false;
    const choice = choices[change.field] ?? getDefaultSyncChoice(change, choiceOptions);
    const pinnedLocally = choice === 'local' && allowLocal && canKeepSyncFieldLocally(change);
    const pushedToLibrary = choice === 'mine' && change.pushable;
    return !pinnedLocally && !pushedToLibrary;
  }).length;
  const replacedOwnCount = countReplacedOwnSyncValues(resolvedChanges, pullFields);
  const pullBasePart = pullFields.length ? t('library.sync.summaryPull', { count: pullFields.length }) : null;
  const pullPart = pullBasePart && replacedOwnCount > 0
    ? t('library.publicUpdate.summaryApplyWithOwn', {
      apply: pullBasePart,
      own: t('library.publicUpdate.summaryReplacesOwn', { count: replacedOwnCount }),
    })
    : pullBasePart;
  const summaryParts = [
    pullPart,
    pushFields.length ? mineSummary() : null,
    pinFields.length ? t('library.sync.summaryLocal', { count: pinFields.length }) : null,
    skippedPullCount ? t('library.sync.summarySkippedPull', { count: skippedPullCount }) : null,
  ].filter((part): part is string => part !== null);
  const summary = replacedOwnCount > 0
    ? summaryParts.map((part) => t('library.sync.summarySingle', { part })).join(' ')
    : summaryParts.length >= 4
      ? t('library.sync.summarySingle', { part: summaryParts.join(', ') })
      : summaryParts.length === 3
        ? t('library.sync.summaryThree', { first: summaryParts[0], second: summaryParts[1], third: summaryParts[2] })
        : summaryParts.length === 2
          ? t('library.sync.summaryBoth', { pull: summaryParts[0], push: summaryParts[1] })
          : summaryParts.length === 1
            ? t('library.sync.summarySingle', { part: summaryParts[0] })
            : '';
  const shownSummary = summaryOverride === undefined ? summary : summaryOverride;

  const setAll = (choice: PublicCropSyncChoice) => onChoicesChange(buildUniformSyncChoices(changes, choice));
  const keepOwnValues = () => onChoicesChange(Object.fromEntries(changes.flatMap<[string, PublicCropSyncChoice]>(change => {
    if (canKeepSyncFieldLocally(change)) return [[change.field, 'local']];
    if (change.pushable) return [[change.field, 'mine']];
    return unresolvedFields?.has(change.field) ? [] : [[change.field, 'library']];
  })));

  return (
    <Stack ref={containerRef} spacing={1}>
      <ModeratorGeneralNotesBox
        notes={moderatorNotes}
        visibleFields={visibleFieldSet}
        markedCount={notAcceptedCount}
        heading={t('library.contributions.moderatorCommentLabel')}
        formatFieldLabel={(field) => getPublicCropFormUnitFieldLabel(
          field, t, measurements, comparedGrowthDurationTypes(localValues, libraryValues),
        )}
        containerTestId="public-crop-sync-general-notes"
        entryTestIdPrefix="public-crop-sync-general-note"
      />
      <Box
        aria-label={t('library.sync.ariaLabel')}
        // `clip`, not `hidden`: it rounds the corners without becoming a scroll
        // container, so the sticky heading row sticks to the dialog's scroll area.
        sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'clip' }}
      >
        <Box
          data-testid="public-crop-sync-headings"
          sx={{
            ...(allowLocal && showsMineColumn ? THREE_VALUE_COLUMNS_SX : VALUE_COLUMNS_SX),
            px: allowLocal ? { xs: 0.5, sm: 1 } : 1,
            py: 0.75,
            position: 'sticky',
            [SHORT_VIEWPORT_QUERY]: { position: 'static' },
            // Sticky offsets count from inside the dialog content's padding;
            // pull the row up by that padding (theme: 12px after a title) so
            // no row shows through above it.
            top: (theme) => theme.spacing(-1.5),
            zIndex: 1,
            // Opaque, so rows scrolling underneath do not show through.
            bgcolor: 'background.paper',
            backgroundImage: (theme) => `linear-gradient(${theme.palette.action.hover}, ${theme.palette.action.hover})`,
            borderBottom: '1px solid',
            borderColor: 'divider',
          }}
        >
          <SyncColumnHeading
            column="library"
            label={t(keepMineLocally ? 'library.linkExisting.takeLibrary' : 'library.sync.columnLibrary')}
            actionLabel={t('library.sync.allLibrary')}
            disabled={disabled}
            onAction={() => setAll('library')}
            {...(allowLocal ? {
              icon: ArrowDownwardIcon,
              description: t('library.sync.columnLibraryDescription'),
              testId: 'public-crop-sync-heading-library',
            } : {})}
          />
          {showsMineColumn && <SyncColumnHeading
            column="mine"
            label={t(keepMineLocally ? 'library.linkExisting.keepLocal' : 'library.sync.columnMine')}
            actionLabel={t(allowLocal && !keepMineLocally ? 'library.sync.allShare' : 'library.sync.allMine')}
            disabled={disabled}
            onAction={() => setAll('mine')}
            {...(allowLocal ? {
              ...(keepMineLocally ? {} : { icon: ArrowUpwardIcon }),
              description: t(keepMineLocally ? 'library.linkExisting.keepLocalDescription' : 'library.sync.columnMineDescription'),
              testId: 'public-crop-sync-heading-mine',
            } : {})}
          />}
          {allowLocal ? (
            <SyncColumnHeading
              column="local"
              label={t(libraryOrOwn ? 'library.linkExisting.keepLocal' : 'library.sync.columnLocal')}
              actionLabel={t(libraryOrOwn ? 'library.sync.allMine' : 'library.sync.allLocal')}
              disabled={disabled}
              onAction={libraryOrOwn ? keepOwnValues : () => setAll('local')}
              icon={PushPinOutlinedIcon}
              description={t(libraryOrOwn ? 'library.linkExisting.keepLocalDescription' : 'library.sync.columnLocalDescription')}
              testId="public-crop-sync-heading-local"
            />
          ) : null}
        </Box>
        <Box component="dl" sx={{ m: 0 }}>
          {changes.map((change) => (
            <SyncFieldRow
              key={change.field}
              change={change}
              choice={unresolvedFields?.has(change.field) ? undefined : choices[change.field] ?? getDefaultSyncChoice(change, choiceOptions)}
              disabled={disabled}
              allowLocal={allowLocal}
              allowShare={allowShare}
              keepMineLocally={keepMineLocally}
              libraryOrOwn={libraryOrOwn}
              showsReviewHint={showsReviewHints && Boolean(change.requires_review_for_push)}
              showsOwnUnusedHint={showsReviewHints && !change.requires_review_for_push && change.push_live_reason === 'own_unused_entry'}
              t={t}
              measurements={measurements}
              localValues={localValues}
              libraryValues={libraryValues}
              showError={showUnresolvedErrors && Boolean(unresolvedFields?.has(change.field))}
              onChoiceChange={(choice) => setChoice(change.field, choice)}
              uiLanguage={uiLanguage}
              loadedNotesLanguageCode={loadedNotesLanguageCode}
              targetNotesLanguageCode={targetNotesLanguageCode}
              onTargetNotesLanguageCodeChange={onTargetNotesLanguageCodeChange}
            />
          ))}
        </Box>
      </Box>

      {allowLocal && pinFields.length > 0 ? (
        <Alert
          severity="info"
          icon={<PushPinIcon fontSize="inherit" />}
          data-testid="public-crop-sync-local-info"
          sx={{
            bgcolor: (theme) => syncColumnTint(theme, 'local'),
            color: 'text.primary',
            boxShadow: 'none',
            '& .MuiAlert-icon': { color: (theme) => syncColumnTextColor(theme, 'local') },
          }}
        >
          {t('library.sync.localInfo')}
        </Alert>
      ) : null}

      {Boolean(shownSummary) && <Typography
        variant="body2"
        color="text.secondary"
        data-testid="public-crop-sync-summary"
        aria-live="polite"
        sx={{
          ...wholeWordWrapSx,
          // Pinned above the dialog footer while the rows scroll, so the totals
          // stay fully readable. The negative offset (the dialog content's
          // bottom padding, theme: 20px) keeps no row peeking out below it.
          position: 'sticky',
          bottom: (theme) => theme.spacing(-2.5),
          zIndex: 1,
          bgcolor: 'background.paper',
          borderTop: '1px solid',
          borderColor: 'divider',
          pt: 1,
          pb: 2.5,
          mb: -2.5,
          // A phone in landscape has no height to spare next to the sticky
          // heading row: there the totals close the scrolled content instead.
          [SHORT_VIEWPORT_QUERY]: { position: 'static', pb: 0, mb: 0 },
        }}
      >
        {shownSummary}
      </Typography>}
    </Stack>
  );
}
