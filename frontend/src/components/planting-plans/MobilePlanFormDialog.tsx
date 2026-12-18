import { GerminationInfo } from "./GerminationInfo";
import type { Dispatch, ReactNode, SetStateAction } from "react";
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

import type { PlanCultivationType } from "../../api/types";
import type { PlanningType } from "../../crops/siteHealth";
import { useTranslation } from "../../i18n";
import {
  formatLocalizedNumberForInput,
  parseLocalizedNumber,
} from "../../utils/numberLocalization";
import type { SearchableSelectOption } from "../data-grid";
import { formatDateAsGerman, parseGermanDateText } from "../data-grid/dateEditCellUtils";
import { toIsoDateString } from "../data-grid/dateEditCellUtils";
import type { MobileCreateFormState } from "../../pages/plantingPlansUtils";
import { clearSupplementalPlannedDates, toAreaNumericValue } from "../../pages/plantingPlansUtils";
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
import { TimingWindowAlert } from "./TimingWindowInfo";
import { HarvestOverlapAlert } from "./HarvestOverlapInfo";
import { type PlacementParent, readIndividualPlacementChoice } from '../../pages/individualPlantGeometry';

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
  cropOptions: SearchableSelectOption[];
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
  getPlantsPerSqm: (cropId: string) => number | null;
  cultivationForCrop?: (cropId: string, value: MobileCreateFormState['cultivation_type']) => MobileCreateFormState['cultivation_type'];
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
  /** Crop rotation check and bed suggestions; omitted, the dialog shows neither. */
  rotation?: MobilePlanRotationProps;
  onClose: () => void;
  onSubmit: () => void;
  submitting?: boolean;
  submitDisabled?: boolean;
}

/** The bed or parcel whose growing environment selects the crop's timing windows. */
function timingWindowCheckTarget(bedId: number | null, individual: PlacementParent | null): TimingWindowCheckTarget {
  if (individual?.kind === 'bed') {
    return { bedId: individual.id };
  }
  if (individual?.kind === 'field') {
    return { parcelId: individual.id };
  }
  return { bedId };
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
  cropOptions,
  cropHelperText,
  bedOptions,
  hideBed = false,
  cultivationTypeOptions,
  planningTypeOptions,
  getCropPlanningType,
  numberLocale,
  plantingDateHelperText,
  plantingDateLabel,
  getPlantsPerSqm,
  getSowingDateDisabledReason,
  getSowingDateFromPlantingDate,
  getPlantingDateFromSowingDate,
  onLinkedFieldEdited,
  plantsFromRows = false,
  placement,
  draftActions,
  cultivationForCrop,
  onCultivationChange,
  placementAreaSqm = null,
  rotation,
  onClose,
  onSubmit,
  submitting = false,
  submitDisabled = false,
}: MobilePlanFormDialogProps) {
  const cropHintId = useId();
  const planningTypeLabelId = useId();
  const { t } = useTranslation(["plantingPlans", "common", "fields"]);
  const plantingDatePickerRef = useRef<HTMLInputElement | null>(null);
  const sowingDatePickerRef = useRef<HTMLInputElement | null>(null);
  const errorAlertRef = useRef<HTMLDivElement | null>(null);
  // The alert sits above the fields, out of sight when the form was scrolled to submit it.
  useEffect(() => {
    if (error) errorAlertRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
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
  const rotationInput = {
    cropId: Number(form.crop) || null,
    bedId: Number(form.bed) || null,
    plantingDate: toIsoDateString(parseGermanDateText(form.planting_date)),
    planId: rotation?.planId ?? null,
    cultivationType: form.cultivation_type,
    areaSqm: placementAreaSqm ?? toAreaNumericValue(form.area_m2, numberLocale),
  };
  const individualChoice = readIndividualPlacementChoice(form.bed);
  const individual = Boolean(individualChoice);
  const removedBed = bedOptions.find((option) => option.historicalSuffix && String(option.value) === form.bed);
  const showSuggestions = Boolean(rotation) && !individual && isSuggestionsOpen;
  const harvestOverlapCheck = useHarvestOverlapCheck(rotationInput);
  const sowingPickerValue = toIsoDateString(parseGermanDateText(form.sowing_date)) ?? "";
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
    timingWindowCheckTarget(rotationInput.bedId, individualChoice),
  );

  const pickerValue = toIsoDateString(parseGermanDateText(form.planting_date)) ?? "";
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

  const sowingDateDisabledReason = form.records_actual_start ? null : getSowingDateDisabledReason(form);
  const sowingDateDisabled = sowingDateDisabledReason !== null || Boolean(form.records_actual_start);
  // A recorded start has no planned sowing date to derive from or into.
  const withLinkedSowingDate = (next: MobileCreateFormState): MobileCreateFormState => (
    next.records_actual_start ? next : { ...next, sowing_date: getSowingDateFromPlantingDate(next) }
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

  return (
    <Dialog open={open} onClose={submitting ? undefined : onClose} container={container}
      fullWidth maxWidth={showSuggestions ? "md" : "sm"}>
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
        <Stack spacing={2} sx={{ mt: 1, minWidth: 0 }}>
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
                "& .MuiAlert-action": { flexBasis: "100%", justifyContent: "flex-end", pt: 0, mr: 0 },
              }}
            >
              {error}
            </Alert>
          ) : null}
          <FormControl sx={wideSingleColumnFieldSx}>
            <InputLabel>{t("plantingPlans:columns.crop")}</InputLabel>
            <Select
              fullWidth
              MenuProps={{ container }}
              inputProps={{ 'aria-describedby': cropHelperText ? cropHintId : undefined }}
              value={form.crop}
              label={t("plantingPlans:columns.crop")}
              onChange={(event) =>
                setForm((previous) => {
                  const crop = String(event.target.value);
                  const next = {
                    ...previous,
                    ...(crop !== previous.crop ? clearSupplementalPlannedDates : {}),
                    crop,
                    cultivation_type: cultivationForCrop?.(crop, previous.cultivation_type) ?? previous.cultivation_type,
                    // Another crop brings its own default planning type.
                    ...(crop !== previous.crop ? { planning_type: "" as const } : {}),
                  };
                  return withLinkedSowingDate(next);
                })
              }
            >
              {cropOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </Select>
            {cropHelperText && <FormHelperText id={cropHintId}>{cropHelperText}</FormHelperText>}
          </FormControl>
          {placement}
          {!hideBed && <FormControl sx={wideSingleColumnFieldSx}>
            <InputLabel>{t("plantingPlans:columns.bed")}</InputLabel>
            <Select
              fullWidth
              MenuProps={{ container }}
              value={form.bed}
              label={t("plantingPlans:columns.bed")}
              // A long removed name yields to its suffix, which stays visible.
              renderValue={removedBed && (() => (
                <Box component="span" sx={{ display: "flex", minWidth: 0 }}>
                  <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>{removedBed.label}</Box>
                  <Box component="span" sx={{ flexShrink: 0, ml: 0.5, color: "text.secondary" }}>
                    {` ${removedBed.historicalSuffix}`}
                  </Box>
                </Box>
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
                <MenuItem key={option.value} value={option.value}
                  disabled={Boolean(option.historicalSuffix)} divider={Boolean(option.historicalSuffix)}>
                  {option.historicalSuffix ? `${option.label} ${option.historicalSuffix}` : option.label}
                </MenuItem>
              ))}
            </Select>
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
          <FormControl sx={smallStackedFieldSx}>
            <InputLabel>{t("plantingPlans:columns.cultivationType")}</InputLabel>
            <Select
              fullWidth
              MenuProps={{ container }}
              autoFocus={focusField === 'cultivation_type'}
              value={form.cultivation_type}
              label={t("plantingPlans:columns.cultivationType")}
              onChange={(event) => {
                const cultivationType = event.target.value as PlanCultivationType;
                onCultivationChange?.(cultivationType);
                setForm((previous) => {
                  const next = {
                    ...previous,
                    ...(cultivationType !== previous.cultivation_type ? clearSupplementalPlannedDates : {}),
                    cultivation_type: cultivationType,
                  };
                  return withLinkedSowingDate(next);
                });
              }}
            >
              {cultivationTypeOptions.map((option) => (
                <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
              ))}
            </Select>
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
            <TextField
              type="text"
              label={t("plantingPlans:columns.sowingDate")}
              placeholder={t('common:dateFormatPlaceholder')}
              value={form.sowing_date}
              disabled={sowingDateDisabled}
              onChange={(event) =>
                setForm((previous) => {
                  const next = { ...previous, sowing_date: event.target.value };
                  return { ...next, planting_date: getPlantingDateFromSowingDate(next) };
                })
              }
              helperText={sowingDateDisabledReason ?? undefined}
              sx={compactFieldSx}
              slotProps={{
                htmlInput: { inputMode: "numeric" },
                inputLabel: { shrink: true },
                input: {
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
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
                  const next = { ...previous, sowing_date: formatDateAsGerman(nextValue) };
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
            <TextField
              type="text"
              label={plantingDateLabel ?? t("plantingPlans:columns.plantingDate")}
              placeholder={t('common:dateFormatPlaceholder')}
              value={form.planting_date}
              onChange={(event) =>
                setForm((previous) => withLinkedSowingDate({ ...previous, planting_date: event.target.value }))
              }
              helperText={plantingDateHelperText}
              sx={compactFieldSx}
              slotProps={{
                htmlInput: { inputMode: "numeric" },
                inputLabel: { shrink: true },
                input: {
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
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
                setForm((previous) => withLinkedSowingDate({ ...previous, planting_date: formatDateAsGerman(nextValue) }));
              }}
              style={{
                position: "absolute",
                width: 1,
                height: 1,
                opacity: 0,
                pointerEvents: "none",
              }}
            />
            {placementAreaSqm == null && <>
            <TextField
              type="text"
              inputMode="decimal"
              autoFocus={focusField === 'area_m2'}
              label={t("plantingPlans:columns.areaM2")}
              disabled={individual}
              value={form.area_m2}
              onChange={(event) => {
                const nextArea = event.target.value;
                const plantsPerSqm = getPlantsPerSqm(form.crop);
                const normalizedArea = nextArea.trim().toLowerCase();
                const maxKeyword = t("plantingPlans:placeholders.maxKeyword").toLowerCase();
                const parsedArea = normalizedArea === maxKeyword ? null : parseLocalizedNumber(nextArea, numberLocale);
                setForm((previous) => ({
                  ...previous,
                  area_m2: nextArea,
                  plants_count:
                    !plantsFromRows && plantsPerSqm && parsedArea !== null
                      ? formatLocalizedNumberForInput(
                          Math.round(parsedArea * plantsPerSqm),
                          numberLocale,
                          { maximumFractionDigits: 0 },
                        )
                      : previous.plants_count,
                }));
                onLinkedFieldEdited("area_m2");
              }}
              placeholder={t("plantingPlans:placeholders.maxKeyword")}
              helperText={individual ? undefined : t("plantingPlans:tooltips.areaAutoMax")}
              slotProps={{ htmlInput: { inputMode: "decimal" } }}
              sx={compactFieldSx}
            />
            <TextField
              type="text"
              inputMode="numeric"
              label={t(individual ? 'fields:individualPlants.countOrMax' : 'plantingPlans:columns.plantsCount')}
              value={form.plants_count}
              disabled={plantsFromRows && !individual}
              helperText={plantsFromRows && !individual ? t('plantingPlans:rows.countFromRows') : undefined}
              onChange={(event) => {
                const nextPlants = event.target.value;
                const plantsPerSqm = getPlantsPerSqm(form.crop);
                const parsedPlants = parseLocalizedNumber(nextPlants, numberLocale);
                setForm((previous) => ({
                  ...previous,
                  plants_count: nextPlants,
                  area_m2:
                    !individual && plantsPerSqm && parsedPlants !== null
                      ? formatLocalizedNumberForInput(parsedPlants / plantsPerSqm, numberLocale, {
                          maximumFractionDigits: 2,
                        })
                      : previous.area_m2,
                }));
                onLinkedFieldEdited("plants_count");
              }}
              slotProps={{ htmlInput: { inputMode: individual ? 'text' : 'numeric' } }}
              sx={compactFieldSx}
            />
            </>}
          </Box>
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
        <Button onClick={onClose}>{t("common:actions.cancel")}</Button>
        <Button onClick={onSubmit} disabled={submitting || submitDisabled} variant="contained">
          {submitLabel ?? (isEdit ? t("common:actions.save") : t("common:actions.add"))}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
