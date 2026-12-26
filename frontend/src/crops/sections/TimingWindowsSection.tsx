/** Each window belongs to the form draft; editing state and row IDs are local to this section. */
import { useId, useRef, useState, type ChangeEvent } from 'react';
import {
  Box,
  Button,
  FormHelperText,
  IconButton,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import EditIcon from '@mui/icons-material/EditOutlined';
import DeleteIcon from '@mui/icons-material/Delete';
import type { TFunction } from 'i18next';

import type {
  CropTimingWindow,
  CultivationEnvironment,
  TimingWindowDecade,
  TimingWindowKind,
  TimingWindowUnit,
} from '../../api/types';
import {
  segmentedToggleButtonGroupSx,
  segmentedToggleButtonSx,
} from '../../components/buttons/segmentedControlStyles';
import { varietySpecificValueHighlightSx } from '../varietyValueAccent';
import {
  MAX_ISO_WEEK,
  SEASONAL_TIMING_WINDOW_KINDS,
  TIMING_WINDOW_DECADES,
  TIMING_WINDOW_ENVIRONMENTS,
  TIMING_WINDOW_KINDS,
  emptyTimingWindow,
  formatTimingWindow,
  isTimingWindowComplete,
  timingWindowEnvironment,
  timingWindowEnvironmentLabel,
  wrapsYearEnd,
} from '../timingWindows';

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
const WEEKS = Array.from({ length: MAX_ISO_WEEK }, (_, index) => index + 1);

interface TimingWindowsSectionProps {
  windows: CropTimingWindow[];
  errors: Record<string, string>;
  onChange: (windows: CropTimingWindow[]) => void;
  t: TFunction;
  /** Which window kinds to render. Defaults to the non-harvest seasonal kinds. */
  kinds?: readonly TimingWindowKind[];
  /** Show the section heading ("Saisonale Zeiträume"). Omit when embedded inside a tab. */
  showTitle?: boolean;
  /** Variety highlight per kind (own windows vs. the Kultur's), like the other fields. */
  getKindHighlightSx?: (kind: TimingWindowKind) => SxProps<Theme> | undefined;
  /** Heading of a kind where the short activity name lacks its context. */
  headings?: Partial<Record<TimingWindowKind, string>>;
  /** What applies to a kind without windows, shown below its heading. */
  getKindFallback?: (kind: TimingWindowKind) => string | undefined;
}

const selectSx = {
  maxWidth: '100%',
  '& .MuiInputBase-root': { fontSize: '0.875rem', minHeight: (theme: Theme) => theme.spacing(5) },
  '& .MuiNativeSelect-select.MuiInputBase-input': { paddingInlineStart: 1, paddingInlineEnd: 3.5 },
} as const;
const endpointSx = { display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap' } as const;
const rowSx = { border: 1, borderColor: 'divider', borderRadius: 1, minWidth: 0 } as const;
const actionBarSx = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.5 } as const;

type EndpointField = 'start_month' | 'start_decade' | 'end_month' | 'end_decade' | 'start_week' | 'end_week';

interface TimingWindowRowProps {
  window: CropTimingWindow;
  error?: string;
  position: number;
  added: boolean;
  highlight: boolean;
  t: TFunction;
  onChange: (window: CropTimingWindow) => void;
  onRemove: () => void;
}

interface TimingWindowDraftRow {
  id: number;
  window: CropTimingWindow;
}

interface TimingWindowRows {
  rows: TimingWindowDraftRow[];
  nextId: number;
}

function TimingWindowRow({ window, error, t, onChange, onRemove, position, added, highlight }: TimingWindowRowProps) {
  const complete = isTimingWindowComplete(window);
  const [editing, setEditing] = useState(!complete);
  const [attemptedDone, setAttemptedDone] = useState(false);
  const focusOnMount = useRef(added);
  const errorId = useId();
  const focusAction = (button: HTMLButtonElement | null) => {
    if (button && focusOnMount.current) {
      focusOnMount.current = false;
      button.focus();
    }
  };
  const message = error || (attemptedDone && !complete ? t('timingWindows.incomplete') : undefined);
  const range = formatTimingWindow(window, t);
  const context = [t(`timingWindows.kinds.${window.kind}`), position].join(' ');
  const actionName = (label: string) => [label, context, range].filter(Boolean).join(' · ');
  const removeButton = (
    <IconButton color="error" onClick={onRemove} aria-label={actionName(t('timingWindows.removeWindow'))}>
      <DeleteIcon fontSize="small" />
    </IconButton>
  );

  if (!editing && complete && !error) {
    return (
      <Box data-testid="timing-window-row" sx={{ ...rowSx, ...actionBarSx }}>
        <Button
          type="button"
          color="inherit"
          ref={focusAction}
          aria-label={actionName(t('common:actions.edit'))}
          onClick={() => {
            focusOnMount.current = true;
            setEditing(true);
          }}
          endIcon={<EditIcon fontSize="small" />}
          sx={{ flex: 1, minWidth: 0, justifyContent: 'space-between', textAlign: 'start', textTransform: 'none' }}
        >
          <Typography component="span" variant="body2" sx={highlight ? varietySpecificValueHighlightSx : { overflowWrap: 'anywhere' }}>
            {range}
          </Typography>
        </Button>
        {removeButton}
      </Box>
    );
  }

  const setField = (field: EndpointField) => (event: ChangeEvent<HTMLInputElement>): void => {
    const raw = event.target.value;
    const value = raw === '' ? null : field.endsWith('_decade') ? raw as TimingWindowDecade : Number(raw);
    onChange({ ...window, [field]: value });
  };
  const nativeSelect = (field: EndpointField, label: string, options: Array<{ value: string; label: string }>) => (
    <TextField
      select
      size="small"
      value={window[field] ?? ''}
      onChange={setField(field)}
      error={Boolean(message) && window[field] === null}
      sx={selectSx}
      slotProps={{
        select: { native: true },
        htmlInput: { 'aria-label': label, 'aria-describedby': message ? errorId : undefined },
      }}
    >
      <option value="">–</option>
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </TextField>
  );
  const monthOptions = MONTH_KEYS.map((key, index) => ({ value: String(index + 1), label: t(`common:months.${key}`) }));
  const decadeOptions = TIMING_WINDOW_DECADES.map((decade) => ({ value: decade, label: t(`timingWindows.decades.${decade}`) }));
  const weekOptions = WEEKS.map((week) => ({ value: String(week), label: t('timingWindows.weekOption', { week }) }));
  const environmentLabel = t('hierarchy:siteConditions.labels.cultivation_environment');

  const endpoint = (side: 'start' | 'end') => {
    const sideLabel = t(side === 'start' ? 'timingWindows.from' : 'timingWindows.to');
    return (
      <Box sx={endpointSx}>
        <Typography variant="body2" component="span" sx={{ minWidth: 32 }}>{sideLabel}</Typography>
        {window.unit === 'decade' ? (
          <>
            {nativeSelect(`${side}_decade`, `${sideLabel}: ${t('timingWindows.decade')}`, decadeOptions)}
            {nativeSelect(`${side}_month`, `${sideLabel}: ${t('timingWindows.month')}`, monthOptions)}
          </>
        ) : (
          nativeSelect(`${side}_week`, `${sideLabel}: ${t('timingWindows.week')}`, weekOptions)
        )}
      </Box>
    );
  };

  return (
    <Box
      data-testid="timing-window-row"
      data-entry-invalid={Boolean(error) && complete ? 'true' : undefined}
      sx={{ ...rowSx, display: 'flex', flexDirection: 'column', gap: 1, p: 1 }}
    >
      <Box sx={{ ...actionBarSx, flexWrap: 'wrap' }}>
        <ToggleButtonGroup
          value={window.unit}
          exclusive
          size="small"
          color="primary"
          aria-label={t('timingWindows.unitLabel')}
          sx={segmentedToggleButtonGroupSx}
          onChange={(_, unit: TimingWindowUnit | null) => {
            if (unit !== null && unit !== window.unit) {
              onChange(emptyTimingWindow(window.kind, unit, timingWindowEnvironment(window)));
            }
          }}
        >
          <ToggleButton
            ref={window.unit === 'decade' ? focusAction : undefined}
            value="decade"
            sx={segmentedToggleButtonSx}
          >
            {t('timingWindows.unitMonth')}
          </ToggleButton>
          <ToggleButton
            ref={window.unit === 'iso_week' ? focusAction : undefined}
            value="iso_week"
            sx={segmentedToggleButtonSx}
          >
            {t('timingWindows.unitWeek')}
          </ToggleButton>
        </ToggleButtonGroup>
        {removeButton}
      </Box>
      <Box sx={endpointSx}>
        <Typography variant="body2" component="span">{environmentLabel}</Typography>
        <TextField
          select
          size="small"
          value={timingWindowEnvironment(window) ?? ''}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            onChange({ ...window, environment: (event.target.value || null) as CultivationEnvironment | null });
          }}
          sx={selectSx}
          slotProps={{
            select: { native: true },
            htmlInput: { 'aria-label': environmentLabel },
          }}
        >
          <option value="">{t('timingWindows.environmentGeneral')}</option>
          {TIMING_WINDOW_ENVIRONMENTS.map((environment) => (
            <option key={environment} value={environment}>{timingWindowEnvironmentLabel(environment, t)}</option>
          ))}
        </TextField>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', columnGap: 2, rowGap: 1, flexWrap: 'wrap' }}>
        {endpoint('start')}
        {endpoint('end')}
      </Box>
      {wrapsYearEnd(window) ? (
        <FormHelperText>{t('timingWindows.wrapsYearEnd')}</FormHelperText>
      ) : null}
      {message ? <FormHelperText id={errorId} error role="alert">{message}</FormHelperText> : null}
      <Button
        type="button"
        size="small"
        sx={{ alignSelf: 'flex-end' }}
        onClick={() => {
          if (!complete || error) {
            setAttemptedDone(true);
            return;
          }
          focusOnMount.current = true;
          setAttemptedDone(false);
          setEditing(false);
        }}
      >
        {t('timingWindows.done')}
      </Button>
    </Box>
  );
}

export function TimingWindowsSection({
  windows,
  errors,
  onChange,
  t,
  kinds = SEASONAL_TIMING_WINDOW_KINDS,
  showTitle = true,
  getKindHighlightSx,
  getKindFallback,
  headings,
}: TimingWindowsSectionProps) {
  const [rowState, setRowState] = useState<TimingWindowRows>(() => ({
    rows: windows.map((window, id) => ({ id, window })),
    nextId: windows.length,
  }));
  // A new row starts in the unit of the row last added in this form (as it is
  // now, so switching that row's unit counts), else "Monat". Form state only.
  const [lastAdded, setLastAdded] = useState<{ id: number | null; unit: TimingWindowUnit }>({
    id: null,
    unit: 'decade',
  });

  const addButtons = useRef<Partial<Record<TimingWindowKind, HTMLButtonElement | null>>>({});
  let { rows, nextId } = rowState;
  if (rows.length !== windows.length || windows.some((window, index) => window !== rows[index].window)) {
    // The parent can replace the draft, for example when another crop opens.
    const previous = new Map(rows.map((row) => [row.window, row]));
    rows = windows.map((window) => previous.get(window) ?? { id: nextId++, window });
    setRowState({ rows, nextId });
  }

  const updateRows = (updated: TimingWindowDraftRow[], updatedNextId = nextId): void => {
    setRowState({ rows: updated, nextId: updatedNextId });
    onChange(updated.map(({ window }) => window));
  };
  const removeAt = (index: number): void => {
    addButtons.current[rows[index].window.kind]?.focus();
    updateRows(rows.filter((_, currentIndex) => currentIndex !== index));
  };
  const addWindow = (kind: TimingWindowKind): void => {
    // Insert after the kind's last row so the list stays grouped by kind.
    const lastIndexOfKind = windows.map((window) => window.kind).lastIndexOf(kind);
    const insertAt = lastIndexOfKind === -1
      ? windows.filter((window) => TIMING_WINDOW_KINDS.indexOf(window.kind) < TIMING_WINDOW_KINDS.indexOf(kind)).length
      : lastIndexOfKind + 1;
    const next = [...rows];
    next.splice(insertAt, 0, { id: nextId, window: emptyTimingWindow(kind, lastAdded.unit) });
    updateRows(next, nextId + 1);
    setLastAdded({ id: nextId, unit: lastAdded.unit });
  };
  const handleRowChange = (index: number) => (window: CropTimingWindow): void => {
    const { id } = rows[index];
    updateRows(rows.map((row, currentIndex) => (currentIndex === index ? { id, window } : row)));
    if (id === lastAdded.id && window.unit !== lastAdded.unit) {
      setLastAdded({ id, unit: window.unit });
    }
  };

  return (
    <>
      {showTitle ? (
        <Typography variant="h6" sx={{ mt: 1 }}>{t('timingWindows.sectionTitle')}</Typography>
      ) : null}
      <Box sx={{ width: '100%', maxWidth: (theme) => theme.spacing(80) }}>
        {kinds.map((kind) => {
          const highlightSx = getKindHighlightSx?.(kind);
          const fallback = getKindFallback?.(kind);
          const kindRows = rows
            .map((row, index) => ({ ...row, index }))
            .filter(({ window }) => window.kind === kind);
          return (
            <Box key={kind} role="group" aria-label={t(`timingWindows.kinds.${kind}`)} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
              <Box sx={actionBarSx}>
                <Typography variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
                  {headings?.[kind] ?? t(`timingWindows.categoryHeadings.${kind}`)}
                </Typography>
                <Button
                  type="button"
                  size="small"
                  color="success"
                  ref={(button) => { addButtons.current[kind] = button; }}
                  onClick={() => addWindow(kind)}
                  aria-label={[t('common:actions.add'), t(`timingWindows.kinds.${kind}`)].join(' · ')}
                  sx={{ minWidth: (theme) => theme.spacing(5), minHeight: (theme) => theme.spacing(5) }}
                >
                  <AddIcon fontSize="small" />
                  {kindRows.length === 0 && <span>{t('common:actions.add')}</span>}
                </Button>
              </Box>
              {kindRows.length === 0 && fallback ? (
                <Typography variant="body2" color="text.secondary">{fallback}</Typography>
              ) : null}
              {kindRows.length > 0 ? (
                <Box sx={[{ display: 'flex', flexDirection: 'column', gap: 1 }, ...(highlightSx ? [highlightSx].flat() : [])] as SxProps<Theme>}>
                  {kindRows.map(({ id, window, index }, kindIndex) => (
                    <TimingWindowRow
                      key={id}
                      window={window}
                      position={kindIndex + 1}
                      added={id === lastAdded.id}
                      highlight={Boolean(highlightSx)}
                      error={errors[`timing_windows.${index}`]}
                      t={t}
                      onChange={handleRowChange(index)}
                      onRemove={() => removeAt(index)}
                    />
                  ))}
                </Box>
              ) : null}
            </Box>
          );
        })}
      </Box>
    </>
  );
}

export type { TimingWindowsSectionProps };
