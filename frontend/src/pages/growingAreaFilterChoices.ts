import type { YieldGrowingAreaOptions } from '../api/types';

type FieldOption = YieldGrowingAreaOptions['fields'][number];
type BedOption = YieldGrowingAreaOptions['beds'][number];

export interface GrowingAreaChoices {
  fields: FieldOption[];
  beds: BedOption[];
  /** "Location › Parcel" while no location is selected, otherwise the parcel name. */
  fieldLabel: (field: FieldOption) => string;
  /** The bed with its parcel path while no parcel is selected. */
  bedLabel: (bed: BedOption) => string;
}

/**
 * Cascading Location → Parcel → Bed choices shared by the yield filters: a
 * selected location narrows the parcels, a selected parcel the beds.
 */
export function growingAreaChoices(
  options: YieldGrowingAreaOptions,
  selection: { locationId: number | null; fieldId: number | null },
): GrowingAreaChoices {
  const { locationId, fieldId } = selection;
  const fields = options.fields.filter(field => locationId === null || locationId === field.location_id);
  const fieldIds = new Set(fields
    .filter(field => fieldId === null || fieldId === field.id).map(field => field.id));
  const beds = options.beds.filter(bed => fieldIds.has(bed.field_id));
  const fieldLabel = (field: FieldOption) => [
    locationId === null ? options.locations.find(site => site.id === field.location_id)?.name : null,
    field.name,
  ].filter(Boolean).join(' › ');
  const bedLabel = (bed: BedOption) => {
    const field = fields.find(option => option.id === bed.field_id);
    return fieldId === null && field ? `${fieldLabel(field)} › ${bed.name}` : bed.name;
  };
  return { fields, beds, fieldLabel, bedLabel };
}
