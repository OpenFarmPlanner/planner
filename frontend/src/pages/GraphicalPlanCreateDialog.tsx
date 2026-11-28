import { useMemo, useState } from 'react';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { PlantingPlan, Season } from '../api/types';
import { MobilePlanFormDialog } from '../components/planting-plans/MobilePlanFormDialog';
import {
  buildRotationKey, useRotationAcceptanceDraft,
} from '../components/planting-plans/rotation/useRotationAcceptanceDraft';
import { parseGermanDateText, toIsoDateString } from '../components/data-grid/dateEditCellUtils';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { useTranslation } from '../i18n';
import { formatSeasonDate, resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import {
  areaPlanInput, findPlanCrop, planFormProblem, plantingDateFromSowingDate, plantsPerSqmOf,
  propagationChange, sowingDateDisabledReason, sowingDateFromPlantingDate, type LinkedPlanField,
} from './planFormRules';
import { buildMobileCreateForm, getSupplementalPlannedDates } from './plantingPlansUtils';
import { cultivationTypeSelectOptions } from './usePlantingPlanHierarchy';
import { usePlacementCrops } from './usePlacementCrops';

/**
 * Creates a planting plan for one bed without leaving Graphic (#1637): the
 * planting plans page's form with its rotation, timing and overlap checks,
 * prefilled with the exact bed and validated by the same rules.
 */
export function GraphicalPlanCreateDialog({ bed, season, onClose, onCreated }: {
  bed: { id: number; label: string };
  season?: Season;
  onClose: () => void;
  onCreated: (plan: PlantingPlan) => void;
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

  const submit = async () => {
    const problem = planFormProblem(form, crop, { bounds: seasonBounds, contains }, numberLocale, t);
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
        ...areaPlanInput(form, lastEdited, numberLocale, t),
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
      rotation={{
        planId: null, bedLabel: bed.label, acceptance: rotation.getControls(rotationKey),
        cultureLabel: cropOptions.find(option => String(option.value) === form.crop)?.label ?? '',
      }}
      submitting={saving} onClose={onClose} onSubmit={() => { void submit(); }} />
  );
}
