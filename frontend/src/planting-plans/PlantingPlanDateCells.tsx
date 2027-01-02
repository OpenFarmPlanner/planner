import { memo, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Box, Button, Menu, MenuItem, Stack, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import type { GridRenderCellParams } from '@mui/x-data-grid';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CalendarTodayOutlinedIcon from '@mui/icons-material/CalendarTodayOutlined';
import { extractApiErrorMessage } from '../api/errors';
import { AppTooltip } from '../components/AppTooltip';
import { TOOLBAR_ACTION_MIN_HEIGHT } from '../components/buttons/ResponsiveToolbarAction';
import { DateEditCell } from '../components/data-grid/DateEditCell';
import { UseAsPlannedDateAction } from '../components/planting-plans/RecordPlannedStartAction';
import { buildDialogEditCellKey, useDialogEditCellOpenRequest } from '../components/data-grid/DialogEditCellContext';
import { dismissGridTooltipForEdit, useGridTooltipScope } from '../components/data-grid/gridTooltipState';
import { FullCellTooltip } from '../components/data-grid/FullCellTooltip';
import { CellHint } from '../components/data-grid/CellHint';
import { cellHintUnderlineSx } from '../components/data-grid/styles';
import { parseEditableDateText, toGridDateValue, toIsoDateString } from '../components/data-grid/dateEditCellUtils';
import { typeDateCharacter } from '../components/data-grid/dateTyping';
import { useTranslation } from '../i18n';
import { formatCalendarDate } from '../utils/dateFormat';
import { PlanDateComparisonText } from './PlantingPlanExecutionDates';
import {
  hasInformativeDateComparison, isFutureActualDate, planDateDeviation,
  type ActualPlanDateDraft, type ActualPlanDateDrafts, type PlantingPlanDateComparison, type PlantingPlanDateMode,
} from './plantingPlanActualDates';
import { formatDateToAPI } from '../utils/isoDate';

import { PLANTING_PLAN_DATE_MODES } from './usePlantingPlanDateMode';

export function PlantingPlanDateModeSelect({ mode, onChange }: {
  mode: PlantingPlanDateMode;
  onChange: (mode: PlantingPlanDateMode) => void;
}) {
  const { t } = useTranslation('plantingPlans');
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const labelId = useId();
  const valueId = useId();
  const open = anchor !== null;
  return <>
    <Button data-grid-view-control variant="outlined" color="primary"
      startIcon={<CalendarTodayOutlinedIcon fontSize="small" />} endIcon={<ArrowDropDownIcon />}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      aria-labelledby={`${labelId} ${valueId}`} onClick={event => setAnchor(event.currentTarget)}
      sx={{ minHeight: TOOLBAR_ACTION_MIN_HEIGHT, maxWidth: '100%', textAlign: 'start', whiteSpace: 'nowrap' }}>
      <Box component="span" id={labelId} sx={visuallyHidden}>{t('actualDates.modeLabel')}</Box>
      <span id={valueId}>{t(`actualDates.displayModes.${mode}`)}</span>
    </Button>
    <Menu data-grid-view-control anchorEl={anchor} open={open} onClose={() => setAnchor(null)}
      slotProps={{
        list: { id: menuId, 'aria-labelledby': labelId },
        paper: { sx: { width: (theme) => theme.spacing(40), maxWidth: 'calc(100% - 32px)' } },
      }}>
      {PLANTING_PLAN_DATE_MODES.map(value => <MenuItem key={value} role="menuitemradio" selected={value === mode}
        aria-checked={value === mode} aria-labelledby={`${menuId}-${value}-title`}
        aria-describedby={`${menuId}-${value}-description`}
        sx={{ whiteSpace: 'normal', alignItems: 'flex-start' }} onClick={() => {
          setAnchor(null);
          onChange(value);
        }}>
        <Stack>
          <Typography id={`${menuId}-${value}-title`}>{t(`actualDates.displayModes.${value}`)}</Typography>
          <Typography id={`${menuId}-${value}-description`} variant="body2" color="text.secondary">
            {t(`actualDates.modeDescriptions.${value}`)}
          </Typography>
        </Stack>
      </MenuItem>)}
    </Menu>
  </>;
}

/**
 * A date cell's comparison tooltip: the plan/actual facts and, for a locked
 * cell, why it is read-only. Which field a mode edits is explained by the
 * date-mode selector and page help, not repeated per cell (#2373).
 */
export function DateComparisonTooltipText({ dates, readOnlyReason }: {
  dates: PlantingPlanDateComparison;
  readOnlyReason?: string | null;
}) {
  return <Stack component="span" spacing={0.5}>
    <PlanDateComparisonText dates={dates} />
    {readOnlyReason && <Typography component="span" variant="inherit">{readOnlyReason}</Typography>}
  </Stack>;
}

const EXPECTED_HARVEST_KEYS = {
  transplanting: 'actualDates.expectedHarvest.fromTransplanting',
  sowing: 'actualDates.expectedHarvest.fromSowing',
  harvestStart: 'actualDates.expectedHarvest.fromHarvestStart',
} as const;

/**
 * Compact tooltip for a Planned-mode harvest cell without a recorded actual
 * harvest date (#2770): heading plus at most two short statements, omitting
 * empty Plan/Ist lines and naming the recorded basis of any expected date.
 */
export function PlannedHarvestTooltipText({
  dates,
  missingReason,
  note,
  readOnlyReason,
}: {
  dates: PlantingPlanDateComparison;
  missingReason?: string | null;
  note?: string | null;
  readOnlyReason?: string | null;
}) {
  const { t } = useTranslation('plantingPlans');
  const formatDate = (value: string) => formatCalendarDate(value);
  const hasMultiplePlanned = (dates.plannedDates?.length ?? 0) > 1;
  const expectedLine = dates.estimate
    ? dates.estimateBasis
      ? t(EXPECTED_HARVEST_KEYS[dates.estimateBasis.activity], {
        date: formatDate(dates.estimate),
        basisDate: formatDate(dates.estimateBasis.date),
      })
      : t('actualDates.expectedHarvest.withoutBasis', { date: formatDate(dates.estimate) })
    : null;
  const statements = [
    hasMultiplePlanned
      ? `${t('actualDates.modes.planned')} ${dates.plannedDates!.map(formatDate).join(' · ')}`
      : null,
    missingReason || null,
    expectedLine,
    note || null,
    readOnlyReason || null,
  ].filter((line): line is string => Boolean(line));

  if (statements.length === 0) return null;

  return (
    <Stack component="span" spacing={0.25}>
      <Typography component="span" variant="inherit" sx={{ fontWeight: 600 }}>
        {t(`actualDates.activities.${dates.activity}`)}
      </Typography>
      {statements.map((line, index) => (
        <Typography key={index} component="span" variant="inherit">{line}</Typography>
      ))}
    </Stack>
  );
}

export const RecordedPlanDateCell = memo(function RecordedPlanDateCell({ dates, hasFocus, readOnlyReason }: {
  dates: PlantingPlanDateComparison;
  hasFocus: boolean;
  readOnlyReason?: string | null;
}) {
  const deviation = planDateDeviation(dates);
  const informative = hasInformativeDateComparison(dates, 'actual');
  const title = informative || readOnlyReason
    ? <DateComparisonTooltipText dates={dates} readOnlyReason={readOnlyReason} /> : '';
  // Bold already marks a deviation (#1391) and grey a locked cell; any other
  // comparison gets the neutral hint underline.
  const marked = informative && !deviation && !readOnlyReason;
  return <FullCellTooltip title={title} cellHasFocus={hasFocus} describeChild touchPreview={Boolean(title)}>
      <Typography component="span" variant="body2" data-testid={marked ? 'cell-hint' : undefined}
        sx={[{ fontWeight: deviation ? 700 : undefined }, marked && cellHintUnderlineSx]}>
        {dates.actual ? formatCalendarDate(dates.actual) : '—'}
      </Typography>
  </FullCellTooltip>;
});

export const ActualOnlyPlanDateCell = memo(function ActualOnlyPlanDateCell({ dates, hasFocus, readOnlyReason }: {
  dates: PlantingPlanDateComparison;
  hasFocus: boolean;
  readOnlyReason?: string | null;
}) {
  const { t } = useTranslation('plantingPlans');
  const title = <Stack component="span" spacing={0.5}>
    <DateComparisonTooltipText dates={dates} readOnlyReason={readOnlyReason} />
    <Typography component="span" variant="inherit">
      {t('actualDates.onlyActualHint', {
        actual: t('actualDates.displayModes.actual'), combined: t('actualDates.displayModes.combined'),
      })}
    </Typography>
  </Stack>;
  return <FullCellTooltip title={title} cellHasFocus={hasFocus} describeChild touchPreview>
    <CellHint marked>
      <span aria-hidden="true">—</span>
      <Box component="span" sx={visuallyHidden}>{t('actualDates.recordedActualOnly')}</Box>
    </CellHint>
  </FullCellTooltip>;
});

/** The grid's error alert, which refuses a date in the future and offers the planned one (#3205). */
export interface FutureActualDateAlert {
  show: (message: string, action: ReactNode) => void;
  clear: (message: string) => void;
  focusAction: () => void;
}

interface ActualPlanDateCellProps {
  params: GridRenderCellParams;
  children: ReactNode;
  drafts: ActualPlanDateDrafts;
  getEditDates: () => PlantingPlanDateComparison;
  onSaveActual: (dates: PlantingPlanDateComparison, value: string | null) => Promise<void>;
  /** Null where the Planned view has no date to take the value, as for harvests. */
  getUseAsPlanned: (dates: PlantingPlanDateComparison, value: string) => (() => void) | null;
  futureAlert: FutureActualDateAlert;
}

export function ActualPlanDateCell({
  params, children, drafts, getEditDates, onSaveActual, getUseAsPlanned, futureAlert,
}: ActualPlanDateCellProps) {
  const { t, i18n } = useTranslation(['plantingPlans', 'common']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const tooltipScope = useGridTooltipScope();
  const { api, id, field, hasFocus } = params;
  const cellKey = buildDialogEditCellKey(id, field);
  const [draft, setDraft] = useState(() => drafts.get(cellKey));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const errorId = useId();
  const pending = useRef(false);
  const closing = useRef(false);
  const updateDraft = (next?: ActualPlanDateDraft) => {
    if (next) drafts.set(cellKey, next);
    else drafts.delete(cellKey);
    setDraft(next);
  };

  const isFuture = (value: string | null) => isFutureActualDate(value, formatDateToAPI(new Date()));
  const patchDraft = (patch: Partial<ActualPlanDateDraft>) => {
    updateDraft({ ...drafts.get(cellKey), ...patch });
  };
  const clearFutureAlert = () => {
    const notice = drafts.get(cellKey)?.notice;
    if (!notice) return;
    futureAlert.clear(notice);
    patchDraft({ notice: undefined, offersPlanned: false });
  };
  const focusCell = () => {
    api.setCellFocus(id, field);
    window.requestAnimationFrame(() => {
      const cell = api.getCellElement(id, field);
      if (closing.current && !cell?.querySelector('[data-grid-dedicated-editor]')) {
        cell?.focus({ preventScroll: true });
      }
    });
  };
  const close = (returnFocus: boolean) => {
    closing.current = true;
    dismissGridTooltipForEdit(tooltipScope);
    clearFutureAlert();
    updateDraft();
    if (returnFocus) focusCell();
  };
  const showFutureAlert = (dates: PlantingPlanDateComparison, value: string) => {
    const message = `${t(`actualDates.actualLabels.${dates.activity}`)}: ${t('actualDates.futureDate')}`;
    const applyPlanned = getUseAsPlanned(dates, value);
    patchDraft({ notice: message, offersPlanned: Boolean(applyPlanned) });
    setError('');
    futureAlert.show(message, applyPlanned && <UseAsPlannedDateAction onClick={() => {
      close(false);
      applyPlanned();
    }} />);
  };

  useDialogEditCellOpenRequest(id, field, initialKey => {
    api.setCellFocus(id, field);
    if (draft) return;
    // The digit that opened the editor counts as typed into it: a `4` as the day is complete.
    const initialText = initialKey && /^\d$/.test(initialKey)
      ? typeDateCharacter({ text: '', selectionStart: 0, selectionEnd: 0 }, initialKey, language).text
      : undefined;
    closing.current = false;
    updateDraft({ text: initialText });
    setError('');
    // A stored date that is still ahead offers the same button as a typed one (#3205).
    const dates = getEditDates();
    if (dates.actual && isFuture(dates.actual)) showFutureAlert(dates, dates.actual);
  });

  if (!draft) return children;
  const draftText = draft.text;
  const editDates = getEditDates();

  const save = async (value: string | null, returnFocus: boolean) => {
    if (closing.current || pending.current) return;
    const target = getEditDates();
    if (value === target.actual) {
      close(returnFocus);
      return;
    }
    if (value && isFuture(value)) {
      showFutureAlert(target, value);
      api.setCellFocus(id, field);
      return;
    }
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await onSaveActual(target, value);
      close(returnFocus);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, t, t('actualDates.saveError')));
      api.setCellFocus(id, field);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>, text: string) => {
    if (event.nativeEvent.isComposing) return;
    const tab = event.key === 'Tab';
    const cancel = event.key === 'Escape';
    const saveShortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's';
    if (!tab && !cancel && event.key !== 'Enter' && !saveShortcut) return;

    const value = toIsoDateString(parseEditableDateText(text, language));
    const invalid = Boolean(text.trim() && !value);
    if (!tab || invalid || pending.current) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (pending.current) return;
    const current = drafts.get(cellKey);
    // Tab reaches the button of a refused date, as it reaches the #2772 one.
    if (tab && (current?.offersPlanned
      || (draftText !== undefined && value !== editDates.actual && isFuture(value)))) {
      event.preventDefault();
      event.stopPropagation();
      if (!current?.notice && value) showFutureAlert(editDates, value);
      // The button exists once the alert has rendered.
      if (drafts.get(cellKey)?.offersPlanned) window.setTimeout(() => futureAlert.focusAction(), 0);
    } else if (cancel || (tab && draftText === undefined)) {
      close(cancel);
    } else if (invalid) {
      setError(t('actualDates.invalidDate'));
    } else {
      void save(value, !tab);
    }
  };

  const shownError = draft.notice ?? error;
  const typed = draftText === undefined ? null : toIsoDateString(parseEditableDateText(draftText, language));
  // Where Tab goes to the alert's button, an open row's own Tab handling has to leave it alone (#3276).
  const tabReachesButton = draft.offersPlanned || Boolean(
    typed && typed !== editDates.actual && isFuture(typed) && getUseAsPlanned(editDates, typed),
  );

  return <AppTooltip title={shownError} open={hasFocus && Boolean(shownError)} allowedDuringEdit>
    <Box data-grid-dedicated-editor data-grid-editor-owns-tab={tabReachesButton || undefined}
      sx={{ width: '100%', minWidth: 0 }}>
      <DateEditCell key={editDates.activity} {...params} value={toGridDateValue(editDates.actual ?? editDates.planned, language)}
        ariaLabel={t(`actualDates.actualLabels.${editDates.activity}`)}
        standalone={{
          initialText: draftText,
          onChange: text => { clearFutureAlert(); updateDraft({ text }); setError(''); },
          onKeyDown: handleKeyDown,
          onBlur: (event, text) => {
            const target = event.relatedTarget;
            if (pending.current || !target?.closest('[role="gridcell"]')
              || target.closest('[data-grid-dedicated-editor], [data-grid-view-control]')) return;
            const value = toIsoDateString(parseEditableDateText(text, language));
            if (draftText === undefined) close(false);
            else if (text.trim() && !value) setError(t('actualDates.invalidDate'));
            else void save(value, false);
          },
          onPick: (date) => { void save(toIsoDateString(date), true); },
          errorId: shownError ? errorId : undefined,
          readOnly: saving,
        }} />
      {/* The grid's alert already announces a refused future date. */}
      {shownError && <Box component="span" id={errorId} role={draft.notice ? undefined : 'alert'}
        sx={visuallyHidden}>{shownError}</Box>}
    </Box>
  </AppTooltip>;
}
