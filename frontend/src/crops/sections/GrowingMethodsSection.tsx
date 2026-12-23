import { useEffect, useRef, useState } from 'react';
import {
  Box, Button, FormControl, FormHelperText, IconButton, InputLabel, MenuItem, Select, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import DeleteIcon from '@mui/icons-material/Delete';
import type { TFunction } from 'i18next';

import type { CropGrowingMethod, CultivationType, EffectiveCropGrowingMethod } from '../../api/types';
import {
  GROWING_METHODS_FIELD,
  MAX_GROWING_METHODS,
  emptyGrowingMethod,
  growingMethodErrors,
  growingMethodWindowKinds,
  moveGrowingMethod,
  withCultivationType,
} from '../growingMethods';
import { formatTimingWindows, windowsOfKind } from '../timingWindows';
import { formGridFieldSx, formGridSx } from './styles.tsx';
import { TimingWindowsSection } from './TimingWindowsSection';

/** The crop values a method falls back to, shown as placeholders. */
export interface GrowingMethodCropValues {
  growth_duration_days?: number | null;
  harvest_duration_days?: number | null;
  propagation_duration_days?: number | null;
  row_spacing_cm?: number | null;
  distance_within_row_cm?: number | null;
}

type NumberField = keyof GrowingMethodCropValues;

const CULTIVATION_LABEL_KEYS: Record<CultivationType, string> = {
  pre_cultivation: 'form.cultivationTypePreCultivation',
  direct_sowing: 'form.cultivationTypeDirectSowing',
};
const FIELD_LABEL_KEYS: Record<NumberField, string> = {
  growth_duration_days: 'form.growthDurationDays',
  harvest_duration_days: 'form.harvestDurationDays',
  propagation_duration_days: 'form.propagationDurationDays',
  row_spacing_cm: 'form.rowSpacingCm',
  distance_within_row_cm: 'form.distanceWithinRowCm',
};

const cardSx = {
  border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5, minWidth: 0,
  display: 'flex', flexDirection: 'column', gap: 1.5,
} as const;
const headerSx = { display: 'flex', alignItems: 'flex-start', gap: 0.5, minWidth: 0 } as const;

const methodLabel = (method: CropGrowingMethod, index: number, t: TFunction): string => (
  method.name.trim() || t('growingMethods.unnamed', { number: index + 1 })
);

interface GrowingMethodsSectionProps {
  methods: CropGrowingMethod[];
  onChange: (methods: CropGrowingMethod[]) => void;
  errors: Record<string, string>;
  t: TFunction;
  /** The crop's cultivation types; a method picks one of them. */
  cultivationTypes: CultivationType[];
  cropValues: GrowingMethodCropValues;
}

type MoveDirection = 'up' | 'down';
type FocusTarget = { index: number; control: 'name' | MoveDirection };

interface MethodCardProps {
  method: CropGrowingMethod;
  index: number;
  count: number;
  errors: Record<string, string>;
  t: TFunction;
  cultivationTypes: CultivationType[];
  cropValues: GrowingMethodCropValues;
  nameRef: (input: HTMLInputElement | null) => void;
  arrowRef: (direction: MoveDirection, button: HTMLButtonElement | null) => void;
  onChange: (method: CropGrowingMethod) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}

function MethodNumberField({
  method, field, errors, t, cropValue, onChange,
}: {
  method: CropGrowingMethod; field: NumberField; errors: Record<string, string>; t: TFunction;
  cropValue: number | null | undefined; onChange: (value: number | null) => void;
}) {
  return (
    <TextField
      sx={formGridFieldSx}
      type="number"
      label={t(FIELD_LABEL_KEYS[field])}
      placeholder={cropValue == null ? undefined : t('growingMethods.cropValue', { value: cropValue })}
      value={method[field] ?? ''}
      onChange={(event) => onChange(event.target.value === '' ? null : Number(event.target.value))}
      error={Boolean(errors[field])}
      helperText={errors[field]}
      slotProps={{ htmlInput: { min: 0, step: 1, inputMode: 'numeric' }, inputLabel: { shrink: true } }}
    />
  );
}

function MethodCard({
  method, index, count, errors, t, cultivationTypes, cropValues, nameRef, arrowRef, onChange, onMove, onRemove,
}: MethodCardProps) {
  const label = methodLabel(method, index, t);
  const ownErrors = growingMethodErrors(errors, index);
  const selectId = `growing-method-${index}-cultivation-type`;
  const types = cultivationTypes.includes(method.cultivation_type)
    ? cultivationTypes : [...cultivationTypes, method.cultivation_type];
  const numberFields: NumberField[] = [
    'growth_duration_days', 'harvest_duration_days',
    ...(method.cultivation_type === 'pre_cultivation' ? ['propagation_duration_days' as const] : []),
    // The order of the crop's own spacing fields.
    'distance_within_row_cm', 'row_spacing_cm',
  ];
  const setValue = (field: NumberField, value: number | null) => onChange({ ...method, [field]: value });
  return (
    <Box component="li" sx={cardSx} role="group" aria-label={label} data-testid="growing-method-card">
      <Box sx={headerSx}>
        <TextField
          sx={{ flex: 1, minWidth: 0 }}
          label={t('form.name')}
          placeholder={t('growingMethods.namePlaceholder')}
          required
          value={method.name}
          inputRef={nameRef}
          onChange={(event) => onChange({ ...method, name: event.target.value })}
          error={Boolean(ownErrors.name)}
          helperText={ownErrors.name}
          slotProps={{ htmlInput: { maxLength: 100 } }}
        />
        <IconButton type="button" aria-label={t('growingMethods.moveUp', { name: label })}
          ref={(button) => arrowRef('up', button)} disabled={index === 0} onClick={() => onMove(index - 1)}>
          <ArrowUpwardIcon fontSize="small" />
        </IconButton>
        <IconButton type="button" aria-label={t('growingMethods.moveDown', { name: label })}
          ref={(button) => arrowRef('down', button)} disabled={index === count - 1} onClick={() => onMove(index + 1)}>
          <ArrowDownwardIcon fontSize="small" />
        </IconButton>
        <IconButton type="button" color="error" aria-label={t('growingMethods.remove', { name: label })} onClick={onRemove}>
          <DeleteIcon fontSize="small" />
        </IconButton>
      </Box>
      <Box sx={formGridSx}>
        <FormControl sx={formGridFieldSx} error={Boolean(ownErrors.cultivation_type)}>
          <InputLabel id={`${selectId}-label`}>{t('form.cultivationType')}</InputLabel>
          <Select
            labelId={`${selectId}-label`}
            label={t('form.cultivationType')}
            value={method.cultivation_type}
            aria-describedby={ownErrors.cultivation_type ? `${selectId}-error` : undefined}
            onChange={(event) => onChange(withCultivationType(method, event.target.value as CultivationType))}
          >
            {types.map((type) => (
              <MenuItem key={type} value={type}>{t(CULTIVATION_LABEL_KEYS[type])}</MenuItem>
            ))}
          </Select>
          {ownErrors.cultivation_type ? (
            <FormHelperText id={`${selectId}-error`}>{ownErrors.cultivation_type}</FormHelperText>
          ) : null}
        </FormControl>
        {numberFields.map((field) => (
          <MethodNumberField key={field} method={method} field={field} errors={ownErrors} t={t}
            cropValue={cropValues[field]} onChange={(value) => setValue(field, value)} />
        ))}
      </Box>
      <TimingWindowsSection
        windows={method.timing_windows}
        errors={ownErrors}
        onChange={(windows) => onChange({ ...method, timing_windows: windows })}
        t={t}
        kinds={growingMethodWindowKinds(method.cultivation_type)}
        showTitle={false}
      />
    </Box>
  );
}

/**
 * The crop form's growing methods (#2912). Without methods only the add
 * button shows, so a crop that does not use them keeps its form.
 */
export function GrowingMethodsSection({
  methods, onChange, errors, t, cultivationTypes, cropValues,
}: GrowingMethodsSectionProps) {
  const addButton = useRef<HTMLButtonElement | null>(null);
  const nameInputs = useRef<(HTMLInputElement | null)[]>([]);
  const arrows = useRef<Partial<Record<MoveDirection, HTMLButtonElement | null>>[]>([]);
  // A new method's name field, or the other arrow of a method moved to an end
  // (whose pressed arrow is then disabled), takes the focus once rendered.
  const pendingFocus = useRef<FocusTarget | null>(null);
  // Keyed rows, so moving a method keeps its window editor state with it.
  const [keys, setKeys] = useState<{ ids: number[]; next: number }>(() => ({
    ids: methods.map((_, index) => index), next: methods.length,
  }));
  let { ids, next } = keys;
  if (ids.length !== methods.length) {
    ids = methods.map((_, index) => ids[index] ?? next++);
    setKeys({ ids, next });
  }

  useEffect(() => {
    const target = pendingFocus.current;
    if (target === null) return;
    const control = target.control === 'name'
      ? nameInputs.current[target.index]
      : arrows.current[target.index]?.[target.control];
    control?.focus();
    pendingFocus.current = null;
  });

  const add = (): void => {
    onChange([...methods, emptyGrowingMethod(cultivationTypes[0] ?? 'pre_cultivation')]);
    setKeys({ ids: [...ids, next], next: next + 1 });
    pendingFocus.current = { index: methods.length, control: 'name' };
  };
  const update = (index: number) => (method: CropGrowingMethod): void => {
    onChange(methods.map((current, currentIndex) => (currentIndex === index ? method : current)));
  };
  const move = (from: number) => (to: number): void => {
    onChange(moveGrowingMethod(methods, from, to));
    setKeys({ ids: moveGrowingMethod(ids, from, to), next });
    if (to === 0) pendingFocus.current = { index: to, control: 'down' };
    else if (to === methods.length - 1) pendingFocus.current = { index: to, control: 'up' };
  };
  const remove = (index: number) => (): void => {
    onChange(methods.filter((_, currentIndex) => currentIndex !== index));
    setKeys({ ids: ids.filter((_, currentIndex) => currentIndex !== index), next });
    addButton.current?.focus();
  };
  const listError = errors[GROWING_METHODS_FIELD];

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }} data-testid="growing-methods-section">
      {methods.length > 0 ? (
        <Typography variant="h6" sx={{ mt: 1 }}>{t('growingMethods.sectionTitle')}</Typography>
      ) : null}
      {listError ? <FormHelperText error>{listError}</FormHelperText> : null}
      {methods.length > 0 ? (
        <Box component="ul" aria-label={t('growingMethods.sectionTitle')}
          sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {methods.map((method, index) => (
            <MethodCard
              key={ids[index]}
              method={method}
              index={index}
              count={methods.length}
              errors={errors}
              t={t}
              cultivationTypes={cultivationTypes}
              cropValues={cropValues}
              nameRef={(input) => { nameInputs.current[index] = input; }}
              arrowRef={(direction, button) => { arrows.current[index] = { ...arrows.current[index], [direction]: button }; }}
              onChange={update(index)}
              onMove={move(index)}
              onRemove={remove(index)}
            />
          ))}
        </Box>
      ) : null}
      {methods.length < MAX_GROWING_METHODS ? (
        <Box>
          <Button type="button" size="small" color="success" startIcon={<AddIcon />} ref={addButton} onClick={add}>
            {t('growingMethods.add')}
          </Button>
        </Box>
      ) : null}
    </Box>
  );
}

/** A linked Sorte's read-only view of the methods it offers from its Kultur. */
export function InheritedGrowingMethods({ methods, t }: { methods: EffectiveCropGrowingMethod[]; t: TFunction }) {
  if (methods.length === 0) return null;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }} data-testid="inherited-growing-methods">
      <Typography variant="h6" sx={{ mt: 1 }}>{t('growingMethods.sectionTitle')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('growingMethods.inheritedHint')}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
        {methods.map((method) => (
          <Typography component="li" variant="body2" key={method.id} sx={{ overflowWrap: 'anywhere' }}>
            {[
              method.name,
              t(CULTIVATION_LABEL_KEYS[method.cultivation_type]),
              ...growingMethodWindowKinds(method.cultivation_type).flatMap((kind) => {
                const text = formatTimingWindows(windowsOfKind(method.timing_windows, kind), t);
                return text ? [`${t(`timingWindows.categoryHeadings.${kind}`)} ${text}`] : [];
              }),
            ].join(' · ')}
          </Typography>
        ))}
      </Box>
    </Box>
  );
}
