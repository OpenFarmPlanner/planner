import { expect, test, type Download, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';
import crops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import hierarchy from '../src/i18n/locales/de/hierarchy.json' with { type: 'json' };

test.use({ serviceWorkers: 'block' });

const FORMAT_RADIO_LABELS = {
  ods: crops.export.formatOds,
  xlsx: crops.export.formatXlsx,
  csv: crops.export.formatCsv,
  json: crops.export.formatJson,
} as const;

type FormatKey = keyof typeof FORMAT_RADIO_LABELS;

const defaultLocationLine = (name: string) => hierarchy.import.replaceDefaultLocation.replace('{{name}}', name);

interface ExportedAreaSnapshot {
  type: 'location' | 'field' | 'bed';
  location: string;
  field: string | null;
  bed: string | null;
  length_m: number | null;
  width_m: number | null;
  area_sqm: number | null;
  light_condition: string | null;
  soil_moisture: string | null;
  irrigation: string | null;
  soil_type: string | null;
  cultivation_environment: string | null;
  exposure: string | null;
  address: string;
  description: string;
  latitude: number | null;
  longitude: number | null;
  soil_description: string;
  wind_exposure: string;
  water_supply: string;
  notes: string;
  layout: { x: number; y: number; runs_across_parcel?: boolean } | null;
}

async function seedRichHierarchy(page: Page) {
  const initialLocations = await apiRequest<{ results: Array<{ id: number }> }>(
    page,
    'GET',
    '/locations/?page_size=1000',
  );
  const loc1 = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Nordhof · Süd',
    length_m: 120.5,
    width_m: 80.25,
    light_condition: 'sunny',
    soil_moisture: 'normal',
    soil_type: 'loam',
    exposure: 'south',
    address: 'Gartenweg 7\n80331 München',
    description: 'Hauptfläche mit Hecke',
    latitude: 48.137,
    longitude: 11.576,
    soil_description: 'Tiefgründig, humos',
    wind_exposure: 'Westwind',
    water_supply: 'Brunnen',
    notes: 'Zeile 1; mit, Komma & "Zitat"\nZeile 2',
  });
  const loc2 = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Außenfläche Ost',
    irrigation: 'unavailable',
  });
  const fieldA = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: loc1.id,
    name: 'Schlag A',
    length_m: 40.5,
    width_m: 15.2,
    cultivation_environment: 'polytunnel',
    irrigation: 'available',
    soil_description: 'Humusreich',
    notes: 'Folientunnel Ost',
  });
  const fieldB = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: loc1.id,
    name: 'Schlag B',
    area_sqm: '120.5',
    cultivation_environment: 'open_field',
    soil_type: 'sand',
  });
  const bedA1 = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: fieldA.id,
    name: 'Beet 1',
    length_m: 12.5,
    width_m: 1.2,
    soil_moisture: 'moist',
    notes: 'Notiz A1\nZeile 2',
  });
  const bedB1 = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: fieldB.id,
    name: 'Beet 1',
    light_condition: 'partial_shade',
    irrigation: 'unavailable',
  });
  await apiRequest(page, 'PUT', `/locations/${loc1.id}/layouts/`, {
    location_boundary: { x: 15, y: 25 },
    field_layouts: [{ field: fieldA.id, x: 30, y: 45 }],
    bed_layouts: [{ bed: bedA1.id, x: 12.5, y: 24, runs_across_parcel: true }],
  });
  for (const loc of initialLocations.results) {
    await apiRequest(page, 'DELETE', `/locations/${loc.id}/`);
  }
  return { loc1, loc2, fieldA, fieldB, bedA1, bedB1 };
}

async function fetchSemanticSnapshot(page: Page): Promise<ExportedAreaSnapshot[]> {
  const [locs, flds, beds] = await Promise.all([
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/locations/?page_size=1000'),
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/fields/?page_size=1000'),
    apiRequest<{ results: Array<Record<string, unknown>> }>(page, 'GET', '/beds/?page_size=1000'),
  ]);
  const locById = new Map<number, Record<string, unknown>>();
  const fldById = new Map<number, Record<string, unknown>>();
  for (const l of locs.results) locById.set(Number(l.id), l);
  for (const f of flds.results) fldById.set(Number(f.id), f);

  const fieldLayouts = new Map<number, { x: number; y: number }>();
  const bedLayouts = new Map<number, { x: number; y: number; runs_across_parcel: boolean }>();
  const boundaries = new Map<number, { x: number; y: number } | null>();
  for (const l of locs.results) {
    const id = Number(l.id);
    const lay = await apiRequest<{
      location_boundary: { x: number; y: number } | null;
      field_layouts: Array<{ field: number; x: number; y: number }>;
      bed_layouts: Array<{ bed: number; x: number; y: number; runs_across_parcel: boolean }>;
    }>(page, 'GET', `/locations/${id}/layouts/`);
    boundaries.set(id, lay.location_boundary);
    for (const fl of lay.field_layouts) fieldLayouts.set(fl.field, { x: fl.x, y: fl.y });
    for (const bl of lay.bed_layouts) {
      bedLayouts.set(bl.bed, { x: bl.x, y: bl.y, runs_across_parcel: bl.runs_across_parcel });
    }
  }

  const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const optStr = (v: unknown) => (typeof v === 'string' && v ? v : null);

  const items: ExportedAreaSnapshot[] = [];
  for (const l of locs.results) {
    items.push({
      type: 'location',
      location: str(l.name),
      field: null,
      bed: null,
      length_m: num(l.length_m),
      width_m: num(l.width_m),
      area_sqm: num(l.area_sqm),
      light_condition: optStr(l.light_condition),
      soil_moisture: optStr(l.soil_moisture),
      irrigation: optStr(l.irrigation),
      soil_type: optStr(l.soil_type),
      cultivation_environment: null,
      exposure: optStr(l.exposure),
      address: str(l.address),
      description: str(l.description),
      latitude: num(l.latitude),
      longitude: num(l.longitude),
      soil_description: str(l.soil_description),
      wind_exposure: str(l.wind_exposure),
      water_supply: str(l.water_supply),
      notes: str(l.notes),
      layout: boundaries.get(Number(l.id)) ?? null,
    });
  }
  for (const f of flds.results) {
    const loc = locById.get(Number(f.location));
    items.push({
      type: 'field',
      location: str(loc?.name),
      field: str(f.name),
      bed: null,
      length_m: num(f.length_m),
      width_m: num(f.width_m),
      area_sqm: num(f.area_sqm),
      light_condition: optStr(f.light_condition),
      soil_moisture: optStr(f.soil_moisture),
      irrigation: optStr(f.irrigation),
      soil_type: optStr(f.soil_type),
      cultivation_environment: optStr(f.cultivation_environment),
      exposure: null,
      address: '',
      description: '',
      latitude: null,
      longitude: null,
      soil_description: str(f.soil_description),
      wind_exposure: str(f.wind_exposure),
      water_supply: str(f.water_supply),
      notes: str(f.notes),
      layout: fieldLayouts.get(Number(f.id)) ?? null,
    });
  }
  for (const b of beds.results) {
    const fld = fldById.get(Number(b.field));
    const loc = fld ? locById.get(Number(fld.location)) : undefined;
    items.push({
      type: 'bed',
      location: str(loc?.name),
      field: str(fld?.name),
      bed: str(b.name),
      length_m: num(b.length_m),
      width_m: num(b.width_m),
      area_sqm: num(b.area_sqm),
      light_condition: optStr(b.light_condition),
      soil_moisture: optStr(b.soil_moisture),
      irrigation: optStr(b.irrigation),
      soil_type: optStr(b.soil_type),
      cultivation_environment: null,
      exposure: null,
      address: '',
      description: '',
      latitude: null,
      longitude: null,
      soil_description: str(b.soil_description),
      wind_exposure: str(b.wind_exposure),
      water_supply: str(b.water_supply),
      notes: str(b.notes),
      layout: bedLayouts.get(Number(b.id)) ?? null,
    });
  }
  return items.sort((a, b) =>
    `${a.type}|${a.location}|${a.field ?? ''}|${a.bed ?? ''}`.localeCompare(
      `${b.type}|${b.location}|${b.field ?? ''}|${b.bed ?? ''}`,
    ),
  );
}

async function exportGrowingAreas(page: Page, format: FormatKey): Promise<Download> {
  await page.getByRole('button', { name: 'Tabelle exportieren', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Tabelle exportieren' });
  await dialog.getByRole('radio', { name: 'Alle Datensätze dieser Tabelle' }).check();
  await dialog.getByRole('radio', { name: FORMAT_RADIO_LABELS[format] }).check();
  const downloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Exportieren', exact: true }).click();
  const download = await downloadPromise;
  await expect(dialog).toBeHidden();
  return download;
}

async function createEmptyTargetProject(page: Page, name: string) {
  const target = await apiRequest<{ id: number; slug: string }>(page, 'POST', '/projects/', {
    name,
    default_bed_length_m: 25,
    default_bed_width_m: 1.5,
  });
  await apiRequest(page, 'POST', '/projects-switch/', { project_id: target.id });
  await page.evaluate((id) => localStorage.setItem('activeProjectId', String(id)), target.id);
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01',
    end_date: '2026-12-31',
  });
  await page.evaluate(
    ([projectId, seasonId]) => localStorage.setItem(`activeSeasonId:${projectId}`, String(seasonId)),
    [target.id, season.id] as const,
  );
  await page.goto('/app/fields-beds');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('activeProjectId'))).toBe(String(target.id));
  return { ...target, name };
}

async function saveDownload(download: Download, targetPath: string): Promise<string> {
  await download.saveAs(targetPath);
  return targetPath;
}

test('visible ODS export -> upload -> preview -> import -> reload -> re-export roundtrip and visual check', async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'area-import-ods', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  await seedRichHierarchy(page);
  await page.goto('/app/fields-beds');
  await expect(page.getByText('Nordhof · Süd')).toBeVisible();

  const sourceSnapshot = await fetchSemanticSnapshot(page);
  const firstOds = await exportGrowingAreas(page, 'ods');
  expect(firstOds.suggestedFilename()).toMatch(/\.ods$/);
  const firstOdsPath = await saveDownload(firstOds, info.outputPath(`first-${firstOds.suggestedFilename()}`));

  const target = await createEmptyTargetProject(page, 'ODS Import Target');
  try {
    await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
    const importDialog = page.getByRole('dialog', { name: hierarchy.import.title });
    await expect(importDialog).toBeVisible();
    await expect(importDialog).toContainText('ODS Import Target');
    await expect(importDialog).toContainText('2026');
    await page.waitForTimeout(250);
    await page.screenshot({ path: info.outputPath('desktop-1440-import-select.png') });

    // Upload the real exported ODS file.
    await importDialog.locator('input[type="file"]').setInputFiles(firstOdsPath);
    await expect(importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true })).toBeEnabled();
    await expect(importDialog.getByRole('checkbox', { name: defaultLocationLine(target.name) })).toBeChecked();
    await page.screenshot({ path: info.outputPath('desktop-1440-import-preview.png') });

    // Apply atomically.
    await importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true }).click();
    await expect(importDialog).toBeHidden();

    // Reload and verify persistence of full hierarchy (including repeated bed names).
    await page.reload();
    await expect(page.getByText('Nordhof · Süd')).toBeVisible();
    await expect(page.getByText('Außenfläche Ost')).toBeVisible();

    // The target project's untouched, auto-created location was replaced, so the complete snapshot matches (#2639).
    const targetSnapshot = await fetchSemanticSnapshot(page);
    expect(targetSnapshot).toEqual(sourceSnapshot);

    // Export again from target as ODS and reimport unchanged -> 0 new, all skipped!
    const secondOds = await exportGrowingAreas(page, 'ods');
    const secondOdsPath = await saveDownload(secondOds, info.outputPath(`second-${secondOds.suggestedFilename()}`));
    await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
    await importDialog.locator('input[type="file"]').setInputFiles(secondOdsPath);
    await expect(importDialog).toContainText(hierarchy.import.nothingToCreate);
    await expect(importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true })).toBeDisabled();
    await importDialog.getByRole('button', { name: 'Abbrechen' }).click();

    // Capture visual review screenshots at 1024, 768 (desktop toolbar) and 375 + phone landscape 667x375 (mobile menu).
    for (const [label, size] of [
      ['tablet-1024', { width: 1024, height: 768 }],
      ['tablet-768', { width: 768, height: 1024 }],
    ] as const) {
      await page.setViewportSize(size);
      await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
      await expect(importDialog).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({ path: info.outputPath(`${label}-import-select.png`) });
      await importDialog.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(importDialog).toBeHidden();
    }

    for (const [label, size] of [
      ['mobile-375', { width: 375, height: 800 }],
      ['mobile-landscape-667x375', { width: 667, height: 375 }],
    ] as const) {
      await page.setViewportSize(size);
      await page.getByRole('button', { name: 'Arbeitsbereichsmenü' }).click();
      await page.getByRole('menuitem', { name: hierarchy.import.action }).click();
      await expect(importDialog).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({ path: info.outputPath(`${label}-import-select.png`) });
      await importDialog.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(importDialog).toBeHidden();
    }
  } finally {
    await resetE2EScenario(request, target.slug);
  }
});

for (const format of ['xlsx', 'csv', 'json'] as const) {
  test(`real ${format.toUpperCase()} export -> import into empty target -> re-export semantic roundtrip`, async ({
    page,
    request,
  }, info) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, `area-roundtrip-${format}`, { loginAsAdmin: true });
    await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
    await seedRichHierarchy(page);
    await page.goto('/app/fields-beds');
    await expect(page.getByText('Nordhof · Süd')).toBeVisible();

    const sourceSnapshot = await fetchSemanticSnapshot(page);
    const exported = await exportGrowingAreas(page, format);
    expect(exported.suggestedFilename()).toMatch(new RegExp(`\\.${format}$`));
    const exportedPath = await saveDownload(exported, info.outputPath(`export-${exported.suggestedFilename()}`));

    const target = await createEmptyTargetProject(page, `Target ${format.toUpperCase()}`);
    try {
      await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
      const importDialog = page.getByRole('dialog', { name: hierarchy.import.title });
      await importDialog.locator('input[type="file"]').setInputFiles(exportedPath);
      await expect(importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true })).toBeEnabled();
      await importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true }).click();
      await expect(importDialog).toBeHidden();

      await page.reload();
      await expect(page.getByText('Nordhof · Süd')).toBeVisible();

      const targetSnapshot = await fetchSemanticSnapshot(page);
      expect(targetSnapshot).toEqual(sourceSnapshot);

      // Re-export from target and verify JSON / tabular reimport is an exact no-op.
      const reexported = await exportGrowingAreas(page, format);
      const reexportedPath = await saveDownload(
        reexported,
        info.outputPath(`reexport-${reexported.suggestedFilename()}`),
      );
      if (format === 'json') {
        const doc1 = JSON.parse(await readFile(exportedPath, 'utf8'));
        const doc2 = JSON.parse(await readFile(reexportedPath, 'utf8'));
        expect(doc2.format).toBe(doc1.format);
        expect(doc2.schema_version).toBe(1);
      }
      await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
      await importDialog.locator('input[type="file"]').setInputFiles(reexportedPath);
      await expect(importDialog).toContainText(hierarchy.import.nothingToCreate);
    } finally {
      await resetE2EScenario(request, target.slug);
    }
  });
}

test('all four downloadable templates (ODS, XLSX, CSV, JSON) import cleanly into an empty project', async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'area-templates-e2e', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  await page.goto('/app/fields-beds');

  const templateButtons: ReadonlyArray<[FormatKey, string]> = [
    ['ods', hierarchy.import.templates.ods],
    ['xlsx', hierarchy.import.templates.xlsx],
    ['csv', hierarchy.import.templates.csv],
    ['json', hierarchy.import.templates.json],
  ];

  for (const [format, buttonLabel] of templateButtons) {
    const target = await createEmptyTargetProject(page, `Template ${format.toUpperCase()}`);
    try {
      await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
      const importDialog = page.getByRole('dialog', { name: hierarchy.import.title });
      const dlPromise = page.waitForEvent('download');
      await importDialog.getByRole('button', { name: buttonLabel, exact: true }).click();
      const dl = await dlPromise;
      expect(dl.suggestedFilename()).toMatch(new RegExp(`\\.${format}$`));
      const path = await saveDownload(dl, info.outputPath(`template-${dl.suggestedFilename()}`));

      await importDialog.locator('input[type="file"]').setInputFiles(path);
      await expect(importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true })).toBeEnabled();
      await importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true }).click();
      await expect(importDialog).toBeHidden();
      await expect(page.getByText(hierarchy.import.template.locationName)).toBeVisible();
    } finally {
      await resetE2EScenario(request, target.slug);
    }
  }
});

const SMALL_IMPORT_FILE = {
  name: 'standorte.json',
  mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify({
    format: 'openfarmplanner.growing_areas',
    schema_version: 1,
    areas: [
      { type: 'location', name: 'Nordhof' },
      { type: 'location', name: 'Südhof' },
      { type: 'field', location: 'Nordhof', name: 'Schlag A' },
    ],
  })),
};

async function locationNames(page: Page): Promise<string[]> {
  const locations = await apiRequest<{ results: Array<{ name: string }> }>(page, 'GET', '/locations/?page_size=1000');
  return locations.results.map(location => location.name).sort();
}

test('the untouched default location is replaced by default, kept when the box is unchecked, and leaves no stale state', async ({
  page,
  request,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'area-import-replace-default', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });

  const kept = await createEmptyTargetProject(page, 'Hof Behalten');
  const replaced = await createEmptyTargetProject(page, 'Hof Ersetzen');
  try {
    // Unchecking the box keeps the automatically created location next to the imported ones.
    await apiRequest(page, 'POST', '/projects-switch/', { project_id: kept.id });
    await page.evaluate((id) => localStorage.setItem('activeProjectId', String(id)), kept.id);
    await page.goto('/app/fields-beds');
    await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
    let importDialog = page.getByRole('dialog', { name: hierarchy.import.title });
    await importDialog.locator('input[type="file"]').setInputFiles(SMALL_IMPORT_FILE);
    let checkbox = importDialog.getByRole('checkbox', { name: defaultLocationLine(kept.name) });
    await expect(checkbox).toBeChecked();
    await checkbox.focus();
    await page.keyboard.press('Space');
    await expect(checkbox).not.toBeChecked();
    await importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true }).click();
    await expect(importDialog).toBeHidden();
    await page.reload();
    expect(await locationNames(page)).toEqual(['Hof Behalten', 'Nordhof', 'Südhof']);

    // With the box checked the location is replaced and nothing persisted still points to it.
    await apiRequest(page, 'POST', '/projects-switch/', { project_id: replaced.id });
    await page.evaluate((id) => localStorage.setItem('activeProjectId', String(id)), replaced.id);
    await page.goto('/app/fields-beds');
    const [defaultLocation] = (await apiRequest<{ results: Array<{ id: number }> }>(
      page, 'GET', '/locations/?page_size=1000',
    )).results;
    await page.evaluate(([projectId, locationId]) => {
      sessionStorage.setItem(`graphicalLocation.${projectId}`, String(locationId));
      sessionStorage.setItem('hierarchyExpanded.fieldsBedsHierarchy', JSON.stringify([`location-${locationId}`]));
    }, [replaced.id, defaultLocation.id] as const);
    await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
    importDialog = page.getByRole('dialog', { name: hierarchy.import.title });
    await importDialog.locator('input[type="file"]').setInputFiles(SMALL_IMPORT_FILE);
    checkbox = importDialog.getByRole('checkbox', { name: defaultLocationLine(replaced.name) });
    await expect(checkbox).toBeChecked();
    await page.screenshot({ path: info.outputPath('desktop-1440-replace-default-preview.png') });
    await importDialog.getByRole('button', { name: hierarchy.import.submit, exact: true }).click();
    await expect(importDialog).toBeHidden();

    expect(await page.evaluate((projectId) => sessionStorage.getItem(`graphicalLocation.${projectId}`), replaced.id))
      .toBeNull();
    expect(await page.evaluate(() => sessionStorage.getItem('hierarchyExpanded.fieldsBedsHierarchy') ?? '[]'))
      .not.toContain(`location-${defaultLocation.id}"`);
    await page.reload();
    await expect(page.getByText('Nordhof')).toBeVisible();
    expect(await locationNames(page)).toEqual(['Nordhof', 'Südhof']);

    // The same file again creates no duplicates and does not show the line again.
    await page.getByRole('button', { name: hierarchy.import.action, exact: true }).click();
    await importDialog.locator('input[type="file"]').setInputFiles(SMALL_IMPORT_FILE);
    await expect(importDialog).toContainText(hierarchy.import.nothingToCreate);
    await expect(importDialog.getByRole('checkbox')).toHaveCount(0);
    await importDialog.getByRole('button', { name: 'Abbrechen' }).click();
    expect(await locationNames(page)).toEqual(['Nordhof', 'Südhof']);
  } finally {
    await resetE2EScenario(request, kept.slug);
    await resetE2EScenario(request, replaced.slug);
  }
});

test('the replace line stays usable at 375 px', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'area-import-replace-mobile', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const target = await createEmptyTargetProject(page, 'Hof Sonnenacker mit einem langen Namen');
  try {
    await page.getByRole('button', { name: 'Arbeitsbereichsmenü' }).click();
    await page.getByRole('menuitem', { name: hierarchy.import.action }).click();
    const importDialog = page.getByRole('dialog', { name: hierarchy.import.title });
    await importDialog.locator('input[type="file"]').setInputFiles(SMALL_IMPORT_FILE);
    const checkbox = importDialog.getByRole('checkbox', { name: defaultLocationLine(target.name) });
    await expect(checkbox).toBeChecked();
    await expect(checkbox).toBeInViewport();
    const box = await importDialog.boundingBox();
    const line = await checkbox.boundingBox();
    expect(box && line && line.x >= box.x && line.x + line.width <= box.x + box.width).toBe(true);
    await page.screenshot({ path: info.outputPath('mobile-375-replace-default-preview.png') });
  } finally {
    await resetE2EScenario(request, target.slug);
  }
});
