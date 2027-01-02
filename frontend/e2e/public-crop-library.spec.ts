import { expect, test, type Locator, type Page } from '@playwright/test';
import type { PublicCrop, PublicCropChangeProposal } from '../src/api/types';
import {
  apiRequest,
  expectNoHorizontalPageOverflow,
  fillLoginForm,
  invokeE2EAction,
  loginWithDeterministicProject,
  resetE2EScenario,
  submitLoginFormAndAwaitApp,
  waitForPageStable,
  openInvitationLogin,
} from './utils';
import fr from '../src/i18n/locales/fr/crops.json' with { type: 'json' };

type CropSpecies = {
  id: number;
  name: string;
};

type Crop = {
  id: number;
  name: string;
  variety: string;
};

type PublishResponse = {
  public_crop: {
    id: number;
    name: string;
    variety: string;
  };
};

async function publishUniquePublicCrop(
  page: Page,
  variety = `E2E Kollaboration ${Date.now()}`,
  nutrientDemand?: 'low' | 'medium' | 'high',
  ownSpecies?: CropSpecies,
  notes = 'Bestehende öffentliche Notiz.',
): Promise<PublishResponse['public_crop']> {
  const species = ownSpecies
    ?? (await apiRequest<{ results: CropSpecies[] }>(page, 'GET', '/crop-species/')).results[0];
  expect(species).toBeTruthy();
  const crop = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: species.name,
    variety,
    crop_species: species.id,
    cultivation_type: 'pre_cultivation',
    cultivation_types: ['pre_cultivation'],
    nutrient_demand: nutrientDemand,
    propagation_duration_days: 24,
    growth_duration_days: 42,
    harvest_duration_days: 14,
    thousand_kernel_weight_g: 1.2,
    notes,
  });
  const published = await apiRequest<PublishResponse>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
    accepted_public_library_terms: true,
    crop_species_id: species.id,
    original_language_code: 'de',
  });
  expect(published.public_crop, 'the crop was published live, not queued for moderation').toBeTruthy();
  return published.public_crop;
}

/** Publishes the project crop's notes as the entry's version in one language. */
async function shareNotes(page: Page, publicCropId: number, variety: string, language: string, notes: string): Promise<void> {
  const crops = await apiRequest<{ results: Crop[] }>(page, 'GET', '/crops/?page_size=200');
  const crop = crops.results.find((row) => row.variety === variety);
  expect(crop).toBeTruthy();
  await apiRequest(page, 'PATCH', `/crops/${crop!.id}/`, { notes });
  const entry = await apiRequest<PublicCrop>(page, 'GET', `/public-crops/${publicCropId}/`);
  await apiRequest(page, 'POST', `/crops/${crop!.id}/public-sync/`, {
    public_crop_id: publicCropId,
    base_version: entry.version,
    pull_fields: [],
    push_fields: ['notes'],
    notes_language_code: language,
    accepted_public_library_terms: true,
  });
}

test('library versions show changed notes per language and fit a phone', async ({ page, request }) => {
  const scenarioId = `version-notes-languages-${Date.now()}`;
  try {
    await loginWithDeterministicProject(page, request, scenarioId, {
      loginAsAdmin: true, languageCode: 'de', libraryModerator: true,
    });
    const variety = `Sprachnotizen ${Date.now()}`;
    const crop = await publishUniquePublicCrop(page, variety);
    const english = `Robust synthetic note ${'without-a-break-'.repeat(8)}for the version card.`;
    await shareNotes(page, crop.id, variety, 'en', english);
    await shareNotes(page, crop.id, variety, 'de', 'Verbesserte öffentliche Notiz.');

    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`/app/crop-library?cropId=${crop.id}&tab=versions`);
    await expect(page.getByRole('heading', { name: 'Version 3' })).toBeVisible();
    await expect(page.getByText('Notizen (Deutsch)', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Notizen (Englisch)', { exact: true })).toHaveCount(1);
    await expect(page.getByText('Nicht angegeben → Robust synthetic note')).toBeVisible();
    await expect(page.getByText('Bestehende öffentliche Notiz. → Verbesserte öffentliche Notiz.')).toHaveCount(1);
    await expect(page.getByText(/\{"/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Diskutieren' }).first()).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalPageOverflow(page);
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});

test('selected nutrient demand stays readable in both French filters', async ({ page, request }) => {
  const scenarioId = `nutrient-demand-filters-${Date.now()}`;
  try {
    await page.setViewportSize({ width: 768, height: 900 });
    // A publication on a proposed species is reviewed as a whole unless a library moderator
    // publishes it (#2578), and this spec needs the published entry, not a pending proposal.
    await loginWithDeterministicProject(page, request, scenarioId, {
      loginAsAdmin: true, languageCode: 'de', libraryModerator: true,
    });
    // Only the species-level public entry carries the nutrient demand. Its own species makes this
    // Sorte's publish create that entry, even after other specs published the shared first species (#2288).
    const species = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', { name: `Synthetic nutrient species ${scenarioId}` });
    const crop = await publishUniquePublicCrop(page, `Filtre nutritif ${scenarioId}`, 'medium', species);
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });

    for (const [path, popover] of [
      ['/app/crops', '#crop-filters-popover'],
      [`/app/crop-library?cropId=${crop.id}`, '#public-crop-filters-popover'],
    ]) {
      await page.goto(path);
      await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
      const advanced = page.getByRole('button', { name: fr.filters.openAdvanced, exact: true });
      const selector = page.getByRole('button', { name: fr.selectCrop, exact: true });
      await expect(advanced.or(selector).first()).toBeVisible();
      if (!await advanced.isVisible()) await selector.click();
      await advanced.click();
      const filter = page.locator(popover).getByRole('combobox', { name: fr.filters.nutrientDemand, exact: true });
      await filter.click();
      const label = fr.form.nutrientDemandMedium;
      await page.getByRole('option', { name: label, exact: true }).click();
      await expect(filter).toHaveText(label);
      await expect.poll(() => filter.evaluate((element) => element.scrollWidth - element.clientWidth))
        .toBeLessThanOrEqual(1);
    }
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});

test('public crop library supports quick import, moderator edit, versions, discussion, and mobile layout', async ({ page, request }) => {
  // Covers import, library browsing, a reload, a discussion thread, a moderator's edit,
  // version restore, and a full mobile-viewport re-check in one scenario —
  // comfortably over the default 60s budget on a loaded CI runner, so it
  // gets an explicit extension.
  test.setTimeout(120_000);

  const scenarioId = `public-crop-library-${Date.now()}`;

  try {
    // Only library moderators edit entries directly (#2417).
    await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true, libraryModerator: true });
    const publicCrop = await publishUniquePublicCrop(page);

    await page.goto('/app/crops');
    await waitForPageStable(page);
    // The library entry point lives inside the topbar's Import/Export menu
    // rather than being its own button. A click that lands while the crops
    // page is still settling can leave the menu closed, so reopen it until
    // the library entry shows up instead of waiting on a menu that never opens.
    const libraryMenuItem = page.getByRole('menuitem', { name: 'Aus Bibliothek importieren' });
    await expect(async () => {
      if (!(await libraryMenuItem.isVisible())) {
        await page.getByRole('button', { name: 'Import/Export' }).click();
      }
      await expect(libraryMenuItem).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 15_000 });
    await libraryMenuItem.click();
    const importDialog = page.getByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    await expect(importDialog).toBeVisible();
    await importDialog.getByLabel('Kulturen suchen').fill(publicCrop.variety);
    await expect(importDialog.getByRole('option', { name: new RegExp(publicCrop.variety) })).toBeVisible();
    await importDialog.getByRole('option', { name: new RegExp(publicCrop.variety) }).click();
    // Publishing already linked this identical project copy. The neutral linked
    // status confirms the link while preserving the browser context.
    await expect(importDialog.getByTestId('public-crop-link-status')).toHaveText('Bereits verknüpft');
    await expect(importDialog.getByLabel('Kulturen suchen')).toHaveValue(publicCrop.variety);
    await expect(importDialog).toBeVisible();
    await importDialog.getByRole('link', { name: 'Kulturbibliothek öffnen' }).click();
    await expect(page).toHaveURL(/\/app\/crop-library/);

    await page.goto('/app/crop-library');
    await expect(page.getByRole('heading', { name: 'Kulturbibliothek', exact: true })).toBeVisible();
    await expect(page.getByText('Die Kulturbibliothek wächst mit der Community')).toBeVisible();
    await expect(page.getByText('Teile deine bewährten Kulturen mit anderen.')).toBeVisible();
    await page.getByLabel('Kulturen suchen').fill(publicCrop.variety);
    await page.keyboard.press('Enter');
    await expect(page.getByText(publicCrop.variety).first()).toBeVisible();
    await page.getByText(publicCrop.variety).first().click();
    await expect(page.getByRole('heading', { name: 'Allgemeine Informationen' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Zeitplanung' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Saatgut' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Bibliotheksdaten' })).toBeVisible();
    const durations = page.getByText(/^(Anzuchtdauer|Wachstumsdauer|Erntedauer) \(Tage\)$/);
    await expect(durations).toHaveText(['Anzuchtdauer (Tage)', 'Wachstumsdauer (Tage)', 'Erntedauer (Tage)']);
    await expect(page.getByText('24 Tage')).toBeVisible();
    await expect(page.getByText('42 Tage')).toBeVisible();
    await expect(page.getByText('14 Tage')).toBeVisible();
    await expect(page.getByText('Bestehende öffentliche Notiz.')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`cropId=${publicCrop.id}`));

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Bibliotheksdaten' })).toBeVisible();
    await expect(page.getByText(publicCrop.variety).first()).toBeVisible();

    await page.goto('/app/crops');
    await page.goto('/app/crop-library');
    await expect(page.getByRole('heading', { name: 'Allgemeine Informationen' })).toBeVisible();
    await expect(page.getByText(publicCrop.variety).first()).toBeVisible();

    await expect(page.getByTestId('public-crop-link-status')).toHaveText('Bereits verknüpft');
    await expect(page.getByRole('button', { name: 'Im Projekt aktualisieren', exact: true })).toHaveCount(0);

    await page.getByRole('tab', { name: /Diskussion/ }).click();
    await expect(page.getByText('Noch keine Diskussionen')).toBeVisible();
    await page.getByRole('button', { name: 'Neue Diskussion' }).click();
    await page.getByLabel('Titel').fill('Wachstumszeit prüfen');
    await page.getByLabel('Kommentar').fill('E2E-Kommentar zur öffentlichen Kultur.');
    await page.getByRole('button', { name: 'Diskussion starten' }).click();
    await page.getByText('Wachstumszeit prüfen').click();
    await expect(page.getByText('E2E-Kommentar zur öffentlichen Kultur.')).toBeVisible();
    await page.getByRole('button', { name: 'Antworten' }).click();
    await page.getByRole('textbox', { name: 'Antwort' }).fill('E2E-Antwort.');
    await page.getByRole('button', { name: 'Absenden' }).click();
    await expect(page.getByText('E2E-Antwort.')).toBeVisible();

    // Posting focuses the new reply, which can scroll the page while the tab
    // is clicked; a click that lands mid-scroll is lost (seen in CI only), so
    // retry until the tab is actually selected.
    const detailsTab = page.getByRole('tab', { name: /Details/ });
    await expect(async () => {
      await detailsTab.click();
      await expect(detailsTab).toHaveAttribute('aria-selected', 'true', { timeout: 1_000 });
    }).toPass();
    await expect(page.getByRole('heading', { name: 'Allgemeine Informationen' })).toBeVisible();
    await page.getByTestId('public-crop-detail-header').getByRole('button', { name: 'Bearbeiten' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Öffentliche Kultur bearbeiten' });
    await expect(editDialog).toBeVisible();
    const durationInputs = editDialog.getByRole('spinbutton', { name: /^(Anzuchtdauer|Wachstumsdauer|Erntedauer) \(Tage\)$/ });
    for (const [index, value] of ['24', '42', '14'].entries()) {
      await expect(durationInputs.nth(index)).toHaveValue(value);
    }
    const growthDurationInput = editDialog.getByLabel('Wachstumsdauer (Tage)', { exact: true });
    await expect(growthDurationInput).toHaveValue('42');
    await growthDurationInput.fill('48');
    await expect(growthDurationInput).toHaveValue('48');
    const saveButton = editDialog.getByRole('button', { name: 'Bibliothek aktualisieren' });
    await expect(saveButton).toBeEnabled();
    const [saveResponse] = await Promise.all([
      page.waitForResponse((response) => (
        response.url().includes(`/api/public-crops/${publicCrop.id}/`)
        && response.request().method() === 'PATCH'
      )),
      page.keyboard.press('Control+S'),
    ]);
    expect(saveResponse.ok()).toBeTruthy();
    await expect(editDialog).not.toBeVisible();
    await expect(page.getByText('48 Tage')).toBeVisible();
    await expect(page.getByTestId('public-crop-detail-header').getByRole('button', { name: 'Übersetzen' })).toHaveCount(0);

    await page.getByRole('tab', { name: /Versionen/ }).click();
    await expect(page.getByRole('heading', { name: 'Version 2' })).toBeVisible();
    await expect(page.getByText('Aktuelle Version')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Version 1' })).toBeVisible();
    await page.getByRole('button', { name: 'Wiederherstellen' }).click();
    await expect(page.getByRole('heading', { name: 'Version 3' })).toBeVisible();
    await expect(page.getByText('Aus Version 1 wiederhergestellt')).toBeVisible();
    await page.getByRole('tab', { name: /Details/ }).click();
    await expect(page.getByText('42 Tage')).toBeVisible();
    await expect(page.getByText('Bestehende öffentliche Notiz.')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Kulturbibliothek', exact: true })).toBeVisible();
    await expect(page.getByLabel('Kulturen suchen')).not.toBeVisible();
    await page.getByRole('button', { name: 'Kultur auswählen' }).click();
    const mobileSelector = page.getByRole('dialog', { name: 'Kultur auswählen' });
    await expect(mobileSelector).toBeVisible();
    await mobileSelector.getByLabel('Kulturen suchen').fill(publicCrop.variety);
    await mobileSelector.getByRole('option', { name: new RegExp(publicCrop.variety) }).click();
    await expect(mobileSelector).not.toBeVisible();
    await expect(page.getByText(publicCrop.variety).first()).toBeVisible();
    await expect(page.locator('body')).not.toHaveCSS('overflow-x', 'scroll');
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});

const quickImportDialog = (page: Page): Locator => page.getByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
const libraryResult = (page: Page, variety: string): Locator =>
  quickImportDialog(page).getByRole('option', { name: new RegExp(variety) });
const libraryEntryHeading = (page: Page, variety: string): Locator =>
  quickImportDialog(page).getByRole('heading', { level: 6, name: new RegExp(variety) });

/**
 * Publishes two varieties from the fixture project, then switches to a new,
 * empty project in which neither is imported yet.
 */
async function publishTwoEntriesForAnotherProject(page: Page, label: string): Promise<PublishResponse['public_crop'][]> {
  const entries = [
    await publishUniquePublicCrop(page, `${label} Alpha`),
    await publishUniquePublicCrop(page, `${label} Beta`),
  ];
  const target = await apiRequest<{ id: number }>(page, 'POST', '/projects/', { name: `${label} Zielbetrieb` });
  await apiRequest(page, 'POST', '/projects-switch/', { project_id: target.id });
  await page.evaluate((id) => localStorage.setItem('activeProjectId', String(id)), target.id);
  return entries;
}

async function openQuickImportDialog(page: Page, query: string): Promise<void> {
  await page.goto('/app/crops?library=true');
  await expect(quickImportDialog(page)).toBeVisible();
  await quickImportDialog(page).getByLabel('Kulturen suchen').fill(query);
}

async function openLibraryEntry(page: Page, variety: string): Promise<void> {
  await libraryResult(page, variety).tap();
  await expect(libraryEntryHeading(page, variety)).toBeVisible();
  await expect(libraryResult(page, variety)).toHaveCount(0);
}

/** Imports the open entry and returns the ID of the crop it created. */
async function importOpenLibraryEntry(page: Page, entry: PublishResponse['public_crop']): Promise<number> {
  const dialog = quickImportDialog(page);
  const [importResponse] = await Promise.all([
    page.waitForResponse((response) => (
      response.url().includes(`/api/public-crops/${entry.id}/import/`)
      && response.request().method() === 'POST'
    )),
    dialog.getByRole('button', { name: 'Importieren und verknüpfen', exact: true }).tap(),
  ]);
  expect(importResponse.ok()).toBeTruthy();
  await expect(dialog.getByTestId('public-crop-link-status')).toHaveText('Bereits verknüpft');
  await expect(libraryEntryHeading(page, entry.variety)).toBeVisible();
  const { crop } = await importResponse.json() as { crop: { id: number } };
  return crop.id;
}

/** Returns the species' general library entry (without a variety), publishing one if it is missing. */
async function ensureGeneralLibraryEntry(page: Page): Promise<{ species: CropSpecies; entry: PublishResponse['public_crop'] }> {
  const { results } = await apiRequest<{ results: CropSpecies[] }>(page, 'GET', '/crop-species/');
  const species = results[0];
  expect(species).toBeTruthy();
  const catalog = await apiRequest<{ results: (PublishResponse['public_crop'] & { crop_species: number | null })[] }>(
    page, 'GET', `/public-crops/?q=${encodeURIComponent(species.name)}&page_size=500`,
  );
  const existing = catalog.results.find((entry) => !entry.variety && entry.crop_species === species.id);
  if (existing) {
    return { species, entry: existing };
  }
  const crop = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: species.name, crop_species: species.id, variety: '', growth_duration_days: 42, harvest_duration_days: 14,
  });
  const published = await apiRequest<PublishResponse>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
    accepted_public_library_terms: true, crop_species_id: species.id, publish_as_general: true, original_language_code: 'de',
  });
  return { species, entry: published.public_crop };
}

const libraryHistoryKeys = (page: Page): Promise<string[]> => page.evaluate(
  () => Object.keys(window.history.state ?? {}).filter((key) => key.startsWith('openFarmPlannerPublicCropLibrary')),
);

test('publication returns keyboard focus to the crop row when its status changes', async ({ page, request }) => {
  const scenarioId = `publish-row-focus-${Date.now()}`;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
    await publishUniquePublicCrop(page, `Terms fixture ${scenarioId}`);
    const { results: [species] } = await apiRequest<{ results: CropSpecies[] }>(page, 'GET', '/crop-species/');
    const variety = `Tastatursorte ${scenarioId}`;
    const crop = await apiRequest<Crop>(page, 'POST', '/crops/', {
      name: species.name,
      variety,
      crop_species: species.id,
      growth_duration_days: 42,
      harvest_duration_days: 14,
    });
    await page.goto(`/app/crops?cropId=${crop.id}`);

    const list = page.getByRole('listbox', { name: 'Kulturen' });
    const row = list.getByRole('option', { name: new RegExp(variety) });
    const status = row.getByTestId('crop-list-library-status');
    await row.focus();
    await page.keyboard.press('Tab');
    await expect(status).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: `Sorte „${variety}“ veröffentlichen` });
    const submit = dialog.getByRole('button', { name: 'Beitragen', exact: true });
    await expect(submit).toBeEnabled();
    const [published] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith(`/api/crops/${crop.id}/publish-public/`)
        && response.request().method() === 'POST'),
      submit.press('Enter'),
    ]);
    expect(published.ok()).toBeTruthy();
    await expect(dialog).toBeHidden();
    await expect(status).toHaveRole('img');
    await expect(row).toBeFocused();
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});

test.describe('quick import dialog on touch phones', () => {
  test.use({ hasTouch: true });

  // The touch itself dismisses the message, which must not slide over the button
  // on its way out and swallow the click that follows.
  test('one tap on Schließen closes the dialog while the import message is shown', async ({ page, request }) => {
    const scenarioId = `public-crop-library-message-${Date.now()}`;
    try {
      await page.setViewportSize({ width: 375, height: 800 });
      await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
      const label = `E2E Meldung ${Date.now()}`;
      const [entry] = await publishTwoEntriesForAnotherProject(page, label);
      await openQuickImportDialog(page, label);
      await openLibraryEntry(page, entry.variety);
      await importOpenLibraryEntry(page, entry);
      await expect(page.getByRole('alert').filter({ hasText: 'wurde in dieses Projekt importiert' })).toBeVisible();
      await quickImportDialog(page).getByRole('button', { name: 'Schließen', exact: true }).tap();
      await expect(quickImportDialog(page)).toBeHidden();
    } finally {
      await resetE2EScenario(request, scenarioId);
    }
  });

  for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }]) {
    test(`returns from an entry to the results at ${viewport.width}x${viewport.height}`, async ({ page, request }) => {
      const scenarioId = `public-crop-library-back-${viewport.width}-${Date.now()}`;

      try {
        await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
        const label = `E2E Rückweg ${Date.now()}`;
        const [first, second] = await publishTwoEntriesForAnotherProject(page, label);
        await page.setViewportSize(viewport);
        const dialog = quickImportDialog(page);
        const search = dialog.getByLabel('Kulturen suchen');

        // Browser/Android Back leaves an entry for the results first and
        // closes the dialog only from the list.
        await openQuickImportDialog(page, label);
        await openLibraryEntry(page, first.variety);
        await page.goBack();
        await expect(libraryResult(page, first.variety)).toBeFocused();
        await expect(libraryEntryHeading(page, first.variety)).toHaveCount(0);
        await expect(search).toHaveValue(label);
        await page.goBack();
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(/\/app\/crops$/);

        // Cancel in an entry still closes the whole dialog and consumes the
        // entry's history step, so a later Back does not land on a stale one.
        await openQuickImportDialog(page, label);
        await openLibraryEntry(page, first.variety);
        await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).tap();
        await expect(dialog).toBeHidden();
        await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);

        // The back control returns to the same results; another entry can
        // then be selected and imported.
        await openQuickImportDialog(page, label);
        await openLibraryEntry(page, first.variety);
        await dialog.getByRole('button', { name: 'Zurück zur Liste', exact: true }).tap();
        await expect(libraryResult(page, first.variety)).toBeFocused();
        await expect(search).toHaveValue(label);
        await expect(dialog.getByRole('button', { name: 'Zurück zur Liste', exact: true })).toHaveCount(0);
        await openLibraryEntry(page, second.variety);
        const secondImportedCropId = await importOpenLibraryEntry(page, second);

        // Back while the dialog is open still steps from the entry to the
        // results and then closes the dialog, keeping the imported crop URL.
        await page.goBack();
        await expect(libraryResult(page, second.variety)).toBeFocused();
        await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${secondImportedCropId}$`));
        await page.goBack();
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${secondImportedCropId}$`));
        await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);
        await page.goto('/app/suppliers');
        await page.goto('/app/crops');
        await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${secondImportedCropId}$`));

        // Importing selects the new crop by replacing the URL. Closing the
        // dialog afterwards keeps that URL and leaves no stale entries, so a
        // single Back leaves the Crops page (#2173).
        await page.goto('/app/suppliers');
        await openQuickImportDialog(page, label);
        await openLibraryEntry(page, first.variety);
        const importedCropId = await importOpenLibraryEntry(page, first);
        await dialog.getByRole('button', { name: 'Schließen', exact: true }).tap();
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${importedCropId}$`));
        await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);
        await page.goBack();
        await expect(page).toHaveURL(/\/app\/suppliers$/);

        // Opening the full library from an entry leaves both of the dialog's
        // history steps first, so Back returns to the Crops page with the
        // dialog closed and the next Back leaves it, without dead stops.
        await openQuickImportDialog(page, label);
        await openLibraryEntry(page, second.variety);
        await dialog.getByRole('link', { name: 'Kulturbibliothek öffnen', exact: true }).tap();
        await expect(page).toHaveURL(/\/app\/crop-library$/);
        await expect(dialog).toBeHidden();
        await page.goBack();
        // The Crops page restores the crop selected by the earlier import.
        await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${importedCropId}$`));
        await expect(dialog).toBeHidden();
        expect(await libraryHistoryKeys(page)).toEqual([]);
        await page.goBack();
        await expect(page).toHaveURL(/\/app\/suppliers$/);
      } finally {
        await resetE2EScenario(request, scenarioId);
      }
    });
  }

  test('leaves no dead history stop when Forward follows Back at 375x800 (#2190)', async ({ page, request }) => {
    const scenarioId = `public-crop-library-forward-back-${Date.now()}`;

    try {
      await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
      const label = `E2E Vorwärts ${Date.now()}`;
      const [first] = await publishTwoEntriesForAnotherProject(page, label);
      await page.setViewportSize({ width: 375, height: 800 });
      const dialog = quickImportDialog(page);

      // Single dialog: Back closes it, Forward bounces off the stale entry,
      // and the next Back leaves Crops for Suppliers without a dead stop.
      await page.goto('/app/suppliers');
      await openQuickImportDialog(page, label);
      await expect.poll(() => libraryHistoryKeys(page)).toEqual(['openFarmPlannerPublicCropLibrary']);
      await page.goBack();
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/\/app\/crops$/);
      await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);

      await page.goForward();
      await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/\/app\/crops$/);

      await page.goBack();
      await expect(page).toHaveURL(/\/app\/suppliers$/);

      // Entry step: Back returns to results, Forward bounces off the stale
      // entry step, and the next Back closes the dialog immediately.
      await openQuickImportDialog(page, label);
      await openLibraryEntry(page, first.variety);
      await expect.poll(() => libraryHistoryKeys(page)).toEqual([
        'openFarmPlannerPublicCropLibrary',
        'openFarmPlannerPublicCropLibraryDetail',
      ]);
      await page.goBack();
      await expect(libraryResult(page, first.variety)).toBeFocused();
      await expect(libraryEntryHeading(page, first.variety)).toHaveCount(0);
      await expect.poll(() => libraryHistoryKeys(page)).toEqual(['openFarmPlannerPublicCropLibrary']);

      await page.goForward();
      await expect.poll(() => libraryHistoryKeys(page)).toEqual(['openFarmPlannerPublicCropLibrary']);
      await expect(libraryEntryHeading(page, first.variety)).toHaveCount(0);
      await expect(libraryResult(page, first.variety)).toBeVisible();

      await page.goBack();
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/\/app\/crops$/);
      await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);

      // After closing the dialog too, Forward bounces off its stale entry
      // and the next Back leaves Crops directly.
      await page.goForward();
      await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);
      await expect(dialog).toBeHidden();
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/suppliers$/);
    } finally {
      await resetE2EScenario(request, scenarioId);
    }
  });

  test('lets Back close only the mobile filter and keep the current results', async ({ page, request }) => {
    const scenarioId = `public-crop-library-filter-back-${Date.now()}`;

    try {
      await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
      const label = `E2E Filterrückweg ${Date.now()}`;
      const [first, second] = await publishTwoEntriesForAnotherProject(page, label);
      const dialog = quickImportDialog(page);
      const filter = dialog.getByRole('button', { name: 'Erweiterte Filter öffnen', exact: true });
      const popover = page.locator('#public-crop-filters-popover');

      for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }]) {
        await page.setViewportSize(viewport);
        await openQuickImportDialog(page, label);
        await expect(libraryResult(page, second.variety)).toBeVisible();
        await filter.tap();
        await popover.getByRole('combobox', { name: 'Sorte', exact: true }).tap();
        await page.getByRole('option', { name: first.variety, exact: true }).tap();
        await expect(popover).toBeVisible();

        await page.goBack();
        await expect(popover).toBeHidden();
        await expect(filter).toBeFocused();
        await expect(dialog.getByLabel('Kulturen suchen')).toHaveValue(label);
        await expect(libraryResult(page, first.variety)).toBeVisible();
        await expect(libraryResult(page, second.variety)).toHaveCount(0);
        await expect.poll(() => libraryHistoryKeys(page)).toEqual(['openFarmPlannerPublicCropLibrary']);

        await page.goBack();
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(/\/app\/crops$/);
        await expect.poll(() => libraryHistoryKeys(page)).toEqual([]);
      }
    } finally {
      await resetE2EScenario(request, scenarioId);
    }
  });

  test('lets Back close the variety selection on top of an entry first at 375x800', async ({ page, request }) => {
    const scenarioId = `public-crop-library-variety-back-${Date.now()}`;

    try {
      await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
      const { species, entry } = await ensureGeneralLibraryEntry(page);
      await publishTwoEntriesForAnotherProject(page, `E2E Sortenauswahl ${Date.now()}`);
      await page.setViewportSize({ width: 375, height: 800 });
      const dialog = quickImportDialog(page);
      const speciesResult = dialog.getByRole('option', { name: species.name, exact: true });
      const speciesHeading = dialog.getByRole('heading', { level: 6, name: species.name, exact: true });
      const varietySelection = page.getByRole('dialog', { name: 'Sorten auswählen' });
      const entryHistoryKeys = ['openFarmPlannerPublicCropLibrary', 'openFarmPlannerPublicCropLibraryDetail'];
      const openVarietySelection = async (): Promise<void> => {
        await openQuickImportDialog(page, species.name);
        await speciesResult.tap();
        await expect(speciesHeading).toBeVisible();
        await dialog.getByRole('button', { name: 'Kultur importieren', exact: true }).tap();
        await expect(varietySelection).toBeVisible();
      };

      // Back closes the variety selection and keeps the entry underneath,
      // then returns to the results and finally closes the dialog.
      await page.goto('/app/suppliers');
      await openVarietySelection();
      await page.goBack();
      await expect(varietySelection).toBeHidden();
      await expect(speciesHeading).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Kultur importieren', exact: true })).toBeFocused();
      await expect.poll(() => libraryHistoryKeys(page)).toEqual(entryHistoryKeys);
      await page.goBack();
      await expect(speciesResult).toBeFocused();
      await page.goBack();
      await expect(dialog).toBeHidden();
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/suppliers$/);

      // A successful import closes the selection itself and selects the new
      // crop by replacing the URL; the entry and the history below it stay.
      await openVarietySelection();
      await varietySelection.getByRole('checkbox', { name: /^Alle auswählbaren Sorten/ }).uncheck();
      const [importResponse] = await Promise.all([
        page.waitForResponse((response) => (
          response.url().includes(`/api/public-crops/${entry.id}/import-selection/`)
          && response.request().method() === 'POST'
        )),
        varietySelection.getByRole('button', { name: 'Kultur importieren', exact: true }).tap(),
      ]);
      expect(importResponse.ok()).toBeTruthy();
      const { entries } = await importResponse.json() as { entries: { crop_id: number }[] };
      await expect(varietySelection).toBeHidden();
      await expect(speciesHeading).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/app/crops\\?cropId=${entries[0].crop_id}$`));
      await expect.poll(() => libraryHistoryKeys(page)).toEqual(entryHistoryKeys);
      await page.goBack();
      await expect(speciesResult).toBeFocused();
      await page.goBack();
      await expect(dialog).toBeHidden();
      await page.goBack();
      await expect(page).toHaveURL(/\/app\/suppliers$/);
    } finally {
      await resetE2EScenario(request, scenarioId);
    }
  });
});

test('an ordinary user cannot open or call the direct library editor', async ({ page, request }) => {
  const scenarioId = `public-crop-library-ordinary-${Date.now()}`;

  try {
    await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
    const publicCrop = await publishUniquePublicCrop(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/app/crop-library?cropId=${publicCrop.id}`);
    await expect(page.getByRole('heading', { name: 'Allgemeine Informationen' })).toBeVisible();

    const edit = page.getByTestId('public-crop-detail-header').getByRole('button', { name: 'Bearbeiten' });
    await expect(edit).toBeDisabled();
    await edit.locator('..').hover();
    await expect(page.getByRole('tooltip')).toHaveText('Nur Moderatoren können Bibliothekseinträge direkt bearbeiten.');
    await page.keyboard.press('Alt+E');
    await expect(page.getByRole('dialog', { name: 'Öffentliche Kultur bearbeiten' })).toHaveCount(0);

    // The server enforces the boundary too, not only the disabled button.
    const direct = await page.evaluate(async (entryId) => {
      const csrfToken = document.cookie.split('; ').find((row) => row.startsWith('csrftoken='))?.split('=')[1] ?? '';
      const response = await fetch(`/api/public-crops/${entryId}/`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
        body: JSON.stringify({ notes: 'Direct write' }),
      });
      return { status: response.status, body: await response.json() as { code?: string } };
    }, publicCrop.id);
    expect(direct.status).toBe(403);
    expect(direct.body.code).toBe('library_editor_moderator_required');

    await page.setViewportSize({ width: 375, height: 800 });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Kulturbibliothek', exact: true })).toBeVisible();
    await expect(page.getByText('Nur Moderatoren können Bibliothekseinträge direkt bearbeiten.')).toHaveCount(0);
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(375);
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});

test('quick import dialog keeps its desktop split view without a back control', async ({ page, request }) => {
  const scenarioId = `public-crop-library-desktop-${Date.now()}`;

  try {
    await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true });
    const label = `E2E Geteilt ${Date.now()}`;
    const [first] = await publishTwoEntriesForAnotherProject(page, label);
    await page.setViewportSize({ width: 1440, height: 900 });

    await openQuickImportDialog(page, label);
    await libraryResult(page, first.variety).click();
    await expect(libraryEntryHeading(page, first.variety)).toBeVisible();
    await expect(libraryResult(page, first.variety)).toBeVisible();
    const dialog = quickImportDialog(page);
    await expect(dialog.getByRole('button', { name: 'Zurück zur Liste', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Erweiterte Filter öffnen', exact: true }).click();
    const popover = page.locator('#public-crop-filters-popover');
    await expect(popover).toBeVisible();
    expect(await libraryHistoryKeys(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(libraryEntryHeading(page, first.variety)).toBeVisible();
    expect(await libraryHistoryKeys(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(quickImportDialog(page)).toBeHidden();
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});

test('my contributions shows status, field diff, moderator comment, withdraw, and admin-only project scope', async ({ page, browser, request }, testInfo) => {
  test.setTimeout(240_000);
  const scenarioId = `my-contributions-${Date.now()}`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();

  try {
    await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
    const fixture = await invokeE2EAction(request, 'setup', {
      scenario_id: scenarioId,
      invitation_state: 'pending',
      library_moderator: true,
      invitee_new_trust: true,
    }) as {
      inviteUrl: string;
      admin: { email: string; password: string };
      invitee: { email: string; password: string };
    };

    // 1. Admin (library moderator) publishes a fresh public crop.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await fillLoginForm(page, fixture.admin);
    await submitLoginFormAndAwaitApp(page, fixture.admin);
    const variety = `E2E Beiträge ${Date.now()}`;
    const publicCrop = await publishUniquePublicCrop(page, variety);

    // 2. Invitee accepts invite as normal project member, imports the crop, pushes a sync edit
    //    (source_project = project) and submits a standalone edit proposal (no source_project).
    await memberPage.setViewportSize({ width: 1440, height: 900 });
    await openInvitationLogin(memberPage, fixture.inviteUrl);
    await fillLoginForm(memberPage, fixture.invitee);
    await submitLoginFormAndAwaitApp(memberPage, fixture.invitee);

    const imported = await apiRequest<{ crop: Crop }>(
      memberPage,
      'POST',
      `/public-crops/${publicCrop.id}/import/`,
      { mode: 'new' },
    );
    await apiRequest(memberPage, 'PATCH', `/crops/${imported.crop.id}/`, {
      growth_duration_days: 58,
      notes: 'Praxiserfahrung vom Versuchsbeet.',
    });
    const syncPush = await apiRequest<{ operation: string; change_proposal: { id: number } }>(
      memberPage,
      'POST',
      `/crops/${imported.crop.id}/public-sync/`,
      {
        public_crop_id: publicCrop.id,
        base_version: 1,
        pull_fields: [],
        push_fields: ['growth_duration_days', 'notes'],
        accepted_public_library_terms: true,
      },
    );
    expect(syncPush.operation).toBe('pending_moderation');
    const syncProposalId = syncPush.change_proposal.id;

    // A Sorte of a species without a published general entry would also create that entry, which an
    // ordinary account submits for review as a whole (#2419); its own species keeps this independent
    // of what other specs published.
    const extraSpecies = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', { name: `Synthetic draft species ${scenarioId}` });
    const draftCrop = await apiRequest<Crop>(memberPage, 'POST', '/crops/', {
      name: extraSpecies.name,
      variety: `E2E Entwurf ${Date.now()}`,
      crop_species: extraSpecies.id,
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'],
      growth_duration_days: 45,
      harvest_duration_days: 15,
    });
    const newPublish = await apiRequest<{ operation: string; change_proposal: { id: number } }>(
      memberPage,
      'POST',
      `/crops/${draftCrop.id}/publish-public/`,
      {
        accepted_public_library_terms: true,
        crop_species_id: extraSpecies.id,
        original_language_code: 'de',
      },
    );
    expect(newPublish.operation).toBe('pending_moderation');
    const newPublishProposalId = newPublish.change_proposal.id;

    // 3. Normal member clicks the "Vorschlag in Prüfung" chip on the linked crop -> My contributions.
    await memberPage.goto('/app/crops');
    await waitForPageStable(memberPage);
    await memberPage.getByLabel('Kulturen suchen', { exact: true }).fill(variety);
    await memberPage.locator('tr', { hasText: '58 Tage' }).click();
    const pendingChip = memberPage.getByRole('button', { name: 'Vorschlag in Prüfung', exact: true });
    await expect(pendingChip).toBeVisible();
    await pendingChip.click();

    await expect(memberPage).toHaveURL(new RegExp(`/app/crop-library\\?.*view=contributions`));
    await expect(memberPage.getByTestId('my-contributions-view')).toBeVisible();
    // Normal member must NOT see the project-admin scope toggle.
    await expect(memberPage.getByTestId('contributions-scope-toggle')).toHaveCount(0);
    // Scoped to the linked public crop initially via publicCropId chip.
    await expect(memberPage.getByTestId('contributions-public-crop-filter-chip')).toBeVisible();
    await expect(memberPage.getByTestId(`contribution-row-${syncProposalId}`)).toBeVisible();
    // Clear the publicCropId filter chip to view all own contributions.
    await memberPage.getByTestId('contributions-public-crop-filter-chip').locator('.MuiChip-deleteIcon').click();
    await expect(memberPage.getByTestId('contributions-filter-all')).toContainText('(2)');
    await expect(memberPage.getByTestId('contributions-filter-pending')).toContainText('(2)');
    await expect(memberPage.getByTestId(`contribution-row-${syncProposalId}`)).toBeVisible();
    await expect(memberPage.getByTestId(`contribution-row-${newPublishProposalId}`)).toBeVisible();

    // 4. Withdraw the new_publish proposal with explicit confirmation.
    await memberPage.getByTestId(`contribution-withdraw-${newPublishProposalId}`).click();
    const confirmDialog = memberPage.getByRole('dialog');
    await expect(confirmDialog).toContainText('Beitrag zurückziehen?');
    await confirmDialog.getByRole('button', { name: 'Beitrag zurückziehen', exact: true }).click();
    await expect(memberPage.getByTestId('contributions-filter-pending')).toContainText('(1)');
    await expect(memberPage.getByTestId('contributions-filter-withdrawn')).toContainText('(1)');

    // 4b. The moderator asks a question from the review dialog; the contribution stays pending (#2753).
    await page.goto(`/app/public-library-moderation?contributionId=${syncProposalId}`);
    await waitForPageStable(page);
    const questionDialog = page.getByRole('dialog', { name: 'Beitrag prüfen' });

    // An unsaved note is discarded only on request, never dropped by a decision (#3390).
    const discardNote = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
    const dropText = page.getByRole('dialog', { name: 'Nicht gespeicherten Text verwerfen?' });
    const noteField = page.getByTestId('contribution-internal-note-input');
    const cancelNote = page.getByTestId('contribution-internal-notes').getByRole('button', { name: 'Abbrechen' });
    for (const [width, height] of [[375, 800], [844, 390], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await page.getByTestId('contribution-internal-note-open').click();
      await noteField.fill('Quelle noch offen');
      await page.screenshot({ path: testInfo.outputPath(`discard-field-${width}x${height}.png`), animations: 'disabled' });

      await cancelNote.focus();
      await page.keyboard.press('Enter');
      await expect(discardNote).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`discard-question-${width}x${height}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(discardNote).toBeHidden();
      await expect(noteField).toBeFocused();
      await expect(noteField).toHaveValue('Quelle noch offen');

      await questionDialog.getByRole('button', { name: 'Ablehnen', exact: true }).click();
      await expect(dropText).toContainText('Die nicht gespeicherte interne Notiz geht verloren.');
      await page.screenshot({ path: testInfo.outputPath(`discard-decision-${width}x${height}.png`), animations: 'disabled' });
      await dropText.getByRole('button', { name: 'Weiter bearbeiten' }).press('Enter');
      await expect(dropText).toBeHidden();
      await expect(noteField).toBeFocused();

      await cancelNote.click();
      await discardNote.getByRole('button', { name: 'Verwerfen' }).click();
      await expect(noteField).toHaveCount(0);
      await expect(page.getByTestId('contribution-internal-note-open')).toBeFocused();
    }

    await questionDialog.getByRole('button', { name: 'Rückfrage stellen' }).click();
    await questionDialog.getByRole('textbox', { name: 'Rückfrage an die einreichende Person' })
      .fill('Woher stammen die 58 Tage?');
    await questionDialog.getByRole('button', { name: 'Rückfrage senden' }).click();
    await expect(questionDialog.getByTestId('contribution-message')).toContainText('Woher stammen die 58 Tage?');
    await questionDialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await expect(page.getByTestId(`proposal-message-state-${syncProposalId}`)).toHaveText('Rückfrage offen');

    // 5. Moderator partially approves the project sync proposal with a comment.
    const review = await apiRequest<{ current_version: number; proposal_updated_at: string }>(
      page,
      'GET',
      `/public-crops/${publicCrop.id}/change-proposals/${syncProposalId}/review/`,
    );
    await apiRequest(
      page,
      'POST',
      `/public-crops/${publicCrop.id}/change-proposals/${syncProposalId}/approve/`,
      {
        review_note: 'Notiz übernommen, Kulturdauer bleibt regional verschieden.',
        expected_version: review.current_version,
        expected_proposal_updated_at: review.proposal_updated_at,
        group_decisions: [
          { group: 'notes', decision: 'accept', note: 'Hilfreiche Praxisnotiz.' },
          { group: 'growth_duration_pre_cultivation_days', decision: 'reject', note: 'Bleibt beim bisherigen Richtwert.' },
        ],
      },
    );

    // 6. Project admin switches to "Beiträge aus diesem Projekt" (read-only) and sees project contributions.
    await page.goto('/app/crop-library?view=contributions');
    await waitForPageStable(page);
    await expect(page.getByTestId('contributions-scope-toggle')).toBeVisible();
    await page.getByTestId('contributions-scope-toggle').getByRole('button', { name: /Beiträge aus diesem Projekt/ }).click();

    await expect(page.getByTestId(`contribution-row-${syncProposalId}`)).toBeVisible();
    await expect(page.getByTestId(`contribution-row-${newPublishProposalId}`)).toBeVisible();
    await expect(page.getByTestId(`contribution-withdraw-${syncProposalId}`)).toHaveCount(0);

    await page.getByTestId(`contribution-open-${syncProposalId}`).click();
    const adminDialog = page.getByTestId('contribution-detail-dialog');
    await expect(adminDialog).toBeVisible();
    await expect(adminDialog.getByTestId('contribution-detail-status')).toContainText('Teilweise angenommen');
    await expect(adminDialog.getByTestId('contribution-moderator-comment')).toContainText(
      'Notiz übernommen, Kulturdauer bleibt regional verschieden.',
    );
    await expect(adminDialog).toContainText('Hilfreiche Praxisnotiz.');
    await expect(adminDialog).toContainText('Bleibt beim bisherigen Richtwert.');
    await expect(adminDialog.getByTestId('contribution-detail-withdraw')).toHaveCount(0);
    await adminDialog.getByRole('button', { name: 'Schließen', exact: true }).last().click();
    await expect(adminDialog).toBeHidden();

    // 7. Contributor filters to partially approved, inspects detail, opens library entry, and checks mobile reflow.
    await memberPage.goto('/app/crop-library?view=contributions');
    await waitForPageStable(memberPage);
    await memberPage.getByTestId('contributions-filter-partially_approved').click();
    await expect(memberPage.getByTestId(`contribution-row-${syncProposalId}`)).toBeVisible();
    await expect(memberPage.getByTestId(`contribution-row-${newPublishProposalId}`)).toHaveCount(0);

    await memberPage.getByTestId(`contribution-open-${syncProposalId}`).click();
    const memberDialog = memberPage.getByTestId('contribution-detail-dialog');
    await expect(memberDialog.getByTestId('contribution-moderator-comment')).toContainText(
      'Notiz übernommen, Kulturdauer bleibt regional verschieden.',
    );
    // The question comes before the decision note; the contributor replies afterwards (#2753).
    await expect(memberDialog.getByTestId('contribution-message').first()).toContainText('Woher stammen die 58 Tage?');
    await memberDialog.getByRole('button', { name: 'Antworten' }).click();
    // An unsent reply survives a click beside the dialog; every other way out asks first (#3390).
    const replyField = memberPage.getByTestId('contribution-message-input');
    const discardReply = memberPage.getByRole('dialog', { name: 'Änderungen verwerfen?' });
    await replyField.fill('Noch nicht gesendet');
    await memberPage.mouse.click(10, 450);
    await expect(replyField).toHaveValue('Noch nicht gesendet');
    await expect(discardReply).toHaveCount(0);
    for (const [width, height] of [[375, 800], [844, 390], [1440, 900]]) {
      await memberPage.setViewportSize({ width, height });
      await replyField.blur();
      await replyField.focus();
      await memberPage.screenshot({ path: testInfo.outputPath(`reply-field-${width}x${height}.png`), animations: 'disabled' });
      // Keeping the text closes the question and returns to the field, whichever way led to it.
      const keep = discardReply.getByRole('button', { name: 'Weiter bearbeiten' });
      const expectKept = async (): Promise<void> => {
        await expect(discardReply).toBeHidden();
        await expect(replyField).toBeFocused();
        await expect(replyField).toHaveValue('Noch nicht gesendet');
      };
      await memberPage.keyboard.press('Escape');
      await expect(keep).toBeFocused();
      await memberPage.screenshot({ path: testInfo.outputPath(`reply-question-${width}x${height}.png`), animations: 'disabled' });
      await keep.press('Enter');
      await expectKept();
      await memberDialog.getByTestId('contribution-open-library-entry').click();
      await keep.click();
      await expectKept();
      await memberDialog.getByRole('button', { name: 'Schließen', exact: true }).last().click();
      await keep.click();
      await expectKept();
    }
    await memberDialog.getByRole('button', { name: 'Abbrechen' }).click();
    await discardReply.getByRole('button', { name: 'Verwerfen' }).click();
    await expect(replyField).toHaveCount(0);

    await memberDialog.getByRole('button', { name: 'Antworten' }).click();
    await expect(replyField).toHaveValue('');
    await memberDialog.getByRole('textbox', { name: 'Antwort an die Moderation' })
      .fill('Aus dem Saatgutkatalog <b>2026</b>.');
    await memberDialog.getByRole('button', { name: 'Antwort senden' }).click();
    await expect(memberDialog.getByTestId('contribution-message').last()).toContainText('Aus dem Saatgutkatalog <b>2026</b>.');
    await expect(memberDialog.getByTestId('contribution-detail-status')).toContainText('Teilweise angenommen');

    // The moderators find the reply under "Neue Antworten" and mark it as done.
    await page.goto('/app/public-library-moderation');
    await waitForPageStable(page);
    await page.getByRole('button', { name: 'Neue Antworten' }).click();
    await expect(page.getByTestId(`proposal-message-state-${syncProposalId}`)).toHaveText('Antwort erhalten');
    await page.getByRole('row').filter({ has: page.getByTestId(`proposal-message-state-${syncProposalId}`) })
      .getByRole('button', { name: 'Details' }).click();
    const repliesDialog = page.getByRole('dialog', { name: 'Beitrag prüfen' });
    await expect(repliesDialog).toContainText('Aus dem Saatgutkatalog <b>2026</b>.');
    await repliesDialog.getByRole('button', { name: 'Als erledigt markieren' }).click();
    await expect(repliesDialog.getByRole('button', { name: 'Als erledigt markieren' })).toHaveCount(0);
    await repliesDialog.getByRole('button', { name: 'Schließen', exact: true }).click();
    await expect(page.getByTestId(`proposal-message-state-${syncProposalId}`)).toHaveCount(0);

    await memberDialog.getByTestId('contribution-open-library-entry').click();
    await expect(memberPage).toHaveURL(new RegExp(`/app/crop-library\\?.*cropId=${publicCrop.id}`));

    await memberPage.setViewportSize({ width: 375, height: 800 });
    await memberPage.goto('/app/crop-library?view=contributions');
    await waitForPageStable(memberPage);
    await expect(memberPage.getByTestId('contributions-card-list')).toBeVisible();
    await expectNoHorizontalPageOverflow(memberPage);

    // 8. The view is opened from a topbar button (no tab row) and left through the back link.
    await memberPage.goto(`/app/crop-library?cropId=${publicCrop.id}`);
    await waitForPageStable(memberPage);
    await expect(memberPage.getByRole('tab', { name: 'Meine Beiträge' })).toHaveCount(0);
    await memberPage.getByRole('button', { name: 'Meine Beiträge' }).click();
    await expect(memberPage.getByTestId('my-contributions-view')).toBeVisible();
    await expect(memberPage.getByRole('button', { name: 'Meine Beiträge' })).toHaveCount(0);
    await memberPage.getByTestId('my-contributions-back').click();
    await expect(memberPage).toHaveURL(new RegExp(`/app/crop-library\\?cropId=${publicCrop.id}$`));
    await expect(memberPage.getByTestId('my-contributions-view')).toHaveCount(0);
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenarioId);
  }
});

test('updating a crop with a pending proposal updates the single open proposal instead of duplicating (#2416)', async ({ page, browser, request }, testInfo) => {
  test.setTimeout(120_000);
  const scenarioId = `dedupe-proposal-${Date.now()}`;
  const sourceScenarioId = `${scenarioId}-source`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();

  try {
    await invokeE2EAction(request, 'reset', { scenario_id: sourceScenarioId });
    await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
    const sourceFixture = await invokeE2EAction(request, 'setup', {
      scenario_id: sourceScenarioId,
      invitation_state: 'pending',
      library_moderator: true,
    }) as { admin: { email: string; password: string } };
    const contributorFixture = await invokeE2EAction(request, 'setup', {
      scenario_id: scenarioId,
      invitation_state: 'pending',
      invitee_new_trust: true,
    }) as {
      inviteUrl: string;
      invitee: { email: string; password: string };
    };

    // 1. Moderator publishes a public crop in their own project.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await fillLoginForm(page, sourceFixture.admin);
    await submitLoginFormAndAwaitApp(page, sourceFixture.admin);
    const variety = `E2E Dedupe ${Date.now()}`;
    const publicCrop = await publishUniquePublicCrop(page, variety);

    // Read through the moderator's API session, independently of the contributor's UI cache (#1494).
    const readPublicHarvest = async () => {
      const response = await page.request.get(`/api/public-crops/${publicCrop.id}/`);
      expect(response.status()).toBe(200);
      const { version, harvest_duration_days }: PublicCrop = await response.json();
      return { version, harvest_duration_days };
    };
    const baseline = await readPublicHarvest();
    expect(baseline.harvest_duration_days).toBe(14);
    expect(baseline.version).toBeGreaterThan(0);

    // 2. Ordinary new-trust contributor imports the crop into a separate project and edits harvest_duration_days -> 72.
    await memberPage.setViewportSize({ width: 1440, height: 900 });
    await openInvitationLogin(memberPage, contributorFixture.inviteUrl);
    await fillLoginForm(memberPage, contributorFixture.invitee);
    await submitLoginFormAndAwaitApp(memberPage, contributorFixture.invitee);

    const imported = await apiRequest<{ crop: Crop }>(
      memberPage,
      'POST',
      `/public-crops/${publicCrop.id}/import/`,
      { mode: 'new' },
    );
    await apiRequest(memberPage, 'PATCH', `/crops/${imported.crop.id}/`, {
      harvest_duration_days: 72,
    });

    const submitForModeration = async (dialog: Locator, harvestDays: number, revision: number) => {
      const [response] = await Promise.all([
        memberPage.waitForResponse(response => response.url().endsWith(`/api/crops/${imported.crop.id}/public-sync/`)
          && response.request().method() === 'POST' && !response.request().postDataJSON().preview_only),
        dialog.getByRole('button', { name: 'Beitragen', exact: true }).click(),
      ]);
      expect(response.request().postDataJSON()).toMatchObject({
        public_crop_id: publicCrop.id,
        base_version: baseline.version,
        push_fields: ['harvest_duration_days'],
        pull_fields: [],
      });
      expect(response.status()).toBe(200);
      const result = await response.json();
      expect(result).toMatchObject({ operation: 'pending_moderation', change_proposal: { id: expect.any(Number) } });
      await expect(dialog).toBeHidden();

      const pending = await apiRequest<{ results: PublicCropChangeProposal[] }>(
        page, 'GET', '/public-crops/pending-change-proposals/',
      );
      const forEntry = pending.results.filter(row => row.public_crop === publicCrop.id);
      expect(forEntry).toHaveLength(1);
      expect(forEntry[0]).toMatchObject({
        id: result.change_proposal.id,
        status: 'pending',
        base_version: baseline.version,
        revision,
        proposed_data: { harvest_duration_days: harvestDays },
      });
      expect(await readPublicHarvest()).toEqual(baseline);
      return forEntry[0].id;
    };

    await memberPage.goto('/app/crops');
    await waitForPageStable(memberPage);
    await memberPage.getByLabel('Kulturen suchen', { exact: true }).fill(variety);
    await memberPage.getByText(variety, { exact: true }).first().click();

    await expect(memberPage.getByTestId('crop-detail-publish-action')).toHaveText('Zur Bibliothek beitragen');
    await memberPage.getByTestId('crop-detail-publish-action').click();
    const syncDialog1 = memberPage.getByRole('dialog', { name: 'Zur Bibliothek beitragen' });
    await expect(syncDialog1).toBeVisible();
    await syncDialog1.getByRole('button', { name: 'Alle teilen', exact: true }).click();
    await syncDialog1.getByRole('button', { name: 'Beitragen', exact: true }).click();
    // First-time contributor sees the contribution terms consent step.
    await syncDialog1.getByRole('checkbox').check();
    const proposalId = await submitForModeration(syncDialog1, 72, 1);

    // After submitting 72, only the "Vorschlag in Prüfung" chip is shown.
    await expect(memberPage.getByTestId('crop-detail-library-status')).toHaveText('Vorschlag in Prüfung');
    await expect(memberPage.getByTestId('crop-detail-publish-action')).toHaveCount(0);

    // 3. Contributor makes another local change (72 -> 74) while proposal is still pending.
    await apiRequest(memberPage, 'PATCH', `/crops/${imported.crop.id}/`, {
      harvest_duration_days: 74,
    });
    await memberPage.reload();
    await waitForPageStable(memberPage);
    await memberPage.getByLabel('Kulturen suchen', { exact: true }).fill(variety);
    await memberPage.getByText(variety, { exact: true }).first().click();

    // Both "Vorschlag aktualisieren" button AND clickable "Vorschlag in Prüfung" chip are visible!
    const updateBtn = memberPage.getByTestId('crop-detail-publish-action');
    const pendingChip = memberPage.getByTestId('crop-detail-library-status');
    await expect(updateBtn).toHaveText('Vorschlag aktualisieren');
    await expect(updateBtn).toHaveAttribute('data-action-kind', 'updateProposal');
    await expect(pendingChip).toHaveText('Vorschlag in Prüfung');

    // Visual review breakpoints on the dual-control crop detail header.
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1024, height: 900 },
      { width: 768, height: 900 },
      { width: 375, height: 800 },
      { width: 800, height: 375 },
    ]) {
      await memberPage.setViewportSize(vp);
      await waitForPageStable(memberPage);
      await expectNoHorizontalPageOverflow(memberPage);
      await memberPage.screenshot({
        path: testInfo.outputPath(`dedupe-crop-detail-${vp.width}x${vp.height}.png`),
        animations: 'disabled',
      });
    }
    await memberPage.setViewportSize({ width: 1440, height: 900 });

    // 4. Submit the 74 update -> updates the existing proposal instead of creating a duplicate!
    await updateBtn.click();
    const syncDialog2 = memberPage.getByRole('dialog', { name: 'Vorschlag aktualisieren' });
    await expect(syncDialog2).toBeVisible();
    await expect(syncDialog2).toContainText('Du hast bereits einen offenen Vorschlag');
    await syncDialog2.getByRole('button', { name: 'Alle teilen', exact: true }).click();
    expect(await submitForModeration(syncDialog2, 74, 2)).toBe(proposalId);

    await expect(memberPage.getByTestId('crop-detail-library-status')).toHaveText('Vorschlag in Prüfung');
    await expect(memberPage.getByTestId('crop-detail-publish-action')).toHaveCount(0);

    // 5. Moderator sees ONE consolidated pending proposal at Rev. 2 with harvest_duration_days = 74.
    await page.goto('/app/public-library-moderation');
    await waitForPageStable(page);
    const queueRow = page.locator('tr', { hasText: variety });
    await expect(queueRow).toHaveCount(1);
    await expect(queueRow).toContainText('Rev. 2');
    await queueRow.getByRole('button', { name: 'Prüfen' }).click();
    const reviewDialog = page.getByRole('dialog', { name: 'Beitrag prüfen' });
    await expect(reviewDialog).toBeVisible();
    await expect(reviewDialog).toContainText('Rev. 2');
    await expect(reviewDialog).toContainText('74');
    await page.screenshot({
      path: testInfo.outputPath('dedupe-moderation-review-1440x900.png'),
      animations: 'disabled',
    });
    await expectNoHorizontalPageOverflow(page);
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenarioId);
    await resetE2EScenario(request, sourceScenarioId);
  }
});

test('a sentence added to a long note is visible in the sync dialog and marked for the moderator (#3445)', async ({ page, browser, request }, testInfo) => {
  test.setTimeout(120_000);
  const scenarioId = `note-changes-${Date.now()}`;
  const sourceScenarioId = `${scenarioId}-source`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();
  const longNote = Array.from(
    { length: 12 },
    (_, index) => `Hinweis ${index + 1}: Das Beet gleichmäßig feucht halten und regelmäßig hacken.`,
  ).join(' ');
  const addedSentence = 'Bei Frost zusätzlich ein Vlies auflegen.';

  try {
    await invokeE2EAction(request, 'reset', { scenario_id: sourceScenarioId });
    await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
    const source = await invokeE2EAction(request, 'setup', {
      scenario_id: sourceScenarioId,
      invitation_state: 'pending',
      library_moderator: true,
    }) as { admin: { email: string; password: string } };
    const fixture = await invokeE2EAction(request, 'setup', {
      scenario_id: scenarioId,
      invitation_state: 'pending',
      invitee_new_trust: true,
    }) as { inviteUrl: string; invitee: { email: string; password: string } };
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await fillLoginForm(page, source.admin);
    await submitLoginFormAndAwaitApp(page, source.admin);
    const variety = `E2E Notiz ${Date.now()}`;
    const publicCrop = await publishUniquePublicCrop(page, variety, undefined, undefined, longNote);

    await memberPage.setViewportSize({ width: 1440, height: 900 });
    await openInvitationLogin(memberPage, fixture.inviteUrl);
    await fillLoginForm(memberPage, fixture.invitee);
    await submitLoginFormAndAwaitApp(memberPage, fixture.invitee);
    const imported = await apiRequest<{ crop: Crop }>(
      memberPage, 'POST', `/public-crops/${publicCrop.id}/import/`, { mode: 'new' },
    );
    await apiRequest(memberPage, 'PATCH', `/crops/${imported.crop.id}/`, { notes: `${longNote} ${addedSentence}` });

    await memberPage.goto(`/app/crops?cropId=${imported.crop.id}`);
    await waitForPageStable(memberPage);
    await memberPage.getByTestId('crop-detail-publish-action').click();
    const syncDialog = memberPage.getByRole('dialog', { name: 'Zur Bibliothek beitragen' });
    const mine = syncDialog.getByTestId('public-crop-sync-value-content-mine-notes');
    for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 800 }, { width: 844, height: 390 }]) {
      await memberPage.setViewportSize(viewport);
      await mine.scrollIntoViewIfNeeded();
      // The change is inside the shortened text, above its faded last line.
      await expect.poll(() => mine.evaluate((content) => {
        const mark = content.querySelector('ins[data-change]');
        if (!mark) return 'unmarked';
        const depth = mark.getClientRects()[0].bottom - content.getBoundingClientRect().top;
        return depth <= content.clientHeight * 0.75 + 1 ? 'visible' : 'hidden';
      })).toBe('visible');
      await expectNoHorizontalPageOverflow(memberPage);
      await memberPage.screenshot({
        path: testInfo.outputPath(`note-changes-sync-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled',
      });
    }
    await memberPage.setViewportSize({ width: 1440, height: 900 });
    await expect(mine).not.toContainText('Hinweis 1:');
    await syncDialog.getByTestId('public-crop-sync-toggle-notes').click();
    await expect(mine).toContainText('Hinweis 1:');
    await syncDialog.getByRole('button', { name: 'Alle teilen', exact: true }).click();
    await syncDialog.getByRole('button', { name: 'Beitragen', exact: true }).click();
    await syncDialog.getByRole('checkbox').check();
    await syncDialog.getByRole('button', { name: 'Beitragen', exact: true }).click();
    await expect(syncDialog).toBeHidden();

    await page.goto('/app/public-library-moderation');
    await waitForPageStable(page);
    await page.locator('tr', { hasText: variety }).getByRole('button', { name: 'Prüfen' }).click();
    const reviewDialog = page.getByRole('dialog', { name: 'Beitrag prüfen' });
    await expect(reviewDialog.locator('ins[data-change]')).toContainText(addedSentence);
    await expect(reviewDialog.locator('del[data-change]')).toHaveCount(0);
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenarioId);
    await resetE2EScenario(request, sourceScenarioId);
  }
});

test('a moderator approves several reviewed contributions at once and keeps a stale one for single review (#2394)', async ({ page, browser, request }, testInfo) => {
  test.setTimeout(150_000);
  const scenarioId = `bulk-approve-${Date.now()}`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();

  try {
    await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
    const fixture = await invokeE2EAction(request, 'setup', {
      scenario_id: scenarioId,
      invitation_state: 'pending',
      library_moderator: true,
      invitee_new_trust: true,
    }) as {
      inviteUrl: string;
      admin: { email: string; password: string };
      invitee: { email: string; password: string };
    };

    // 1. The moderator publishes two entries.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await fillLoginForm(page, fixture.admin);
    await submitLoginFormAndAwaitApp(page, fixture.admin);
    const stamp = Date.now();
    const fresh = await publishUniquePublicCrop(page, `E2E Sammel ${stamp}`);
    const stale = await publishUniquePublicCrop(page, `E2E Veraltet ${stamp}`);

    // 2. A new contributor pushes a change to each entry.
    await openInvitationLogin(memberPage, fixture.inviteUrl);
    await fillLoginForm(memberPage, fixture.invitee);
    await submitLoginFormAndAwaitApp(memberPage, fixture.invitee);
    for (const entry of [fresh, stale]) {
      const imported = await apiRequest<{ crop: Crop }>(
        memberPage, 'POST', `/public-crops/${entry.id}/import/`, { mode: 'new' },
      );
      await apiRequest(memberPage, 'PATCH', `/crops/${imported.crop.id}/`, { growth_duration_days: 58 });
      const pushed = await apiRequest<{ operation: string }>(
        memberPage, 'POST', `/crops/${imported.crop.id}/public-sync/`, {
          public_crop_id: entry.id,
          base_version: 1,
          pull_fields: [],
          push_fields: ['growth_duration_days'],
          accepted_public_library_terms: true,
        },
      );
      expect(pushed.operation).toBe('pending_moderation');
    }
    // 3. Researched values replace the base of the second contribution.
    await apiRequest(page, 'PATCH', `/public-crops/${stale.id}/`, { base_version: 1, growth_duration_days: 47 });

    const pending = await apiRequest<{
      results: Array<{ id: number; public_crop: number; proposed_by_label?: string; contributor_id?: number | null }>;
    }>(page, 'GET', '/public-crops/pending-change-proposals/');
    const freshProposal = pending.results.find((row) => row.public_crop === fresh.id);
    const staleProposal = pending.results.find((row) => row.public_crop === stale.id);
    expect(freshProposal && staleProposal).toBeTruthy();

    // 4. The moderator narrows the queue to the contributor and selects both rows.
    await page.goto('/app/public-library-moderation');
    await waitForPageStable(page);
    const contributor = freshProposal?.proposed_by_label?.trim()
      || (typeof freshProposal?.contributor_id === 'number'
        ? `Anonym #${freshProposal.contributor_id}`
        : 'Anonym');
    await page.getByRole('combobox', { name: 'Eingereicht von' }).click();
    await page.getByRole('option', { name: contributor, exact: true }).click();
    const freshLabel = `${fresh.name} (${fresh.variety})`;
    const staleLabel = `${stale.name} (${stale.variety})`;
    await page.getByRole('checkbox', { name: `„${freshLabel}“ auswählen` }).check();
    await page.getByRole('checkbox', { name: `„${staleLabel}“ auswählen` }).check();
    await page.screenshot({ path: testInfo.outputPath('bulk-queue-1440x900.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '2 ausgewählte Beiträge annehmen' }).click();

    const dialog = page.getByRole('dialog', { name: 'Beiträge gesammelt annehmen' });
    const freshPreview = dialog.getByTestId(`bulk-preview-${freshProposal?.id}`);
    const stalePreview = dialog.getByTestId(`bulk-preview-${staleProposal?.id}`);
    await expect(freshPreview).toContainText('Wird angenommen');
    await expect(freshPreview).toContainText('58');
    await expect(stalePreview).toContainText('Werte wurden seit dem Vorschlag geändert');
    await page.screenshot({ path: testInfo.outputPath('bulk-preview-1440x900.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '1 annehmen', exact: true }).click();

    // 5. The result names both outcomes; the queue keeps only the stale contribution.
    await expect(dialog).toContainText('Angenommen: 1 · Übersprungen: 1 · Fehlgeschlagen: 0');
    await expect(dialog.getByTestId(`bulk-result-${freshProposal?.id}`)).toContainText('Angenommen');
    await expect(dialog.getByTestId(`bulk-result-${staleProposal?.id}`)).toContainText('Übersprungen');
    await dialog.getByRole('button', { name: 'Schließen' }).last().click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('tr', { hasText: freshLabel })).toHaveCount(0);
    await expect(page.locator('tr', { hasText: staleLabel })).toHaveCount(1);
    const entry = await apiRequest<{ growth_duration_days: number }>(page, 'GET', `/public-crops/${fresh.id}/`);
    expect(entry.growth_duration_days).toBe(58);
    const kept = await apiRequest<{ growth_duration_days: number }>(page, 'GET', `/public-crops/${stale.id}/`);
    expect(kept.growth_duration_days).toBe(47);

    // 6. Phone layout: filters, selection and the full-screen summary fit at 375 px.
    await page.setViewportSize({ width: 375, height: 800 });
    await waitForPageStable(page);
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath('bulk-queue-375x800.png'), animations: 'disabled', fullPage: true });
    await page.getByRole('checkbox', { name: `„${staleLabel}“ auswählen` }).check();
    await page.getByRole('button', { name: '1 ausgewählten Beitrag annehmen' }).click();
    const reviewStale = dialog.getByRole('button', { name: `Prüfen: ${staleLabel}` });
    await expect(reviewStale).toBeInViewport();
    await expect(dialog.getByRole('button', { name: '0 annehmen', exact: true })).toBeDisabled();
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath('bulk-preview-375x800.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 800, height: 375 });
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath('bulk-preview-800x375.png'), animations: 'disabled' });

    // 7. The single review opens above the summary; closing it returns to the row (#2936).
    await page.setViewportSize({ width: 375, height: 800 });
    const single = page.getByRole('dialog', { name: 'Beitrag prüfen' });
    await reviewStale.click();
    await expect(single.getByRole('button', { name: 'Aktuellen Wert behalten' })).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: testInfo.outputPath('conflict-review-375x800.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 800, height: 375 });
    await single.getByRole('button', { name: 'Vorschlag übernehmen' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('conflict-review-800x375.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: testInfo.outputPath('conflict-review-1440x900.png'), animations: 'disabled' });
    await single.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(single).toBeHidden();
    await expect(reviewStale).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath('bulk-preview-back-1440x900.png'), animations: 'disabled' });

    // 8. Taking the proposed value decides the last contribution, so the summary closes.
    await reviewStale.click();
    await single.getByRole('button', { name: 'Vorschlag übernehmen' }).click();
    await single.getByRole('button', { name: 'Annehmen', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('tr', { hasText: staleLabel })).toHaveCount(0);
    const taken = await apiRequest<{ growth_duration_days: number }>(page, 'GET', `/public-crops/${stale.id}/`);
    expect(taken.growth_duration_days).not.toBe(47);
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenarioId);
  }
});

test('a moderator filters by an AI suggestion, takes it over into the form and still decides (#2751)', async ({ page, browser, request }) => {
  test.setTimeout(150_000);
  const scenarioId = `ai-suggestion-${Date.now()}`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();

  try {
    await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
    const fixture = await invokeE2EAction(request, 'setup', {
      scenario_id: scenarioId,
      invitation_state: 'pending',
      library_moderator: true,
      invitee_new_trust: true,
    }) as {
      inviteUrl: string;
      admin: { email: string; password: string };
      invitee: { email: string; password: string };
    };

    // 1. A contributor proposes a change to an entry the moderator published.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await fillLoginForm(page, fixture.admin);
    await submitLoginFormAndAwaitApp(page, fixture.admin);
    const entry = await publishUniquePublicCrop(page, `E2E KI-Vorschlag ${Date.now()}`);
    await openInvitationLogin(memberPage, fixture.inviteUrl);
    await fillLoginForm(memberPage, fixture.invitee);
    await submitLoginFormAndAwaitApp(memberPage, fixture.invitee);
    const imported = await apiRequest<{ crop: Crop }>(
      memberPage, 'POST', `/public-crops/${entry.id}/import/`, { mode: 'new' },
    );
    await apiRequest(memberPage, 'PATCH', `/crops/${imported.crop.id}/`, { growth_duration_days: 58 });
    await apiRequest(memberPage, 'POST', `/crops/${imported.crop.id}/public-sync/`, {
      public_crop_id: entry.id,
      base_version: 1,
      pull_fields: [],
      push_fields: ['growth_duration_days'],
      accepted_public_library_terms: true,
    });
    const pending = await apiRequest<{ results: Array<{ id: number; public_crop: number }> }>(
      page, 'GET', '/public-crops/pending-change-proposals/',
    );
    const proposalId = pending.results.find((row) => row.public_crop === entry.id)?.id;
    expect(proposalId).toBeTruthy();

    // 2. The moderator's AI client, allowed to suggest, stores a suggestion with a read token.
    const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
    const token = await apiRequest<{ token: string }>(page, 'POST', '/api-tokens/', {
      name: `E2E Triage ${scenarioId}`,
      project: projectId,
      scope: 'read',
      library_moderation_read: true,
      library_moderation_suggest: true,
    });
    const review = await apiRequest<{
      proposal_revision: number;
      current_version: number;
      groups: Array<{ key: string }>;
    }>(page, 'GET', `/public-crops/${entry.id}/change-proposals/${proposalId}/review/`);
    const stored = await page.evaluate(async ({ id, bearer, body }) => {
      const response = await fetch(`/api/public-crops/moderation-queue/${id}/suggestion/`, {
        method: 'PUT',
        credentials: 'omit',
        headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return response.status;
    }, {
      id: proposalId,
      bearer: token.token,
      body: {
        proposal_revision: review.proposal_revision,
        entry_version: review.current_version,
        recommendation: 'approve',
        reason: 'Die 58 Tage decken sich mit dem Katalog.',
        group_decisions: review.groups.map((group) => ({ group: group.key, decision: 'accept' })),
        sources: ['https://example.org/katalog'],
        review_note_draft: 'Danke, passt zum Katalog.',
      },
    });
    expect(stored).toBe(200);

    // 3. The queue marks and filters the contribution by the suggestion.
    await page.goto('/app/public-library-moderation');
    await waitForPageStable(page);
    const label = `${entry.name} (${entry.variety})`;
    const row = page.locator('tr', { hasText: label });
    await expect(row.getByTestId(`proposal-ai-suggestion-${proposalId}`)).toHaveText('KI-Vorschlag: Annehmen');
    await page.getByRole('combobox', { name: 'KI-Vorschlag' }).click();
    await page.getByRole('option', { name: 'Ohne KI-Vorschlag' }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('combobox', { name: 'KI-Vorschlag' }).click();
    await page.getByRole('option', { name: 'KI-Vorschlag: Annehmen' }).click();
    await expect(row).toHaveCount(1);

    // 4. The panel shows the suggestion; taking it over only fills the form.
    await row.getByRole('button', { name: 'Prüfen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Beitrag prüfen' });
    const panel = dialog.getByTestId('ai-suggestion-panel');
    await expect(panel).toContainText('Die 58 Tage decken sich mit dem Katalog.');
    await expect(panel.getByRole('link')).toHaveCount(1);
    await expect(panel.getByRole('link')).toHaveAttribute('href', 'https://example.org/katalog');
    const note = dialog.getByRole('textbox', { name: /^Rückmeldung \(optional\)/ });
    await expect(note).toHaveValue('');
    await panel.getByRole('button', { name: 'KI-Vorschlag übernehmen' }).click();
    await expect(dialog.getByText(/Vorschlag übernommen/)).toBeVisible();
    await expect(note).toHaveValue('Danke, passt zum Katalog.');
    const stillPending = await apiRequest<{ results: Array<{ id: number }> }>(
      page, 'GET', '/public-crops/pending-change-proposals/',
    );
    expect(stillPending.results.map((item) => item.id)).toContain(proposalId);

    // 5. The moderator decides; the decision counts for the evaluation.
    await dialog.getByRole('button', { name: 'Annehmen', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('tr', { hasText: label })).toHaveCount(0);
    await expect(page.getByTestId('ai-suggestion-evaluation'))
      .toContainText(/KI-Vorschläge der letzten 90 Tage: [1-9]\d* wie vorgeschlagen entschieden/);
    const decided = await apiRequest<{ growth_duration_days: number }>(page, 'GET', `/public-crops/${entry.id}/`);
    expect(decided.growth_duration_days).toBe(58);
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenarioId);
  }
});

test('a fresh account publishes a new variety directly, its override waits, and a moderator grants trust (#2419)', async ({ page, browser, request }, testInfo) => {
  test.setTimeout(150_000);
  const scenarioId = `live-contributions-${Date.now()}`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();

  try {
    await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
    const fixture = await invokeE2EAction(request, 'setup', {
      scenario_id: scenarioId,
      invitation_state: 'pending',
      library_moderator: true,
      invitee_new_trust: true,
    }) as {
      inviteUrl: string;
      admin: { email: string; password: string };
      invitee: { email: string; password: string };
    };

    // 1. The moderator publishes an entry, which also publishes its general entry.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await fillLoginForm(page, fixture.admin);
    await submitLoginFormAndAwaitApp(page, fixture.admin);
    const stamp = Date.now();
    const published = await publishUniquePublicCrop(page, `E2E Basis ${stamp}`);
    const species = (await apiRequest<{ results: CropSpecies[] }>(page, 'GET', '/crop-species/'))
      .results.find((row) => row.name === published.name);
    expect(species).toBeTruthy();

    // 2. A fresh account publishes a new variety: the identity and the missing sowing depth go
    //    live, its own notes wait for review as one proposal on the published variety.
    await memberPage.setViewportSize({ width: 1440, height: 900 });
    await openInvitationLogin(memberPage, fixture.inviteUrl);
    await fillLoginForm(memberPage, fixture.invitee);
    await submitLoginFormAndAwaitApp(memberPage, fixture.invitee);
    const variety = `E2E Direkt ${stamp}`;
    const crop = await apiRequest<Crop>(memberPage, 'POST', '/crops/', {
      name: species?.name,
      variety,
      crop_species: species?.id,
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'],
      growth_duration_days: 42,
      harvest_duration_days: 14,
      sowing_depth_m: 0.02,
      sowing_depth_max_m: 0.03,
      notes: 'Eigene Beobachtung vom Versuchsbeet.',
    });
    const result = await apiRequest<{
      operation: string;
      public_crop: { id: number };
      change_proposal: { id: number; status: string } | null;
      contribution: { live_groups: Array<{ group: string }>; pending_groups: Array<{ group: string }> };
    }>(memberPage, 'POST', `/crops/${crop.id}/publish-public/`, {
      accepted_public_library_terms: true,
      crop_species_id: species?.id,
      original_language_code: 'de',
    });
    expect(result.operation).toBe('created');
    expect(result.change_proposal?.status).toBe('pending');
    expect(result.contribution.pending_groups.map((group) => group.group)).toContain('notes');
    const entry = await apiRequest<{ status: string; notes: string }>(
      memberPage, 'GET', `/public-crops/${result.public_crop.id}/`,
    );
    expect(entry.status).toBe('published');
    expect(entry.notes ?? '').not.toContain('Versuchsbeet');

    // 3. My contributions shows the live half as not reviewed and names its queued half.
    await memberPage.goto('/app/crop-library?view=contributions');
    await expect(memberPage.getByTestId('my-contributions-view')).toBeVisible();
    await expect(memberPage.getByTestId('contributions-filter-live')).toContainText('(1)');
    await expect(memberPage.getByTestId('contributions-filter-pending')).toContainText('(1)');
    await expect(memberPage.getByText(/Nicht von der Moderation geprüft · Rest in Prüfung: #/).first()).toBeVisible();
    await memberPage.screenshot({ path: testInfo.outputPath('live-my-contributions-1440x900.png'), animations: 'disabled' });

    // 4. The moderator sees the direct publication outside the queue and grants trust from it.
    await page.goto('/app/public-library-moderation?tab=published');
    await waitForPageStable(page);
    const feed = page.getByTestId('live-contributions-panel');
    const row = feed.locator('li', { hasText: variety });
    await expect(row).toBeVisible();
    await page.getByRole('tab', { name: /^Mitwirkende/ }).click();
    await expect(page.getByTestId('contribution-stat-partial_submissions')).not.toHaveText('0');
    await page.goBack();
    await expect(row).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('live-moderation-1440x900.png'), animations: 'disabled', fullPage: true });
    await row.getByRole('button', { name: 'Stufe verwalten' }).click();
    const dialog = page.getByRole('dialog', { name: /^Beitragsstufe von / });
    await dialog.getByRole('radio', { name: /^Vertrauenswürdig/ }).check();
    await dialog.getByRole('textbox', { name: /Grund/ }).fill('Verlässliche Sortenangaben');
    await dialog.getByRole('button', { name: 'Stufe speichern' }).click();
    await expect(dialog).toBeHidden();
    await expect(row.getByRole('button', { name: 'Stufe verwalten' })).toBeFocused();
    await row.getByRole('button', { name: 'Stufe verwalten' }).click();
    const reopened = page.getByRole('dialog', { name: /^Beitragsstufe von / });
    await expect(reopened.getByText('Verlässliche Sortenangaben')).toBeVisible();
    await reopened.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(reopened).toBeHidden();
    const feedRows = await apiRequest<{ results: Array<{ public_crop: { id: number }; contributor: { id: number } }> }>(
      page, 'GET', '/public-crops/live-contributions/?seen=all',
    );
    const contributorId = feedRows.results.find((item) => item.public_crop.id === result.public_crop.id)?.contributor.id;
    const trust = await apiRequest<{ trust_level: string; transitions: Array<{ reason: string }> }>(
      page, 'GET', `/public-crops/contributor-trust/${contributorId}/`,
    );
    expect(trust.trust_level).toBe('established');
    expect(trust.transitions[0]?.reason).toBe('Verlässliche Sortenangaben');

    // 5. "Seen" is recorded separately from a review, and the phone layout keeps every control reachable.
    await row.getByRole('button', { name: 'Gesehen' }).click();
    await expect(feed.locator('li', { hasText: variety })).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 800 });
    await waitForPageStable(page);
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath('live-moderation-375x800.png'), animations: 'disabled', fullPage: true });
    await memberPage.setViewportSize({ width: 375, height: 800 });
    await waitForPageStable(memberPage);
    await expectNoHorizontalPageOverflow(memberPage);
    await memberPage.screenshot({ path: testInfo.outputPath('live-my-contributions-375x800.png'), animations: 'disabled', fullPage: true });
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenarioId);
  }
});

test('a moderator token prepares changes as a package that a moderator confirms in one step (#2931)', async ({ page, request }, testInfo) => {
  test.setTimeout(150_000);
  const scenarioId = `prepared-package-${Date.now()}`;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenarioId, {
      loginAsAdmin: true, languageCode: 'de', libraryModerator: true,
    });
    const stamp = Date.now();
    const first = await publishUniquePublicCrop(page, `E2E Paket A ${stamp}`);
    const second = await publishUniquePublicCrop(page, `E2E Paket B ${stamp}`);

    // 1. A token with the prepare option changes two entries; nothing goes live.
    const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
    const expires = new Date(Date.now() + 6 * 86_400_000).toISOString();
    const token = await apiRequest<{ token: string; library_changes: string }>(page, 'POST', '/api-tokens/', {
      name: `E2E Paket ${stamp}`,
      project: projectId,
      scope: 'write',
      expires_at: expires,
      library_prepare_changes: true,
    });
    expect(token.library_changes).toBe('prepare');
    for (const entry of [first, second]) {
      const answer = await page.evaluate(async ({ id, bearer }) => {
        const response = await fetch(`/api/public-crops/${id}/`, {
          method: 'PATCH',
          credentials: 'omit',
          headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ base_version: 1, growth_duration_days: 51 }),
        });
        return { status: response.status, body: await response.json() };
      }, { id: entry.id, bearer: token.token });
      expect(answer.status).toBe(202);
      expect(answer.body.prepared_change.status).toBe('awaiting_confirmation');
      const live = await apiRequest<{ growth_duration_days: number }>(page, 'GET', `/public-crops/${entry.id}/`);
      expect(live.growth_duration_days).toBe(42);
    }

    // 2. The queue shows one package row; the moderator reviews and confirms it.
    await page.goto('/app/public-library-moderation');
    await waitForPageStable(page);
    const row = page.getByRole('region', { name: `Paket „E2E Paket ${stamp}“` });
    await expect(row).toBeVisible();
    await expect(row).toContainText('2 Änderungen');
    await row.getByRole('button', { name: 'Änderungen anzeigen' }).click();
    await expect(row.getByText(`(E2E Paket A ${stamp})`, { exact: false })).toBeVisible();
    for (const [width, height] of [[1440, 900], [800, 375], [375, 800]] as const) {
      await page.setViewportSize({ width, height });
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`prepared-package-row-${width}x${height}.png`),
        animations: 'disabled',
      });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await row.getByRole('button', { name: 'Alle prüfen' }).click();
    const review = page.getByRole('dialog', { name: `Paket „E2E Paket ${stamp}“ prüfen` });
    const confirm = review.getByRole('button', { name: 'Alle bestätigen (2)' });
    await expect(confirm).toBeEnabled();
    await page.screenshot({
      path: testInfo.outputPath('prepared-package-review-1440x900.png'),
      animations: 'disabled',
    });
    await confirm.click();
    await expect(review.getByText('Angenommen: 2 · Übersprungen: 0 · Fehlgeschlagen: 0')).toBeVisible();
    await review.getByRole('button', { name: 'Schließen' }).last().click();
    await expect(row).toHaveCount(0);

    for (const entry of [first, second]) {
      const live = await apiRequest<{ growth_duration_days: number }>(page, 'GET', `/public-crops/${entry.id}/`);
      expect(live.growth_duration_days).toBe(51);
    }
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});

test('the import dialog and the library page find the same crops without accents (#3456)', async ({ page, request }) => {
  const scenarioId = `library-search-${Date.now()}`;
  try {
    await loginWithDeterministicProject(page, request, scenarioId, { loginAsAdmin: true, libraryModerator: true });
    const stamp = Date.now();
    const species = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', { name: `Suchrübe ${stamp}` });
    await publishUniquePublicCrop(page, `Frühe ${stamp}`, undefined, species);
    await publishUniquePublicCrop(page, `Späte ${stamp}`, undefined, species);
    const expected = [species.name, `${species.name} (Frühe ${stamp})`, `${species.name} (Späte ${stamp})`];
    const rowNames = (list: Locator): Promise<(string | null)[]> => (
      list.getByRole('option').evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')))
    );

    await page.goto('/app/crops?library=true');
    const dialog = quickImportDialog(page);
    // Only one variety name matches; both places still list the whole crop.
    const query = `suchrube fruhe ${stamp}`;
    await dialog.getByLabel('Kulturen suchen').fill(query);
    await expect.poll(() => rowNames(dialog.getByRole('listbox'))).toEqual(expected);
    // The umlaut itself and the spelled-out form find the same rows (#3471).
    for (const spelling of [`Suchrübe Frühe ${stamp}`, `Suchruebe Fruehe ${stamp}`]) {
      await dialog.getByLabel('Kulturen suchen').fill(spelling);
      await expect.poll(() => rowNames(dialog.getByRole('listbox'))).toEqual(expected);
    }
    await dialog.getByLabel('Kulturen suchen').fill(query);

    await dialog.getByRole('link', { name: 'Kulturbibliothek öffnen' }).click();
    await expect(page.getByRole('heading', { name: 'Kulturbibliothek', exact: true })).toBeVisible();
    await expect(page.getByLabel('Kulturen suchen')).toHaveValue(query);
    await expect.poll(() => rowNames(page.getByRole('listbox', { name: 'Kulturbibliothek' }))).toEqual(expected);
  } finally {
    await resetE2EScenario(request, scenarioId);
  }
});
