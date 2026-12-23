import { describe, expect, it } from 'vitest';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { buildGrowingAreaTemplateAreas } from '../components/hierarchy/growingAreaExchange';
import { buildCropImportTemplateSheets } from '../crops/importTemplate';
import {
  createPlantingPlanTemplateFile,
  parsePlantingPlanImportFile,
  PLANTING_PLAN_EXPORT_FORMATS,
} from '../planting-plans/plantingPlanExchange';

const SPECIES = [{ name: 'Potato', specific_property_profile: 'solanum_tuberosum' }];

describe('planting-plan template fits the growing-area and crop templates (#2939)', () => {
  it.each(SUPPORTED_LANGUAGES.map(language => language.code))(
    'uses only their beds and crops in %s, in every format',
    async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language, ['plantingPlans', 'crops', 'hierarchy', 'common']);
      const beds = buildGrowingAreaTemplateAreas(t).filter(area => area.type === 'bed');
      const cropRows = Array.from(
        buildCropImportTemplateSheets(i18n.getFixedT(language, 'crops'), SPECIES)[0].rows,
      );
      const hasCrop = (name: string, variety: string): boolean => cropRows.some(
        row => row[0] === name && String(row[1] ?? '') === variety,
      );

      for (const format of PLANTING_PLAN_EXPORT_FORMATS) {
        const { plans } = await parsePlantingPlanImportFile(createPlantingPlanTemplateFile(t, format));
        expect(plans).toHaveLength(3);
        for (const plan of plans) {
          const bed = beds.find(area => area.location === plan.location
            && area.field === plan.parcel && area.name === plan.bed);
          expect(bed, `${format}: ${plan.parcel} / ${plan.bed}`).toBeDefined();
          if (plan.bed_share) expect(bed?.area_sqm).toBeGreaterThan(0);
          expect(hasCrop(plan.crop ?? '', plan.variety ?? ''), `${format}: ${plan.crop}`).toBe(true);
        }
        expect(plans.some(plan => plan.bed_share)).toBe(true);
      }
    },
  );
});
