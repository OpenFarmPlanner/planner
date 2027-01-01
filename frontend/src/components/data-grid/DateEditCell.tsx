/**
 * Generic edit cell for date fields in editable data grids.
 */

import CalendarTodayIcon from '@mui/icons-material/CalendarToday';
import { IconButton, InputAdornment, TextField } from '@mui/material';
import type { GridRenderEditCellParams } from '@mui/x-data-grid';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from 'react';
import { useTranslation } from '../../i18n';
import { DateEditHint } from './DateEditHint';
import { cellHintUnderlineSx } from './styles';
import {
  formatEditableDate,
  getDatePlaceholder,
  getDateTextSegments,
  parseEditableDateText,
  toGridDateValue,
  toIsoDateString,
  type DateTextSegment,
} from './dateEditCellUtils';
import {
  findTypedCharacter,
  getDateSegmentIndex,
  isDateSeparator,
  typeDateCharacter,
  type DateTextSelection,
} from './dateTyping';
import { getDateNotation, type DatePart } from '../../utils/dateFormat';
import { useEditCellNavigation } from './EditCellNavigationContext';
import { useEditCellTabNavigation } from './useEditCellTabNavigation';
import { useGridEditCellError } from './GridEditErrorContext';

const getDaysInMonth = (year: number, monthIndex: number): number =>
  new Date(year, monthIndex + 1, 0).getDate();

const createValidDate = (year: number, monthIndex: number, day: number): Date => {
  const clampedDay = Math.min(day, getDaysInMonth(year, monthIndex));
  return new Date(year, monthIndex, clampedDay);
};

const adjustDateSegment = (date: Date, segment: DatePart, delta: number): Date => {
  if (segment === 'day') {
    const nextDate = new Date(date);
    nextDate.setDate(nextDate.getDate() + delta);
    return nextDate;
  }

  if (segment === 'month') {
    const targetMonthIndex = date.getMonth() + delta;
    const targetYear = date.getFullYear() + Math.floor(targetMonthIndex / 12);
    const normalizedMonthIndex = ((targetMonthIndex % 12) + 12) % 12;
    return createValidDate(targetYear, normalizedMonthIndex, date.getDate());
  }

  return createValidDate(date.getFullYear() + delta, date.getMonth(), date.getDate());
};

/** The segment the cursor is in: the last one starting at or before it. */
const getSegmentAt = (segments: readonly DateTextSegment[], cursor: number | null): DatePart => (
  segments.filter((segment) => segment.start <= (cursor ?? 0)).at(-1) ?? segments[0]
).part;

/** Input events that put typed characters into the field; paste and drop are not among them. */
const TYPING_INPUT_TYPES = new Set(['insertText', 'insertCompositionText']);

/** Scrolls a cut-off text to its segment: a programmatic selection does not do that by itself. */
const scrollToSegment = (input: HTMLInputElement, index: number): void => {
  input.scrollLeft = (input.scrollWidth - input.clientWidth) * (index / 2);
};

const isSameSelection = (left: DateTextSelection | null, right: DateTextSelection): boolean => (
  left !== null && left.text === right.text
  && left.selectionStart === right.selectionStart && left.selectionEnd === right.selectionEnd
);

/**
 * Optional inclusive bounds. When set, the native date picker is constrained
 * to the range so an out-of-range date can't be picked; typed/arrow-key input
 * is still surfaced through the grid's own validation, not silently clamped.
 */
export interface DateEditCellBoundsProps {
  minDate?: Date | string | null;
  maxDate?: Date | string | null;
  /**
   * Fired whenever this cell commits a concrete date: a successfully parsed
   * typed value, an arrow-key segment adjustment, or a picked calendar date.
   * Not fired for a partial/unparseable typed value, so a caller that
   * live-updates a coupled partner field never acts on incomplete input.
   */
  onCommitted?: (value: Date | null) => void;
  /** Fired when a readable or empty date turns into text that is none, with that date. */
  onUnreadable?: (previous: Date | null) => void;
  ariaLabel?: string;
  /** A short note about the date being edited, shown below the field and announced with it. */
  hint?: string;
  /** Underline the date while it has a `hint`, as the table marks a date with a note. */
  markHint?: boolean;
  standalone?: {
    initialText?: string;
    onChange: (text: string) => void;
    onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>, text: string) => void;
    onBlur: (event: FocusEvent<HTMLInputElement>, text: string) => void;
    onPick: (value: Date | null) => void;
    errorId?: string;
    readOnly?: boolean;
  };
}

function DateEditCellComponent(params: GridRenderEditCellParams & DateEditCellBoundsProps) {
  const { t, i18n } = useTranslation(['plantingPlans', 'common']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const editCellNavigation = useEditCellNavigation();
  const cellError = useGridEditCellError(params.id, params.field);
  const hintId = useId();
  const [fieldElement, setFieldElement] = useState<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pickerInputRef = useRef<HTMLInputElement | null>(null);
  const isProgrammaticFocusRef = useRef(false);
  // What the editor selected after a complete segment, until the user does something else.
  const movedOnRef = useRef<DateTextSelection | null>(null);
  const formattedPropValue = formatEditableDate(params.value as Date | string | null, language);
  const rawPropText = typeof params.value === 'string' && !toGridDateValue(params.value, language)
    ? params.value
    : formattedPropValue;
  const [text, setText] = useState(() => params.standalone?.initialText ?? rawPropText);
  const [syncedPropValue, setSyncedPropValue] = useState(rawPropText);
  if (!params.standalone && !params.hasFocus && rawPropText !== syncedPropValue) {
    setSyncedPropValue(rawPropText);
    setText(rawPropText);
  }
  const [activeSegment, setActiveSegment] = useState<DatePart | null>(
    () => params.standalone?.initialText === undefined ? getDateNotation(language).order[0] : null,
  );
  const displayedText = params.hasFocus || params.standalone
    ? text
    : rawPropText;

  const navigateEditCell = params.standalone ? null : editCellNavigation;
  useEditCellTabNavigation(inputRef, navigateEditCell, params.id, params.field);

  const focusSegment = useCallback((part: DatePart): void => {
    const input = inputRef.current;
    if (!input) return;
    const segments = getDateTextSegments(input.value, language);
    const index = segments.findIndex((item) => item.part === part);
    if (index < 0) return;
    input.setSelectionRange(segments[index].start, segments[index].end);
    scrollToSegment(input, index);
  }, [language]);

  const selectSegment = useCallback((segment: DatePart): void => {
    setActiveSegment(segment);
    focusSegment(segment);
  }, [focusSegment]);

  const selectSegmentAtCursor = (input: HTMLInputElement): void => {
    movedOnRef.current = null;
    selectSegment(getSegmentAt(getDateTextSegments(input.value, language), input.selectionStart));
  };

  // A separator that is already done is stopped before it is typed: rewriting the text
  // afterwards would cost the field its Ctrl+Z history. It has to be the native event:
  // React's `onBeforeInput` is `textInput`, and stopping that one moves the caret.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return undefined;
    const stopDoneSeparator = (event: InputEvent): void => {
      const selection = {
        text: input.value, selectionStart: input.selectionStart ?? 0, selectionEnd: input.selectionEnd ?? 0,
      };
      if (!isDateSeparator(event.data) || !isSameSelection(movedOnRef.current, selection)) return;
      event.preventDefault();
      movedOnRef.current = null;
    };
    input.addEventListener('beforeinput', stopDoneSeparator);
    return () => input.removeEventListener('beforeinput', stopDoneSeparator);
  }, []);

  useLayoutEffect(() => {
    if (!params.hasFocus) {
      return;
    }

    // preventScroll: true — see useEditCellAutoFocus.ts for why an
    // unguarded focus() here fights the mobile keyboard's own scroll
    // adjustment. This effect also re-fires on every segment change
    // (Left/Right arrow), so it's not a one-time mount focus either.
    isProgrammaticFocusRef.current = true;
    const input = inputRef.current;
    input?.focus({ preventScroll: true });
    isProgrammaticFocusRef.current = false;
    if (activeSegment) {
      focusSegment(activeSegment);
    } else if (input) {
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [activeSegment, focusSegment, params.hasFocus]);

  const { api, field, id, onCommitted, standalone } = params;
  const commitDate = useCallback(async (nextValue: Date | null): Promise<void> => {
    movedOnRef.current = null;
    const nextText = formatEditableDate(nextValue, language);
    setText(nextText);
    if (standalone) {
      standalone.onChange(nextText);
      return;
    }
    await api.setEditCellValue({ id, field, value: nextValue });
    onCommitted?.(nextValue);
  }, [api, field, id, language, onCommitted, standalone]);

  /** Moves on from a complete segment while the date is typed; see `dateTyping.ts`. */
  const applyTypedCharacter = (input: HTMLInputElement, inputType: string | undefined): void => {
    const typed = inputType && TYPING_INPUT_TYPES.has(inputType)
      ? findTypedCharacter(displayedText, input.value, input.selectionStart) : null;
    // The keyboard of a phone may not let `beforeinput` stop a separator.
    const justMovedOn = typed !== null && isSameSelection(movedOnRef.current, typed.replaced);
    movedOnRef.current = null;
    if (!typed) return;
    const next = typeDateCharacter(typed.replaced, typed.character, language, justMovedOn);
    if (next.movedOn) movedOnRef.current = next;
    if (next.text === input.value && next.selectionStart === input.selectionStart
      && next.selectionEnd === input.selectionEnd) return;
    // Written to the input before the state, so that React leaves the selection alone.
    if (input.value !== next.text) input.value = next.text;
    input.setSelectionRange(next.selectionStart, next.selectionEnd);
    scrollToSegment(input, getDateSegmentIndex(next.text, next.selectionStart));
  };

  const handleTextChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    applyTypedCharacter(event.target, (event.nativeEvent as Partial<InputEvent>).inputType);
    const nextText = event.target.value;
    // A separator that had already been applied leaves everything as it was.
    if (nextText === displayedText) return;
    setText(nextText);
    if (params.standalone) {
      params.standalone.onChange(nextText);
      return;
    }

    if (nextText.trim() === '') {
      await params.api.setEditCellValue({
        id: params.id,
        field: params.field,
        value: null,
      });
      return;
    }

    const parsedDate = parseEditableDateText(nextText, language);
    if (parsedDate) {
      await params.api.setEditCellValue({
        id: params.id,
        field: params.field,
        value: parsedDate,
      });
      params.onCommitted?.(parsedDate);
    } else {
      const previous = toGridDateValue(params.value, language);
      if (previous || !params.value) params.onUnreadable?.(previous);
      await params.api.setEditCellValue({
        id: params.id,
        field: params.field,
        value: nextText,
      });
    }
  };

  const handleKeyDown = async (event: ReactKeyboardEvent<HTMLInputElement>): Promise<void> => {
    params.standalone?.onKeyDown(event, displayedText);
    if (event.defaultPrevented || params.standalone?.readOnly) return;

    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.stopPropagation();
      return;
    }

    if (event.key === 'Tab' && navigateEditCell?.({
      id: params.id,
      field: params.field,
      event: event as ReactKeyboardEvent<HTMLElement>,
    })) {
      return;
    }

    if (
      !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)
      || event.altKey
      || event.ctrlKey
      || event.metaKey
    ) {
      return;
    }

    movedOnRef.current = null;
    // The DataGrid also consumes arrow keys for cell navigation. While this input is editing,
    // stop propagation so section navigation and value changes stay inside the date editor.
    event.preventDefault();
    event.stopPropagation();

    const segments = getDateTextSegments(event.currentTarget.value, language);
    const currentSegment = getSegmentAt(segments, event.currentTarget.selectionStart);

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const currentIndex = segments.findIndex((segment) => segment.part === currentSegment);
      const nextIndex = event.key === 'ArrowLeft'
        ? Math.max(0, currentIndex - 1)
        : Math.min(segments.length - 1, currentIndex + 1);
      selectSegment(segments[nextIndex].part);
      return;
    }

    const currentDate = parseEditableDateText(displayedText, language) ?? toGridDateValue(params.value, language) ?? new Date();
    const nextDate = adjustDateSegment(currentDate, currentSegment, event.key === 'ArrowUp' ? 1 : -1);
    await commitDate(nextDate);
    selectSegment(currentSegment);
  };

  const handleCalendarButtonClick = (): void => {
    const pickerInput = pickerInputRef.current;
    if (!pickerInput) {
      return;
    }

    if (typeof pickerInput.showPicker === 'function') {
      pickerInput.showPicker();
      return;
    }

    pickerInput.click();
  };

  const pickerValue = toIsoDateString(parseEditableDateText(displayedText, language) ?? params.value) ?? '';
  const pickerMin = params.minDate != null ? toIsoDateString(params.minDate) ?? undefined : undefined;
  const pickerMax = params.maxDate != null ? toIsoDateString(params.maxDate) ?? undefined : undefined;

  const describedBy = [
    params.standalone?.errorId ?? cellError.alertId,
    params.hint ? hintId : undefined,
  ].filter(Boolean).join(' ') || undefined;

  return (
    <>
      <TextField
        ref={setFieldElement}
        type="text"
        fullWidth
        size="small"
        inputRef={inputRef}
        error={Boolean(params.standalone?.errorId || cellError.errorMessage)}
        value={displayedText}
        placeholder={getDatePlaceholder(t('common:dateFormatPlaceholder'), language)}
        sx={{
          // Compact so that a whole date fits a table column, see DATE_EDITOR_CHROME_WIDTH.
          '& .MuiOutlinedInput-root': { paddingInlineEnd: 0.5, ...(standalone && { height: 28 }) },
          '& .MuiInputAdornment-root': { marginInlineStart: 0 },
          '& .MuiInputBase-input': {
            paddingInline: 1,
            paddingInlineEnd: 0,
            fontSize: '0.875rem',
            ...(standalone && { paddingBlock: 0 }),
            ...(params.markHint && params.hint && cellHintUnderlineSx),
          },
        }}
        slotProps={{
          htmlInput: {
            'aria-label': params.ariaLabel,
            'aria-invalid': Boolean(params.standalone?.errorId || cellError.errorMessage) || undefined,
            'aria-describedby': describedBy,
            tabIndex: params.hasFocus ? 0 : -1,
            inputMode: 'numeric',
            enterKeyHint: params.standalone ? 'done' : undefined,
            readOnly: params.standalone?.readOnly,
            onFocus: (event: FocusEvent<HTMLInputElement>) => {
              if (isProgrammaticFocusRef.current || activeSegment === null) {
                return;
              }
              selectSegmentAtCursor(event.currentTarget);
            },
            onClick: (event: MouseEvent<HTMLInputElement>) => selectSegmentAtCursor(event.currentTarget),
            onBlur: (event: FocusEvent<HTMLInputElement>) => params.standalone?.onBlur(event, displayedText),
            onKeyDown: handleKeyDown,
          },
          input: {
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  aria-label={t('dateEditor.openCalendar')}
                  size="small"
                  tabIndex={-1}
                  disabled={params.standalone?.readOnly}
                  onClick={handleCalendarButtonClick}
                  sx={{ p: 0.5 }}
                >
                  <CalendarTodayIcon fontSize="small" />
                </IconButton>
              </InputAdornment>
            ),
          },
        }}
        onChange={(event) => {
          void handleTextChange(event as ChangeEvent<HTMLInputElement>);
        }}
      />
      <input
        ref={pickerInputRef}
        type="date"
        aria-hidden="true"
        tabIndex={-1}
        min={pickerMin}
        max={pickerMax}
        value={pickerValue}
        onChange={(event) => {
          const nextValue = event.target.value ? new Date(`${event.target.value}T00:00:00`) : null;
          void commitDate(nextValue);
          params.standalone?.onPick(nextValue);
          inputRef.current?.focus({ preventScroll: true });
        }}
        style={{
          position: 'absolute',
          width: 1,
          height: 1,
          opacity: 0,
          pointerEvents: 'none',
        }}
      />
      {params.hint && <DateEditHint id={hintId} anchor={fieldElement} text={params.hint} />}
    </>
  );
}

export const DateEditCell = memo(DateEditCellComponent, (previous, next) => (
  previous.id === next.id
  && previous.field === next.field
  && previous.value === next.value
  && previous.hasFocus === next.hasFocus
  && previous.minDate === next.minDate
  && previous.maxDate === next.maxDate
  && previous.ariaLabel === next.ariaLabel
  && previous.hint === next.hint
  && previous.markHint === next.markHint
  && previous.standalone === next.standalone
));
