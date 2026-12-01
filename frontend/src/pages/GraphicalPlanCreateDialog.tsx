import { useId, useMemo, useRef, useState } from 'react';
import {
  Button, Checkbox, FormControl, FormControlLabel, FormHelperText, FormLabel, Menu, MenuItem, Radio, RadioGroup, Typography,
} from '@mui/material';
import { plantingPlanAPI } from '../api/api';
import { extractApiErrorMessage } from '../api/errors';
import type { Crop, PlanCultivationType, PlantLayout, PlantingPlan, Season } from '../api/types';
import { MobilePlanFormDialog } from '../components/planting-plans/MobilePlanFormDialog';
import {
  buildRotationKey, useRotationAcceptanceDraft,
} from '../components/planting-plans/rotation/useRotationAcceptanceDraft';
import { parseGermanDateText, toIsoDateString } from '../components/data-grid/dateEditCellUtils';
import { formatCropDisplayName } from '../crops/cropDisplay';
import { useTranslation } from '../i18n';
import { formatSeasonDate, initialSeasonRecordDate, resolveSeasonDateLocale } from '../seasons/formatSeasonDate';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { generateRows, preferredRowDirection, type RowDirection } from '../planting-plans/plantLayouts';
import { proposeCropLayout } from '../planting-plans/cropLayoutPlacement';
import {
  areaPlanInput, findPlanCrop, planFormProblem, plantingDateFromSowingDate, plantsPerSqmOf,
  propagationChange, sowingDateDisabledReason, sowingDateFromPlantingDate, type LinkedPlanField,
} from './planFormRules';
import {
  buildMobileCreateForm, clearSupplementalPlannedDates, getAllowedCultivationTypesForCrop,
  getSupplementalPlannedDates, individualCropDefaults,
} from './plantingPlansUtils';
import { cultivationTypeSelectOptions } from './usePlantingPlanHierarchy';
import { GraphicalRowDirectionField } from './GraphicalRowDirectionField';
import { GraphicalRowSpacingFields, type RowSpacingDraft } from './GraphicalRowSpacingFields';
import { usePlacementCrops } from './usePlacementCrops';
import { DraftHistoryButtons } from './GraphicalContextToolbar';
import { emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep } from './draftHistory';
import type { CropLayoutCreation } from './useCropLayoutEdit';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

type Placement = 'area' | 'rows' | 'individual';

export interface CropPlacementBed {
  id: number;
  label: string;
  widthM?: number | null;
  lengthM?: number | null;
  reference?: boolean;
}

interface CreationPlacement {
  placement: Placement;
  direction?: RowDirection;
  spacing?: { crop: string; values: RowSpacingDraft };
  place?: boolean;
}

/** What the individual plant editor starts with when "Individual plants" is chosen. */
export interface IndividualPlantStart {
  crop: number;
  plantingDate: string;
  cultivation: PlanCultivationType | '';
  canopy?: Crop['estimated_canopy_diameter_m'];
}

const positive = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};

/** The crop's own spacing, else the one it inherits from its general crop. */
function cropSpacing(crop: Crop | undefined): RowSpacingDraft {
  const inRowCm = positive(crop?.distance_within_row_cm ?? crop?.effective_values?.distance_within_row_cm);
  const rowCm = positive(crop?.row_spacing_cm ?? crop?.effective_values?.row_spacing_cm);
  return { inRowSpacingM: inRowCm && inRowCm / 100, rowSpacingM: rowCm && rowCm / 100 };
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
export function GraphicalPlanCreateDialog({ bed, beds, season, onClose, onCreated, onIndividual, onPlace, createArea }: {
  bed?: CropPlacementBed;
  beds: readonly CropPlacementBed[];
  season?: Season;
  onClose: () => void;
  onCreated: (plan: PlantingPlan) => void;
  onIndividual?: (start: IndividualPlantStart) => void;
  onPlace?: (creation: CropLayoutCreation) => void;
  createArea?: { parcels: { id: number; name: string }[]; addBed: (parcel: number) => void; addParcel: () => void };
}) {
  const { t, i18n } = useTranslation(['plantingPlans', 'common', 'fields', 'hierarchy']);
  const placementId = useId();
  const numberLocale = resolveLocaleFromLanguage(i18n.language);
  const { crops } = usePlacementCrops('all');
  const [form, setForm] = useState(() => ({
    ...buildMobileCreateForm({ bedId: bed?.id }),
    planting_date: formatSeasonDate(initialSeasonRecordDate(season), 'de-DE'),
  }));
  const [error, setError] = useState('');
  const [lastEdited, setLastEdited] = useState<LinkedPlanField | null>(null);
  const [saving, setSaving] = useState(false);
  const [pickedCultivation, setPickedCultivation] = useState<PlanCultivationType>();
  const typingSpacing = useRef(false);
  const [parcelMenu, setParcelMenu] = useState<HTMLButtonElement | null>(null);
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
  const allowedCultivation = getAllowedCultivationTypesForCrop(crop);
  const [draft, setDraft] = useState(() => ({
    value: { placement: beds.length ? 'area' : 'individual' } as CreationPlacement,
    history: emptyDraftHistory<CreationPlacement>(),
  }));
  const cultivationFor = (cropId: string, placement: Placement) => {
    const allowed = getAllowedCultivationTypesForCrop(findPlanCrop(cropList, cropId));
    if (pickedCultivation && allowed.includes(pickedCultivation)) return pickedCultivation;
    if (placement === 'individual') return individualCropDefaults(Number(cropId), cropList).cultivation;
    return allowed.includes('pre_cultivation') ? 'pre_cultivation' : allowed[0];
  };
  const updatePlacement = (placement: Placement) => {
    const method = cultivationFor(form.crop, placement);
    if (method === form.cultivation_type) return;
    setForm(previous => {
      const next = { ...previous, ...clearSupplementalPlannedDates, cultivation_type: method };
      return { ...next, sowing_date: sowingDateFromPlantingDate(next, crop) };
    });
  };
  const changeDraft = (values: Partial<CreationPlacement>, startStep = true) => {
    if (values.placement) updatePlacement(values.placement);
    setDraft(current => ({ value: { ...current.value, ...values },
      history: startStep ? recordDraftStep(current.history, current.value) : current.history }));
  };
  const step = (direction: 'undo' | 'redo') => {
    typingSpacing.current = false;
    const result = (direction === 'undo' ? undoDraftStep : redoDraftStep)(draft.history, draft.value);
    if (!result) return;
    if (result.value.placement !== draft.value.placement) updatePlacement(result.value.placement);
    setDraft(result);
  };
  const selectedBed = beds.find(option => String(option.id) === form.bed);
  const bedWidth = positive(Math.floor(Number(selectedBed?.widthM) * 100 + 1e-8) / 100);
  const bedLength = positive(Math.floor(Number(selectedBed?.lengthM) * 100 + 1e-8) / 100);
  const measuredForRows = !selectedBed?.reference && bedLength !== null && bedWidth !== null;
  const { placement } = draft.value;
  const direction = draft.value.direction ?? preferredRowDirection(
    measuredForRows ? bedLength : null, measuredForRows ? bedWidth : null,
  );
  const suggested = cropSpacing(crop);
  const spacing = draft.value.spacing?.crop === form.crop ? draft.value.spacing.values : suggested;
  const validSpacing = spacing.inRowSpacingM && spacing.rowSpacingM;
  const rows = measuredForRows && spacing.inRowSpacingM && spacing.rowSpacingM ? generateRows({
    widthM: bedWidth, lengthM: bedLength, direction,
    inRowSpacingM: spacing.inRowSpacingM, rowSpacingM: spacing.rowSpacingM,
  }) : null;
  const rowsUnavailable = selectedBed && !measuredForRows ? t('plantingPlans:placement.needsMeasuredBed')
    : form.crop && !validSpacing ? t('plantingPlans:placement.needsSpacing') : null;
  const asRows = placement === 'rows';
  const tighter = asRows && ((spacing.inRowSpacingM && suggested.inRowSpacingM && spacing.inRowSpacingM < suggested.inRowSpacingM)
    || (spacing.rowSpacingM && suggested.rowSpacingM && spacing.rowSpacingM < suggested.rowSpacingM));
  const rowsProblem = rowsUnavailable ?? (asRows && selectedBed && !rows?.rowCount ? t('plantingPlans:placement.noFit') : null);
  const asIndividual = placement === 'individual' && Boolean(onIndividual);
  const hasMeasuredBed = beds.some(option => Number(option.widthM) >= 0.01 && Number(option.lengthM) >= 0.01);
  const hasCanopy = Number(crop && individualCropDefaults(Number(form.crop), cropList).canopy) > 0;
  const denseRows = allowedCultivation.includes('direct_sowing') && suggested.inRowSpacingM !== null
    && suggested.inRowSpacingM <= 0.1 && Boolean(suggested.rowSpacingM);
  const suggestion = hasCanopy && onIndividual ? t('fields:individualPlants.title')
    : denseRows && hasMeasuredBed ? t('plantingPlans:placement.rows') : null;
  const canPlace = Boolean(onPlace && bedWidth && bedLength && !asIndividual);
  const place = canPlace && Boolean(draft.value.place);
  const rowsBlocked = asRows && (place ? rowsUnavailable : rowsProblem);
  const number = (value: number, digits = 2) => formatLocalizedNumber(value, numberLocale, { maximumFractionDigits: digits });

  const submit = async () => {
    if (rowsBlocked) return;
    const problem = planFormProblem(form, crop, { bounds: seasonBounds, contains }, numberLocale, t, {
      individual: asRows || asIndividual, requiresBed: !asIndividual,
    });
    if (asIndividual && !problem) {
      const defaults = individualCropDefaults(Number(form.crop), cropList);
      onIndividual!({
        ...defaults, cultivation: form.cultivation_type || defaults.cultivation,
        plantingDate: toIsoDateString(parseGermanDateText(form.planting_date)) ?? form.planting_date,
      });
      return;
    }
    if (problem || !selectedBed) {
      setError(problem ?? t('plantingPlans:errors.save'));
      return;
    }
    const layout: PlantLayout | null = asRows && bedWidth && bedLength
      ? { kind: 'rows', x_m: 0, y_m: 0, width_m: bedWidth, length_m: bedLength, direction } : null;
    const input: PlantingPlan = {
      crop: Number(form.crop),
      bed: selectedBed.id,
      planting_date: toIsoDateString(parseGermanDateText(form.planting_date)) ?? form.planting_date,
      ...getSupplementalPlannedDates(form),
      ...propagationChange(form, crop),
      cultivation_type: form.cultivation_type,
      notes: form.notes || '',
      ...(layout ? {
        layout,
        ...(spacing.inRowSpacingM !== suggested.inRowSpacingM && { in_row_spacing_m: spacing.inRowSpacingM }),
        ...(spacing.rowSpacingM !== suggested.rowSpacingM && { row_spacing_m: spacing.rowSpacingM }),
      } : areaPlanInput(form, lastEdited, numberLocale, t)),
      ...rotation.getPayload(rotationKey),
    };
    if (place && onPlace && bedWidth && bedLength) {
      const { area_input_unit, area_input_value, ...positionedInput } = input;
      const density = plantsPerSqmOf(crop);
      const requestedArea = area_input_value == null ? null : Number(area_input_value);
      if (requestedArea !== null && requestedArea <= 0) {
        setError(t('common:validation.areaInputPositive'));
        return;
      }
      if (requestedArea !== null && area_input_unit === 'PLANTS' && !density) {
        setError(t('common:validation.areaInputPlantsSpacingMissing'));
        return;
      }
      const area = requestedArea !== null && area_input_unit === 'PLANTS' && density ? requestedArea / density : requestedArea;
      const bed = { widthM: bedWidth, lengthM: bedLength };
      onPlace({ input: positionedInput, bed, name: crop ? formatCropDisplayName(crop) : '', plantsPerSqm: density,
        layout: layout ?? proposeCropLayout({ ...input, area_usage_sqm: area ?? undefined }, bed),
        suggestDirection: asRows && draft.value.direction === undefined,
        spacing: spacing.inRowSpacingM && spacing.rowSpacingM
          ? { in_row_m: spacing.inRowSpacingM, row_m: spacing.rowSpacingM } : null,
        recommendedSpacing: suggested.inRowSpacingM && suggested.rowSpacingM
          ? { in_row_m: suggested.inRowSpacingM, row_m: suggested.rowSpacingM } : null,
      });
      return;
    }
    setSaving(true);
    try {
      const { data } = await plantingPlanAPI.create(input);
      onCreated(data);
    } catch (failure) {
      setError(extractApiErrorMessage(failure, t, t('plantingPlans:errors.save')));
    } finally {
      setSaving(false);
    }
  };

  return (
    <MobilePlanFormDialog open isEdit={false} form={form} setForm={setForm} error={error}
      title={t('fields:individualPlants.addTitle')} container={getGraphicalPortalContainer}
      submitLabel={asIndividual || place ? t('plantingPlans:placement.continueToPlacement') : undefined}
      cropOptions={cropOptions} bedOptions={beds.map(option => ({ value: option.id, label: option.label }))}
      hideBed={asIndividual}
      cultivationTypeOptions={cultivationTypeOptions.filter(option => allowedCultivation.includes(option.value))}
      cultivationForCrop={cropId => cultivationFor(cropId, placement)}
      onCultivationChange={setPickedCultivation}
      numberLocale={numberLocale}
      plantingDateHelperText={seasonBounds ? t('plantingPlans:hints.plantingDateSeasonRange', {
        start: seasonBounds.startLabel, end: seasonBounds.endLabel,
      }) : undefined}
      getPlantsPerSqm={cropId => plantsPerSqmOf(findPlanCrop(cropList, cropId))}
      getSowingDateDisabledReason={value => sowingDateDisabledReason(value, findPlanCrop(cropList, value.crop), t)}
      getSowingDateFromPlantingDate={value => sowingDateFromPlantingDate(value, findPlanCrop(cropList, value.crop))}
      getPlantingDateFromSowingDate={value => plantingDateFromSowingDate(value, findPlanCrop(cropList, value.crop))}
      onLinkedFieldEdited={setLastEdited}
      // Individual plants get their count from the placement and take no area share.
      placementAreaSqm={asRows ? (bedWidth ?? 0) * (bedLength ?? 0) : asIndividual ? 0 : null}
      placement={form.crop && (
        <FormControl sx={{ gridColumn: '1 / -1' }}>
          <FormLabel id={placementId} sx={{ typography: 'body2' }}>
            {t('plantingPlans:placement.label')}</FormLabel>
          <RadioGroup row aria-labelledby={placementId}
            value={asRows ? 'rows' : asIndividual ? 'individual' : 'area'}
            onChange={event => changeDraft({ placement: event.target.value as Placement })}>
            <FormControlLabel value="area" control={<Radio size="small" />} label={t('plantingPlans:placement.area')}
              disabled={!beds.length} />
            <FormControlLabel value="rows" control={<Radio size="small" />} label={t('plantingPlans:placement.rows')}
              disabled={!beds.length || Boolean(selectedBed && !measuredForRows)} />
            {onIndividual && <FormControlLabel value="individual" control={<Radio size="small" />}
              label={t('fields:individualPlants.title')} />}
          </RadioGroup>
          {suggestion && <FormHelperText sx={{ mx: 0 }}>
            {t('fields:graphical.cropLayout.suggestedRepresentation', { choice: suggestion })}
          </FormHelperText>}
          {!hasMeasuredBed && createArea && <>
            <Button size="small" sx={{ minHeight: 44, alignSelf: 'start' }}
              aria-haspopup={createArea.parcels.length > 1 ? 'menu' : undefined}
              aria-expanded={createArea.parcels.length > 1 ? Boolean(parcelMenu) : undefined}
              onClick={event => {
                if (createArea.parcels.length > 1) setParcelMenu(event.currentTarget);
                else if (createArea.parcels.length === 1) createArea.addBed(createArea.parcels[0].id);
                else createArea.addParcel();
              }}>
              {t(createArea.parcels.length ? 'hierarchy:actions.addBed' : 'hierarchy:actions.addField')}
            </Button>
            <Menu anchorEl={parcelMenu} open={Boolean(parcelMenu)} onClose={() => setParcelMenu(null)}
              container={getGraphicalPortalContainer()}
              slotProps={{ list: { 'aria-label': t('hierarchy:actions.addBed') } }}>
              {createArea.parcels.map(parcel => <MenuItem key={parcel.id} onClick={() => createArea.addBed(parcel.id)}>
                {parcel.name}
              </MenuItem>)}
            </Menu>
          </>}
          {canPlace && <FormControlLabel label={t('fields:graphical.cropLayout.place')}
            control={<Checkbox size="small" checked={place} disabled={saving}
              onChange={event => changeDraft({ place: event.target.checked })} />} />}
          {asRows && <>
            <GraphicalRowDirectionField direction={direction} disabled={saving} onChange={direction => changeDraft({ direction })} />
            <GraphicalRowSpacingFields values={spacing} disabled={saving} onBlur={() => { typingSpacing.current = false; }}
              onChange={(field, value) => {
                const startStep = !typingSpacing.current;
                typingSpacing.current = true;
                changeDraft({ spacing: { crop: form.crop, values: { ...spacing, [field]: value } } }, startStep);
              }} />
          </>}
          {asRows && rows && rows.rowCount > 0 ? (
            <Typography variant="body2" role="status" data-testid="plan-rows-preview">
              {t('plantingPlans:placement.rowsPreview', {
                count: rows.rowCount, rows: number(rows.rowCount, 0), length: number(rows.rowLengthM),
                plants: number(rows.rowCount * rows.plantsPerRow, 0),
              })}
            </Typography>
          ) : asRows && rowsProblem ? <FormHelperText error sx={{ mx: 0 }}>{rowsProblem}</FormHelperText> : null}
          {tighter && <FormHelperText sx={{ mx: 0 }}>{t('fields:graphical.cropLayout.tighterSpacing')}</FormHelperText>}
        </FormControl>
      )}
      draftActions={Boolean(draft.history.past.length || draft.history.future.length) && <DraftHistoryButtons
        canUndo={Boolean(draft.history.past.length)} canRedo={Boolean(draft.history.future.length)}
        disabled={saving} onUndo={() => step('undo')} onRedo={() => step('redo')} />}
      rotation={!asIndividual && selectedBed ? {
        planId: null, bedLabel: selectedBed.label, acceptance: rotation.getControls(rotationKey),
        cultureLabel: cropOptions.find(option => String(option.value) === form.crop)?.label ?? '',
      } : undefined}
      submitting={saving} submitDisabled={(!asIndividual && !selectedBed) || Boolean(rowsBlocked)}
      onClose={onClose} onSubmit={() => { void submit(); }} />
  );
}
