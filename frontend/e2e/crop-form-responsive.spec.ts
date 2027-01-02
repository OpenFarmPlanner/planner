import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, expectNoHorizontalElementOverflow, loginWithDeterministicProject, waitForPageStable } from './utils';
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import frAuth from '../src/i18n/locales/fr/auth.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/crops.json' with { type: 'json' };
import frSuppliers from '../src/i18n/locales/fr/suppliers.json' with { type: 'json' };

async function openCreateCropDialog(page: Page): Promise<Locator> {
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);
  await page.getByRole('button', { name: 'Kultur hinzufügen', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Kultur hinzufügen' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function selectSupplierOfferAction(page: Page, supplierName: string, actionLabel: string) {
  const offer = page.getByRole('listitem').filter({ has: page.getByText(supplierName, { exact: true }) });
  await offer.getByRole('button').click();
  await page.getByRole('menuitem', { name: actionLabel, exact: true }).click();
}

async function inputBox(input: Locator) {
  const box = await input.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** The outlined field around an input: inputs of Autocomplete and TextField sit at different paddings. */
async function fieldBox(input: Locator) {
  return inputBox(input.locator('xpath=ancestor::div[contains(@class, "MuiInputBase-root")][1]'));
}

async function expectFloatingLabel(input: Locator) {
  const label = input.locator('xpath=ancestor::div[contains(@class, "MuiFormControl-root")][1]/label');
  const labelBox = await inputBox(label);
  const valueBox = await inputBox(input);
  expect(labelBox.y + labelBox.height).toBeLessThan(valueBox.y + valueBox.height / 2);
  expect(await label.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
}

test.describe('crop create dialog responsive identity row', () => {
  test.beforeEach(async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `crop-form-responsive-${testInfo.workerIndex}`);
  });

  test('stacks name and variety at 375px', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const dialog = await openCreateCropDialog(page);

    const nameBox = await inputBox(dialog.getByLabel(/^Name/));
    const varietyBox = await inputBox(dialog.getByLabel('Sorte (optional)'));
    const checkbox = dialog.getByRole('checkbox', { name: 'Werte auch als allgemeine Kulturwerte übernehmen' });

    expect(varietyBox.y).toBeGreaterThan(nameBox.y + nameBox.height);
    await expect(checkbox).toBeDisabled();
  });

  test('places name and variety in one row and the Latin name under More details on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 900 });
    const dialog = await openCreateCropDialog(page);

    const nameBox = await fieldBox(dialog.getByLabel(/^Name/));
    const varietyBox = await fieldBox(dialog.getByLabel('Sorte (optional)'));
    await dialog.getByRole('button', { name: 'Weitere Angaben', exact: true }).click();
    const botanicalBox = await fieldBox(dialog.getByLabel('Lateinischer Name'));
    const tagsBox = await fieldBox(dialog.getByRole('combobox', { name: 'Tags' }));
    const checkbox = dialog.getByRole('checkbox', { name: 'Werte auch als allgemeine Kulturwerte übernehmen' });

    expect(Math.abs(nameBox.y - varietyBox.y)).toBeLessThan(4);
    expect(Math.abs(nameBox.width - varietyBox.width)).toBeLessThan(4);
    expect(botanicalBox.y).toBeGreaterThan(nameBox.y + nameBox.height);
    await expectOneRow([botanicalBox, tagsBox]);
    await expect(checkbox).toBeDisabled();

    // On a tablet the empty field's label would run under its info button.
    await page.setViewportSize({ width: 768, height: 900 });
    await expectFloatingLabel(dialog.getByRole('textbox', { name: '1000-Korn-Gewicht (g)', exact: true }));

    await dialog.getByLabel('Sorte (optional)').fill('Nantaise');
    await expect(checkbox).toBeEnabled();
  });
});

async function openEditCropDialog(page: Page): Promise<Locator> {
  const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    project: projectId,
    name: 'Kompaktsalat',
    botanical_name: 'Lactuca sativa',
    cultivation_types: ['pre_cultivation', 'direct_sowing'],
    growth_duration_days: 60,
    propagation_duration_days: 28,
  });
  await page.goto(`/app/crops?cropId=${crop.id}&action=edit`);
  const dialog = page.getByRole('dialog', { name: 'Kultur bearbeiten' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function expectOneRow(boxes: Array<{ y: number }>) {
  for (const box of boxes.slice(1)) {
    expect(Math.abs(box.y - boxes[0].y)).toBeLessThan(4);
  }
}

test('edits and reloads the perennial harvest window by keyboard on a phone', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'perennial-crop-annual-harvest', { loginAsAdmin: true });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Testapfel', life_cycle: 'perennial', standing_time_years: 20,
    growth_duration_days: 760, harvest_duration_days: 44,
  });
  const detailUrl = `/app/crops?cropId=${crop.id}`;
  const sections = page.getByTestId('crop-detail-sections');
  await page.goto(detailUrl);
  await expect(sections.getByText('Wachstumsdauer (Tage)', { exact: true })).toBeVisible();
  await expect(sections.getByText('Erntedauer (Tage)', { exact: true })).toBeVisible();
  await page.goto(`${detailUrl}&action=edit`);
  const dialog = page.getByRole('dialog', { name: 'Kultur bearbeiten' });
  const start = dialog.getByRole('textbox', { name: 'Jährlicher Erntebeginn', exact: true });
  const end = dialog.getByRole('textbox', { name: 'Jährliches Ernteende', exact: true });
  const delay = dialog.getByRole('spinbutton', { name: 'Jahre bis zur ersten Ernte', exact: true });
  await expect(dialog.getByLabel('Wachstumsdauer (Tage)', { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel('Erntedauer (Tage)', { exact: true })).toHaveCount(0);
  const lifeCycle = dialog.getByRole('combobox', { name: 'Lebensdauer', exact: true });
  await expect(dialog.getByRole('combobox', { name: 'Planungsart', exact: true })).toHaveCount(0);
  const singleTab = dialog.getByRole('tab', { name: 'Satzkultur', exact: true });
  const perennialTab = dialog.getByRole('tab', { name: 'Dauerkultur Standard', exact: true });
  const standingTime = dialog.getByRole('spinbutton', { name: 'Standzeit (Jahre)', exact: true });
  await expect(perennialTab).toHaveAttribute('aria-selected', 'true');
  await perennialTab.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(singleTab).toHaveAttribute('aria-selected', 'true');
  await expect(standingTime).toHaveCount(0);
  await expect(start).toHaveCount(0);
  await expect(dialog.getByLabel('Wachstumsdauer (Tage)', { exact: true })).toHaveValue('760');
  // Switching tabs never changes the default.
  await expect(perennialTab).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(perennialTab).toHaveAttribute('aria-selected', 'true');
  await expect(standingTime).toHaveValue('20');
  await expect(standingTime).toHaveAccessibleDescription('');
  for (const label of [de.annualHarvest.start, de.annualHarvest.end, de.annualHarvest.delay]) {
    await expect(dialog.getByRole('button', {
      name: de.form.fieldInfoAriaLabel.replace('{{field}}', label), exact: true,
    })).toHaveCount(0);
  }
  const standingHelp = dialog.getByRole('button', {
    name: de.form.fieldInfoAriaLabel.replace('{{field}}', de.siteHealth.fields.standing_time_years), exact: true,
  });
  await standingTime.focus();
  await page.keyboard.press('Tab');
  await expect(standingHelp).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tooltip')).toHaveText(de.siteHealth.standingTimeHelp);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toBeHidden();
  await standingTime.fill('0');
  await expect(standingTime).toHaveAccessibleDescription(de.siteHealth.standingTimeRequired);
  await standingTime.fill('20');
  await expect(standingTime).toHaveAccessibleDescription('');
  await lifeCycle.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('phone-life-cycle-and-standing-time.png'), animations: 'disabled' });
  await start.focus();
  await page.keyboard.type('15.12.');
  await expect(end).toHaveAccessibleDescription(de.annualHarvest.missingEnd);
  await end.fill('30.02.');
  await expect(end).toHaveAccessibleDescription(de.annualHarvest.invalidDate);
  await expect(start).toHaveAttribute('aria-invalid', 'false');
  const endPicker = dialog.getByRole('button', { name: de.annualHarvest.openEndPicker });
  await endPicker.press('Enter');
  const picker = page.getByRole('dialog', { name: de.annualHarvest.openEndPicker });
  const month = picker.getByRole('combobox', { name: de.annualHarvest.pickerMonth });
  await expect(month).toBeFocused();
  await month.selectOption('2');
  await page.screenshot({ path: info.outputPath('phone-yearless-harvest-picker.png'), animations: 'disabled' });
  await page.keyboard.press('Tab');
  await expect(picker.getByRole('button', { name: '1. Februar', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(picker.getByRole('button', { name: '8. Februar', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(picker.getByRole('button', { name: '29. Februar' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();
  await expect(endPicker).toBeFocused();
  await expect(end).toHaveValue('29.02.');
  await delay.focus();
  await page.keyboard.type('-1');
  await expect(dialog.getByText('Gib eine ganze Zahl ab 0 ein.')).toBeVisible();
  await delay.clear();
  await page.keyboard.type('2');
  await expectFloatingLabel(delay);
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).toBeHidden();

  const saved = await apiRequest(page, 'GET', `/crops/${crop.id}/`);
  expect(saved).toMatchObject({ annual_harvest_window: '12-15/02-29', first_harvest_delay_years: 2 });
  await page.goto(detailUrl);
  await expect(sections.getByText('Jährliches Erntefenster', { exact: true })).toBeVisible();
  await expect(sections.getByText('Wachstumsdauer (Tage)', { exact: true })).toHaveCount(0);
  await page.goto(`${detailUrl}&action=edit`);
  await expect(start).toHaveValue('15.12.');
  await expect(end).toHaveValue('29.02.');
  await expect(delay).toHaveValue('2');

  await start.fill('01.12.');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await apiRequest(page, 'GET', `/crops/${crop.id}/`)).toMatchObject({
    annual_harvest_window: '12-01/02-29', first_harvest_delay_years: 2,
  });
});

test.describe('French perennial timing', () => {
  test.use({ hasTouch: true });

  for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
    test(`keeps the labels and touch picker reachable at ${viewport.width}px`, async ({ page, request }, info) => {
      await page.setViewportSize(viewport);
      await loginWithDeterministicProject(page, request, `perennial-timing-fr-${viewport.width}`, { loginAsAdmin: true });
      const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
        name: 'Pommier de test', life_cycle: 'perennial', standing_time_years: 20,
        annual_harvest_window: '04-01/12-15', first_harvest_delay_years: 0,
      });
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
      await page.evaluate(() => {
        localStorage.setItem('ui.language', 'fr');
        localStorage.setItem('ui.language.pendingChoice', 'fr');
      });
      await page.goto(`/app/crops?cropId=${crop.id}&action=edit`);
      const standingHelp = page.getByRole('button', {
        name: fr.form.fieldInfoAriaLabel.replace('{{field}}', fr.siteHealth.fields.standing_time_years), exact: true,
      });
      await standingHelp.tap();
      await expect(page.getByRole('tooltip')).toHaveText(fr.siteHealth.standingTimeHelp);
      await page.screenshot({ path: info.outputPath(`standing-time-help-fr-${viewport.width}.png`), animations: 'disabled' });
      await standingHelp.tap();
      await expect(page.getByRole('tooltip')).toBeHidden();
      const delay = page.getByRole('spinbutton', { name: fr.annualHarvest.delay });
      const start = page.getByRole('textbox', { name: fr.annualHarvest.start });
      const end = page.getByRole('textbox', { name: fr.annualHarvest.end });
      await expect(start).toHaveValue('01/04');
      await expect(end).toHaveValue('15/12');
      await expect(delay).toHaveValue('0');
      await expectFloatingLabel(delay);
      await delay.clear();
      await start.focus();
      await expectFloatingLabel(delay);
      await expectFloatingLabel(start);
      await expectFloatingLabel(end);
      await delay.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`perennial-timing-fr-${viewport.width}.png`), animations: 'disabled' });

      await page.getByRole('button', { name: fr.annualHarvest.openStartPicker }).tap();
      const picker = page.getByRole('dialog', { name: fr.annualHarvest.openStartPicker });
      await expect(picker.getByRole('combobox', { name: fr.annualHarvest.pickerMonth })).toHaveValue('4');
      const day = picker.getByRole('button', { name: '30 avril', exact: true });
      await expect(day).toBeInViewport();
      await page.screenshot({ path: info.outputPath(`harvest-picker-fr-${viewport.width}.png`), animations: 'disabled' });
      await day.tap();
      await expect(start).toHaveValue('30/04');
    });
  }
});

test.describe('crop edit dialog compact layout', () => {
  test.beforeEach(async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `crop-form-compact-${testInfo.workerIndex}`);
  });

  test('opens full screen with one column at 375px', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const dialog = await openEditCropDialog(page);

    const paperBox = await inputBox(dialog);
    expect(paperBox.width).toBeGreaterThanOrEqual(374);
    expect(paperBox.height).toBeGreaterThanOrEqual(799);

    const nameBox = await inputBox(dialog.getByLabel(/^Name/));
    const botanicalBox = await inputBox(dialog.getByLabel('Lateinischer Name'));
    expect(botanicalBox.y).toBeGreaterThan(nameBox.y + nameBox.height);
    const propagation = await fieldBox(dialog.getByLabel('Anzuchtdauer (Tage)', { exact: true }));
    const planting = await fieldBox(dialog.getByLabel('Pflanzung: Wachstumsdauer (Tage)', { exact: true }));
    const growth = await fieldBox(dialog.getByLabel('Direktsaat: Wachstumsdauer (Tage)', { exact: true }));
    const harvest = await fieldBox(dialog.getByLabel('Erntedauer (Tage)', { exact: true }));
    expect(planting.y).toBeGreaterThan(propagation.y + propagation.height);
    expect(growth.y).toBeGreaterThan(planting.y + planting.height);
    expect(harvest.y).toBeGreaterThan(growth.y + growth.height);
    expect(propagation.width).toBeCloseTo(harvest.width, 0);
    await expect(dialog.getByRole('button', { name: /Speichern/ })).toBeInViewport();
  });

  test('lays out full rows of three fields on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openEditCropDialog(page);

    // md width and a fixed height of the viewport minus the dialog margins.
    const paperBox = await inputBox(dialog);
    expect(paperBox.width).toBeLessThanOrEqual(900);
    expect(Math.abs(paperBox.height - (900 - 64))).toBeLessThan(2);

    const nameBox = await fieldBox(dialog.getByLabel(/^Name/));
    const botanicalBox = await fieldBox(dialog.getByLabel('Lateinischer Name'));
    const tagsBox = await fieldBox(dialog.getByRole('combobox', { name: 'Tags' }));
    // The filled Latin name opens its section, where Tags take the other two columns.
    expect(botanicalBox.y).toBeGreaterThan(nameBox.y + nameBox.height);
    await expectOneRow([botanicalBox, tagsBox]);
    expect(tagsBox.width).toBeGreaterThan(botanicalBox.width * 2 - 2);
    // Compact fields: the small MUI field height.
    expect(nameBox.height).toBeLessThan(48);

    // Cultivation type and propagation duration share one row above the tabs;
    // one growth duration per type and the harvest duration share one row inside the Satzkultur tab below.
    const cultivationBox = await fieldBox(dialog.getByRole('combobox', { name: 'Anbauart' }));
    const propagationBox = await fieldBox(dialog.getByLabel('Anzuchtdauer (Tage)', { exact: true }));
    const growthBox = await fieldBox(dialog.getByLabel('Pflanzung: Wachstumsdauer (Tage)', { exact: true }));
    const sowingGrowthBox = await fieldBox(dialog.getByLabel('Direktsaat: Wachstumsdauer (Tage)', { exact: true }));
    const harvestBox = await fieldBox(dialog.getByLabel('Erntedauer (Tage)', { exact: true }));
    await expectOneRow([cultivationBox, propagationBox]);
    expect(cultivationBox.x).toBeLessThan(propagationBox.x);
    await expectOneRow([growthBox, sowingGrowthBox, harvestBox]);
    expect(growthBox.y).toBeGreaterThan(propagationBox.y + propagationBox.height);
    expect(growthBox.x).toBeLessThan(sowingGrowthBox.x);
    expect(sowingGrowthBox.x).toBeLessThan(harvestBox.x);
    await expectOneRow([
      // The yield unit select has no labelled combobox: find it by its label.
      await inputBox(dialog.locator('.MuiFormControl-root')
        .filter({ has: page.locator('label', { hasText: /^Ertragseinheit$/ }) })
        .locator('.MuiInputBase-root')),
      await fieldBox(dialog.getByLabel(/^Erwarteter Ertrag/)),
    ]);
    await expect(dialog.getByRole('heading', { name: 'Ertrag', exact: true })).toBeVisible();
  });
});

test.describe('crop form info buttons (#1342)', () => {
  test.beforeEach(async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `crop-form-info-${testInfo.workerIndex}`);
  });

  test('show help on hover and focus, pin it on click and close it without closing the dialog', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openEditCropDialog(page);
    const tooltip = page.getByRole('tooltip');
    const harvest = dialog.getByLabel('Erntedauer (Tage)', { exact: true });
    const harvestHelp = dialog.getByRole('button', { name: 'Info zu Erntedauer (Tage)', exact: true });
    const rotationHelp = dialog.getByRole('button', { name: 'Info zu Anbaupause (Jahre)', exact: true });
    await dialog.getByRole('button', { name: 'Fruchtfolge-Eigenschaften', exact: true }).click();

    // Hovering or editing the field shows nothing; hovering the icon shows the help until the pointer leaves.
    await harvest.hover();
    await harvest.fill('14');
    await page.waitForTimeout(400);
    await expect(tooltip).toHaveCount(0);
    await harvestHelp.hover();
    await expect(tooltip).toHaveText(de.form.harvestDurationDaysHelp);
    await harvest.hover();
    await expect(tooltip).toHaveCount(0);

    // A click pins the help beyond the pointer; Escape closes it, not the dialog.
    await harvestHelp.click();
    await harvest.hover();
    await page.waitForTimeout(400);
    await expect(tooltip).toHaveText(de.form.harvestDurationDaysHelp);
    await expect(harvest).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tooltip).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(harvest).toHaveValue('14');

    // The label icon of the rotation break behaves the same.
    await rotationHelp.hover();
    await expect(tooltip).toContainText(de.form.rotationBreakYearsTooltip);
    await rotationHelp.click();
    await rotationHelp.click();
    await expect(tooltip).toHaveCount(0);

    // Keyboard focus shows it; Enter pins it; moving the focus on closes it.
    await harvest.focus();
    await page.keyboard.press('Tab');
    await expect(harvestHelp).toBeFocused();
    await expect(tooltip).toHaveText(de.form.harvestDurationDaysHelp);
    await page.keyboard.press('Enter');
    await expect(harvestHelp).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Shift+Tab');
    await expect(tooltip).toHaveCount(0);
  });

  test.describe('on a touch phone', () => {
    test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });

    test('a tap pins the help inside the screen and a tap elsewhere closes it', async ({ page }, info) => {
      const dialog = await openEditCropDialog(page);
      const tooltip = page.getByRole('tooltip');
      const harvestHelp = dialog.getByRole('button', { name: 'Info zu Erntedauer (Tage)', exact: true });
      await harvestHelp.scrollIntoViewIfNeeded();
      await harvestHelp.tap();
      await expect(tooltip).toHaveText(de.form.harvestDurationDaysHelp);
      // The visible bubble, not the positioning wrapper around it.
      const bubble = tooltip.locator('.MuiTooltip-tooltip');
      await expect(bubble).toHaveCSS('opacity', '1');
      const box = (await bubble.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
      await page.screenshot({ path: info.outputPath('crop-form-info-phone.png'), animations: 'disabled' });
      await dialog.getByRole('heading', { name: 'Kultur bearbeiten' }).tap();
      await expect(tooltip).toHaveCount(0);
      await expect(dialog.getByLabel('Erntedauer (Tage)', { exact: true })).not.toBeFocused();
    });
  });
});

test('keeps every variety form row on the shared three-column grid', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `crop-form-grid-${testInfo.workerIndex}`);
  const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    project: projectId,
    name: 'Rasterkarotte',
    variety: 'Nantaise',
    cultivation_types: ['direct_sowing'],
    propagation_duration_days: 28,
  });
  await page.goto(`/app/crops?cropId=${crop.id}&action=edit`);
  const dialog = page.getByRole('dialog', { name: 'Sorte bearbeiten' });
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const name of ['Weitere Angaben', 'Keimung']) {
    await dialog.getByRole('button', { name, exact: true }).click();
  }
  const nameBox = await fieldBox(dialog.getByLabel(/^Name/));
  const botanicalBox = await fieldBox(dialog.getByLabel('Lateinischer Name'));
  const seedTypeBox = await fieldBox(dialog.getByRole('combobox', { name: 'Saatguttyp' }));
  const tagsBox = await fieldBox(dialog.getByRole('combobox', { name: 'Tags' }));
  await expectOneRow([botanicalBox, seedTypeBox, tagsBox]);
  for (const box of [seedTypeBox, tagsBox]) {
    expect(Math.abs(box.width - botanicalBox.width)).toBeLessThan(2);
  }

  // Rows with fewer than three fields keep the column width.
  const spacingBox = await fieldBox(dialog.getByLabel('Pflanzabstand (cm)'));
  const kernelWeightBox = await fieldBox(dialog.getByLabel(/^1000-Korn-Gewicht/));
  for (const box of [spacingBox, kernelWeightBox]) {
    expect(Math.abs(box.x - nameBox.x)).toBeLessThan(2);
    expect(Math.abs(box.width - nameBox.width)).toBeLessThan(2);
  }

  // The sowing depth range is one field of one column, as high as the spacing
  // fields; both inputs share its outline.
  const rowSpacingBox = await fieldBox(dialog.getByLabel('Reihenabstand (cm)'));
  const depthBox = await fieldBox(dialog.getByLabel('Saattiefe von (cm)'));
  expect(await fieldBox(dialog.getByLabel('Saattiefe bis (cm)'))).toEqual(depthBox);
  await expect(dialog.getByRole('group', { name: 'Saattiefe (cm)' })).toBeVisible();
  await expectOneRow([spacingBox, rowSpacingBox]);
  expect(Math.abs(depthBox.height - rowSpacingBox.height)).toBeLessThan(1);
  expect(Math.abs(depthBox.width - botanicalBox.width)).toBeLessThan(2);

  // The minimum temperature sits on the same line as the two range fields.
  await expectOneRow([
    await fieldBox(dialog.getByLabel('Optimale Keimtemperatur von (°C)')),
    await fieldBox(dialog.getByLabel('Keimdauer von (Tage)')),
    await fieldBox(dialog.getByLabel('Mindestkeimtemperatur (°C)')),
  ]);

  // Review artifacts only; the layout itself is asserted above.
  const propagation = dialog.getByLabel('Anzuchtdauer (Tage)', { exact: true });
  const germination = dialog.getByRole('heading', { name: 'Keimung' });
  for (const viewport of [
    { width: 375, height: 800 }, { width: 800, height: 375 }, { width: 768, height: 900 },
    { width: 1024, height: 900 }, { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await dialog.getByLabel(/^Name/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`crop-form-top-${viewport.width}.png`) });
    await propagation.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`crop-form-timing-${viewport.width}.png`) });
    await germination.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`crop-form-germination-${viewport.width}.png`) });
    await dialog.getByLabel('Saattiefe von (cm)').scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`crop-form-spacing-${viewport.width}.png`) });
  }
  await page.setViewportSize({ width: 800, height: 375 });
  const growth = dialog.getByLabel('Wachstumsdauer (Tage)', { exact: true });
  const harvest = dialog.getByLabel('Erntedauer (Tage)', { exact: true });
  await expect(growth).toHaveValue('');
  await expect(harvest).toHaveValue('');
  for (const input of [propagation, growth, harvest]) {
    await expectFloatingLabel(input);
  }
});

/**
 * Each seasonal category has a compact heading and add action at every width.
 */
test.describe('crop form timing windows section', () => {
  test.beforeEach(async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `crop-form-windows-${testInfo.workerIndex}`);
  });

  async function addDirectSowingRow(dialog: Locator): Promise<Locator> {
    const group = dialog.getByRole('group', { name: 'Direktsaatfenster' });
    const addButton = group.getByRole('button', { name: /^Hinzufügen ·/ });
    await addButton.scrollIntoViewIfNeeded();
    await addButton.click();
    await group.getByLabel('Von: Monatsdrittel').selectOption({ label: 'Mitte' });
    await group.getByLabel('Von: Monat', { exact: true }).selectOption({ label: 'November' });
    await group.getByLabel('Bis: Monatsdrittel').selectOption({ label: 'Ende' });
    await group.getByLabel('Bis: Monat', { exact: true }).selectOption({ label: 'Februar' });
    await expect(group.getByText('Über den Jahreswechsel')).toBeVisible();
    return group;
  }

  test('wraps "Bis" below "Von" and keeps the row inside the dialog at 375px', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const dialog = await openEditCropDialog(page);
    await dialog.getByRole('button', { name: 'Saisonale Zeiträume', exact: true }).click();
    const group = await addDirectSowingRow(dialog);

    const dialogBox = await inputBox(dialog);
    const fromBox = await inputBox(group.getByLabel('Von: Monat', { exact: true }));
    const toBox = await inputBox(group.getByLabel('Bis: Monat', { exact: true }));
    const removeBox = await inputBox(group.getByRole('button', { name: /^Zeitraum entfernen ·/ }));
    expect(toBox.y).toBeGreaterThan(fromBox.y + fromBox.height - 1);
    for (const box of [fromBox, toBox, removeBox]) {
      expect(box.x).toBeGreaterThanOrEqual(dialogBox.x);
      expect(box.x + box.width).toBeLessThanOrEqual(dialogBox.x + dialogBox.width);
    }
    await page.screenshot({ path: test.info().outputPath('timing-windows-375.png'), fullPage: false });
  });

  test('stacks seasonal categories and places harvest windows inside the Satzkultur tab on desktop and tablet', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const dialog = await openEditCropDialog(page);
    await expect(dialog.getByRole('tabpanel').getByRole('group', { name: 'Erntefenster', exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Saisonale Zeiträume', exact: true }).click();
    const categories = ['Anzuchtfenster', 'Direktsaatfenster', 'Pflanzfenster']
      .map(name => dialog.getByRole('group', { name, exact: true }));
    const assertStacked = async () => {
      const boxes = await Promise.all(categories.map(inputBox));
      boxes.slice(1).forEach((box, index) => {
        expect(box.y).toBeGreaterThanOrEqual(boxes[index].y + boxes[index].height - 1);
        expect(box.x).toBe(boxes[0].x);
      });
    };
    await assertStacked();
    for (const category of categories) {
      expect((await inputBox(category)).height).toBeLessThanOrEqual(48);
    }
    const group = await addDirectSowingRow(dialog);
    await assertStacked();
    await group.getByRole('button', { name: 'Fertig' }).press('Enter');
    const summary = group.getByRole('button', { name: /Bearbeiten · Direktsaatfenster 1 · Mitte November bis Ende Februar/ });
    await expect(summary).toBeFocused();
    await page.screenshot({ path: test.info().outputPath('timing-windows-1440.png') });

    await page.setViewportSize({ width: 768, height: 900 });
    await assertStacked();
    await summary.press('Enter');
    await expect(group.getByLabel('Von: Monat', { exact: true })).toHaveValue('11');
    const bounds = await inputBox(group);
    for (const control of await group.getByTestId('timing-window-row').locator('button, select').all()) {
      const box = await inputBox(control);
      expect(box.x).toBeGreaterThanOrEqual(bounds.x);
      expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    }
  });
});

test('supplier seed statuses persist and fit the existing responsive editor', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `supplier-status-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const supplier = await apiRequest<{ id: number }>(page, 'POST', '/suppliers/', {
    name: 'Status supplier', homepage_url: 'https://seeds.example',
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Status carrot', notes: 'Keep crop notes', supplier_data_input: [{
      supplier_id: supplier.id, supplier_product_name: 'Old article', price: 3.5,
      packaging_sizes: [{ size_value: 25, size_unit: 'g' }, { size_value: 100, size_unit: 'g' }],
    }],
  });
  await page.goto('/app/project-settings');
  const general = page.getByRole('region', { name: 'Allgemein' });
  const projectCurrency = general.getByRole('combobox', { name: 'Standardwährung für Angebote' });
  await expect(projectCurrency).toHaveValue('Nach Projektregion (EUR)');
  await projectCurrency.fill('CHF');
  await page.getByRole('option', { name: /^CHF/ }).click();
  const saveProject = page.waitForResponse((response) =>
    /\/api\/projects\/\d+\/$/.test(new URL(response.url()).pathname) && response.request().method() === 'PATCH');
  await general.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await saveProject).ok()).toBe(true);

  await page.goto(`/app/crops?cropId=${crop.id}&action=edit`);
  const cropDialog = page.getByRole('dialog', { name: 'Kultur bearbeiten' });
  await expect(cropDialog.getByTestId('crop-supplier-data-section')).toHaveCount(0);
  await cropDialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(cropDialog).not.toBeVisible();
  await expect(page.locator('#root')).not.toHaveAttribute('aria-hidden', 'true');
  await selectSupplierOfferAction(page, 'Status supplier', 'Lieferantendaten bearbeiten: Status supplier');
  const dialog = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
  const seedStatus = dialog.getByRole('combobox', { name: 'Saatgutstatus', exact: true });
  const exemptionHelp = dialog.getByRole('button', { name: 'Hilfe zur Saatgut-Ausnahme' });
  const currency = dialog.getByRole('combobox', { name: 'Währung des Angebots' });
  await expect(currency).toHaveValue(/^CHF/);
  await currency.fill('GBP');
  await page.getByRole('option', { name: /^GBP/ }).click();
  const packagePrices = dialog.getByRole('textbox', { name: 'Packungspreis', exact: true });
  await packagePrices.nth(0).fill('0');
  await packagePrices.nth(1).fill('12,75');
  await dialog.getByRole('textbox', { name: 'Produktlink' }).fill('https://seeds.example/carrot');
  await dialog.getByRole('textbox', { name: 'Quellenlink' }).fill('https://seeds.example/catalogue');
  await dialog.getByRole('textbox', { name: 'Notizen', exact: true }).fill('Catalogue price');
  await dialog.getByRole('textbox', { name: 'Keimrate (%)', exact: true }).fill('85');
  await exemptionHelp.press('Enter');
  await expect(page.getByRole('tooltip')).toContainText('Unbekannt bedeutet');
  await exemptionHelp.press('Escape');
  await expect(page.getByRole('tooltip')).toBeHidden();
  await expect(seedStatus).toHaveText('Unbekannt');
  await seedStatus.click();
  await page.getByRole('option', { name: 'Konventionell', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Ausnahmegenehmigung', exact: true }).click();
  await page.getByRole('option', { name: 'Genehmigung vorhanden', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }).fill('Updated article');
  const write = page.waitForResponse((response) => response.url().includes(`/api/crops/${crop.id}/`) && response.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  const response = await write;
  expect(Object.keys(response.request().postDataJSON())).toEqual(['supplier_data_input']);
  await expect(dialog).not.toBeVisible();
  const saved = await apiRequest<{ supplier_data: Array<Record<string, unknown>> }>(page, 'GET', `/crops/${crop.id}/`);
  expect(saved.supplier_data[0]).toMatchObject({
    seed_status: 'conventional', seed_exemption_status: 'approved', package_currency: 'GBP',
    notes: 'Catalogue price', supplier_product_url: 'https://seeds.example/carrot', germination_rate: 85,
    source_url: 'https://seeds.example/catalogue', price: '3.50',
    packaging_sizes: [
      { size_value: 25, size_unit: 'g', price: '0.0000' },
      { size_value: 100, size_unit: 'g', price: '12.7500' },
    ],
  });
  await page.reload();
  const supplierRegion = page.getByRole('region', { name: 'Lieferantendaten', exact: true });
  await expect(supplierRegion.getByText(/12,75.*GBP|GBP.*12,75/)).toBeVisible();
  await expect(supplierRegion.getByRole('link', { name: 'Quelle', exact: true })).toHaveAttribute('href', 'https://seeds.example/catalogue');
  await selectSupplierOfferAction(page, 'Status supplier', 'Lieferantendaten bearbeiten: Status supplier');
  await expect(seedStatus).toHaveText('Konventionell');
  await expect(currency).toHaveValue(/^GBP/);
  await expect(packagePrices.nth(0)).toHaveValue(/^0([.,]0+)?$/);
  for (const [width, height] of [[375, 800], [800, 375], [768, 900], [1024, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await packagePrices.nth(1).scrollIntoViewIfNeeded();
    const row = dialog.getByTestId('crop-supplier-data-row');
    const overflow = await row.evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await expect(dialog.getByRole('button', { name: 'Speichern', exact: true })).toBeInViewport();
    // Review artifacts only; dynamic form contents are asserted functionally.
    await page.screenshot({ path: testInfo.outputPath(`supplier-status-${width}.png`) });
  }
  await packagePrices.nth(1).fill('');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const cleared = await apiRequest<{ supplier_data: Array<Record<string, unknown>> }>(page, 'GET', `/crops/${crop.id}/`);
  expect(cleared.supplier_data[0]).toMatchObject({
    package_currency: 'GBP',
    packaging_sizes: [{ price: '0.0000' }, { price: null }],
  });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
  await page.goto(`/app/crops?cropId=${crop.id}`);
  await selectSupplierOfferAction(page, 'Status supplier', 'Modifier les données fournisseur : Status supplier');
  await page.setViewportSize({ width: 375, height: 800 });
  const frenchStatus = page.getByRole('combobox', { name: 'Statut des semences', exact: true });
  await frenchStatus.scrollIntoViewIfNeeded();
  await expect(frenchStatus).toHaveText('Conventionnel');
  const frenchRow = page.getByTestId('crop-supplier-data-row');
  expect(await frenchRow.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath('supplier-status-fr-375.png') });
});

test('supplier editor identifies an invalid product link and saves the corrected draft', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, 'supplier-product-link', { loginAsAdmin: true });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
  const supplier = await apiRequest<{ id: number; name: string }>(page, 'POST', '/suppliers/', { name: 'Link supplier' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Link crop', supplier_data_input: [{ supplier_id: supplier.id, supplier_product_name: 'Original' }],
  });
  const readCrop = () => apiRequest<{ supplier_data: { supplier_product_name: string; supplier_product_url: string }[] }>(
    page, 'GET', `/crops/${crop.id}/`,
  );
  const original = await readCrop();
  await page.goto(`/app/crops?cropId=${crop.id}`);
  await selectSupplierOfferAction(page, supplier.name, fr.supplierData.editNamed.replace('{{supplier}}', supplier.name));
  const dialog = page.getByRole('dialog', { name: fr.form.supplierDataSectionTitle });
  const productLink = dialog.getByRole('textbox', { name: fr.form.supplierProductUrl, exact: true });
  const productName = dialog.getByRole('textbox', { name: fr.form.supplierProductNameLabel, exact: true });
  const save = dialog.getByRole('button', { name: 'Enregistrer', exact: true });
  const submit = async () => {
    const response = page.waitForResponse(res => res.url().endsWith(`/api/crops/${crop.id}/`)
      && res.request().method() === 'PATCH');
    await save.click();
    return response;
  };
  await productLink.fill('seeds.example/carrot');
  const response = await submit();
  expect(response.status()).toBe(400);
  expect(await response.json()).toHaveProperty('supplier_product_url');

  const alert = dialog.getByRole('alert');
  await expect(alert).toContainText(fr.form.supplierProductUrl);
  await expect(alert).toContainText(frSuppliers.invalidUrl);
  await expect(productLink).toHaveValue('seeds.example/carrot');
  for (const [width, height] of [[375, 800], [800, 375], [768, 900], [1024, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await alert.scrollIntoViewIfNeeded();
    await expect(alert).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`supplier-product-link-${width}.png`) });
  }

  const validLink = 'https://seeds.example/carrot';
  await productLink.fill(validLink);
  const validName = 'A'.repeat(255);
  await productName.fill(`${validName}B`);
  const rejectedName = await submit();
  expect(rejectedName.status()).toBe(400);
  expect(await rejectedName.json()).toMatchObject({
    supplier_product_name: ['Ensure this field has no more than 255 characters.'],
  });
  await expect(alert).toContainText(fr.form.supplierProductNameLabel);
  await expect(alert).toContainText(frAuth.error.messages.maxLength.replace('{{count}}', '255'));
  await expect(productName).toHaveValue(`${validName}B`);
  await expect(productLink).toHaveValue(validLink);
  expect(await readCrop()).toEqual(original);

  await productName.fill(validName);
  expect((await submit()).status()).toBe(200);
  await expect(dialog).toBeHidden();
  expect((await readCrop()).supplier_data).toEqual([
    expect.objectContaining({ supplier_product_url: validLink, supplier_product_name: validName }),
  ]);
});

test('phone supplier editor protects a saving draft, retains errors and can clear all offers', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginWithDeterministicProject(page, request, `supplier-independent-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const supplier = await apiRequest<{ id: number }>(page, 'POST', '/suppliers/', { name: 'Draft supplier' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Keep identity', notes: 'Keep notes',
    supplier_data_input: [{ supplier_id: supplier.id, supplier_product_name: 'Old' }],
  });
  await page.goto(`/app/crops?cropId=${crop.id}`);
  await selectSupplierOfferAction(page, 'Draft supplier', 'Lieferantendaten bearbeiten: Draft supplier');
  const dialog = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
  const product = dialog.getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' });
  const cancel = dialog.getByRole('button', { name: 'Abbrechen', exact: true });
  const save = dialog.getByRole('button', { name: 'Speichern', exact: true });
  await product.fill('Retained draft');
  let releaseSave!: () => void;
  const saveResponseGate = new Promise<void>(resolve => { releaseSave = resolve; });
  await page.route(`**/api/crops/${crop.id}/`, async route => {
    await saveResponseGate;
    await route.fulfill({ status: 500, body: 'Unavailable' });
  }, { times: 1 });
  try {
    await save.click();
    await expect(cancel).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.goBack();
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Änderungen verwerfen?' })).toHaveCount(0);
  } finally {
    releaseSave();
  }
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(product).toHaveValue('Retained draft');
  await expectNoHorizontalElementOverflow(dialog);
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'Lieferantendaten entfernen: Draft supplier', exact: true }).click();
  await save.click();
  await expect(dialog).not.toBeVisible();
  const saved = await apiRequest<{ name: string; notes: string; supplier_data: unknown[] }>(page, 'GET', `/crops/${crop.id}/`);
  expect(saved).toMatchObject({ name: 'Keep identity', notes: 'Keep notes', supplier_data: [] });
});

test('phone supplier editor confirms Cancel, Escape and Back from Cultures and returns focus', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, `supplier-editor-close-${testInfo.workerIndex}`);
  const supplier = await apiRequest<{ id: number; name: string }>(page, 'POST', '/suppliers/', { name: 'Mobile test supplier' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Mobile test crop',
    supplier_data_input: [{ supplier_id: supplier.id, supplier_product_name: 'Old article' }],
  });
  await page.goto(`/app/crops?cropId=${crop.id}`);

  const opener = page.getByRole('listitem').filter({ has: page.getByText(supplier.name, { exact: true }) }).getByRole('button');
  const edit = () => selectSupplierOfferAction(page, supplier.name, `Lieferantendaten bearbeiten: ${supplier.name}`);
  const editor = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
  const cancel = editor.getByRole('button', { name: 'Abbrechen', exact: true });
  const save = editor.getByRole('button', { name: 'Speichern', exact: true });
  const product = editor.getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' });
  const discard = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });

  await edit();
  await expect(editor.getByRole('button', { name: 'Schließen', exact: true })).toHaveCount(0);
  await expectNoHorizontalElementOverflow(editor);
  expect((await inputBox(cancel)).y).toBeCloseTo((await inputBox(save)).y, 0);
  await cancel.click();
  await expect(editor).toBeHidden();
  await expect(opener).toBeFocused();
  await edit();
  await expect(cancel).toBeVisible();
  await page.goBack();
  await expect(editor).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${crop.id}$`));

  await edit();
  await product.press('Escape');
  await expect(editor).toBeHidden();
  await expect(opener).toBeFocused();

  await edit();
  await product.fill('Discard this');
  const editorBounds = await editor.boundingBox();
  await cancel.click();
  await expect(discard).toBeVisible();
  await discard.getByRole('button', { name: 'Weiter bearbeiten', exact: true }).click();
  await expect(product).toHaveValue('Discard this');
  await expectNoHorizontalElementOverflow(editor);
  expect(await editor.boundingBox()).toEqual(editorBounds);
  await product.press('Escape');
  await expect(discard).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(discard).toBeHidden();
  await expect(product).toHaveValue('Discard this');
  await page.goBack();
  await discard.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(opener).toBeFocused();

  await edit();
  await expect(product).toHaveValue('Old article');
  await product.fill('Saved article');
  await page.goBack();
  await discard.getByRole('button', { name: 'Weiter bearbeiten', exact: true }).click();
  await expect(product).toHaveValue('Saved article');
  await save.click();
  await expect(editor).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page.getByText('Saved article', { exact: true })).toBeVisible();

  let releaseSave!: () => void;
  const holdSave = new Promise<void>(resolve => { releaseSave = resolve; });
  let creatingSupplier = false;
  await page.route(/\/api\/suppliers\/(\?.*)?$/, async route => {
    if (route.request().method() === 'GET' && !creatingSupplier) {
      // The nested create button appears when the offer editor has no supplier options.
      await route.fulfill({ json: { count: 0, next: null, previous: null, results: [] } });
      return;
    }
    if (route.request().method() === 'POST') {
      creatingSupplier = true;
      await holdSave;
    }
    await route.continue();
  });
  const emptySuppliers = page.waitForResponse(response => /\/api\/suppliers\/(\?.*)?$/.test(response.url())
    && response.request().method() === 'GET');
  await edit();
  expect(await (await emptySuppliers).json()).toMatchObject({ results: [] });
  await editor.getByRole('button', { name: 'Lieferant anlegen', exact: true }).click();
  const supplierDialog = page.getByRole('dialog', { name: 'Lieferant anlegen' });
  await supplierDialog.getByRole('textbox', { name: 'Name', exact: true }).fill('New mobile supplier');
  const supplierSave = page.waitForRequest(request => request.url().endsWith('/api/suppliers/') && request.method() === 'POST');
  try {
    const submitSupplier = supplierDialog.getByRole('button', { name: 'Lieferant anlegen', exact: true });
    await submitSupplier.click();
    await supplierSave;
    await expect(submitSupplier).toBeDisabled();
    await page.goBack();
    await expect(supplierDialog).toBeVisible();
    await page.goBack();
    await expect(supplierDialog).toBeVisible();
  } finally {
    releaseSave();
  }
  await expect(supplierDialog).toBeHidden();
  await expect(editor.getByRole('combobox', { name: 'Saatgutlieferant', exact: true })).toHaveText('New mobile supplier');
  await page.goBack();
  await discard.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(opener).toBeFocused();
});

test('phone supplier editor fits enlarged French text while a long offer scrolls', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await loginWithDeterministicProject(page, request, `supplier-mobile-large-text-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const supplier = await apiRequest<{ id: number }>(page, 'POST', '/suppliers/', { name: 'Ferme des maraîchers de la grande vallée' });
  const crop = await apiRequest<{ id: number; supplier_data: { id: number }[] }>(page, 'POST', '/crops/', {
    name: 'Haricot grimpant de la grande vallée',
    supplier_data_input: [{
      supplier_id: supplier.id,
      packaging_sizes: Array.from({ length: 10 }, (_, index) => ({ size_value: (index + 1) * 25, size_unit: 'g' })),
    }],
  });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
  await page.goto(`/app/crops?cropId=${crop.id}&offer=${crop.supplier_data[0].id}`);
  const editor = page.getByRole('dialog', { name: fr.form.supplierDataSectionTitle });
  await expect(editor).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
  const title = editor.getByRole('heading', { name: fr.form.supplierDataSectionTitle });
  const cancel = editor.getByRole('button', { name: fr.form.cancel, exact: true });
  const save = editor.getByRole('button', { name: fr.form.save, exact: true });
  const draftStatus = editor.getByText(fr.messages.unsavedChanges, { exact: true });
  const content = editor.locator('.MuiDialogContent-root');
  const product = editor.getByRole('textbox', { name: fr.form.supplierProductNameLabel });
  await product.fill('Brouillon à conserver');
  for (const viewport of [{ width: 320, height: 720 }, { width: 375, height: 800 }, { width: 800, height: 375 }]) {
    await page.setViewportSize(viewport);
    await content.evaluate(element => { element.scrollTop = 0; });
    const footerPosition = await cancel.boundingBox();
    await content.evaluate(element => { element.scrollTop = element.scrollHeight; });
    expect(await content.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await cancel.boundingBox()).toEqual(footerPosition);
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await expect(draftStatus).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalElementOverflow(title);
    await expectNoHorizontalElementOverflow(content);
    await expectNoHorizontalElementOverflow(editor);

    await cancel.click();
    const discard = page.getByRole('dialog', { name: fr.form.discardChangesTitle });
    const continueEditing = discard.getByRole('button', { name: fr.form.discardCancel });
    const discardChanges = discard.getByRole('button', { name: fr.form.discardConfirm });
    await expect(continueEditing).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalElementOverflow(discardChanges);
    await expectNoHorizontalElementOverflow(discard);
    await continueEditing.click();
    await expect(discard).toBeHidden();
    await expect(product).toHaveValue('Brouillon à conserver');
    expect(await cancel.boundingBox()).toEqual(footerPosition);
    await expectNoHorizontalElementOverflow(editor);
  }
});

test('supplier section adds, edits and deletes one offer without changing other crop data', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `supplier-section-${testInfo.workerIndex}`);
  const suppliers: { id: number; name: string }[] = [];
  for (const name of ['Offer A', 'Offer B', 'Offer C']) {
    suppliers.push(await apiRequest(page, 'POST', '/suppliers/', { name }));
  }
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Independent offers', notes: 'Keep these crop notes',
    supplier_data_input: [
      { supplier_id: suppliers[0].id, supplier_product_name: 'Original A', packaging_sizes: [{ size_value: 25, size_unit: 'g' }] },
      { supplier_id: suppliers[1].id, supplier_product_name: 'Original B', packaging_sizes: [{ size_value: 100, size_unit: 'seeds' }] },
    ],
  });
  await page.goto(`/app/crops?cropId=${crop.id}`);
  const section = page.getByRole('region', { name: 'Lieferantendaten', exact: true });
  const add = section.getByRole('button', { name: 'Lieferant zuordnen', exact: true });
  await add.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
  await dialog.getByRole('combobox', { name: 'Saatgutlieferant', exact: true }).click();
  await page.getByRole('option', { name: 'Offer C', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }).fill('New C');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(section.getByText('New C', { exact: true })).toBeVisible();

  await selectSupplierOfferAction(page, 'Offer B', 'Lieferantendaten bearbeiten: Offer B');
  await expect(dialog.getByTestId('crop-supplier-data-row')).toHaveCount(1);
  await dialog.getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }).fill('Updated B');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await selectSupplierOfferAction(page, 'Offer C', 'Lieferantendaten löschen: Offer C');
  const confirm = page.getByRole('dialog', { name: 'Lieferantendaten löschen', exact: true });
  await confirm.getByRole('button', { name: 'Löschen', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(confirm).not.toBeVisible();
  await page.reload();
  await expect(section.getByText('Updated B', { exact: true })).toBeVisible();
  await expect(section.getByText('New C', { exact: true })).toHaveCount(0);
  const saved = await apiRequest<{ notes: string; supplier_data: { supplier: { id: number }; packaging_sizes: unknown[] }[] }>(page, 'GET', `/crops/${crop.id}/`);
  expect(saved.notes).toBe('Keep these crop notes');
  expect(saved.supplier_data).toHaveLength(2);
  expect(saved.supplier_data.find((row) => row.supplier.id === suppliers[0].id)?.packaging_sizes).toEqual([{ size_value: 25, size_unit: 'g' }]);
  expect(saved.supplier_data.find((row) => row.supplier.id === suppliers[1].id)?.packaging_sizes).toEqual([{ size_value: 100, size_unit: 'seeds' }]);
  for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    expect(await section.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test('supplier editor assigns another supplier with package sizes and discards a cancelled new offer', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `supplier-entries-${testInfo.workerIndex}`);
  const first = await apiRequest<{ id: number }>(page, 'POST', '/suppliers/', { name: 'Entry supplier A' });
  await apiRequest(page, 'POST', '/suppliers/', { name: 'Entry supplier B' });
  const crop = await apiRequest<{ id: number; supplier_data: { id: number }[] }>(page, 'POST', '/crops/', {
    name: 'Entry carrot', variety: 'Nantaise',
    supplier_data_input: [{ supplier_id: first.id, supplier_product_name: 'Article A', packaging_sizes: [{ size_value: 25, size_unit: 'g' }] }],
  });

  await page.goto(`/app/crops?cropId=${crop.id}&offer=${crop.supplier_data[0].id}`);
  const dialog = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
  await expect(dialog).toHaveAccessibleDescription('Entry carrot (Nantaise)');
  const entries = dialog.getByTestId('crop-supplier-data-row');
  const firstToggle = entries.nth(0).getByRole('button', { name: /^Entry supplier A/ });
  await expect(firstToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(firstToggle).toContainText('1 Packungsgröße');
  // Suppliers load after the dialog opens; until then an entry offers to create one.
  await expect(entries.nth(0).getByRole('combobox', { name: 'Saatgutlieferant', exact: true })).toHaveText('Entry supplier A');

  await dialog.getByRole('button', { name: 'Weiteren Lieferanten zuordnen', exact: true }).click();
  await expect(firstToggle).toHaveAttribute('aria-expanded', 'false');
  const added = entries.nth(1);
  const addedSupplier = added.getByRole('combobox', { name: 'Saatgutlieferant', exact: true });
  await expect(addedSupplier).toBeFocused();
  await addedSupplier.click();
  await page.getByRole('option', { name: 'Entry supplier B', exact: true }).click();
  const addPackage = added.getByRole('button', { name: 'Packungsgröße hinzufügen', exact: true });
  await addPackage.click();
  const amounts = added.getByRole('textbox', { name: 'Menge', exact: true });
  await expect(amounts.last()).toBeFocused();
  await amounts.last().fill('50');
  await addPackage.click();
  await expect(amounts).toHaveCount(2);
  await added.getByRole('button', { name: 'Packungsgröße entfernen', exact: true }).last().click();
  await expect(amounts).toHaveCount(1);
  await expect(addPackage).toBeFocused();
  await expect(added.getByRole('combobox', { name: 'Währung des Angebots', exact: true })).toHaveValue(/^EUR/);

  const content = dialog.locator('.MuiDialogContent-root');
  const discardAdded = added.getByRole('button', { name: 'Eintrag verwerfen: Entry supplier B', exact: true });
  for (const [width, height] of [[320, 720], [375, 800], [800, 375], [768, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    expect(await content.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await expect(dialog.getByRole('button', { name: 'Speichern', exact: true })).toBeInViewport();
    await discardAdded.scrollIntoViewIfNeeded();
    await expect(discardAdded).toBeInViewport();
    // Review artifacts only; the layout is asserted functionally.
    await page.screenshot({ path: testInfo.outputPath(`supplier-entries-${width}x${height}.png`) });
  }
  for (const [width, height] of [[375, 800], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    const enlargedText = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    expect(await content.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await discardAdded.scrollIntoViewIfNeeded();
    await expect(discardAdded).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`supplier-entries-${width}x${height}-text-200.png`) });
    await enlargedText.evaluate((element) => element.remove());
  }

  const write = page.waitForResponse((response) => response.url().includes(`/api/crops/${crop.id}/`) && response.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await write).ok()).toBe(true);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${crop.id}$`));
  const saved = await apiRequest<{ supplier_data: { supplier: { name: string }; supplier_product_name: string; packaging_sizes: unknown[] }[] }>(
    page, 'GET', `/crops/${crop.id}/`,
  );
  expect(saved.supplier_data).toHaveLength(2);
  expect(saved.supplier_data.find((row) => row.supplier.name === 'Entry supplier A')).toMatchObject({
    supplier_product_name: 'Article A', packaging_sizes: [{ size_value: 25, size_unit: 'g' }],
  });
  expect(saved.supplier_data.find((row) => row.supplier.name === 'Entry supplier B')?.packaging_sizes)
    .toEqual([expect.objectContaining({ size_value: 50, size_unit: 'g' })]);

  await page.goto(`/app/crops?cropId=${crop.id}&offer=new`);
  await expect(dialog).toBeVisible();
  await expect(entries).toHaveCount(1);
  // The requested new draft has nothing to remove; Cancel leaves it.
  await expect(entries.nth(0).getByRole('button')).toHaveCount(1);
  await entries.nth(0).getByRole('combobox', { name: 'Saatgutlieferant', exact: true }).click();
  await page.getByRole('option', { name: 'Entry supplier A', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }).fill('Discarded article');
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  const discard = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
  await discard.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${crop.id}$`));
  const unchanged = await apiRequest<{ supplier_data: unknown[] }>(page, 'GET', `/crops/${crop.id}/`);
  expect(unchanged.supplier_data).toHaveLength(2);
});

test('supplier editor blocks moving an offer to a taken supplier and opens the existing offer (#3203, #3340)', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `supplier-duplicate-${testInfo.workerIndex}`);
  const supplierA = await apiRequest<{ id: number }>(page, 'POST', '/suppliers/', { name: 'Samenhof A' });
  const supplierB = await apiRequest<{ id: number }>(page, 'POST', '/suppliers/', { name: 'Saatgut B' });
  await apiRequest(page, 'POST', '/suppliers/', { name: 'Saatgut C' });
  const supplierD = await apiRequest<{ id: number }>(page, 'POST', '/suppliers/', { name: 'Saatgut D' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Duplicate check crop',
    supplier_data_input: [
      { supplier_id: supplierA.id, supplier_product_name: 'Article A' },
      { supplier_id: supplierB.id, supplier_product_name: 'Article B' },
    ],
  });

  const duplicateMessage = 'Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.';
  const patchRequests: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'PATCH' && req.url().includes(`/api/crops/${crop.id}/`)) {
      patchRequests.push(req.url());
    }
  });

  await page.goto(`/app/crops?cropId=${crop.id}`);
  await selectSupplierOfferAction(page, 'Saatgut B', 'Lieferantendaten bearbeiten: Saatgut B');
  const dialog = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
  const entry = dialog.getByTestId('crop-supplier-data-row').first();
  const supplierField = entry.getByRole('combobox', { name: 'Saatgutlieferant', exact: true });
  await expect(supplierField).toHaveText('Saatgut B');
  const productName = entry.getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' });
  await supplierField.click();
  await page.getByRole('option', { name: 'Samenhof A', exact: true }).click();
  // An error must not move the fields beside it (#3342).
  const top = async (control: Locator) => (await control.boundingBox())!.y;
  const nameOffset = async () => await top(productName) - await top(supplierField);
  const levelOffset = await nameOffset();
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();

  await expect(entry.getByText(duplicateMessage, { exact: true })).toBeVisible();
  await expect(supplierField).toBeFocused();
  await expect(supplierField).toHaveAccessibleDescription(duplicateMessage);
  expect(await nameOffset()).toBeCloseTo(levelOffset, 0);

  const germination = entry.getByRole('textbox', { name: 'Keimrate (%)', exact: true });
  const neighbors = [
    entry.getByRole('combobox', { name: 'Saatgutstatus', exact: true }),
    entry.getByRole('combobox', { name: 'Ausnahmegenehmigung', exact: true }),
  ];
  const offsets = async () => Promise.all(neighbors.map(async (control) => await top(control) - await top(germination)));
  const levelOffsets = await offsets();
  await germination.fill('120');
  await expect(germination).toHaveAccessibleDescription('Keimrate muss zwischen 0 und 100 liegen');
  const raisedOffsets = await offsets();
  raisedOffsets.forEach((offset, index) => expect(offset).toBeCloseTo(levelOffsets[index], 0));
  await germination.fill('');
  await expect(dialog.getByRole('button', { name: 'Speichern', exact: true })).toBeEnabled();
  expect(patchRequests).toEqual([]);

  await supplierField.click();
  await page.getByRole('option', { name: 'Saatgut C', exact: true }).click();
  await expect(entry.getByText(duplicateMessage, { exact: true })).toHaveCount(0);
  await expect(supplierField).toHaveAccessibleDescription('');
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await page.getByRole('dialog', { name: 'Änderungen verwerfen?' }).getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(dialog).toBeHidden();

  const section = page.getByRole('region', { name: 'Lieferantendaten', exact: true });
  const assign = section.getByRole('button', { name: 'Lieferant zuordnen', exact: true });
  const save = dialog.getByRole('button', { name: 'Speichern', exact: true });
  const cancel = dialog.getByRole('button', { name: 'Abbrechen', exact: true });
  const discard = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
  const editExisting = entry.getByRole('button', { name: 'Vorhandene Daten bearbeiten', exact: true });
  const chooseByKeyboard = async (name: string) => {
    await supplierField.press('Enter');
    await page.getByRole('option', { name, exact: true }).press('Enter');
  };

  for (const viewport of [{ width: 1280, height: 720 }, { width: 375, height: 800 }]) {
    await page.setViewportSize(viewport);

    // An empty new entry goes straight to the offer and leaves no trace (#3340).
    await assign.click();
    await chooseByKeyboard('Samenhof A');
    await expect(productName).toHaveValue('Article A');
    await expect(supplierField).toBeFocused();
    await expect(supplierField).toHaveAccessibleDescription('Vorhandene Daten von Samenhof A geöffnet');
    await expectNoHorizontalElementOverflow(entry);
    await cancel.click();
    await expect(dialog).toBeHidden();

    // With input it stays, until the user discards it on the way to the offer.
    await assign.click();
    await chooseByKeyboard('Saatgut C');
    await productName.fill('Entered article');
    await chooseByKeyboard('Samenhof A');
    await expect(productName).toHaveValue('Entered article');
    await save.click();
    await expect(entry.getByText(duplicateMessage, { exact: true })).toBeVisible();
    await editExisting.click();
    await discard.getByRole('button', { name: 'Verwerfen', exact: true }).click();
    await expect(discard).toBeHidden();
    await expect(productName).toHaveValue('Article A');
    await expect(supplierField).toBeFocused();
    await cancel.click();
    await expect(dialog).toBeHidden();
  }
  expect(patchRequests).toEqual([]);

  // A wrong pick leads back to a new entry; the opened offer keeps its supplier.
  await page.setViewportSize({ width: 1280, height: 720 });
  await assign.click();
  await supplierField.click();
  await page.getByRole('option', { name: 'Samenhof A', exact: true }).click();
  await expect(productName).toHaveValue('Article A');
  await supplierField.click();
  await page.getByRole('option', { name: 'Saatgut C', exact: true }).click();
  await expect(productName).toHaveValue('');
  await productName.fill('Article C');
  await save.click();
  await expect(dialog).toBeHidden();
  const readOffers = () => apiRequest<{ supplier_data: { supplier: { name: string }; supplier_product_name: string }[] }>(
    page, 'GET', `/crops/${crop.id}/`,
  );
  const offers = (await readOffers()).supplier_data.map((row) => `${row.supplier.name}: ${row.supplier_product_name}`);
  expect(offers.sort()).toEqual(['Saatgut B: Article B', 'Saatgut C: Article C', 'Samenhof A: Article A']);

  // An offer added elsewhere is found on saving, and the page shows it afterwards.
  await assign.click();
  const current = (await apiRequest<{ supplier_data: { id: number }[] }>(page, 'GET', `/crops/${crop.id}/`)).supplier_data;
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, {
    supplier_data_input: [
      ...current.map((row) => ({ ...row, supplier_id: (row as { supplier?: { id: number } }).supplier?.id })),
      { supplier_id: supplierD.id, supplier_product_name: 'Article D' },
    ],
  });
  await supplierField.click();
  await page.getByRole('option', { name: 'Saatgut D', exact: true }).click();
  await save.click();
  await editExisting.click();
  await expect(productName).toHaveValue('Article D');
  await expect(discard).toHaveCount(0);
  await cancel.click();
  await expect(dialog).toBeHidden();
  await expect(section.getByText('Article D', { exact: true })).toBeVisible();
});

test.describe('crop page growing methods (#2912, #3096)', () => {
  test.beforeEach(async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `crop-growing-methods-${testInfo.workerIndex}`);
  });

  test('adds, duplicates, orders and deletes methods on the crop page and shows them on the Sorte', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const species = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/crop-species/?page_size=1');
    const kultur = await apiRequest<{ id: number; name: string; crop_species: number }>(page, 'POST', '/crops/', {
      name: 'Methodensalat', crop_species: species.results[0].id,
      cultivation_types: ['pre_cultivation', 'direct_sowing'], growth_duration_days: 60,
    });
    await page.goto(`/app/crops?cropId=${kultur.id}`);
    const section = page.getByTestId('crop-growing-methods-detail');
    const entries = section.getByTestId('crop-growing-method-detail');
    const add = section.getByRole('button', { name: 'Anbauverfahren hinzufügen', exact: true });
    const dialog = page.getByRole('dialog', { name: /^Anbauverfahren (hinzufügen|bearbeiten)$/ });
    const save = async () => {
      await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    };

    await add.click();
    await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused();
    await page.keyboard.type('Pflanzsalat');
    const growth = dialog.getByRole('spinbutton', { name: 'Wachstumsdauer (Tage)' });
    await expect(growth).toHaveAttribute('placeholder', '60 (von der Kultur)');
    await growth.fill('70');
    await save();
    await expect(entries).toHaveCount(1);
    await expect(add).toBeFocused();

    await add.click();
    await page.keyboard.type('Schnittsalat');
    await dialog.getByRole('combobox', { name: 'Anbauart' }).click();
    await page.getByRole('option', { name: 'Direktsaat', exact: true }).click();
    const sowing = dialog.getByRole('group', { name: 'Direktsaatfenster' });
    await sowing.getByRole('button', { name: /^Hinzufügen ·/ }).click();
    await sowing.getByLabel('Von: Monatsdrittel').selectOption({ label: 'Anfang' });
    await sowing.getByLabel('Von: Monat', { exact: true }).selectOption({ label: 'März' });
    await sowing.getByLabel('Bis: Monatsdrittel').selectOption({ label: 'Ende' });
    await sowing.getByLabel('Bis: Monat', { exact: true }).selectOption({ label: 'Mai' });
    await expect(dialog.getByRole('group', { name: 'Pflanzfenster' })).toHaveCount(0);
    await save();
    await expect(entries.nth(1)).toContainText('März bis Mai');

    const chooseAction = async (method: string, action: string) => {
      await section.getByRole('button', { name: `Weitere Aktionen — ${method}`, exact: true }).press('Enter');
      await page.getByRole('menuitem', { name: action, exact: true }).press('Enter');
    };
    await chooseAction('Schnittsalat', 'Schnittsalat duplizieren');
    await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('Schnittsalat (Kopie)');
    await save();
    await expect(entries).toHaveCount(3);
    await chooseAction('Schnittsalat', 'Schnittsalat nach oben verschieben');
    await expect(entries.first()).toContainText('Schnittsalat');

    await chooseAction('Schnittsalat (Kopie)', 'Schnittsalat (Kopie) löschen');
    const confirmation = page.getByRole('dialog', { name: 'Anbauverfahren löschen?' });
    await expect(confirmation).toContainText('rechnen danach wieder mit den Werten der Kultur');
    await confirmation.getByRole('button', { name: 'Löschen', exact: true }).click();
    await expect(entries).toHaveCount(2);

    const crop = await apiRequest<{ growing_methods: { name: string; cultivation_type: string; growth_duration_days: number | null; timing_windows: unknown[] }[] }>(
      page, 'GET', `/crops/${kultur.id}/`);
    expect(crop.growing_methods.map(method => [method.name, method.cultivation_type, method.growth_duration_days, method.timing_windows.length]))
      .toEqual([['Schnittsalat', 'direct_sowing', null, 1], ['Pflanzsalat', 'pre_cultivation', 70, 0]]);

    for (const viewport of [{ width: 375, height: 800 }, { width: 812, height: 375 }]) {
      await page.setViewportSize(viewport);
      await expectNoHorizontalElementOverflow(entries.first());
      await section.getByRole('button', { name: 'Schnittsalat bearbeiten', exact: true }).click();
      await expectNoHorizontalElementOverflow(dialog);
      await expect(dialog.getByRole('button', { name: 'Speichern', exact: true })).toBeInViewport();
      await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
      await expect(dialog).toHaveCount(0);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    const sorte = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: kultur.name, crop_species: kultur.crop_species, variety: 'Grün',
    });
    await page.goto(`/app/crops?cropId=${sorte.id}`);
    await expect(section.getByText('Die Anbauverfahren der Kultur gelten auch für diese Sorte. Bearbeiten kannst du sie in der Kultur.')).toBeVisible();
    await expect(entries).toHaveCount(2);
    await expect(section.getByRole('button')).toHaveCount(0);
  });
});
