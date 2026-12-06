import type { PublicCrop } from '../api/types';

export const PUBLIC_CROP_IMPORT_LABELS = {
  culture: 'library.varietyImport.importParent',
  varieties: 'library.varietyImport.action',
  variety: 'library.importButton',
  update: 'library.importUpdateButton',
} as const;

export type PublicCropImportAction = keyof typeof PUBLIC_CROP_IMPORT_LABELS;
export type PublicCropVarietyCounts = { total: number; unlinked: number };

export function countPublicCropVarieties(crops: readonly PublicCrop[], speciesId?: number | null): PublicCropVarietyCounts {
  const varieties = speciesId ? crops.filter(crop => (
    crop.crop_species === speciesId && crop.status === 'published' && crop.variety?.trim()
  )) : [];
  return { total: varieties.length, unlinked: varieties.filter(crop => !crop.project_import_status).length };
}

export function getPublicCropImportAction(crop: PublicCrop | null, unlinkedVarieties = 0): PublicCropImportAction | null {
  if (!crop) return null;
  const isVariety = Boolean(crop.variety?.trim());
  const link = crop.project_import_status;
  if (!link) return isVariety ? 'variety' : 'culture';
  if (!isVariety && unlinkedVarieties > 0) return 'varieties';
  return link.is_up_to_date ? null : 'update';
}
