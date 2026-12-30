import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import CheckIcon from '@mui/icons-material/Check';
import CloseIcon from '@mui/icons-material/Close';
import CropSquareIcon from '@mui/icons-material/CropSquare';
import LocationOnOutlinedIcon from '@mui/icons-material/LocationOnOutlined';
import SearchIcon from '@mui/icons-material/Search';
import ViewAgendaOutlinedIcon from '@mui/icons-material/ViewAgendaOutlined';
import { Box, Button, InputBase, Link, Paper, Popper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router';

import type { BedSuggestion } from '../../api/types';
import { useTranslation } from '../../i18n';
import { useMeasurements } from '../../hooks/useMeasurements';
import { formatPlanArea } from '../../pages/plantingPlansUtils';
import { SearchHighlightedText } from '../../search/SearchHighlightedText';
import { tokenizeSearchQuery } from '../../search/searchText';
import { SearchHighlightContext } from '../../search/SearchHighlightContext';
import { ALL_BEDS, BED_PATH_SEPARATOR, isBedInScope, type BedPickerOption, type BedPickerResult, type BedPickerScope } from './bedPickerOptions';
import { RotationStatusIcon } from './rotation/RotationStatusIcon';
import { getBedCapacityText, getPrimaryFinding } from './rotation/rotationCopy';
import { useFamilyNameResolver } from './rotation/useFamilyNameResolver';
import { useBedSuggestions, type RotationInput } from './rotation/useRotationQueries';
import { IndividualPlantIcon } from '../../planting-plans/individualPlantActions';
import { placementLabelKey, type PlacementParent } from '../../pages/individualPlantGeometry';
import { formatCalendarDate } from '../../utils/dateFormat';

type AreaOption = BedPickerResult;
type PickerOption = BedPickerResult | { kind: 'individual'; id: number; area: AreaOption };

export interface IndividualPickerChoices {
  canChoose: (area: AreaOption) => boolean;
  selected?: PlacementParent | null;
  onSelect: (parent: PlacementParent) => Promise<boolean>;
}

interface InlineBedPickerProps {
  anchor: HTMLElement;
  initialQuery: string;
  options: BedPickerResult[];
  selected: BedPickerOption | undefined;
  /** The plan's own retained area, removed in this season: its current value, never a destination (#2130). */
  historical?: BedPickerResult;
  rotation: RotationInput;
  onClose: (restoreFocus: boolean) => void;
  onSelect: (bedId: number, freeAreaSqm: number | null) => Promise<boolean>;
  individual?: IndividualPickerChoices;
}

const touchButtonSx = { minHeight: 44, minWidth: 44, maxWidth: '100%', overflowWrap: 'anywhere', textTransform: 'none' } as const;
const icons = { location: LocationOnOutlinedIcon, field: CropSquareIcon, bed: ViewAgendaOutlinedIcon };
const resultId = (result: PickerOption): string => result.kind === 'individual'
  ? `individual-${result.area.kind}-${result.id}` : `${result.kind}-${result.id}`;
// Opening on a historical value highlights nothing, so Enter cannot reassign by accident.
const NO_ACTIVE_RESULT = 'none';

/** The retained area's parcel or location while it is still offered, otherwise every area. */
const historicalScope = (historical: BedPickerResult | undefined, options: BedPickerResult[]): BedPickerScope | undefined => {
  if (!historical || historical.kind === 'location') return undefined;
  const offered = (kind: BedPickerResult['kind'], id: number) => options.some(option => option.kind === kind && option.id === id);
  if (historical.kind === 'bed' && offered('field', historical.fieldId)) {
    return { locationId: historical.locationId, fieldId: historical.fieldId };
  }
  return offered('location', historical.locationId) ? { locationId: historical.locationId, fieldId: null } : undefined;
};

export function InlineBedPicker({ anchor, initialQuery, options, selected, historical, rotation, onClose, onSelect, individual }: InlineBedPickerProps) {
  const { t } = useTranslation('plantingPlans');
  const measurements = useMeasurements();
  const familyName = useFamilyNameResolver();
  const listId = useId();
  const scopeId = useId();
  const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const submittingRef = useRef(false);
  // Ignore the second click of an opening double-click if it lands on a control
  // that just mounted under the pointer (such as the scope chip or an option).
  const ignoreTrailingDoubleClickRef = useRef(true);
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState<BedPickerScope>(() => selected ?? options.find(option =>
    option.kind === individual?.selected?.kind && option.id === individual.selected.id)
    ?? historicalScope(historical, options) ?? ALL_BEDS);
  const [activeId, setActiveId] = useState<string | null>(
    initialQuery ? null : selected ? resultId(selected) : historical ? NO_ACTIVE_RESULT : null,
  );
  const [submitting, setSubmitting] = useState(false);
  const terms = useMemo(() => tokenizeSearchQuery(query), [query]);
  const matches = useMemo(() => options.filter((option) => terms.every((term) => option.searchText.includes(term))), [options, terms]);
  const current = historical && isBedInScope(historical, scope)
    && terms.every((term) => historical.searchText.includes(term)) ? historical : undefined;
  const CurrentIcon = icons[current?.kind ?? 'bed'];
  const visible = matches.flatMap((option): PickerOption[] => {
    if (!isBedInScope(option, scope)) return [];
    const showArea = option.kind === 'location' ? scope.locationId === null : option.kind === 'bed' || scope.fieldId === null;
    const choices: PickerOption[] = showArea ? [option] : [];
    if (individual?.canChoose(option)) choices.push({ kind: 'individual', id: option.id, area: option });
    return choices;
  });
  const outsideCount = matches.filter((option) => !isBedInScope(option, scope)).length;
  const scopeOption = options.find((option) => scope.fieldId !== null
    ? option.kind === 'field' && option.id === scope.fieldId
    : option.kind === 'location' && option.id === scope.locationId);
  const inScope = Boolean(scopeOption);
  const hasBeds = options.some((option) => option.kind === 'bed');
  const suggestions = useBedSuggestions(rotation, hasBeds);
  const suggestionsByBed = useMemo(() => new Map(
    suggestions.data?.results.map((suggestion) => [suggestion.bed_id, suggestion]) ?? [],
  ), [suggestions.data]);
  // Confirming the current bed closes the picker without writing an assignment.
  const canChoose = (option: PickerOption) => (
    option.kind !== 'bed' || option.id === selected?.id
    || (!suggestions.isLoading && suggestionsByBed.get(option.id)?.has_enough_area !== false)
  );
  const enabled = visible.filter(canChoose);
  const active = activeId === NO_ACTIVE_RESULT
    ? undefined : enabled.find((option) => resultId(option) === activeId) ?? enabled[0];
  const activeOptionId = active ? `${listId}-${resultId(active)}` : undefined;
  const activeAction = active?.kind === 'individual' ? 'fields:individualPlants.keyboardChoose'
    : active?.kind !== 'bed' ? 'bedPicker.keyboardScope'
    : active.id === selected?.id ? 'bedPicker.keyboardKeep' : 'bedPicker.keyboardAssign';

  useEffect(() => {
    const input = inputRef.current;
    input?.focus();
    input?.setSelectionRange(initialQuery.length, initialQuery.length);
  }, [initialQuery]);

  useEffect(() => {
    const dismiss = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && !anchor.contains(target) && !popupRef.current?.contains(target)) {
        onClose(false);
      }
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [anchor, onClose]);

  useEffect(() => {
    const list = listRef.current;
    const option = activeOptionId ? document.getElementById(activeOptionId) : null;
    if (!list || !option) return;
    const viewport = list.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop -= viewport.top - row.top;
    else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }, [activeOptionId]);

  const resetActiveResult = (): void => {
    setActiveId(null);
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const changeScope = (next: BedPickerScope, clearQuery = false): void => {
    if (submittingRef.current) return;
    setScope(next);
    if (clearQuery) setQuery('');
    resetActiveResult();
    inputRef.current?.focus();
  };
  const removeScope = (): void => {
    changeScope(scope.fieldId !== null ? { locationId: scope.locationId, fieldId: null } : ALL_BEDS);
  };

  const pick = async (option: PickerOption): Promise<void> => {
    if (submittingRef.current || !canChoose(option)) return;
    if (option.kind !== 'bed' && option.kind !== 'individual') {
      changeScope({ locationId: option.locationId, fieldId: option.fieldId }, true);
      return;
    }
    if (option.kind === 'individual' || option.id !== selected?.id) {
      submittingRef.current = true;
      setSubmitting(true);
      let saved: boolean;
      try {
        saved = option.kind === 'individual'
          ? await individual?.onSelect({ kind: option.area.kind, id: option.id }) ?? false
          : await onSelect(option.id, suggestionsByBed.get(option.id)?.free_area_sqm ?? null);
      } catch {
        saved = false;
      }
      if (!saved) {
        submittingRef.current = false;
        setSubmitting(false);
        return;
      }
    }
    const focused = document.activeElement;
    onClose(anchor.contains(focused) || Boolean(popupRef.current?.contains(focused)));
  };

  const focusPopupAction = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab' || event.shiftKey) return;
    const firstAction = popupRef.current?.querySelector<HTMLElement>('button:not([disabled]), a[href]');
    if (firstAction) {
      event.preventDefault();
      firstAction.focus();
    }
  };

  const handleInputKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab' && (!inScope || submitting)) {
      focusPopupAction(event);
    } else if (event.key === 'Backspace' && !query && inScope) {
      event.preventDefault();
      removeScope();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!enabled.length) return;
      const index = active ? enabled.indexOf(active) : -1;
      const movement = event.key === 'ArrowDown' ? 1 : -1;
      const next = enabled[Math.max(0, Math.min(enabled.length - 1, index + movement))];
      setActiveId(resultId(next));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (active) void pick(active);
    }
  };

  const areaContext = (option: BedPickerResult): string => [
    option.kind !== 'location' && scope.locationId === null ? option.locationName : '',
    option.kind === 'bed' && scope.fieldId === null ? option.fieldName : '',
  ].filter(Boolean).join(BED_PATH_SEPARATOR);

  const conflictReason = (suggestion: BedSuggestion | undefined): string => {
    const finding = getPrimaryFinding(suggestion?.findings);
    if (suggestion?.status !== 'conflict' || !finding) return '';
    return t('bedPicker.conflictReason', {
      family: familyName(finding.family_key, finding.family_name),
      year: finding.earliest_year,
    });
  };

  const isOpeningDoubleClick = (event: MouseEvent): boolean => {
    if (event.detail <= 1) {
      ignoreTrailingDoubleClickRef.current = false;
      return false;
    }
    if (ignoreTrailingDoubleClickRef.current) {
      ignoreTrailingDoubleClickRef.current = false;
      return true;
    }
    return false;
  };

  return (
    <SearchHighlightContext.Provider value={terms}>
      <Box
        data-grid-dedicated-editor
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          ignoreTrailingDoubleClickRef.current = false;
          event.stopPropagation();
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onClose(true);
          }
        }}
        onBlur={(event) => {
          const next = event.relatedTarget;
          if (!next || (!anchor.contains(next) && !popupRef.current?.contains(next))) {
            // Pointer interactions keep focus within the picker. Tab can leave it.
            onClose(false);
          }
        }}
        sx={{ width: '100%', minWidth: 0 }}
      >
        <InputBase
          fullWidth
          inputRef={inputRef}
          data-testid="inline-bed-picker"
          value={query}
          placeholder={t(scopeOption ? 'bedPicker.searchWithin' : 'bedPicker.search')}
          onMouseDown={(event) => {
            // Clicking the search icon or input padding (including the second click of an
            // opening double-click) must not blur the search input and dismiss the picker.
            if (event.target !== inputRef.current) {
              event.preventDefault();
            }
          }}
          onChange={(event) => {
            setQuery(event.target.value);
            resetActiveResult();
          }}
          onKeyDown={handleInputKey}
          startAdornment={!scopeOption && <SearchIcon fontSize="small" sx={{ mr: 0.5, color: 'text.secondary' }} />}
          endAdornment={scopeOption && (
            <Button
              onClick={(event) => {
                if (!isOpeningDoubleClick(event)) {
                  removeScope();
                }
              }}
              onMouseDown={(event) => event.preventDefault()}
              onKeyDown={focusPopupAction}
              aria-label={t('bedPicker.removeFilter', { name: scopeOption.name })}
              disabled={submitting}
              sx={{
                order: -1, flexShrink: 0, justifyContent: 'space-between', gap: 0.5, minWidth: 0, minHeight: 32,
                maxWidth: '56%', px: 0.75, py: 0.25, mr: 0.5, color: 'text.primary',
                bgcolor: 'action.selected', borderRadius: 1, textTransform: 'none',
                fontSize: '0.8125rem', fontWeight: 500, letterSpacing: 'normal',
                '@media (pointer: coarse)': { minHeight: 44 },
              }}
            >
              <Box id={scopeId} component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {scopeOption.name}
              </Box>
              <CloseIcon sx={{ fontSize: 16, flexShrink: 0 }} />
            </Button>
          )}
          slotProps={{ input: {
            role: 'combobox',
            'aria-label': t('bedPicker.search'),
            'aria-autocomplete': 'list',
            'aria-expanded': true,
            'aria-controls': listId,
            'aria-activedescendant': activeOptionId,
            'aria-describedby': scopeOption ? `${scopeId} ${hintId}` : hintId,
            readOnly: submitting,
          } }}
          sx={{
            px: 0.5, minHeight: 38, bgcolor: 'background.paper', border: 1,
            borderColor: 'divider', borderRadius: 1,
            '&.Mui-focused': { borderColor: 'primary.main' },
            '& .MuiInputBase-input': { flex: '1 1 0%', minWidth: 0, textOverflow: 'ellipsis' },
            '& .MuiInputBase-input::placeholder': { fontSize: '0.8125rem' },
          }}
        />
        <Popper
          anchorEl={anchor}
          data-grid-view-control
          role="presentation"
          open
          placement="bottom-start"
          ref={popupRef}
          modifiers={[{ name: 'preventOverflow', options: { padding: 12 } }]}
          sx={{ zIndex: (theme) => theme.zIndex.modal - 1, width: 'min(460px, calc(100vw - 24px))' }}
        >
          <Paper elevation={8} sx={{ overflow: 'hidden', display: 'flex', flexDirection: 'column', maxHeight: 'min(390px, 56dvh)' }}>
            <Box
              id={listId}
              ref={listRef}
              component="ul"
              role="listbox"
              aria-label={t('bedPicker.results')}
              aria-busy={suggestions.isLoading || submitting}
              sx={{ overflowY: 'auto', m: 0, p: 0.5, listStyle: 'none', overscrollBehavior: 'contain' }}
            >
              {current && (
                <Box
                  component="li"
                  id={`${listId}-historical-${resultId(current)}`}
                  role="option"
                  aria-selected
                  aria-disabled
                  data-historical-area
                  onMouseDown={(event) => event.preventDefault()}
                  sx={{
                    display: 'flex', alignItems: 'flex-start', gap: 1, minHeight: 44, px: 1, py: 0.75,
                    mb: 0.5, borderBottom: 1, borderColor: 'divider', cursor: 'default',
                  }}
                >
                  <CurrentIcon fontSize="small" sx={{ mt: 0.25, color: 'text.secondary', flexShrink: 0 }} />
                  <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                    <Typography variant="body2">
                      <SearchHighlightedText text={current.name} />{' '}
                      <Box component="span" sx={{ color: 'text.secondary' }}>{t(`historicalAreaSuffix.${current.kind}`)}</Box>
                    </Typography>
                    {areaContext(current) && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                        <SearchHighlightedText text={areaContext(current)} />
                      </Typography>
                    )}
                  </Box>
                  <CheckIcon sx={{ fontSize: 18, flexShrink: 0 }} color="success" />
                </Box>
              )}
              {visible.map((option) => {
                const id = `${listId}-${resultId(option)}`;
                if (option.kind === 'individual') {
                  const { area } = option;
                  const selectedTarget = individual?.selected?.kind === area.kind && individual.selected.id === area.id;
                  return <Box component="li" key={id} id={id} role="option" aria-selected={selectedTarget}
                    data-highlighted={option === active} onMouseDown={event => event.preventDefault()}
                    onMouseMove={() => setActiveId(resultId(option))}
                    onClick={(event) => { if (!isOpeningDoubleClick(event)) void pick(option); }}
                    sx={{ display: 'flex', gap: 1, minHeight: 44, px: 1, py: 0.75, alignItems: 'center',
                      borderRadius: 0.5, cursor: 'pointer', '&[data-highlighted="true"]': { bgcolor: 'action.selected' } }}>
                    <IndividualPlantIcon fontSize="small" sx={{ flexShrink: 0, color: 'text.secondary' }} />
                    <Box sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
                      <Typography variant="body2">{t(placementLabelKey(area.kind))}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        <SearchHighlightedText text={[area.locationName, area.fieldName, area.kind === 'bed' ? area.name : ''].filter(Boolean).join(BED_PATH_SEPARATOR)} />
                      </Typography>
                    </Box>
                    {selectedTarget && <CheckIcon sx={{ fontSize: 18, flexShrink: 0 }} color="success" />}
                  </Box>;
                }
                const bed = option.kind === 'bed';
                const suggestion = bed ? suggestionsByBed.get(option.id) : undefined;
                const reason = conflictReason(suggestion);
                const disabled = !canChoose(option);
                const selectedBed = bed && option.id === selected?.id;
                const free = suggestion?.free_area_sqm ?? null;
                const needed = rotation.areaSqm;
                const insufficient = suggestion?.has_enough_area === false && free !== null && needed != null;
                const capacity = insufficient
                  ? t('bedPicker.insufficientArea', {
                    free: measurements.number(free, 'area', { maximumFractionDigits: 2 }),
                    needed: measurements.number(needed, 'area', { maximumFractionDigits: 2 }),
                    unit: measurements.unit('area'),
                  })
                  : suggestion && getBedCapacityText(suggestion, rotation.areaSqm, t, measurements);
                const blocker = insufficient ? suggestion.blocking_plan : null;
                const context = areaContext(option);
                const Icon = icons[option.kind];
                return (
                  <Box
                    component="li"
                    key={id}
                    id={id}
                    role="option"
                    aria-selected={selectedBed}
                    aria-disabled={disabled || undefined}
                    data-highlighted={option === active}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => { if (!disabled) setActiveId(resultId(option)); }}
                    onClick={(event) => { if (!isOpeningDoubleClick(event)) void pick(option); }}
                    sx={{
                      display: 'flex', alignItems: 'flex-start', gap: 1, minHeight: 44, px: 1,
                      py: 0.75, borderRadius: 0.5, cursor: disabled ? 'default' : 'pointer',
                      '&[data-highlighted="true"]': { bgcolor: 'action.selected' },
                    }}
                  >
                    <Icon fontSize="small" sx={{ mt: 0.25, color: 'text.secondary', flexShrink: 0 }} />
                    <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                      <Typography variant="body2" sx={{ fontWeight: bed ? 400 : 600 }}>
                        <SearchHighlightedText text={option.name} />
                      </Typography>
                      {context && (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          <SearchHighlightedText text={context} />
                        </Typography>
                      )}
                      {capacity && (
                        <Typography variant={insufficient ? 'body2' : 'caption'}
                          color={insufficient ? 'error.main' : 'text.secondary'}
                          sx={{ display: 'block', fontWeight: insufficient ? 600 : undefined }}>
                          {capacity}
                        </Typography>
                      )}
                      {blocker && (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                          {t('bedPicker.occupiedUntil', {
                            culture: blocker.crop_label, date: formatCalendarDate(blocker.end_date),
                          })}
                        </Typography>
                      )}
                      {reason && (
                        <Stack direction="row" sx={{ gap: 0.5, alignItems: 'center' }}>
                          <RotationStatusIcon status="conflict" sx={{ fontSize: 15 }} />
                          <Typography variant="caption">{reason}</Typography>
                        </Stack>
                      )}
                    </Box>
                    <Typography variant="caption" color="text.secondary" sx={{ maxWidth: '32%', overflowWrap: 'anywhere' }}>
                      {bed
                        ? option.areaSqm === null ? t('columns.bed') : formatPlanArea(option.areaSqm, measurements)
                        : t(option.kind === 'location' ? 'columns.location' : 'columns.field')}
                    </Typography>
                    {selectedBed && <CheckIcon sx={{ fontSize: 18, flexShrink: 0 }} color="success" />}
                  </Box>
                );
              })}
            </Box>
            {((!hasBeds && !individual) || visible.length === 0) && (
              <Box sx={{ px: 1.5, py: 0.75 }}>
                <Typography variant="body2" role="status">
                  {!hasBeds && !individual ? t('bedPicker.emptyTitle')
                    : scopeOption ? t('bedPicker.noScopedMatches', { name: scopeOption.name })
                      : t('bedPicker.noMatches')}
                </Typography>
                {!hasBeds && !individual && (
                  <Link component={RouterLink} to="/app/fields-beds" sx={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
                    {t('bedPicker.openGrowingAreas')}
                  </Link>
                )}
                {outsideCount > 0 && (
                  <Button sx={touchButtonSx} onClick={() => changeScope(ALL_BEDS)} disabled={submitting}>
                    {t('bedPicker.showOutside', { count: outsideCount })}
                  </Button>
                )}
              </Box>
            )}
            {inScope && (
              <Button sx={{ ...touchButtonSx, alignSelf: 'flex-start', mx: 0.5 }}
                onClick={() => changeScope(ALL_BEDS)} disabled={submitting}>
                {t('bedPicker.searchAll')}
              </Button>
            )}
            <Box sx={{ px: 1.5, py: 0.75, borderTop: 1, borderColor: 'divider' }}>
              {(suggestions.isLoading || suggestions.isError) && (
                <Typography variant="caption" color="text.secondary" role="status" sx={{ display: 'block' }}>
                  {t(suggestions.isLoading ? 'rotation.checking' : 'rotation.checkError')}
                </Typography>
              )}
              <Typography id={hintId} variant="caption" color="text.secondary">
                {[
                  t('bedPicker.keyboardMove'),
                  active && t(activeAction),
                  t('bedPicker.keyboardCancel'),
                  inScope && !query && t('bedPicker.keyboardRemoveScope'),
                ].filter(Boolean).join(' · ')}
              </Typography>
            </Box>
          </Paper>
        </Popper>
      </Box>
    </SearchHighlightContext.Provider>
  );
}
