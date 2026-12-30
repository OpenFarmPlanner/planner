import { publicCropAPI } from '../api/api';
import type { Crop, PublicCrop } from '../api/types';
import type { Measurements } from '../utils/measurements';
import { buildDraftFromPublicCrop } from './cropFormDraft';
import { cropFieldKind, keepStoredMeasurements } from './cropMeasurements';

/** The library entry the crop is, or is about to be, linked to; undefined when it cannot be loaded. */
async function loadLibraryEntry(formData: Partial<Crop>, pendingLink: PublicCrop | null) {
  if (pendingLink || !formData.source_public_crop) return pendingLink ?? undefined;
  try {
    return (await publicCropAPI.get(formData.source_public_crop)).data;
  } catch {
    return undefined;
  }
}

/**
 * The form data to save in a project with US customary units: a value that
 * reads like the stored one, or like that of the linked library entry, is
 * saved as exactly that value, so that rounding never becomes a difference.
 */
export async function withStoredMeasurements(
  formData: Partial<Crop>,
  initialData: Partial<Crop>,
  pendingLink: PublicCrop | null,
  measurements: Measurements,
): Promise<Partial<Crop>> {
  if (measurements.system === 'metric') return formData;
  const kept = keepStoredMeasurements(formData, initialData, measurements);
  const hasChangedMeasurement = Object.entries(kept).some(([field, value]) => (
    cropFieldKind(field, kept) !== null && value !== initialData[field as keyof Crop]
  ));
  if (!hasChangedMeasurement) return kept;
  const entry = await loadLibraryEntry(kept, pendingLink);
  return entry
    ? keepStoredMeasurements(kept, buildDraftFromPublicCrop(entry, measurements.system), measurements)
    : kept;
}
