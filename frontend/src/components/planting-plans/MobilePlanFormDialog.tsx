import { GerminationInfo } from "./GerminationInfo";
import type { Dispatch, FormEvent, ReactNode, SetStateAction } from "react";
import { useEffect, useId, useRef, useState } from "react";
import CalendarTodayIcon from "@mui/icons-material/CalendarToday";
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormHelperText,
  IconButton,
  InputAdornment,
  InputLabel,
  Link,
  MenuItem,
  Stack,
  TextField,
} from "@mui/material";

import type { Crop, CultivationType, PlanCultivationType } from "../../api/types";
import type { PlanningType } from "../../crops/siteHealth";
import type { PlantDensity } from "../../planting-plans/plantDensity";
import { useMeasurements } from "../../hooks/useMeasurements";
import { useTranslation } from "../../i18n";
import {
  formatLocalizedNumberForInput,
  parseLocalizedNumber,
} from "../../utils/numberLocalization";
import { findFirstInvalidControl, focusFirstInvalidField } from "../../utils/formValidation";
import type { SearchableSelectOption } from "../data-grid";
import { formatEditableDate, getDatePlaceholder, parseEditableDateText } from "../data-grid/dateEditCellUtils";
import { toIsoDateString } from "../data-grid/dateEditCellUtils";
import { DisabledActionTooltip } from "../DisabledActionTooltip";
import type { PlanFormFieldErrors } from "../../pages/planFormRules";
import { isDirectSowingPlan } from "../../pages/planSowingDate";
import type { MobileCreateFormState } from "../../pages/plantingPlansUtils";
import {
  clearSupplementalPlannedDates, cultivationForNewPlan, getAllowedCultivationTypesForCrop,
} from "../../pages/plantingPlansUtils";
import { PLAN_AREA_INPUT_FORMAT, readPlanArea } from "../../planting-plans/planAreaPlants";
import type { CultivationTypeSelectOption } from "../../pages/usePlantingPlanHierarchy";
import { TypeaheadSelect as Select } from "../inputs/TypeaheadSelect";
import {
  compactFieldSx,
  formRowSx,
  fullWidthFieldSx,
  smallStackedFieldSx,
  wideSingleColumnFieldSx,
} from "../forms/formLayout";
import { BedSuggestionsPanel } from "./rotation/BedSuggestionsPanel";
import { RotationCheckPanel, type RotationAcceptanceControls } from "./rotation/RotationCheckPanel";
import {
  type TimingWindowCheckTarget,
  useHarvestOverlapCheck,
  useTimingWindowCheck,
} from "./rotation/useRotationQueries";
import { HarvestStartField } from "./HarvestStartField";
import { TimingWindowAlert } from "./TimingWindowInfo";
import { GrowthDurationAlert } from "./GrowthDurationAlert";
import { HarvestOverlapAlert } from "./HarvestOverlapInfo";
import { type PlacementParent, readIndividualPlacementChoice } from '../../pages/individualPlantGeometry';
import {
  keptGrowingMethodId,
  parsePlanCultivationValue,
  planCultivationOptions,
  planCultivationValue,
  planGrowingMethod,
  planGrowingMethodOptions,
  toGrowingMethodId,
} from "../../planting-plans/planGrowingMethod";

export interface MobilePlanRotationProps {
  /** The edited plan, excluded from its own bed history; null when creating. */
  planId: number | null;
  cultureLabel: string;
  bedLabel: string;
  acceptance: RotationAcceptanceControls;
}

interface MobilePlanFormDialogProps {
  focusField?: 'area_m2' | 'cultivation_type';
  open: boolean;
  /** Edit mode changes only the title and submit label; the form is shared. */
  isEdit: boolean;
  /** A surface's own title and submit label, such as Graphic's "Add plants" (#1582). */
  title?: string;
  submitLabel?: string;
  container?: () => HTMLElement;
  form: MobileCreateFormState;
  setForm: Dispatch<SetStateAction<MobileCreateFormState>>;
  error: string;
  /** Optional fix-it action shown inside the error alert. */
  errorAction?: ReactNode;
  /** Per-field validation messages shown directly at each affected field (#2711). */
  fieldErrors?: PlanFormFieldErrors;
  /** Incremented on invalid submit to scroll and focus the first invalid field (#2711). */
  invalidFocusSeq?: number;
  /** Bumped to move focus to the planting-date field. */
  plantingDateFocusSeq?: number;
  /** Bumped to move focus to the bed field. */
  bedFocusSeq?: number;
  cropOptions: SearchableSelectOption[];
  /** The chosen crop, whose growing methods the form offers (#2912). */
  findCrop?: (cropId: string) => Crop | undefined;
  cropHelperText?: string;
  /** A suffix marks the edited plan's own removed bed: its current value, not selectable (#2130). */
  bedOptions: { value: string | number; label: string; historicalSuffix?: string }[];
  hideBed?: boolean;
  cultivationTypeOptions: CultivationTypeSelectOption[];
  planningTypeOptions: { value: PlanningType; label: string }[];
  /** The crop's default planning type, shown while the form has none of its own (#2395). */
  getCropPlanningType: (cropId: string) => PlanningType | "";
  numberLocale: string;
  /** Shown under the planting-date field to signal the active season's range. */
  plantingDateHelperText?: string;
  /** Replaces the planting date label, e.g. once the date is recorded as an actual one (#2772). */
  plantingDateLabel?: string;
  getPlantDensity: (cropId: string, growingMethod?: string) => PlantDensity | null;
  onCultivationChange?: (method: PlanCultivationType) => void;
  /**
   * Why the Aussaattermin field cannot be computed at all for the form's
   * current crop/cultivation_type (bought-in plants, or Anzucht without a
   * resolvable propagation duration — not simply an empty planting date);
   * null when it can.
   */
  getSowingDateDisabledReason: (form: MobileCreateFormState) => string | null;
  /** Recomputes the Aussaattermin text from the form's current planting date. */
  getSowingDateFromPlantingDate: (form: MobileCreateFormState) => string;
  /** Recomputes the planting date text from the form's current Aussaattermin. */
  getPlantingDateFromSowingDate: (form: MobileCreateFormState) => string;
  /** The start of harvest and why it is locked (#3212); null or omitted leaves the field out. */
  getHarvestStart?: (form: MobileCreateFormState) => {
    value: string;
    disabledReason: string | null;
    /** Set for a fixed date: whether it is to be calculated again (#3371). */
    released?: boolean;
  } | null;
  /** The type whose growth duration the crop lacks for the form as entered (#3500). */
  getMissingGrowthDurationType?: (form: MobileCreateFormState) => CultivationType | null;
  /** Recomputes the planting date text from the form's entered start of harvest. */
  getPlantingDateFromHarvestStart?: (form: MobileCreateFormState) => string;
  /** What follows from another crop or growing method: area or plant count, saved planning type (#3227). */
  getRecalculatedValues?: (form: MobileCreateFormState) => Partial<Pick<MobileCreateFormState, "area_m2" | "plants_count" | "planning_type">>;
  /** Called when the user edits one of the two linked area/plants inputs. */
  onLinkedFieldEdited: (field: "area_m2" | "plants_count") => void;
  /** The plan has explicit rows: they decide the count, so area and count are not linked. */
  plantsFromRows?: boolean;
  /** Placement choice shown after the crop, before inputs that depend on the representation. */
  placement?: ReactNode;
  draftActions?: ReactNode;
  /**
   * The area the placement occupies, in m². When set, the placement decides area
   * and count: their inputs are left out and this area feeds the capacity check.
   */
  placementAreaSqm?: number | null;
  /** Areas in m² that can be finer than their text: the one the form was opened with, the bed's. */
  knownAreasSqm?: readonly number[];
  /** The parcel of a plan placed on a parcel without a bed; its environment selects the windows. */
  placementParcelId?: number | null;
  /** The recommended period per planned date for the form as entered (#3209). */
  getRecommendedPeriodHints?: (
    form: MobileCreateFormState, area: TimingWindowCheckTarget,
  ) => { sowing?: string; planting?: string };
  /** Crop rotation check and bed suggestions; omitted, the dialog shows neither. */
  rotation?: MobilePlanRotationProps;
  onClose: () => void;
  onSubmit: () => void;
  submitting?: boolean;
}

const wrappingOptionSx = { whiteSpace: "normal", overflowWrap: "anywhere" } as const;

/** The bed or parcel whose growing environment selects the crop's timing windows. */
function timingWindowCheckTarget(
  bedId: number | null, individual: PlacementParent | null, parcelId: number | null | undefined,
): TimingWindowCheckTarget {
  if (individual?.kind === 'bed') {
    return { bedId: individual.id };
  }
  if (individual?.kind === 'field') {
    return { parcelId: individual.id };
  }
  return !bedId && parcelId ? { parcelId } : { bedId };
}

/**
 * Presentational mobile create/edit/duplicate form for a planting plan.
 * All state (form draft, edit id, error) and the submit handlers live in
 * PlantingPlans.tsx; this component only renders the dialog and keeps the
 * area ↔ plants-count inputs in sync while typing.
 */
export function MobilePlanFormDialog({
  open,
  isEdit,
  focusField,
  title,
  submitLabel,
  container,
  form,
  setForm,
  error,
  errorAction,
  fieldErrors = {},
  invalidFocusSeq = 0,
  plantingDateFocusSeq = 0,
  bedFocusSeq = 0,
  cropOptions,
  findCrop,
  cropHelperText,
  bedOptions,
  hideBed = false,
  cultivationTypeOptions,
  planningTypeOptions,
  getCropPlanningType,
  numberLocale,
  plantingDateHelperText,
  plantingDateLabel,
  getPlantDensity,
  getSowingDateDisabledReason,
  getSowingDateFromPlantingDate,
  getPlantingDateFromSowingDate,
  getHarvestStart,
  getMissingGrowthDurationType,
  getPlantingDateFromHarvestStart,
  getRecalculatedValues,
  onLinkedFieldEdited,
  plantsFromRows = false,
  placement,
  draftActions,
  onCultivationChange,
  placementAreaSqm = null,
  knownAreasSqm = [],
  placementParcelId = null,
  getRecommendedPeriodHints,
  rotation,
  onClose,
  onSubmit,
  submitting = false,
}: MobilePlanFormDialogProps) {
  const cropLabelId = useId();
  const cropErrorId = useId();
  const cropHintId = useId();
  const bedLabelId = useId();
  const bedErrorId = useId();
  const cultivationTypeLabelId = useId();
  const cultivationTypeErrorId = useId();
  const planningTypeLabelId = useId();
  const plantingDateErrorId = useId();
  const plantingDateHintId = useId();
  const plantingDatePeriodId = useId();
  const areaErrorId = useId();
  const areaHintId = useId();
  const { t, i18n } = useTranslation(["plantingPlans", "common", "fields"]);
  const measurements = useMeasurements();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const plantingDatePickerRef = useRef<HTMLInputElement | null>(null);
  const plantingDateInputRef = useRef<HTMLInputElement | null>(null);
  const sowingDatePickerRef = useRef<HTMLInputElement | null>(null);
  const errorAlertRef = useRef<HTMLDivElement | null>(null);
  const formFieldsRef = useRef<HTMLDivElement | null>(null);
  const lastHandledFocusSeqRef = useRef(invalidFocusSeq);

  const bedInputRef = useRef<{ focus: () => void }>(null);
  useEffect(() => {
    if (bedFocusSeq > 0) bedInputRef.current?.focus();
  }, [bedFocusSeq]);

  // The alert sits above the fields, out of sight when the form was scrolled to submit it.
  useEffect(() => {
    if (error) errorAlertRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);

  useEffect(() => {
    if (invalidFocusSeq === 0) {
      lastHandledFocusSeqRef.current = 0;
      return;
    }
    if (invalidFocusSeq === lastHandledFocusSeqRef.current) {
      return;
    }
    lastHandledFocusSeqRef.current = invalidFocusSeq;
    const target = findFirstInvalidControl(formFieldsRef.current);
    if (!target) {
      return;
    }
    if (error && errorAction && errorAlertRef.current) {
      // Keep the top action alert (e.g. RecordPlannedStartAction, #2772) in view
      // while still moving keyboard focus to the invalid field.
      errorAlertRef.current.scrollIntoView?.({ block: "nearest" });
      target.focusTarget?.focus({ preventScroll: true });
      return;
    }
    // The marked box includes the messages below a field, which the field alone would leave out of view.
    const markedBox = target.focusTarget?.closest<HTMLElement>("[data-invalid-scroll-target]");
    focusFirstInvalidField([{ ...target, scrollTarget: markedBox ?? target.scrollTarget }]);
  }, [invalidFocusSeq, error, errorAction]);

  // Hands focus back to the date once the alert button that moved it has gone (#3205).
  useEffect(() => {
    if (plantingDateFocusSeq > 0) plantingDateInputRef.current?.focus();
  }, [plantingDateFocusSeq]);

  const [isSuggestionsOpen, setIsSuggestionsOpen] = useState(false);
  // Every opening starts with the suggestions closed (state adjusted during
  // render rather than in an effect, so there is no flash of the old state).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setIsSuggestionsOpen(false);
    }
  }
  const selectedCrop = findCrop?.(form.crop);
  const growingMethodId = toGrowingMethodId(form.growing_method);
  // As in the table, only the crop's types; a stored one it no longer allows stays until changed (#3512).
  const allowedTypes = getAllowedCultivationTypesForCrop(selectedCrop);
  const cropTypeOptions = selectedCrop ? cultivationTypeOptions.filter((option) => (
    allowedTypes.includes(option.value) || option.value === form.cultivation_type
  )) : cultivationTypeOptions;
  // A crop's methods are part of its cultivation-type choice, as in the table (#2912).
  const cultivationOptions = planCultivationOptions(
    selectedCrop,
    planGrowingMethodOptions(selectedCrop).length ? cultivationTypeOptions : cropTypeOptions,
    cultivationTypeOptions, t("plantingPlans:growingMethod.without"),
  );
  const cultivationValue = planCultivationValue(
    form.cultivation_type, planGrowingMethod(selectedCrop, form.growing_method)?.id ?? null,
  );
  const rotationInput = {
    cropId: Number(form.crop) || null,
    growingMethodId,
    bedId: Number(form.bed) || null,
    plantingDate: toIsoDateString(parseEditableDateText(form.planting_date, language)),
    planId: rotation?.planId ?? null,
    cultivationType: form.cultivation_type,
    areaSqm: placementAreaSqm ?? readPlanArea(form.area_m2, knownAreasSqm, measurements),
  };
  const individualChoice = readIndividualPlacementChoice(form.bed);
  const individual = Boolean(individualChoice);
  const removedBed = bedOptions.find((option) => option.historicalSuffix && String(option.value) === form.bed);
  const showSuggestions = Boolean(rotation) && !individual && isSuggestionsOpen;
  const harvestOverlapCheck = useHarvestOverlapCheck(rotationInput);
  const sowingPickerValue = toIsoDateString(parseEditableDateText(form.sowing_date, language)) ?? "";
  const areaTarget = timingWindowCheckTarget(rotationInput.bedId, individualChoice, placementParcelId);
  const timingWindowCheck = useTimingWindowCheck(
    rotationInput.cropId,
    rotationInput.plantingDate,
    form.cultivation_type ?? "",
    {
      planned_propagation_start_date: form.planned_propagation_start_date
        ? sowingPickerValue || form.planned_propagation_start_date
        : undefined,
      planned_sowing_date: form.planned_sowing_date,
    },
    areaTarget,
    growingMethodId,
  );

  const pickerValue = toIsoDateString(parseEditableDateText(form.planting_date, language)) ?? "";
  const openPlantingDatePicker = (): void => {
    const pickerInput = plantingDatePickerRef.current;
    if (!pickerInput) {
      return;
    }

    if (typeof pickerInput.showPicker === "function") {
      pickerInput.showPicker();
      return;
    }

    pickerInput.click();
  };

  // Without a crop there is nothing to compute a sowing date from, nor to report (#3311).
  const awaitingCrop = !form.crop;
  const sowingDateDisabledReason = form.records_actual_start || awaitingCrop ? null : getSowingDateDisabledReason(form);
  const sowingDateDisabled = awaitingCrop || sowingDateDisabledReason !== null || Boolean(form.records_actual_start);
  // A direct sowing has one date: the field below, named as its sowing date (#3208).
  const directSowing = isDirectSowingPlan(form);
  // Planned dates only: a recorded start is in the past, a disabled field is not being entered.
  const periodHints = form.records_actual_start ? undefined : getRecommendedPeriodHints?.(form, areaTarget);
  const sowingPeriodHint = sowingDateDisabled ? undefined : periodHints?.sowing;
  const plantingPeriodHint = periodHints?.planting;
  const sowingDateMessage = fieldErrors.sowing_date ?? sowingDateDisabledReason;
  // A recorded start has no planned sowing date to derive from or into.
  const withLinkedSowingDate = (next: MobileCreateFormState): MobileCreateFormState => (
    next.records_actual_start ? next : { ...next, sowing_date: getSowingDateFromPlantingDate(next) }
  );
  // Without an entered harvest start the field follows the planting date (#3212).
  const withLinkedDates = (next: MobileCreateFormState): MobileCreateFormState => (
    withLinkedSowingDate({ ...next, harvest_date: undefined })
  );
  const harvestStart = getHarvestStart?.(form);
  // An entered harvest start stays while it can be entered, also with another crop or method.
  const withEnteredHarvestStart = (next: MobileCreateFormState): MobileCreateFormState => {
    if (next.harvest_date === undefined || getHarvestStart?.(next)?.disabledReason !== null) return withLinkedDates(next);
    return withLinkedSowingDate({
      ...next, planting_date: getPlantingDateFromHarvestStart?.(next) ?? next.planting_date,
    });
  };
  // Another crop or method brings its own durations and spacing (#3227).
  const withChosenCrop = (next: MobileCreateFormState): MobileCreateFormState => (
    withEnteredHarvestStart({ ...next, ...getRecalculatedValues?.(next) })
  );
  const enterHarvestStart = (value: string): void => (
    setForm((previous) => withEnteredHarvestStart({ ...previous, harvest_date: value }))
  );
  const openSowingDatePicker = (): void => {
    const pickerInput = sowingDatePickerRef.current;
    if (!pickerInput) {
      return;
    }

    if (typeof pickerInput.showPicker === "function") {
      pickerInput.showPicker();
      return;
    }

    pickerInput.click();
  };

  const cropDescribedBy = [
    fieldErrors.crop ? cropErrorId : "",
    cropHelperText ? cropHintId : "",
  ].filter(Boolean).join(" ") || undefined;
  const bedDescribedBy = fieldErrors.bed ? bedErrorId : undefined;
  const plantingDateDescribedBy = [
    fieldErrors.planting_date ? plantingDateErrorId : "",
    plantingPeriodHint ? plantingDatePeriodId : "",
    plantingDateHelperText ? plantingDateHintId : "",
  ].filter(Boolean).join(" ") || undefined;
  const areaDescribedBy = [
    fieldErrors.area_m2 ? areaErrorId : "",
    !individual ? areaHintId : "",
  ].filter(Boolean).join(" ") || undefined;
  const busyTooltip = submitting ? t("common:disabledReasons.busy") : "";

  return (
    <Dialog
      open={open}
      onClose={submitting ? undefined : onClose}
      container={container}
      fullWidth
      maxWidth={showSuggestions ? "md" : "sm"}
    >
      <Box
        component="form"
        noValidate
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!submitting) {
            onSubmit();
          }
        }}
        sx={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}
      >
      <DialogTitle>
        {title ?? (isEdit ? t("plantingPlans:mobile.editTitle") : t("plantingPlans:mobile.createTitle"))}
      </DialogTitle>
      <DialogContent>
        {/* Bed suggestions sit beside the form on desktop and below it on
            mobile, so choosing a bed never hides the form it fills in. */}
        <Box
          sx={{
            display: "grid",
            gap: 3,
            gridTemplateColumns: { xs: "minmax(0, 1fr)", md: showSuggestions ? "minmax(0, 3fr) minmax(0, 2fr)" : "minmax(0, 1fr)" },
            alignItems: "start",
          }}
        >
        <Stack ref={formFieldsRef} spacing={2} sx={{ mt: 1, minWidth: 0 }}>
          {error ? (
            <Alert
              ref={errorAlertRef}
              severity="error"
              action={errorAction}
              // The dialog is too narrow for the action beside the message,
              // so it gets its own line below the text.
              sx={{
                flexWrap: "wrap",
                "& .MuiAlert-message": { flex: "1 1 0", minWidth: 0 },
                "& .MuiAlert-action": {
                  flexBasis: "100%",
                  maxWidth: "100%",
                  minWidth: 0,
                  justifyContent: "flex-end",
                  pt: 0,
                  pl: 0,
                  mr: 0,
                },
              }}
            >
              {error}
            </Alert>
          ) : null}
          <FormControl sx={wideSingleColumnFieldSx} error={Boolean(fieldErrors.crop)}>
            <InputLabel id={cropLabelId}>{t("plantingPlans:columns.crop")}</InputLabel>
            <Select
              fullWidth
              labelId={cropLabelId}
              MenuProps={{ container }}
              SelectDisplayProps={{
                "aria-invalid": Boolean(fieldErrors.crop) || undefined,
                "aria-describedby": cropDescribedBy,
              }}
              value={form.crop}
              label={t("plantingPlans:columns.crop")}
              onChange={(event) =>
                setForm((previous) => {
                  const crop = String(event.target.value);
                  // A plan being edited keeps its stored type.
                  const cultivation = isEdit ? { cultivation_type: previous.cultivation_type }
                    : cultivationForNewPlan(findCrop?.(crop), previous.picked_cultivation_type);
                  const next = {
                    ...previous,
                    ...(crop !== previous.crop ? clearSupplementalPlannedDates : {}),
                    crop,
                    ...cultivation,
                    // A method the new crop does not offer is cleared (#2912).
                    growing_method: String(keptGrowingMethodId(findCrop?.(crop), previous.growing_method, cultivation.cultivation_type) ?? ""),
                    // Another crop brings its own default planning type.
                    ...(crop !== previous.crop ? { planning_type: "" as const } : {}),
                  };
                  return withChosenCrop(next);
                })
              }
            >
              {cropOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </Select>
            {fieldErrors.crop && (
              <FormHelperText id={cropErrorId} error>{fieldErrors.crop}</FormHelperText>
            )}
            {cropHelperText && (
              <FormHelperText id={cropHintId} error={false}>{cropHelperText}</FormHelperText>
            )}
          </FormControl>
          {placement}
          {!hideBed && <FormControl sx={wideSingleColumnFieldSx} error={Boolean(fieldErrors.bed)}>
            <InputLabel id={bedLabelId}>{t("plantingPlans:columns.bed")}</InputLabel>
            <Select
              fullWidth
              inputRef={bedInputRef}
              labelId={bedLabelId}
              MenuProps={{ container }}
              SelectDisplayProps={{
                "aria-invalid": Boolean(fieldErrors.bed) || undefined,
                "aria-describedby": bedDescribedBy,
              }}
              value={form.bed}
              label={t("plantingPlans:columns.bed")}
              // Long entries wrap, so the closed field still ends with the bed's name (#3369).
              sx={{ "& .MuiSelect-select": wrappingOptionSx }}
              renderValue={removedBed && (() => (
                <>
                  {removedBed.label}{" "}
                  <Box component="span" sx={{ color: "text.secondary" }}>{removedBed.historicalSuffix}</Box>
                </>
              ))}
              onChange={(event) => {
                const bed = String(event.target.value);
                const nextIndividual = Boolean(readIndividualPlacementChoice(bed));
                setForm(previous => ({ ...previous, bed,
                  ...(nextIndividual !== individual ? { area_m2: '', plants_count: '' } : {}),
                }));
              }}
            >
              {bedOptions.map((option) => (
                <MenuItem key={option.value} value={option.value} sx={wrappingOptionSx}
                  disabled={Boolean(option.historicalSuffix)} divider={Boolean(option.historicalSuffix)}>
                  {option.historicalSuffix ? `${option.label} ${option.historicalSuffix}` : option.label}
                </MenuItem>
              ))}
            </Select>
            {fieldErrors.bed && (
              <FormHelperText id={bedErrorId} error>{fieldErrors.bed}</FormHelperText>
            )}
            {rotation && !individual ? (
              <Link
                component="button"
                type="button"
                variant="body2"
                aria-expanded={isSuggestionsOpen}
                onClick={() => setIsSuggestionsOpen((value) => !value)}
                sx={{ alignSelf: "flex-start", mt: 0.5 }}
              >
                {isSuggestionsOpen
                  ? t("plantingPlans:rotation.suggestions.hide")
                  : t("plantingPlans:rotation.suggestions.show")}
              </Link>
            ) : null}
          </FormControl>}
          <FormControl sx={smallStackedFieldSx} error={Boolean(fieldErrors.cultivation_type)}>
            <InputLabel id={cultivationTypeLabelId}>{t("plantingPlans:columns.cultivationType")}</InputLabel>
            <Select
              fullWidth
              labelId={cultivationTypeLabelId}
              MenuProps={{ container }}
              SelectDisplayProps={{
                "aria-invalid": Boolean(fieldErrors.cultivation_type) || undefined,
                "aria-describedby": fieldErrors.cultivation_type ? cultivationTypeErrorId : undefined,
              }}
              autoFocus={focusField === 'cultivation_type'}
              value={cultivationOptions.some((option) => option.value === cultivationValue) ? cultivationValue : ""}
              label={t("plantingPlans:columns.cultivationType")}
              onChange={(event) => {
                const chosen = parsePlanCultivationValue(event.target.value);
                const cultivationType = chosen.cultivationType as PlanCultivationType;
                if (cultivationType !== form.cultivation_type) onCultivationChange?.(cultivationType);
                setForm((previous) => {
                  const next = {
                    ...previous,
                    ...(cultivationType !== previous.cultivation_type ? clearSupplementalPlannedDates : {}),
                    cultivation_type: cultivationType,
                    picked_cultivation_type: cultivationType,
                    growing_method: String(chosen.methodId ?? ""),
                  };
                  return withChosenCrop(next);
                });
              }}
            >
              {cultivationOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </Select>
            {fieldErrors.cultivation_type && (
              <FormHelperText id={cultivationTypeErrorId} error>{fieldErrors.cultivation_type}</FormHelperText>
            )}
          </FormControl>
          <FormControl sx={smallStackedFieldSx}>
            <InputLabel id={planningTypeLabelId}>{t("plantingPlans:columns.planningType")}</InputLabel>
            <Select
              fullWidth
              MenuProps={{ container }}
              labelId={planningTypeLabelId}
              value={form.planning_type || getCropPlanningType(form.crop)}
              label={t("plantingPlans:columns.planningType")}
              onChange={(event) => {
                const planningType = event.target.value as PlanningType;
                setForm((previous) => ({ ...previous, planning_type: planningType }));
              }}
            >
              {planningTypeOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <Box sx={formRowSx}>
            {!directSowing && <>
            <TextField
              type="text"
              label={t("plantingPlans:columns.sowingDate")}
              placeholder={getDatePlaceholder(t('common:dateFormatPlaceholder'), language)}
              value={awaitingCrop ? "" : form.sowing_date}
              disabled={sowingDateDisabled}
              error={Boolean(fieldErrors.sowing_date)}
              onChange={(event) =>
                setForm((previous) => {
                  const next = { ...previous, harvest_date: undefined, sowing_date: event.target.value };
                  return { ...next, planting_date: getPlantingDateFromSowingDate(next) };
                })
              }
              helperText={sowingDateMessage || sowingPeriodHint ? <>
                {sowingDateMessage}
                {sowingPeriodHint && (
                  <Box component="span" sx={{ display: "block", color: "text.secondary" }}>{sowingPeriodHint}</Box>
                )}
              </> : undefined}
              sx={compactFieldSx}
              slotProps={{
                htmlInput: { inputMode: "numeric" },
                inputLabel: { shrink: true },
                input: {
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        type="button"
                        aria-label={t("plantingPlans:dateEditor.openCalendar")}
                        size="medium"
                        sx={{ width: 44, height: 44 }}
                        onClick={openSowingDatePicker}
                        disabled={sowingDateDisabled}
                      >
                        <CalendarTodayIcon fontSize="small" />
                      </IconButton>
                    </InputAdornment>
                  ),
                },
              }}
            />
            <input
              ref={sowingDatePickerRef}
              type="date"
              aria-hidden="true"
              tabIndex={-1}
              value={sowingPickerValue}
              onChange={(event) => {
                const nextValue = event.target.value ? new Date(`${event.target.value}T00:00:00`) : null;
                setForm((previous) => {
                  const next = { ...previous, harvest_date: undefined, sowing_date: formatEditableDate(nextValue, language) };
                  return { ...next, planting_date: getPlantingDateFromSowingDate(next) };
                });
              }}
              style={{
                position: "absolute",
                width: 1,
                height: 1,
                opacity: 0,
                pointerEvents: "none",
              }}
            />
            </>}
            <Box sx={compactFieldSx} data-invalid-scroll-target="">
              <TextField
                fullWidth
                type="text"
                label={plantingDateLabel ?? t(directSowing
                  ? "plantingPlans:columns.sowingDate" : "plantingPlans:columns.plantingDate")}
                placeholder={getDatePlaceholder(t('common:dateFormatPlaceholder'), language)}
                value={form.planting_date}
                inputRef={plantingDateInputRef}
                error={Boolean(fieldErrors.planting_date)}
                onChange={(event) =>
                  setForm((previous) => withLinkedDates({ ...previous, planting_date: event.target.value }))
                }
                slotProps={{
                  htmlInput: {
                    inputMode: "numeric",
                    "aria-describedby": plantingDateDescribedBy,
                  },
                  inputLabel: { shrink: true },
                  input: {
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton
                          type="button"
                          aria-label={t("plantingPlans:dateEditor.openCalendar")}
                          size="medium"
                          sx={{ width: 44, height: 44 }}
                          onClick={openPlantingDatePicker}
                        >
                          <CalendarTodayIcon fontSize="small" />
                        </IconButton>
                      </InputAdornment>
                    ),
                  },
                }}
              />
              <input
                ref={plantingDatePickerRef}
                type="date"
                aria-hidden="true"
                tabIndex={-1}
                value={pickerValue}
                onChange={(event) => {
                  const nextValue = event.target.value ? new Date(`${event.target.value}T00:00:00`) : null;
                  setForm((previous) => withLinkedDates({ ...previous, planting_date: formatEditableDate(nextValue, language) }));
                }}
                style={{
                  position: "absolute",
                  width: 1,
                  height: 1,
                  opacity: 0,
                  pointerEvents: "none",
                }}
              />
              {fieldErrors.planting_date && (
                <FormHelperText id={plantingDateErrorId} error sx={{ mx: 1.75 }}>
                  {fieldErrors.planting_date}
                </FormHelperText>
              )}
              {plantingPeriodHint && (
                <FormHelperText id={plantingDatePeriodId} sx={{ mx: 1.75 }}>
                  {plantingPeriodHint}
                </FormHelperText>
              )}
              {plantingDateHelperText && (
                <FormHelperText id={plantingDateHintId} sx={{ mx: 1.75 }}>
                  {plantingDateHelperText}
                </FormHelperText>
              )}
            </Box>
            {harvestStart && (
              <HarvestStartField
                value={harvestStart.value}
                onChange={enterHarvestStart}
                disabledReason={harvestStart.disabledReason}
                error={fieldErrors.harvest_date}
                release={harvestStart.released === undefined ? undefined : {
                  released: harvestStart.released,
                  onToggle: () => setForm((previous) => withLinkedDates({
                    ...previous, releases_harvest_date: !previous.releases_harvest_date,
                  })),
                }}
              />
            )}
            {placementAreaSqm == null && <>
            <Box sx={compactFieldSx} data-invalid-scroll-target="">
              <TextField
                fullWidth
                type="text"
                inputMode="decimal"
                autoFocus={focusField === 'area_m2'}
                label={t("plantingPlans:columns.areaM2", { unit: measurements.unit("area") })}
                disabled={individual}
                value={form.area_m2}
                error={Boolean(fieldErrors.area_m2)}
                onChange={(event) => {
                  const nextArea = event.target.value;
                  const density = getPlantDensity(form.crop, form.growing_method);
                  const normalizedArea = nextArea.trim().toLowerCase();
                  const maxKeyword = t("plantingPlans:placeholders.maxKeyword").toLowerCase();
                  const parsedArea = normalizedArea === maxKeyword ? null : readPlanArea(nextArea, knownAreasSqm, measurements);
                  setForm((previous) => ({
                    ...previous,
                    area_m2: nextArea,
                    plants_count:
                      !plantsFromRows && density && parsedArea !== null
                        ? formatLocalizedNumberForInput(
                            density.plantsFor(parsedArea),
                            numberLocale,
                            { maximumFractionDigits: 0 },
                          )
                        : previous.plants_count,
                  }));
                  onLinkedFieldEdited("area_m2");
                }}
                placeholder={t("plantingPlans:placeholders.maxKeyword")}
                slotProps={{
                  htmlInput: {
                    inputMode: "decimal",
                    "aria-describedby": areaDescribedBy,
                  },
                }}
              />
              {fieldErrors.area_m2 && (
                <FormHelperText id={areaErrorId} error sx={{ mx: 1.75 }}>
                  {fieldErrors.area_m2}
                </FormHelperText>
              )}
              {!individual && (
                <FormHelperText id={areaHintId} sx={{ mx: 1.75 }}>
                  {t("plantingPlans:tooltips.areaAutoMax")}
                </FormHelperText>
              )}
            </Box>
            <TextField
              type="text"
              inputMode="numeric"
              label={t(individual ? 'fields:individualPlants.countOrMax' : 'plantingPlans:columns.plantsCount')}
              value={form.plants_count}
              disabled={plantsFromRows && !individual}
              error={Boolean(fieldErrors.plants_count)}
              helperText={fieldErrors.plants_count ?? (plantsFromRows && !individual ? t('plantingPlans:rows.countFromRows') : undefined)}
              onChange={(event) => {
                const nextPlants = event.target.value;
                const density = getPlantDensity(form.crop, form.growing_method);
                const parsedPlants = parseLocalizedNumber(nextPlants, numberLocale);
                setForm((previous) => ({
                  ...previous,
                  plants_count: nextPlants,
                  area_m2:
                    !individual && density && parsedPlants !== null
                      ? measurements.input(density.areaFor(parsedPlants), "area", PLAN_AREA_INPUT_FORMAT)
                      : previous.area_m2,
                }));
                onLinkedFieldEdited("plants_count");
              }}
              slotProps={{ htmlInput: { inputMode: individual ? 'text' : 'numeric' } }}
              sx={compactFieldSx}
            />
            </>}
          </Box>
          <GrowthDurationAlert missingType={getMissingGrowthDurationType?.(form) ?? null} />
          <HarvestOverlapAlert overlaps={harvestOverlapCheck.data?.harvest_overlaps} />
          <GerminationInfo
            germination_findings={timingWindowCheck.data?.germination_findings}
            expected_emergence={timingWindowCheck.data?.expected_emergence}
            sowingDate={form.planned_sowing_date || sowingPickerValue || form.planned_propagation_start_date}
          />
          <TimingWindowAlert findings={timingWindowCheck.data?.timing_window_findings} />
          {rotation && !individual ? (
            <RotationCheckPanel
              input={rotationInput}
              bedLabel={rotation.bedLabel}
              cultureLabel={rotation.cultureLabel}
              acceptance={rotation.acceptance}
              onShowSuggestions={() => setIsSuggestionsOpen(true)}
            />
          ) : null}
          <TextField
            label={t("common:fields.notes")}
            multiline
            minRows={3}
            value={form.notes}
            onChange={(event) =>
              setForm((previous) => ({ ...previous, notes: event.target.value }))
            }
            sx={fullWidthFieldSx}
          />
        </Stack>
        {showSuggestions && rotation ? (
          <Box sx={{ mt: 1 }}>
            <BedSuggestionsPanel
              input={rotationInput}
              cultureLabel={rotation.cultureLabel}
              onApplyBed={(bedId) => setForm((previous) => ({ ...previous, bed: String(bedId) }))}
            />
          </Box>
        ) : null}
        </Box>
      </DialogContent>
      <DialogActions>
        {draftActions}
        <DisabledActionTooltip title={busyTooltip}>
          <Button type="button" onClick={onClose} disabled={submitting}>
            {t("common:actions.cancel")}
          </Button>
        </DisabledActionTooltip>
        <DisabledActionTooltip title={busyTooltip}>
          <Button
            type="submit"
            variant="contained"
            loading={submitting}
            loadingPosition="start"
          >
            <span>
              {submitLabel ?? (isEdit ? t("common:actions.save") : t("common:actions.add"))}
            </span>
          </Button>
        </DisabledActionTooltip>
      </DialogActions>
      </Box>
    </Dialog>
  );
}
