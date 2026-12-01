import { useMemo, useState } from 'react';
import { FormControl, FormControlLabel, FormHelperText, FormLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { Crop, PlanCultivationType, PlantingPlan, Season } from '../api/types';
import { MobilePlanFormDialog } from '../components/planting-plans/MobilePlanFormDialog';
import {
  buildRotationKey, useRotationAcceptanceDraft,
} from '../components/planting-plans/rotation/useRotationAcceptanceDraft';
import { parseGermanDateText, toIsoDateString } from '../components/data-grid/dateEditCellUtils';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { useTranslation } from '../i18n';
import { formatSeasonDate, resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { generateRows, type RowDirection } from '../planting-plans/plantLayouts';
import {
  areaPlanInput, findPlanCrop, planFormProblem, plantingDateFromSowingDate, plantsPerSqmOf,
  propagationChange, sowingDateDisabledReason, sowingDateFromPlantingDate, type LinkedPlanField,
} from './planFormRules';
import { buildMobileCreateForm, getSupplementalPlannedDates } from './plantingPlansUtils';
import { cultivationTypeSelectOptions } from './usePlantingPlanHierarchy';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import { usePlacementCrops } from './usePlacementCrops';

type Placement = 'area' | 'rows' | 'individual';

/** What the individual plant editor starts with when "Individual plants" is chosen. */
export interface IndividualPlantStart {
  crop: number;
  plantingDate: string;
  cultivation: PlanCultivationType | '';
}

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};

/** The crop's own spacing, else the one it inherits from its general crop. */
function cropSpacing(crop: Crop | undefined): { inRowM: number; rowM: number } | null {
  if (!crop) return null;
  const inRowCm = positive(crop.distance_within_row_cm ?? crop.effective_values?.distance_within_row_cm);
  const rowCm = positive(crop.row_spacing_cm ?? crop.effective_values?.row_spacing_cm);
  return inRowCm && rowCm ? { inRowM: inRowCm / 100, rowM: rowCm / 100 } : null;
}

/**
 * Creates a planting plan for one bed without leaving Graphic (#1637): the
 * planting plans page's form with its rotation, timing and overlap checks,
 * prefilled with the exact bed and validated by the same rules. A measured
 * bed can instead take generated rows over its whole area (#1582): the
 * preview uses the shared row fit, and the server derives area and count.
 * With `onIndividual` it is Graphic's one "Add plants" entry: individual
 * plants hand crop, date and cultivation to the individual plant editor,
 * which places them and saves the plan.
 */
export function GraphicalPlanCreateDialog({ bed, season, onClose, onCreated, onIndividual }: {
  bed: { id: number; label: string; widthM?: number | null; lengthM?: number | null };
  season?: Season;
  onClose: () => void;
  onCreated: (plan: PlantingPlan) => void;
  onIndividual?: (start: IndividualPlantStart) => void;
}) {
  const { t, i18n } = useTranslation(['plantingPlans', 'common', 'fields']);
  const numberLocale = resolveLocaleFromLanguage(i18n.language);
  const { crops } = usePlacementCrops('all');
  const [form, setForm] = useState(() => buildMobileCreateForm({ bedId: bed.id }));
  const [error, setError] = useState('');
  const [lastEdited, setLastEdited] = useState<LinkedPlanField | null>(null);
  const [saving, setSaving] = useState(false);
  const rotation = useRotationAcceptanceDraft();
  const cropList = useMemo(() => crops ?? [], [crops]);
  const cropOptions = useMemo(() => cropList.filter(crop => crop.id != null)
    .map(crop => ({ value: crop.id!, label: formatCropDisplayName(crop) })), [cropList]);
  const cultivationTypeOptions = useMemo(() => cultivationTypeSelectOptions(t), [t]);
  const seasonBounds = useMemo(() => {
    if (!season) return null;
    const locale = resolveSeasonDateLocale(i18n);
    return {
      startLabel: formatSeasonDate(season.start_date, locale), endLabel: formatSeasonDate(season.end_date, locale),
    };
  }, [i18n, season]);
  const contains = (isoDate: string | null) => !season || !isoDate
    || (isoDate >= season.start_date && isoDate <= season.end_date);
  const rotationKey = buildRotationKey(form.crop, form.bed, form.planting_date);
  const crop = findPlanCrop(cropList, form.crop);
  const [placement, setPlacement] = useState<Placement>('area');
  const [direction, setDirection] = useState<RowDirection>('along_length');
  const bedWidth = positive(bed.widthM);
  const bedLength = positive(bed.lengthM);
  const spacing = cropSpacing(crop);
  const rows = bedWidth && bedLength && spacing ? generateRows({
    widthM: bedWidth, lengthM: bedLength, direction,
    inRowSpacingM: spacing.inRowM, rowSpacingM: spacing.rowM,
  }) : null;
  const rowsUnavailable = !bedWidth || !bedLength ? t('plantingPlans:placement.needsMeasuredBed')
    : form.crop && !spacing ? t('plantingPlans:placement.needsSpacing') : null;
  const asRows = placement === 'rows';
  const rowsProblem = rowsUnavailable ?? (asRows && spacing && !rows?.rowCount ? t('plantingPlans:placement.noFit') : null);
  const asIndividual = placement === 'individual' && Boolean(onIndividual);
  const number = (value: number, digits = 2) => formatLocalizedNumber(value, numberLocale, { maximumFractionDigits: digits });

  const submit = async () => {
    if (asRows && rowsProblem) return;
    const problem = planFormProblem(form, crop, { bounds: seasonBounds, contains }, numberLocale, t, {
      individual: asRows || asIndividual,
    });
    if (asIndividual && !problem) {
      onIndividual!({
        crop: Number(form.crop), cultivation: form.cultivation_type,
        plantingDate: toIsoDateString(parseGermanDateText(form.planting_date)) ?? form.planting_date,
      });
      return;
    }
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    try {
      const { data } = await plantingPlanAPI.create({
        crop: Number(form.crop),
        bed: bed.id,
        planting_date: toIsoDateString(parseGermanDateText(form.planting_date)) ?? form.planting_date,
        ...getSupplementalPlannedDates(form),
        ...propagationChange(form, crop),
        cultivation_type: form.cultivation_type,
        notes: form.notes || '',
        ...(asRows ? {
          layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: bedWidth, length_m: bedLength, direction },
        } : areaPlanInput(form, lastEdited, numberLocale, t)),
        ...rotation.getPayload(rotationKey),
      } as PlantingPlan);
      onCreated(data);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, t, t('plantingPlans:errors.save')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <MobilePlanFormDialog open isEdit={false} form={form} setForm={setForm} error={error}
      title={t('fields:individualPlants.addTitle')}
      submitLabel={asIndividual ? t('plantingPlans:placement.continueToPlacement') : undefined}
      cropOptions={cropOptions} bedOptions={[{ value: bed.id, label: bed.label }]}
      cultivationTypeOptions={cultivationTypeOptions} numberLocale={numberLocale}
      plantingDateHelperText={seasonBounds ? t('plantingPlans:hints.plantingDateSeasonRange', {
        start: seasonBounds.startLabel, end: seasonBounds.endLabel,
      }) : undefined}
      getPlantsPerSqm={cropId => plantsPerSqmOf(findPlanCrop(cropList, cropId))}
      getSowingDateDisabledReason={value => sowingDateDisabledReason(value, findPlanCrop(cropList, value.crop), t)}
      getSowingDateFromPlantingDate={value => sowingDateFromPlantingDate(value, findPlanCrop(cropList, value.crop))}
      getPlantingDateFromSowingDate={value => plantingDateFromSowingDate(value, findPlanCrop(cropList, value.crop))}
      onLinkedFieldEdited={setLastEdited}
      // Individual plants get their count from the placement and take no area share.
      placementAreaSqm={asRows && bedWidth && bedLength ? bedWidth * bedLength : asIndividual ? 0 : null}
      placement={
        <FormControl>
          <FormLabel id={`plan-placement-${bed.id}`} sx={{ typography: 'body2' }}>
            {t('plantingPlans:placement.label')}</FormLabel>
          <RadioGroup row aria-labelledby={`plan-placement-${bed.id}`}
            value={asRows ? 'rows' : asIndividual ? 'individual' : 'area'}
            onChange={event => setPlacement(event.target.value as Placement)}>
            <FormControlLabel value="area" control={<Radio size="small" />} label={t('plantingPlans:placement.area')} />
            <FormControlLabel value="rows" control={<Radio size="small" />} label={t('plantingPlans:placement.rows')}
              disabled={!bedWidth || !bedLength || !spacing} />
            {onIndividual && <FormControlLabel value="individual" control={<Radio size="small" />}
              label={t('fields:individualPlants.title')} />}
          </RadioGroup>
          {asRows && spacing && <GraphicalRowDirectionField direction={direction} disabled={saving} onChange={setDirection} />}
          {asRows && rows && rows.rowCount > 0 ? (
            <Typography variant="body2" role="status" data-testid="plan-rows-preview">
              {t('plantingPlans:placement.rowsPreview', {
                count: rows.rowCount, rows: number(rows.rowCount, 0), length: number(rows.rowLengthM),
                plants: number(rows.rowCount * rows.plantsPerRow, 0),
              })}
            </Typography>
          ) : rowsProblem && !asIndividual ? <FormHelperText error={asRows} sx={{ mx: 0 }}>{rowsProblem}</FormHelperText> : null}
        </FormControl>
      }
      rotation={{
        planId: null, bedLabel: bed.label, acceptance: rotation.getControls(rotationKey),
        cultureLabel: cropOptions.find(option => String(option.value) === form.crop)?.label ?? '',
      }}
      submitting={saving} submitDisabled={asRows && Boolean(rowsProblem)} onClose={onClose} onSubmit={() => { void submit(); }} />
  );
}
