import germanCrops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import frenchCrops from '../src/i18n/locales/fr/crops.json' with { type: 'json' };
import frenchNavigation from '../src/i18n/locales/fr/navigation.json' with { type: 'json' };
import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, resetE2EScenario, waitForPageStable } from './utils';

// Functional assertions, not screenshots: these flows are about which control
// the crop offers per library state and that no expected state produces a
// failing request. The full state matrix is explored by
// e2e/library-matrix.explore.ts (dev tool).

interface CropSpecies { id: number; name: string }
interface CropRow { id: number; name: string; variety: string }
interface PublishResponse { public_crop: { id: number; name: string; variety: string } }
interface CarrotEntry extends CropRow {
  crop_species: number;
  version: number;
  notes: string;
  seed_type: string;
  growth_duration_days: number | null;
}

async function prepareCarrotEntry(page: Page): Promise<CarrotEntry> {
  const speciesList = await apiRequest<{ results: CropSpecies[] }>(page, 'GET', '/crop-species/?page_size=500');
  const species = speciesList.results.find(row => /^(carrot|karotte|möhre)$/i.test(row.name));
  expect(species, 'published Carrot species fixture').toBeTruthy();
  if (!species) throw new Error('Missing published Carrot species fixture');
  const catalog = await apiRequest<{ results: CarrotEntry[] }>(page, 'GET',
    '/public-crops/?q=' + encodeURIComponent(species.name) + '&page_size=500');
  const existing = catalog.results.find(row => !row.variety && row.crop_species === species.id);
  if (existing) return existing;
  const crop = await apiRequest<CropRow>(page, 'POST', '/crops/', {
    name: species.name, crop_species: species.id, variety: '',
    growth_duration_days: 78, harvest_duration_days: 21, notes: 'Shared synthetic Carrot note',
  });
  const published = await apiRequest<PublishResponse>(page, 'POST',
    '/crops/' + crop.id + '/publish-public/', {
      accepted_public_library_terms: true, crop_species_id: species.id,
      publish_as_general: true, original_language_code: 'de',
    });
  return apiRequest<CarrotEntry>(page, 'GET', '/public-crops/' + published.public_crop.id + '/');
}

function trackFailedApiCalls(page: Page): string[] {
  const failures: string[] = [];
  page.on('response', (response) => {
    // The session probe answers 401 before login; that is not a library state.
    if (response.status() >= 400 && response.url().includes('/api/') && !response.url().includes('/auth/me/')) {
      failures.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
  return failures;
}

async function listSpecies(page: Page, count: number): Promise<CropSpecies[]> {
  const response = await apiRequest<{ results: CropSpecies[] }>(page, 'GET', '/crop-species/');
  expect(response.results.length).toBeGreaterThanOrEqual(count);
  return response.results.slice(0, count);
}

async function publishVariety(
  page: Page,
  species: CropSpecies,
  variety: string,
  originalLanguageCode: 'de' | 'en' = 'de',
): Promise<{ crop: CropRow; publicCropId: number }> {
  const crop = await apiRequest<CropRow>(page, 'POST', '/crops/', {
    name: species.name,
    variety,
    crop_species: species.id,
    cultivation_type: 'pre_cultivation',
    cultivation_types: ['pre_cultivation'],
    growth_duration_days: 42,
    harvest_duration_days: 14,
  });
  const published = await apiRequest<PublishResponse>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
    accepted_public_library_terms: true,
    crop_species_id: species.id,
    original_language_code: originalLanguageCode,
  });
  return { crop, publicCropId: published.public_crop.id };
}

async function openCrop(page: Page, variety: string): Promise<void> {
  await page.goto('/app/crops');
  await page.getByLabel(germanCrops.searchPlaceholder, { exact: true }).fill(variety);
  await page.getByText(variety, { exact: true }).first().click();
}

test('a crop whose own library entry was withdrawn offers republishing and can be unlinked', async ({ page, request }) => {
  const failures = trackFailedApiCalls(page);
  await loginWithDeterministicProject(page, request, `library-withdrawn-${Date.now()}`, { loginAsAdmin: true });
  const [species] = await listSpecies(page, 1);
  const variety = `E2E Zurückgezogen ${Date.now()}`;
  const { publicCropId } = await publishVariety(page, species, variety);
  await apiRequest(page, 'POST', `/public-crops/${publicCropId}/remove/`, {});

  await openCrop(page, variety);

  await expect(page.getByTestId('crop-detail-publish-action')).toHaveText('Wieder veröffentlichen');

  await page.getByRole('button', { name: germanCrops.buttons.moreActions, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Verknüpfung aufheben' }).click();
  const dialog = page.getByRole('dialog', { name: 'Verknüpfung aufheben?' });
  await expect(dialog).toContainText(species.name);
  await expect(dialog).not.toContainText('öffentlicher Eintrag“');
  await dialog.getByRole('button', { name: 'Verknüpfung aufheben' }).click();

  await expect(page.getByRole('button', { name: 'In Bibliothek teilen' })).toBeVisible();
  expect(failures).toEqual([]);
});

test('an own withdrawn entry is republished with one confirmation, keeping its original language', async ({ page, request }) => {
  const failures = trackFailedApiCalls(page);
  await loginWithDeterministicProject(page, request, `library-republish-${Date.now()}`, { loginAsAdmin: true });
  const [species] = await listSpecies(page, 1);
  const variety = `E2E Wieder ${Date.now()}`;
  // Published in English while the suite runs in German (playwright.config.ts):
  // republishing must not silently retag the entry to the UI's language.
  const { publicCropId } = await publishVariety(page, species, variety, 'en');
  await apiRequest(page, 'POST', `/public-crops/${publicCropId}/remove/`, {});

  await openCrop(page, variety);
  await page.getByTestId('crop-detail-publish-action').click();
  await page.getByRole('dialog', { name: 'Wieder veröffentlichen?' })
    .getByRole('button', { name: 'Wieder veröffentlichen' }).click();

  await expect(page.getByTestId('crop-detail-library-status')).toHaveText('Aktuell');
  const republished = await apiRequest<{ original_language_code: string }>(
    page, 'GET', `/public-crops/${publicCropId}/`,
  );
  expect(republished.original_language_code).toBe('en');
  expect(failures).toEqual([]);
});

test('a linked crop with local changes is synced field by field with its entry', async ({ page, request }) => {
  const failures = trackFailedApiCalls(page);
  await loginWithDeterministicProject(page, request, `library-sync-${Date.now()}`, { loginAsAdmin: true });
  const [species] = await listSpecies(page, 1);
  const variety = `E2E Abgleich ${Date.now()}`;
  const { crop } = await publishVariety(page, species, variety);
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { growth_duration_days: 55 });

  await openCrop(page, variety);
  await page.getByTestId('crop-detail-publish-action').click();

  const dialog = page.getByRole('dialog', { name: 'Zur Bibliothek beitragen' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Beitragen' }).click();

  await expect(page.getByTestId('crop-detail-library-status')).toHaveText('Aktuell');
  expect(failures).toEqual([]);
});

test('a value the variety only takes from its crop is marked and not shared by default (#2417)', async ({ page, request }, testInfo) => {
  const failures = trackFailedApiCalls(page);
  await loginWithDeterministicProject(page, request, `library-inherited-${Date.now()}`, { loginAsAdmin: true });
  const [species] = await listSpecies(page, 1);
  const variety = `E2E Geerbt ${Date.now()}`;
  const { crop } = await publishVariety(page, species, variety);
  // The published entry keeps an explicit row spacing of its own; the variety
  // then drops its value and inherits a different one from its crop.
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { row_spacing_cm: 30 });
  const linked = await apiRequest<{
    source_public_crop: number; source_public_version: number; general_crop: number | null;
  }>(page, 'GET', `/crops/${crop.id}/`);
  await apiRequest(page, 'POST', `/crops/${crop.id}/public-sync/`, {
    public_crop_id: linked.source_public_crop,
    pull_fields: [], push_fields: ['row_spacing_m'],
    base_version: linked.source_public_version,
  });
  const generalCropId = linked.general_crop;
  expect(generalCropId, 'the variety inherits from a general crop').toBeTruthy();
  await apiRequest(page, 'PATCH', `/crops/${generalCropId}/`, { row_spacing_cm: 45 });
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { row_spacing_cm: null });

  let detailUrl = '';
  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 800 }]) {
    await page.setViewportSize(viewport);
    if (detailUrl) {
      await page.goto(detailUrl);
    } else {
      await openCrop(page, variety);
      await expect(page.getByTestId('crop-detail-publish-action')).toBeVisible();
      detailUrl = page.url();
    }
    await page.getByTestId('crop-detail-publish-action').click();
    const dialog = page.getByRole('dialog', { name: germanCrops.library.libraryAction.pushUpdate });
    await expect(dialog).toBeVisible();
    const row = dialog.getByTestId('public-crop-sync-row-row_spacing_m');
    await expect(row.getByTestId('public-crop-sync-inherited-hint-row_spacing_m'))
      .toHaveText(germanCrops.library.sync.inheritedFromCrop);
    await expect(row.getByRole('radio', { name: germanCrops.library.sync.chooseLibrary, exact: true })).toBeChecked();
    await expect(row.getByRole('radio', { name: germanCrops.library.sync.chooseMine, exact: true })).not.toBeChecked();
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`inherited-hint-${viewport.width}.png`) });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  expect(failures).toEqual([]);
});

test('typing the own name again after picking a suggestion leaves the edited crop unlinked (#3502)', async ({ page, request }, testInfo) => {
  const failures = trackFailedApiCalls(page);
  await loginWithDeterministicProject(page, request, `library-own-name-${Date.now()}`, { loginAsAdmin: true });
  const entry = await prepareCarrotEntry(page);
  const ownName = `E2E Eigene Kultur ${Date.now()}`;
  const crop = await apiRequest<CropRow>(page, 'POST', '/crops/', { name: ownName, variety: '', growth_duration_days: 30 });

  await page.goto(`/app/crops?cropId=${crop.id}`);
  await page.getByRole('button', { name: germanCrops.buttons.edit, exact: true }).click();
  const dialog = page.getByRole('dialog');
  const name = dialog.getByRole('combobox', { name: germanCrops.form.name });
  await name.fill(entry.name);
  await page.getByRole('option', { name: entry.name, exact: true }).click();
  const note = dialog.getByTestId('crop-library-source-hint');
  await expect(note).toBeVisible();
  await name.fill(ownName);
  await expect(note).toBeHidden();
  await name.blur();
  await expect(page.getByRole('listbox')).toBeHidden();

  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 800 }]) {
    await page.setViewportSize(viewport);
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`own-name-${viewport.width}.png`), animations: 'disabled' });
  }
  await dialog.getByRole('button', { name: germanCrops.form.save, exact: true }).click();
  await expect(dialog).toBeHidden();

  const saved = await apiRequest<{ name: string; source_public_crop: number | null; origin_type: string }>(
    page, 'GET', `/crops/${crop.id}/`,
  );
  expect(saved).toMatchObject({ name: ownName, source_public_crop: null, origin_type: 'manual' });
  expect(failures).toEqual([]);
});

test('a prefilled crop name suggests library varieties in both variety dialogs (#3520)', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `library-prefilled-${Date.now()}`, { loginAsAdmin: true });
  const [species] = await listSpecies(page, 1);
  const variety = `E2E Probesorte ${Date.now()}`;
  await publishVariety(page, species, variety);
  await apiRequest(page, 'POST', '/auth/logout/', {});
  // Leave the first account's page and selected project behind.
  await page.evaluate(() => localStorage.clear());
  await page.goto('about:blank');
  await page.goto('/');
  await loginWithDeterministicProject(page, request, `library-prefilled-grower-${Date.now()}`, { loginAsAdmin: true });
  // A name of the grower's own: only the crop species leads to the library entries.
  const own = await apiRequest<CropRow>(page, 'POST', '/crops/', {
    name: `E2E Regionalname ${Date.now()}`, variety: '', crop_species: species.id, growth_duration_days: 40,
  });
  const ownVariety = await apiRequest<CropRow>(page, 'POST', '/crops/', {
    name: own.name, variety: 'E2E Eigene', crop_species: species.id,
  });
  const failures = trackFailedApiCalls(page);
  let speciesRequests = 0;
  page.on('request', (sent) => {
    if (sent.url().includes('/public-crops/?crop_species=')) speciesRequests += 1;
  });

  for (const [cropId, openButton] of [
    [own.id, germanCrops.hierarchy.addVariety],
    [ownVariety.id, germanCrops.buttons.edit],
  ] as const) {
    await page.goto(`/app/crops?cropId=${cropId}`);
    await page.getByRole('button', { name: openButton, exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    const field = dialog.getByRole('combobox', { name: germanCrops.form.variety });
    await expect(field).toBeVisible();
    await waitForPageStable(page);
    const requestsBefore = speciesRequests;
    await expect(page.getByRole('listbox')).toHaveCount(0);

    await field.fill('Probesorte');

    await expect(page.getByRole('option', { name: variety, exact: true })).toBeVisible();
    expect(speciesRequests).toBe(requestsBefore + 1);
    await page.screenshot({ path: testInfo.outputPath(`prefilled-${cropId}.png`), animations: 'disabled' });
    await page.goto(`/app/crops?cropId=${cropId}`);
  }

  // Opening and closing again asks nothing about unsaved changes.
  await page.getByRole('button', { name: germanCrops.buttons.edit, exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('combobox', { name: germanCrops.form.variety })).toBeVisible();
  await dialog.getByRole('button', { name: germanCrops.form.cancel, exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(failures).toEqual([]);
});

test('correcting the crop species to one that already has the variety shows the conflict inline', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, `library-relink-${Date.now()}`, {
    loginAsAdmin: true, libraryModerator: true,
  });
  const [first, second] = await listSpecies(page, 2);
  const variety = `E2E Konflikt ${Date.now()}`;
  await publishVariety(page, first, variety);
  const { publicCropId } = await publishVariety(page, second, variety);

  await page.goto(`/app/crop-library?cropId=${publicCropId}`);
  await page.getByRole('button', { name: /Moderation/ }).first().click();
  await page.getByRole('menuitem', { name: 'Andere Kulturart zuordnen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Andere Kulturart zuordnen' });

  // Nothing changed yet: the submit is disabled and says why.
  await expect(dialog.getByRole('button', { name: 'Kulturart ändern' })).toBeDisabled();
  await expect(dialog.getByLabel('Wähle eine andere Kulturart oder Sorte aus.')).toBeVisible();

  const field = dialog.getByRole('combobox', { name: /Offizielle Kulturart/i });
  await field.click();
  await field.fill(first.name);
  await page.getByRole('option', { name: new RegExp(first.name) }).first().click();
  await dialog.getByRole('button', { name: 'Kulturart ändern' }).click();

  await expect(dialog.getByRole('alert')).toContainText(
    'Unter dieser Kulturart gibt es bereits einen veröffentlichten Eintrag mit dieser Sorte.',
  );
  await expect(dialog).toBeVisible();
});

test('an exact species is preselected for a new publication without another dropdown click', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const scenario = `library-preselected-species-${Date.now()}`;
  try {
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, libraryModerator: true });
    const species = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', { name: `Synthetic preselected species ${scenario}` });
    await apiRequest(page, 'POST', `/crop-species/${species.id}/approve/`, {
      translations: ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl'].map((language_code) => ({ language_code, common_name: species.name })),
    });
    const crop = await apiRequest<CropRow & { crop_species: number | null }>(page, 'POST', '/crops/', {
      name: species.name, variety: '', growth_duration_days: 40, harvest_duration_days: 20,
    });
    await page.goto(`/app/crops?cropId=${crop.id}`);
    await page.getByTestId('crop-detail-publish-action').click();
    const dialog = page.getByRole('dialog', { name: germanCrops.library.publishWizard.title, exact: true });
    const selected = dialog.getByRole('combobox', { name: /Offizielle Kulturart/i });
    const publish = dialog.getByRole('button', { name: germanCrops.library.publishWizard.publishNow, exact: true });
    await expect(publish).toBeEnabled();
    await expect(selected).toHaveValue(species.name);
    await expect(selected).toHaveAttribute('aria-expanded', 'false');
    await expect(dialog.getByRole('listbox')).toHaveCount(0);
    const unchanged = await apiRequest<{ crop_species: number | null; source_public_crop: number | null }>(page, 'GET', `/crops/${crop.id}/`);
    expect(unchanged.crop_species).toBe(crop.crop_species);
    expect(unchanged.source_public_crop).toBeNull();
    for (const viewport of [{ width: 375, height: 800 }, { width: 768, height: 900 },
      { width: 1024, height: 900 }, { width: 1440, height: 900 }, { width: 800, height: 375 }]) {
      await page.setViewportSize(viewport);
      await expect(publish).toBeInViewport();
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`preselected-species-${viewport.width}.png`), animations: 'disabled' });
    }
    await selected.focus();
    await selected.press('Escape');
    // The optional contributor source (#2579) sits between the species and the actions.
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', {
      name: germanCrops.library.provenance.contributor.toggleTitle, exact: true,
    })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(publish).toBeFocused();
    await publish.press('Space');
    const consent = dialog.getByRole('checkbox', { name: germanCrops.library.publishConfirm.acceptLicense, exact: true });
    await expect(async () => {
      expect((await dialog.isVisible()) ? await consent.isVisible() : true).toBe(true);
    }).toPass({ timeout: 10_000 });
    if (await consent.isVisible()) {
      await consent.check();
      await publish.click();
    }
    await expect(dialog).toBeHidden();
    const published = await apiRequest<{ crop_species: number; source_public_crop: number | null }>(page, 'GET', `/crops/${crop.id}/`);
    expect(published.crop_species).toBe(species.id);
    expect(published.source_public_crop).not.toBeNull();
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test('the publishing picker has one selector and fixed keyboard proposal actions on mobile and desktop', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const scenario = `library-single-picker-${Date.now()}`;
  try {
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
    const crop = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: `Synthetic missing species ${scenario}`, variety: '',
      growth_duration_days: 40, harvest_duration_days: 20,
    });
    await page.goto(`/app/crops?cropId=${crop.id}`);
    await page.getByTestId('crop-detail-publish-action').click();
    const dialog = page.getByRole('dialog', { name: germanCrops.library.publishWizard.title, exact: true });
    const species = dialog.getByRole('combobox');
    await expect(species).toHaveValue(crop.name);
    await expect(dialog.getByRole('combobox')).toHaveCount(1);
    await expect(dialog.getByText(/Originalsprache/)).toHaveCount(0);
    const propose = dialog.getByRole('button', {
      name: germanCrops.library.speciesPicker.proposeInlineLabel.replace('{{name}}', crop.name), exact: true,
    });
    for (const viewport of [{ width: 375, height: 800 }, { width: 768, height: 900 },
      { width: 1024, height: 900 }, { width: 1440, height: 900 }, { width: 800, height: 375 }]) {
      await page.setViewportSize(viewport);
      await expect(propose).toBeInViewport();
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`single-picker-${viewport.width}.png`), animations: 'disabled' });
    }
    await species.focus();
    await species.press('Tab');
    await expect(propose).toBeFocused();
    await propose.press('Enter');
    await expect(dialog.getByRole('button', { name: germanCrops.library.publishWizard.proposeSpeciesSubmit, exact: true })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    const unchanged = await apiRequest<{ source_public_crop: number | null; crop_species: number | null }>(page, 'GET', `/crops/${crop.id}/`);
    expect(unchanged.source_public_crop).toBeNull();
    expect(unchanged.crop_species).toBeNull();

    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
    await page.evaluate(() => localStorage.setItem('ui.language', 'fr'));
    await page.setViewportSize({ width: 375, height: 800 });
    await page.reload();
    await page.getByTestId('crop-detail-publish-action').click();
    const translated = page.getByRole('dialog', { name: frenchCrops.library.publishWizard.title, exact: true });
    await expect(translated.getByRole('combobox')).toHaveValue(crop.name);
    await expect(translated.getByRole('button', {
      name: frenchCrops.library.speciesPicker.proposeInlineLabel.replace('{{name}}', crop.name), exact: true,
    })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('single-picker-fr-375.png'), animations: 'disabled' });
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

for (const entryPoint of ['publish', 'import', 'copy', 'resolve', 'resolve-browser', 'unclassified-picker', 'unclassified-page'] as const) {
  test(`existing culture imports through ${entryPoint} without replacing IDs or publishing local notes`, async ({ page, request }, testInfo) => {
    const unclassified = entryPoint.startsWith('unclassified-');
    const resolvesDifferences = entryPoint === 'resolve' || entryPoint === 'resolve-browser';
    await loginWithDeterministicProject(page, request, `library-existing-${entryPoint}-${Date.now()}`, { loginAsAdmin: true, libraryModerator: true });
    const species = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', { name: `Synthetic Tomato ${entryPoint} ${Date.now()}` });
    await apiRequest(page, 'POST', `/crop-species/${species.id}/approve/`, {
      translations: ['de', 'en', 'fr', 'es'].map((language_code) => ({ language_code, common_name: species.name })),
    });
    const source = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: species.name, variety: '', crop_species: species.id,
      growth_duration_days: 80, harvest_duration_days: 20,
      ...(entryPoint === 'publish' ? { crop_family: 'Brassicaceae' } : {}),
      ...(resolvesDifferences ? { germination_temperature_requirement: 'cold_stratification', germination_light_requirement: 'light' } : {}),
    });
    const published = await apiRequest<PublishResponse>(page, 'POST', `/crops/${source.id}/publish-public/`, {
      accepted_public_library_terms: true, crop_species_id: species.id, publish_as_general: true,
      original_language_code: entryPoint === 'publish' ? 'en' : 'de',
    });
    // The target grower is a different contributor in a different project.
    // Their existing culture must link to this foreign library entry.
    await apiRequest(page, 'POST', '/auth/logout/', {});
    await loginWithDeterministicProject(page, request, `library-target-${entryPoint}-${Date.now()}`, { loginAsAdmin: true });
    const local = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: species.name, variety: '', ...(unclassified ? {} : { crop_species: species.id }),
      growth_duration_days: 90, harvest_duration_days: entryPoint === 'copy' || resolvesDifferences ? 30 : 20, notes: 'Private synthetic note',
      ...(resolvesDifferences ? { germination_temperature_requirement: 'frost_treatment', germination_light_requirement: 'dark' } : {}),
    });
    if (unclassified) expect((await apiRequest<{ crop_species: number | null }>(page, 'GET', `/crops/${local.id}/`)).crop_species).toBeNull();
    const varieties: CropRow[] = [];
    for (let index = 0; index < 12; index++) varieties.push(await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: species.name, variety: `Synthetic Roma ${index}`, ...(unclassified ? {} : { crop_species: species.id }),
      growth_duration_days: index === 0 ? 40 : null,
    }));
    const variety = varieties[0];
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Synthetic farm' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Synthetic field', location: location.id });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', { name: 'Synthetic bed', field: field.id, area_sqm: 20 });
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
    const plan = await apiRequest<{ id: number; crop: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, crop: variety.id, bed: bed.id, planting_date: '2026-03-01',
      cultivation_type: 'direct_sowing',
    });
    // The fixture switches accounts; old background requests correctly lose access.
    // Track the import flow after the new account and project have settled.
    await page.waitForLoadState('networkidle');
    const failures = trackFailedApiCalls(page);
    const labels = entryPoint !== 'publish' ? frenchCrops : germanCrops;
    if (entryPoint !== 'publish') {
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
      await page.evaluate(() => localStorage.setItem('ui.language', 'fr'));
      if (entryPoint === 'resolve-browser' || entryPoint === 'unclassified-picker') {
        await page.goto(`/app/crops?cropId=${local.id}`);
        await waitForPageStable(page);
        await page.getByRole('button', { name: frenchNavigation.cropActions.openImportExport, exact: true }).click();
        await page.getByRole('menuitem', { name: labels.library.openButton, exact: true }).click();
        const browser = page.getByRole('dialog', { name: labels.library.dialogTitle, exact: true });
        await browser.getByRole('textbox').fill(species.name);
        await browser.getByRole('button', { name: labels.filters.openAdvanced, exact: true }).click();
        await page.getByLabel(labels.filters.growthDaysMin, { exact: true }).fill('1');
        await page.keyboard.press('Escape');
        await browser.getByRole('option', { name: species.name, exact: true }).click();
        await browser.getByRole('button', { name: labels.library.varietyImport.importParent, exact: true }).click();
      } else {
        await page.goto(`/app/crop-library?cropId=${published.public_crop.id}`);
        if (resolvesDifferences) await page.getByRole('textbox').first().fill(species.name);
        await page.getByRole('button', { name: labels.library.varietyImport.importParent }).first().click();
      }
      // The only existing culture is preselected, matched by species or, when unclassified, by name (#2308).
      await expect(page.getByRole('combobox', { name: labels.library.linkExisting.localTarget })).toHaveText(species.name);
      if (entryPoint === 'copy') await page.getByRole('radio', { name: labels.library.importDecision.copy, exact: true }).click();
      else await expect(page.getByRole('radio', { name: labels.library.importDecision.link, exact: true })).toBeChecked();
    } else {
      await page.goto(`/app/crops?cropId=${local.id}`);
      await page.getByTestId('crop-detail-publish-action').click();
      await expect(page.getByRole('dialog', { name: labels.library.linkExisting.title, exact: true })).toBeVisible();
      await expect(page.getByRole('combobox')).toHaveCount(0);
      await expect(page.getByText(/Originalsprache:/)).toHaveCount(0);
      const before = await apiRequest<{ source_public_crop: number | null }>(page, 'GET', `/crops/${local.id}/`);
      expect(before.source_public_crop).toBeNull();
      await page.getByRole('button', { name: 'Abbrechen', exact: true }).click();
      const cancelled = await apiRequest<{ source_public_crop: number | null }>(page, 'GET', `/crops/${local.id}/`);
      expect(cancelled.source_public_crop).toBeNull();
      await page.getByTestId('crop-detail-publish-action').click();
      await expect(page.getByRole('dialog', { name: labels.library.linkExisting.title, exact: true })).toBeVisible();
    }
    const confirm = page.getByRole('button', { name: entryPoint === 'publish' ? labels.library.linkExisting.confirm : entryPoint === 'copy' ? labels.library.importDecision.copy : labels.library.importDecision.link });
    await expect(confirm).toBeEnabled();
    const localChoice = page.getByTestId('public-crop-sync-row-notes').getByRole('radio', { name: entryPoint === 'copy' ? labels.library.linkExisting.keepLocal : labels.library.sync.chooseLocal });
    if (entryPoint === 'publish') {
      await expect(localChoice).toBeChecked();
      const family = page.getByTestId('public-crop-sync-row-crop_family');
      await expect(family.getByRole('radio', { name: labels.library.linkExisting.keepLocal, exact: true })).toBeDisabled();
      await expect(family.getByRole('radio', { name: labels.library.linkExisting.takeLibrary, exact: true })).toBeChecked();
      await expect(page.getByTestId('public-crop-sync-summary')).toContainText('davon ersetzt 1 deinen eigenen Wert');
    } else {
      await localChoice.focus();
      await localChoice.press('Space');
      await expect(localChoice).toBeChecked();
    }
    if (entryPoint === 'copy') {
      const choose = async (field: string, label: string) => {
        const option = page.getByTestId(`public-crop-sync-row-${field}`).getByRole('radio', { name: label, exact: true });
        await option.focus();
        await option.press('Space');
        return option;
      };
      await page.getByRole('radio', { name: labels.library.importDecision.link, exact: true }).click();
      const pinGrowth = await choose('growth_duration_pre_cultivation_days', labels.library.sync.chooseLocal);
      const pinNotes = await choose('notes', labels.library.sync.chooseLocal);
      await page.getByRole('radio', { name: labels.library.importDecision.copy, exact: true }).click();
      await choose('harvest_duration_days', labels.library.linkExisting.keepLocal);
      await page.getByRole('radio', { name: labels.library.importDecision.link, exact: true }).click();
      await expect(pinGrowth).toBeChecked();
      await expect(pinNotes).toBeChecked();
      await page.getByRole('radio', { name: labels.library.importDecision.copy, exact: true }).click();
      await choose('growth_duration_pre_cultivation_days', labels.library.linkExisting.takeLibrary);
    }
    if (resolvesDifferences) {
      await expect(page.getByTestId('public-crop-sync-row-germination_types')).toHaveCount(0);
      await expect(page.getByTestId('public-crop-sync-row-germination_temperature_requirement')).toContainText(labels.germination.fields.germination_temperature_requirement);
      await expect(page.getByTestId('public-crop-sync-row-germination_light_requirement')).toContainText(labels.germination.fields.germination_light_requirement);
      const privateRequirement = page.getByTestId('public-crop-sync-row-germination_temperature_requirement').getByRole('radio', { name: labels.library.sync.chooseLocal, exact: true });
      await privateRequirement.focus();
      await privateRequirement.press('Space');
      await expect(privateRequirement).toBeChecked();
      const share = page.getByTestId('public-crop-sync-row-harvest_duration_days').getByRole('radio', { name: labels.library.sync.chooseMine, exact: true });
      await share.focus();
      await share.press('Space');
      await expect(share).toBeChecked();
      const licenseCheckbox = page.getByRole('checkbox', { name: labels.library.publishConfirm.acceptLicense, exact: true });
      await expect(confirm).toBeEnabled();
      await confirm.click();
      await expect(licenseCheckbox).toHaveAttribute('aria-invalid', 'true');
      await expect(licenseCheckbox).toBeFocused();
      await expect(page.getByText(labels.library.publishConfirm.acceptLicenseRequired, { exact: true })).toBeVisible();
      await licenseCheckbox.check();
      await expect(page.getByText(labels.library.publishConfirm.acceptLicenseRequired, { exact: true })).toHaveCount(0);
      await expect(confirm).toBeEnabled();
    }
    for (const viewport of [{ width: 375, height: 800 }, { width: 768, height: 900 },
      { width: 1024, height: 900 }, { width: 1440, height: 900 }, { width: 800, height: 375 }]) {
      await page.setViewportSize(viewport);
      const dialog = page.getByRole('dialog');
      const bounds = await dialog.boundingBox();
      expect(bounds?.x).toBeGreaterThanOrEqual(0);
      expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
      const localOption = page.getByTestId('public-crop-sync-row-notes').locator(entryPoint === 'copy' ? '[data-choice="mine"]' : '[data-choice="local"]');
      await localOption.scrollIntoViewIfNeeded();
      await expect(localOption).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`${entryPoint}-${viewport.width}.png`) });
      const summary = page.getByTestId('public-crop-sync-summary');
      await summary.scrollIntoViewIfNeeded();
      expect(await summary.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    }
    if (resolvesDifferences) {
      for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }]) {
        await page.setViewportSize(viewport);
        await page.getByTestId('public-crop-sync-row-germination_temperature_requirement').scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`${entryPoint}-germination-${viewport.width}.png`) });
      }
    }
    await confirm.click();
    await expect(confirm).not.toBeVisible();
    if (entryPoint === 'publish') {
      const unchanged = await apiRequest<{ original_language_code: string }>(page, 'GET', `/public-crops/${published.public_crop.id}/`);
      expect(unchanged.original_language_code).toBe('en');
      await expect(page.getByTestId('crop-detail-library-status')).toContainText(labels.library.publicUpdate.markerUpToDateLabel);
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(page.getByTestId('crop-list-library-status').first()).toHaveAttribute('data-status', 'upToDate');
      for (const viewport of [{ width: 375, height: 800 }, { width: 1440, height: 900 }, { width: 800, height: 375 }]) {
        await page.setViewportSize(viewport);
        await page.screenshot({ path: testInfo.outputPath(`publish-up-to-date-${viewport.width}.png`), animations: 'disabled' });
      }
    }
    if (resolvesDifferences) {
      await expect(page.getByTestId('public-crop-link-status')).toHaveText(labels.library.linkExisting.alreadyLinked);
      await page.setViewportSize({ width: 1440, height: 900 });
      if (entryPoint === 'resolve-browser') {
        const browser = page.getByRole('dialog', { name: labels.library.dialogTitle, exact: true });
        await expect(browser).toBeVisible();
        await expect(browser.getByRole('textbox')).toHaveValue(species.name);
        await browser.getByRole('button', { name: labels.filters.openAdvanced, exact: true }).click();
        await expect(page.getByLabel(labels.filters.growthDaysMin, { exact: true })).toHaveValue('1');
        await page.keyboard.press('Escape');
        await browser.getByRole('option', { name: species.name, exact: true }).click();
      } else {
        await expect(page.getByRole('textbox').first()).toHaveValue(species.name);
        await page.getByRole('option', { name: species.name, exact: true }).click();
      }
      await expect(page.getByTestId('public-crop-link-status')).toHaveText(labels.library.linkExisting.alreadyLinked);
      for (const viewport of [{ width: 375, height: 800 }, { width: 768, height: 900 },
        { width: 1024, height: 900 }, { width: 1440, height: 900 }, { width: 800, height: 375 }]) {
        await page.setViewportSize(viewport);
        await expect(page.getByTestId('public-crop-link-status')).toHaveText(labels.library.linkExisting.alreadyLinked);
        await page.screenshot({ path: testInfo.outputPath(`${entryPoint}-linked-${viewport.width}.png`) });
      }
      await page.goto(`/app/crops?cropId=${local.id}`);
      await expect(page.getByTestId('crop-detail-library-status')).toContainText(labels.library.publicUpdate.markerUpToDateLabel);
      await page.reload();
      await expect(page.getByTestId('crop-detail-library-status')).toContainText(labels.library.publicUpdate.markerUpToDateLabel);
    }
    const linked = await apiRequest<{ id: number; source_public_crop: number | null; growth_duration_days: number; harvest_duration_days: number; notes: string; library_pinned_fields: string[]; germination_temperature_requirement: string; germination_light_requirement: string }>(page, 'GET', `/crops/${local.id}/`);
    expect(linked.id).toBe(local.id);
    expect(linked.source_public_crop).toBe(entryPoint === 'copy' ? null : published.public_crop.id);
    expect(linked.notes).toBe('Private synthetic note');
    expect(linked.growth_duration_days).toBe(80);
    expect(linked.harvest_duration_days).toBe(entryPoint === 'copy' || resolvesDifferences ? 30 : 20);
    if (entryPoint === 'copy') expect(linked.library_pinned_fields).toEqual([]);
    else expect(linked.library_pinned_fields).toContain('notes');
    if (resolvesDifferences) {
      expect(linked.library_pinned_fields).toContain('germination_temperature_requirement');
      expect(linked.germination_temperature_requirement).toBe('frost_treatment');
      expect(linked.germination_light_requirement).toBe('light');
    }
    const savedRows = await apiRequest<{ results: (CropRow & { crop_species: number; source_public_crop: number | null })[] }>(page, 'GET', '/crops/?page_size=500');
    const group = savedRows.results.filter(crop => crop.crop_species === species.id);
    expect(group).toHaveLength(13);
    expect(group.filter(crop => crop.variety).map(crop => crop.id).sort()).toEqual(varieties.map(crop => crop.id).sort());
    expect(group.filter(crop => crop.variety).every(crop => crop.source_public_crop === null)).toBe(true);
    const preservedPlan = await apiRequest<{ crop: number }>(page, 'GET', `/planting-plans/${plan.id}/`);
    expect(preservedPlan.crop).toBe(variety.id);
    const entry = await apiRequest<{ notes: string; harvest_duration_days: number; germination_temperature_requirement: string; project_import_status: { is_up_to_date: boolean } }>(page, 'GET', `/public-crops/${published.public_crop.id}/`);
    expect(entry.notes).not.toContain('Private synthetic note');
    expect(entry.harvest_duration_days).toBe(resolvesDifferences ? 30 : 20);
    if (resolvesDifferences) {
      expect(entry.germination_temperature_requirement).toBe('cold_stratification');
      expect(entry.project_import_status.is_up_to_date).toBe(true);
      await apiRequest(page, 'PATCH', `/crops/${local.id}/`, { growth_duration_days: 81 });
      await page.reload();
      await expect(page.getByTestId('crop-detail-publish-action')).toBeVisible();
    }
    expect(failures).toEqual([]);
  });
}

test('an unambiguous existing culture is preselected in the library comparison and ties stay open (#2308)', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const stamp = Date.now();
  await loginWithDeterministicProject(page, request, `library-preselect-source-${stamp}`, { loginAsAdmin: true, libraryModerator: true });
  const species = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', { name: `Synthetic Rote Rübe ${stamp}` });
  const alias = `Synthetic Beetroot ${stamp}`;
  await apiRequest(page, 'POST', `/crop-species/${species.id}/approve/`, {
    translations: ['de', 'en', 'fr', 'es'].map((language_code) => ({ language_code, common_name: language_code === 'en' ? alias : species.name })),
  });
  const source = await apiRequest<CropRow>(page, 'POST', '/crops/', {
    name: species.name, variety: '', crop_species: species.id, growth_duration_days: 80, harvest_duration_days: 20,
  });
  const published = await apiRequest<PublishResponse>(page, 'POST', `/crops/${source.id}/publish-public/`, {
    accepted_public_library_terms: true, crop_species_id: species.id, publish_as_general: true, original_language_code: 'de',
  });
  await apiRequest(page, 'POST', '/auth/logout/', {});
  await loginWithDeterministicProject(page, request, `library-preselect-target-${stamp}`, { loginAsAdmin: true });
  // An unclassified culture of the same name is the only candidate, as for "Rote Rübe" in the report.
  const local = await apiRequest<CropRow>(page, 'POST', '/crops/', {
    name: species.name, variety: '', growth_duration_days: 90, harvest_duration_days: 20, notes: 'Private synthetic note',
  });
  type SavedCrop = CropRow & { crop_species: number | null; source_public_crop: number | null; notes: string; updated_at: string };
  const rows = async () => (await apiRequest<{ results: SavedCrop[] }>(page, 'GET', '/crops/?page_size=500')).results;
  const before = await rows();
  await page.waitForLoadState('networkidle');
  const failures = trackFailedApiCalls(page);
  const labels = germanCrops.library;
  const dialog = page.getByRole('dialog', { name: labels.importDecision.title, exact: true });
  const target = dialog.getByRole('combobox', { name: labels.linkExisting.localTarget });
  const openComparison = async () => {
    await page.goto(`/app/crop-library?cropId=${published.public_crop.id}`);
    await page.getByRole('button', { name: labels.varietyImport.importParent }).first().click();
    await expect(dialog).toBeVisible();
  };
  const cancel = async () => {
    await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await expect(dialog).toBeHidden();
  };

  for (let opening = 0; opening < 2; opening++) {
    await openComparison();
    await expect(target).toHaveText(species.name);
    await expect(dialog.getByText(labels.importDecision.existing, { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: labels.importDecision.link, exact: true })).toBeEnabled();
    if (opening === 0) {
      for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewport);
        const bounds = await dialog.boundingBox();
        expect(bounds?.x).toBeGreaterThanOrEqual(0);
        expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
        await target.scrollIntoViewIfNeeded();
        await expect(target).toBeInViewport();
        await page.screenshot({ path: testInfo.outputPath(`preselected-target-${viewport.width}.png`), animations: 'disabled' });
      }
    }
    await cancel();
  }
  expect(await rows()).toEqual(before);

  // Two unclassified name matches are a tie: nothing is chosen for the user.
  const other = await apiRequest<CropRow>(page, 'POST', '/crops/', { name: alias, variety: '' });
  await openComparison();
  await expect(target).not.toHaveText(/\p{L}/u);
  await expect(dialog.getByText(labels.importDecision.chooseExisting, { exact: true })).toBeVisible();
  const linkButton = dialog.getByRole('button', { name: labels.importDecision.link, exact: true });
  await expect(linkButton).toBeEnabled();
  await linkButton.click();
  await expect(target).toHaveAttribute('aria-invalid', 'true');
  await expect(target).toBeFocused();
  await expect(dialog.getByText(labels.importDecision.targetRequired, { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('ambiguous-target.png'), animations: 'disabled' });
  await cancel();

  // A species match is decisive among weaker name suggestions; a manual choice still wins.
  await apiRequest(page, 'PATCH', `/crops/${local.id}/`, { crop_species: species.id });
  const classified = await rows();
  await openComparison();
  await expect(target).toHaveText(species.name);
  await target.click();
  await page.getByRole('option', { name: alias, exact: true }).click();
  await expect(target).toHaveText(alias);
  await expect(dialog.getByRole('button', { name: labels.importDecision.link, exact: true })).toBeEnabled();
  await target.click();
  await page.getByRole('option', { name: species.name, exact: true }).click();
  await dialog.getByRole('radio', { name: labels.importDecision.copy, exact: true }).click();
  const confirm = dialog.getByRole('button', { name: labels.importDecision.copy, exact: true });
  await expect(confirm).toBeEnabled();
  expect(await rows()).toEqual(classified);
  await confirm.click();
  await expect(dialog).toBeHidden();

  const after = await rows();
  expect(after.map(crop => crop.id).sort()).toEqual(classified.map(crop => crop.id).sort());
  const copied = after.find(crop => crop.id === local.id);
  expect(copied).toMatchObject({ crop_species: species.id, source_public_crop: null, notes: 'Private synthetic note' });
  expect(after.find(crop => crop.id === other.id)).toEqual(classified.find(crop => crop.id === other.id));
  expect(failures).toEqual([]);
});

test.describe('direct linked library imports', () => {
  for (const { width, surface } of [{ width: 375, surface: 'dialog' }, { width: 1440, surface: 'page' }] as const) {
    test(`new library varieties import and link directly in the ${surface} at ${width}px`, async ({ page, request }, testInfo) => {
      const sourceScenario = `library-new-source-${width}-${Date.now()}`;
      await loginWithDeterministicProject(page, request, sourceScenario, { loginAsAdmin: true, libraryModerator: true });
      const parent = await prepareSelectedVarietyParent(page, sourceScenario);
      const species = { id: parent.crop_species, name: parent.name };
      const source = await publishVariety(page, species, `New direct ${width} ${Date.now()}`);
      await apiRequest(page, 'POST', '/auth/logout/', {});
      await loginWithDeterministicProject(page, request, `library-new-target-${width}-${Date.now()}`, { loginAsAdmin: true });
      await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
      await page.goto(surface === 'page' ? `/app/crop-library?cropId=${source.publicCropId}` : '/app/crops?library=true');
      const browser = surface === 'dialog'
        ? page.getByRole('dialog', { name: germanCrops.library.dialogTitle }) : page;
      const search = browser.getByLabel(germanCrops.library.searchLabel, { exact: true });
      await search.fill(source.crop.variety);
      if (surface === 'dialog') await browser.getByRole('option', { name: new RegExp(source.crop.variety) }).click();
      await browser.getByRole('button', { name: germanCrops.filters.openAdvanced, exact: true }).click();
      await page.getByLabel(germanCrops.filters.growthDaysMin, { exact: true }).fill('1');
      await page.keyboard.press('Escape');
      if (surface === 'page') {
        await page.waitForLoadState('networkidle');
        let failedRefreshes = 0;
        await page.route('**/api/public-crops/**', route => {
          if (route.request().method() === 'GET'
            && new URL(route.request().url()).pathname.endsWith('/public-crops/')
            && failedRefreshes++ < 2) {
            return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
          }
          return route.continue();
        });
      }
      let imports = 0;
      page.on('request', req => {
        if (req.method() === 'POST' && req.url().endsWith(`/public-crops/${source.publicCropId}/import/`)) imports++;
      });
      await browser.getByRole('button', { name: germanCrops.library.importButton, exact: true }).first().dblclick();
      await expect(browser.getByTestId('public-crop-link-status')).toHaveText(germanCrops.library.linkExisting.alreadyLinked);
      if (surface === 'page') {
        const refreshError = page.getByText(germanCrops.library.loadError, { exact: true });
        await expect(refreshError).toBeVisible();
        await expect(search).toHaveValue(source.crop.variety);
        await page.screenshot({ path: testInfo.outputPath('import-refresh-error-desktop.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 375, height: 800 });
        await expect(refreshError).toBeVisible();
        await expect(page.getByTestId('public-crop-link-status')).toHaveText(germanCrops.library.linkExisting.alreadyLinked);
        await page.screenshot({ path: testInfo.outputPath('import-refresh-error-mobile.png'), animations: 'disabled' });
        await page.setViewportSize({ width, height: 900 });
        for (const status of [503, 200]) {
          await Promise.all([
            page.waitForResponse(response => response.request().method() === 'GET'
              && new URL(response.url()).pathname.endsWith('/public-crops/') && response.status() === status),
            page.getByRole('button', { name: 'Erneut versuchen', exact: true }).click(),
          ]);
          await expect(browser.getByTestId('public-crop-link-status')).toHaveText(germanCrops.library.linkExisting.alreadyLinked);
          await expect(search).toHaveValue(source.crop.variety);
        }
        await expect(refreshError).toHaveCount(0);
      }
      await expect(search).toHaveValue(source.crop.variety);
      await browser.getByRole('button', { name: germanCrops.filters.openAdvanced, exact: true }).click();
      await expect(page.getByLabel(germanCrops.filters.growthDaysMin, { exact: true })).toHaveValue('1');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: germanCrops.library.importDecision.title })).toHaveCount(0);
      expect(imports).toBe(1);
      const after = await apiRequest<{ results: { crop_species: number; source_public_crop: number | null; derived_from_public_crop: number | null }[] }>(page, 'GET', '/crops/?page_size=500');
      const group = after.results.filter(crop => crop.crop_species === species.id);
      expect(group).toHaveLength(2);
      expect(group.every(crop => crop.source_public_crop !== null)).toBe(true);
      expect(group.every(crop => crop.derived_from_public_crop !== null)).toBe(true);
      if (surface === 'page') {
        await browser.getByRole('button', { name: germanCrops.filters.openAdvanced, exact: true }).click();
        await page.getByLabel(germanCrops.filters.growthDaysMin, { exact: true }).fill('');
        await page.keyboard.press('Escape');
        await search.fill('');
        await browser.getByRole('option', { name: species.name, exact: true }).click();
        await expect(browser.getByTestId('public-crop-link-status')).toHaveText(germanCrops.library.linkExisting.alreadyLinked);
        await expect(page.getByRole('dialog', { name: germanCrops.library.importDecision.title })).toHaveCount(0);
      }
    });
  }

});

test('a project change rejects a pending direct library import', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, `library-guard-source-${Date.now()}`, { loginAsAdmin: true, libraryModerator: true });
  const [species] = await listSpecies(page, 1);
  const source = await publishVariety(page, species, `Project guard ${Date.now()}`);
  await apiRequest(page, 'POST', '/auth/logout/', {});
  await loginWithDeterministicProject(page, request, `library-guard-target-${Date.now()}`, { loginAsAdmin: true });
  const intendedProject = await page.evaluate(() => localStorage.getItem('activeProjectId'));
  const other = await apiRequest<{ id: number }>(page, 'POST', '/projects/', { name: 'Other guarded project' });
  await apiRequest(page, 'POST', '/projects-switch/', { project_id: Number(intendedProject) });
  const before = await apiRequest<{ count: number }>(page, 'GET', '/crops/');
  await page.goto(`/app/crop-library?cropId=${source.publicCropId}`);
  // The request header can change after the action captured its active project.
  await page.route(`**/public-crops/${source.publicCropId}/import/`, route => route.continue({
    headers: { ...route.request().headers(), 'x-project-id': String(other.id) },
  }));
  await page.getByRole('button', { name: germanCrops.library.importButton, exact: true }).first().click();
  await expect(page.getByText(germanCrops.library.importProjectChanged)).toBeVisible();
  await expect(page.getByRole('dialog', { name: germanCrops.library.importDecision.title })).toHaveCount(0);
  const otherCrops = await page.request.get('/api/crops/', { headers: { 'X-Project-Id': String(other.id) } });
  expect(otherCrops.ok()).toBe(true);
  expect((await otherCrops.json()).count).toBe(0);
  expect((await apiRequest<{ count: number }>(page, 'GET', '/crops/')).count).toBe(before.count);
});


for (const surface of ['page', 'dialog'] as const) {
  test(`Carrot imports with one click from the ${surface}, unlinks without deletion, and then offers comparison`, async ({ page, request }) => {
    const scenario = `direct-carrot-${surface}-${Date.now()}`;
    const sourceScenario = `direct-carrot-source-${surface}-${Date.now()}`;
    try {
      await loginWithDeterministicProject(page, request, sourceScenario, { loginAsAdmin: true, libraryModerator: true });
      const entry = await prepareSelectedVarietyParent(page, sourceScenario);
      await apiRequest(page, 'POST', '/auth/logout/', {});
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      await page.setViewportSize({ width: surface === 'page' ? 375 : 1440, height: surface === 'page' ? 800 : 900 });
      const before = await apiRequest<{ results: (CropRow & { crop_species: number })[] }>(page, 'GET', '/crops/?page_size=500');
      expect(before.results.filter(crop => crop.crop_species === entry.crop_species)).toHaveLength(0);
      if (surface === 'page') {
        await page.goto(`/app/crop-library?cropId=${entry.id}`);
      } else {
        await page.goto('/app/crops?library=true');
      }
      const browser = surface === 'dialog'
        ? page.getByRole('dialog', { name: germanCrops.library.dialogTitle }) : page;
      const search = browser.getByLabel(germanCrops.library.searchLabel, { exact: true });
      if (surface === 'page') await page.getByRole('button', { name: germanCrops.selectCrop, exact: true }).click();
      await search.fill(entry.name);
      await browser.getByRole('option', { name: entry.name, exact: true }).click();
      await browser.getByRole('button', { name: germanCrops.library.varietyImport.importParent, exact: true }).first().click();
      await expect(browser.getByTestId('public-crop-link-status')).toHaveText(germanCrops.library.linkExisting.alreadyLinked);
      if (surface === 'page') await page.getByRole('button', { name: germanCrops.selectCrop, exact: true }).click();
      await expect(search).toHaveValue(entry.name);
      if (surface === 'page') await page.getByRole('dialog', { name: germanCrops.selectCrop }).press('Escape');
      await expect(page.getByRole('dialog', { name: germanCrops.library.importDecision.title })).toHaveCount(0);
      if (surface === 'dialog') await expect(browser).toBeVisible();
      const imported = await apiRequest<{ results: (CropRow & { crop_species: number; source_public_crop: number | null })[] }>(page, 'GET', '/crops/?page_size=500');
      const rows = imported.results.filter(crop => crop.crop_species === entry.crop_species && !crop.variety);
      expect(rows).toHaveLength(1);
      expect(rows[0].source_public_crop).toBe(entry.id);
      const cropId = rows[0].id;
      const unchanged = await apiRequest<typeof entry>(page, 'GET', `/public-crops/${entry.id}/`);
      expect([unchanged.version, unchanged.notes, unchanged.growth_duration_days]).toEqual([
        entry.version, entry.notes, entry.growth_duration_days,
      ]);
      if (surface === 'dialog') await browser.getByRole('button', { name: 'Schließen', exact: true }).click();
      await page.goto(`/app/crops?cropId=${cropId}`);
      await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).first().click();
      await page.getByRole('menuitem', { name: 'Verknüpfung aufheben', exact: true }).click();
      const unlink = page.getByRole('dialog', { name: 'Verknüpfung aufheben?' });
      await unlink.getByRole('button', { name: 'Verknüpfung aufheben', exact: true }).click();
      await expect(unlink).toBeHidden();
      const retained = await apiRequest<CropRow & { source_public_crop: number | null }>(page, 'GET', `/crops/${cropId}/`);
      expect(retained.id).toBe(cropId);
      expect(retained.source_public_crop).toBeNull();
      await page.goto(`/app/crop-library?cropId=${entry.id}`);
      await page.getByRole('button', { name: germanCrops.library.varietyImport.importParent, exact: true }).first().click();
      const comparison = page.getByRole('dialog', { name: germanCrops.library.importDecision.title });
      await expect(comparison.getByRole('radio', { name: germanCrops.library.importDecision.link, exact: true })).toBeChecked();
      await expect(comparison.getByRole('radio', { name: germanCrops.library.importDecision.copy, exact: true })).not.toBeChecked();
      await comparison.press('Escape');
      const stillUnlinked = await apiRequest<CropRow & { source_public_crop: number | null }>(page, 'GET', `/crops/${cropId}/`);
      expect(stillUnlinked.source_public_crop).toBeNull();
    } finally {
      if (!page.isClosed()) await page.goto('about:blank').catch(() => undefined);
      await resetE2EScenario(request, scenario);
      await resetE2EScenario(request, sourceScenario);
    }
  });
}

for (const width of [375, 1440]) {
  test(`library sync name conflicts preserve decisions and rows until explicit correction at ${width}px`, async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    const scenario = `library-name-conflict-${width}-${Date.now()}`;
    await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
    try {
      await loginWithDeterministicProject(page, request, `${scenario}-source`, { loginAsAdmin: true });
      const entry = await prepareCarrotEntry(page);
      await apiRequest(page, 'POST', '/auth/logout/', {});
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const manual = await apiRequest<CropRow>(page, 'POST', '/crops/', {
        name: entry.name, notes: 'Private manual culture kept intact', growth_duration_days: 95,
        cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
      });
      const projectId = await page.evaluate(() => Number(localStorage.getItem('activeProjectId')));
      const imported = await apiRequest<{ crop: CropRow }>(page, 'POST', `/public-crops/${entry.id}/import/`, {
        mode: 'new', link_to_library: true, base_version: entry.version, expected_project_id: projectId,
      });
      expect(imported.crop.id).not.toBe(manual.id);
      expect(imported.crop.name).toBe(`${entry.name} (2)`);
      type State = CropRow & { crop_species: number | null; source_public_crop: number | null; source_public_version: number | null; library_pinned_fields: string[]; notes: string; growth_duration_days: number | null; updated_at: string };
      const original = await apiRequest<State>(page, 'GET', `/crops/${manual.id}/`);
      const copy = await apiRequest<State>(page, 'GET', `/crops/${imported.crop.id}/`);
      await page.goto(`/app/crops?cropId=${copy.id}`);
      await page.getByTestId('crop-detail-publish-action').click();
      const dialog = page.getByRole('dialog', { name: germanCrops.library.libraryAction.pushUpdate });
      await dialog.getByRole('button', { name: 'Alle aus Bibliothek', exact: true }).click();
      const selections = () => dialog.locator('input[type="radio"]').evaluateAll(nodes =>
        nodes.map(node => ({ value: (node as HTMLInputElement).value, checked: (node as HTMLInputElement).checked })));
      const choices = await selections();
      const rejected = page.waitForResponse(response => response.request().method() === 'POST'
        && response.url().endsWith(`/crops/${copy.id}/public-sync/`));
      await dialog.getByRole('button', { name: 'Übernehmen', exact: true }).click();
      const failure = await rejected;
      expect(failure.status()).toBe(409);
      expect((await failure.json()).code).toBe('crop_name_conflict');
      await expect(dialog.getByText(germanCrops.form.cropNameConflict)).toBeVisible();
      expect(await selections()).toEqual(choices);
      const unchanged = (row: State) => ({ id: row.id, name: row.name, variety: row.variety,
        crop_species: row.crop_species, source: row.source_public_crop, version: row.source_public_version,
        pins: row.library_pinned_fields, notes: row.notes, growth: row.growth_duration_days, updated: row.updated_at });
      expect(unchanged(await apiRequest<State>(page, 'GET', `/crops/${manual.id}/`))).toEqual(unchanged(original));
      expect(unchanged(await apiRequest<State>(page, 'GET', `/crops/${copy.id}/`))).toEqual(unchanged(copy));
      await expect(dialog.getByRole('button', { name: 'Abbrechen', exact: true })).toBeInViewport();
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`library-sync-name-conflict-${width}.png`), animations: 'disabled' });
      await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
      await expect(dialog).not.toBeVisible();
      // An explicit local correction, representing a separate deliberate edit.
      await apiRequest(page, 'PATCH', `/crops/${manual.id}/`, { name: `Synthetic corrected manual ${scenario}` });
      // A long unbreakable value (#2865) must stay inside its value card.
      await apiRequest(page, 'PATCH', `/crops/${copy.id}/`, { name: `https://example.org/${'a'.repeat(90)}` });
      await page.goto(`/app/crops?cropId=${copy.id}`);
      await page.getByTestId('crop-detail-publish-action').click();
      const nameRow = dialog.getByTestId('public-crop-sync-row-name');
      await expect(nameRow).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(() => nameRow.evaluate(row =>
        [row, ...row.querySelectorAll('*')].filter(el => el.scrollWidth > el.clientWidth + 1).length)).toBe(0);
      await page.screenshot({ path: testInfo.outputPath(`library-sync-long-value-${width}.png`), animations: 'disabled' });
      await dialog.getByRole('button', { name: 'Alle aus Bibliothek', exact: true }).click();
      await dialog.getByRole('button', { name: 'Übernehmen', exact: true }).click();
      await expect(dialog).not.toBeVisible();
      const resolved = await apiRequest<State>(page, 'GET', `/crops/${copy.id}/`);
      expect(resolved.id).toBe(copy.id);
      expect(resolved.name).toBe(entry.name);
      expect(resolved.source_public_crop).toBe(entry.id);
      const retained = await apiRequest<State>(page, 'GET', `/crops/${manual.id}/`);
      expect(retained.id).toBe(manual.id);
      expect(retained.notes).toBe(original.notes);
      expect(retained.source_public_crop).toBeNull();
      // A long unbreakable entry name in the intro sentence must wrap (#2897).
      const [species] = await listSpecies(page, 1);
      const longVariety = `https://example.org/${'b'.repeat(90)}-${Date.now()}`;
      const longEntry = await publishVariety(page, species, longVariety);
      const longCopy = await apiRequest<{ crop: CropRow }>(page, 'POST', `/public-crops/${longEntry.publicCropId}/import/`, {
        mode: 'new', link_to_library: true, expected_project_id: projectId,
      });
      await apiRequest(page, 'PATCH', `/crops/${longCopy.crop.id}/`, { growth_duration_days: 50 });
      await page.goto(`/app/crops?cropId=${longCopy.crop.id}`);
      await page.getByTestId('crop-detail-publish-action').click();
      const introDialog = page.getByRole('dialog', { name: germanCrops.library.libraryAction.pushUpdate });
      const intro = introDialog.getByText(longVariety, { exact: false }).first();
      await expect(intro).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(() => intro.evaluate(el =>
        [el, ...el.querySelectorAll('*')].filter(node => node.scrollWidth > node.clientWidth + 1).length)).toBe(0);
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`library-sync-long-intro-${width}.png`), animations: 'disabled' });
    } finally {
      await resetE2EScenario(request, scenario);
      await resetE2EScenario(request, `${scenario}-source`);
    }
  });
}

async function prepareSelectedVarietyParent(
  page: Page,
  scenario: string,
  options: { synonyms?: string[] } = {},
): Promise<CarrotEntry> {
  const name = `Synthetic Carrot ${scenario}`;
  const translations = ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl'].map(language_code => ({
    language_code,
    common_name: name,
    ...(language_code === 'de' && options.synonyms?.length ? { synonyms: options.synonyms } : {}),
  }));
  const species = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', { name, translations });
  await apiRequest(page, 'POST', `/crop-species/${species.id}/approve/`, { translations });
  const crop = await apiRequest<CropRow>(page, 'POST', '/crops/', {
    name, crop_species: species.id, variety: '', growth_duration_days: 78,
    harvest_duration_days: 21, notes: 'Isolated synthetic selection fixture',
  });
  const published = await apiRequest<PublishResponse>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
    accepted_public_library_terms: true, crop_species_id: species.id,
    publish_as_general: true, original_language_code: 'de',
  });
  return apiRequest<CarrotEntry>(page, 'GET', `/public-crops/${published.public_crop.id}/`);
}

/** The dialog grows when its field preview arrives, so a click before that can miss its button (#3277). */
async function expectComparisonLoaded(comparison: Locator) {
  await expect(comparison.locator('button[type="submit"]')).toBeEnabled();
}

async function expectSearchToolbar(input: Locator, filter: Locator, selection: Locator) {
  await expect(input).toBeVisible();
  await expect(filter).toBeVisible();
  await expect(selection).toBeVisible();
  const field = input.locator('xpath=ancestor::*[contains(@class,"MuiTextField-root")][1]');
  // The navigation sidebar can still move the toolbar after a viewport resize.
  await expect(async () => {
    const [fieldBox, filterBox, selectionBox] = await Promise.all(
      [field, filter, selection].map(async locator => (await locator.boundingBox())!),
    );
    expect(fieldBox.width).toBeGreaterThan(80);
    expect(fieldBox.x + fieldBox.width).toBeLessThanOrEqual(filterBox.x);
    expect(filterBox.x + filterBox.width).toBeLessThanOrEqual(selectionBox.x);
    for (const button of [filterBox, selectionBox]) {
      expect(button.width).toBeGreaterThanOrEqual(40);
      expect(button.height).toBeGreaterThanOrEqual(40);
      expect(button.y + button.height / 2).toBeCloseTo(fieldBox.y + fieldBox.height / 2, 0);
    }
  }).toPass({ timeout: 5_000 });
}

test.describe('bulk library import', () => {
  test.use({ hasTouch: true });

  const batch = germanCrops.library.batchImport;
  const entryRow = (dialog: Locator, name: string) => dialog.locator(`[data-batch-name="${name}"]`);
  const importEntries = (dialog: Locator, count: number) => dialog.getByRole('button', {
    name: (count === 1 ? batch.importEntries_one : batch.importEntries_other).replace('{{count}}', String(count)),
    exact: true,
  });
  const section = (dialog: Locator, key: keyof typeof batch.section, count: number) =>
    dialog.getByRole('heading', { name: batch.section[key].replace('{{count}}', String(count)), exact: true });
  const question = (reason: string, name: string) => reason.replace('{{name}}', name);

  test('keeps scope and private values through a partial import and safe retry', async ({ page, request, browser, baseURL }, testInfo) => {
    test.setTimeout(120_000);
    const scenario = `batch-library-${Date.now()}`;
    const source = await browser.newPage({ baseURL, locale: 'de-DE' });
    const text = germanCrops.library.batchImport;
    try {
      await loginWithDeterministicProject(source, request, `${scenario}-source`, { loginAsAdmin: true, libraryModerator: true });
      const fresh = await prepareSelectedVarietyParent(source, `${scenario} Neu`);
      const existing = await prepareSelectedVarietyParent(source, `${scenario} Vorhanden`);
      const linked = await prepareSelectedVarietyParent(source, `${scenario} Verknüpft`);
      const stale = await prepareSelectedVarietyParent(source, `${scenario} Geändert`);
      const ambiguous = await prepareSelectedVarietyParent(source, `${scenario} Unklar`);
      // Another published species resolving to ambiguous.name makes the official name ambiguous (#2841).
      const collisionName = `Synthetic Collision ${scenario}`;
      const collisionTranslations = ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl'].map(language_code => ({
        language_code,
        common_name: collisionName,
        ...(language_code === 'de' ? { synonyms: [ambiguous.name] } : {}),
      }));
      const collisionSpecies = await apiRequest<CropSpecies>(source, 'POST', '/crop-species/', {
        name: collisionName, translations: collisionTranslations,
      });
      await apiRequest(source, 'POST', `/crop-species/${collisionSpecies.id}/approve/`, {
        translations: collisionTranslations,
      });
      const variety = await publishVariety(source, { id: fresh.crop_species, name: fresh.name }, `Frühe Sorte ${scenario}`);
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      interface LocalCrop extends CropRow {
        source_public_crop: number | null;
        derived_from_public_crop: number | null;
        notes: string;
        growth_duration_days: number;
        library_pinned_fields: string[];
      }
      const local = await apiRequest<LocalCrop>(page, 'POST', '/crops/', {
        name: existing.name, crop_species: existing.crop_species, notes: 'Private Notiz behalten', growth_duration_days: 95,
      });
      const unclassified = await apiRequest<LocalCrop>(page, 'POST', '/crops/', {
        name: ambiguous.name, notes: 'Unclassified local crop',
      });
      await apiRequest(page, 'POST', `/public-crops/${linked.id}/import/`, {});
      const localRows = async () => (await apiRequest<{ results: LocalCrop[] }>(page, 'GET', '/crops/?page_size=50')).results;
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/app/crop-library');
      const search = page.getByLabel(germanCrops.library.searchLabel, { exact: true });
      const mode = page.getByRole('button', { name: text.selectCultures, exact: true });
      const filter = page.getByRole('button', { name: germanCrops.filters.openAdvanced, exact: true });
      const selectName = (name: string) => text.selectNamed.replace('{{name}}', name);
      await expect(search).toHaveAttribute('placeholder', germanCrops.library.searchLabel);
      await search.focus();
      await search.press('Tab');
      await expect(filter).toBeFocused();
      const filterTooltip = page.getByRole('tooltip', { name: germanCrops.filters.openAdvanced });
      await expect(filterTooltip).toBeVisible();
      await expect(filterTooltip).toHaveCSS('pointer-events', 'none');
      await filter.press('Enter');
      const resetFilters = page.getByRole('button', { name: germanCrops.filters.reset, exact: true });
      await expect(resetFilters).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(resetFilters).toBeHidden();
      await expect(filter).toBeFocused();
      await filter.press('Tab');
      await expect(mode).toBeFocused();
      await expect(mode).toHaveAttribute('aria-pressed', 'false');
      await search.fill(fresh.name);
      await search.press('Enter');
      await expect(search).toHaveValue(fresh.name);
      await expect(page).toHaveURL(/\/app\/crop-library(?:\?|$)/);
      await page.getByRole('button', { name: germanCrops.clearSearch, exact: true }).click();
      await expect(search).toHaveValue('');
      await expect(search).toBeFocused();
      await search.fill(fresh.name);
      await expect(page.getByRole('option', { name: fresh.name, exact: true })).toBeVisible();
      await expect(page.getByRole('checkbox', { name: selectName(fresh.name), exact: true })).toHaveCount(0);
      await expectSearchToolbar(search, filter, mode);
      await mode.focus();
      await expect(mode).toBeFocused();
      await page.keyboard.press('Enter');
      await page.getByRole('checkbox', { name: text.selectVisible.replace('{{count}}', '1'), exact: true }).click();
      await expect(page.getByRole('checkbox', { name: selectName(fresh.name), exact: true })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: new RegExp(variety.crop.variety) })).toHaveCount(0);
      await search.fill(existing.name);
      const existingCheckbox = page.getByRole('checkbox', { name: selectName(existing.name), exact: true });
      await existingCheckbox.focus();
      await expect(existingCheckbox).toBeFocused();
      await page.keyboard.press('Space');
      await expect(page.getByRole('status').filter({ hasText: text.selectedCount_other.replace('{{count}}', '2') })).toBeVisible();
      await search.fill(scenario);
      await page.getByRole('checkbox', { name: text.selectVisible.replace('{{count}}', '5'), exact: true }).click();
      await page.getByRole('checkbox', { name: text.clearVisible.replace('{{count}}', '5'), exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: text.selectedCount_other.replace('{{count}}', '0') })).toBeVisible();
      await page.getByRole('checkbox', { name: text.selectVisible.replace('{{count}}', '5'), exact: true }).click();
      await page.getByRole('button', { name: fresh.name, exact: true }).click();
      await expect(page.getByRole('checkbox', { name: selectName(fresh.name), exact: true })).toBeChecked();
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('batch-library-desktop.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1024, height: 900 });
      await expectSearchToolbar(search, filter, mode);
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('batch-library-1024.png'), animations: 'disabled' });

      await page.getByRole('button', { name: text.import, exact: true }).click();
      const confirmation = page.getByRole('dialog', { name: text.confirmTitle_other.replace('{{count}}', '5') });
      const include = confirmation.getByRole('checkbox', { name: new RegExp(`^${text.includeVarieties}`) });
      await expect(include).toBeChecked();
      const varietiesToggle = confirmation.getByRole('button', { name: new RegExp(`^1 Sorte: ${variety.crop.variety}`) });
      await expect(varietiesToggle).toHaveAttribute('aria-expanded', 'false');
      for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 768, height: 900 }]) {
        await page.setViewportSize(viewport);
        await expect(importEntries(confirmation, 4)).toBeInViewport();
        await expectNoHorizontalPageOverflow(page);
        await expect.poll(() => confirmation.locator('.MuiDialogContent-root').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
        await page.screenshot({ path: testInfo.outputPath(`batch-preview-${viewport.width}.png`), animations: 'disabled' });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: testInfo.outputPath('batch-preview-1440.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1024, height: 900 });
      await include.uncheck();
      await expect(importEntries(confirmation, 3)).toBeEnabled();
      await expect(varietiesToggle).toHaveCount(0);
      await include.check();
      await expect(varietiesToggle).toBeVisible();
      const submit = importEntries(confirmation, 4);
      await expect(submit).toBeEnabled();
      await expect(section(confirmation, 'needsDecision', 1)).toBeVisible();
      await expect(section(confirmation, 'ready', 3)).toBeVisible();
      await expect(section(confirmation, 'alreadyLinked', 1)).toBeVisible();
      await expect(confirmation.getByText(text.leftOut.name.replace('{{name}}', ambiguous.name), { exact: true })).toBeVisible();
      const existingRow = entryRow(confirmation, existing.name);
      const existingAction = existingRow.getByRole('combobox', { name: question(text.actionNamed, existing.name), exact: true });
      await expect(existingAction).toHaveText(text.linkShort);
      await expect(existingRow).toContainText(/eigene[r]? Wert(e)? (bleibt|bleiben)/);
      await expect(existingRow).not.toContainText(/Unterschiede/);
      await expect(entryRow(confirmation, ambiguous.name)).toContainText(question(text.reviewReason.ambiguousName, ambiguous.name));
      await expect(confirmation.getByRole('button', { name: / prüfen$/ })).toHaveCount(1);
      // Choosing values only compares values for the current action and does not fix it.
      const batchDefault = confirmation.getByRole('combobox', { name: text.forAllNamed });
      const chooseForAll = async (label: string) => {
        await batchDefault.click();
        await page.getByRole('option', { name: label, exact: true }).click();
      };
      await batchDefault.click();
      await expect(page.getByRole('option')).toHaveText([text.linkShort, text.copy, text.skip]);
      await page.getByRole('option', { name: text.copy, exact: true }).click();
      await expect(existingAction).toHaveText(text.copy);
      const comparison = page.getByRole('dialog', { name: germanCrops.library.importDecision.title });
      await expect(comparison).toHaveCount(0);
      const selectValues = existingRow.getByRole('button', { name: question(text.selectValuesNamed, existing.name), exact: true });
      await selectValues.press('Enter');
      await expect(comparison.getByRole('button', { name: text.applySelection, exact: true })).toBeEnabled();
      await expect(comparison.getByRole('radio', { name: text.copy, exact: true })).toHaveCount(0);
      await expect(comparison.getByRole('radio', { name: text.link, exact: true })).toHaveCount(0);
      await expect(comparison.getByRole('button', { name: germanCrops.library.varietyImport.continue, exact: true })).toHaveCount(0);
      await comparison.getByRole('button', { name: 'Abbrechen', exact: true }).click();
      await expect(selectValues).toBeFocused();
      await selectValues.click();
      await comparison.getByRole('button', { name: text.applySelection, exact: true }).click();
      const changeValues = existingRow.getByRole('button', { name: question(text.changeValuesNamed, existing.name), exact: true });
      await expect(changeValues).toBeFocused();
      await expect(existingRow).toContainText('Eigene Auswahl:');
      await chooseForAll(text.skip);
      await expect(existingAction).toHaveText(text.skip);
      await expect(changeValues).toHaveCount(0);
      await chooseForAll(text.linkShort);
      await expect(existingRow).toContainText('Eigene Auswahl:');
      for (const action of [text.copy, text.linkShort]) {
        await existingAction.click();
        await page.getByRole('option', { name: action, exact: true }).click();
      }

      // Varieties stay collapsed until opened; opened rows offer the same selection.
      await varietiesToggle.press('Enter');
      await expect(varietiesToggle).toHaveAttribute('aria-expanded', 'true');
      const varietyAction = confirmation.getByRole('combobox', { name: /^Aktion für .*Frühe Sorte/ });
      await varietyAction.focus();
      await expect(varietyAction).toBeFocused();
      await page.keyboard.press('Enter');
      await page.getByRole('option', { name: text.copy, exact: true }).click();
      await expect(varietyAction).toHaveText(text.copy);
      await expect(confirmation.getByText(/1 abweichend/)).toBeVisible();
      await page.setViewportSize({ width: 375, height: 800 });
      await expectNoHorizontalPageOverflow(page);
      await expect.poll(() => confirmation.locator('.MuiDialogContent-root').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
      await varietyAction.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('batch-preview-expanded-375.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 800, height: 375 });
      await varietyAction.scrollIntoViewIfNeeded();
      await page.screenshot({ path: testInfo.outputPath('batch-preview-expanded-800.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.screenshot({ path: testInfo.outputPath('batch-preview-expanded-1440.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1024, height: 900 });
      await page.screenshot({ path: testInfo.outputPath('batch-preview-expanded-1024.png'), animations: 'disabled' });
      await chooseForAll(text.skip);
      // Only the individual choice of the matched entry stays; the variety of the skipped parent is blocked.
      await expect(importEntries(confirmation, 1)).toBeEnabled();
      await expect(confirmation.locator('[data-batch-name*="Frühe Sorte"]')).toContainText(text.parentSkipped);
      await expect(varietyAction).toHaveCount(0);
      await chooseForAll(text.linkShort);
      await expect(varietyAction).toHaveText(text.copy);
      await expect(submit).toBeEnabled();
      expect(await localRows()).toHaveLength(3);

      await apiRequest(source, 'PATCH', `/public-crops/${stale.id}/`, { base_version: stale.version, growth_duration_days: 119 });
      const writes: { request_id: string; groups: { parent_id: number }[] }[] = [];
      await page.route('**/api/public-crops/import-batch/', async route => {
        writes.push(route.request().postDataJSON());
        if (writes.length === 1) {
          // The database commits; the client must safely recover its receipt.
          const saved = await route.fetch();
          expect(saved.ok()).toBe(true);
          await route.abort('failed');
          return;
        }
        await route.continue();
      });
      await submit.click();
      await expect(confirmation.getByText(text.errors.request, { exact: true })).toBeVisible();
      expect((await localRows()).filter(crop => crop.source_public_crop === fresh.id)).toHaveLength(1);
      await confirmation.getByRole('button', { name: 'Schließen', exact: true }).click();
      await expect(confirmation).toBeHidden();
      const recovery = page.getByRole('button', { name: text.resumePending, exact: true });
      await expect(recovery).toBeFocused();
      await expect(search).toHaveValue(scenario);
      await recovery.click();
      await confirmation.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
      const result = page.getByRole('dialog', { name: text.results, exact: true });
      await expect(result.getByText(text.failedCount.replace('{{count}}', '1'), { exact: true })).toBeVisible();
      await expect(result.getByText(text.importedCount.replace('{{count}}', '2'), { exact: true })).toBeVisible();
      expect(writes[0]).toEqual(writes[1]);
      expect(writes[0].groups.some(group => group.parent_id === ambiguous.id)).toBe(false);
      await expect(result.getByText(text.excludedCount.replace('{{count}}', '1'), { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 800, height: 375 });
      await expect(result.getByRole('button', { name: text.retryFailed, exact: true })).toBeInViewport();
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('batch-result-landscape.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1024, height: 900 });
      await result.getByRole('button', { name: text.retryFailed, exact: true }).click();
      const retry = page.getByRole('dialog', { name: text.confirmTitle_one.replace('{{count}}', '1'), exact: true });
      await importEntries(retry, 1).click();
      await expect(result.getByText(text.failedCount.replace('{{count}}', '0'), { exact: true })).toBeVisible();
      await expect(result.getByText(text.importedCount.replace('{{count}}', '3'), { exact: true })).toBeVisible();
      await expect(result.getByText(text.linkedCount.replace('{{count}}', '1'), { exact: true })).toBeVisible();
      await expect(result.getByText(text.skippedCount.replace('{{count}}', '1'), { exact: true })).toBeVisible();
      expect(writes[2].groups.map(group => group.parent_id)).toEqual([stale.id]);
      const rows = await localRows();
      expect(rows).toHaveLength(6);
      expect(rows.find(row => row.id === local.id)).toMatchObject({
        source_public_crop: existing.id,
        notes: local.notes,
        growth_duration_days: local.growth_duration_days,
        library_pinned_fields: expect.arrayContaining(['notes', 'growth_duration_pre_cultivation_days']),
      });
      expect(rows.find(row => row.id === unclassified.id)).toMatchObject({ source_public_crop: null });
      expect(rows.find(row => row.derived_from_public_crop === variety.publicCropId)).toMatchObject({ source_public_crop: null });
      await result.getByRole('button', { name: 'Schließen', exact: true }).click();
      await expect(result).toBeHidden();
      await expect(mode).toBeFocused();
      await expect(search).toHaveValue(scenario);
      await expect(page.getByTestId('public-crop-link-status')).toHaveText('Bereits verknüpft');

      // Resolving a row that starts in "Prüfung nötig" shows its real value result instead of "Keine abweichenden Werte" (#2725).
      await mode.click();
      await page.getByRole('checkbox', { name: selectName(ambiguous.name), exact: true }).click();
      await page.getByRole('button', { name: text.import, exact: true }).click();
      const reviewConfirm = page.getByRole('dialog', { name: text.confirmTitle_one.replace('{{count}}', '1'), exact: true });
      const ambiguousRow = entryRow(reviewConfirm, ambiguous.name);
      const reason = question(text.reviewReason.ambiguousName, ambiguous.name);
      await expect(ambiguousRow).toContainText(reason);
      const reviewAmbiguous = ambiguousRow.getByRole('button', { name: question(text.reviewNamed, ambiguous.name), exact: true });
      await reviewAmbiguous.click();
      await expect(comparison).toContainText(reason);
      await expect(comparison.getByRole('button', { name: text.applySelection, exact: true })).toBeEnabled();
      await comparison.getByRole('radio', { name: text.copy, exact: true }).check();
      await comparison.getByRole('button', { name: text.applySelection, exact: true }).click();
      const ambiguousAction = ambiguousRow.getByRole('combobox', { name: question(text.actionNamed, ambiguous.name), exact: true });
      await expect(ambiguousAction).toHaveText(text.copy);
      await expect(reviewAmbiguous).toBeFocused();
      await expect(section(reviewConfirm, 'ready', 1)).toBeVisible();
      await expect(ambiguousRow).toContainText(/Felde?r? neu/);
      await expect(ambiguousRow).toContainText(/eigene[r]? Wert(e)? (bleibt|bleiben)/);
      await expect(ambiguousRow).not.toContainText(text.valueResult.none);
      await ambiguousAction.click();
      await page.getByRole('option', { name: text.linkShort, exact: true }).click();
      await expect(ambiguousAction).toHaveText(text.linkShort);
      await expect(ambiguousRow).toContainText(/Felde?r? neu/);
      await importEntries(reviewConfirm, 1).click();
      await expect(result.getByText(text.linkedCount.replace('{{count}}', '1'), { exact: true })).toBeVisible();
      await result.getByRole('button', { name: 'Schließen', exact: true }).click();
      await expect(result).toBeHidden();
      expect((await localRows()).find(row => row.id === unclassified.id)).toMatchObject({
        source_public_crop: ambiguous.id,
        growth_duration_days: 78,
        notes: unclassified.notes,
        library_pinned_fields: expect.arrayContaining(['notes']),
      });

      // An existing project culture without differing values chooses its action directly in the row (#2782).
      const linkedLocal = (await localRows()).find(row => row.source_public_crop === linked.id)!;
      expect(linkedLocal).toBeTruthy();
      await apiRequest(page, 'POST', `/crops/${linkedLocal.id}/unlink-public-crop/`, {});
      await page.goto('/app/crop-library');
      await search.fill(scenario);
      await mode.click();
      await page.getByRole('checkbox', { name: selectName(linked.name), exact: true }).click();
      await page.getByRole('button', { name: text.import, exact: true }).click();
      const identicalConfirm = page.getByRole('dialog', { name: text.confirmTitle_one.replace('{{count}}', '1'), exact: true });
      const identicalRow = entryRow(identicalConfirm, linked.name);
      await expect(identicalRow).toContainText(text.valueResult.none);
      await expect(identicalRow.getByRole('button', { name: text.selectValuesNamed.replace('{{name}}', linked.name), exact: true })).toHaveCount(0);
      const identicalAction = identicalRow.getByRole('combobox', { name: text.actionNamed.replace('{{name}}', linked.name), exact: true });
      await expect(identicalAction).toHaveText(text.linkShort);
      await page.setViewportSize({ width: 375, height: 800 });
      await expectNoHorizontalPageOverflow(page);
      await page.setViewportSize({ width: 1024, height: 900 });
      await identicalAction.click();
      await expect(page.getByRole('option')).toHaveText([text.linkShort, text.copy, text.skip]);
      await page.getByRole('option', { name: text.copy, exact: true }).click();
      await expect(identicalAction).toHaveText(text.copy);
      await identicalAction.click();
      await page.getByRole('option', { name: text.linkShort, exact: true }).click();
      await expect(identicalAction).toHaveText(text.linkShort);
      await importEntries(identicalConfirm, 1).click();
      await expect(result.getByText(text.linkedCount.replace('{{count}}', '1'), { exact: true })).toBeVisible();
      await result.getByRole('button', { name: 'Schließen', exact: true }).click();
      await expect(result).toBeHidden();
      expect((await localRows()).find(row => row.id === linkedLocal.id)).toMatchObject({
        source_public_crop: linked.id,
        notes: linkedLocal.notes,
        growth_duration_days: linkedLocal.growth_duration_days,
      });

      for (const viewport of [
        { width: 375, height: 800 },
        { width: 768, height: 900 },
        { width: 800, height: 375 },
        // CSS viewport on a 1440x900 screen at 200% browser zoom.
        { width: 720, height: 450 },
      ]) {
        await page.setViewportSize(viewport);
        await page.getByRole('button', { name: germanCrops.selectCrop, exact: true }).click();
        const mobile = page.getByRole('dialog', { name: germanCrops.selectCrop });
        const mobileSearch = mobile.getByRole('textbox', { name: germanCrops.library.searchLabel, exact: true });
        const mobileMode = mobile.getByRole('button', { name: text.selectCultures, exact: true });
        await expect(mobileSearch).toHaveCSS('font-size', '16px');
        await expectSearchToolbar(
          mobileSearch,
          mobile.getByRole('button', { name: germanCrops.filters.openAdvanced, exact: true }),
          mobileMode,
        );
        await mobileMode.tap();
        await mobile.getByRole('checkbox', { name: selectName(fresh.name), exact: true }).tap();
        await expect(mobile.getByRole('checkbox', { name: selectName(fresh.name), exact: true })).toBeChecked();
        await expect(mobile.getByRole('button', { name: text.import, exact: true })).toBeInViewport();
        await expectNoHorizontalPageOverflow(page);
        await page.screenshot({ path: testInfo.outputPath(`batch-library-${viewport.width}-${viewport.height}.png`), animations: 'disabled' });
        await mobile.getByRole('button', { name: 'Abbrechen', exact: true }).last().click();
      }
      expect(await localRows()).toHaveLength(6);

      await page.waitForLoadState('networkidle');
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
      await page.evaluate(() => {
        localStorage.setItem('ui.language', 'fr');
        localStorage.setItem('ui.language.pendingChoice', 'fr');
      });
      await page.setViewportSize({ width: 375, height: 800 });
      await page.goto('/app/crops?library=true');
      const browserDialog = page.getByRole('dialog', { name: frenchCrops.library.dialogTitle, exact: true });
      const french = frenchCrops.library.batchImport;
      const dialogSearch = browserDialog.getByLabel(frenchCrops.library.searchLabel, { exact: true });
      const dialogMode = browserDialog.getByRole('button', { name: french.selectCultures, exact: true });
      await expectSearchToolbar(
        dialogSearch,
        browserDialog.getByRole('button', { name: frenchCrops.filters.openAdvanced, exact: true }),
        dialogMode,
      );
      await dialogSearch.fill(fresh.name);
      await dialogMode.tap();
      await browserDialog.getByRole('checkbox', { name: french.selectNamed.replace('{{name}}', fresh.name), exact: true }).tap();
      await browserDialog.getByRole('button', { name: french.import, exact: true }).tap();
      const frenchPreview = page.getByRole('dialog', { name: french.confirmTitle_one.replace('{{count}}', '1'), exact: true });
      await frenchPreview.getByRole('checkbox', { name: new RegExp(`^${french.includeVarieties}`) }).uncheck();
      await expect(frenchPreview.getByText(french.rowStatus.alreadyLinked, { exact: true })).toBeVisible();
      await expect(frenchPreview.getByRole('button', { name: french.import, exact: true })).toBeDisabled();
      await frenchPreview.getByRole('button', { name: 'Annuler', exact: true }).tap();
      await expect(browserDialog).toBeVisible();
      await expect(dialogSearch).toHaveValue(fresh.name);
      expect(await localRows()).toHaveLength(6);
    } finally {
      await source.close();
      await resetE2EScenario(request, scenario);
      await resetE2EScenario(request, `${scenario}-source`);
    }
  });

  test('imports exact official-name matches without review and explains synonym and multiple matches (#2841)', async ({ page, request, browser, baseURL }, testInfo) => {
    test.setTimeout(120_000);
    const scenario = `batch-exact-name-${Date.now()}`;
    const source = await browser.newPage({ baseURL, locale: 'de-DE' });
    const text = germanCrops.library.batchImport;
    try {
      await loginWithDeterministicProject(source, request, `${scenario}-source`, { loginAsAdmin: true, libraryModerator: true });
      const exactParent = await prepareSelectedVarietyParent(source, `${scenario} Exakt`);
      const calabrese = await publishVariety(source, { id: exactParent.crop_species, name: exactParent.name }, `Calabrese ${scenario}`);
      const marathon = await publishVariety(source, { id: exactParent.crop_species, name: exactParent.name }, `Marathon ${scenario}`);
      const synonymAlias = `Alias ${scenario}`;
      const synonymParent = await prepareSelectedVarietyParent(source, `${scenario} Synonym`, { synonyms: [synonymAlias] });
      const multiAlias = `MultiAlias ${scenario}`;
      const multiParent = await prepareSelectedVarietyParent(source, `${scenario} Mehrfach`, { synonyms: [multiAlias] });

      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      interface LocalCrop extends CropRow {
        source_public_crop: number | null;
        crop_species: number | null;
        notes: string;
        growth_duration_days: number | null;
        harvest_duration_days: number | null;
        library_pinned_fields: string[];
      }
      // Unlinked own culture without crop_species matching exact official name, with 65/21 days and empty notes.
      const localExact = await apiRequest<LocalCrop>(page, 'POST', '/crops/', {
        name: exactParent.name, variety: '', growth_duration_days: 65, harvest_duration_days: 21,
      });
      // Unlinked own culture matching only through a synonym.
      const localSynonym = await apiRequest<LocalCrop>(page, 'POST', '/crops/', {
        name: synonymAlias, variety: '', growth_duration_days: 50,
      });
      // Two matching own cultures for multiParent.
      await apiRequest<LocalCrop>(page, 'POST', '/crops/', { name: multiParent.name, variety: '' });
      await apiRequest<LocalCrop>(page, 'POST', '/crops/', { name: multiAlias, variety: '' });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/app/crop-library');
      const search = page.getByLabel(germanCrops.library.searchLabel, { exact: true });
      await search.fill(scenario);
      await page.getByRole('button', { name: text.selectCultures, exact: true }).click();
      await page.getByRole('checkbox', { name: text.selectVisible.replace('{{count}}', '3'), exact: true }).click();
      await page.getByRole('button', { name: text.import, exact: true }).click();

      const confirmation = page.getByRole('dialog', { name: text.confirmTitle_other.replace('{{count}}', '3') });
      await expect(section(confirmation, 'needsDecision', 2)).toBeVisible();
      await expect(section(confirmation, 'ready', 1)).toBeVisible();

      // Exact official-name match is ready without review and unblocks both varieties.
      const exactRow = entryRow(confirmation, exactParent.name);
      await expect(exactRow.getByRole('combobox')).toHaveText(text.linkShort);
      await expect(exactRow).toContainText(/Felde?r? neu/);
      await expect(exactRow).toContainText(/eigene[r]? Wert(e)? (bleibt|bleiben)/);
      await expect(exactRow.getByRole('button', { name: text.selectValuesNamed.replace('{{name}}', exactParent.name), exact: true })).toBeVisible();
      await confirmation.getByRole('button', { name: /^2 Sorten: / }).click();
      await expect(confirmation.getByRole('combobox', { name: new RegExp(calabrese.crop.variety) })).toHaveText(text.linkShort);
      await expect(confirmation.getByRole('combobox', { name: new RegExp(marathon.crop.variety) })).toHaveText(text.linkShort);

      // Synonym and multiple-match rows stay in review with specific questions in row and comparison.
      const synonymRow = entryRow(confirmation, synonymParent.name);
      const synonymQuestion = question(text.reviewReason.synonym, synonymAlias);
      await expect(synonymRow).toContainText(synonymQuestion);
      const multiRow = entryRow(confirmation, multiParent.name);
      const multiQuestion = new RegExp(`Mehrere passende Kulturen im Projekt \\(.*${multiAlias}.*\\)\\. Welche ist gemeint\\?`);
      await expect(multiRow).toContainText(multiQuestion);

      // Verify reason texts fit cleanly at 375px with long synthetic names.
      await page.setViewportSize({ width: 375, height: 800 });
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath('batch-exact-name-375.png'), animations: 'disabled' });
      await page.setViewportSize({ width: 1024, height: 900 });

      const comparison = page.getByRole('dialog', { name: germanCrops.library.importDecision.title });
      await synonymRow.getByRole('button', { name: text.reviewNamed.replace('{{name}}', synonymParent.name), exact: true }).click();
      await expect(comparison).toContainText(synonymQuestion);
      await expectComparisonLoaded(comparison);
      await comparison.getByRole('button', { name: 'Abbrechen', exact: true }).click();

      await multiRow.getByRole('button', { name: text.reviewNamed.replace('{{name}}', multiParent.name), exact: true }).click();
      await expect(comparison).toContainText(multiQuestion);
      await expectComparisonLoaded(comparison);
      await comparison.getByRole('button', { name: 'Abbrechen', exact: true }).click();

      // Importing directly links localExact, keeps 65 & 21, fills empty notes, creates both varieties, and excludes unresolved rows.
      await importEntries(confirmation, 3).click();
      const result = page.getByRole('dialog', { name: text.results, exact: true });
      await expect(result.getByText(text.linkedCount.replace('{{count}}', '1'), { exact: true })).toBeVisible();
      await expect(result.getByText(text.importedCount.replace('{{count}}', '2'), { exact: true })).toBeVisible();
      await expect(result.getByText(text.excludedCount.replace('{{count}}', '2'), { exact: true })).toBeVisible();

      const rows = (await apiRequest<{ results: LocalCrop[] }>(page, 'GET', '/crops/?page_size=50')).results;
      const generalMatches = rows.filter(row => row.name === exactParent.name && !row.variety);
      expect(generalMatches).toHaveLength(1);
      expect(generalMatches[0]).toMatchObject({
        id: localExact.id,
        source_public_crop: exactParent.id,
        crop_species: exactParent.crop_species,
        growth_duration_days: 65,
        harvest_duration_days: 21,
        notes: 'Isolated synthetic selection fixture',
        library_pinned_fields: expect.arrayContaining(['growth_duration_pre_cultivation_days']),
      });
      expect(rows.find(row => row.id === localSynonym.id)?.source_public_crop).toBeNull();
    } finally {
      await source.close();
      await resetE2EScenario(request, scenario);
      await resetE2EScenario(request, `${scenario}-source`);
    }
  });
});

test.describe('selected library varieties', () => {
  for (const { width, surface } of [{ width: 375, surface: 'dialog' }, { width: 1440, surface: 'page' }] as const) {
    test(`selected varieties import atomically and complete existing links in the ${surface} at ${width}px`, async ({ page, request }, testInfo) => {
      test.setTimeout(120_000);
      const scenario = `selected-varieties-${surface}-${Date.now()}`;
      await loginWithDeterministicProject(page, request, `${scenario}-source`, { loginAsAdmin: true, libraryModerator: true });
      const parent = await prepareSelectedVarietyParent(page, scenario);
      const species = { id: parent.crop_species, name: parent.name };
      const published = [];
      for (const name of ['Nantaise 2', 'Nantaise 2-Milan', 'Rodelika']) {
        published.push(await publishVariety(page, species, `${name} ${scenario}`));
      }
      await apiRequest(page, 'POST', '/auth/logout/', {});
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, libraryModerator: true });
      try {
        await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
        await page.goto(surface === 'page' ? `/app/crop-library?cropId=${parent.id}` : '/app/crops?library=true');
        const browser = surface === 'dialog' ? page.getByRole('dialog', { name: germanCrops.library.dialogTitle }) : page;
        const search = browser.getByLabel(germanCrops.library.searchLabel, { exact: true });
        await search.fill(parent.name);
        if (surface === 'dialog') await browser.getByRole('option', { name: parent.name, exact: true }).click();
        await expect(browser.getByText('3 Sorten verfügbar · 3 noch nicht verknüpft')).toBeVisible();
        await expect(browser.getByRole('button', { name: 'Sorten importieren', exact: true })).toHaveCount(0);
        await browser.getByRole('button', { name: germanCrops.library.varietyImport.importParent, exact: true }).first().click();
        const selector = page.getByRole('dialog', { name: germanCrops.library.varietyImport.title });
        await expect(selector.getByRole('checkbox', { name: published[2].crop.variety, exact: true })).toBeChecked();
        await selector.getByRole('button', { name: 'Abbrechen', exact: true }).click();
        expect((await apiRequest<{ results: CropRow[] }>(page, 'GET', '/crops/?page_size=500')).results).toHaveLength(0);
        await browser.getByRole('button', { name: germanCrops.library.varietyImport.importParent, exact: true }).first().click();
        const selectAll = selector.getByRole('checkbox').first();
        await selectAll.uncheck();
        for (const child of published.slice(0, 2)) await selector.getByRole('checkbox', { name: child.crop.variety, exact: true }).check();
        for (const viewport of [{ width: 375, height: 800 }, { width: 768, height: 900 }, { width: 1024, height: 900 }, { width: 1440, height: 900 }, { width: 800, height: 375 }]) {
          await page.setViewportSize(viewport);
          await page.mouse.move(0, 0);
          await expect(page.getByRole('tooltip')).toHaveCount(0);
          await expect(selector.getByRole('button', { name: 'Kultur und 2 Sorten importieren', exact: true })).toBeInViewport();
          await expectNoHorizontalPageOverflow(page);
          await page.screenshot({ path: testInfo.outputPath(`variety-selector-${viewport.width}-${viewport.height}.png`), animations: 'disabled' });
        }
        await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
        // A rejected request saves nothing and preserves the scope for retry.
        let attempts = 0;
        await page.route(`**/api/public-crops/${parent.id}/import-selection/`, route => {
          if (attempts++ === 0) return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
          return route.continue();
        });
        await selector.getByRole('button', { name: 'Kultur und 2 Sorten importieren', exact: true }).click();
        await expect(selector.getByText(germanCrops.library.varietyImport.failed, { exact: true })).toBeVisible();
        expect((await apiRequest<{ results: CropRow[] }>(page, 'GET', '/crops/?page_size=500')).results).toHaveLength(0);
        await selector.getByRole('button', { name: 'Kultur und 2 Sorten importieren', exact: true }).click();
        await expect(selector).not.toBeVisible();
        await expect(search).toHaveValue(parent.name);
        await expect(browser.getByText('3 Sorten verfügbar · 1 noch nicht verknüpft')).toBeVisible();
        await expect(browser.getByTestId('public-crop-link-status')).toHaveText('Bereits verknüpft');
        await expect(browser.getByRole('button', { name: 'Sorten importieren', exact: true })).toHaveCount(1);
        interface LinkedCrop extends CropRow { source_public_crop: number | null; updated_at: string; notes: string; growth_duration_days: number | null }
        const first = (await apiRequest<{ results: LinkedCrop[] }>(page, 'GET', '/crops/?page_size=500')).results;
        expect(first).toHaveLength(3);
        const general = first.find(row => row.source_public_crop === parent.id)!;
        expect(first.filter(row => row.source_public_crop !== parent.id).map(row => row.source_public_crop).sort()).toEqual(published.slice(0, 2).map(row => row.publicCropId).sort());
        if (surface === 'dialog') {
          await apiRequest(page, 'PATCH', `/public-crops/${parent.id}/`, {
            base_version: parent.version, notes: 'New library note available to update separately',
          });
          const speciesCounts = (url: URL) => url.pathname.endsWith('/api/public-crops/')
            && url.searchParams.get('crop_species') === String(species.id);
          await page.route(speciesCounts, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
          await page.goto('/app/crops?library=true');
          await search.fill(parent.name);
          await browser.getByRole('option', { name: parent.name, exact: true }).click();
          await expect(browser.getByText(germanCrops.library.loadError, { exact: true })).toBeVisible();
          await browser.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
          await expect(browser.getByText('3 Sorten verfügbar · 1 noch nicht verknüpft')).toBeVisible();
          const update = browser.getByRole('button', { name: 'Im Projekt aktualisieren', exact: true });
          const importVarieties = browser.getByRole('button', { name: 'Sorten importieren', exact: true });
          await expect(update).toBeEnabled();
          await expect(importVarieties).toBeEnabled();
          expect((await update.boundingBox())!.y).toBeCloseTo((await importVarieties.boundingBox())!.y, 0);
        }
        // The last missing variety already exists privately and must keep its ID and plan.
        const local = await apiRequest<LinkedCrop>(page, 'POST', '/crops/', { name: parent.name, crop_species: species.id,
          variety: published[2].crop.variety, notes: 'Private selected variety note', growth_duration_days: 105 });
        const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
        const plan = await apiRequest<{ id: number; crop: number }>(page, 'POST', '/planting-plans/', {
          season: season.id, crop: local.id, planting_date: '2026-05-15', cultivation_type: 'direct_sowing', quantity: 8 });
        await browser.getByRole('button', { name: germanCrops.library.varietyImport.action, exact: true }).click();
        await expect(selector.getByText(germanCrops.library.varietyImport.parentLinked, { exact: true })).toBeVisible();
        await expect(selector.getByRole('checkbox', { name: new RegExp(published[0].crop.variety) })).toBeDisabled();
        await selector.getByRole('checkbox').first().uncheck();
        await selector.getByRole('checkbox', { name: published[2].crop.variety, exact: true }).check();
        await selector.getByRole('button', { name: '1 Sorte importieren', exact: true }).click();
        const comparison = page.getByRole('dialog', { name: germanCrops.library.importDecision.title });
        await expect(comparison).toBeVisible();
        await expectComparisonLoaded(comparison);
        await comparison.getByRole('button', { name: 'Abbrechen', exact: true }).click();
        expect((await apiRequest<LinkedCrop>(page, 'GET', `/crops/${local.id}/`)).source_public_crop).toBeNull();
        await browser.getByRole('button', { name: germanCrops.library.varietyImport.action, exact: true }).click();
        await selector.getByRole('checkbox').first().uncheck();
        await selector.getByRole('checkbox', { name: published[2].crop.variety, exact: true }).check();
        await selector.getByRole('button', { name: '1 Sorte importieren', exact: true }).click();
        await comparison.getByRole('button', { name: 'Alle nur lokal', exact: true }).click();
        await comparison.getByRole('button', { name: germanCrops.library.varietyImport.continue, exact: true }).click();
        await expect(comparison).not.toBeVisible();
        await expect(selector).not.toBeVisible();
        await expect(search).toHaveValue(parent.name);
        await expect(browser.getByText('3 Sorten verfügbar · 0 noch nicht verknüpft')).toBeVisible();
        await expect(browser.getByRole('button', { name: 'Sorten importieren', exact: true })).toHaveCount(0);
        await expect(browser.getByRole('button', { name: 'Bereits verknüpft', exact: true })).toHaveCount(0);
        const after = (await apiRequest<{ results: LinkedCrop[] }>(page, 'GET', '/crops/?page_size=500')).results;
        expect(after).toHaveLength(4);
        const kept = after.find(row => row.id === local.id)!;
        expect(kept.source_public_crop).toBe(published[2].publicCropId);
        expect(kept.notes).toBe(local.notes); expect(kept.growth_duration_days).toBe(105);
        expect(after.find(row => row.id === general.id)?.updated_at).toBe(general.updated_at);
        expect((await apiRequest<{ crop: number }>(page, 'GET', `/planting-plans/${plan.id}/`)).crop).toBe(local.id);
      } finally {
        await resetE2EScenario(request, scenario);
        await resetE2EScenario(request, `${scenario}-source`);
      }
    });
  }
});

test('the variety selector supports French labels, keyboard selection and cancellation on a phone', async ({ page, request }, testInfo) => {
  const scenario = `selected-varieties-fr-${Date.now()}`;
  await loginWithDeterministicProject(page, request, `${scenario}-source`, { loginAsAdmin: true, libraryModerator: true });
  const parent = await prepareSelectedVarietyParent(page, scenario);
  const child = await publishVariety(page, { id: parent.crop_species, name: parent.name }, `Synthetic phone variety ${scenario}`);
  await apiRequest(page, 'POST', '/auth/logout/', {});
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  try {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
    await page.evaluate(() => localStorage.setItem('ui.language', 'fr'));
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto(`/app/crop-library?cropId=${parent.id}`);
    await page.getByRole('button', { name: frenchCrops.library.varietyImport.importParent, exact: true }).first().click();
    const selector = page.getByRole('dialog', { name: frenchCrops.library.varietyImport.title });
    const all = selector.getByRole('checkbox').first();
    await all.uncheck();
    const checkbox = selector.getByRole('checkbox', { name: child.crop.variety, exact: true });
    await checkbox.focus(); await page.keyboard.press('Space');
    await expect(checkbox).toBeChecked();
    await expect(selector.getByRole('button', { name: 'Importer la culture et 1 variété', exact: true })).toBeVisible();
    for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }]) {
      await page.setViewportSize(viewport);
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`variety-selector-fr-${viewport.width}.png`), animations: 'disabled' });
    }
    await page.keyboard.press('Escape');
    await expect(selector).not.toBeVisible();
    expect((await apiRequest<{ results: CropRow[] }>(page, 'GET', '/crops/?page_size=500')).results).toHaveLength(0);
  } finally {
    await resetE2EScenario(request, scenario);
    await resetE2EScenario(request, `${scenario}-source`);
  }
});

test.describe('bounded variety selection', () => {
test('a variety selection over the import limit is explained before any preview request', async ({ page, request }, testInfo) => {
  const scenario = `selected-varieties-limit-${Date.now()}`;
  await loginWithDeterministicProject(page, request, `${scenario}-source`, { loginAsAdmin: true, libraryModerator: true });
  const parent = await prepareSelectedVarietyParent(page, scenario);
  await apiRequest(page, 'POST', '/auth/logout/', {});
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  try {
    const unlinked = { ...parent, project_import_status: undefined };
    const varieties = Array.from({ length: 501 }, (_, index) => ({ ...unlinked, id: 100000 + index, variety: `Bounded ${index + 1}` }));
    await page.route('**/api/public-crops/**', route => {
      if (route.request().method() === 'GET' && new URL(route.request().url()).pathname.endsWith('/public-crops/')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 502, next: null, previous: null, results: [unlinked, ...varieties] }) });
      }
      return route.continue();
    });
    let previews = 0;
    page.on('request', req => { if (req.url().includes('/import-preview/')) previews++; });
    for (const language of ['de', 'fr'] as const) {
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
      await page.evaluate(code => localStorage.setItem('ui.language', code), language);
      await page.setViewportSize({ width: 375, height: 800 });
      await page.goto(`/app/crop-library?cropId=${parent.id}`);
      const labels = language === 'de' ? germanCrops : frenchCrops;
      await page.getByRole('button', { name: labels.library.varietyImport.importParent, exact: true }).first().click();
      const dialog = page.getByRole('dialog', { name: labels.library.varietyImport.title });
      const confirm = dialog.getByRole('button', { name: labels.library.varietyImport.importWithVarieties_other.replace('{{count}}', '501'), exact: true });
      const limitText = dialog.getByText(labels.library.varietyImport.selectionLimit.replace('{{limit}}', '500'), { exact: true });
      await expect(limitText).toBeVisible();
      await confirm.click();
      await expect(dialog.getByRole('checkbox').first()).toBeFocused();
      await expect(limitText).toBeInViewport();
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`variety-selection-limit-${language}-375.png`), animations: 'disabled' });
      await dialog.getByRole('checkbox', { name: 'Bounded 501', exact: true }).uncheck();
      await expect(dialog.getByRole('button', { name: labels.library.varietyImport.importWithVarieties_other.replace('{{count}}', '500'), exact: true })).toBeEnabled();
      expect(previews).toBe(0);
      await page.keyboard.press('Escape');
    }
  } finally {
    await resetE2EScenario(request, scenario);
    await resetE2EScenario(request, `${scenario}-source`);
  }
});

});

test('a moderator edits the crop species from the library entry form without losing unsaved changes', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const failures = trackFailedApiCalls(page);
  await loginWithDeterministicProject(page, request, `library-species-dialog-${Date.now()}`, {
    loginAsAdmin: true, libraryModerator: true,
  });
  const entry = await prepareCarrotEntry(page);
  const code = 'DAUCA';

  for (const viewport of [{ width: 375, height: 800 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`/app/crop-library?cropId=${entry.id}`);
    await page.getByRole('button', { name: 'Bearbeiten', exact: true }).first().click();
    const editDialog = page.getByRole('dialog', { name: 'Öffentliche Kultur bearbeiten' });
    const identity = editDialog.getByTestId('public-crop-identity');
    await expect(identity).toContainText('EPPO');
    await page.screenshot({ path: testInfo.outputPath(`identity-${viewport.width}.png`) });

    const open = identity.getByRole('button', { name: 'Kulturart bearbeiten' });
    await open.click();
    const dialog = page.getByRole('dialog', { name: 'Kulturart bearbeiten' });
    const eppo = dialog.getByLabel(/EPPO-Code/);
    await expect(eppo).toBeVisible();
    await expect(dialog.getByText('Änderungen gelten für alle Einträge und Sorten dieser Kulturart.')).toBeVisible();
    await eppo.fill(viewport.width === 375 ? 'AB' : code);
    if (viewport.width === 375) {
      await dialog.getByRole('button', { name: 'Speichern' }).click();
      await expect(dialog.getByText(/5 oder 6 Buchstaben/)).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`species-dialog-invalid-${viewport.width}.png`) });
      await eppo.fill(code);
    }
    await expect(dialog.getByRole('link', { name: 'In der EPPO-Datenbank prüfen' })).toBeVisible();
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`species-dialog-${viewport.width}.png`) });
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await expect(dialog).toBeHidden();
    await expect(identity.getByRole('link', { name: new RegExp(code) })).toBeVisible();
    await expect(open).toBeFocused();
    await page.screenshot({ path: testInfo.outputPath(`identity-saved-${viewport.width}.png`) });
    await page.keyboard.press('Escape');
  }
  const species = await apiRequest<{ eppo_code: string; eppo_source_url: string }>(page, 'GET', `/crop-species/${entry.crop_species}/`);
  expect(species).toMatchObject({ eppo_code: code, eppo_source_url: `https://gd.eppo.int/taxon/${code}` });
  expect(failures).toEqual([]);
});
