import type { PublicCrop, PublicCropFieldProvenance } from '../api/types';
import { isEmptyPublicValue } from './components/publicCropLibrary/formatters';

/**
 * Canonical field-to-provenance-group mapping, mirroring
 * `PROVENANCE_FIELD_GROUPS` in `backend/farm/services/public_crop_provenance.py`.
 */
export const FIELD_TO_PROVENANCE_GROUP: Readonly<Record<string, string>> = {
  cultivation_types: 'cultivation',
  cultivation_type: 'cultivation',
  seed_rate_by_cultivation: 'cultivation',
  propagation_duration_days: 'cultivation',
  life_cycle: 'life_cycle',
  recommended_planning_type: 'life_cycle',
  standing_time_years: 'life_cycle',
  first_harvest_delay_years: 'life_cycle',
  annual_harvest_window: 'life_cycle',
  germination_temperature_optimal_min_c: 'germination_temperature_optimal',
  germination_temperature_optimal_max_c: 'germination_temperature_optimal',
  germination_days_min: 'germination_days',
  germination_days_max: 'germination_days',
  germination_types: 'germination_requirements',
  germination_temperature_requirement: 'germination_requirements',
  germination_light_requirement: 'germination_requirements',
  stratification_days_min: 'stratification_days',
  stratification_days_max: 'stratification_days',
  stratification_temperature_min_c: 'stratification_temperature',
  stratification_temperature_max_c: 'stratification_temperature',
  harvest_method: 'expected_yield',
  expected_yield: 'expected_yield',
  sowing_depth_m: 'sowing_depth',
  sowing_depth_max_m: 'sowing_depth',
  seed_rate_value: 'seed_rate',
  seed_rate_unit: 'seed_rate',
  seeding_requirement: 'seeding_requirement',
  seeding_requirement_type: 'seeding_requirement',
};

/** Ordered group definitions shown in the moderator curation dialog. */
export interface ProvenanceGroupDescriptor {
  key: string;
  fields: readonly (keyof PublicCrop)[];
}

export const CURATABLE_PROVENANCE_GROUPS: readonly ProvenanceGroupDescriptor[] = [
  { key: 'botanical_name', fields: ['botanical_name'] },
  { key: 'crop_family', fields: ['crop_family'] },
  { key: 'nutrient_demand', fields: ['nutrient_demand'] },
  { key: 'seed_type', fields: ['seed_type'] },
  {
    key: 'life_cycle',
    fields: [
      'life_cycle', 'recommended_planning_type', 'standing_time_years', 'first_harvest_delay_years',
      'annual_harvest_window',
    ],
  },
  {
    key: 'cultivation',
    fields: ['cultivation_types', 'cultivation_type', 'seed_rate_by_cultivation', 'propagation_duration_days'],
  },
  { key: 'growth_duration_pre_cultivation_days', fields: ['growth_duration_pre_cultivation_days'] },
  { key: 'growth_duration_direct_sowing_days', fields: ['growth_duration_direct_sowing_days'] },
  { key: 'harvest_duration_days', fields: ['harvest_duration_days'] },
  { key: 'distance_within_row_m', fields: ['distance_within_row_m'] },
  { key: 'row_spacing_m', fields: ['row_spacing_m'] },
  { key: 'sowing_depth', fields: ['sowing_depth_m', 'sowing_depth_max_m'] },
  { key: 'expected_yield', fields: ['harvest_method', 'expected_yield'] },
  { key: 'average_harvest_piece_weight_g', fields: ['average_harvest_piece_weight_g'] },
  { key: 'average_harvest_bunch_weight_g', fields: ['average_harvest_bunch_weight_g'] },
  { key: 'seed_rate', fields: ['seed_rate_value', 'seed_rate_unit'] },
  { key: 'seeding_requirement', fields: ['seeding_requirement', 'seeding_requirement_type'] },
  { key: 'thousand_kernel_weight_g', fields: ['thousand_kernel_weight_g'] },
  {
    key: 'germination_temperature_optimal',
    fields: ['germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'],
  },
  { key: 'germination_temperature_min_c', fields: ['germination_temperature_min_c'] },
  { key: 'germination_days', fields: ['germination_days_min', 'germination_days_max'] },
  {
    key: 'germination_requirements',
    fields: ['germination_types', 'germination_temperature_requirement', 'germination_light_requirement'],
  },
  { key: 'stratification_days', fields: ['stratification_days_min', 'stratification_days_max'] },
  {
    key: 'stratification_temperature',
    fields: ['stratification_temperature_min_c', 'stratification_temperature_max_c'],
  },
  { key: 'germination_pretreatment', fields: ['germination_pretreatment'] },
  { key: 'winter_hardiness', fields: ['winter_hardiness'] },
  { key: 'water_requirement', fields: ['water_requirement'] },
  { key: 'light_requirement', fields: ['light_requirement'] },
  { key: 'plant_health', fields: ['plant_health'] },
  { key: 'pests_diseases', fields: ['pests_diseases'] },
  { key: 'companions', fields: ['companions'] },
  { key: 'specific_properties', fields: ['specific_properties'] },
  { key: 'notes', fields: ['notes'] },
];

export function provenanceGroupKeyForField(field: string): string {
  return FIELD_TO_PROVENANCE_GROUP[field] ?? field;
}

export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const NON_PUBLIC_IPV4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

const isNonPublicIpv4 = (address: string): boolean => (
  NON_PUBLIC_IPV4.some((range) => range.test(address))
);

/** `[::ffff:808:808]` (the parser's form of `::ffff:8.8.8.8`) as `8.8.8.8`. */
function mappedIpv4(address: string): string | null {
  const match = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(address);
  if (!match) return null;
  const [high, low] = [parseInt(match[1], 16), parseInt(match[2], 16)];
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.startsWith('[')) {
    const address = host.slice(1, -1);
    const mapped = mappedIpv4(address);
    if (mapped !== null) return isNonPublicIpv4(mapped);
    return address === '::' || address === '::1' || address.startsWith('::ffff:')
      || /^f[cd]/.test(address) || /^fe[89ab]/.test(address);
  }
  // The URL parser already normalizes numeric hosts such as `2130706433`.
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) && isNonPublicIpv4(host);
}

/**
 * A public http(s) link for AI suggestion sources (#2751): no credentials
 * (`https://trusted@evil.example` disguises its target) and no loopback,
 * private-network or `localhost` host, like the backend's `is_http_url`.
 */
export function isPublicHttpUrl(url: string | null | undefined): boolean {
  if (!url || !isSafeHttpUrl(url)) return false;
  const parsed = new URL(url);
  return !parsed.username && !parsed.password && !isLocalHost(parsed.hostname);
}

export function hasVisibleProvenance(entry: PublicCropFieldProvenance | null | undefined): boolean {
  if (!entry) return false;
  return Boolean(
    entry.protected
    || entry.status === 'reviewed'
    || entry.status === 'curated'
    || (entry.sources && entry.sources.length > 0)
    || entry.scope,
  );
}

/**
 * Resolves the effective provenance for a single public crop field, matching
 * backend inheritance rules: prefer `effective_field_provenance`, then the
 * entry's own `field_provenance`, then (for varieties inheriting an unset
 * group) the species entry's `field_provenance`.
 */
export function resolveEffectiveFieldProvenance(
  entry: PublicCrop | null | undefined,
  field: keyof PublicCrop,
  speciesEntry?: PublicCrop | null,
): PublicCropFieldProvenance | null {
  if (!entry) return null;
  const groupKey = provenanceGroupKeyForField(String(field));
  const effective = entry.effective_field_provenance?.[groupKey];
  if (effective) return effective;
  const own = entry.field_provenance?.[groupKey];
  if (own) return own;
  const isVariety = Boolean((entry.variety || '').trim());
  if (isVariety && speciesEntry && isEmptyPublicValue(entry[field])) {
    const inherited = speciesEntry.field_provenance?.[groupKey];
    if (inherited) {
      return {
        ...inherited,
        inherited: true,
        inherited_from: { id: speciesEntry.id, label: speciesEntry.name },
      };
    }
  }
  return null;
}

/** Whether a provenance group currently has at least one populated own value on `entry`. */
export function groupHasOwnValue(entry: PublicCrop, descriptor: ProvenanceGroupDescriptor): boolean {
  return descriptor.fields.some((field) => !isEmptyPublicValue(entry[field]));
}

/** Optional per-group provenance curation draft set by a moderator while approving (#2418). */
export interface GroupProvenanceDraft {
  enabled: boolean;
  status: import('../api/types').PublicCropFieldProvenanceStatus;
  protected: boolean;
  sourceTitle: string;
  sourceUrl: string;
  scope: string;
}

export type GroupProvenanceDrafts = Record<string, GroupProvenanceDraft>;

export function buildGroupProvenancePayload(
  review: import('../api/types').PublicCropProposalReview,
  decisions: import('./changeProposalReview').GroupDecisionDrafts,
  drafts: GroupProvenanceDrafts,
): Record<string, import('../api/types').PublicCropFieldProvenanceUpdate> | undefined {
  const payload: Record<string, import('../api/types').PublicCropFieldProvenanceUpdate> = {};
  for (const group of review.groups) {
    if (!group.decidable) continue;
    const decision = decisions[group.key]?.decision ?? 'accept';
    if (decision !== 'accept') continue;
    const draft = drafts[group.key];
    if (!draft?.enabled) continue;
    const title = draft.sourceTitle.trim();
    const url = draft.sourceUrl.trim();
    const sources = title
      ? [{ title, url: isSafeHttpUrl(url) ? url : '', kind: 'reference' as const }]
      : [];
    payload[group.key] = {
      status: draft.status,
      protected: draft.status === 'community' ? false : draft.protected,
      scope: draft.scope.trim(),
      sources,
    };
  }
  return Object.keys(payload).length > 0 ? payload : undefined;
}
