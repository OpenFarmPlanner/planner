export const NUTRIENT_DEMAND_OPTIONS = [
  { value: 'low', labelKey: 'form.nutrientDemandLow' },
  { value: 'medium', labelKey: 'form.nutrientDemandMedium' },
  { value: 'high', labelKey: 'form.nutrientDemandHigh' },
] as const;

export function getNutrientDemandLabel(
  value: unknown,
  t: (key: string) => string,
  fallback: string,
): string {
  const option = NUTRIENT_DEMAND_OPTIONS.find((candidate) => candidate.value === value);
  return option ? t(option.labelKey) : fallback;
}
