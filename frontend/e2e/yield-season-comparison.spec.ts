import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject } from './utils';

/** The selected chips of a multi-select filter (#2216). */
const selectionOf = (scope: Locator | Page, label: string) => {
  const page = 'goto' in scope ? scope : scope.page();
  return scope.locator('.MuiAutocomplete-root')
    .filter({ has: page.getByRole('combobox', { name: label, exact: true }) })
    .locator('.MuiChip-root');
};

test.describe('forecast grouping', () => {
  test.use({ hasTouch: true });

  test('groups lettuce by crop and opens the variety breakdown on a phone', async ({ page, request }, info) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithDeterministicProject(page, request, 'yield-forecast-grouping-phone', {
      loginAsAdmin: true, demoProject: true, demoYear: 2026,
    });
    await page.goto('/app/yield-overview');
    const mobileLegend = page.getByTestId('yield-mobile-legend');
    const legendToggle = mobileLegend.getByRole('button', { name: /^Legende anzeigen \(\d+\)$/ });
    await expect(legendToggle).toHaveAttribute('aria-expanded', 'false');
    await legendToggle.tap();
    for (const name of ['Kopfsalat', 'Pflücksalat']) {
      await expect(mobileLegend.getByRole('button', { name: new RegExp(`^${name} [\\d,]+ kg$`) })).toHaveCount(1);
    }

    await page.getByRole('button', { name: 'Filter', exact: true }).tap();
    const sheet = page.getByRole('dialog', { name: 'Filter & Gruppierung' });
    const byCrop = sheet.getByRole('button', { name: 'Nach Kultur', exact: true });
    await expect(byCrop).toHaveAttribute('aria-pressed', 'true');
    await sheet.getByRole('combobox', { name: 'Kultur', exact: true }).tap();
    for (const name of ['Kopfsalat', 'Pflücksalat']) {
      const lettuce = page.getByRole('option', { name, exact: true });
      await expect(lettuce).toHaveCount(1);
      await lettuce.tap();
    }
    await sheet.getByRole('combobox', { name: 'Kultur', exact: true }).press('Escape');
    await sheet.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(sheet).toBeHidden();
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: info.outputPath('forecast-by-crop-phone.png'), animations: 'disabled' });

    await page.getByRole('button', { name: 'Filter (1)', exact: true }).tap();
    await sheet.getByRole('button', { name: 'Nach Sorte', exact: true }).tap();
    await sheet.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(mobileLegend.getByRole('button', { name: /^Pflücksalat \(Lollo Bionda\) [\d,]+ kg$/ })).toBeVisible();
    await expect(mobileLegend.getByRole('button', { name: /^Kopfsalat \(Maikönig\) [\d,]+ kg$/ })).toBeVisible();

    await page.getByRole('button', { name: 'Filter (1)', exact: true }).tap();
    const variety = sheet.getByRole('combobox', { name: 'Sorte', exact: true });
    await variety.tap();
    await page.getByRole('option', { name: 'Kopfsalat (Maikönig)', exact: true }).tap();
    await variety.press('Escape');
    await sheet.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Filter (2)', exact: true })).toBeVisible();

    const breakdown = page.locator('summary').filter({ hasText: 'Prognosedaten als Tabelle' });
    await breakdown.press('Enter');
    const table = page.getByRole('table');
    await expect(table.getByRole('rowheader', { name: 'Kopfsalat (Maikönig)', exact: true }).first()).toBeVisible();
    // A variety choice narrows its own crop only; the other selected crop keeps its rows.
    await expect(table.getByRole('rowheader', { name: 'Pflücksalat (Lollo Bionda)', exact: true }).first()).toBeVisible();
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: info.outputPath('forecast-by-variety-phone.png'), animations: 'disabled' });

    await page.getByRole('button', { name: 'Filter (2)', exact: true }).tap();
    await sheet.getByRole('button', { name: 'Nach Kultur', exact: true }).press('Enter');
    await expect(selectionOf(sheet, 'Sorte')).toHaveText(['Kopfsalat (Maikönig)']);
    await expect(selectionOf(sheet, 'Kultur')).toHaveText(['Kopfsalat', 'Pflücksalat']);
    await sheet.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(mobileLegend.getByRole('button', { name: /^Kopfsalat [\d,]+ kg$/ })).toHaveCount(1);
    await expectNoHorizontalPageOverflow(page);
  });

  test('keeps the mobile forecast chart-first with single-row controls, filter sheet, collapsible legend and Back closing (#2215)', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithDeterministicProject(page, request, 'yield-mobile-chart-first-2215', {
      loginAsAdmin: true, demoProject: true, demoYear: 2026,
    });
    // Navigate from dashboard so browser Back has a previous route to verify it does not leave too early.
    await page.goto('/app/dashboard');
    await page.goto('/app/yield-overview');
    const plot = page.getByTestId('yield-chart-plot');
    await expect(plot).toBeVisible();

    for (const viewport of [
      { width: 320, height: 800 },
      { width: 375, height: 800 },
      { width: 414, height: 800 },
      { width: 800, height: 375 },
    ]) {
      await page.setViewportSize(viewport);
      await expectNoHorizontalPageOverflow(page);
      const filterBtn = page.getByRole('button', { name: /^Filter/ });
      const weekBtn = page.getByRole('button', { name: 'Woche', exact: true });
      const monthBtn = page.getByRole('button', { name: 'Monat', exact: true });
      await expect(filterBtn).toBeVisible();
      await expect(weekBtn).toBeVisible();
      await expect(monthBtn).toBeVisible();
      // No dedicated crop/variety selects or grouping row on the main page.
      await expect(page.getByRole('combobox', { name: 'Kultur', exact: true })).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: 'Sorte', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Nach Kultur', exact: true })).toHaveCount(0);

      const filterBox = await filterBtn.boundingBox();
      const weekBox = await weekBtn.boundingBox();
      const monthBox = await monthBtn.boundingBox();
      expect(filterBox).not.toBeNull();
      expect(weekBox).not.toBeNull();
      expect(monthBox).not.toBeNull();
      // Filter and Week/Month sit on a single toolbar row.
      expect(Math.abs((filterBox?.y ?? 0) - (weekBox?.y ?? 0))).toBeLessThan(4);
      expect(Math.abs((weekBox?.y ?? 0) - (monthBox?.y ?? 0))).toBeLessThan(4);

      if (viewport.width === 375) {
        const plotBox = await plot.boundingBox();
        expect(plotBox).not.toBeNull();
        // Chart starts well above the fold even with 14+ series (was ~732 px before #2215).
        expect(plotBox?.y ?? 999).toBeLessThan(360);
        expect((plotBox?.y ?? 999) + (plotBox?.height ?? 999)).toBeLessThanOrEqual(800);
        expect(filterBox?.x ?? 0).toBeGreaterThanOrEqual(8);
      }
    }

    await page.setViewportSize({ width: 375, height: 800 });
    const plotBox = await plot.boundingBox();
    const mobileLegend = page.getByTestId('yield-mobile-legend');
    const legendBox = await mobileLegend.boundingBox();
    expect((legendBox?.y ?? 0)).toBeGreaterThanOrEqual((plotBox?.y ?? 0) + (plotBox?.height ?? 0));

    // Collapsible legend expands via touch and collapses via keyboard.
    const legendToggle = mobileLegend.getByRole('button', { name: /^Legende (?:anzeigen|ausblenden) \(\d+\)$/ });
    await expect(legendToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(legendToggle).toHaveText(/^Legende anzeigen \(\d+\)$/);
    await legendToggle.tap();
    await expect(legendToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(legendToggle).toHaveText(/^Legende ausblenden \(\d+\)$/);
    const firstSeriesButton = mobileLegend.getByRole('button', { name: /kg$/ }).first();
    await expect(firstSeriesButton).toBeVisible();
    await firstSeriesButton.tap();
    await expect(firstSeriesButton).toHaveAttribute('aria-pressed', 'true');
    await firstSeriesButton.tap();
    await expect(firstSeriesButton).toHaveAttribute('aria-pressed', 'false');
    await legendToggle.focus();
    await legendToggle.press('Enter');
    await expect(legendToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(legendToggle).toHaveText(/^Legende anzeigen \(\d+\)$/);

    // Filter sheet: Crop, Variety, separate Grouping, active count, Back/Escape closing, and reset preserving display settings.
    const filterButton = page.getByRole('button', { name: 'Filter', exact: true });
    await filterButton.tap();
    const sheet = page.getByRole('dialog', { name: 'Filter & Gruppierung' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('group', { name: 'Filter' })).toBeVisible();
    await expect(sheet.getByRole('group', { name: 'Gruppierung' })).toBeVisible();

    // Switching grouping does not add to active filter count.
    await sheet.getByRole('button', { name: 'Nach Sorte', exact: true }).tap();
    await expect(sheet.getByRole('button', { name: 'Filter zurücksetzen' })).toBeDisabled();

    // Pick Crop + Variety -> count becomes 2.
    await sheet.getByRole('combobox', { name: 'Kultur', exact: true }).tap();
    await page.getByRole('option', { name: 'Kopfsalat', exact: true }).tap();
    // Multi-select lists stay open for further choices until Escape (#2216).
    await sheet.getByRole('combobox', { name: 'Kultur', exact: true }).press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(selectionOf(sheet, 'Kultur')).toHaveText(['Kopfsalat']);
    await sheet.getByRole('combobox', { name: 'Sorte', exact: true }).tap();
    await page.getByRole('option', { name: 'Kopfsalat (Maikönig)', exact: true }).tap();
    await sheet.getByRole('combobox', { name: 'Sorte', exact: true }).press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(selectionOf(sheet, 'Sorte')).toHaveText(['Kopfsalat (Maikönig)']);

    // Browser Back closes the filter overlay without leaving /app/yield-overview.
    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/app\/yield-overview$/);
    const activeFilterButton = page.getByRole('button', { name: 'Filter (2)', exact: true });
    await expect(activeFilterButton).toBeVisible();

    // Toggle Month directly on the toolbar without altering active filter count or shifting controls.
    const beforePeriodBoxes = await Promise.all([
      activeFilterButton.boundingBox(),
      page.getByRole('button', { name: 'Woche', exact: true }).boundingBox(),
      page.getByRole('button', { name: 'Monat', exact: true }).boundingBox(),
    ]);
    await page.getByRole('button', { name: 'Monat', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Monat', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(activeFilterButton).toBeVisible();
    const afterPeriodBoxes = await Promise.all([
      activeFilterButton.boundingBox(),
      page.getByRole('button', { name: 'Woche', exact: true }).boundingBox(),
      page.getByRole('button', { name: 'Monat', exact: true }).boundingBox(),
    ]);
    expect(afterPeriodBoxes).toEqual(beforePeriodBoxes);

    // Reopen, reset data filters -> preserves Grouping (Nach Sorte) and Period (Monat), Escape closes.
    await activeFilterButton.tap();
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Filter zurücksetzen' }).tap();
    await expect(sheet.getByRole('button', { name: 'Nach Sorte', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('button', { name: 'Filter', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Monat', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // Warning remains discoverable and actionable after clearing filters.
    await expect(page.getByRole('button', { name: '1 ohne Prognose' })).toBeVisible();

    // Resizing to desktop preserves display settings and restores direct desktop controls.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole('combobox', { name: 'Kultur', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Nach Sorte', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Monat', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });
});

test('keeps the forecast toolbar in place when the grouping changes', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'yield-forecast-grouping-toolbar', {
    loginAsAdmin: true, demoProject: true, demoYear: 2026,
  });
  await page.goto('/app/yield-overview');
  const byCrop = page.getByRole('button', { name: 'Nach Kultur', exact: true });
  const byVariety = page.getByRole('button', { name: 'Nach Sorte', exact: true });
  const controls = [
    page.getByRole('combobox', { name: 'Kultur', exact: true }),
    page.getByRole('combobox', { name: 'Sorte', exact: true }),
    byCrop,
    byVariety,
    page.getByRole('button', { name: 'Woche', exact: true }),
    page.getByRole('button', { name: 'Monat', exact: true }),
  ];
  await expect(byCrop).toHaveAttribute('aria-pressed', 'true');
  const boxes = async () => Promise.all(controls.map(async control => {
    await expect(control).toBeEnabled();
    return control.boundingBox();
  }));
  const initial = await boxes();
  const centers = initial.map(box => (box?.y ?? 0) + (box?.height ?? 0) / 2);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(4);

  for (const toggle of [byVariety, byCrop, byVariety, byCrop]) {
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(await boxes()).toEqual(initial);
  }
});

test('filters the forecast by several crops, a growing area and a harvest period and resets to the whole season (#2216)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'yield-forecast-filters-2216', {
    loginAsAdmin: true, demoProject: true, demoYear: 2026,
  });
  await page.goto('/app/yield-overview');
  const main = page.getByRole('main');
  const legendEntry = (name: string) => main.getByRole('button', { name, exact: true });
  await expect(legendEntry('Zucchini 1.512 kg')).toBeVisible();

  const crops = page.getByRole('combobox', { name: 'Kultur', exact: true });
  await crops.click();
  await page.getByRole('option', { name: 'Pflücksalat', exact: true }).click();
  await crops.fill('kohlr');
  await expect(page.getByRole('option')).toHaveText(['Kohlrabi']);
  await page.getByRole('option', { name: 'Kohlrabi', exact: true }).click();
  await crops.press('Escape');
  await expect(selectionOf(page, 'Kultur')).toHaveText(['Kohlrabi']);
  await expect(page.locator('.MuiAutocomplete-root').filter({ has: crops })).toContainText('+1');
  await expect(legendEntry('Kohlrabi 336 kg')).toBeVisible();
  await expect(legendEntry('Pflücksalat 51 kg')).toBeVisible();
  await expect(legendEntry('Zucchini 1.512 kg')).toHaveCount(0);

  // The area filters cascade: a location keeps its parcels' and beds' plans, a bed only its own.
  await page.getByRole('button', { name: 'Weitere Filter', exact: true }).click();
  await page.getByRole('combobox', { name: 'Standort', exact: true }).click();
  await page.getByRole('option', { name: 'Hofgarten', exact: true }).click();
  await expect(legendEntry('Pflücksalat 51 kg')).toBeVisible();
  await expect(legendEntry('Kohlrabi 336 kg')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Parzelle', exact: true }).click();
  await expect(page.getByRole('option')).toHaveText(['Alle Parzellen', 'Folientunnel Süd', 'Frühbeete Nord']);
  await page.getByRole('option', { name: 'Frühbeete Nord', exact: true }).click();
  await page.getByRole('combobox', { name: 'Beet', exact: true }).click();
  await page.getByRole('option', { name: 'Salat 1', exact: true }).click();
  await expect(legendEntry('Pflücksalat 34 kg')).toBeVisible();

  // A harvest period keeps only its own harvest days; an invalid one is explained and ignored.
  const from = page.getByRole('textbox', { name: 'Ernte ab', exact: true });
  const until = page.getByRole('textbox', { name: 'Ernte bis', exact: true });
  await from.fill('2026-10-01');
  await expect(legendEntry('Pflücksalat 17 kg')).toBeVisible();
  await until.fill('2026-09-01');
  await expect(page.getByText('Das Ende liegt vor dem Beginn.', { exact: true })).toBeVisible();
  await expect(legendEntry('Pflücksalat 34 kg')).toBeVisible();
  await until.fill('2026-12-31');
  await expect(legendEntry('Pflücksalat 17 kg')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weitere Filter (4)', exact: true })).toBeVisible();

  // Grouping and Week/Month are display settings: the filtered total stays.
  await page.getByRole('button', { name: 'Nach Sorte', exact: true }).click();
  await expect(main.getByRole('button', { name: /^Pflücksalat \(.+\) [\d,]+ kg$/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Nach Kultur', exact: true }).click();
  await page.getByRole('button', { name: 'Monat', exact: true }).click();
  await expect(legendEntry('Pflücksalat 17 kg')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weitere Filter (4)', exact: true })).toBeVisible();

  // A period without harvest days is a valid zero, not a missing forecast.
  await from.fill('2026-01-01');
  await until.fill('2026-02-01');
  await expect(page.getByText('Kein Ertrag in diesem Zeitraum erwartet', { exact: true })).toBeVisible();
  await until.fill('2026-12-31');
  await expect(legendEntry('Pflücksalat 34 kg')).toBeVisible();

  // The filters survive resizing to the phone layouts and back.
  for (const [width, height] of [[375, 800], [800, 375], [1024, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    if (width < 900) {
      await expect(page.getByRole('button', { name: 'Filter (5)', exact: true })).toBeVisible();
      const active = page.getByRole('group', { name: 'Aktive Filter' });
      await expect(active.getByRole('button', { name: / entfernen$/ })).toHaveCount(5);
      await expect(active.getByText('Beet: Salat 1', { exact: true })).toBeVisible();
      if (width === 375) {
        await page.getByRole('button', { name: 'Filter (5)', exact: true }).click();
        const sheet = page.getByRole('dialog', { name: 'Filter & Gruppierung' });
        await expect(sheet.getByRole('combobox', { name: 'Beet', exact: true })).toHaveText('Salat 1');
        await expect(sheet.getByRole('textbox', { name: 'Ernte bis', exact: true })).toHaveValue('2026-12-31');
        await page.screenshot({ path: test.info().outputPath('yield-forecast-filter-sheet-375x800.png') });
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
      }
    } else {
      await expect(page.getByRole('button', { name: 'Weitere Filter (4)', exact: true })).toBeVisible();
    }
    await expectNoHorizontalPageOverflow(page);
    if (width === 1440) {
      const [crop, reset] = await Promise.all([
        page.getByRole('combobox', { name: 'Kultur', exact: true }).boundingBox(),
        page.getByRole('button', { name: 'Filter zurücksetzen', exact: true }).boundingBox(),
      ]);
      // The first toolbar row keeps its controls, the reset action included, on one line.
      expect(Math.abs((crop?.y ?? 0) - (reset?.y ?? 999))).toBeLessThan(24);
    }
    await page.screenshot({ path: test.info().outputPath(`yield-forecast-filters-${width}x${height}.png`) });
  }
  // The desktop toolbar shows the first chip and the number of further selections.
  await expect(selectionOf(page, 'Kultur')).toHaveText(['Kohlrabi']);
  await expect(page.locator('.MuiAutocomplete-root').filter({ hasText: 'Kohlrabi' })).toContainText('+1');
  await expect(legendEntry('Pflücksalat 34 kg')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Beet', exact: true })).toHaveText('Salat 1');
  await expect(page.getByRole('button', { name: 'Monat', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Filter zurücksetzen', exact: true }).click();
  await expect(legendEntry('Zucchini 1.512 kg')).toBeVisible();
  await expect(selectionOf(page, 'Kultur')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Weitere Filter', exact: true })).toBeVisible();
  await expect(from).toHaveValue('');
  await expect(until).toHaveValue('');
  await expect(page.getByRole('combobox', { name: 'Standort', exact: true })).toHaveText('Alle Standorte');
  await expect(page.getByRole('button', { name: 'Monat', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Filter zurücksetzen', exact: true })).toHaveCount(0);
});

test('offers guidance when a season has no planting plans or recorded harvests', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'yield-comparison-empty-catalog', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  await page.goto('/app/yield-overview');
  const topbar = page.getByTestId('topbar-workspace-controls');
  await topbar.getByRole('button', { name: 'Saisonen vergleichen' }).click();

  await expect(page.getByText('Lege einen Anbauplan an oder erfasse eine Ernte, um eine Kultur über mehrere Saisonen zu vergleichen.'))
    .toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

async function compareCrop(page: Page, crop: string) {
  await page.goto('/app/yield-overview');
  const topbar = page.getByTestId('topbar-workspace-controls');
  await expect(topbar.getByRole('button', { name: 'Prognosekalender' })).toHaveAttribute('aria-pressed', 'true');
  const compare = topbar.getByRole('button', { name: 'Saisonen vergleichen' });
  await compare.click();
  await expect(compare).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('table', { name: 'Alle Kulturen' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Saisonen' })).toHaveText('Letzte 3 Saisonen');
  await page.getByRole('combobox', { name: 'Saisonen' }).click();
  await page.getByRole('option', { name: 'Alle Saisonen', exact: true }).click();
  const viewport = page.viewportSize();
  const isCompact = viewport !== null && (viewport.width < 600 || (viewport.width <= 900 && viewport.height <= 500));
  if (isCompact) {
    await page.getByRole('button', { name: /^Filter/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Filter' });
    await sheet.getByRole('combobox', { name: 'Kultur' }).click();
    await page.getByRole('option', {
      name: crop === 'Tomate (Roma)' ? 'Tomate' : crop, exact: true,
    }).click();
    await sheet.getByRole('combobox', { name: 'Kultur' }).press('Escape');
    if (crop === 'Tomate (Roma)') {
      await sheet.getByRole('combobox', { name: 'Sorte' }).click();
      await page.getByRole('option', { name: crop, exact: true }).click();
    }
    await sheet.getByRole('button', { name: 'Schließen', exact: true }).click();
    await expect(sheet).toBeHidden();
  } else {
    await page.getByRole('combobox', { name: 'Kultur' }).click();
    await page.getByRole('option', {
      name: crop === 'Tomate (Roma)' ? 'Tomate' : crop, exact: true,
    }).click();
    await page.getByRole('combobox', { name: 'Kultur' }).press('Escape');
    if (crop === 'Tomate (Roma)') {
      await page.getByRole('button', { name: 'Weitere Filter' }).click();
      await page.getByRole('combobox', { name: 'Sorte' }).click();
      await page.getByRole('option', { name: crop, exact: true }).click();
    }
  }
  return page.getByRole('table', { name: crop });
}

test('compares measured yields and exposes a table and actual date deviations with the keyboard', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'season-yield-compare-desktop', {
    loginAsAdmin: true, demoProject: true, demoYear: 2026,
  });
  const results = await compareCrop(page, 'Kartoffel');
  await expect(results.getByText('Ertragsprognose', { exact: true })).toBeVisible();
  await expect(results.getByText('88,5 kg', { exact: true })).toBeVisible();
  await expect(results.getByText('91,75 kg', { exact: true })).toBeVisible();
  await expect(results.getByText('Nicht erfasst', { exact: true })).toHaveCount(3);

  const group = page.getByRole('figure', { name: 'Erntemengen nach Saison' });
  const values = group.getByRole('button', { name: /^Ertrag für 2026/ });
  await page.mouse.move(0, 0);
  await values.press('Enter');
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip.getByText('Erntemenge · 88,5 kg', { exact: true })).toBeVisible();
  await values.press('Escape');
  await expect(tooltip).toHaveCount(0);

  await results.locator('summary[aria-label="Termine und Beobachtungen · 2026"]').press('Enter');
  await expect(results.getByRole('heading', { name: 'Termine in der Anbausaison' })).toBeVisible();
  await expect(results.getByText('2 Tage später', { exact: true }).first()).toBeVisible();
  await expect(results.getByRole('heading', { name: 'Ertrag pro m² beernteter Fläche' })).toBeVisible();
  await expect(results.getByText(/16,5 m².*2,83 kg\/m²/)).toBeVisible();

  const forecast = page.getByTestId('topbar-workspace-controls').getByRole('button', { name: 'Prognosekalender' });
  await forecast.press('Enter');
  await expect(forecast).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Monat', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Monat', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await expect(page.getByRole('heading', { name: 'Ertragsverteilung' })).toBeVisible();
  await expect(page.getByRole('main').getByText(/Prognose aus den Anbauplänen der aktiven Saison/)).toHaveCount(0);
  const help = page.getByRole('button', { name: 'Hilfe zu Ertragsübersicht öffnen' });
  await help.press('Enter');
  await expect(page.getByText('Hilfe: Ertragsübersicht', { exact: true })).toBeVisible();
  await expect(page.getByText(/Ertrag pro m².*geplanten Fläche.*berechneten Pflanzenzahl.*Erntezeitraums/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeFocused();

  const segment = page.getByTestId('yield-chart-plot').getByRole('button', { name: /^Kartoffel,.*kg$/ }).first();
  await segment.press('Space');
  await expect(page.getByRole('tooltip').getByText('Erwarteter Ertrag', { exact: false })).toBeVisible();
});

test('combines searchable crop groups and preserves season and site filters when switching views', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'yield-comparison-filter-groups', {
    loginAsAdmin: true, demoProject: true, demoYear: 2026,
  });
  await apiRequest(page, 'POST', '/locations/', { name: 'Standort ohne Anbau' });
  await page.goto('/app/yield-overview');
  const topbar = page.getByTestId('topbar-workspace-controls');
  await topbar.getByRole('button', { name: 'Saisonen vergleichen' }).click();
  await expect(page.getByRole('table', { name: 'Alle Kulturen' }).locator('th[scope="row"]')).toHaveCount(3);
  await expect(page.getByText('Summe aus 3 Saisonen')).toBeVisible();
  const chart = page.getByRole('figure', { name: 'Erntemengen nach Saison' });
  const seasonBars = chart.getByRole('button', { name: /^Ertrag für / });
  await expect(seasonBars).toHaveCount(3);
  const matrix = page.getByRole('table', { name: 'Ertrag pro m² nach Kultur' });
  for (const [index, year] of ['2025', '2026', '2027'].entries()) {
    await expect(seasonBars.nth(index)).toHaveAccessibleName(new RegExp(`^Ertrag für ${year}`));
    await expect(matrix.getByRole('columnheader').nth(index + 1)).toContainText(year);
  }
  await seasonBars.first().focus();
  await page.keyboard.press('Tab');
  await expect(seasonBars.nth(1)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(seasonBars.last()).toBeFocused();
  const potatoRow = matrix.getByRole('row', { name: /^Kartoffel/ });
  await expect(potatoRow.getByText('Nicht erfasst', { exact: true })).toHaveCount(2);
  await page.getByRole('combobox', { name: 'Saisonen' }).click();
  await page.getByRole('option', { name: 'Letzte 5 Saisonen', exact: true }).click();
  await expect(potatoRow.getByText('2024 → 2026')).toBeVisible();
  await expect(potatoRow.getByText('Nicht erfasst', { exact: true })).toHaveCount(3);
  const trend = matrix.getByRole('button', { name: 'Entwicklung', exact: true });
  await trend.click();
  await expect(matrix.getByRole('columnheader', { name: 'Entwicklung' })).toHaveAttribute('aria-sort', 'descending');
  await expect(matrix.locator('tbody tr').first()).toContainText('Kartoffel');
  const potato = potatoRow.getByRole('button', { name: 'Kartoffel', exact: true });
  await potato.press('Enter');
  const drilldown = page.getByRole('dialog', { name: 'Kartoffel' });
  await expect(drilldown.getByText('88,5 kg', { exact: true })).toBeVisible();
  await drilldown.locator('summary[aria-label="Termine und Beobachtungen · 2026"]').press('Enter');
  await expect(drilldown.getByRole('heading', { name: 'Termine in der Anbausaison' })).toBeVisible();
  await expect(drilldown.getByRole('link').first()).toHaveAttribute('href', /^\/app\/planting-plans\/\d+$/);
  await page.keyboard.press('Escape');
  await expect(drilldown).toBeHidden();
  await expect(potato).toBeFocused();
  const crops = page.getByRole('combobox', { name: 'Kultur' });
  await crops.fill('kartoff');
  await crops.press('ArrowDown');
  await crops.press('Enter');
  await expect(page.getByRole('table', { name: 'Kartoffel' })).toBeVisible();
  await crops.fill('roma tom');
  await page.getByRole('option', { name: 'Tomate', exact: true }).click();
  await crops.press('Escape');
  await expect(page.getByRole('table', { name: 'Ausgewählte Kulturen' })).toBeVisible();
  await expect(page.getByRole('meter', { name: 'Kulturen mit erfasster Ernte' })).toHaveAttribute('aria-valuetext', '2 von 2');
  await page.getByRole('combobox', { name: 'Standort' }).click();
  await page.getByRole('option', { name: 'Hofgarten', exact: true }).click();
  await page.getByRole('combobox', { name: 'Saisonen' }).click();
  await page.getByRole('option', { name: 'Letzte 5 Saisonen', exact: true }).click();
  await topbar.getByRole('button', { name: 'Prognosekalender' }).click();
  await topbar.getByRole('button', { name: 'Saisonen vergleichen' }).click();
  await expect(page.getByRole('combobox', { name: 'Standort' })).toHaveText('Hofgarten');
  await expect(page.getByRole('combobox', { name: 'Saisonen' })).toHaveText('Letzte 5 Saisonen');
  await expect(page.getByRole('table', { name: 'Ausgewählte Kulturen' })).toBeVisible();
  for (const [width, height] of [[375, 800], [800, 375], [768, 900], [1024, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await expectNoHorizontalPageOverflow(page);
    if (width === 375) {
      const region = page.getByRole('region', { name: 'Ertrag pro m² nach Kultur' });
      await expect.poll(() => region.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    }
    await page.screenshot({ path: test.info().outputPath(`yield-comparison-filters-${width}.png`) });
  }
  await page.getByRole('combobox', { name: 'Standort' }).click();
  await page.getByRole('option', { name: 'Standort ohne Anbau', exact: true }).click();
  await expect(chart.getByText('Für diese Auswahl sind keine Erntemengen oder Prognosen verfügbar.')).toBeVisible();
  await expect(chart.getByRole('button')).toHaveCount(0);

  // "Reset filters" clears the data filters, keeps the season window and moves no earlier control.
  const reset = page.getByRole('button', { name: 'Filter zurücksetzen', exact: true });
  const controls = [
    page.getByRole('combobox', { name: 'Standort' }),
    page.getByRole('combobox', { name: 'Saisonen' }),
    page.getByRole('button', { name: 'Weitere Filter' }),
  ];
  const positions = () => Promise.all(controls.map(control => control.boundingBox()));
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(reset).toBeVisible();
    // The navigation animates to its width for this breakpoint; measure once it has arrived.
    if (width >= 900) {
      await expect.poll(async () => (await page.locator('aside').first().boundingBox())?.width)
        .toBe(width >= 1200 ? 240 : 64);
    }
    await expectNoHorizontalPageOverflow(page);
    const filtered = await positions();
    await page.screenshot({ path: test.info().outputPath(`yield-comparison-reset-${width}.png`) });
    await reset.click();
    await expect(reset).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Saisonen' })).toHaveText('Letzte 5 Saisonen');
    await expect(page.getByRole('table', { name: 'Alle Kulturen' })).toBeVisible();
    expect(await positions()).toEqual(filtered);
    await page.getByRole('combobox', { name: 'Standort' }).click();
    await page.getByRole('option', { name: 'Hofgarten', exact: true }).click();
  }
});

test.describe('touch comparison', () => {
  test.use({ hasTouch: true });

  test('opens forecast diagnostics by touch and returns to the warning when closed', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithDeterministicProject(page, request, 'yield-forecast-warning-touch', {
      loginAsAdmin: true, demoProject: true, demoYear: 2026,
    });
    await page.goto('/app/yield-overview');

    const warning = page.getByRole('button', { name: '1 ohne Prognose' });
    await expect(warning).toHaveAttribute('aria-expanded', 'false');
    await warning.tap();
    const details = page.getByRole('dialog', { name: 'Anbauplan ohne Prognose (1)' });
    await expect(details).toBeInViewport({ ratio: 1 });
    await expect(details).toHaveClass(/MuiDialog-paperFullScreen/);
    const plan = details.getByRole('link');
    await expect(plan).toHaveAttribute('href', /^\/app\/planting-plans\/\d+$/);
    await details.getByRole('button', { name: 'Schließen' }).tap();
    await expect(warning).toHaveAttribute('aria-expanded', 'false');
    await expect(details).toBeHidden();

    await page.setViewportSize({ width: 800, height: 375 });
    await warning.tap();
    await expect(details).toBeInViewport({ ratio: 1 });
    await expect(details).toHaveClass(/MuiDialog-paperFullScreen/);
    await plan.tap();
    await expect(page).toHaveURL(/\/app\/planting-plans\/\d+$/);
  });

  test('shows separate unit groups, estimated weight, unassigned harvest and losses', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithDeterministicProject(page, request, 'season-yield-compare-touch', {
      loginAsAdmin: true, demoProject: true, demoYear: 2026,
    });
    const results = await compareCrop(page, 'Tomate (Roma)');
    const summary = page.getByRole('main').locator('dl').filter({ hasText: 'Erfasste Erntemenge' });
    await expect(page.getByTestId('topbar-workspace-row').getByRole('button', { name: 'Saisonen vergleichen' })).toBeVisible();
    await expect(results.getByText('15,8 kg + 8 Stück', { exact: true })).toBeVisible();
    await expect(summary.getByText('15,8 kg + 8 Stück', { exact: true })).toBeVisible();
    await expect(results.getByText('0,88 kg geschätzt', { exact: true })).toBeVisible();
    await expect(results.getByText('3 kg ohne Zuordnung', { exact: true })).toBeVisible();
    const chart = page.getByRole('figure', { name: 'Erntemengen nach Saison' });
    const unit = chart.getByRole('combobox', { name: 'Einheit' });
    const current = chart.getByRole('button', { name: /^Ertrag für 2026/ });
    const tooltip = page.getByRole('tooltip');
    await current.tap();
    await expect(tooltip.getByText('Erntemenge · 15,8 kg · Teilwert', { exact: true })).toBeVisible();
    await expect(tooltip.getByText('Geschätztes Gewicht · 0,88 kg', { exact: true })).toBeVisible();
    await unit.tap();
    await page.getByRole('option', { name: 'Stück', exact: true }).tap();
    await expect(chart.getByText('Prognose nur in kg', { exact: true })).toBeVisible();
    await current.tap();
    await expect(tooltip.getByText(/^Erntemenge · 8 Stück/)).toBeVisible();
    await chart.getByRole('button', { name: /^Ertrag für 2025/ }).tap();
    await expect(tooltip.getByText('Erntemenge · Nicht erfasst', { exact: true })).toBeVisible();

    await results.locator('summary').first().tap();
    await expect(results.getByRole('heading', { name: 'Ausfälle', exact: true })).toBeVisible();
    await expect(results.getByText(/Totalausfall.*Krankheit/)).toBeVisible();
    expect(await results.evaluate(table => table.scrollWidth <= table.clientWidth + 1)).toBeTruthy();

    const sheet = page.getByRole('dialog', { name: 'Filter' });
    await page.getByRole('button', { name: 'Filter (2)', exact: true }).tap();
    await sheet.getByRole('combobox', { name: 'Standort' }).tap();
    await page.getByRole('option', { name: 'Hofgarten', exact: true }).tap();
    await expect(sheet.getByRole('combobox', { name: 'Standort' })).toHaveText('Hofgarten');
    await sheet.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('button', { name: 'Filter (3)', exact: true })).toBeVisible();
    await expect(results.getByText(/Anteile ohne Flächenzuordnung ausgeblendet/).first()).toBeVisible();
    await expect(summary.getByText('12,8 kg + 8 Stück', { exact: true })).toBeVisible();
    await expect(summary.getByText('Anteile ohne Flächenzuordnung ausgeblendet (2 Ernten)')).toBeVisible();
    await expect(unit).toHaveText('Stück');
    await expect(results.getByText('3 kg ohne Zuordnung', { exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Filter (3)', exact: true }).tap();
    await sheet.getByRole('combobox', { name: 'Standort' }).tap();
    await page.getByRole('option', { name: 'Alle Standorte', exact: true }).tap();
    await sheet.getByRole('button', { name: 'Kulturauswahl leeren' }).tap();
    await sheet.getByRole('combobox', { name: 'Kultur' }).tap();
    await page.getByRole('option', { name: 'Kartoffel', exact: true }).tap();
    await sheet.getByRole('combobox', { name: 'Kultur' }).press('Escape');
    await sheet.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(sheet).toBeHidden();
    await page.getByRole('figure').getByRole('button', { name: /^Ertrag für 2026/ }).tap();
    await expect(page.getByRole('tooltip').getByText('Erntemenge · 88,5 kg', { exact: true })).toBeVisible();
  });
});
