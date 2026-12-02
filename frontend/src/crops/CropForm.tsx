import { buildInitialFormData, buildDraftFromPublicCrop, getPublicCropDraftName, emptyInheritableValue } from './cropFormDraft';
import { SpecificPropertiesSection } from './sections/SpecificPropertiesSection';
/**
 * Crop Form component for creating and editing crops.
 * 
 * Provides a comprehensive form with validation for all crop fields.
 * All fields are visible without collapsible sections.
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
import { SiteHealthSection } from './sections/SiteHealthSection';
import { PlantHealthField } from './sections/PlantHealthField';
import { collectLocalPlantHealth, mergeOfficialPlantHealth } from './plantHealth';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from '../i18n';
import { isAxiosError } from 'axios';
import type {
  Crop,
  PublicCrop,
  PublicCropCompanion,
  SeedRateUnitConstraints,
  Supplier,
  TimingWindowKind,
} from '../api/types';
import { extractApiErrorCode, extractApiErrorMessage } from '../api/errors';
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
  TextField,
  FormControl,
  InputLabel,
  MenuItem,
  IconButton,
  Checkbox,
  FormControlLabel,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import type { AutocompleteChangeReason } from '@mui/material/Autocomplete';
import DeleteIcon from '@mui/icons-material/Delete';
import { cropAPI, supplierAPI } from '../api/api';
import { useActiveSaveShortcut } from '../hooks/useActiveSaveShortcut';
import { useDialogKeyboardScroll } from '../hooks/useDialogKeyboardScroll';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { AppTooltip } from '../components/AppTooltip';
import { hasEffectiveCropFormChanges } from './cropFormChangeDetection';
import { isValidRotationBreakYears, validateCrop } from './validation';
import { buildCropIdentityKey, normalizeCropIdentityValue } from './cropIdentity';
import { TypeaheadSelect as Select } from '../components/inputs/TypeaheadSelect';
import { LocalizedDecimalField } from '../components/inputs/LocalizedDecimalField';
import { CurrencyField } from '../components/inputs/CurrencyField';
import { SeedExemptionStatusField } from './SeedExemptionStatusField';
import { BasicInfoSection } from './sections/BasicInfoSection';
import { TimingSection } from './sections/TimingSection';
import { YieldSection } from './sections/YieldSection';
import { SpacingSection } from './sections/SpacingSection';
import { SeedingSection } from './sections/SeedingSection';
import { ColorSection } from './sections/ColorSection';
import { getCropDisplayColor } from './displayColor';
import { NotesSection } from './sections/NotesSection';
import { CompanionsSection } from './sections/CompanionsSection';
import { CropCompanionsSection } from './CropCompanionsSection';
import { TimingWindowsSection } from './sections/TimingWindowsSection';
import { collectProjectTags } from './cropTags';
import { useCompanionFormRows } from './useCompanionFormRows';
import type { CompanionFormRow } from './companions';
import { hasSupplierDataRowMissingSupplier, hasSupplierInformation } from './supplierDataRows';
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
  getVarietyOwnTimingWindowSource,
  getVarietyOwnValueSource,
  stripTimingWindowsMatchingBaseline,
  stripValuesMatchingBaseline,
} from './varietyValueSource';
import { mergeVarietyFieldSx, varietySpecificFieldHighlightSx, type GetVarietyFieldHighlightSx } from './varietyValueAccent';
import { VarietyValueLegend } from './VarietyValueLegend';
import { describeLibraryPinError, libraryPinnedFieldsForSave } from './libraryFieldPin';
import { getCropDisplayName } from './cropDisplay';
import { buildLibraryFieldPinProps, type GetLibraryFieldPinProps } from './libraryFieldPinProps';
import { PublicCropSyncPanel } from './PublicCropSyncPanel';
import { buildDefaultSyncChoices, type PublicCropSyncChoices } from './publicCropSync';
import { pickLibraryChoices, pickLibraryLinkValues, planLibraryLink } from './libraryLink';
import type { PublicCropSyncFieldChange } from '../api/types';
import {
  mediumStackedFieldSx,
  wideSingleColumnFieldSx,
} from '../components/forms/formLayout';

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
  variant?: 'project' | 'publicLibrary';
  /** The dedicated supplier editor reuses these controls without general crop fields. */
  section?: 'crop' | 'supplierData';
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

// Vertical rhythm of the supplier data section (MUI spacing unit = 8px -> 14px).
const SUPPLIER_SECTION_GAP = 1.75;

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
  variant = 'project',
  section = 'crop',
  demandFocus,
  defaultOfferCurrency,
  extraSections,
  libraryCompanions,
  hasExternalChanges = false,
  formKind = 'variety',
  initialDraft,
  importedCopiesCount,
  publicIdentityReadOnly = false,
  saveErrorOverride,
}: CropFormProps) {
  const { t, i18n } = useTranslation(['crops', 'fields']);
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
  // Whether a library entry was picked in this dialog (not merely a crop that
  // is already linked): only then is the source hint news to the user.
  const [libraryEntryPickedInDialog, setLibraryEntryPickedInDialog] = useState(false);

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
      ? { ...buildDraftFromPublicCrop(firstVarietyPublicCrop), specific_properties: { ...(draft.specific_properties ?? {}) } }
      : undefined;
    const firstVariety: FirstVarietyDraft | undefined = showFirstVarietyField && trimmedFirstVarietyName
      ? {
        name: trimmedFirstVarietyName,
        draft: firstVarietyDraft,
        ...(copyValuesToCrop ? { copyValuesToCrop: true } : {}),
        ...(canLinkOnCreate && pendingLibraryLink
          ? { libraryLinkValues: pickLibraryLinkValues(buildDraftFromPublicCrop(pendingLibraryLink)) }
          : {}),
      }
      : undefined;
    if (companionRows.dirty) {
      await onSave(dataToSave, firstVariety, companionRows.rows);
    } else {
      await onSave(dataToSave, firstVariety);
    }
    return dataToSave;
  };

  // Local form state (no autosave)
  const [formData, setFormData] = useState<Partial<Crop>>(buildInitialFormData(crop, initialDraft));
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
    // findSpeciesCrop only reads these fields off formData (via
    // getCropSpeciesKey's crop_species -> crop_display_name -> name
    // fallback); keying on the whole object means it re-scans `crops` on
    // every keystroke in any unrelated field (yield, notes, ...), not just
    // when the species identity actually changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [crops, formData.variety, formData.crop_species, formData.crop_display_name, formData.name],
  );
  const showVarietyValueLegend = Boolean(formData.variety && selectedSpeciesCrop);
  // A Sorte linked to a crop species takes crop family, nutrient demand and
  // rotation break from its general Kultur — those fields describe the species,
  // so the form shows them read-only here and they are edited on the Kultur.
  const isSpeciesLinkedVariety = isProjectForm
    && formKind === 'variety'
    && Boolean(formData.crop_species);
  const inheritedLight = !isProjectForm || isSpeciesLinkedVariety
    ? selectedSpeciesCrop?.light_requirement ?? (
      crop?.inherited_fields?.includes('light_requirement') ? crop.effective_values?.light_requirement : undefined
    )
    : undefined;
  const lifecycleParent = !isProjectForm || isSpeciesLinkedVariety ? selectedSpeciesCrop : null;
  const inheritedLifeCycle = lifecycleParent?.life_cycle;
  const inheritedStandingTime = lifecycleParent?.standing_time_years;
  const getFieldHighlightSx: GetVarietyFieldHighlightSx = useCallback((fields) => {
    if (!selectedSpeciesCrop) {
      return undefined;
    }
    const fieldList = Array.isArray(fields) ? fields : [fields];
    const active = fieldList.some((field) => getVarietyOwnValueSource(formData, selectedSpeciesCrop, field) === 'ownValue');
    return active ? varietySpecificFieldHighlightSx : undefined;
  }, [selectedSpeciesCrop, formData]);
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
  const [invalidRotationBreakText, setInvalidRotationBreakText] = useState<string | null>(null);
  const [duplicateErrorKey, setDuplicateErrorKey] = useState<string>('');
  const [isDuplicateChecking, setIsDuplicateChecking] = useState(false);
  const [publicCropSearchTerm, setPublicCropSearchTerm] = useState('');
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
  });
  const [isSaving, setIsSaving] = useState(false);
  const [supplierOptions, setSupplierOptions] = useState<Supplier[]>([]);
  const [seedRateUnitConstraints, setSeedRateUnitConstraints] = useState<SeedRateUnitConstraints | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [isValid, setIsValid] = useState(true);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const [supplierCreateTargetIndex, setSupplierCreateTargetIndex] = useState<number | null>(null);
  const isSavingRef = useRef(false);
  const [userInteracted, setUserInteracted] = useState(false);
  const createSupplierButtonRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const dialogContentRef = useDialogKeyboardScroll(true);
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const formRef = useRef<HTMLFormElement | null>(null);
  const supplierOptionsRef = useRef<Supplier[]>([]);
  const duplicateCheckSequenceRef = useRef(0);
  // Crop species whose general ("no variety") library entry should be applied
  // as soon as that species' entries finish loading. Set when the user picks a
  // Name suggestion; the species entries are fetched by the variety-options
  // effect anyway, so this avoids a second request for the same rows.
  const pendingSpeciesPrefillRef = useRef<number | null>(null);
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
    }
  }, []);

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    setFormData(buildInitialFormData(crop, initialDraft));
    setFirstVarietyName('');
    setFirstVarietyPublicCrop(null);
    pendingSpeciesPrefillRef.current = null;
    setErrors({});
    setInvalidRotationBreakText(null);
    setDuplicateErrorKey('');
    setIsDuplicateChecking(false);
    setPublicCropSearchTerm('');
    setIsDirty(false);
    setIsValid(true);
    setHasSubmitted(false);
    setSaveError('');
    setSupplierCreateTargetIndex(null);
    isSavingRef.current = false;
    setUserInteracted(false);
  }, [crop, initialDraft]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!showSupplierDataSection) {
      supplierOptionsRef.current = [];
      queueMicrotask(() => setSupplierOptions([]));
      return undefined;
    }

    queueMicrotask(() => {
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
      setErrors({});
      setIsValid(true);
      return true;
    }
    const lifeCycle = draft.life_cycle || inheritedLifeCycle;
    const result = validateCrop({ ...draft, life_cycle: lifeCycle }, t, mode, requireVariety, seedRateUnitConstraints);
    const canopy = draft.estimated_canopy_diameter_m;
    if (canopy != null && !(Number(canopy) >= 0.01 && Number(canopy) <= 99999.99)) {
      result.errors.estimated_canopy_diameter_m = t('fields:individualPlants.canopyInvalid');
      result.isValid = false;
    }
    const standingTime = draft.standing_time_years ?? inheritedStandingTime;
    const previousCycle = crop?.effective_values?.life_cycle ?? crop?.life_cycle;
    const previousStandingTime = crop?.effective_values?.standing_time_years ?? crop?.standing_time_years;
    const lifecycleChanged = !crop || lifeCycle !== previousCycle || standingTime !== previousStandingTime;
    if (lifeCycle === 'perennial' && (
      standingTime != null ? !Number.isInteger(standingTime) || standingTime < 1
        : mode === 'submit' && lifecycleChanged
    )) {
      result.errors.standing_time_years = t('siteHealth.standingTimeRequired');
      result.isValid = false;
    }
    setErrors(result.errors);
    setIsValid(result.isValid);
    return result.isValid;
  }, [crop, hasSubmitted, inheritedLifeCycle, inheritedStandingTime, requireVariety, seedRateUnitConstraints, showSupplierDataSection, t]);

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
    setFormData((prev) => {
      const updated = { ...prev, [name]: value };
      if (name === 'life_cycle' && (updated.life_cycle || inheritedLifeCycle) !== 'perennial') {
        // Hidden perennial fields retain their saved values when the life cycle changes.
        updated.annual_harvest_window = crop?.annual_harvest_window ?? '';
        updated.first_harvest_delay_years = crop?.first_harvest_delay_years ?? null;
      }
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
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
   * `source_public_version` / `origin_type: 'imported'`), so the backend's
   * existing re-import/update model applies to these crops unchanged.
   *
   * `preserveVariety` keeps the variety the user already typed — species-level
   * ("general crop") entries carry an empty variety and must never clear it.
   */
  const applyPublicCropDraft = useCallback((
    publicCrop: PublicCrop,
    { preserveVariety = false, preserveSpecificProperties = false }: { preserveVariety?: boolean; preserveSpecificProperties?: boolean } = {},
  ) => {
    setPublicCropSearchTerm(getPublicCropDraftName(publicCrop));
    setLibraryEntryPickedInDialog(true);
    setFormData((prev) => {
      const draft = buildDraftFromPublicCrop(publicCrop);
      const updated = {
        ...prev,
        ...draft,
        plant_health: mergeOfficialPlantHealth(prev.plant_health, draft.plant_health),
        ...(preserveVariety ? { variety: prev.variety } : {}),
        ...(preserveSpecificProperties ? { specific_properties: prev.specific_properties } : {}),
      };
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      setDuplicateErrorKey('');
      validateAndSet(updated);
      return updated;
    });
  }, [validateAndSet]);

  const handlePublicCropSelect = useCallback((publicCrop: PublicCrop | null) => {
    if (!publicCrop) {
      setLibraryEntryPickedInDialog(false);
      setFormData((prev) => {
        const updated = {
          ...prev,
          crop_species: null,
          specific_property_profile: '',
          source_public_crop: null,
          source_public_version: null,
          origin_type: 'manual' as const,
          is_modified_from_source: false,
        };
        setIsDirty(true);
        setUserInteracted(true);
        setSaveError('');
        validateAndSet(updated);
        return updated;
      });
      return;
    }

    applyPublicCropDraft(publicCrop);
  }, [applyPublicCropDraft, validateAndSet]);

  const finishLibraryLink = useCallback((entry: PublicCrop, values: Partial<Crop>) => {
    setPendingLibraryLink(entry);
    setLibraryLinkFilledCount(Object.keys(values).length);
    setFormData((prev) => {
      const updated = { ...prev, ...values, crop_species: entry.crop_species ?? prev.crop_species ?? null, specific_property_profile: entry.specific_property_profile ?? '' };
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      validateAndSet(updated);
      return updated;
    });
  }, [validateAndSet]);

  /**
   * Links the new Kultur to a library entry, the same for a list pick and the
   * "Mit Kulturbibliothek verknüpfen" button: empty fields take the library
   * values; values the user already entered that differ go to the shared
   * per-field sync choice first, so nothing is overwritten without a choice.
   * The link itself is created with the crop (`link_public_crop`).
   */
  const linkLibraryEntry = useCallback((entry: PublicCrop) => {
    const { fills, conflicts } = planLibraryLink(formData, buildDraftFromPublicCrop(entry));
    if (conflicts.length > 0) {
      setLibraryLinkConflict({ entry, fills, changes: conflicts, choices: buildDefaultSyncChoices(conflicts) });
      return;
    }
    finishLibraryLink(entry, fills);
  }, [finishLibraryLink, formData]);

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
      const updated = { ...prev, crop_species: cropSpeciesId };
      setIsDirty(true);
      setUserInteracted(true);
      setSaveError('');
      validateAndSet(updated);
      return updated;
    });
  }, [
    applyLibraryEntry,
    canLinkOnCreate,
    formData.crop_species,
    loadedVarietySpeciesId,
    pendingLibraryLink,
    validateAndSet,
    varietyPublicCrops,
  ]);

  const handleNameOptionSelect = useCallback((option: { cropSpeciesId: number | null; specific_property_profile?: string } | null) => {
    if (option?.cropSpeciesId == null) {
      pendingSpeciesPrefillRef.current = null;
      clearLibraryLink();
      setFormData((prev) => {
        const updated = { ...prev, crop_species: null, specific_property_profile: '' };
        setIsDirty(true);
        setUserInteracted(true);
        setSaveError('');
        validateAndSet(updated);
        return updated;
      });
      return;
    }
    applySpeciesGeneralPrefill(option.cropSpeciesId, option.specific_property_profile);
  }, [applySpeciesGeneralPrefill, clearLibraryLink, validateAndSet]);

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
      setFormData((prev) => ({ ...prev, specific_properties: { ...(matched.specific_properties ?? {}) } }));
    }
    setIsDirty(true);
    setUserInteracted(true);
  }, [applySpeciesGeneralPrefill, varietyPublicCrops]);

  const handleApplyFirstVarietySuggestion = useCallback(() => {
    if (!matchedFirstVarietyOption) return;
    setFirstVarietyPublicCrop(matchedFirstVarietyOption);
    if (matchedFirstVarietyOption.crop_species != null) {
      applySpeciesGeneralPrefill(matchedFirstVarietyOption.crop_species, matchedFirstVarietyOption.specific_property_profile);
      setFormData((prev) => ({ ...prev, specific_properties: { ...(matchedFirstVarietyOption.specific_properties ?? {}) } }));
    }
    setIsDirty(true);
    setUserInteracted(true);
  }, [applySpeciesGeneralPrefill, matchedFirstVarietyOption]);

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
      handlePublicCropSelect(matchedCrop);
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
  }, [handlePublicCropSelect, validateAndSet, varietyPublicCrops]);

  const handleApplyVarietySuggestion = useCallback(() => {
    if (matchedVarietyOption) {
      handlePublicCropSelect(matchedVarietyOption);
    }
  }, [handlePublicCropSelect, matchedVarietyOption]);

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
    if (isSavingRef.current || hasInvalidRotationBreak) return;
    if (
      isEdit
      && !hasExternalChanges
      && !companionRows.dirty
      && !hasEffectiveCropFormChanges(buildInitialFormData(crop, initialDraft), formData)
    ) {
      onCancel();
      return;
    }
    setHasSubmitted(true);
    const companionsValid = showSupplierDataSection || companionRows.validate();
    if (!validateAndSet(formData, 'submit') || !companionsValid) return;
    if (showSupplierDataSection && hasSupplierDataRowMissingSupplier(formData.supplier_data)) {
      setSaveError(t('form.supplierDataMissingSupplier'));
      return;
    }
    if (showSupplierDataSection && formData.supplier_data?.some(
      (row) => !row.package_currency && row.packaging_sizes?.some((pkg) => pkg.price != null),
    )) {
      setSaveError(t('form.offerCurrencyRequired'));
      return;
    }
    if (!showSupplierDataSection && (duplicateErrorKey || isDuplicateChecking)) return;
    isSavingRef.current = true;
    setIsSaving(true);
    try {
      // The form shows the variety's inherited crop values — prefilled from the
      // crop when adding one (see Crops.tsx `handleAddVariety`), resolved by
      // the backend when editing one — purely so the user can see what the
      // variety effectively is. Any field left matching that baseline is
      // stripped back to empty here so the variety keeps inheriting from the
      // crop (including future crop edits) instead of freezing a duplicate copy
      // of today's crop values.
      const inheritanceBaseline = isEdit ? buildInheritedValueBaseline(crop) : initialDraft;
      const strippedData = inheritanceBaseline
        ? stripValuesMatchingBaseline(
          formData,
          inheritanceBaseline,
          (field) => emptyInheritableValue(field, inheritanceBaseline[field]),
        )
        : formData;
      // Per kind, the same for timing windows: a kind still equal to the
      // inherited (or prefilled) windows stays inherited.
      const timingWindowBaseline = isEdit ? buildInheritedTimingWindows(crop) : initialDraft?.timing_windows ?? [];
      const windows = formData.timing_windows ?? [];
      // When the annual editor is hidden, keep the already stored references
      // so a later life-cycle change can bring them back.
      const windowsToSave = isPerennial
        ? [...windows.filter(window => window.kind !== 'harvest'),
          ...(crop?.timing_windows ?? []).filter(window => window.kind === 'harvest')]
        : windows;
      const dataToSave = isProjectForm
        ? {
          ...strippedData,
          timing_windows: stripTimingWindowsMatchingBaseline(windowsToSave, timingWindowBaseline),
        }
        : strippedData;
      if (showSupplierDataSection) {
        await onSave({ ...crop, ...formData } as Crop, undefined);
        setSaveError('');
        setIsDirty(false);
        setHasSubmitted(false);
        return;
      }
      await saveCrop(libraryPinnableFields.length > 0
        ? { ...dataToSave, library_pinned_fields: libraryPinnedFieldsForSave({
          ...formData,
          plant_health: formData.plant_health ?? (isSpeciesLinkedVariety ? selectedSpeciesCrop?.plant_health : null),
        }) }
        : dataToSave);
      setSaveError('');
      setIsDirty(false);
      setHasSubmitted(false);
    } catch (error) {
      const response = isAxiosError(error) ? error.response : undefined;
      const data: unknown = response?.data;
      if (response?.status === 400 && data && typeof data === 'object'
        && 'rotation_break_years' in data && Object.keys(data).length === 1) {
        setErrors(previous => ({
          ...previous,
          rotation_break_years: t(isSpeciesLinkedVariety
            ? 'form.cropRotationInheritedTooltip'
            : 'form.rotationBreakYearsError'),
        }));
        return;
      }
      setSaveError(
        describeLibraryPinError(extractApiErrorCode(error), t)
          ?? extractApiErrorMessage(error, t, t('messages.updateError')),
      );
    } finally {
      isSavingRef.current = false;
      setIsSaving(false);
    }
  };

  const supplierRows = formData.supplier_data ?? [];
  const duplicateErrorField = duplicateErrorKey === 'form.cropNameConflict' ? 'name' : 'variety';
  const formErrors = duplicateErrorKey
    ? { ...errors, [duplicateErrorField]: errors[duplicateErrorField] || t(duplicateErrorKey) }
    : errors;
  const displayErrors = hasInvalidRotationBreak
    ? { ...formErrors, rotation_break_years: t('form.rotationBreakYearsError') }
    : formErrors;
  const isSaveDisabled = isSaving || (!showSupplierDataSection
    && (!isValid || hasInvalidRotationBreak || Boolean(duplicateErrorKey) || isDuplicateChecking));
  const saveDisabledTooltip = duplicateErrorKey === 'form.cropNameConflict'
    ? t('form.cropNameConflict')
    : '';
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

  const updateSupplierRow = (index: number, patch: Record<string, unknown>) => {
    const nextRows = supplierRows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row));
    handleChange('supplier_data', nextRows);
  };
  const addSupplierRow = () => {
    handleChange('supplier_data', [...supplierRows, {
      supplier_name_input: '',
      packaging_sizes: [],
      ...(defaultOfferCurrency ? { package_currency: defaultOfferCurrency } : {}),
    }]);
  };
  const removeSupplierRow = (index: number) => {
    handleChange('supplier_data', supplierRows.filter((_row, rowIndex) => rowIndex !== index));
  };
  const addPackageRow = (supplierIndex: number) => {
    const currentPackages = supplierRows[supplierIndex]?.packaging_sizes ?? [];
    updateSupplierRow(supplierIndex, { packaging_sizes: [...currentPackages, { size_value: 0, size_unit: 'g' }] });
  };
  const updatePackageRow = (supplierIndex: number, packageIndex: number, patch: Record<string, unknown>) => {
    const currentPackages = supplierRows[supplierIndex]?.packaging_sizes ?? [];
    const nextPackages = currentPackages.map((pkg, index) => (index === packageIndex ? { ...pkg, ...patch } : pkg));
    updateSupplierRow(supplierIndex, { packaging_sizes: nextPackages });
  };
  const removePackageRow = (supplierIndex: number, packageIndex: number) => {
    const currentPackages = supplierRows[supplierIndex]?.packaging_sizes ?? [];
    updateSupplierRow(supplierIndex, { packaging_sizes: currentPackages.filter((_pkg, index) => index !== packageIndex) });
  };

  // What every field section needs: values, errors, the variety highlight and library pins.
  const sectionProps = {
    formData,
    errors,
    onChange: handleChange,
    t,
    getFieldHighlightSx,
    getFieldPinProps,
  };
  const isPerennial = (formData.life_cycle || inheritedLifeCycle) === 'perennial';

  return (
    <Dialog
      open
      onClose={(_event, reason) => {
        if (reason === 'backdropClick') return;
        if (isSupplierCreateDialogOpen && reason === 'escapeKeyDown') return;
        if (hasUnsavedChanges) {
          setShowDiscardConfirm(true);
        } else {
          onCancel();
        }
      }}
      aria-labelledby="crop-form-dialog-title"
      maxWidth="md"
      fullWidth
      fullScreen={fullScreen}
      slotProps={{ paper: { sx: cropFormPaperSx }, transition: { onEntered: () => {
        if (!demandFocus) return;
        const fields = formRef.current?.querySelectorAll<HTMLElement>('[data-demand-field]');
        const target = Array.from(fields ?? []).find(field => field.dataset.demandField === demandFocus)
          ?? Array.from(fields ?? []).find(field => field.dataset.demandField === 'cultivation_types');
        const control = target?.querySelector<HTMLElement>('[role="combobox"], input:not([type="hidden"])');
        control?.focus();
      } } }}
    >
      {/* A column flexbox, so the content scrolls between the title and the
          fixed footer also when the dialog fills the screen on a phone. */}
      <Box component="form" ref={formRef} onSubmit={handleSubmit} sx={cropFormLayoutSx}>
        <DialogTitle id="crop-form-dialog-title">
          {title ?? (
            isProjectForm && formKind === 'variety'
              ? (isEdit ? t('form.editVarietyTitle') : t('form.createVarietyTitle'))
              : (isEdit ? t('form.editTitle') : t('form.createTitle'))
          )}
        </DialogTitle>
        <DialogContent
          ref={dialogContentRef}
          dividers
          sx={{
            flex: '1 1 auto',
            minHeight: 0,
            overscrollBehavior: 'contain',
            '&:focus': {
              outline: 'none',
            },
          }}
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
              afterIdentityFields={<SpecificPropertiesSection
                profile={formData.specific_property_profile} values={formData.specific_properties}
                onChange={(values) => handleChange('specific_properties', values)}
                t={t} errors={displayErrors} getFieldPinProps={getFieldPinProps}
              />}
              formData={formData}
              invalidRotationBreakText={hasInvalidRotationBreak ? invalidRotationBreakText : undefined}
              onRotationBreakChange={handleRotationBreakChange}
              tagOptions={tagOptions}
              errors={displayErrors}
              onChange={handleChange}
              t={t}
              getFieldHighlightSx={getFieldHighlightSx}
              getFieldPinProps={getFieldPinProps}
              speciesInvariantFieldsReadOnly={isSpeciesLinkedVariety}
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
              identityHint={isProjectForm && libraryEntryPickedInDialog && formData.source_public_crop && !hasFirstVarietyName ? (
                <PublicCropSourceHint
                  text={t(formKind === 'variety' ? 'form.publicCropSourceHintVariety' : 'form.publicCropSourceHint')}
                />
              ) : null}
            />
            {/* Section order (the same for Kultur and Sorte): general, crop
                rotation (both in BasicInfoSection), life cycle, timing, spacing, yield,
                seed demand, time windows, germination, site and health,
                companion planting, display colour, notes. */}
            <Divider aria-hidden />
            <LifeCycleFields {...sectionProps} isPerennial={isPerennial} inheritedStandingTime={inheritedStandingTime} />
            {isProjectForm && isPerennial && (
              <LocalizedDecimalField
                sx={mediumStackedFieldSx}
                label={t('fields:individualPlants.canopy')}
                value={formData.estimated_canopy_diameter_m}
                onValueChange={value => handleChange('estimated_canopy_diameter_m',
                  value === null ? null : Number(value.toFixed(2)))}
                error={Boolean(errors.estimated_canopy_diameter_m)}
                helperText={errors.estimated_canopy_diameter_m}
              />
            )}
            <TimingSection {...sectionProps} isPerennial={isPerennial} language={i18n?.resolvedLanguage ?? i18n?.language} />
            <SpacingSection {...sectionProps} />
            <YieldSection {...sectionProps} showDefaultHarvestUnit={isProjectForm} />
            <SeedingSection
              {...sectionProps}
              seedRateUnitConstraints={seedRateUnitConstraints}
              showSeedSafetyMargin={isProjectForm}
            />
            {isProjectForm ? (
              <TimingWindowsSection
                windows={formData.timing_windows ?? []}
                errors={errors}
                onChange={(windows) => handleChange('timing_windows', windows)}
                t={t}
                isPerennial={isPerennial}
                getKindHighlightSx={getTimingWindowKindHighlightSx}
              />
            ) : null}
            <GerminationSection {...sectionProps} />
            <SiteHealthSection {...sectionProps}
              inheritedLight={inheritedLight}
              plantHealthField={<PlantHealthField contextualHelp
              showHelp={!isProjectForm}
              value={formData.plant_health ?? null}
              localOptions={isProjectForm ? healthLocalOptions : []}
              allowLocal={isProjectForm}
              onChange={value => handleChange('plant_health', value)}
              canInherit={isSpeciesLinkedVariety && Boolean(selectedSpeciesCrop)}
              inheritedValue={isSpeciesLinkedVariety ? selectedSpeciesCrop?.plant_health : undefined}
              sx={mergeVarietyFieldSx({}, getFieldHighlightSx('plant_health'), getFieldPinProps('plant_health')?.fieldSx)}
              pinButton={getFieldPinProps('plant_health')?.button}
              error={errors.plant_health}
            />} />
            {isProjectForm
              ? crop ? <CropCompanionsSection crop={crop} crops={(crops ?? []) as Crop[]} onEdit={isSaving ? undefined : onEditCompanions} /> : null
              : <CompanionsSection state={companionRows} disabled={isSaving} />}
            {isProjectForm ? (
              <ColorSection
                formData={formData}
                errors={errors}
                onChange={handleChange}
                t={t}
                defaultColor={DEFAULT_DISPLAY_COLOR}
                isVariety={formKind === 'variety'}
                parentColor={isSpeciesLinkedVariety && selectedSpeciesCrop?.crop_species === formData.crop_species
                  ? getCropDisplayColor(selectedSpeciesCrop) : undefined}
              />
            ) : null}
            {isProjectForm ? (
              <NotesSection formData={formData} onChange={handleChange} t={t} errors={errors} getFieldPinProps={getFieldPinProps} />
            ) : null}
            {extraSections}
            </>}
            {showSupplierDataSection ? (
              <Box
                data-testid="crop-supplier-data-section"
                sx={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: SUPPLIER_SECTION_GAP,
                  mt: 1,
                }}
              >
                <Typography variant="body2" color="text.secondary">
                  {t('form.supplierDataSectionDescription')}
                </Typography>
                {supplierRows.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    {t('form.noSupplierDataRows')}
                  </Typography>
                ) : null}
                {supplierRows.map((row, supplierIndex) => {
                  const selectedSupplierId = row.supplier_id ?? row.supplier?.id ?? null;
                  const availableSupplierIds = new Set(supplierOptions.map((supplier) => supplier.id));
                  const hasSelectedSupplier = typeof selectedSupplierId === 'number';
                  const isSelectedSupplierAvailable = hasSelectedSupplier && availableSupplierIds.has(selectedSupplierId);
                  const selectValue = isSelectedSupplierAvailable ? String(selectedSupplierId) : '';
                  const hasSupplierOptions = supplierOptions.length > 0;
                  // Supplier-specific inputs stay unmounted until a supplier is picked so the
                  // section never reserves height for fields that cannot be filled in yet.
                  const showSupplierFields = hasSupplierOptions && isSelectedSupplierAvailable;

                  return (
                    <Box
                      key={`supplier-row-${supplierIndex}`}
                      data-testid="crop-supplier-data-row"
                      sx={{
                        border: '1px solid',
                        borderColor: 'divider',
                        borderRadius: 1,
                        p: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-start',
                        gap: SUPPLIER_SECTION_GAP,
                        minHeight: 0,
                        flexGrow: 0,
                      }}
                    >
                      {hasSupplierOptions ? (
                        <FormControl size="small" sx={mediumStackedFieldSx}>
                          <InputLabel id={`supplier-label-${supplierIndex}`} shrink>{t('form.supplier')}</InputLabel>
                          <Select
                            fullWidth
                            labelId={`supplier-label-${supplierIndex}`}
                            value={selectValue}
                            label={t('form.supplier')}
                            renderValue={(selected) => {
                              if (!selected) {
                                return (
                                  <Typography component="span" color="text.secondary">
                                    {t('form.supplierPlaceholder')}
                                  </Typography>
                                );
                              }
                              const selectedSupplier = supplierOptions.find((supplier) => String(supplier.id) === String(selected));
                              return selectedSupplier?.name ?? '';
                            }}
                            onChange={(event) => {
                              const selectedValue = String(event.target.value ?? '');

                              const parsedSupplierId = Number(selectedValue);
                              const selectedSupplier = supplierOptions.find((supplier) => supplier.id === parsedSupplierId);
                              updateSupplierRow(supplierIndex, {
                                supplier_id: parsedSupplierId,
                                supplier: selectedSupplier,
                                supplier_name_input: selectedSupplier ? undefined : row.supplier_name_input,
                                supplier_name: selectedSupplier?.name ?? row.supplier_name,
                              });
                            }}
                            displayEmpty
                          >
                            {supplierOptions.map((supplier) => (
                              <MenuItem key={supplier.id} value={String(supplier.id)}>{supplier.name}</MenuItem>
                            ))}
                          </Select>
                        </FormControl>
                      ) : (
                        <Box
                          sx={{
                            display: 'flex',
                            alignItems: { xs: 'stretch', sm: 'center' },
                            justifyContent: 'space-between',
                            gap: 1,
                            flexDirection: { xs: 'column', sm: 'row' },
                            border: '1px solid',
                            borderColor: 'surface.surfaceSoftBorder',
                            borderRadius: 1,
                            bgcolor: 'surface.surfaceSubtleBackground',
                            px: 1.5,
                            py: 1.25,
                          }}
                        >
                          <Typography variant="body2" color="text.secondary">
                            {t('form.noSuppliers')}
                          </Typography>
                          <Button
                            ref={(element) => {
                              createSupplierButtonRefs.current[supplierIndex] = element;
                            }}
                            variant="outlined"
                            size="small"
                            onClick={() => handleCreateSupplierClick(supplierIndex)}
                          >
                            {t('form.createSuppliers')}
                          </Button>
                        </Box>
                      )}
                      {hasSupplierOptions && !showSupplierFields ? (
                        <Box
                          data-testid="crop-supplier-data-hint"
                          sx={{
                            border: '1px solid',
                            borderColor: 'surface.surfaceSoftBorder',
                            borderRadius: 1,
                            bgcolor: 'surface.surfaceSubtleBackground',
                            px: 1.5,
                            py: 1,
                          }}
                        >
                          <Typography variant="body2" color="text.secondary">
                            {t('form.supplierDataSelectSupplierHint')}
                          </Typography>
                        </Box>
                      ) : null}
                      {showSupplierFields ? (
                        <>
                          <TextField
                            label={t('form.supplierProductNameLabel')}
                            value={row.supplier_product_name ?? ''}
                            onChange={(event) => updateSupplierRow(supplierIndex, { supplier_product_name: event.target.value })}
                            sx={wideSingleColumnFieldSx}
                          />
                          <TextField
                            label={t('form.supplierProductUrl')}
                            value={row.supplier_product_url ?? ''}
                            onChange={(event) => updateSupplierRow(supplierIndex, { supplier_product_url: event.target.value })}
                            sx={wideSingleColumnFieldSx}
                          />
                          <TextField
                            select
                            label={t('form.seedStatus')}
                            value={row.seed_status ?? 'unknown'}
                            onChange={(event) => updateSupplierRow(supplierIndex, {
                              seed_status: event.target.value as NonNullable<typeof row.seed_status>,
                            })}
                            sx={mediumStackedFieldSx}
                          >
                            {(['organic', 'in_conversion', 'conventional', 'unknown'] as const).map((value) => (
                              <MenuItem key={value} value={value}>{t(`form.seedStatusOptions.${value}`)}</MenuItem>
                            ))}
                          </TextField>
                          <SeedExemptionStatusField
                            value={row.seed_exemption_status ?? 'unknown'}
                            onChange={(value) => updateSupplierRow(supplierIndex, { seed_exemption_status: value })}
                          />
                          <LocalizedDecimalField
                            label={t('form.germinationRate')}
                            value={row.germination_rate}
                            onValueChange={(value) => updateSupplierRow(supplierIndex, { germination_rate: value })}
                            sx={mediumStackedFieldSx}
                          />
                          <TextField
                            label={t('form.supplierSourceUrl')}
                            value={row.source_url ?? ''}
                            onChange={(event) => updateSupplierRow(supplierIndex, { source_url: event.target.value })}
                            sx={wideSingleColumnFieldSx}
                          />
                          <TextField
                            label={t('form.notes')}
                            value={row.notes ?? ''}
                            onChange={(event) => updateSupplierRow(supplierIndex, { notes: event.target.value })}
                            multiline
                            minRows={2}
                            sx={wideSingleColumnFieldSx}
                          />
                          <Typography variant="subtitle2">{t('form.seedPackagesLabel')}</Typography>
                          {Boolean(row.packaging_sizes?.length) && (
                            <CurrencyField
                              label={t('form.offerCurrency')}
                              value={row.package_currency ?? ''}
                              onChange={(value) => updateSupplierRow(supplierIndex, { package_currency: value })}
                              sx={wideSingleColumnFieldSx}
                            />
                          )}
                          {(row.packaging_sizes ?? []).map((pkg, packageIndex) => (
                            <Box
                              key={`pkg-${supplierIndex}-${packageIndex}`}
                              sx={{
                                display: 'grid',
                                gridTemplateColumns: {
                                  xs: 'minmax(0, 1fr) minmax(0, 1fr) auto',
                                  sm: 'minmax(0, 180px) minmax(0, 140px) minmax(0, 180px) auto',
                                },
                                justifyContent: 'start',
                                gap: 1,
                                alignItems: 'center',
                              }}
                            >
                              <LocalizedDecimalField
                                label={t('form.seedAmountLabel')}
                                value={pkg.size_value}
                                onValueChange={(value) => updatePackageRow(supplierIndex, packageIndex, { size_value: value ?? 0 })}
                                sx={{ minWidth: 0 }}
                                inputMode={pkg.size_unit === 'seeds' ? 'numeric' : 'decimal'}
                              />
                              <Select
                                value={pkg.size_unit}
                                inputProps={{ 'aria-label': t('form.packageUnitLabel') }}
                                onChange={(event) => updatePackageRow(supplierIndex, packageIndex, { size_unit: event.target.value })}
                                sx={{ minWidth: 0 }}
                              >
                                <MenuItem value="g">{t('form.packageUnitGram')}</MenuItem>
                                <MenuItem value="seeds">{t('form.packageUnitSeeds')}</MenuItem>
                              </Select>
                              <LocalizedDecimalField
                                label={t('form.offerPackagePrice')}
                                value={pkg.price}
                                onValueChange={(value) => updatePackageRow(supplierIndex, packageIndex, { price: value })}
                                sx={{ minWidth: 0, gridColumn: { xs: '1 / span 2', sm: 'auto' } }}
                              />
                              <IconButton
                                color="error"
                                onClick={() => removePackageRow(supplierIndex, packageIndex)}
                                aria-label={t('form.removeSeedPackageAriaLabel')}
                                sx={{
                                  minWidth: 44,
                                  minHeight: 44,
                                  gridColumn: { xs: 3, sm: 'auto' },
                                  gridRow: { xs: 2, sm: 'auto' },
                                }}
                              >
                                <DeleteIcon fontSize="small" />
                              </IconButton>
                            </Box>
                          ))}
                        </>
                      ) : null}
                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                        {showSupplierFields ? (
                          <Button variant="outlined" onClick={() => addPackageRow(supplierIndex)}>{t('form.addSeedPackage')}</Button>
                        ) : null}
                        <Button variant="outlined" color="error" onClick={() => removeSupplierRow(supplierIndex)}>{t('form.removeSupplierData')}</Button>
                      </Box>
                    </Box>
                  );
                })}
                <Button variant="outlined" onClick={addSupplierRow}>{t('form.addSupplierData')}</Button>
              </Box>
            ) : null}
          </Box>
        </DialogContent>
        <DialogActions sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end', alignItems: 'center', mt: 1, flexWrap: 'wrap' }}>
          {saveErrorOverride || saveError ? (
            <Alert severity="error" sx={{ width: '100%' }}>
              {saveErrorOverride || saveError}
            </Alert>
          ) : null}
          {hasUnsavedChanges && (
            <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
              {isValid && !duplicateErrorKey
                ? t('messages.unsavedChanges')
                : t('messages.fixErrors')}
            </Typography>
          )}
          <Button variant="outlined" onClick={() => {
            if (hasUnsavedChanges) {
              setShowDiscardConfirm(true);
            } else {
              onCancel();
            }
          }} disabled={isSaving}>
            {t('form.cancel')}
          </Button>
          <AppTooltip title={saveDisabledTooltip}>
            <Box component="span">
              <Button
                type="submit"
                variant="contained"
                disabled={isSaveDisabled}
              >
                {isSaving
                  ? t('messages.saving')
                  : isEdit ? t('form.save') : t('form.create')}
              </Button>
            </Box>
          </AppTooltip>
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
        onCancel={() => setShowDiscardConfirm(false)}
        onConfirm={() => {
          setShowDiscardConfirm(false);
          onCancel();
        }}
        cancelButtonProps={{ autoFocus: true }}
        confirmButtonProps={{ variant: 'contained', color: 'error' }}
      />
      {showSupplierDataSection ? (
        <SupplierFormDialog
          open={isSupplierCreateDialogOpen}
          title={t('form.createSuppliers')}
          submitLabel={t('form.createSuppliers')}
          onClose={handleCloseSupplierCreateDialog}
          onSaved={handleSupplierCreated}
        />
      ) : null}
    </Dialog>
  );
}
