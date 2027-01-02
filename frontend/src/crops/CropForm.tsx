import { resolveBotanicalNameDisplay } from './botanicalNameFallback';
import { buildInitialFormData, getPublicCropDraftName, emptyInheritableValue } from './cropFormDraft';
import { SpecificPropertiesSection } from './sections/SpecificPropertiesSection';
/**
 * Crop Form component for creating and editing crops.
 * 
 * Provides a comprehensive form with validation for all crop fields.
 * The values the planning needs are always visible; the other fields sit in
 * sections that open when they hold values (`CropFormSection`).
 * UI text is in German, code comments remain in English.
 * 
 * @param props - Component properties
 * @param props.crop - Existing crop for editing (optional)
 * @param props.onSave - Callback when crop is saved
 * @param props.onCancel - Callback when form is cancelled
 * @returns JSX element rendering the crop form
 */

import { GerminationSection } from './sections/GerminationSection';
import { LifeCycleFields } from './sections/LifeCycleFields';
import { effectiveCropPlanningType } from './planningType';
import { cropGrowthDurationTypes } from './growthDurations';
import { isPlanningType, type PlanningType } from './siteHealth';
import { SiteHealthSection } from './sections/SiteHealthSection';
import { CropFormSection } from './sections/CropFormSection';
import { CropNamingFields } from './sections/CropNamingFields';
import { CropRotationSection } from './sections/CropRotationFields';
import { openCropFormSections } from './openCropFormSections';
import {
  hasGerminationValues,
  hasMoreDetailValues,
  hasOwnVarietyColor,
  hasSiteHealthValues,
  hasTimingWindows,
} from './cropFormSectionContent';
import { hasSpecificPropertiesSection } from './specificProperties';
import { hasDetailValue } from './cropDetailFieldVisibility';
import { PlantHealthField } from './sections/PlantHealthField';
import { collectLocalPlantHealth } from './plantHealth';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from '../i18n';
import type {
  Crop,
  CropInheritableField,
  CropSupplierData,
  CropTimingWindow,
  PublicCrop,
  PublicCropCompanion,
  SeedRateUnitConstraints,
  Supplier,
  TimingWindowKind,
} from '../api/types';
import { extractApiErrorCode, extractApiErrorMessage } from '../api/errors';
import { SaveErrorAlert } from '../deployAnnouncement/SaveErrorAlert';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Divider,
  Alert,
  Box,
  Button,
  Typography,
  Checkbox,
  FormControlLabel,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import type { AutocompleteChangeReason } from '@mui/material/Autocomplete';
import { cropAPI, supplierAPI } from '../api/api';
import { useActiveSaveShortcut } from '../hooks/useActiveSaveShortcut';
import { useDialogKeyboardScroll } from '../hooks/useDialogKeyboardScroll';
import { useOverlayHistory } from '../hooks/useOverlayHistory';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { AppTooltip } from '../components/AppTooltip';
import EditIcon from '@mui/icons-material/Edit';
import { EppoCodeLink } from '../crop-library/components/EppoCodeLink';
import { getEppoTaxonUrl } from './eppoCode';
import { hasEffectiveCropFormChanges, hasSupplierRowChanges } from './cropFormChangeDetection';
import type { OpenedSupplierOffer } from './supplierOfferSwitch';
import { isValidRotationBreakYears, validateCrop } from './validation';
import { buildCropIdentityKey, normalizeCropIdentityValue } from './cropIdentity';
import { BasicInfoSection } from './sections/BasicInfoSection';
import { TimingSection, type PlanningTypeFieldMode } from './sections/TimingSection';
import { YieldDetailFields, YieldSection } from './sections/YieldSection';
import { SpacingDetailFields, SpacingSection } from './sections/SpacingSection';
import { GROWING_METHODS_FIELD } from './growingMethods';
import { growingMethodServerErrors } from './growingMethodServerErrors';
import { SeedingSection } from './sections/SeedingSection';
import { ColorSection } from './sections/ColorSection';
import { getCropDisplayColor } from './displayColor';
import { NotesSection } from './sections/NotesSection';
import { CompanionsSection } from './sections/CompanionsSection';
import { CropCompanionsSection } from './CropCompanionsSection';
import { TimingWindowsSection } from './sections/TimingWindowsSection';
import { shouldShowPlanningTypeTabs } from './planningTypeTabs';
import { HARVEST_TIMING_WINDOW_KINDS, SEASONAL_TIMING_WINDOW_KINDS, TIMING_WINDOW_KINDS } from './timingWindows';
import { collectProjectTags } from './cropTags';
import { useCompanionFormRows } from './useCompanionFormRows';
import type { CompanionFormRow } from './companions';
import { hasSupplierInformation } from './supplierDataRows';
import {
  DuplicateSupplierOfferError,
  getAllSupplierEntryIssues,
  hasSupplierEntryIssue,
  supplierEntryIndexesForSaveError,
  useSupplierOfferEntries,
} from './supplierOfferEntries';
import { SupplierOffersSection } from './sections/SupplierOffersSection';
import { SupplierFormDialog } from '../components/suppliers/SupplierFormDialog';
import { findSpeciesCrop } from './cropHierarchy';
import {
  isLikelyTestPublicCropEntry,
  normalizeIdentityValue,
} from './publicCropNameSuggestions';
import { usePublicCropSuggestions } from './usePublicCropSuggestions';
import {
  buildInheritedTimingWindows,
  buildInheritedValueBaseline,
  getInheritableCultivation,
  storesOwnCultivation,
  findGeneralCropForSpecies,
  getVarietyOwnTimingWindowSource,
  getVarietyOwnValueSource,
  stripTimingWindowsMatchingBaseline,
  stripValuesMatchingBaseline,
  syncSpeciesInvariantFieldsForLinkedVariety,
  withGeneralCropSpeciesInvariantBaseline,
} from './varietyValueSource';
import { formGridSx } from './sections/styles';
import { mergeVarietyFieldSx, varietySpecificFieldHighlightSx, type GetVarietyFieldHighlightSx } from './varietyValueAccent';
import { VarietyValueLegend } from './VarietyValueLegend';
import { describeLibraryPinError, libraryPinnedFieldsForSave } from './libraryFieldPin';
import { getCropDisplayName } from './cropDisplay';
import { buildLibraryFieldPinProps, type GetLibraryFieldPinProps } from './libraryFieldPinProps';
import { PublicCropSyncPanel } from './PublicCropSyncPanel';
import { buildDefaultSyncChoices, type PublicCropSyncChoices } from './publicCropSync';
import { libraryLinkMarkers, pickLibraryChoices, pickLibraryLinkValues, planLibraryLink } from './libraryLink';
import { buildLibraryValuesForForm, buildLibraryValuesFromPublicCrop } from './libraryValueFill';
import { useLibraryValueFill } from './useLibraryValueFill';
import type { PublicCropSyncFieldChange } from '../api/types';
import { findFirstInvalidControl, focusFirstInvalidField, INVALID_CANDIDATE_SELECTOR } from '../utils/formValidation';
import { useMeasurements } from '../hooks/useMeasurements';
import { keepStoredMeasurements } from './cropMeasurements';
import { withStoredMeasurements } from './storedMeasurements';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import { toDisplayLimit } from '../utils/measurementConversion';

const CANOPY_MIN_M = 0.01;

/**
 * The optional first variety created alongside a brand-new crop. `draft`
 * carries public-library values plus their `source_public_crop` linking
 * when the user picked a concrete variety suggestion; without it the variety
 * inherits the crop's own values (the pre-existing behavior).
 */
export interface FirstVarietyDraft {
  name: string;
  draft?: Partial<Crop>;
  copyValuesToCrop?: boolean;
  /**
   * The linked library entry's values. They belong to the general Kultur the
   * link is created on; the Sorte keeps inheriting them instead of copying.
   */
  libraryLinkValues?: Partial<Crop>;
}

interface CropFormProps {
  crop?: Crop;
  /**
   * Full crop list, used to find the parent species crop for variety inheritance
   * highlighting. Accepts partial/converted crop data (e.g. public library entries
   * mapped to the project `Crop` shape) as long as field names/units line up.
   */
  crops?: Partial<Crop>[];
  /**
   * Library callers save changed companion rows with their entry/proposal.
   * Project neighbours save independently through the dedicated editor.
   */
  onSave: (crop: Crop, firstVariety?: FirstVarietyDraft, companions?: CompanionFormRow[]) => Promise<void>;
  onCancel: () => void;
  onEditCompanions?: (crop: Crop) => void;
  /**
   * Offered when the typed crop name already exists as a private crop in
   * this project: closes the form and hands over to the existing "+ Add
   * variety" flow for that crop instead of creating a second crop with the
   * same name. Omitted by callers that have no such flow.
   */
  onSwitchToAddVariety?: (speciesCrop: Crop) => void;
  title?: string;
  /** Identifies the edited record beneath the title, e.g. the crop of the supplier editor. */
  subtitle?: string;
  variant?: 'project' | 'publicLibrary';
  /** The dedicated supplier editor reuses these controls without general crop fields. */
  section?: 'crop' | 'supplierData';
  /** Other saved offers of the same crop, checked alongside the dialog's rows for duplicate suppliers. */
  otherSupplierOffers?: readonly CropSupplierData[];
  /** The saved offers the dialog currently edits; changes are measured against them. */
  openedSupplierOffers?: readonly OpenedSupplierOffer[];
  onOpenedSupplierOffersChange?: (opened: OpenedSupplierOffer[]) => void;
  demandFocus?: string;
  defaultOfferCurrency?: string;
  /** Explains a consistency failure detected by an independently saving section. */
  saveErrorOverride?: string;
  extraSections?: ReactNode;
  /** The library entry's neighbours, edited in the library form's "Mischkultur" section. */
  libraryCompanions?: readonly PublicCropCompanion[];
  hasExternalChanges?: boolean;
  /**
   * Whether this form edits a crop-level entry (no variety, the species'
   * general record) or a variety-level entry (variety required). Only
   * relevant for `variant="project"` — the public-library form always shows
   * both identity fields via `showIdentityFields`. Defaults to 'variety' so
   * existing callers that don't pass it keep today's behavior.
   */
  formKind?: 'crop' | 'variety';
  /**
   * Initial field values merged onto the blank template when creating (i.e.
   * `crop` is undefined) — used by "+ Add variety" to pre-fill the parent
   * crop's `crop_species`/`name` so the new row groups correctly.
   */
  initialDraft?: Partial<Crop>;
  /**
   * Number of project crops currently linked to this public-library entry
   * (`variant="publicLibrary"` only). Shown so an admin can see the blast
   * radius of an edit — especially a variety rename — before saving.
   */
  importedCopiesCount?: number;
  /** Prevent public-library identity edits for users without administrator privileges. */
  publicIdentityReadOnly?: boolean;
  /**
   * The linked crop species of a library entry (`variant="publicLibrary"`):
   * its read-only EPPO code is shown in the identity box. `onEdit`, given to
   * moderators only, opens the shared species editor. Omitted when the entry
   * has no linked species, which hides both the EPPO line and the button.
   */
  publicSpecies?: { eppoCode: string; onEdit?: () => void };
}

// Default color for display color picker
const DEFAULT_DISPLAY_COLOR = '#3498db';

// A fixed height (not only a maximum) keeps the dialog from jumping when
// sections appear or disappear; only the content between the fixed title and
// footer scrolls. Below `sm` the dialog is full screen anyway.
const cropFormPaperSx = {
  height: { sm: 'calc(100dvh - 64px)' },
} as const;

const cropFormLayoutSx = {
  display: 'flex',
  flexDirection: 'column',
  flex: '1 1 auto',
  minHeight: 0,
} as const;

const phoneOfferActionSx = { minHeight: 44, px: 1.5, maxWidth: '100%', overflowWrap: 'anywhere' } as const;

// Neutral info right after a library entry was picked in this dialog. The
// theme's info Alert is green, as is the variety highlight that marks a
// Sorte's own values, so this one stays neutral grey.
const PublicCropSourceHint = ({ text }: { text: string }) => (
  <Alert
    severity="info"
    data-testid="crop-library-source-hint"
    sx={{
      bgcolor: 'action.hover',
      color: 'text.primary',
      boxShadow: 'none',
      '& .MuiAlert-icon': { color: 'text.secondary' },
    }}
  >
    {text}
  </Alert>
);

// Dezent hint offered when typed free text matches a library entry exactly
// but wasn't picked from the dropdown — applying stays an explicit action
// rather than a silent background fill.
const PublicCropApplyHint = ({ hintText, actionLabel, onApply }: { hintText: string; actionLabel: string; onApply: () => void }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
    <Typography variant="body2" color="text.secondary">{hintText}</Typography>
    <Button size="small" onClick={onApply}>{actionLabel}</Button>
  </Box>
);

const PublicCropLinkedHint = ({ hintText, filledText, actionLabel, onUnlink }: {
  hintText: string;
  filledText: string;
  actionLabel: string;
  onUnlink: () => void;
}) => (
  <Box data-testid="crop-library-linked-hint" sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
    <Typography variant="body2" color="text.secondary">{hintText}</Typography>
    <Button size="small" onClick={onUnlink}>{actionLabel}</Button>
    {filledText ? (
      <Typography variant="body2" color="text.secondary" role="status" sx={{ flexBasis: '100%' }}>
        {filledText}
      </Typography>
    ) : null}
  </Box>
);

interface LibraryLinkConflict {
  entry: PublicCrop;
  fills: Partial<Crop>;
  changes: PublicCropSyncFieldChange[];
  choices: PublicCropSyncChoices;
}

const DUPLICATE_CHECK_DEBOUNCE_MS = 400;

const RELATED_SERVER_ERROR_FIELDS: Partial<Record<keyof Crop, readonly string[]>> = {
  annual_harvest_window: ['annual_harvest_window', 'annual_harvest_window.start', 'annual_harvest_window.end'],
  seed_rate_direct_value: ['seed_rate_direct_value', 'seed_rate_direct_unit'],
  seed_rate_direct_unit: ['seed_rate_direct_value', 'seed_rate_direct_unit'],
  seed_rate_pre_cultivation_value: ['seed_rate_pre_cultivation_value', 'seed_rate_pre_cultivation_unit'],
  seed_rate_pre_cultivation_unit: ['seed_rate_pre_cultivation_value', 'seed_rate_pre_cultivation_unit'],
  cultivation_types: [
    'cultivation_types',
    'seed_rate_direct_value',
    'seed_rate_direct_unit',
    'seed_rate_pre_cultivation_value',
    'seed_rate_pre_cultivation_unit',
  ],
};

const FIELDS_ABOVE_PLANNING_TABS = new Set([
  'name',
  'variety',
  'cultivation_types',
  'cultivation_type',
  'propagation_duration_days',
]);

const SINGLE_CYCLE_TAB_FIELDS = new Set([
  'growth_duration_days', 'growth_duration_pre_cultivation_days', 'growth_duration_direct_sowing_days', 'harvest_duration_days',
]);

const PERENNIAL_TAB_FIELDS = new Set([
  'standing_time_years',
  'first_harvest_delay_years',
  'annual_harvest_window',
  'annual_harvest_window.start',
  'annual_harvest_window.end',
]);

function hasPerennialFieldError(errors: Readonly<Record<string, string>>): boolean {
  return Object.keys(errors).some((key) => PERENNIAL_TAB_FIELDS.has(key));
}

function isSingleCycleTabErrorKey(key: string, windows: readonly CropTimingWindow[] | undefined): boolean {
  if (SINGLE_CYCLE_TAB_FIELDS.has(key)) return true;
  if (!key.startsWith('timing_windows.')) return false;
  const index = Number(key.slice('timing_windows.'.length));
  return Number.isInteger(index) && windows?.[index]?.kind === 'harvest';
}

function findClosedTabWithError(
  errors: Readonly<Record<string, string>>,
  windows: readonly CropTimingWindow[] | undefined,
  activeTab: PlanningType,
  hasErrorAboveTabs: boolean,
): PlanningType | null {
  const keys = Object.keys(errors);
  if (keys.length === 0) return null;
  if (hasErrorAboveTabs || keys.some((key) => FIELDS_ABOVE_PLANNING_TABS.has(key))) {
    return null;
  }
  const hasSingleCycleError = keys.some((key) => isSingleCycleTabErrorKey(key, windows));
  const hasPerennialError = hasPerennialFieldError(errors);
  if (activeTab === 'single_cycle' && !hasSingleCycleError && hasPerennialError) return 'perennial';
  if (activeTab === 'perennial' && !hasPerennialError && hasSingleCycleError) return 'single_cycle';
  return null;
}

function resolveInheritedCropField<K extends CropInheritableField>(
  parent: Partial<Crop> | null,
  crop: Crop | undefined,
  field: K,
): Crop[K] | undefined {
  if (
    parent
    && parent[field] !== undefined
    && parent[field] !== null
    && parent[field] !== ''
  ) {
    return parent[field];
  }
  if (crop?.inherited_fields?.includes(field)) {
    return crop.effective_values?.[field] as Crop[K] | undefined;
  }
  return undefined;
}

function resolveInheritedPlanningType(
  isProjectForm: boolean,
  formKind: 'crop' | 'variety',
  crop: Crop | undefined,
  parent: Partial<Crop> | null,
): PlanningType | null {
  const isProjectVariety = isProjectForm && formKind === 'variety';
  if (isProjectVariety && parent) {
    return effectiveCropPlanningType(parent);
  }
  if (
    isProjectVariety
    && Boolean(crop?.general_crop)
    && Boolean(crop?.inherited_fields?.includes('planning_type'))
    && isPlanningType(crop?.effective_values?.planning_type)
  ) {
    return crop!.effective_values!.planning_type as PlanningType;
  }
  return isPlanningType(parent?.planning_type) ? parent.planning_type : null;
}

function resolveInheritedLifecycleValues(
  parent: Partial<Crop> | null,
  crop: Crop | undefined,
) {
  return {
    lifeCycle: resolveInheritedCropField(parent, crop, 'life_cycle'),
    standingTime: resolveInheritedCropField(parent, crop, 'standing_time_years'),
    firstHarvestDelay: resolveInheritedCropField(parent, crop, 'first_harvest_delay_years'),
    annualHarvestWindow: resolveInheritedCropField(parent, crop, 'annual_harvest_window'),
  };
}

// The species-level ("no variety") entry a Kultur links to.
const findGeneralLibraryEntry = (entries: PublicCrop[]): PublicCrop | undefined => entries.find((item) => (
  !(item.variety || '').trim() && !isLikelyTestPublicCropEntry(item)
));

/**
 * Renders the CropForm as a modal dialog. The dialog can only be closed via Save or Cancel.
 *
 * @remarks
 * Prevents closing by clicking outside.
 */
export function CropForm({
  crop,
  crops,
  onSave,
  onCancel,
  onEditCompanions,
  onSwitchToAddVariety,
  title,
  subtitle,
  variant = 'project',
  section = 'crop',
  demandFocus,
  defaultOfferCurrency,
  otherSupplierOffers,
  openedSupplierOffers,
  onOpenedSupplierOffersChange,
  extraSections,
  libraryCompanions,
  hasExternalChanges = false,
  formKind = 'variety',
  initialDraft,
  importedCopiesCount,
  publicIdentityReadOnly = false,
  publicSpecies,
  saveErrorOverride,
}: CropFormProps) {
  const { t, i18n } = useTranslation(['crops', 'fields', 'common']);
  const measurements = useMeasurements();
  const unitSystem = measurements.system;
  const isEdit = Boolean(crop);
  const isProjectForm = variant === 'project';
  // Groups are the project's own labels; the library form has none.
  const tagOptions = useMemo(
    () => (isProjectForm ? collectProjectTags(crops ?? []) : undefined),
    [crops, isProjectForm],
  );
  const healthLocalOptions = useMemo(
    () => isProjectForm ? collectLocalPlantHealth(crops ?? []) : [],
    [crops, isProjectForm],
  );
  const showSupplierDataSection = isProjectForm && section === 'supplierData';
  const showVarietyField = !isProjectForm || formKind === 'variety';
  const requireVariety = isProjectForm && formKind === 'variety';
  const showFirstVarietyField = isProjectForm && formKind === 'crop' && !isEdit;
  const companionRows = useCompanionFormRows({
    enabled: !isProjectForm,
    variant,
    crop,
    crops,
    isKulturForm: isProjectForm ? formKind === 'crop' : !(crop?.variety || '').trim(),
    libraryCompanions,
  });
  const [saveError, setSaveError] = useState<string>('');
  const [firstVarietyName, setFirstVarietyName] = useState<string>('');
  const [copyValuesToCrop, setCopyValuesToCrop] = useState(false);
  // Set only when the first-variety name was picked from a public-library
  // suggestion, so that variety gets the same source linking as an import.
  const [firstVarietyPublicCrop, setFirstVarietyPublicCrop] = useState<PublicCrop | null>(null);
  const hasFirstVarietyName = firstVarietyName.trim().length > 0;
  // Only a new Kultur is linked on create; editing, the Add-variety form and
  // the library's own form keep their copy behaviour.
  const canLinkOnCreate = isProjectForm && !isEdit && formKind === 'crop';
  // The library entry the new Kultur will be created linked to.
  const [pendingLibraryLink, setPendingLibraryLink] = useState<PublicCrop | null>(null);
  const [libraryLinkFilledCount, setLibraryLinkFilledCount] = useState(0);
  const [libraryLinkConflict, setLibraryLinkConflict] = useState<LibraryLinkConflict | null>(null);
  // The library entry last copied into the draft in this dialog (not merely the
  // link of an already linked crop): only then is the source hint news to the
  // user, and only that link is dropped again when an own name is typed.
  const [pickedLibraryEntry, setPickedLibraryEntry] = useState<PublicCrop | null>(null);

  // --- Validation now imported from ../crops/validation ---

  // Save function for the autosave hook
  const saveCrop = async (draft: Partial<Crop>): Promise<Partial<Crop>> => {
    const dataToSave: Crop = {
      ...(draft as Crop),
      ...(isProjectForm && formKind === 'variety' && !isEdit && Boolean((draft.variety ?? '').trim())
        ? { copy_values_to_crop: copyValuesToCrop }
        : {}),
      ...(canLinkOnCreate && pendingLibraryLink ? { link_public_crop: pendingLibraryLink.id } : {}),
    };
    if (isProjectForm && !showSupplierDataSection) {
      delete dataToSave.supplier_data;
      delete dataToSave.supplier;
      delete dataToSave.supplier_product_url;
      delete dataToSave.supplier_data_input;
    }
    // The Name field displays the species' current translated name
    // (crop_display_name) so a rename elsewhere shows up immediately, but
    // that translation is language-dependent — submitting it verbatim would
    // silently overwrite the canonical Crop.name with whatever language
    // the viewer's UI happens to be in. Only accept it as an edit if it
    // actually changed from what was displayed; otherwise keep the
    // untouched stored name.
    if (crop?.crop_species && dataToSave.name === getCropDisplayName(crop)) {
      dataToSave.name = crop.name;
    }
    // A library pick can fill a variety entry's seed type into a Kultur, which holds none.
    if (!(dataToSave.variety ?? '').trim()) {
      dataToSave.seed_type = '';
    }
    const trimmedFirstVarietyName = firstVarietyName.trim();
    const firstVarietyDraft = firstVarietyPublicCrop && normalizeIdentityValue(firstVarietyPublicCrop.variety) === normalizeIdentityValue(trimmedFirstVarietyName)
      ? { ...buildLibraryValuesForForm(firstVarietyPublicCrop, unitSystem, draft), specific_properties: { ...(draft.specific_properties ?? {}) } }
      : undefined;
    const firstVariety: FirstVarietyDraft | undefined = showFirstVarietyField && trimmedFirstVarietyName
      ? {
        name: trimmedFirstVarietyName,
        draft: firstVarietyDraft,
        ...(copyValuesToCrop ? { copyValuesToCrop: true } : {}),
        ...(canLinkOnCreate && pendingLibraryLink
          ? { libraryLinkValues: pickLibraryLinkValues(buildLibraryValuesForForm(pendingLibraryLink, unitSystem, draft)) }
          : {}),
      }
      : undefined;
    if (companionRows.dirty) {
      await onSave(dataToSave, firstVariety, companionRows.resolvedRows);
    } else {
      await onSave(dataToSave, firstVariety);
    }
    return dataToSave;
  };

  // Local form state (no autosave)
  const [formData, setFormData] = useState<Partial<Crop>>(buildInitialFormData(crop, initialDraft, unitSystem));
  const cropIdentityLabel = formData.name ?? '';
  const hasDirectVarietyName = Boolean((formData.variety ?? '').trim());
  const hasCopyValuesToCropTarget = formKind === 'variety' ? hasDirectVarietyName : hasFirstVarietyName;
  const showCopyValuesToCropCheckbox = isProjectForm && !isEdit && (
    formKind === 'variety'
    || showFirstVarietyField
  );
  const copyValuesToCropDisabled = !hasCopyValuesToCropTarget;

  const selectedSpeciesCrop = useMemo(
    () => (crops ? findSpeciesCrop(formData as Crop, crops as Crop[]) : null),
    // findSpeciesCrop only reads these fields off formData; keying on the whole
    // object means it re-scans `crops` on every keystroke in any unrelated field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [crops, formData.variety, formData.crop_species, formData.general_crop, formData.crop_display_name, formData.name],
  );
  const showVarietyValueLegend = Boolean(formData.variety && selectedSpeciesCrop);
  const openedFormData = useMemo(
    () => buildInitialFormData(crop, initialDraft, unitSystem),
    [crop, initialDraft, unitSystem],
  );
  // The scientific name belongs to the species the crop was loaded with; once the
  // form links another species or none, it no longer applies.
  const loadedSpeciesId = openedFormData.crop_species ?? null;
  const loadedSpeciesScientificName = formData.crop_species != null
    && formData.crop_species === loadedSpeciesId
    ? formData.crop_species_scientific_name
    : undefined;
  const botanicalNameFallbackHint = resolveBotanicalNameDisplay(
    formData.botanical_name || (formData.variety ? selectedSpeciesCrop?.botanical_name : ''),
    loadedSpeciesScientificName,
  ).derived ? loadedSpeciesScientificName : undefined;
  const isProjectVariety = isProjectForm && formKind === 'variety';
  // A Sorte linked to a crop species takes crop family, nutrient demand and
  // rotation break from its general Kultur — those fields describe the species,
  // so the form shows them read-only here and they are edited on the Kultur.
  // Without a crop species they stay editable on the Sorte (#3387).
  const isSpeciesLinkedVariety = isProjectVariety && Boolean(formData.crop_species);
  const inheritableCultivation = useMemo(
    () => (isProjectVariety ? getInheritableCultivation(selectedSpeciesCrop) : null),
    [isProjectVariety, selectedSpeciesCrop],
  );
  // Set by "use crop value": the draft shows the crop's types, the save sends none.
  const [cultivationTypesReset, setCultivationTypesReset] = useState(false);
  const inheritedLight = !isProjectForm || isProjectVariety
    ? selectedSpeciesCrop?.light_requirement ?? (
      crop?.inherited_fields?.includes('light_requirement') ? crop.effective_values?.light_requirement : undefined
    )
    : undefined;
  const lifecycleParent = !isProjectForm || isProjectVariety ? selectedSpeciesCrop : null;
  const inheritedLifecycle = resolveInheritedLifecycleValues(lifecycleParent, crop);
  const inheritedStandingTime = inheritedLifecycle.standingTime;
  const hasInheritedPlanningTypeFromCrop = isProjectVariety
    && Boolean(crop?.general_crop)
    && Boolean(crop?.inherited_fields?.includes('planning_type'))
    && isPlanningType(crop?.effective_values?.planning_type);
  // The Kultur's effective default, or the general library entry's recommendation (#2395).
  const inheritedPlanningType = resolveInheritedPlanningType(
    isProjectForm,
    formKind,
    crop,
    lifecycleParent,
  );
  const planningTypeMode: PlanningTypeFieldMode = !isProjectForm
    ? 'recommendation'
    : (isProjectVariety || hasInheritedPlanningTypeFromCrop) ? 'inherit' : 'default';
  const getFieldHighlightSx: GetVarietyFieldHighlightSx = useCallback((fields) => {
    if (!selectedSpeciesCrop) {
      return undefined;
    }
    const fieldList = Array.isArray(fields) ? fields : [fields];
    const active = fieldList.some((field) => getVarietyOwnValueSource(formData, selectedSpeciesCrop, field, measurements) === 'ownValue');
    return active ? varietySpecificFieldHighlightSx : undefined;
  }, [selectedSpeciesCrop, formData, measurements]);
  const getTimingWindowKindHighlightSx = useCallback((kind: TimingWindowKind) => {
    if (!selectedSpeciesCrop || !formData.variety) {
      return undefined;
    }
    const active = getVarietyOwnTimingWindowSource(
      formData.timing_windows, Boolean(formData.variety), selectedSpeciesCrop, kind,
    ) === 'ownValue';
    return active ? varietySpecificFieldHighlightSx : undefined;
  }, [selectedSpeciesCrop, formData.timing_windows, formData.variety]);
  // Locally pinned library fields: only an edited project crop that is linked
  // to a library entry marks its pinned fields (the backend lists what it may pin).
  const libraryPinnableFields = isProjectForm && isEdit && crop?.source_public_crop
    ? crop.library_pinnable_fields ?? []
    : [];
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverFieldErrors, setServerFieldErrors] = useState<Record<string, string>>({});
  const [invalidRotationBreakText, setInvalidRotationBreakText] = useState<string | null>(null);
  const [duplicateErrorKey, setDuplicateErrorKey] = useState<string>('');
  const [isDuplicateChecking, setIsDuplicateChecking] = useState(false);
  const [publicCropSearchTerm, setPublicCropSearchTerm] = useState('');
  // A prefilled species' library varieties load only once the Variety field is used.
  const [varietyFieldUsed, setVarietyFieldUsed] = useState(false);
  const handleVarietyFocus = useCallback(() => setVarietyFieldUsed(true), []);
  const {
    nameOptions,
    nameOptionsLoading,
    matchedNameOption,
    varietyPublicCrops,
    varietyOptions,
    varietyOptionsLoading,
    loadedVarietySpeciesId,
  } = usePublicCropSuggestions({
    enabled: isProjectForm,
    searchTerm: publicCropSearchTerm,
    nameText: formData.name,
    knownSpeciesId: varietyFieldUsed ? formData.crop_species ?? null : null,
  });
  const [isSaving, setIsSaving] = useState(false);
  const [supplierOptions, setSupplierOptions] = useState<Supplier[]>([]);
  const [suppliersLoaded, setSuppliersLoaded] = useState(false);
  const [seedRateUnitConstraints, setSeedRateUnitConstraints] = useState<SeedRateUnitConstraints | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [isValid, setIsValid] = useState(true);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [focusInvalidRequest, setFocusInvalidRequest] = useState(0);
  // What "Discard" in the confirmation does: close the dialog or replace one supplier entry.
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const showDiscardConfirm = discardAction !== null;
  const [supplierCreateTargetIndex, setSupplierCreateTargetIndex] = useState<number | null>(null);
  const supplierEntries = useSupplierOfferEntries(formData.supplier_data?.length ?? 0);
  const resetSupplierEntries = supplierEntries.reset;
  const isSavingRef = useRef(false);
  const [userInteracted, setUserInteracted] = useState(false);
  // Read inside the reset effect without re-running it (and wiping edits) when the crop list refetches.
  const cropsRef = useRef(crops);
  useEffect(() => {
    cropsRef.current = crops;
  }, [crops]);
  const initialPlanningTab: PlanningType = (
    (isPlanningType(formData.planning_type) ? formData.planning_type : inheritedPlanningType) === 'perennial'
  ) ? 'perennial' : 'single_cycle';
  const [activePlanningTab, setActivePlanningTab] = useState<PlanningType>(initialPlanningTab);
  const tabTouchedByUserRef = useRef(false);
  const handlePlanningTabChange = useCallback((nextTab: PlanningType) => {
    tabTouchedByUserRef.current = true;
    setActivePlanningTab(nextTab);
  }, []);
  const createSupplierButtonRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const dialogContentRef = useDialogKeyboardScroll(true);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const shortLandscape = useMediaQuery('(max-width: 900px) and (max-height: 500px)');
  const isPhoneOfferEditor = showSupplierDataSection && (fullScreen || shortLandscape);
  const formRef = useRef<HTMLFormElement | null>(null);
  const supplierOptionsRef = useRef<Supplier[]>([]);
  const duplicateCheckSequenceRef = useRef(0);
  // Crop species whose general ("no variety") library entry should be applied
  // as soon as that species' entries finish loading. Set when the user picks a
  // Name suggestion; the species entries are fetched by the variety-options
  // effect anyway, so this avoids a second request for the same rows.
  const pendingSpeciesPrefillRef = useRef<number | null>(null);
  const {
    apply: applyLibraryFill, link: rememberLibraryLink, followTypes: followLibraryTypes,
    takeBackUntyped: takeBackUntypedPick, reset: resetLibraryFill,
  } = useLibraryValueFill();
  // isDirty alone would also fire for purely programmatic state changes (e.g.
  // auto-selecting a public crop template); userInteracted is set at every
  // real edit site, so pairing it here keeps "unsaved changes" tied to an
  // actual user edit instead of any isDirty(true) call.
  const hasUnsavedChanges = (isDirty && userInteracted) || hasExternalChanges || companionRows.dirty;

  // Move focus to the first input after MUI's FocusTrap has settled
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const firstInput = formRef.current?.querySelector<HTMLInputElement>('input:not([type="hidden"])');
      firstInput?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (focusInvalidRequest === 0) return undefined;
    const focusInvalid = () => focusFirstInvalidField([findFirstInvalidControl(formRef.current)]);
    if (!openCropFormSections(formRef.current?.querySelectorAll(INVALID_CANDIDATE_SELECTOR) ?? [])) {
      focusInvalid();
      return undefined;
    }
    const frame = requestAnimationFrame(focusInvalid);
    return () => cancelAnimationFrame(frame);
  }, [focusInvalidRequest]);

  const loadSuppliers = useCallback(async (): Promise<Supplier[]> => {
    try {
      const { results: nextSuppliers } = await supplierAPI.listAll();
      const previousIds = new Set(supplierOptionsRef.current.map((supplier) => supplier.id).filter((id): id is number => typeof id === 'number'));
      const newestSupplier = [...nextSuppliers].reverse().find((supplier) => typeof supplier.id === 'number' && !previousIds.has(supplier.id));

      supplierOptionsRef.current = nextSuppliers;
      setSupplierOptions(nextSuppliers);

      if (newestSupplier?.id) {
        setFormData((prev) => {
          const rows = prev.supplier_data ?? [];
          let hasChanges = false;
          const nextRows = rows.map((row) => {
            const hasSupplier = typeof row.supplier_id === 'number' || typeof row.supplier?.id === 'number';
            if (hasSupplier || !hasSupplierInformation(row)) {
              return row;
            }
            hasChanges = true;
            return {
              ...row,
              supplier_id: newestSupplier.id,
              supplier_name: newestSupplier.name,
              supplier_name_input: undefined,
            };
          });

          if (!hasChanges) {
            return prev;
          }

          return {
            ...prev,
            supplier_data: nextRows,
          };
        });
      }
      return nextSuppliers;
    } catch {
      supplierOptionsRef.current = [];
      setSupplierOptions([]);
      return [];
    } finally {
      setSuppliersLoaded(true);
    }
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    const nextInitial = buildInitialFormData(crop, initialDraft, unitSystem);
    setFormData(nextInitial);
    const nextParent = !isProjectForm || (isProjectForm && formKind === 'variety')
      ? (cropsRef.current ? findSpeciesCrop(nextInitial as Crop, cropsRef.current as Crop[]) : null)
      : null;
    const nextInheritedPlanningType = resolveInheritedPlanningType(
      isProjectForm,
      formKind,
      crop,
      nextParent,
    );
    const nextEffective = isPlanningType(nextInitial.planning_type)
      ? nextInitial.planning_type
      : nextInheritedPlanningType;
    setActivePlanningTab(nextEffective === 'perennial' ? 'perennial' : 'single_cycle');
    tabTouchedByUserRef.current = false;
    setFirstVarietyName('');
    setFirstVarietyPublicCrop(null);
    setPickedLibraryEntry(null);
    pendingSpeciesPrefillRef.current = null;
    resetLibraryFill();
    setErrors({});
    setServerFieldErrors({});
    setInvalidRotationBreakText(null);
    setDuplicateErrorKey('');
    setIsDuplicateChecking(false);
    setPublicCropSearchTerm('');
    setVarietyFieldUsed(false);
    setIsDirty(false);
    setIsValid(true);
    setHasSubmitted(false);
    setSaveError('');
    setSupplierCreateTargetIndex(null);
    resetSupplierEntries(nextInitial.supplier_data?.length ?? 0);
    isSavingRef.current = false;
    setUserInteracted(false);
  }, [crop, formKind, initialDraft, isProjectForm, resetLibraryFill, resetSupplierEntries, unitSystem]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!showSupplierDataSection) {
      supplierOptionsRef.current = [];
      queueMicrotask(() => {
        setSupplierOptions([]);
        setSuppliersLoaded(false);
      });
      return undefined;
    }

    queueMicrotask(() => {
      if (supplierOptionsRef.current.length === 0) {
        setSuppliersLoaded(false);
      }
      void loadSuppliers();
    });

    const onWindowFocus = () => {
      void loadSuppliers();
    };

    window.addEventListener('focus', onWindowFocus);
    return () => window.removeEventListener('focus', onWindowFocus);
  }, [loadSuppliers, showSupplierDataSection]);

  useEffect(() => {
    let cancelled = false;
    cropAPI.seedRateConstraints()
      .then((response) => {
        if (!cancelled) {
          setSeedRateUnitConstraints(response.data.units);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSeedRateUnitConstraints(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Validate on every change
  const validateAndSet = useCallback((draft: Partial<Crop>, mode: 'live' | 'submit' = hasSubmitted ? 'submit' : 'live') => {
    if (showSupplierDataSection) {
      const valid = !getAllSupplierEntryIssues(draft.supplier_data ?? [], otherSupplierOffers).some((issues) => (
        hasSupplierEntryIssue(issues, mode)
      ));
      setErrors({});
      setIsValid(valid);
      return { isValid: valid, errors: {} as Record<string, string> };
    }
    const planningType = (isPlanningType(draft.planning_type) ? draft.planning_type : inheritedPlanningType) ?? '';
    const result = validateCrop({ ...draft, planning_type: planningType }, t, mode, requireVariety, seedRateUnitConstraints);
    const canopy = draft.estimated_canopy_diameter_m;
    if (canopy != null && !(Number(canopy) >= CANOPY_MIN_M && Number(canopy) <= 99999.99)) {
      const limit = formatLocalizedNumber(
        toDisplayLimit(CANOPY_MIN_M, 'min', 'length', unitSystem), measurements.locale,
      );
      result.errors.estimated_canopy_diameter_m = t('form.canopyDiameterError', {
        limit: `${limit} ${measurements.unit('length')}`,
      });
      result.isValid = false;
    }
    const ownStandingTime = draft.standing_time_years;
    const invalidOwnStandingTime = ownStandingTime != null
      && (!Number.isInteger(ownStandingTime) || ownStandingTime < 1);
    const standingTime = ownStandingTime ?? inheritedStandingTime;
    const previousPlanningType = crop?.effective_planning_type
      ?? crop?.effective_values?.planning_type ?? crop?.planning_type;
    const previousStandingTime = crop?.effective_values?.standing_time_years ?? crop?.standing_time_years;
    const lifecycleChanged = !crop || planningType !== previousPlanningType || standingTime !== previousStandingTime;
    if (invalidOwnStandingTime || (planningType === 'perennial' && (
      standingTime != null ? !Number.isInteger(standingTime) || standingTime < 1
        : mode === 'submit' && lifecycleChanged
    ))) {
      result.errors.standing_time_years = t('siteHealth.standingTimeRequired');
      result.isValid = false;
    }
    // An emptied selection is neither an own value nor the reset to the crop's.
    if (mode === 'submit' && inheritableCultivation
      && draft.cultivation_types?.length === 0 && !draft.cultivation_type) {
      result.errors.cultivation_types = t('form.cultivationTypeRequired');
      result.isValid = false;
    }
    setErrors(result.errors);
    setIsValid(result.isValid);
    return result;
  }, [crop, hasSubmitted, measurements, unitSystem, inheritableCultivation, inheritedPlanningType, inheritedStandingTime, otherSupplierOffers, requireVariety, seedRateUnitConstraints, showSupplierDataSection, t]);

  useEffect(() => {
    if (!isProjectForm) {
      queueMicrotask(() => {
        setDuplicateErrorKey('');
        setIsDuplicateChecking(false);
      });
      return undefined;
    }

    const name = formData.name ?? '';
    const variety = formData.variety ?? '';
    const identityKey = formKind === 'crop'
      ? normalizeCropIdentityValue(name)
      : buildCropIdentityKey(name, variety);
    const originalIdentityKey = formKind === 'crop'
      ? normalizeCropIdentityValue(crop?.crop_display_name ?? crop?.name)
      : buildCropIdentityKey(
        crop?.crop_display_name ?? crop?.name,
        crop?.variety,
      );
    const currentSequence = duplicateCheckSequenceRef.current + 1;
    duplicateCheckSequenceRef.current = currentSequence;
    queueMicrotask(() => setDuplicateErrorKey(''));

    if (!identityKey) {
      queueMicrotask(() => setIsDuplicateChecking(false));
      return;
    }

    if (crop?.id && identityKey === originalIdentityKey) {
      queueMicrotask(() => setIsDuplicateChecking(false));
      return;
    }

    queueMicrotask(() => setIsDuplicateChecking(true));
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      cropAPI.duplicateCheck(
        {
          name,
          variety,
          exclude_id: crop?.id,
        },
        abortController.signal,
      )
        .then((response) => {
          if (duplicateCheckSequenceRef.current !== currentSequence) {
            return;
          }
          if (formKind === 'crop' && !hasFirstVarietyName && response.data.name_exists) {
            setDuplicateErrorKey('form.cropNameConflict');
            return;
          }
          setDuplicateErrorKey(response.data.exists ? 'form.duplicateNameVariety' : '');
        })
        .catch(() => {
          if (
            duplicateCheckSequenceRef.current !== currentSequence
            || abortController.signal.aborted
          ) {
            return;
          }
          setDuplicateErrorKey('');
        })
        .finally(() => {
          if (duplicateCheckSequenceRef.current === currentSequence) {
            setIsDuplicateChecking(false);
          }
        });
    }, DUPLICATE_CHECK_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [crop?.id, crop?.crop_display_name, crop?.name, crop?.variety, formData.name, formData.variety, formKind, hasFirstVarietyName, isProjectForm]);

  // Creating a second crop under a name the project already uses is almost
  // always meant as "add another variety of that crop". The hint offers that
  // route without blocking a deliberate free-text duplicate.
  const existingPrivateCrop = useMemo<Crop | null>(() => {
    if (!showFirstVarietyField || !onSwitchToAddVariety || !crops?.length) {
      return null;
    }
    const normalizedName = normalizeIdentityValue(formData.name);
    if (!normalizedName) {
      return null;
    }
    const matches = crops.filter((candidate) => (
      typeof candidate.id === 'number' && normalizeIdentityValue(candidate.name) === normalizedName
    )) as Crop[];
    if (!matches.length) {
      return null;
    }
    // The species-level row ("no variety") is the correct parent for the
    // "+ Add variety" flow; fall back to any match for crops that only ever
    // got variety rows.
    return matches.find((candidate) => !(candidate.variety || '').trim()) ?? matches[0];
  }, [crops, formData.name, onSwitchToAddVariety, showFirstVarietyField]);

  const handleSwitchToAddVariety = useCallback(() => {
    if (existingPrivateCrop) {
      onSwitchToAddVariety?.(existingPrivateCrop);
    }
  }, [existingPrivateCrop, onSwitchToAddVariety]);

  // Handle field changes
  // Strongly typed change handler
  const handleChange = <K extends keyof Crop>(name: K, value: Crop[K]) => {
    // A picked Sorte's link does not survive typing another Sorte name.
    const dropsPickedVariety = name === 'variety'
      && Boolean(pickedLibraryEntry?.variety)
      && normalizeIdentityValue(String(value)) !== normalizeIdentityValue(pickedLibraryEntry?.variety);
    if (dropsPickedVariety) {
      setPickedLibraryEntry(null);
    }
    if (name === 'cultivation_types') {
      setCultivationTypesReset(false);
    }
    setFormData((prev) => {
      const changed = { ...prev, [name]: value, ...(dropsPickedVariety ? libraryLinkMarkers(openedFormData) : {}) };
      const updated = name === 'cultivation_types' || name === 'cultivation_type'
        ? followLibraryTypes(prev, changed) : changed;
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      setServerFieldErrors((prevErrors) => {
        const keysToClear = RELATED_SERVER_ERROR_FIELDS[name] ?? [String(name)];
        if (!keysToClear.some((key) => key in prevErrors)) return prevErrors;
        const nextErrors = { ...prevErrors };
        for (const key of keysToClear) delete nextErrors[key];
        return nextErrors;
      });
      if (name === 'name' || name === 'variety') {
        setDuplicateErrorKey('');
      }
      validateAndSet(updated);
      return updated;
    });
  };

  const hasInvalidRotationBreak = !isSpeciesLinkedVariety && invalidRotationBreakText !== null;
  const handleRotationBreakChange = (text: string) => {
    const value = Number(text);
    if (text === '' || (/^\d+$/.test(text) && isValidRotationBreakYears(value))) {
      setInvalidRotationBreakText(null);
      handleChange('rotation_break_years', text === '' ? null : value);
      return;
    }
    setInvalidRotationBreakText(text);
    setIsDirty(true);
    setUserInteracted(true);
    setSaveError('');
  };

  const resetCultivationTypes = () => {
    if (!inheritableCultivation) return;
    handleChange('cultivation_types', inheritableCultivation.cultivation_types);
    handleChange('cultivation_type', inheritableCultivation.cultivation_type);
    setCultivationTypesReset(true);
  };
  const hasOwnCultivationTypes = inheritableCultivation !== null && !cultivationTypesReset
    && storesOwnCultivation(formData, isEdit ? buildInheritedValueBaseline(crop) : initialDraft);

  const getFieldPinProps: GetLibraryFieldPinProps = (field) => {
    if (libraryPinnableFields.length === 0) {
      return null;
    }
    return buildLibraryFieldPinProps({
      field,
      formData,
      pinnableFields: libraryPinnableFields,
      inheritedFields: crop?.inherited_fields ?? [],
      pinnedLibraryValues: crop?.library_pinned_values ?? {},
      onPinnedFieldsChange: (pinned) => handleChange('library_pinned_fields', pinned),
      t,
      measurements,
    });
  };

  const handleFirstVarietyNameChange = useCallback((value: string) => {
    setFirstVarietyName(value);
    // Typing past a picked suggestion drops the library link; the name is
    // re-matched against the suggestion list only on an explicit selection.
    setFirstVarietyPublicCrop(null);
    setIsDirty(true);
    setUserInteracted(true);
  }, []);

  const handleManualPublicCropSearchChange = useCallback((value: string) => {
    setPublicCropSearchTerm(value);
  }, []);

  /**
   * Copies a public-library entry into the private draft using the very same
   * shape the "Import from library" button produces (`source_public_crop` /
   * `source_public_version` / `origin_type: 'imported'`). The markers only
   * drive the draft's display: the backend derives them from
   * `source_public_crop` when the crop is saved (#1252).
   *
   * `preserveVariety` keeps the variety the user already typed — species-level
   * ("general crop") entries carry an empty variety and must never clear it.
   * A value the entry does not have keeps the crop's own (`applyLibraryValues`).
   */
  const applyPublicCropDraft = useCallback((
    publicCrop: PublicCrop,
    { preserveVariety = false, preserveSpecificProperties = false }: { preserveVariety?: boolean; preserveSpecificProperties?: boolean } = {},
  ) => {
    setPublicCropSearchTerm(getPublicCropDraftName(publicCrop));
    setPickedLibraryEntry(publicCrop);
    const draft = buildLibraryValuesFromPublicCrop(publicCrop, unitSystem);
    if (preserveVariety) delete draft.variety;
    if (preserveSpecificProperties) delete draft.specific_properties;
    if (!tabTouchedByUserRef.current && isPlanningType(draft.planning_type)) {
      setActivePlanningTab(draft.planning_type);
    }
    setFormData((prev) => {
      const isLinkedVarietyDraft = isProjectForm && formKind === 'variety' && draft.crop_species != null;
      const { filled: updated } = applyLibraryFill(prev, draft, isLinkedVarietyDraft
        ? (restored, filled) => syncSpeciesInvariantFieldsForLinkedVariety(
          restored,
          filled,
          findGeneralCropForSpecies(filled.crop_species, cropsRef.current, crop?.id),
        )
        : undefined);
      if (isLinkedVarietyDraft) {
        setInvalidRotationBreakText(null);
      }
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      setServerFieldErrors({});
      setDuplicateErrorKey('');
      validateAndSet(updated);
      return updated;
    });
  }, [applyLibraryFill, crop?.id, formKind, isProjectForm, unitSystem, validateAndSet]);

  const finishLibraryLink = useCallback((entry: PublicCrop, values: Partial<Crop>) => {
    setPendingLibraryLink(entry);
    setLibraryLinkFilledCount(Object.keys(values).length);
    if (!tabTouchedByUserRef.current && isPlanningType(values.planning_type)) {
      setActivePlanningTab(values.planning_type);
    }
    setFormData((prev) => {
      rememberLibraryLink(prev, values, entry);
      const updated = { ...prev, ...values, crop_species: entry.crop_species ?? prev.crop_species ?? null, specific_property_profile: entry.specific_property_profile ?? '' };
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      setServerFieldErrors({});
      validateAndSet(updated);
      return updated;
    });
  }, [rememberLibraryLink, validateAndSet]);

  /**
   * Links the new Kultur to a library entry, the same for a list pick and the
   * "Mit Kulturbibliothek verknüpfen" button: empty fields take the library
   * values; values the user already entered that differ go to the shared
   * per-field sync choice first, so nothing is overwritten without a choice.
   * The link itself is created with the crop (`link_public_crop`).
   */
  const linkLibraryEntry = useCallback((entry: PublicCrop) => {
    const values = buildLibraryValuesForForm(entry, unitSystem, formData);
    const { fills, conflicts } = planLibraryLink(formData, values, measurements);
    if (conflicts.length > 0) {
      setLibraryLinkConflict({ entry, fills, changes: conflicts, choices: buildDefaultSyncChoices(conflicts) });
      return;
    }
    finishLibraryLink(entry, fills);
  }, [finishLibraryLink, formData, measurements, unitSystem]);

  const handleConfirmLibraryLinkConflict = useCallback(() => {
    if (!libraryLinkConflict) return;
    const { entry, fills, changes, choices } = libraryLinkConflict;
    setLibraryLinkConflict(null);
    finishLibraryLink(entry, { ...fills, ...pickLibraryChoices(changes, choices) });
  }, [finishLibraryLink, libraryLinkConflict]);

  // Removes only the pending link; whatever the form holds stays as it is.
  const clearLibraryLink = useCallback(() => {
    setPendingLibraryLink(null);
    setLibraryLinkFilledCount(0);
  }, []);

  // A Kultur being created links (`linkLibraryEntry`); every other form keeps
  // copying the entry's values into the draft.
  const applyLibraryEntry = useCallback((entry: PublicCrop) => {
    if (canLinkOnCreate) {
      linkLibraryEntry(entry);
      return;
    }
    applyPublicCropDraft(entry, { preserveVariety: true, preserveSpecificProperties: !entry.variety });
  }, [applyPublicCropDraft, canLinkOnCreate, linkLibraryEntry]);

  // The one place that links a crop draft to a library species and carries
  // over its general ("no variety") fields (crop_family, spacing, seed
  // rate, ...). Every entry point that can identify a species - picking or
  // applying a Name suggestion, picking or applying a Sorte suggestion -
  // must route through this, or the crop draft silently misses the
  // species' general data (see git history: two separate Sorte entry
  // points each needed their own fix before this got unified).
  //
  // `varietyPublicCrops` only holds rows for the *currently* matched
  // species (see the fetch effect above), so if it's not that species yet,
  // the actual application is deferred: link `crop_species` immediately,
  // queue `pendingSpeciesPrefillRef`, and let the effect below finish the
  // job once the fetch for this species lands. A species without a general
  // entry stays linked by `crop_species` alone rather than copying an
  // arbitrary variety's values.
  const applySpeciesGeneralPrefill = useCallback((cropSpeciesId: number, profile?: string) => {
    if (profile !== undefined) setFormData((prev) => prev.specific_property_profile === profile
      ? prev : { ...prev, specific_property_profile: profile });
    const alreadyApplied = canLinkOnCreate
      ? pendingLibraryLink?.crop_species === cropSpeciesId
      : formData.crop_species === cropSpeciesId;
    if (alreadyApplied) {
      return;
    }
    if (loadedVarietySpeciesId === cropSpeciesId) {
      const generalEntry = findGeneralLibraryEntry(varietyPublicCrops);
      if (generalEntry) {
        applyLibraryEntry(generalEntry);
        return;
      }
    }
    pendingSpeciesPrefillRef.current = cropSpeciesId;
    setFormData((prev) => {
      const isLinkedVarietyDraft = isProjectForm && formKind === 'variety';
      const updated = isLinkedVarietyDraft
        ? applyLibraryFill(prev, { crop_species: cropSpeciesId }, (restored, filled) => (
          syncSpeciesInvariantFieldsForLinkedVariety(
            restored,
            filled,
            findGeneralCropForSpecies(cropSpeciesId, cropsRef.current, crop?.id),
          )
        )).filled
        : { ...prev, crop_species: cropSpeciesId };
      if (isLinkedVarietyDraft) {
        setInvalidRotationBreakText(null);
      }
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      validateAndSet(updated);
      return updated;
    });
  }, [
    applyLibraryEntry,
    applyLibraryFill,
    canLinkOnCreate,
    crop?.id,
    formData.crop_species,
    formKind,
    isProjectForm,
    loadedVarietySpeciesId,
    pendingLibraryLink,
    validateAndSet,
    varietyPublicCrops,
  ]);

  const handleNameOptionSelect = useCallback((option: { cropSpeciesId: number | null; specific_property_profile?: string } | null) => {
    if (option?.cropSpeciesId == null) {
      pendingSpeciesPrefillRef.current = null;
      clearLibraryLink();
      setPickedLibraryEntry(null);
      setFormData((prev) => {
        // An own name takes back the link of a pick, never one the crop already had.
        const updated = {
          // A Kultur being created only drops its link; what the form holds stays.
          ...(canLinkOnCreate ? prev : takeBackUntypedPick(prev)),
          ...libraryLinkMarkers(openedFormData),
          crop_species: null,
          specific_property_profile: '',
        };
        setIsDirty(true);
        setUserInteracted(true);
        setSaveError('');
        validateAndSet(updated);
        return updated;
      });
      return;
    }
    applySpeciesGeneralPrefill(option.cropSpeciesId, option.specific_property_profile);
  }, [applySpeciesGeneralPrefill, canLinkOnCreate, clearLibraryLink, openedFormData, takeBackUntypedPick, validateAndSet]);

  // Explicit apply action for free text that matches a Name suggestion
  // exactly without having been picked from the dropdown — reuses the exact
  // same linking logic a dropdown pick triggers.
  const handleApplyNameSuggestion = useCallback(() => {
    if (matchedNameOption) {
      handleNameOptionSelect(matchedNameOption);
    }
  }, [handleNameOptionSelect, matchedNameOption]);

  // The species-level entry the typed Name matches, once its rows are loaded.
  // Without one there is nothing to link to, so no link is offered.
  const matchedGeneralEntry = matchedNameOption?.cropSpeciesId != null
    && loadedVarietySpeciesId === matchedNameOption.cropSpeciesId
    ? findGeneralLibraryEntry(varietyPublicCrops)
    : undefined;

  const handleLinkMatchedEntry = useCallback(() => {
    if (matchedGeneralEntry) {
      linkLibraryEntry(matchedGeneralEntry);
    }
  }, [linkLibraryEntry, matchedGeneralEntry]);

  useEffect(() => {
    const pendingSpeciesId = pendingSpeciesPrefillRef.current;
    if (pendingSpeciesId === null || pendingSpeciesId !== loadedVarietySpeciesId) {
      return;
    }
    pendingSpeciesPrefillRef.current = null;
    const generalEntry = findGeneralLibraryEntry(varietyPublicCrops);
    if (generalEntry) {
      queueMicrotask(() => applyLibraryEntry(generalEntry));
    }
  }, [applyLibraryEntry, loadedVarietySpeciesId, varietyPublicCrops]);

  // The library entry the typed first-variety text matches exactly. Exposed
  // separately from `firstVarietyPublicCrop` so free text that happens to
  // match a suggestion can offer an explicit "apply" action instead of
  // linking silently (see handleApplyFirstVarietySuggestion).
  const matchedFirstVarietyOption = useMemo(() => {
    const normalizedVariety = normalizeIdentityValue(firstVarietyName);
    return normalizedVariety
      ? varietyPublicCrops.find((item) => normalizeIdentityValue(item.variety) === normalizedVariety)
      : undefined;
  }, [firstVarietyName, varietyPublicCrops]);

  // The crop dialog's optional first variety is a separate crop created
  // after the crop, so picking a suggestion only records which library entry
  // it came from — the draft is built at save time. Only an explicit dropdown
  // pick (reason === 'selectOption') links the library entry; free text that
  // happens to match exactly is offered via handleApplyFirstVarietySuggestion
  // instead, so nothing is taken over silently. Either way, route the match
  // through applySpeciesGeneralPrefill so the parent crop draft also gets the
  // species' general fields, not just the variety row built at save time.
  const handleFirstVarietyCommit = useCallback((variety: string, reason?: AutocompleteChangeReason) => {
    setFirstVarietyName(variety);
    const matched = reason === 'selectOption' && variety.trim()
      ? varietyPublicCrops.find((item) => (
        normalizeIdentityValue(item.variety) === normalizeIdentityValue(variety)
      )) ?? null
      : null;
    setFirstVarietyPublicCrop(matched);
    if (matched?.crop_species != null) {
      applySpeciesGeneralPrefill(matched.crop_species, matched.specific_property_profile);
      setFormData((prev) => applyLibraryFill(prev, { specific_properties: matched.specific_properties }).filled);
    }
    setIsDirty(true);
    setUserInteracted(true);
  }, [applyLibraryFill, applySpeciesGeneralPrefill, varietyPublicCrops]);

  const handleApplyFirstVarietySuggestion = useCallback(() => {
    if (!matchedFirstVarietyOption) return;
    setFirstVarietyPublicCrop(matchedFirstVarietyOption);
    if (matchedFirstVarietyOption.crop_species != null) {
      applySpeciesGeneralPrefill(matchedFirstVarietyOption.crop_species, matchedFirstVarietyOption.specific_property_profile);
      setFormData((prev) => applyLibraryFill(prev, { specific_properties: matchedFirstVarietyOption.specific_properties }).filled);
    }
    setIsDirty(true);
    setUserInteracted(true);
  }, [applyLibraryFill, applySpeciesGeneralPrefill, matchedFirstVarietyOption]);

  // The library entry the typed variety text matches exactly. Same purpose as
  // matchedFirstVarietyOption above, for the "add variety to existing crop" form.
  const matchedVarietyOption = useMemo(() => {
    const normalizedVariety = normalizeIdentityValue(formData.variety);
    return normalizedVariety
      ? varietyPublicCrops.find((item) => normalizeIdentityValue(item.variety || '') === normalizedVariety)
      : undefined;
  }, [formData.variety, varietyPublicCrops]);

  // Only an explicit dropdown pick applies library values automatically; free
  // text that happens to match exactly is offered via
  // handleApplyVarietySuggestion instead (see matchedVarietyOption above).
  const handleVarietyCommit = useCallback((variety: string, reason?: AutocompleteChangeReason) => {
    const matchedCrop = reason === 'selectOption' && variety.trim()
      ? varietyPublicCrops.find((item) => normalizeIdentityValue(item.variety || '') === normalizeIdentityValue(variety))
      : undefined;
    if (matchedCrop) {
      applyPublicCropDraft(matchedCrop);
      return;
    }
    setFormData((prev) => {
      const updated = { ...prev, variety };
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      setDuplicateErrorKey('');
      validateAndSet(updated);
      return updated;
    });
  }, [applyPublicCropDraft, validateAndSet, varietyPublicCrops]);

  const handleApplyVarietySuggestion = useCallback(() => {
    if (matchedVarietyOption) {
      applyPublicCropDraft(matchedVarietyOption);
    }
  }, [applyPublicCropDraft, matchedVarietyOption]);

  // "Matched, but not linked yet" flags for the explicit apply hints below —
  // formData.crop_species/source_public_crop and firstVarietyPublicCrop
  // only get set via an actual dropdown pick, so a match without a link means
  // the current text was typed rather than chosen from the suggestion list.
  const showNameApplyHint = isProjectForm && !canLinkOnCreate && Boolean(matchedNameOption) && !formData.crop_species;
  // Typed text that matches a library entry without having been picked: the
  // link stays an explicit choice. A list pick links right away instead.
  const showNameLinkHint = canLinkOnCreate && Boolean(matchedGeneralEntry)
    && pendingLibraryLink?.id !== matchedGeneralEntry?.id;
  const nameLibraryHint = (() => {
    if (canLinkOnCreate && pendingLibraryLink) {
      return (
        <PublicCropLinkedHint
          hintText={t('form.publicCropLinkedHint', { name: getPublicCropDraftName(pendingLibraryLink) })}
          filledText={libraryLinkFilledCount > 0 ? t('form.publicCropLinkFilled', { count: libraryLinkFilledCount }) : ''}
          actionLabel={t('form.publicCropUnlinkAction')}
          onUnlink={clearLibraryLink}
        />
      );
    }
    if (showNameLinkHint && matchedGeneralEntry) {
      return (
        <PublicCropApplyHint
          hintText={t('form.publicCropLinkHint', { name: getPublicCropDraftName(matchedGeneralEntry) })}
          actionLabel={t('form.publicCropLinkAction')}
          onApply={handleLinkMatchedEntry}
        />
      );
    }
    if (showNameApplyHint && matchedNameOption) {
      return (
        <PublicCropApplyHint
          hintText={t('form.publicCropApplyHint', { name: matchedNameOption.name })}
          actionLabel={t('form.publicCropApplyAction')}
          onApply={handleApplyNameSuggestion}
        />
      );
    }
    return null;
  })();
  const showVarietyApplyHint = isProjectForm && showVarietyField && Boolean(matchedVarietyOption)
    && formData.source_public_crop !== matchedVarietyOption?.id;
  const showFirstVarietyApplyHint = isProjectForm && showFirstVarietyField && Boolean(matchedFirstVarietyOption)
    && firstVarietyPublicCrop?.id !== matchedFirstVarietyOption?.id;

  // Tab/Shift+Tab inside this dialog is MUI's `Dialog` focus trap's job; Tab
  // out of an open Select dropdown belongs to `TypeaheadSelect`. Do not add a
  // second trap here — see docs/keyboard-architecture.md.

  // Handle manual save (for Save button)
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingRef.current) return;
    if (
      isEdit
      && !hasExternalChanges
      && !companionRows.dirty
      && !hasInvalidRotationBreak
      // Own types equal to the crop's look unchanged after the reset.
      && !(cultivationTypesReset && storesOwnCultivation(openedFormData, buildInheritedValueBaseline(crop)))
      && !hasEffectiveCropFormChanges(
        {
          ...buildInitialFormData(crop, initialDraft, unitSystem),
          // Opening another saved offer in the supplier editor is no change by itself.
          ...(openedSupplierOffers ? { supplier_data: openedSupplierOffers.map((item) => item.loaded) } : {}),
        },
        formData,
        measurements,
      )
    ) {
      onCancel();
      return;
    }
    setHasSubmitted(true);
    const { isValid: formValid, errors: validationErrors } = validateAndSet(formData, 'submit');
    const companionsValid = showSupplierDataSection || companionRows.validate();
    if (showSupplierDataSection) {
      const entryIssues = getAllSupplierEntryIssues(formData.supplier_data ?? [], otherSupplierOffers);
      const affected = entryIssues.flatMap((issues, index) => (hasSupplierEntryIssue(issues, 'submit') ? [index] : []));
      if (affected.length > 0) {
        setSaveError(entryIssues.some((issues) => issues.missingSupplier)
          ? t('form.supplierDataMissingSupplier')
          : entryIssues.some((issues) => issues.duplicateSupplier)
            ? t('errors.supplierDataDuplicate')
            : entryIssues.some((issues) => issues.currencyRequired)
              ? t('form.offerCurrencyRequired')
              : t('messages.fixErrors'));
        supplierEntries.reveal(affected);
        setFocusInvalidRequest((count) => count + 1);
        return;
      }
    }
    if (!formValid || !companionsValid || hasInvalidRotationBreak || (!showSupplierDataSection && Boolean(duplicateErrorKey))) {
      const combinedErrors = { ...serverFieldErrors, ...validationErrors };
      const tabToOpen = findClosedTabWithError(
        combinedErrors,
        formData.timing_windows,
        activePlanningTab,
        hasInvalidRotationBreak || (!showSupplierDataSection && Boolean(duplicateErrorKey)),
      );
      if (tabToOpen) {
        setActivePlanningTab(tabToOpen);
      }
      setFocusInvalidRequest((count) => count + 1);
      return;
    }
    isSavingRef.current = true;
    setIsSaving(true);
    setServerFieldErrors({});
    try {
      if (isProjectForm && !showSupplierDataSection && isDuplicateChecking) {
        const currentSequence = duplicateCheckSequenceRef.current + 1;
        duplicateCheckSequenceRef.current = currentSequence;
        const abortController = new AbortController();
        try {
          const response = await cropAPI.duplicateCheck(
            {
              name: formData.name ?? '',
              variety: formData.variety ?? '',
              exclude_id: crop?.id,
            },
            abortController.signal,
          );
          if (duplicateCheckSequenceRef.current === currentSequence) {
            setIsDuplicateChecking(false);
          }
          const nextDuplicateError = formKind === 'crop' && !hasFirstVarietyName && response.data.name_exists
            ? 'form.cropNameConflict'
            : response.data.exists
              ? 'form.duplicateNameVariety'
              : '';
          if (nextDuplicateError) {
            setDuplicateErrorKey(nextDuplicateError);
            setFocusInvalidRequest((count) => count + 1);
            return;
          }
        } catch {
          if (duplicateCheckSequenceRef.current === currentSequence) {
            setIsDuplicateChecking(false);
          }
        }
      }
      // The form shows the variety's inherited crop values — prefilled from the
      // crop when adding one (see Crops.tsx `handleAddVariety`), resolved by
      // the backend when editing one — purely so the user can see what the
      // variety effectively is. Any field left matching that baseline is
      // stripped back to empty here so the variety keeps inheriting from the
      // crop (including future crop edits) instead of freezing a duplicate copy
      // of today's crop values.
      const linkedGeneralCrop = isSpeciesLinkedVariety
        ? findGeneralCropForSpecies(formData.crop_species, crops, crop?.id)
        : null;
      const inheritanceBaseline = withGeneralCropSpeciesInvariantBaseline(
        isEdit ? buildInheritedValueBaseline(crop) : initialDraft,
        linkedGeneralCrop,
      );
      const storedData = keepStoredMeasurements(
        await withStoredMeasurements(
          formData, buildInitialFormData(crop, initialDraft, unitSystem), pendingLibraryLink, measurements,
        ),
        inheritanceBaseline,
        measurements,
      );
      const strippedData = inheritanceBaseline
        ? stripValuesMatchingBaseline(
          storedData,
          inheritanceBaseline,
          (field) => emptyInheritableValue(field, inheritanceBaseline[field]),
        )
        : storedData;
      // Per kind, the same for timing windows: a kind still equal to the
      // inherited (or prefilled) windows stays inherited. Both tabs stay in
      // sync, so harvest windows edited in the single-cycle tab are always kept.
      const timingWindowBaseline = isEdit ? buildInheritedTimingWindows(crop) : initialDraft?.timing_windows ?? [];
      const windows = formData.timing_windows ?? [];
      const dataToSave: Partial<Crop> = {
        ...strippedData,
        // The effective types still name the Sorte's old ones; the payload
        // filters the seed rates by them.
        ...(cultivationTypesReset && inheritableCultivation ? {
          cultivation_types: [],
          cultivation_type: '' as const,
          effective_values: { ...strippedData.effective_values, ...inheritableCultivation },
        } : {}),
        ...(isProjectForm ? { timing_windows: stripTimingWindowsMatchingBaseline(windows, timingWindowBaseline) } : {}),
      };
      if (showSupplierDataSection) {
        await onSave({ ...crop, ...formData } as Crop, undefined);
        setSaveError('');
        setServerFieldErrors({});
        setIsDirty(false);
        setHasSubmitted(false);
        return;
      }
      await saveCrop(libraryPinnableFields.length > 0
        ? { ...dataToSave, library_pinned_fields: libraryPinnedFieldsForSave({
          ...formData,
          plant_health: formData.plant_health ?? (isProjectVariety ? selectedSpeciesCrop?.plant_health : null),
        }) }
        : dataToSave);
      setSaveError('');
      setServerFieldErrors({});
      setIsDirty(false);
      setHasSubmitted(false);
    } catch (error) {
      if (error instanceof DuplicateSupplierOfferError) {
        setServerFieldErrors({});
        setSaveError(t('errors.supplierDataDuplicate'));
        supplierEntries.reveal(error.indexes);
        setFocusInvalidRequest((count) => count + 1);
      } else {
        const libraryPinError = describeLibraryPinError(extractApiErrorCode(error), t);
        if (libraryPinError) {
          setServerFieldErrors({});
          setSaveError(libraryPinError);
        } else {
          const methodErrors = growingMethodServerErrors(error, t);
          let resolvedFields: Record<string, string> = {};
          // The form has no methods of its own, so what they refuse shows as the save error.
          const message = methodErrors.remaining === null
            ? methodErrors.fields[GROWING_METHODS_FIELD] ?? t('crops:growingMethods.errors.invalid')
            : extractApiErrorMessage(methodErrors.remaining, t, t('messages.updateError'), 'crop_save', (fields) => {
              resolvedFields = fields;
            });
          setServerFieldErrors(resolvedFields);
          setSaveError(message);
          if (Object.keys(resolvedFields).length > 0) {
            const tabToOpen = findClosedTabWithError(
              resolvedFields,
              formData.timing_windows,
              activePlanningTab,
              false,
            );
            if (tabToOpen) {
              setActivePlanningTab(tabToOpen);
            }
            setFocusInvalidRequest((count) => count + 1);
          }
        }
        if (showSupplierDataSection) {
          supplierEntries.reveal(supplierEntryIndexesForSaveError(error, formData.supplier_data ?? []));
        }
      }
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const supplierRows = formData.supplier_data ?? [];
  const mergedErrors = useMemo(
    () => ({ ...serverFieldErrors, ...errors }),
    [serverFieldErrors, errors],
  );
  const duplicateErrorField = duplicateErrorKey === 'form.cropNameConflict' ? 'name' : 'variety';
  const formErrors = duplicateErrorKey
    ? { ...mergedErrors, [duplicateErrorField]: mergedErrors[duplicateErrorField] || t(duplicateErrorKey) }
    : mergedErrors;
  const displayErrors = hasInvalidRotationBreak
    ? { ...formErrors, rotation_break_years: t('form.rotationBreakYearsError') }
    : formErrors;
  const isSaveDisabled = isSaving;
  const isSupplierCreateDialogOpen = supplierCreateTargetIndex !== null;

  const handleCreateSupplierClick = useCallback((supplierIndex: number): void => {
    setSupplierCreateTargetIndex(supplierIndex);
  }, []);

  const handleCloseSupplierCreateDialog = useCallback((): void => {
    const targetIndex = supplierCreateTargetIndex;
    setSupplierCreateTargetIndex(null);
    window.setTimeout(() => {
      const createButton = targetIndex === null ? null : createSupplierButtonRefs.current[targetIndex];
      if (createButton?.isConnected) {
        createButton.focus();
        return;
      }

      const supplierFields = Array.from(document.querySelectorAll<HTMLElement>('[role="combobox"]'));
      supplierFields[targetIndex ?? 0]?.focus();
    }, 0);
  }, [supplierCreateTargetIndex]);

  const requestClose = () => {
    if (isPhoneOfferEditor && isSavingRef.current) return false;
    if (hasUnsavedChanges) {
      setDiscardAction(() => onCancel);
      return false;
    }
    onCancel();
  };
  const cancelDiscard = () => setDiscardAction(null);
  const switchSupplierOffers = (rows: CropSupplierData[], opened: OpenedSupplierOffer[]) => {
    const others = [...(otherSupplierOffers ?? []), ...(openedSupplierOffers ?? []).map((item) => item.offer)]
      .filter((offer) => !opened.some((item) => item.offer.id === offer.id));
    onOpenedSupplierOffersChange?.(opened);
    setFormData((prev) => ({ ...prev, supplier_data: rows }));
    setIsDirty(hasSupplierRowChanges(opened.map((item) => item.loaded), rows));
    setUserInteracted(true);
    setSaveError('');
    setIsValid(!getAllSupplierEntryIssues(rows, others).some((issues) => (
      hasSupplierEntryIssue(issues, hasSubmitted ? 'submit' : 'live')
    )));
  };
  useOverlayHistory({
    open: isPhoneOfferEditor,
    historyKey: 'supplierOfferEditor',
    onClose: requestClose,
  });
  useOverlayHistory({
    open: isPhoneOfferEditor && showDiscardConfirm,
    historyKey: 'supplierOfferDiscard',
    onClose: cancelDiscard,
  });

  const mergeSupplierOption = useCallback((createdSupplier: Supplier): void => {
    supplierOptionsRef.current = [
      ...supplierOptionsRef.current.filter((supplier) => supplier.id !== createdSupplier.id),
      createdSupplier,
    ];
    setSupplierOptions(supplierOptionsRef.current);
  }, []);

  const handleSupplierCreated = useCallback(async (createdSupplier: Supplier): Promise<void> => {
    const createdSupplierId = createdSupplier.id;
    if (typeof createdSupplierId !== 'number') {
      setSaveError(t('form.supplierCreateSelectionError'));
      return;
    }

    mergeSupplierOption(createdSupplier);

    setFormData((prev) => {
      const rows = prev.supplier_data ?? [];
      if (supplierCreateTargetIndex === null || !rows[supplierCreateTargetIndex]) {
        setSaveError(t('form.supplierCreateSelectionError'));
        return prev;
      }

      const nextRows = rows.map((row, rowIndex) => (
        rowIndex === supplierCreateTargetIndex
          ? {
            ...row,
            supplier_id: createdSupplierId,
            supplier: createdSupplier,
            supplier_name: createdSupplier.name,
            supplier_name_input: undefined,
          }
          : row
      ));

      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      validateAndSet({ ...prev, supplier_data: nextRows });
      return {
        ...prev,
        supplier_data: nextRows,
      };
    });

    const refreshedSuppliers = await loadSuppliers();
    if (!refreshedSuppliers.some((supplier) => supplier.id === createdSupplierId)) {
      mergeSupplierOption(createdSupplier);
    }
  }, [loadSuppliers, mergeSupplierOption, supplierCreateTargetIndex, t, validateAndSet]);

  const getActiveSaveShortcutElement = useCallback((): HTMLElement | null => {
    const formElement = formRef.current;
    const dialogElement = formElement?.closest('[role="dialog"]') as HTMLElement | null;
    if (!formElement || !dialogElement || showDiscardConfirm || isSupplierCreateDialogOpen) {
      return null;
    }

    const openDialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .filter((element) => element.getAttribute('aria-hidden') !== 'true');
    const topDialog = openDialogs.at(-1);
    if (topDialog && topDialog !== dialogElement) {
      return null;
    }

    return formElement;
  }, [isSupplierCreateDialogOpen, showDiscardConfirm]);

  const submitActiveForm = useCallback((): void => {
    formRef.current?.requestSubmit();
  }, []);

  useActiveSaveShortcut({
    enabled: true,
    disabled: isSaveDisabled,
    getActiveElement: getActiveSaveShortcutElement,
    onSave: submitActiveForm,
  });

  // What every field section needs: values, errors, the variety highlight and library pins.
  const sectionProps = {
    formData,
    errors: mergedErrors,
    onChange: handleChange,
    t,
    getFieldHighlightSx,
    getFieldPinProps,
  };
  const isPerennial = (formData.planning_type || inheritedPlanningType) === 'perennial';
  const showPlanningTypeTabs = useMemo(
    () => shouldShowPlanningTypeTabs(formData, mergedErrors, isPerennial, inheritedLifecycle, inheritedStandingTime),
    [formData, inheritedLifecycle, inheritedStandingTime, isPerennial, mergedErrors],
  );
  const inheritedCanopy = isProjectVariety ? selectedSpeciesCrop?.estimated_canopy_diameter_m : undefined;
  const inheritedPlantHealth = isProjectVariety ? selectedSpeciesCrop?.plant_health : undefined;
  const seasonalWindowKinds = showPlanningTypeTabs ? SEASONAL_TIMING_WINDOW_KINDS : TIMING_WINDOW_KINDS;
  const cancelAction = (
    <Button type="button" variant="outlined" onClick={requestClose} disabled={isSaving}
      sx={isPhoneOfferEditor ? phoneOfferActionSx : undefined}>
      {t('form.cancel')}
    </Button>
  );
  const saveAction = (
    <Button type="submit" variant="contained" disabled={isSaveDisabled}
      sx={isPhoneOfferEditor ? phoneOfferActionSx : undefined}>
      {isSaving ? t('messages.saving') : isEdit ? t(isProjectForm ? 'form.save' : 'library.page.edit.updateLibrary') : t('form.create')}
    </Button>
  );

  return (
    <Dialog
      open
      onClose={(_event, reason) => {
        if (reason === 'backdropClick') return;
        if (isSupplierCreateDialogOpen && reason === 'escapeKeyDown') return;
        requestClose();
      }}
      aria-labelledby="crop-form-dialog-title"
      aria-describedby={subtitle ? 'crop-form-dialog-subtitle' : undefined}
      maxWidth="md"
      fullWidth
      fullScreen={fullScreen}
      slotProps={{ paper: { sx: cropFormPaperSx }, transition: { onEntered: () => {
        if (!demandFocus) return;
        const fields = formRef.current?.querySelectorAll<HTMLElement>('[data-demand-field]');
        const target = Array.from(fields ?? []).find(field => field.dataset.demandField === demandFocus)
          ?? Array.from(fields ?? []).find(field => field.dataset.demandField === 'cultivation_types');
        const focusTarget = () => target?.querySelector<HTMLElement>('[role="combobox"], input:not([type="hidden"])')?.focus();
        if (openCropFormSections([target])) requestAnimationFrame(focusTarget);
        else focusTarget();
      } } }}
    >
      {/* A column flexbox, so the content scrolls between the title and the
          fixed footer also when the dialog fills the screen on a phone. */}
      <Box component="form" noValidate ref={formRef} onSubmit={handleSubmit}
        sx={[cropFormLayoutSx, isPhoneOfferEditor && { minWidth: 0, maxWidth: '100%' }]}>
        <Box sx={{ display: 'contents' }}>
          <DialogTitle id="crop-form-dialog-title" sx={[
            Boolean(subtitle) && { pb: 0 },
            isPhoneOfferEditor && { px: 2, pt: 1.5, overflowWrap: 'anywhere', flexShrink: 0 },
          ]}>
            {title ?? (
              isProjectForm && formKind === 'variety'
                ? (isEdit ? t('form.editVarietyTitle') : t('form.createVarietyTitle'))
                : (isEdit ? t('form.editTitle') : t('form.createTitle'))
            )}
          </DialogTitle>
        </Box>
        {subtitle ? (
          <Typography id="crop-form-dialog-subtitle" variant="body2" color="text.secondary"
            sx={{ px: isPhoneOfferEditor ? 2 : 3, pb: 1.5, overflowWrap: 'anywhere' }}>
            {subtitle}
          </Typography>
        ) : null}
        <DialogContent
          ref={dialogContentRef}
          dividers
          sx={[{
            flex: '1 1 auto',
            minHeight: 0,
            overscrollBehavior: 'contain',
            '&:focus': {
              outline: 'none',
            },
          }, isPhoneOfferEditor && { px: 2, minWidth: 0 }]}
          tabIndex={-1}
        >
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 1 }}>
            {!showSupplierDataSection && <>
            <Typography variant="h6">{t('form.generalInfoSectionTitle')}</Typography>
            {!isProjectForm ? (
              <Box
                data-testid="public-crop-identity"
                sx={{
                  border: '1px solid',
                  borderColor: 'divider',
                  borderRadius: 1,
                  px: 1.5,
                  py: 0.75,
                  bgcolor: 'action.hover',
                }}
              >
                <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1 }}>
                  <Typography variant="body1" sx={{ fontWeight: 700, overflowWrap: 'anywhere' }}>
                    {cropIdentityLabel || t('noData')}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {t('form.publicCropIdentityLabel')}
                  </Typography>
                </Box>
                {publicSpecies ? (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5, mt: 0.5 }}>
                    <Typography variant="caption" color="text.secondary" data-testid="public-crop-eppo">
                      {getEppoTaxonUrl(publicSpecies.eppoCode) ? (
                        <span key="eppo">
                          {t('library.eppoCode')}
                          {': '}
                          <EppoCodeLink code={publicSpecies.eppoCode} variant="caption" />
                        </span>
                      ) : <span key="none">{t('library.speciesEditor.eppoNone')}</span>}
                    </Typography>
                    {publicSpecies.onEdit ? (
                      <Button size="small" variant="outlined" startIcon={<EditIcon />} onClick={publicSpecies.onEdit}>
                        {t('library.speciesEditor.title')}
                      </Button>
                    ) : null}
                  </Box>
                ) : null}
                {typeof importedCopiesCount === 'number' ? (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    {t('form.publicCropImportedCopiesCount', { count: importedCopiesCount })}
                  </Typography>
                ) : null}
              </Box>
            ) : null}
            {showVarietyValueLegend ? (
              <VarietyValueLegend
                sampleLabel={t('hierarchy.ownValueLegendSample')}
                description={t('hierarchy.ownValueLegendDescription')}
              />
            ) : null}
            <BasicInfoSection
              formData={formData}
              errors={displayErrors}
              onChange={handleChange}
              t={t}
              showIdentityFields={isProjectForm}
              showVarietyField={showVarietyField}
              varietyRequired={isProjectForm}
              varietyReadOnly={!isProjectForm && publicIdentityReadOnly}
              showFirstVarietyField={showFirstVarietyField}
              firstVarietyName={firstVarietyName}
              onFirstVarietyNameChange={handleFirstVarietyNameChange}
              firstVarietyOptions={isProjectForm ? varietyOptions : undefined}
              firstVarietyOptionsLoading={varietyOptionsLoading}
              onFirstVarietyCommit={isProjectForm ? handleFirstVarietyCommit : undefined}
              firstVarietyApplyHint={showFirstVarietyApplyHint && matchedFirstVarietyOption ? (
                <PublicCropApplyHint
                  hintText={t('form.publicCropApplyHint', { name: matchedFirstVarietyOption.variety || firstVarietyName })}
                  actionLabel={t('form.publicCropApplyAction')}
                  onApply={handleApplyFirstVarietySuggestion}
                />
              ) : null}
              firstVarietySourceHint={firstVarietyPublicCrop ? (
                <PublicCropSourceHint text={t('form.publicCropSourceHintVariety')} />
              ) : null}
              existingCropHint={existingPrivateCrop ? (
                <Alert
                  severity="info"
                  data-testid="crop-existing-crop-hint"
                  action={!hasFirstVarietyName ? (
                    <Button color="inherit" size="small" onClick={handleSwitchToAddVariety}>
                      {t('form.existingCropAddVarietyAction')}
                    </Button>
                  ) : undefined}
                >
                  {hasFirstVarietyName
                    ? t('form.existingCropFirstVarietyHint', {
                      variety: firstVarietyName.trim(),
                      name: getCropDisplayName(existingPrivateCrop),
                    })
                    : t('form.existingCropHint', { name: getCropDisplayName(existingPrivateCrop) })}
                </Alert>
              ) : null}
              nameOptions={isProjectForm ? nameOptions : undefined}
              nameOptionsLoading={nameOptionsLoading}
              onNameSearchChange={isProjectForm ? handleManualPublicCropSearchChange : undefined}
              onNameOptionSelect={isProjectForm ? handleNameOptionSelect : undefined}
              nameApplyHint={nameLibraryHint}
              varietyOptions={isProjectForm ? varietyOptions : undefined}
              varietyOptionsLoading={varietyOptionsLoading}
              onVarietyCommit={isProjectForm ? handleVarietyCommit : undefined}
              onVarietyFocus={isProjectForm ? handleVarietyFocus : undefined}
              varietyApplyHint={showVarietyApplyHint && matchedVarietyOption ? (
                <PublicCropApplyHint
                  hintText={t('form.publicCropApplyHint', { name: matchedVarietyOption.variety || formData.variety || '' })}
                  actionLabel={t('form.publicCropApplyAction')}
                  onApply={handleApplyVarietySuggestion}
                />
              ) : null}
              identityRowControl={showCopyValuesToCropCheckbox ? (
                <AppTooltip
                  title={copyValuesToCropDisabled ? t('form.copyValuesToCropDisabledTooltip') : ''}
                  placement="top-start"
                >
                  <Box
                    component="span"
                    sx={(theme) => ({
                      alignSelf: 'flex-start',
                      opacity: copyValuesToCropDisabled ? theme.palette.action.disabledOpacity : 1,
                    })}
                  >
                    <FormControlLabel
                      disabled={copyValuesToCropDisabled}
                      control={(
                        <Checkbox
                          checked={copyValuesToCrop}
                          disabled={copyValuesToCropDisabled}
                          onChange={(event) => {
                            setCopyValuesToCrop(event.target.checked);
                            setIsDirty(true);
                            setUserInteracted(true);
                          }}
                        />
                      )}
                      label={t('form.copyValuesToCrop')}
                    />
                  </Box>
                </AppTooltip>
              ) : null}
              identityHint={isProjectForm && pickedLibraryEntry && formData.source_public_crop && !hasFirstVarietyName ? (
                <PublicCropSourceHint
                  text={t(formKind === 'variety' ? 'form.publicCropSourceHintVariety' : 'form.publicCropSourceHint')}
                />
              ) : null}
            />
            {/* The same order for Kultur and Sorte: first the values the
                planning needs, then the optional sections, each closed until
                it holds values. */}
            <Divider aria-hidden />
            <TimingSection
              {...sectionProps}
              isPerennial={isPerennial}
              language={i18n?.resolvedLanguage ?? i18n?.language}
              planningTypeMode={planningTypeMode}
              inheritsCultivationTypes={inheritableCultivation !== null}
              onResetCultivationTypes={hasOwnCultivationTypes ? resetCultivationTypes : undefined}
              inheritedPlanningType={inheritedPlanningType}
              inheritedLifecycle={inheritedLifecycle}
              showPlanningTypeTabs={showPlanningTypeTabs}
              activePlanningTab={activePlanningTab}
              onActivePlanningTabChange={handlePlanningTabChange}
              harvestWindowsSection={isProjectForm && showPlanningTypeTabs ? (
                <TimingWindowsSection
                  windows={formData.timing_windows ?? []}
                  errors={mergedErrors}
                  onChange={(windows) => handleChange('timing_windows', windows)}
                  t={t}
                  kinds={HARVEST_TIMING_WINDOW_KINDS}
                  headings={{ harvest: t('timingWindows.harvestTabHeading') }}
                  showTitle={false}
                  getKindHighlightSx={getTimingWindowKindHighlightSx}
                />
              ) : null}
            />
            <SpacingSection {...sectionProps} />
            <YieldSection {...sectionProps} />
            <SeedingSection
              {...sectionProps}
              seedRateUnitConstraints={seedRateUnitConstraints}
              showSeedSafetyMargin={isProjectForm}
            />
            <CropFormSection
              title={t('form.moreDetailsSectionTitle')}
              hasContent={hasMoreDetailValues(formData, inheritedCanopy)}
            >
              <Box sx={formGridSx}>
                <CropNamingFields
                  {...sectionProps}
                  errors={displayErrors}
                  showVarietyField={showVarietyField}
                  varietyRequired={isProjectForm}
                  tagOptions={tagOptions}
                  botanicalNameFallbackHint={botanicalNameFallbackHint}
                />
                <LifeCycleFields {...sectionProps} />
                <SpacingDetailFields
                  {...sectionProps}
                  showEstimatedCanopy={isProjectForm}
                  inheritedCanopy={inheritedCanopy}
                />
                <YieldDetailFields {...sectionProps} showDefaultHarvestUnit={isProjectForm} />
              </Box>
            </CropFormSection>
            {hasSpecificPropertiesSection(formData.specific_property_profile, formData.specific_properties) ? (
              <CropFormSection
                title={t('specificProperties.title')}
                hasContent={hasDetailValue(formData.specific_properties)}
                action={getFieldPinProps('specific_properties')?.button}
              >
                <SpecificPropertiesSection
                  profile={formData.specific_property_profile} values={formData.specific_properties}
                  onChange={(values) => handleChange('specific_properties', values)}
                  t={t} errors={displayErrors} getFieldPinProps={getFieldPinProps}
                />
              </CropFormSection>
            ) : null}
            <CropRotationSection
              {...sectionProps}
              errors={displayErrors}
              invalidRotationBreakText={hasInvalidRotationBreak ? invalidRotationBreakText : undefined}
              onRotationBreakChange={handleRotationBreakChange}
              speciesInvariantFieldsReadOnly={isSpeciesLinkedVariety}
            />
            {isProjectForm ? (
              <CropFormSection
                title={t('timingWindows.sectionTitle')}
                hasContent={hasTimingWindows(formData.timing_windows, seasonalWindowKinds)}
              >
                <TimingWindowsSection
                  windows={formData.timing_windows ?? []}
                  errors={mergedErrors}
                  onChange={(windows) => handleChange('timing_windows', windows)}
                  t={t}
                  kinds={seasonalWindowKinds}
                  showTitle={false}
                  getKindHighlightSx={getTimingWindowKindHighlightSx}
                />
              </CropFormSection>
            ) : null}
            <CropFormSection title={t('germination.title')} hasContent={hasGerminationValues(formData)}>
              <GerminationSection {...sectionProps} />
            </CropFormSection>
            <CropFormSection
              title={t('siteHealth.title')}
              hasContent={hasSiteHealthValues(formData, inheritedLight, inheritedPlantHealth)}
            >
              <SiteHealthSection {...sectionProps}
                inheritedLight={inheritedLight}
                plantHealthField={<PlantHealthField contextualHelp
                showHelp={!isProjectForm}
                value={formData.plant_health ?? null}
                localOptions={isProjectForm ? healthLocalOptions : []}
                allowLocal={isProjectForm}
                onChange={value => handleChange('plant_health', value)}
                canInherit={isProjectVariety && Boolean(selectedSpeciesCrop)}
                inheritedValue={inheritedPlantHealth}
                sx={mergeVarietyFieldSx({}, getFieldHighlightSx('plant_health'), getFieldPinProps('plant_health')?.fieldSx)}
                pinButton={getFieldPinProps('plant_health')?.button}
                error={mergedErrors.plant_health}
              />} />
            </CropFormSection>
            {isProjectForm && crop ? (
              <CropCompanionsSection inForm crop={crop} crops={(crops ?? []) as Crop[]}
                onEdit={isSaving ? undefined : onEditCompanions} />
            ) : null}
            {!isProjectForm && companionRows.mode !== 'hidden' ? (
              <CropFormSection
                title={t('companions.title')}
                hasContent={companionRows.failed || companionRows.rows.length > 0}
              >
                <CompanionsSection state={companionRows} disabled={isSaving} hideTitle />
              </CropFormSection>
            ) : null}
            {isProjectForm ? (
              <CropFormSection
                title={t('form.displayColor')}
                hasContent={formKind === 'variety' && hasOwnVarietyColor(formData)}
              >
                <ColorSection
                  formData={formData}
                  errors={mergedErrors}
                  onChange={handleChange}
                  t={t}
                  defaultColor={DEFAULT_DISPLAY_COLOR}
                  isVariety={formKind === 'variety'}
                  parentColor={isProjectVariety && selectedSpeciesCrop
                    ? getCropDisplayColor(selectedSpeciesCrop) : undefined}
                />
              </CropFormSection>
            ) : null}
            {isProjectForm ? (
              <CropFormSection
                title={t('form.notes')}
                hasContent={hasDetailValue(formData.notes)}
                action={getFieldPinProps('notes')?.button}
              >
                <NotesSection formData={formData} onChange={handleChange} t={t} errors={mergedErrors} getFieldPinProps={getFieldPinProps} />
              </CropFormSection>
            ) : null}
            {extraSections}
            </>}
            {showSupplierDataSection ? (
              <SupplierOffersSection
                rows={supplierRows}
                otherSupplierOffers={otherSupplierOffers}
                openedOffers={openedSupplierOffers}
                onOffersSwitch={switchSupplierOffers}
                onConfirmDiscard={(discard) => setDiscardAction(() => discard)}
                onRowsChange={(rows) => handleChange('supplier_data', rows)}
                entries={supplierEntries}
                supplierOptions={supplierOptions}
                suppliersLoading={!suppliersLoaded}
                defaultOfferCurrency={defaultOfferCurrency}
                showIssues={hasSubmitted}
                onCreateSupplier={handleCreateSupplierClick}
                registerCreateSupplierButton={(index, element) => {
                  createSupplierButtonRefs.current[index] = element;
                }}
              />
            ) : null}
          </Box>
        </DialogContent>
        <DialogActions disableSpacing={isPhoneOfferEditor} sx={[
          { display: 'flex', gap: 2, justifyContent: 'flex-end', alignItems: 'center', mt: 1, flexWrap: 'wrap' },
          isPhoneOfferEditor && {
            flexShrink: 0, minWidth: 0, mt: 0, gap: 1, px: 1.5,
            pb: `max(${theme.spacing(1)}, env(safe-area-inset-bottom))`,
          },
        ]}>
          {saveErrorOverride || saveError ? (
            <SaveErrorAlert sx={{ width: '100%', ...(isPhoneOfferEditor && { overflowWrap: 'anywhere' }) }}>
              {saveErrorOverride || saveError}
            </SaveErrorAlert>
          ) : null}
          {hasUnsavedChanges && (
            <Typography variant="body2" color="text.secondary" sx={[
              { flex: 1 },
              isPhoneOfferEditor && { flex: '1 1 8rem', minWidth: 0, overflowWrap: 'anywhere' },
            ]}>
              {isValid && !duplicateErrorKey && !hasInvalidRotationBreak
                ? t('messages.unsavedChanges')
                : t('messages.fixErrors')}
            </Typography>
          )}
          {isPhoneOfferEditor ? (
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 1, flexWrap: 'wrap', maxWidth: '100%' }}>
              {cancelAction}
              {saveAction}
            </Box>
          ) : <>{cancelAction}{saveAction}</>}
        </DialogActions>
      </Box>
      <Dialog
        open={libraryLinkConflict !== null}
        onClose={() => setLibraryLinkConflict(null)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>{t('form.publicCropLinkAction')}</DialogTitle>
        <DialogContent dividers>
          {libraryLinkConflict ? (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <Typography variant="body2">
                {t('form.publicCropLinkConflictIntro', { name: getPublicCropDraftName(libraryLinkConflict.entry) })}
              </Typography>
              <PublicCropSyncPanel
                changes={libraryLinkConflict.changes}
                choices={libraryLinkConflict.choices}
                onChoicesChange={(choices) => setLibraryLinkConflict((prev) => (prev ? { ...prev, choices } : prev))}
                requiresModeration={false}
                keepMineLocally
                cropValues={{ ...formData, cultivation_types: cropGrowthDurationTypes(formData) }}
              />
            </Box>
          ) : null}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, flexWrap: 'wrap', gap: 1 }}>
          <Button onClick={() => setLibraryLinkConflict(null)}>{t('form.cancel')}</Button>
          <Button variant="contained" onClick={handleConfirmLibraryLinkConflict}>
            {t('form.publicCropLinkConfirm')}
          </Button>
        </DialogActions>
      </Dialog>
      <ConfirmationDialog
        open={showDiscardConfirm}
        title={t('form.discardChangesTitle')}
        message={t('form.discardChangesMessage')}
        cancelLabel={t('form.discardCancel')}
        confirmLabel={t('form.discardConfirm')}
        onCancel={cancelDiscard}
        onConfirm={() => {
          setDiscardAction(null);
          discardAction?.();
        }}
        actionsSx={isPhoneOfferEditor ? { flexWrap: 'wrap', gap: 1, '& > :not(:first-of-type)': { ml: 0 } } : undefined}
        cancelButtonProps={{ autoFocus: true, sx: isPhoneOfferEditor ? phoneOfferActionSx : undefined }}
        confirmButtonProps={{ variant: 'contained', color: 'error', sx: isPhoneOfferEditor ? phoneOfferActionSx : undefined }}
      />
      {showSupplierDataSection ? (
        <SupplierFormDialog
          open={isSupplierCreateDialogOpen}
          title={t('form.createSuppliers')}
          submitLabel={t('form.createSuppliers')}
          trackHistory={isPhoneOfferEditor}
          onClose={handleCloseSupplierCreateDialog}
          onSaved={handleSupplierCreated}
        />
      ) : null}
    </Dialog>
  );
}
