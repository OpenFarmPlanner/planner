import { expect, test } from '@playwright/test';
import {
  apiRequest,
  expectNoHorizontalElementOverflow,
  expectNoHorizontalPageOverflow,
  loginWithDeterministicProject,
  setViewportPreset,
  VIEWPORTS,
  waitForPageStable,
} from './utils';

// The Kultur/Sorte detail badge row carries the single public-library action
// (CropLibraryActionButton). On the narrow viewports its long German labels
// plus the "Importiert" badge must wrap onto more rows rather than overflow the
// card horizontally.
test('the crop detail badge row wraps instead of overflowing at every viewport', async ({ page, request }, testInfo) => {
  // Simulating a newer library version needs the moderator-only direct editor (#2417).
  await loginWithDeterministicProject(page, request, `crop-badge-row-${testInfo.workerIndex}`, { loginAsAdmin: true, libraryModerator: true });
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const species = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/crop-species/');
  const speciesId = species.results[0]?.id;

  // Three states: the two widest buttons — state 1 (long "In Bibliothek
  // teilen") and state 3 (published then edited -> "Kulturbibliothek
  // aktualisieren") — plus the declined-update chip, the one state that is not
  // a button.
  const unlinked = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: `Badge unlinked ${Date.now()}`,
    growth_duration_days: 30,
    harvest_duration_days: 10,
  });
  const published = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: `Badge published ${Date.now()}`,
    variety: 'Testsorte',
    crop_species: speciesId,
    growth_duration_days: 40,
    harvest_duration_days: 14,
    notes: 'v1',
  });
  await apiRequest(page, 'POST', `/crops/${published.id}/publish-public/`, {
    accepted_public_library_terms: true,
    crop_species_id: speciesId,
    original_language_code: 'de',
  });
  await apiRequest(page, 'PATCH', `/crops/${published.id}/`, { notes: 'v2 local edit' });

  // State 2b: publish, move the public entry ahead, then decline that version.
  const declined = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: `Badge declined ${Date.now()}`,
    // The publish duplicate gate keys on species + normalized variety, so this
    // must not collide with the "Testsorte" published above.
    variety: `Ablehnsorte ${Date.now()}`,
    crop_species: speciesId,
    growth_duration_days: 40,
    harvest_duration_days: 14,
  });
  const declinedPublic = await apiRequest<{ public_crop: { id: number } }>(
    page,
    'POST',
    `/crops/${declined.id}/publish-public/`,
    { accepted_public_library_terms: true, crop_species_id: speciesId, original_language_code: 'de' },
  );
  await apiRequest(page, 'PATCH', `/public-crops/${declinedPublic.public_crop.id}/`, {
    growth_duration_days: 55,
  });
  await apiRequest(page, 'POST', `/crops/${declined.id}/public-update/reject/`);

  const cases: Array<{ id: number; control: RegExp; testId?: string }> = [
    { id: unlinked.id, control: /In Bibliothek teilen/ },
    { id: published.id, control: /Zur Bibliothek beitragen/ },
    { id: declined.id, control: /Update abgelehnt/, testId: 'crop-detail-library-status' },
  ];

  for (const viewport of VIEWPORTS) {
    await setViewportPreset(page, viewport);
    for (const { id, control, testId } of cases) {
      await page.goto(`/app/crops?cropId=${id}`);
      await waitForPageStable(page, /Kulturbibliothek/i);

      const badgeRow = page.getByTestId('crop-detail-badge-row');
      await expect(badgeRow).toBeVisible();
      const libraryControl = testId
        ? badgeRow.getByTestId(testId)
        : badgeRow.getByRole('button', { name: control });
      await expect(libraryControl).toBeVisible();
      await expect(libraryControl).toHaveText(control);

      const overflow = await badgeRow.evaluate((el) => ({
        row: el.scrollWidth - el.clientWidth,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      expect(overflow.row, `${viewport.key}/${id}: badge row overflows horizontally`).toBeLessThanOrEqual(1);
      expect(overflow.page, `${viewport.key}/${id}: the page scrolls horizontally`).toBeLessThanOrEqual(1);

      const childrenFit = await badgeRow.evaluate((el) => {
        const rowRect = el.getBoundingClientRect();
        return Array.from(el.children).every((child) => {
          const r = child.getBoundingClientRect();
          return r.left >= rowRect.left - 1 && r.right <= rowRect.right + 1;
        });
      });
      expect(childrenFit, `${viewport.key}/${id}: a badge-row item spills outside the row`).toBe(true);
    }
  }
});

// Declining a library update is a stored decision, not just a closed dialog:
// the "Aus Bibliothek übernehmen" button has to stay gone across reloads until the
// public entry moves to a version the user never decided on.
test('declining a library update retires the button until the public entry changes again', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `crop-badge-decline-${testInfo.workerIndex}`, { loginAsAdmin: true, libraryModerator: true });
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const species = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/crop-species/');
  const speciesId = species.results[0]?.id;
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: `Badge decline ${Date.now()}`,
    variety: `Sorte ${Date.now()}`,
    crop_species: speciesId,
    growth_duration_days: 40,
    harvest_duration_days: 14,
    notes: 'v1',
  });
  const published = await apiRequest<{ public_crop: { id: number } }>(
    page,
    'POST',
    `/crops/${crop.id}/publish-public/`,
    { accepted_public_library_terms: true, crop_species_id: speciesId, original_language_code: 'de' },
  );
  // Editing the public entry directly is what puts the library ahead of the
  // linked project copy.
  await apiRequest(page, 'PATCH', `/public-crops/${published.public_crop.id}/`, {
    growth_duration_days: 55,
  });

  const badgeRow = page.getByTestId('crop-detail-badge-row');
  const pullButton = badgeRow.getByRole('button', { name: 'Aus Bibliothek übernehmen' });
  const statusChip = badgeRow.getByTestId('crop-detail-library-status');

  await page.goto(`/app/crops?cropId=${crop.id}`);
  await waitForPageStable(page, /Kulturbibliothek/i);
  await expect(pullButton).toBeVisible();

  // "Abbrechen" decides nothing: the button survives it.
  await pullButton.click();
  const dialog = page.getByRole('dialog', { name: 'Aktualisierung aus der Bibliothek' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(pullButton).toBeVisible();

  await pullButton.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(dialog).toBeHidden();
  await expect(pullButton).toBeHidden();
  await expect(statusChip).toHaveText('Update abgelehnt');

  // The decision is persisted, not just local dialog state.
  await page.reload();
  await waitForPageStable(page, /Kulturbibliothek/i);
  await expect(pullButton).toBeHidden();
  await expect(statusChip).toHaveText('Update abgelehnt');

  // The declined diff stays reachable from the chip.
  await statusChip.click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('crop-public-update-rejected-hint')).toBeVisible();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();

  // A further public change is a version the user never decided on, so the
  // button comes back on its own.
  await apiRequest(page, 'PATCH', `/public-crops/${published.public_crop.id}/`, {
    growth_duration_days: 60,
  });
  await page.reload();
  await waitForPageStable(page, /Kulturbibliothek/i);
  await expect(pullButton).toBeVisible();
});

// The update dialog reviews each value like the sync dialog (#2676): the
// library value or "Nur lokal". Keeping a value only the library changed pins
// it, the rest is applied, and no pending update is left for that version.
test('the library update dialog keeps a chosen value local and fits every viewport', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `crop-update-dialog-${testInfo.workerIndex}`, { loginAsAdmin: true, libraryModerator: true });
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const species = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/crop-species/');
  const speciesId = species.results[0]?.id;
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: species.results[0]?.name,
    variety: `Dialogsorte ${Date.now()}`,
    crop_species: speciesId,
    growth_duration_days: 40,
    harvest_duration_days: 14,
    notes: 'v1',
  });
  const published = await apiRequest<{ public_crop: { id: number } }>(
    page,
    'POST',
    `/crops/${crop.id}/publish-public/`,
    { accepted_public_library_terms: true, crop_species_id: speciesId, original_language_code: 'de' },
  );
  const longNotes = 'Bibliothekstext '.repeat(60);
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { notes: `Eigene Notiz ${'lang '.repeat(60)}` });
  await apiRequest(page, 'PATCH', `/public-crops/${published.public_crop.id}/`, {
    growth_duration_days: 55,
    notes: longNotes,
  });

  const pullButton = page.getByTestId('crop-detail-badge-row').getByRole('button', { name: 'Aus Bibliothek übernehmen' });
  const dialog = page.getByRole('dialog', { name: 'Aktualisierung aus der Bibliothek' });
  const summary = dialog.getByTestId('public-crop-sync-summary');

  for (const viewport of VIEWPORTS) {
    await setViewportPreset(page, viewport);
    await page.goto(`/app/crops?cropId=${crop.id}`);
    await waitForPageStable(page, /Kulturbibliothek/i);
    await pullButton.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('public-crop-sync-heading-library')).toContainText('Bibliothek');
    await expect(dialog.getByTestId('public-crop-sync-heading-local')).toContainText('Nur lokal');
    await expect(dialog.getByTestId('public-crop-sync-heading-mine')).toHaveCount(0);
    await expect(summary).toContainText('2 Werte werden in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert.');
    await expect(dialog.getByRole('button', { name: 'Übernehmen' })).toBeVisible();
    await expectNoHorizontalElementOverflow(dialog.locator('.MuiDialogContent-root'));
    await expectNoHorizontalPageOverflow(page);
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeHidden();
  }

  await setViewportPreset(page, VIEWPORTS[0]);
  await page.goto(`/app/crops?cropId=${crop.id}`);
  await waitForPageStable(page, /Kulturbibliothek/i);
  await pullButton.click();
  await dialog.getByTestId('public-crop-sync-row-growth_duration_pre_cultivation_days').locator('[data-choice="local"]').click();
  await expect(summary).toContainText('1 Wert wird in deine Kultur übernommen, davon ersetzt 1 deinen eigenen Wert. 1 Wert bleibt nur lokal.');
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(dialog).toBeHidden();

  const updated = await apiRequest<{
    growth_duration_days: number;
    notes: string;
    library_pinned_fields: string[];
    public_update_available: boolean;
  }>(page, 'GET', `/crops/${crop.id}/`);
  expect(updated.growth_duration_days).toBe(40);
  expect(updated.notes).toContain('Bibliothekstext');
  expect(updated.library_pinned_fields).toEqual(['growth_duration_pre_cultivation_days']);
  expect(updated.public_update_available).toBe(false);
  await expect(pullButton).toBeHidden();
});

// The project's crop species review (#2762): after the crop library moves a
// linked entry to another crop species, the crop offers "Kulturart prüfen",
// the review applies the suggestion as one step and the snackbar undoes it.
const REVIEW_VIEWPORTS = [
  { key: 'phone', width: 375, height: 800 },
  { key: 'phone-landscape', width: 800, height: 375 },
  { key: 'desktop', width: 1440, height: 900 },
] as const;

test('a crop moved by the library is reviewed, applied and undone', async ({ page, request }, testInfo) => {
  // Moving a library entry to another crop species needs a library moderator.
  await loginWithDeterministicProject(
    page, request, `crop-species-review-${testInfo.workerIndex}`, { loginAsAdmin: true, libraryModerator: true },
  );
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const species = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/crop-species/');
  const [from, to] = species.results;
  const variety = `Prüfsorte ${Date.now()}`;
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: from.name,
    variety,
    crop_species: from.id,
    growth_duration_days: 40,
    harvest_duration_days: 14,
  });
  const published = await apiRequest<{ public_crop: { id: number } }>(
    page,
    'POST',
    `/crops/${crop.id}/publish-public/`,
    { accepted_public_library_terms: true, crop_species_id: from.id, original_language_code: 'de' },
  );
  await apiRequest(page, 'POST', `/public-crops/${published.public_crop.id}/relink-species/`, {
    crop_species: to.id,
    note: 'E2E crop species review',
  });

  await page.goto(`/app/crops?cropId=${crop.id}`);
  await waitForPageStable(page, /Kulturbibliothek/i);
  await page.getByTestId('crop-detail-badge-row').getByRole('button', { name: 'Kulturart prüfen' }).click();

  const dialog = page.getByRole('dialog', { name: 'Kulturart-Änderungen prüfen' });
  const row = dialog.getByTestId(`species-review-row-${crop.id}`);
  await expect(row).toBeVisible();
  await expect(page).not.toHaveURL(/speciesReview=/);
  await dialog.getByRole('button', { name: 'Alle Vorschläge übernehmen' }).click();
  await expect(row.getByRole('checkbox', { name: /Umbenennen in/ })).toBeChecked();

  for (const viewport of REVIEW_VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(row).toBeVisible();
    await expectNoHorizontalPageOverflow(page);
    await expectNoHorizontalElementOverflow(row);
    await expect(dialog.getByRole('button', { name: 'Anwenden' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`crop-species-review-${viewport.key}.png`) });
  }

  await dialog.getByRole('button', { name: 'Anwenden' }).click();
  await expect(dialog).toBeHidden();
  const undo = page.getByTestId('crop-species-review-undo');
  await expect(undo).toContainText('1 Kultur geprüft');
  await expect(page.getByTestId('crop-detail-badge-row').getByRole('button', { name: 'Kulturart prüfen' }))
    .toBeHidden();

  await undo.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.getByText('Kulturart-Prüfung rückgängig gemacht')).toBeVisible();
  await expect(page.getByTestId('crop-detail-badge-row').getByRole('button', { name: 'Kulturart prüfen' }))
    .toBeVisible();
});
