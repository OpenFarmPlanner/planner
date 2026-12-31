import { expect, test, type Download, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { apiRequest, loginWithDeterministicProject } from './utils';
import crops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import plantingPlans from '../src/i18n/locales/de/plantingPlans.json' with { type: 'json' };
import hierarchy from '../src/i18n/locales/de/hierarchy.json' with { type: 'json' };
import navigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };

const FORMAT_RADIO_LABELS = {
  ods: crops.export.formatOds,
  xlsx: crops.export.formatXlsx,
  csv: crops.export.formatCsv,
  json: crops.export.formatJson,
} as const;

type FormatKey = keyof typeof FORMAT_RADIO_LABELS;

interface SemanticPlan {
  season: string;
  location: string;
  parcel: string;
  bed: string;
  crop: string;
  variety: string;
  cultivation_type: string;
  area_usage_sqm: number | null;
  planned_planting_date: string | null;
  actual_planting_date: string | null;
  notes: string;
}

async function seedAreasAndCrops(page: Page) {
  const loc = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Nordhof',
  });
  const fieldA = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: loc.id,
    name: 'Parzelle A',
  });
  const fieldB = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: loc.id,
    name: 'Parzelle B',
  });
  const bedA1 = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: fieldA.id,
    name: 'Beet 1',
    length_m: 10,
    width_m: 1.2,
  });
  const bedB1 = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: fieldB.id,
    name: 'Beet 1',
    length_m: 10,
    width_m: 1.2,
  });

  const carrot = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Karotte',
    variety: 'Napoli',
    cultivation_types: ['direct_sowing'],
  });
  const tomatoCherry = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Tomate',
    variety: 'Cherry',
    cultivation_types: ['pre_cultivation'],
  });
  const tomatoBeef = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Tomate',
    variety: 'Ochsenherz',
    cultivation_types: ['pre_cultivation'],
  });

  return { loc, fieldA, fieldB, bedA1, bedB1, carrot, tomatoCherry, tomatoBeef };
}

async function fetchSemanticPlans(page: Page): Promise<SemanticPlan[]> {
  const [seasons, locs, fields, beds, cropList, plans] = await Promise.all([
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/seasons/?page_size=100'),
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/locations/?page_size=200'),
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/fields/?page_size=500'),
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/beds/?page_size=1000'),
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/crops/?page_size=500'),
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/planting-plans/?all_seasons=1&page_size=1000'),
  ]);

  const seasonById = new Map(seasons.results.map(s => [Number(s.id), String(s.label ?? '')]));
  const locById = new Map(locs.results.map(l => [Number(l.id), String(l.name ?? '')]));
  const fieldById = new Map(fields.results.map(f => [Number(f.id), { name: String(f.name ?? ''), location: Number(f.location) }]));
  const bedById = new Map(beds.results.map(b => [Number(b.id), { name: String(b.name ?? ''), field: Number(b.field) }]));
  const cropById = new Map(cropList.results.map(c => [Number(c.id), { name: String(c.name ?? ''), variety: String(c.variety ?? '') }]));

  return plans.results
    .map(p => {
      const bed = bedById.get(Number(p.bed));
      const field = bed ? fieldById.get(bed.field) : undefined;
      const locName = field ? (locById.get(field.location) ?? '') : '';
      const crop = cropById.get(Number(p.crop));
      return {
        season: seasonById.get(Number(p.season)) ?? '',
        location: locName,
        parcel: field?.name ?? '',
        bed: bed?.name ?? '',
        crop: crop?.name ?? '',
        variety: crop?.variety ?? '',
        cultivation_type: String(p.cultivation_type ?? ''),
        area_usage_sqm: p.area_usage_sqm != null ? Number(p.area_usage_sqm) : null,
        planned_planting_date: (p.planting_date as string | null) ?? null,
        actual_planting_date: (p.actual_planting_date as string | null) ?? null,
        notes: String(p.notes ?? ''),
      };
    })
    .sort((a, b) =>
      `${a.season}|${a.parcel}|${a.bed}|${a.crop}|${a.variety}|${a.planned_planting_date ?? a.actual_planting_date ?? ''}`.localeCompare(
        `${b.season}|${b.parcel}|${b.bed}|${b.crop}|${b.variety}|${b.planned_planting_date ?? b.actual_planting_date ?? ''}`,
      ),
    );
}

async function exportAllSeasonsPlans(page: Page, format: FormatKey): Promise<Download> {
  await page.getByRole('button', { name: 'Tabelle exportieren', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Tabelle exportieren' });
  await dialog.getByRole('radio', { name: plantingPlans.import.exportScopeAllSeasons }).check();
  await dialog.getByRole('radio', { name: FORMAT_RADIO_LABELS[format] }).check();
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Exportieren', exact: true }).click();
  const download = await downloadPromise;
  await expect(dialog).toBeHidden();
  return download;
}

async function switchToCleanTargetProject(page: Page, name: string) {
  const target = await apiRequest<{ id: number; slug: string }>(page, 'POST', '/projects/', {
    name,
  });
  await apiRequest(page, 'POST', '/projects-switch/', { project_id: target.id });
  await page.evaluate((id) => localStorage.setItem('activeProjectId', String(id)), target.id);
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2027-01-01',
    end_date: '2027-12-31',
  });
  await page.evaluate(
    ([projectId, seasonId]) => localStorage.setItem(`activeSeasonId:${projectId}`, String(seasonId)),
    [target.id, season.id] as const,
  );
  await seedAreasAndCrops(page);
  await page.goto('/app/planting-plans');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('activeProjectId'))).toBe(String(target.id));
  return { ...target, seasonId: season.id };
}

test('upload CSV with ambiguous crop and missing season, resolve in preview, import, reload, verify, and capture visual breakpoints', async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-import-ambiguity', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  await seedAreasAndCrops(page);
  const { results: speciesList } = await apiRequest<{
    results: Array<{
      id: number;
      translations: Array<{ language_code: string; common_name: string }>;
    }>;
  }>(page, 'GET', '/crop-species/?page_size=200');
  const ambiguousSpecies = speciesList.find(species => {
    const deName = species.translations.find(tr => tr.language_code === 'de')?.common_name;
    const enName = species.translations.find(tr => tr.language_code === 'en')?.common_name;
    return Boolean(
      deName
      && enName
      && !deName.includes(',')
      && !enName.includes(',')
      && deName.toLowerCase() !== enName.toLowerCase()
      && deName !== 'Karotte'
      && deName !== 'Tomate',
    );
  });
  expect(ambiguousSpecies).toBeDefined();
  const ambiguousDeName = ambiguousSpecies!.translations.find(tr => tr.language_code === 'de')!.common_name;
  const ambiguousEnName = ambiguousSpecies!.translations.find(tr => tr.language_code === 'en')!.common_name;
  // Two distinct general crops share the direct import key `ambiguousEnName`:
  // the species-linked German crop (via its English translation) and a free-text
  // crop with the English name (#3387 always creates a general crop for varieties).
  await apiRequest(page, 'POST', '/crops/', {
    name: ambiguousDeName,
    crop_species: ambiguousSpecies!.id,
    cultivation_types: ['pre_cultivation'],
  });
  await apiRequest(page, 'POST', '/crops/', {
    name: ambiguousEnName,
    cultivation_types: ['pre_cultivation'],
  });

  await page.goto('/app/planting-plans');
  await page.getByRole('button', { name: plantingPlans.import.action, exact: true }).first().click();

  const dialog = page.getByRole('dialog', { name: plantingPlans.import.title });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(plantingPlans.import.oldestFirstHint);
  await page.waitForTimeout(200);
  await page.screenshot({ path: info.outputPath('desktop-1440-import-select.png') });

  // Prepare CSV with:
  // - missing historical season 2025
  // - two rows with ambiguous crop `ambiguousEnName` (matches both general crops)
  // - equal bed names "Beet 1" under different parcels (Parzelle A vs Parzelle B)
  const csvContent = [
    'Saison,Standort,Parzelle,Beet,Kultur,Sorte,Anbauart,Geplantes Pflanz-/Saatdatum,Ist-Pflanz-/Saatdatum,Fläche (m²),Notizen',
    `2025,Nordhof,Parzelle A,Beet 1,${ambiguousEnName},,Vorkultur,,2025-05-10,6,Historischer Satz 1`,
    `2025,Nordhof,Parzelle B,Beet 1,${ambiguousEnName},,Vorkultur,,2025-05-12,6,Historischer Satz 2`,
    '2026,Nordhof,Parzelle A,Beet 1,Karotte,Napoli,Direktsaat,2026-04-15,,12,Frühjahr',
  ].join('\n');
  const csvPath = info.outputPath('onboarding-plans.csv');
  await writeFile(csvPath, csvContent, 'utf-8');

  await dialog.locator('input[type="file"]').setInputFiles(csvPath);

  // Preview shows missing season 2025 AND ambiguous reference `ambiguousEnName`
  await expect(dialog.getByText(`Kultur: ${ambiguousEnName}`, { exact: true })).toBeVisible();
  await expect(dialog.getByText('2025', { exact: true })).toBeVisible();
  await page.waitForTimeout(200);
  await page.screenshot({ path: info.outputPath('desktop-1440-import-preview-unresolved.png') });

  // Resolve ambiguous crop -> `ambiguousDeName` (applies to both rows!)
  await dialog.getByRole('combobox').first().click();
  await page.getByRole('option', { name: ambiguousDeName, exact: true }).click();

  // Confirm creating missing season 2025
  const confirmSeasonCheckbox = dialog.getByRole('checkbox');
  await expect(confirmSeasonCheckbox).toBeVisible();
  // Importing without the consent sends nothing and leads to the checkbox (#2711).
  await dialog.getByRole('button', { name: '3 importieren', exact: true }).click();
  await expect(confirmSeasonCheckbox).toBeFocused();
  await expect(confirmSeasonCheckbox).toHaveAttribute('aria-invalid', 'true');
  await expect(confirmSeasonCheckbox).toHaveAccessibleDescription(plantingPlans.import.confirmCreateSeasonsRequired);
  await page.screenshot({ path: info.outputPath('import-season-consent-error.png'), animations: 'disabled' });
  await confirmSeasonCheckbox.check();
  await expect(confirmSeasonCheckbox).toHaveAttribute('aria-invalid', 'false');

  // File row shows the chosen file name and the "Andere Datei" button (accessible name: "Andere Datei wählen").
  await expect(dialog.getByTestId('import-preview-file-name')).toHaveText('onboarding-plans.csv');
  const chooseAnotherBtn = dialog.getByRole('button', { name: plantingPlans.import.chooseAnotherFile, exact: true });
  await expect(chooseAnotherBtn).toHaveText(plantingPlans.import.chooseAnotherFileShort);

  const confirmBtn = dialog.getByRole('button', { name: '3 importieren', exact: true });
  await expect(confirmBtn).toBeEnabled();
  await page.waitForTimeout(200);
  await page.screenshot({ path: info.outputPath('desktop-1440-import-preview-ready.png') });

  await confirmBtn.click();
  await expect(dialog).toBeHidden();

  // Reload and verify persisted plans & created 2025 season via API + UI
  await page.reload();
  await expect(page.getByText('Karotte').first()).toBeVisible();

  const snapshot = await fetchSemanticPlans(page);
  expect(snapshot).toHaveLength(3);
  expect(snapshot.filter(p => p.season === '2025')).toHaveLength(2);
  expect(snapshot.filter(p => p.season === '2025').every(p => p.crop === ambiguousDeName && p.variety === '')).toBe(true);
  expect(snapshot.filter(p => p.season === '2025').map(p => p.parcel).sort()).toEqual(['Parzelle A', 'Parzelle B']);
  expect(snapshot.filter(p => p.season === '2025').every(p => p.planned_planting_date === null)).toBe(true);

  // Re-import same file with same resolution -> zero duplicates created
  await page.getByRole('button', { name: plantingPlans.import.action, exact: true }).first().click();
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type="file"]').setInputFiles(csvPath);
  await dialog.getByRole('combobox').first().click();
  await page.getByRole('option', { name: ambiguousDeName, exact: true }).click();
  await expect(dialog.getByText(/3 Duplikate/).first()).toBeVisible();
  await expect(dialog.getByRole('button', { name: '0 importieren', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toBeHidden();

  // Visual review screenshots across tablet & mobile breakpoints (portrait + landscape)
  for (const [label, size] of [
    ['tablet-1024', { width: 1024, height: 768 }],
    ['tablet-768', { width: 768, height: 1024 }],
    ['mobile-375', { width: 375, height: 800 }],
    ['mobile-landscape-667x375', { width: 667, height: 375 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath(`${label}-toolbar.png`) });
    await page.getByRole('button', { name: plantingPlans.import.action, exact: true }).first().click();
    await expect(dialog).toBeVisible();
    await page.waitForTimeout(200);
    await page.screenshot({ path: info.outputPath(`${label}-import-dialog.png`) });
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeHidden();
  }
});

test('roundtrips exported planting plans across all four formats (ODS, XLSX, CSV, JSON) into clean target projects', async ({
  page,
  request,
}, info) => {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-import-roundtrip', { loginAsAdmin: true });
  const season2027 = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2027-01-01',
    end_date: '2027-12-31',
  });
  const seeded = await seedAreasAndCrops(page);

  await apiRequest(page, 'POST', '/planting-plans/', {
    season: season2027.id,
    bed: seeded.bedA1.id,
    crop: seeded.carrot.id,
    cultivation_type: 'direct_sowing',
    planting_date: '2027-04-10',
    area_usage_sqm: '6.0',
    notes: 'Parzelle A Beet 1',
  });
  await apiRequest(page, 'POST', '/planting-plans/', {
    season: season2027.id,
    bed: seeded.bedB1.id,
    crop: seeded.tomatoCherry.id,
    cultivation_type: 'pre_cultivation',
    planting_date: '2027-05-20',
    area_usage_sqm: '12.0',
    notes: 'Parzelle B Beet 1',
  });

  await page.goto('/app/planting-plans');
  await expect(page.getByText('Karotte')).toBeVisible();
  const sourceSnapshot = await fetchSemanticPlans(page);
  expect(sourceSnapshot).toHaveLength(2);

  // Export in all four formats from the source project
  const downloadedPaths = new Map<FormatKey, string>();
  for (const format of ['ods', 'xlsx', 'csv', 'json'] as const) {
    const dl = await exportAllSeasonsPlans(page, format);
    expect(dl.suggestedFilename().endsWith(`.${format}`)).toBe(true);
    const savedPath = info.outputPath(`export.${format}`);
    await dl.saveAs(savedPath);
    downloadedPaths.set(format, savedPath);
  }

  // Import each format into a fresh project with the same areas & crops and verify semantic equality
  for (const format of ['ods', 'xlsx', 'csv', 'json'] as const) {
    const target = await switchToCleanTargetProject(page, `Roundtrip Target ${format.toUpperCase()}`);
    try {
      await page.getByRole('button', { name: plantingPlans.import.action, exact: true }).first().click();
      const dialog = page.getByRole('dialog', { name: plantingPlans.import.title });
      await expect(dialog).toBeVisible();
      await dialog.locator('input[type="file"]').setInputFiles(downloadedPaths.get(format)!);

      const confirmBtn = dialog.getByRole('button', { name: '2 importieren', exact: true });
      await expect(confirmBtn).toBeEnabled();
      await confirmBtn.click();
      await expect(dialog).toBeHidden();

      const targetSnapshot = await fetchSemanticPlans(page);
      expect(targetSnapshot, `roundtrip ${format}`).toEqual(sourceSnapshot);
    } finally {
      await apiRequest(page, 'DELETE', `/projects/${target.id}/`);
    }
  }
});

const templateName = (format: FormatKey) => crops.import.templateDownloads.buttonLabel
  .replace('{{format}}', crops.import.templateDownloads.formats[format]);

test('templates of each import are recognized by the other, which names the right page', async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-import-wrong-file', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  await seedAreasAndCrops(page);
  const formats = ['ods', 'xlsx', 'csv', 'json'] as const;

  const downloadTemplates = async (path: string, action: string, prefix: string) => {
    await page.goto(path);
    await page.getByRole('button', { name: action, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    const files: string[] = [];
    for (const format of formats) {
      const download = page.waitForEvent('download');
      await dialog.getByRole('button', { name: templateName(format), exact: true }).click();
      const file = info.outputPath(`${prefix}.${format}`);
      await (await download).saveAs(file);
      files.push(file);
    }
    return { dialog, files };
  };

  const areas = await downloadTemplates('/app/fields-beds', hierarchy.import.action, 'areas');
  const plans = await downloadTemplates('/app/planting-plans', plantingPlans.import.action, 'plans');
  for (const file of areas.files) {
    await plans.dialog.locator('input[type="file"]').setInputFiles(file);
    const alert = plans.dialog.getByRole('alert').filter({ hasText: plantingPlans.import.growingAreaFile.title });
    await expect(alert).toContainText(
      plantingPlans.import.growingAreaFile.hint.replace('{{page}}', navigation.fieldsAndBeds),
    );
    await expect(plans.dialog).not.toContainText('openfarmplanner.');
  }
  // A correct file can be chosen directly and replaces the message.
  await plans.dialog.locator('input[type="file"]').setInputFiles(plans.files[0]);
  await expect(plans.dialog.getByTestId('import-preview-file-name')).toBeVisible();
  await expect(plans.dialog).not.toContainText(plantingPlans.import.growingAreaFile.title);

  await page.goto('/app/fields-beds');
  await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
  const areaDialog = page.getByRole('dialog', { name: hierarchy.import.title });
  for (const file of plans.files) {
    await areaDialog.locator('input[type="file"]').setInputFiles(file);
    const alert = areaDialog.getByRole('alert').filter({ hasText: hierarchy.import.plantingPlanFile.title });
    await expect(alert).toContainText(
      hierarchy.import.plantingPlanFile.hint.replace('{{page}}', navigation.plantingPlans),
    );
    await expect(areaDialog.getByRole('button', { name: hierarchy.import.submit, exact: true })).toBeHidden();
  }
});
