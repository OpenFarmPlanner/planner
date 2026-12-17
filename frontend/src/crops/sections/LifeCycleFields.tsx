import { Box, FormControl, FormHelperText, InputLabel, MenuItem, TextField } from '@mui/material';
import type { TFunction } from 'i18next';
import type { Crop } from '../../api/types';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { FieldInfoButton } from '../FieldInfoButton';
import { buildFieldEndAdornment } from '../fieldEndAdornment';
import { libraryPinSelectSx } from '../libraryFieldPin';
import type { GetLibraryFieldPinProps } from '../libraryFieldPinProps';
import { PLANNING_TYPES, SITE_HEALTH_CHOICES, isPlanningType, type PlanningType } from '../siteHealth';
import { mergeVarietyFieldSx, type GetVarietyFieldHighlightSx } from '../varietyValueAccent';
import { formGridFieldSx, formGridSx } from './styles';

/**
 * How the planning-type field behaves (#2395):
 * - `default`: a project Kultur or free-text Sorte; blank means single-cycle.
 * - `inherit`: a species-linked Sorte; blank inherits the Kultur's default.
 * - `recommendation`: the crop library; blank means no recommendation.
 */
export type PlanningTypeFieldMode = 'default' | 'inherit' | 'recommendation';

interface Props {
  formData: Partial<Crop>;
  errors: Readonly<Record<string, string>>;
  onChange: <K extends keyof Crop>(name: K, value: Crop[K]) => void;
  t: TFunction;
  getFieldHighlightSx?: GetVarietyFieldHighlightSx;
  getFieldPinProps?: GetLibraryFieldPinProps;
  isPerennial: boolean;
  inheritedStandingTime?: Crop['standing_time_years'];
  planningTypeMode: PlanningTypeFieldMode;
  /** The value a blank field takes from the Kultur or general library entry. */
  inheritedPlanningType?: PlanningType | null;
}

function planningTypeBlankLabel(
  mode: PlanningTypeFieldMode, inherited: PlanningType | null | undefined, t: TFunction,
): string | null {
  if (inherited) {
    return t('siteHealth.inheritedPlanningType', { value: t(`siteHealth.values.planning_type.${inherited}`) });
  }
  return mode === 'recommendation' ? t('noData') : null;
}

export function LifeCycleFields({
  formData, errors, onChange, t, getFieldHighlightSx, getFieldPinProps,
  isPerennial, inheritedStandingTime, planningTypeMode, inheritedPlanningType,
}: Props) {
  const lifeCyclePin = getFieldPinProps?.('life_cycle');
  const standingTimePin = getFieldPinProps?.('standing_time_years');
  const standingTimeError = errors.standing_time_years;
  const planningTypeLabel = t(planningTypeMode === 'recommendation'
    ? 'siteHealth.fields.recommended_planning_type' : 'siteHealth.fields.planning_type');
  const ownPlanningType = isPlanningType(formData.planning_type) ? formData.planning_type : '';
  const blankLabel = planningTypeMode === 'default' ? null
    : planningTypeBlankLabel(planningTypeMode, inheritedPlanningType, t);
  const planningTypeValue = blankLabel === null && !ownPlanningType ? 'single_cycle' : ownPlanningType;
  return (
    <Box sx={formGridSx} role="group" aria-label={t('form.generalInfoSectionTitle')}>
      <FormControl sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('life_cycle'), lifeCyclePin?.fieldSx)}>
        <InputLabel id="crop-life_cycle-label">{t('siteHealth.fields.life_cycle')}</InputLabel>
        <Select
          labelId="crop-life_cycle-label"
          label={t('siteHealth.fields.life_cycle')}
          value={formData.life_cycle ?? ''}
          endAdornment={lifeCyclePin?.endAdornment}
          sx={lifeCyclePin ? libraryPinSelectSx : undefined}
          onChange={event => onChange('life_cycle', String(event.target.value) as Crop['life_cycle'])}
        >
          <MenuItem value="">{t('noData')}</MenuItem>
          {SITE_HEALTH_CHOICES.life_cycle.map(value => (
            <MenuItem key={value} value={value}>{t(`siteHealth.values.life_cycle.${value}`)}</MenuItem>
          ))}
        </Select>
      </FormControl>
      <FormControl sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('planning_type'))}>
        <InputLabel id="crop-planning_type-label">{planningTypeLabel}</InputLabel>
        <Select
          labelId="crop-planning_type-label"
          label={planningTypeLabel}
          value={planningTypeValue}
          aria-describedby={errors.planning_type ? 'crop-planning_type-error' : undefined}
          error={Boolean(errors.planning_type)}
          onChange={event => onChange('planning_type', String(event.target.value) as Crop['planning_type'])}
        >
          {blankLabel !== null ? <MenuItem value="">{blankLabel}</MenuItem> : null}
          {PLANNING_TYPES.map(value => (
            <MenuItem key={value} value={value}>{t(`siteHealth.values.planning_type.${value}`)}</MenuItem>
          ))}
        </Select>
        {errors.planning_type ? (
          <FormHelperText id="crop-planning_type-error" error>{errors.planning_type}</FormHelperText>
        ) : null}
      </FormControl>
      {isPerennial ? (
        <TextField
          sx={mergeVarietyFieldSx(formGridFieldSx, getFieldHighlightSx?.('standing_time_years'), standingTimePin?.fieldSx)}
          label={t('siteHealth.fields.standing_time_years')}
          type="number"
          value={formData.standing_time_years ?? ''}
          placeholder={inheritedStandingTime == null ? undefined : String(inheritedStandingTime)}
          error={Boolean(standingTimeError)}
          helperText={standingTimeError}
          onChange={event => onChange('standing_time_years', event.target.value === '' ? null : Number(event.target.value))}
          slotProps={{
            htmlInput: { min: 1, step: 1 },
            inputLabel: { shrink: true },
            input: {
              endAdornment: buildFieldEndAdornment(
                <FieldInfoButton
                  title={t('siteHealth.standingTimeHelp')}
                  ariaLabel={t('form.fieldInfoAriaLabel', { field: t('siteHealth.fields.standing_time_years') })}
                />,
                standingTimePin,
              ),
            },
          }}
        />
      ) : null}
    </Box>
  );
}
