import { SPECIFIC_PROPERTY_PREFIX, SPECIFIC_PROPERTY_REGISTRY } from './specificProperties';
import { TEMPERATURE_REQUIREMENTS, GERMINATION_LIGHT_REQUIREMENTS } from './germination';
import { PLANNING_TYPES, SITE_HEALTH_CHOICES, type SiteHealthChoiceField } from './siteHealth';
import { cropFileLabel, FORMER_CROP_FILE_HEADINGS } from './cropFileLabels';

export type SpreadsheetColumnDef = {
  headerKey: string;
  key: string;
  aliases: string[];
  /**
   * `list`: several values in one cell, exported separated by `; `
   *   (`LIST_CELL_SEPARATOR`); import also reads older commas and line breaks.
   *   With `enumExport`/`enumImport` they are enum values.
   * `jsonList`: a JSON array, for names that can contain list delimiters.
   * `companions`: neighbour entries, exported separated by `; ` like `list`;
   *   read into `{name, reason, note}` items (see crops/companionCells.ts).
   * `timingWindows`: the windows of one kind as text ("Anfang März bis Ende
   *   April; KW 30"); exported canonically, parsed by the backend import.
   * `plantHealthNames`/`plantHealthState`: the readable entries and their
   *   source (crops/plantHealthExchange.ts); `plantHealth`: the legacy JSON cell.
   */
  type: 'string' | 'number' | 'boolean' | 'list' | 'jsonList' | 'companions' | 'timingWindows' | 'range'
    | 'plantHealth' | 'plantHealthNames' | 'plantHealthState';
  /** Still read from older files, never written. */
  importOnly?: boolean;
  /** Written in exports for reference, cleanly ignored on import without warnings. */
  exportOnly?: boolean;
  /**
   * The heading of the multi-table crop export where it means more than in a
   * single sheet; the import reads both headings.
   */
  portableHeaderKey?: string;
  /**
   * `range` only: the lower and upper field the cell is exported from
   * ("18–25", or "2" when both are equal). The backend import splits it.
   */
  rangeFields?: readonly [string, string];
  enumExport?: Record<string, string>;
  enumImport?: Record<string, string>;
};

/** Where a crop's pest and disease entries come from (#2065, crops/plantHealthExchange.ts). */
export type PlantHealthState = 'own' | 'inherited' | 'empty' | 'unspecified';

export const PLANT_HEALTH_STATE_LABELS: Record<PlantHealthState, string> = {
  own: 'plantHealth.spreadsheet.states.own',
  inherited: 'plantHealth.spreadsheet.states.inherited',
  empty: 'plantHealth.spreadsheet.states.empty',
  unspecified: 'plantHealth.spreadsheet.states.unspecified',
};

/** The one separator between several values inside a culture spreadsheet cell. */
export const LIST_CELL_SEPARATOR = '; ';

type LocalizedSpreadsheetColumnDef = SpreadsheetColumnDef & { header: string };
type SpreadsheetT = (key: string, options?: Record<string, unknown>) => string;

export const NUTRIENT_DEMAND_EXPORT: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

export const NUTRIENT_DEMAND_IMPORT: Record<string, string> = {
  niedrig: 'low',
  mittel: 'medium',
  hoch: 'high',
  low: 'low',
  medium: 'medium',
  high: 'high',
};

export const SEED_TYPE_EXPORT: Record<string, string> = {
  open_pollinated: 'Open-pollinated',
  f1_hybrid: 'F1 hybrid',
};

export const SEED_TYPE_IMPORT: Record<string, string> = {
  samenfest: 'open_pollinated',
  'open-pollinated': 'open_pollinated',
  open_pollinated: 'open_pollinated',
  'f1-hybrid': 'f1_hybrid',
  'f1 hybrid': 'f1_hybrid',
  f1_hybrid: 'f1_hybrid',
};

const GERMINATION_REQUIREMENT_IMPORT: Record<string, Record<string, string>> = {
  "germination_temperature_requirement": {
    "none": "none",
    "cold_stratification": "cold_stratification",
    "frost_treatment": "frost_treatment",
    "keine vorbehandlung": "none",
    "kaltstratifikation": "cold_stratification",
    "frostbehandlung": "frost_treatment",
    "no pretreatment": "none",
    "cold stratification": "cold_stratification",
    "frost treatment": "frost_treatment",
    "sans prétraitement": "none",
    "stratification à froid": "cold_stratification",
    "traitement par le gel": "frost_treatment",
    "sin pretratamiento": "none",
    "estratificación en frío": "cold_stratification",
    "tratamiento con heladas": "frost_treatment"
  },
  "germination_light_requirement": {
    "none": "none",
    "light": "light",
    "dark": "dark",
    "lichtunabhängig": "none",
    "lichtkeimer": "light",
    "dunkelkeimer": "dark",
    "light-independent": "none",
    "light germinator": "light",
    "dark germinator": "dark",
    "indifférent à la lumière": "none",
    "germination à la lumière": "light",
    "germination à l’obscurité": "dark",
    "indiferente a la luz": "none",
    "germinación con luz": "light",
    "germinación en oscuridad": "dark"
  }
};

const SITE_HEALTH_IMPORT: Record<string, Record<string, string>> = {
  light_requirement: {
    full_sun: 'full_sun', 'full sun': 'full_sun', sonne: 'full_sun', sonnig: 'full_sun', vollsonne: 'full_sun',
    partial_shade: 'partial_shade', 'partial shade': 'partial_shade', halbschatten: 'partial_shade', halbschattig: 'partial_shade',
    shade: 'shade', schatten: 'shade', schattig: 'shade',
  },
  water_requirement: {
    low: 'low', niedrig: 'low', gering: 'low', medium: 'medium', mittel: 'medium', high: 'high', hoch: 'high',
  },
  life_cycle: {
    annual: 'annual', einjährig: 'annual', biennial: 'biennial', zweijährig: 'biennial',
    perennial: 'perennial', mehrjährig: 'perennial', ausdauernd: 'perennial',
  },
  planning_type: {
    single_cycle: 'single_cycle', 'single-cycle': 'single_cycle', satzkultur: 'single_cycle',
    perennial: 'perennial', dauerkultur: 'perennial',
  },
  winter_hardiness: {
    hardy: 'hardy', winterhart: 'hardy', with_protection: 'with_protection', 'mit winterschutz': 'with_protection',
    'bedingt winterhart': 'with_protection', not_hardy: 'not_hardy', 'nicht winterhart': 'not_hardy',
  },
};

export const CULTIVATION_TYPE_EXPORT: Record<string, string> = {
  direct_sowing: 'Direct sowing',
  pre_cultivation: 'Transplanting',
};

export const CULTIVATION_TYPE_IMPORT: Record<string, string> = {
  direktsaat: 'direct_sowing',
  direktsaht: 'direct_sowing',
  pflanzung: 'pre_cultivation',
  'direct sowing': 'direct_sowing',
  transplanting: 'pre_cultivation',
  direct_sowing: 'direct_sowing',
  pre_cultivation: 'pre_cultivation',
};

export const YIELD_UNIT_EXPORT: Record<string, string> = {
  per_plant: 'Per plant',
  per_sqm: 'Per m²',
};

export const YIELD_UNIT_IMPORT: Record<string, string> = {
  'pro pflanze': 'per_plant',
  'je pflanze': 'per_plant',
  'pro m²': 'per_sqm',
  'pro qm': 'per_sqm',
  'per plant': 'per_plant',
  'per m²': 'per_sqm',
  'per sqm': 'per_sqm',
  per_plant: 'per_plant',
  per_sqm: 'per_sqm',
};

export const SEED_RATE_UNIT_EXPORT: Record<string, string> = {
  g_per_m2: 'g/m²',
  g_per_lfm: 'g/running m',
  seeds_per_m2: 'seeds/m²',
  seeds_per_lfm: 'seeds/running m',
  seeds_per_plant: 'seeds/plant',
};

export const SEED_RATE_UNIT_IMPORT: Record<string, string> = {
  'g/m²': 'g_per_m2',
  'g/qm': 'g_per_m2',
  'g/lfm': 'g_per_lfm',
  'körner/m²': 'seeds_per_m2',
  'körner/qm': 'seeds_per_m2',
  'körner/lfm': 'seeds_per_lfm',
  'körner/pflanze': 'seeds_per_plant',
  'g/running m': 'g_per_lfm',
  'seeds/m²': 'seeds_per_m2',
  'seeds/qm': 'seeds_per_m2',
  'seeds/running m': 'seeds_per_lfm',
  'seeds/plant': 'seeds_per_plant',
  g_per_m2: 'g_per_m2',
  g_per_lfm: 'g_per_lfm',
  seeds_per_m2: 'seeds_per_m2',
  seeds_per_lfm: 'seeds_per_lfm',
  seeds_per_plant: 'seeds_per_plant',
};

export const CROP_COLUMNS: SpreadsheetColumnDef[] = [
  {
    key: 'name',
    headerKey: 'form.name',
    aliases: ['kulturname', 'kultur', 'bezeichnung'],
    type: 'string',
  },
  {
    key: 'variety',
    headerKey: 'form.variety',
    aliases: ['sortenname', 'varietät', 'cultivar'],
    type: 'string',
  },
  {
    key: 'supplier_name',
    headerKey: 'form.supplier',
    // In the multi-table export this column is the seed-demand selection, not one of the linked suppliers.
    portableHeaderKey: 'history.fieldLabels.selectedSeedDemandSupplier',
    aliases: ['lieferant', 'seed_supplier', 'hersteller', 'lieferanten'],
    type: 'string',
  },
  {
    key: 'supplier_names',
    headerKey: 'export.columns.supplierNames',
    aliases: ['supplier_names'],
    type: 'jsonList',
  },
  {
    key: 'botanical_name',
    headerKey: 'form.botanicalName',
    aliases: [
      'lateinische bezeichnung', 'lateinischer name', 'botanischer name', 'wissenschaftlicher name',
      'latin name', 'botanical name', 'scientific name',
    ],
    type: 'string',
  },
  {
    key: 'eppo_code',
    headerKey: 'export.columns.eppoCode',
    aliases: [
      'eppo', 'eppo code', 'eppo-code', 'eppo_code',
      'code eppo', 'code oepp', 'oepp', 'código eppo', 'codice eppo',
    ],
    type: 'string',
    exportOnly: true,
  },
  {
    key: 'crop_family',
    headerKey: 'form.cropFamily',
    aliases: ['familie', 'pflanzenart', 'pfanzenfamilie'],
    type: 'string',
  },
  {
    key: 'seed_type',
    headerKey: 'form.seedType',
    aliases: ['saatguttyp', 'seed_type'],
    type: 'string',
    enumExport: SEED_TYPE_EXPORT,
    enumImport: SEED_TYPE_IMPORT,
  },
  {
    key: 'nutrient_demand',
    headerKey: 'form.nutrientDemand',
    aliases: ['nährstoff', 'düngebedarf', 'nutrient_demand'],
    type: 'string',
    enumExport: NUTRIENT_DEMAND_EXPORT,
    enumImport: NUTRIENT_DEMAND_IMPORT,
  },
  {
    key: 'cultivation_types',
    headerKey: 'form.cultivationType',
    aliases: ['anbaumethode', 'saatmethode', 'cultivation_type', 'cultivation_types'],
    type: 'list',
    enumExport: CULTIVATION_TYPE_EXPORT,
    enumImport: CULTIVATION_TYPE_IMPORT,
  },
  {
    key: 'tags',
    headerKey: 'form.tags',
    // 'gruppe', 'gruppen', 'groups', 'group', 'groupes', 'grupos' are deprecated: the former
    // column name, released in 1.125.0. Remove once exports with it are no longer in use.
    aliases: ['tags', 'tag', 'gruppe', 'gruppen', 'groups', 'group', 'groupes', 'grupos'],
    type: 'list',
  },
  {
    key: 'growth_duration_pre_cultivation_days',
    headerKey: 'form.growthDurationPreCultivationDays',
    aliases: ['growth_duration_pre_cultivation_days'],
    type: 'number',
  },
  {
    key: 'growth_duration_direct_sowing_days',
    headerKey: 'form.growthDurationDirectSowingDays',
    aliases: ['growth_duration_direct_sowing_days'],
    type: 'number',
  },
  {
    // The one column of files from before #3500; the backend gives its value to the default cultivation type.
    key: 'growth_duration_days',
    headerKey: 'form.growthDurationDays',
    // 'wachstumszeit (tage)' is the German header before #2133.
    aliases: ['wachstumszeit', 'wachstumszeit (tage)', 'wachstumsdauer', 'wachstumstage', 'tage bis ernte', 'growth_duration_days'],
    type: 'number',
    importOnly: true,
  },
  {
    key: 'harvest_duration_days',
    headerKey: 'form.harvestDurationDays',
    // 'erntezeit (tage)' is the German header before #2133. 'erntezeitraum' is a historical
    // column with days or printed periods: text goes to the backend as a possible harvest window.
    aliases: ['erntezeit', 'erntezeit (tage)', 'erntezeitraum', 'erntedauer', 'erntedauer tage', 'harvest_duration_days'],
    type: 'number',
  },
  { key: 'germination_temperature_optimal_min_c', headerKey: 'germination.fields.germination_temperature_optimal_min_c', aliases: ['germination_temperature_optimal_min_c'], type: 'number' },
  { key: 'germination_temperature_optimal_max_c', headerKey: 'germination.fields.germination_temperature_optimal_max_c', aliases: ['germination_temperature_optimal_max_c'], type: 'number' },
  { key: 'germination_temperature_min_c', headerKey: 'germination.fields.germination_temperature_min_c', aliases: ['germination_temperature_min_c', 'mindestkeimtemperatur'], type: 'number' },
  { key: 'germination_days_min', headerKey: 'germination.fields.germination_days_min', aliases: ['germination_days_min'], type: 'number' },
  { key: 'germination_days_max', headerKey: 'germination.fields.germination_days_max', aliases: ['germination_days_max'], type: 'number' },
  { key: 'germination_temperature_requirement', headerKey: 'germination.fields.germination_temperature_requirement', aliases: ['germination_temperature_requirement'], type: 'string', enumImport: GERMINATION_REQUIREMENT_IMPORT.germination_temperature_requirement },
  { key: 'stratification_days_min', headerKey: 'germination.fields.stratification_days_min', aliases: ['stratification_days_min'], type: 'number' },
  { key: 'stratification_days_max', headerKey: 'germination.fields.stratification_days_max', aliases: ['stratification_days_max'], type: 'number' },
  { key: 'stratification_temperature_min_c', headerKey: 'germination.fields.stratification_temperature_min_c', aliases: ['stratification_temperature_min_c'], type: 'number' },
  { key: 'stratification_temperature_max_c', headerKey: 'germination.fields.stratification_temperature_max_c', aliases: ['stratification_temperature_max_c'], type: 'number' },
  { key: 'germination_light_requirement', headerKey: 'germination.fields.germination_light_requirement', aliases: ['germination_light_requirement'], type: 'string', enumImport: GERMINATION_REQUIREMENT_IMPORT.germination_light_requirement },
  { key: 'germination_pretreatment', headerKey: 'germination.fields.germination_pretreatment', aliases: ['germination_pretreatment'], type: 'string' },
  {
    key: 'light_requirement', headerKey: 'siteHealth.fields.light_requirement', type: 'list',
    aliases: ['licht', 'standort licht', 'light_requirement', 'Lichtbedarf', 'Light requirement',
      'Besoin en lumière', 'Necesidad de luz', 'Fabbisogno di luce', 'Necessidades de luz', 'Lichtbehoefte'],
    enumImport: SITE_HEALTH_IMPORT.light_requirement,
  },
  { key: 'water_requirement', headerKey: 'siteHealth.fields.water_requirement', aliases: ['wasser', 'wasserbedarf', 'water_requirement'], type: 'string', enumImport: SITE_HEALTH_IMPORT.water_requirement },
  { key: 'life_cycle', headerKey: 'siteHealth.fields.life_cycle', aliases: ['lebenszyklus', 'lebensdauer', 'life_cycle'], type: 'string', enumImport: SITE_HEALTH_IMPORT.life_cycle },
  { key: 'planning_type', headerKey: 'siteHealth.fields.planning_type', aliases: ['planungsart', 'planning_type'], type: 'string', enumImport: SITE_HEALTH_IMPORT.planning_type },
  { key: 'standing_time_years', headerKey: 'siteHealth.fields.standing_time_years', aliases: ['standzeit', 'standzeit (jahre)', 'standing_time_years'], type: 'number' },
  { key: 'annual_harvest_window', headerKey: 'annualHarvest.window', aliases: ['annual_harvest_window'], type: 'string' },
  { key: 'first_harvest_delay_years', headerKey: 'annualHarvest.delay', aliases: ['first_harvest_delay_years'], type: 'number' },
  { key: 'winter_hardiness', headerKey: 'siteHealth.fields.winter_hardiness', aliases: ['winterhärte', 'winterhart', 'winter_hardiness'], type: 'string', enumImport: SITE_HEALTH_IMPORT.winter_hardiness },
  { key: 'pests_diseases', headerKey: 'plantHealth.notes', aliases: ["schädlinge", "krankheiten", "pests_diseases", "Pests and diseases", "Schädlinge und Krankheiten", "Ravageurs et maladies", "Plagas y enfermedades", "Parassiti e malattie", "Pragas e doenças", "Plagen en ziekten"], type: 'string' },
  { key: 'plant_health_names', headerKey: 'plantHealth.spreadsheet.names', aliases: ['plant_health_names'], type: 'plantHealthNames' },
  { key: 'plant_health_state', headerKey: 'plantHealth.spreadsheet.state', aliases: ['plant_health_state'], type: 'plantHealthState',
    enumImport: Object.fromEntries(Object.keys(PLANT_HEALTH_STATE_LABELS).map((state) => [state, state])) },
  // Deprecated (#2065): the former JSON cell; blank keeps, `null` inherits, `[]` clears.
  { key: 'plant_health', headerKey: 'plantHealth.spreadsheetHeader', aliases: ['plant_health'], type: 'plantHealth', importOnly: true },
  { key: 'germination_temperature_optimal', headerKey: 'germination.optimalTemperature', aliases: ['keimtemperatur', 'keim-temperatur (°C)'], type: 'range', rangeFields: ['germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'] },
  { key: 'germination_days', headerKey: 'germination.days', aliases: ['keimdauer', 'keim-dauer (Tage)'], type: 'range', rangeFields: ['germination_days_min', 'germination_days_max'] },
  { key: 'germination_types', headerKey: 'germination.fields.germination_types', aliases: ['keimverhalten', 'germination_types'], type: 'list', enumImport: { kaltkeimer: 'cold', frostkeimer: 'frost', lichtkeimer: 'light', dunkelkeimer: 'dark' } },
  { key: 'germination_cold', headerKey: 'germination.types.cold', aliases: ['kaltkeimer'], type: 'boolean' },
  { key: 'germination_frost', headerKey: 'germination.types.frost', aliases: ['frostkeimer'], type: 'boolean' },
  { key: 'germination_light', headerKey: 'germination.types.light', aliases: ['lichtkeimer'], type: 'boolean' },
  { key: 'germination_dark', headerKey: 'germination.types.dark', aliases: ['dunkelkeimer'], type: 'boolean' },
  {
    key: 'propagation_duration_days',
    headerKey: 'germination.fields.propagation_duration_days',
    aliases: ["anzuchtdauer (tage)", "propagation duration (days)", "durée en pépinière (jours)", "duración en semillero (días)", "form.propagationdurationdays", 'anzuchtdauer', 'anzuchttage', 'propagation_duration_days'],
    type: 'number',
  },
  {
    key: 'pre_cultivation_windows',
    headerKey: 'timingWindows.kinds.pre_cultivation',
    // Seed catalogues use several names for propagation windows. The German headers
    // before #2133 ("Anzuchtzeitraum", "Direktsaatzeitraum", "Pflanzzeitraum") stay aliases.
    aliases: [
      'pépinière',
      'anzucht', 'anzuchtzeitraum', 'vorkultur', 'vorzucht', 'voranzucht', 'vorziehen', 'aussaat vorkultur',
      'propagation', 'indoor sowing', 'start indoors', 'sow indoors',
      'semis sous abri', 'semis en pépinière', 'semis en godets',
      'semillero', 'siembra en semillero', 'siembra protegida',
      'pre_cultivation_windows',
    ],
    type: 'timingWindows',
  },
  {
    key: 'direct_sowing_windows',
    headerKey: 'timingWindows.kinds.direct_sowing',
    aliases: [
      'direktsaat', 'direktsaatzeitraum', 'aussaat ins freiland', 'freilandaussaat',
      'direct sowing', 'sow outdoors', 'outdoor sowing',
      'semis direct', 'semis en pleine terre', 'semis en place',
      'siembra directa', 'siembra al aire libre', 'siembra en el exterior',
      'direct_sowing_windows',
    ],
    type: 'timingWindows',
  },
  {
    key: 'planting_windows',
    headerKey: 'timingWindows.kinds.planting',
    aliases: [
      'pflanzung', 'auspflanzung', 'auspflanzen', 'pflanzung freiland', 'pflanzzeit', 'pflanzzeitraum',
      'transplanting', 'planting', 'plant out', 'planting out',
      'plantation', 'repiquage', 'mise en place',
      'trasplante', 'plantación', 'plantacion',
      'planting_windows',
    ],
    type: 'timingWindows',
  },
  {
    key: 'harvest_windows',
    headerKey: 'timingWindows.kinds.harvest',
    // The French and Italian headers before #2133.
    aliases: ['fenêtre de récolte', 'finestra di raccolta', 'harvest_windows'],
    type: 'timingWindows',
  },
  {
    key: 'harvest_method',
    headerKey: 'form.yieldUnit',
    aliases: ['ertragseinheit', 'ernte methode', 'ernteart', 'harvest_method'],
    type: 'string',
    enumExport: YIELD_UNIT_EXPORT,
    enumImport: YIELD_UNIT_IMPORT,
  },
  {
    key: 'expected_yield',
    headerKey: 'form.expectedYield',
    aliases: ["erwarteter ertrag (kg/m²)", "expected yield (kg/m²)", "rendement prévu (kg/m²)", "rendimiento previsto (kg/m²)", "export.columns.expectedyieldkgpersqm", 'ertrag', 'erwarteter ertrag', 'expected_yield'],
    type: 'number',
  },
  {
    key: 'default_harvest_unit',
    headerKey: 'form.defaultHarvestUnit',
    aliases: ['default_harvest_unit'],
    type: 'string',
    enumImport: { kg: 'kg', g: 'g', piece: 'piece', bunch: 'bunch' },
  },
  { key: 'average_harvest_piece_weight_g', headerKey: 'form.averageHarvestPieceWeight', aliases: ['average_harvest_piece_weight_g'], type: 'number' },
  { key: 'average_harvest_bunch_weight_g', headerKey: 'form.averageHarvestBunchWeight', aliases: ['average_harvest_bunch_weight_g'], type: 'number' },
  {
    key: 'distance_within_row_cm',
    headerKey: 'form.distanceWithinRowCm',
    aliases: [
      'pflanzenabstand', 'pflanzabstand', 'abstand in der reihe', 'abstand reihe', 'in-row spacing',
      'distance within row', 'distance_within_row_cm',
    ],
    type: 'number',
  },
  {
    key: 'row_spacing_cm',
    headerKey: 'form.rowSpacingCm',
    aliases: ['zeilenabstand', 'reihenzwischenabstand', 'row_spacing_cm'],
    type: 'number',
  },
  {
    // One column for the range ("2-3", or "2"); exports before the range named it sowing_depth_cm.
    key: 'sowing_depth',
    headerKey: 'form.sowingDepthCm',
    aliases: ['tiefe', 'aussaattiefe', 'saattiefe', 'sowing_depth', 'sowing_depth_cm'],
    type: 'range',
    rangeFields: ['sowing_depth_cm', 'sowing_depth_max_cm'],
  },
  {
    key: 'thousand_kernel_weight_g',
    headerKey: 'form.thousandKernelWeightLabel',
    aliases: ['tkg', 'tausendkorngewicht', '1000-korn', 'thousand_kernel_weight_g'],
    type: 'number',
  },
  {
    key: 'sowing_calculation_safety_percent',
    headerKey: 'form.sowingCalculationSafetyPercentLabel',
    aliases: ["sicherheitszuschlag (%)", "seed safety margin (%)", "marge de sécurité des semences (%)", "margen de seguridad de semillas (%)", "detail.fields.seedsafetymarginpercent", 'sicherheitsaufschlag', 'sicherheitsmarge', 'sowing_calculation_safety_percent'],
    type: 'number',
  },
  {
    key: 'seed_rate_direct_value',
    headerKey: 'form.seedRateDirectValue',
    aliases: ["direct sowing quantity", "quantité pour le semis direct", "cantidad para siembra directa", 'direktsaat menge', 'direktsaat saatgut', 'seed_rate_direct_value'],
    type: 'number',
  },
  {
    key: 'seed_rate_direct_unit',
    headerKey: 'form.seedRateDirectUnit',
    aliases: ["direct sowing unit", "unité pour le semis direct", "unidad para siembra directa", 'direktsaat einheit', 'seed_rate_direct_unit'],
    type: 'string',
    enumExport: SEED_RATE_UNIT_EXPORT,
    enumImport: SEED_RATE_UNIT_IMPORT,
  },
  {
    key: 'sowing_calculation_safety_percent_direct',
    headerKey: 'export.columns.safetyPercentDirect',
    aliases: ["sicherheitszuschlag direktsaat (%)", "direct sowing seed safety margin (%)", "marge de sécurité des semences, semis direct (%)", "margen de seguridad de semillas, siembra directa (%)", 'sicherheitszuschlag direktsaat', 'sowing_calculation_safety_percent_direct'],
    type: 'number',
  },
  {
    key: 'seed_rate_pre_cultivation_value',
    headerKey: 'form.seedRatePreCultivationValue',
    aliases: ["transplanting quantity", "quantité pour la plantation", "cantidad para trasplante", 'pflanzung menge', 'pflanzung saatgut', 'seed_rate_pre_cultivation_value'],
    type: 'number',
  },
  {
    key: 'seed_rate_pre_cultivation_unit',
    headerKey: 'form.seedRatePreCultivationUnit',
    aliases: ["transplanting unit", "unité pour la plantation", "unidad para trasplante", 'pflanzung einheit', 'seed_rate_pre_cultivation_unit'],
    type: 'string',
    enumExport: SEED_RATE_UNIT_EXPORT,
    enumImport: SEED_RATE_UNIT_IMPORT,
  },
  {
    key: 'sowing_calculation_safety_percent_pre_cultivation',
    headerKey: 'export.columns.safetyPercentPreCultivation',
    aliases: ["sicherheitszuschlag pflanzung (%)", "transplanting seed safety margin (%)", "marge de sécurité des semences, plantation (%)", "margen de seguridad de semillas, trasplante (%)", 'sicherheitszuschlag pflanzung', 'sowing_calculation_safety_percent_pre_cultivation'],
    type: 'number',
  },
  {
    key: 'display_color',
    headerKey: 'form.displayColor',
    aliases: ['farbe', 'color', 'colour', 'display_color'],
    type: 'string',
  },
  {
    key: 'notes',
    headerKey: 'form.notes',
    aliases: ['anmerkungen', 'kommentar', 'notiz', 'hinweise'],
    type: 'string',
  },
  {
    key: 'good_companions',
    headerKey: 'companions.goodColumn',
    aliases: ['good companions', 'good neighbours', 'gute nachbarn', 'mischkultur gut'],
    type: 'companions',
  },
  {
    key: 'bad_companions',
    headerKey: 'companions.badColumn',
    aliases: ['bad companions', 'bad neighbours', 'schlechte nachbarn', 'mischkultur schlecht'],
    type: 'companions',
  },
  ...Object.entries(SPECIFIC_PROPERTY_REGISTRY.properties).map(([key, definition]): SpreadsheetColumnDef => ({
    key: `${SPECIFIC_PROPERTY_PREFIX}${key}`, headerKey: definition.label_key,
    aliases: [`${SPECIFIC_PROPERTY_PREFIX}${key}`, key],
    type: definition.type === 'enum' || definition.type === 'text' ? 'string'
      : definition.type === 'boolean' ? 'boolean' : 'number',
    enumImport: definition.options ? Object.fromEntries(Object.keys(definition.options).map((value) => [value, value])) : undefined,
  })),
];

const buildNutrientDemandExport = (t: SpreadsheetT): Record<string, string> => ({
  low: t('form.nutrientDemandLow'),
  medium: t('form.nutrientDemandMedium'),
  high: t('form.nutrientDemandHigh'),
});

const buildSeedTypeExport = (t: SpreadsheetT): Record<string, string> => ({
  open_pollinated: t('form.seedTypeOpenPollinated'),
  f1_hybrid: t('form.seedTypeF1Hybrid'),
});

const buildCultivationTypeExport = (t: SpreadsheetT): Record<string, string> => ({
  direct_sowing: t('form.cultivationTypeDirectSowing'),
  pre_cultivation: t('form.cultivationTypePreCultivation'),
});

const buildYieldUnitExport = (t: SpreadsheetT): Record<string, string> => ({
  per_plant: t('form.yieldUnitPerPlant'),
  per_sqm: cropFileLabel(t, 'form.yieldUnitPerSqm'),
});

const buildSeedRateUnitExport = (t: SpreadsheetT): Record<string, string> => ({
  g_per_m2: cropFileLabel(t, 'detail.seedUnits.gPerSqm'),
  g_per_lfm: cropFileLabel(t, 'detail.seedUnits.gPerRunningMeter'),
  seeds_per_m2: cropFileLabel(t, 'detail.seedUnits.seedsPerSqm'),
  seeds_per_lfm: t('detail.seedUnits.seedsPerRunningMeter'),
  seeds_per_plant: t('detail.seedUnits.seedsPerPlant'),
});

/** Localized display values of a crop exchange column, keyed by stored code. */
export const getLocalizedEnumExport = (columnKey: string, t: SpreadsheetT): Record<string, string> | undefined => {
  if (columnKey.startsWith(SPECIFIC_PROPERTY_PREFIX)) {
    const definition = SPECIFIC_PROPERTY_REGISTRY.properties[columnKey.slice(SPECIFIC_PROPERTY_PREFIX.length)];
    return definition?.options ? Object.fromEntries(Object.entries(definition.options).map(([value, label]) => [value, t(label)])) : undefined;
  }
  if (columnKey === 'germination_temperature_requirement') return Object.fromEntries(TEMPERATURE_REQUIREMENTS.map((value) => [value, t(`germination.values.${columnKey}.${value}`)]));
  if (columnKey === 'germination_light_requirement') return Object.fromEntries(GERMINATION_LIGHT_REQUIREMENTS.map((value) => [value, t(`germination.values.${columnKey}.${value}`)]));
  if (columnKey === 'germination_types') return Object.fromEntries(['cold', 'frost', 'light', 'dark'].map((kind) => [kind, t(`germination.types.${kind}`)]));
  if (columnKey === 'nutrient_demand') return buildNutrientDemandExport(t);
  if (columnKey === 'seed_type') return buildSeedTypeExport(t);
  if (columnKey === 'cultivation_types') return buildCultivationTypeExport(t);
  if (columnKey === 'harvest_method') return buildYieldUnitExport(t);
  if (columnKey === 'default_harvest_unit') {
    return Object.fromEntries(['kg', 'g', 'piece', 'bunch'].map(value => [value, cropFileLabel(t, `form.harvestUnits.${value}`)]));
  }
  if (columnKey === 'planning_type') {
    return Object.fromEntries(PLANNING_TYPES.map((value) => [value, t(`siteHealth.values.planning_type.${value}`)]));
  }
  if (columnKey in SITE_HEALTH_CHOICES) {
    const field = columnKey as SiteHealthChoiceField;
    return Object.fromEntries(SITE_HEALTH_CHOICES[field].map((value) => [value, t(`siteHealth.values.${field}.${value}`)]));
  }
  if (columnKey === 'seed_rate_direct_unit' || columnKey === 'seed_rate_pre_cultivation_unit') {
    return buildSeedRateUnitExport(t);
  }
  if (columnKey === 'plant_health_state') {
    return Object.fromEntries(Object.entries(PLANT_HEALTH_STATE_LABELS).map(([state, label]) => [state, t(label)]));
  }
  return undefined;
};

/** The columns crop exports and the import template write. */
export const EXPORTED_CROP_COLUMNS = CROP_COLUMNS.filter((column) => !column.importOnly);

export const getLocalizedCropColumns = (t: SpreadsheetT): LocalizedSpreadsheetColumnDef[] =>
  CROP_COLUMNS.map((column) => ({
    ...column,
    header: cropFileLabel(t, column.headerKey),
    enumExport: getLocalizedEnumExport(column.key, t) ?? column.enumExport,
  }));

export const normalizeHeaderForLookup = (header: string): string =>
  header.trim().toLowerCase().replace(/\s+/g, ' ');

/** Like the header lookup, but also ignores spacing around "/" ("g / m²" = "g/m²"). */
export const normalizeEnumValueForLookup = (value: string): string =>
  normalizeHeaderForLookup(value).replace(/\s*\/\s*/g, '/');

/**
 * Header lookup for an imported sheet. Pass one translator per UI language so
 * a file exported in any language imports regardless of the current one.
 */
export const buildHeaderToKeyMap = (...translators: SpreadsheetT[]): Map<string, string> => {
  const map = new Map<string, string>();
  for (const t of translators) {
    for (const col of getLocalizedCropColumns(t)) {
      map.set(normalizeHeaderForLookup(col.header), col.key);
      if (col.portableHeaderKey) map.set(normalizeHeaderForLookup(t(col.portableHeaderKey)), col.key);
    }
  }
  for (const col of CROP_COLUMNS) {
    map.set(normalizeHeaderForLookup(col.headerKey), col.key);
    for (const heading of FORMER_CROP_FILE_HEADINGS[col.headerKey] ?? []) {
      map.set(normalizeHeaderForLookup(heading), col.key);
    }
    for (const alias of col.aliases) {
      map.set(normalizeHeaderForLookup(alias), col.key);
    }
  }
  return map;
};

/**
 * Enum label lookup per column key: the static aliases plus the inverse of the
 * localized export labels for every translator, later translators winning.
 * Without the latter a sheet exported by the app ("Starkzehrer", "g / m²")
 * would not import back.
 */
export const buildEnumImportMaps = (...translators: SpreadsheetT[]): Map<string, Record<string, string>> => {
  const maps = new Map<string, Record<string, string>>();
  for (const col of CROP_COLUMNS) {
    if (!col.enumImport) continue;
    const map: Record<string, string> = {};
    for (const [label, value] of Object.entries(col.enumImport)) {
      map[normalizeEnumValueForLookup(label)] = value;
    }
    for (const t of translators) {
      for (const [value, label] of Object.entries(getLocalizedEnumExport(col.key, t) ?? {})) {
        map[normalizeEnumValueForLookup(label)] = value;
      }
    }
    maps.set(col.key, map);
  }
  return maps;
};
