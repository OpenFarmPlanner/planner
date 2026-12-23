import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

test.use({ serviceWorkers: 'block' });

const LANGUAGES = ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl'] as const;
const FORMATS = ['ods', 'xlsx', 'csv', 'json'] as const;

type Language = (typeof LANGUAGES)[number];
type Format = (typeof FORMATS)[number];

interface Locale {
  crops: typeof import('../src/i18n/locales/de/crops.json');
  hierarchy: typeof import('../src/i18n/locales/de/hierarchy.json');
  navigation: typeof import('../src/i18n/locales/de/navigation.json');
  plantingPlans: typeof import('../src/i18n/locales/de/plantingPlans.json');
}

const readLocale = (language: Language): Locale => Object.fromEntries(
  ['crops', 'hierarchy', 'navigation', 'plantingPlans'].map(namespace => [
    namespace,
    JSON.parse(readFileSync(new URL(`../src/i18n/locales/${language}/${namespace}.json`, import.meta.url), 'utf-8')),
  ]),
) as unknown as Locale;

/** Downloads the dialog's template and hands it straight back to the same dialog. */
async function chooseTemplate(
  page: Page, dialog: Locator, locale: Locale, format: Format, path: (name: string) => string,
): Promise<void> {
  const { buttonLabel, formats } = locale.crops.import.templateDownloads;
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: buttonLabel.replace('{{format}}', formats[format]), exact: true }).click();
  const file = path(`${(await download).suggestedFilename()}`);
  await (await download).saveAs(file);
  await dialog.locator('input[type="file"]').setInputFiles(file);
}

async function openPlantingPlanImport(page: Page, locale: Locale): Promise<Locator> {
  await page.goto('/app/planting-plans');
  await page.getByRole('button', { name: locale.plantingPlans.import.action, exact: true }).first().click();
  return page.getByRole('dialog', { name: locale.plantingPlans.import.dialogTitle, exact: true });
}

// German covers every file format; each other language runs once.
const CASES: ReadonlyArray<readonly [Language, Format]> = [
  ...FORMATS.map(format => ['de', format] as const),
  ...LANGUAGES.filter(language => language !== 'de').map(
    (language, index) => [language, FORMATS[index % FORMATS.length]] as const,
  ),
];

for (const [language, format] of CASES) {
  test(`${language} ${format}: the three import templates fit together (#2939)`, async ({ page, request }, info) => {
    const locale = readLocale(language);
    const outputPath = (name: string) => info.outputPath(name);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, `template-chain-${language}-${format}`, { loginAsAdmin: true });
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
    await page.evaluate(code => {
      localStorage.setItem('ui.language', code);
      localStorage.setItem('ui.language.pendingChoice', code);
    }, language);

    // Without the areas and crops every row is open, none is faulty.
    let plans = await openPlantingPlanImport(page, locale);
    await chooseTemplate(page, plans, locale, format, outputPath);
    const openLabel = locale.plantingPlans.import.summary.open.replace('{{count}}', '3');
    await expect(plans.getByText(openLabel, { exact: true })).toBeVisible();
    await expect(plans.locator('.MuiAlert-standardError')).toHaveCount(0);

    await page.goto('/app/fields-beds');
    await page.getByRole('button', { name: locale.hierarchy.import.action, exact: true }).click();
    const areas = page.getByRole('dialog', { name: locale.hierarchy.import.title, exact: true });
    await chooseTemplate(page, areas, locale, format, outputPath);
    await areas.getByRole('button', { name: locale.hierarchy.import.submit, exact: true }).click();
    await expect(areas).toBeHidden();

    await page.goto('/app/crops');
    await page.getByRole('button', { name: locale.navigation.cropActions.openImportExport, exact: true }).click();
    await page.getByRole('menuitem', { name: locale.crops.import.menuLabel, exact: true }).click();
    const crops = page.getByRole('dialog', { name: locale.crops.import.selectFileTitle, exact: true });
    // The crop template comes as ODS or Excel only.
    await chooseTemplate(page, crops, locale, format === 'xlsx' ? 'xlsx' : 'ods', outputPath);
    const applied = page.waitForResponse(response => response.url().includes('/crops/import/apply/'));
    await page.getByRole('dialog').getByRole('button', { name: locale.crops.import.start, exact: true }).click();
    expect(((await (await applied).json()) as { errors: unknown[] }).errors).toEqual([]);

    plans = await openPlantingPlanImport(page, locale);
    const preview = page.waitForResponse(response => response.url().includes('/planting-plan-imports/preview/'));
    await chooseTemplate(page, plans, locale, format, outputPath);
    const body = await (await preview).json() as { summary: Record<string, number> };
    expect(body.summary).toMatchObject({ create: 3, error: 0, open_assignment_rows: 0, duplicate: 0 });
    await plans.getByRole('checkbox', { name: locale.plantingPlans.import.confirmCreateSeasons, exact: true }).check();
    await plans.getByRole('button', {
      name: locale.plantingPlans.import.confirmImport_other.replace('{{count}}', '3'), exact: true,
    }).click();
    await expect(plans).toBeHidden();
    const saved = await apiRequest<{ count: number }>(page, 'GET', '/planting-plans/?all_seasons=1');
    expect(saved.count).toBe(3);
  });
}
