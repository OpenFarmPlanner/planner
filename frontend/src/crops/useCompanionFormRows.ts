import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';

import { cropCompanionAPI } from '../api/api';
import type { Crop, PublicCropCompanion } from '../api/types';
import { normalizeLanguageTag } from '../i18n/languages';
import { useTranslation } from '../i18n';
import {
  buildCompanionFormOptions,
  findCompanionOptionByName,
  findCompanionRowErrors,
  findKulturId,
  libraryItemToFormRow,
  relationToFormRow,
  resolveTypedCompanionRow,
  sameCompanionRows,
  type CompanionFormOption,
  type CompanionFormRow,
  type CompanionFormRowError,
  type CompanionNeighbor,
} from './companions';
import { usePlantFamilies } from './plantFamilies';
import { useSpeciesGroups } from './useSpeciesGroups';
import { getEffectiveCropValue } from './varietyValueSource';
import { getCropDisplayName } from './cropDisplay';

/**
 * How the form shows neighbours: editable on a Kultur (or a species-level
 * library entry), read-only on a Sorte with a Kultur, else not at all.
 */
export type CompanionFormMode = 'edit' | 'readOnly' | 'hidden';

interface UseCompanionFormRowsArgs {
  enabled?: boolean;
  reloadKey?: unknown;
  variant: 'project' | 'publicLibrary';
  crop?: Crop;
  crops?: readonly Partial<Crop>[];
  /** Whether the form edits a Kultur (project) or a species-level entry (library). */
  isKulturForm: boolean;
  /** The library entry's neighbours (library form only). */
  libraryCompanions?: readonly PublicCropCompanion[];
}

export interface CompanionFormRowsState {
  mode: CompanionFormMode;
  noteLanguage?: string;
  setNoteLanguage?: (language: string) => void;
  rows: CompanionFormRow[];
  /** The rows as they are saved: typed names resolved to the option they name. */
  resolvedRows: CompanionFormRow[];
  setRows: Dispatch<SetStateAction<CompanionFormRow[]>>;
  /** The row with its typed name resolved to the option it names. */
  resolveRow: (row: CompanionFormRow) => CompanionFormRow;
  /** A name typed where no free text is stored (library form), until the field is left. */
  setTypedName: (rowKey: string, name: string) => void;
  /** The covered crop species of a species group, alphabetically; empty when unknown. */
  groupMemberNames: (speciesId: number) => string[];
  /** Neighbours the user can pick, in the order of their plant-family groups. */
  options: CompanionFormOption[];
  /** Free text is a neighbour only in a project; the library holds species and families. */
  allowFreeText: boolean;
  /** The Kultur a Sorte's read-only list belongs to. */
  kulturName: string;
  loaded: boolean;
  failed: boolean;
  dirty: boolean;
  errors: Record<string, CompanionFormRowError>;
  /** Shows the row errors and resolves typed names; returns whether the rows can be saved. */
  validate: () => boolean;
}

const isKulturLike = (crop: Partial<Crop>): boolean => !(crop.variety || '').trim();

/** The "Mischkultur" rows of the crop form (see docs/crop-companions.md#crop-form). */
export function useCompanionFormRows({
  enabled = true,
  reloadKey,
  variant,
  crop,
  crops = [],
  isKulturForm,
  libraryCompanions,
}: UseCompanionFormRowsArgs): CompanionFormRowsState {
  const { t, i18n } = useTranslation('crops');
  const families = usePlantFamilies();
  const isLibrary = variant === 'publicLibrary';
  const [language, setLanguage] = useState(normalizeLanguageTag(i18n?.resolvedLanguage ?? i18n?.language) ?? 'de');
  const kulturId = useMemo(() => {
    if (!enabled || isLibrary || !crop?.id) return null;
    return findKulturId(crop, crops as Crop[]);
  }, [crop, crops, enabled, isLibrary]);
  const mode: CompanionFormMode = !enabled ? 'hidden' : isKulturForm ? 'edit' : kulturId !== null ? 'readOnly' : 'hidden';
  const { speciesGroups } = useSpeciesGroups(mode === 'edit');

  const cropLabel = useCallback(
    (cropId: number): string => getCropDisplayName(crops.find((entry) => entry.id === cropId) ?? {}),
    [crops],
  );
  // The form mounts once per opening, so the library entry's list is read once.
  const [initialRows, setInitialRows] = useState<CompanionFormRow[]>(() => (
    isLibrary ? (libraryCompanions ?? []).map((item) => libraryItemToFormRow(item, families.getName)) : []
  ));
  const [rows, setRows] = useState<CompanionFormRow[]>(initialRows);
  const [loaded, setLoaded] = useState(isLibrary || kulturId === null);
  const [failed, setFailed] = useState(false);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    if (isLibrary || kulturId === null) return undefined;
    let cancelled = false;
    cropCompanionAPI.listForCrop(kulturId)
      .then((response) => {
        if (cancelled) return;
        const projectRows = response.data.map((relation) => (
          relationToFormRow(relation, kulturId, cropLabel, families.getName)
        ));
        setInitialRows(projectRows);
        setRows(projectRows);
        setFailed(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error('Error loading crop companions:', error);
        setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => { cancelled = true; };
    // Loaded when the form opens for a Kultur, not on every crop-list change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLibrary, kulturId, reloadKey]);

  const speciesGroupById = useMemo(
    () => new Map(speciesGroups.map((group) => [group.id, group] as const)),
    [speciesGroups],
  );

  const options = useMemo<CompanionFormOption[]>(() => {
    const seenSpecies = new Set<number>();
    const groupNeighbors: CompanionNeighbor[] = speciesGroups.flatMap((group): CompanionNeighbor[] => {
      if (isLibrary && group.id === crop?.crop_species) return [];
      seenSpecies.add(group.id);
      return [{
        target: {
          type: 'species',
          speciesId: group.id,
          label: group.display_name || group.name,
          isSpeciesGroup: true,
        },
        familyKey: group.family || null,
      }];
    });
    const cropNeighbors = crops.filter(isKulturLike).flatMap((entry): CompanionNeighbor[] => {
      const familyKey = getEffectiveCropValue(entry, 'crop_family');
      const label = getCropDisplayName(entry);
      if (isLibrary) {
        const speciesId = entry.crop_species;
        if (!speciesId || speciesId === crop?.crop_species || seenSpecies.has(speciesId)) return [];
        seenSpecies.add(speciesId);
        return [{ target: { type: 'species', speciesId, label }, familyKey }];
      }
      return entry.id !== undefined && entry.id !== crop?.id
        ? [{ target: { type: 'crop', cropId: entry.id, label }, familyKey }]
        : [];
    });
    return buildCompanionFormOptions(
      [...groupNeighbors, ...cropNeighbors],
      families.families.map((family) => family.botanical_name),
      families.getName,
      t('companions.form.noFamily'),
      i18n?.resolvedLanguage ?? i18n?.language,
    );
  }, [crop?.crop_species, crop?.id, crops, families, i18n?.language, i18n?.resolvedLanguage, isLibrary, speciesGroups, t]);

  // Refresh labels without refetching relations or discarding note drafts.
  const labelledRows = useMemo(() => rows.map((row) => {
    const base = { ...row, noteLanguage: row.noteLanguage ?? language };
    if (row.target?.type === 'family') {
      return { ...base, target: { ...row.target, label: families.getName(row.target.familyKey) } };
    }
    if (row.target?.type === 'crop') {
      return { ...base, target: { ...row.target, label: cropLabel(row.target.cropId) } };
    }
    if (row.target?.type === 'species') {
      const group = speciesGroupById.get(row.target.speciesId);
      if (group) {
        return {
          ...base,
          target: {
            ...row.target,
            label: group.display_name || group.name || row.target.label,
            isSpeciesGroup: true,
          },
        };
      }
    }
    return base;
  }), [cropLabel, families, rows, language, speciesGroupById]);
  const [typedNames, setTypedNames] = useState<Record<string, string>>({});
  const setTypedName = useCallback((rowKey: string, name: string) => {
    setTypedNames((current) => ((current[rowKey] ?? '') === name ? current : { ...current, [rowKey]: name }));
  }, []);
  const resolve = useCallback((row: CompanionFormRow): CompanionFormRow => {
    const groupLabel = (name: string): string => t('companions.speciesGroupLabel', { name });
    if (!isLibrary) return resolveTypedCompanionRow(row, options, groupLabel);
    const match = findCompanionOptionByName(typedNames[row.key] ?? '', options, groupLabel);
    return match ? { ...row, target: match } : row;
  }, [isLibrary, options, t, typedNames]);
  const resolvedRows = useMemo(() => labelledRows.map(resolve), [labelledRows, resolve]);
  const errors = useMemo(() => findCompanionRowErrors(resolvedRows), [resolvedRows]);
  const validate = useCallback((): boolean => {
    setShowErrors(true);
    setRows((current) => current.map(resolve));
    return Object.keys(errors).length === 0;
  }, [errors, resolve]);
  const groupMemberNames = useCallback((speciesId: number): string[] => (
    [...(speciesGroupById.get(speciesId)?.species_group?.member_names ?? [])]
      .sort((first, second) => first.localeCompare(second, i18n?.resolvedLanguage ?? i18n?.language))
  ), [i18n?.language, i18n?.resolvedLanguage, speciesGroupById]);

  const setNoteLanguage = (next: string) => {
    const selected = normalizeLanguageTag(next);
    if (!selected) return;
    const select = (row: CompanionFormRow): CompanionFormRow => ({
      ...row, noteLanguage: selected, note: row.notes?.[selected] ?? '',
    });
    setRows((current) => current.map(select));
    setInitialRows((current) => current.map(select));
    setLanguage(selected);
  };

  return {
    mode,
    noteLanguage: language,
    setNoteLanguage,
    rows: labelledRows,
    resolvedRows,
    setRows,
    resolveRow: resolve,
    setTypedName,
    groupMemberNames,
    options,
    allowFreeText: !isLibrary,
    kulturName: kulturId !== null ? cropLabel(kulturId) : '',
    loaded,
    failed,
    dirty: mode === 'edit' && !sameCompanionRows(initialRows, resolvedRows),
    errors: showErrors ? errors : {},
    validate,
  };
}
