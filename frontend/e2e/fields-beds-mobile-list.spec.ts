import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

type LocationResponse = { id: number; name: string };
type FieldResponse = { id: number; name: string };
type BedResponse = { id: number; name: string };

interface SeededHierarchy {
  location: LocationResponse;
  field: FieldResponse;
  bed: BedResponse;
}

/**
 * Seeds two locations next to the project's own first one, plus a
 * Parzelle/Beet pair with known dimensions under the first seeded one.
 */
async function seedHierarchy(page: Page, prefix: string): Promise<SeededHierarchy> {
  const location = await apiRequest<LocationResponse>(page, 'POST', '/locations/', { name: `${prefix} Standort` });
  await apiRequest<LocationResponse>(page, 'POST', '/locations/', { name: `${prefix} Standort Zwei` });
  const field = await apiRequest<FieldResponse>(page, 'POST', '/fields/', {
    name: `${prefix} Parzelle`,
    location: location.id,
    length_m: 10,
    width_m: 5,
  });
  const bed = await apiRequest<BedResponse>(page, 'POST', '/beds/', {
    name: `${prefix} Beet`,
    field: field.id,
    length_m: 2,
    width_m: 3,
  });
  return { location, field, bed };
}

test.describe('fields-beds mobile list', () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 800 },
  });

  test('collapsed render shows no children and no sheet', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-collapsed', { loginAsAdmin: true });
    const { location, field } = await seedHierarchy(page, 'Mobile List Collapsed');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await expect(locationRow).toBeVisible();
    await expect(page.locator(`[data-hierarchy-mobile-row-id="field-${field.id}"]`)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('expanding a chevron reveals children without opening a sheet', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-expand', { loginAsAdmin: true });
    const { location, field } = await seedHierarchy(page, 'Mobile List Expand');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await locationRow.getByRole('button', { name: /^Aufklappen:/ }).click();

    await expect(page.locator(`[data-hierarchy-mobile-row-id="field-${field.id}"]`)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('tapping a Standort row opens the sheet with the right breadcrumb and title', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-location-sheet', { loginAsAdmin: true });
    const { location } = await seedHierarchy(page, 'Mobile List Location Sheet');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await locationRow.getByRole('button', { name: new RegExp(`^${location.name}`) }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Oberste Ebene')).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Standort bearbeiten' })).toBeVisible();

    // Locations have optional outer dimensions (#1190): positive values only.
    const length = dialog.getByLabel('Länge (m)', { exact: true });
    const width = dialog.getByLabel('Breite (m)', { exact: true });
    await length.fill('0');
    await width.fill('12');
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog.getByText('Länge und Breite des Standorts müssen größer als 0 sein.')).toBeVisible();
    await length.fill('30,5');
    await expect(dialog.getByText(/366/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('location-sheet-dimensions.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    const saved = await apiRequest<{ length_m: number; width_m: number; area_sqm: number }>(page, 'GET', `/locations/${location.id}/`);
    expect([saved.length_m, saved.width_m, saved.area_sqm]).toEqual([30.5, 12, 366]);
  });

  test('tapping a Parzelle row opens the sheet with the right breadcrumb and title', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-field-sheet', { loginAsAdmin: true });
    const { location, field } = await seedHierarchy(page, 'Mobile List Field Sheet');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await locationRow.getByRole('button', { name: /^Aufklappen:/ }).click();

    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${field.id}"]`);
    await fieldRow.getByRole('button', { name: new RegExp(`^${field.name}`) }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(location.name)).toBeVisible();
    await expect(dialog.getByRole('heading', { name: 'Parzelle bearbeiten' })).toBeVisible();
  });

  test('discarding an edit asks for confirmation and leaves the row unchanged', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-discard', { loginAsAdmin: true });
    const { location, field } = await seedHierarchy(page, 'Mobile List Discard');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await locationRow.getByRole('button', { name: /^Aufklappen:/ }).click();
    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${field.id}"]`);
    await fieldRow.getByRole('button', { name: new RegExp(`^${field.name}`) }).click();

    const dialog = page.getByRole('dialog');
    const nameInput = dialog.getByLabel('Name', { exact: true });
    await nameInput.fill(`${field.name} geändert`);

    await dialog.getByRole('button', { name: 'Abbrechen' }).click();

    const discardDialog = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole('button', { name: 'Weiter bearbeiten' }).click();

    await expect(dialog).toBeVisible();
    await expect(nameInput).toHaveValue(`${field.name} geändert`);

    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await page.getByRole('dialog', { name: 'Änderungen verwerfen?' }).getByRole('button', { name: 'Verwerfen' }).click();

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(fieldRow.getByText(field.name, { exact: false })).toBeVisible();
  });

  test('editing dimensions updates the live area readout and the saved row', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-save-dimensions', { loginAsAdmin: true });
    const { location, field } = await seedHierarchy(page, 'Mobile List Save Dimensions');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await locationRow.getByRole('button', { name: /^Aufklappen:/ }).click();
    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${field.id}"]`);
    await fieldRow.getByRole('button', { name: new RegExp(`^${field.name}`) }).click();

    const dialog = page.getByRole('dialog');
    const lengthInput = dialog.getByLabel('Länge (m)', { exact: true });
    const widthInput = dialog.getByLabel('Breite (m)', { exact: true });
    await lengthInput.fill('4');
    await widthInput.fill('3');

    await expect(dialog.getByText(/Fläche \(berechnet\).*12/)).toBeVisible();

    const saveResponse = page.waitForResponse((response) => (
      response.url().includes(`/api/fields/${field.id}/`)
      && response.request().method() === 'PUT'
      && response.status() === 200
    ));
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await saveResponse;

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(fieldRow.getByText(/4.*×.*3.*12/)).toBeVisible();
  });

  test('duplicating a bed from its row sheet copies the dimensions under the next free name', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-duplicate-bed', { loginAsAdmin: true });
    const { location, field, bed } = await seedHierarchy(page, 'Mobile List Duplicate Bed');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await locationRow.getByRole('button', { name: /^Aufklappen:/ }).click();
    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${field.id}"]`);
    await fieldRow.getByRole('button', { name: /^Aufklappen:/ }).click();

    const bedRow = page.locator(`[data-hierarchy-mobile-row-id="${bed.id}"]`);
    await expect(bedRow).toBeVisible();
    await bedRow.getByRole('button', { name: new RegExp(`^${bed.name}`) }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Beet bearbeiten' })).toBeVisible();

    const createResponsePromise = page.waitForResponse((response) => (
      response.url().includes('/api/beds/') && response.request().method() === 'POST' && response.status() === 201
    ));
    await dialog.getByRole('button', { name: 'Weitere Aktionen' }).click();
    await page.getByRole('menuitem', { name: /^Beet duplizieren/ }).click();
    const createdBed = await createResponsePromise;
    const created = await createdBed.json() as { id: number };

    // The sheet closes so the created bed is visible in the list.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(`Beet „${bed.name} 2“ angelegt`)).toBeVisible();
    // Bed rows carry their bare numeric id, unlike location-/field-prefixed rows.
    const duplicateRow = page.locator(`[data-hierarchy-mobile-row-id="${created.id}"]`);
    await expect(duplicateRow).toBeVisible();
    await expect(duplicateRow.getByText(`${bed.name} 2`)).toBeVisible();

    // The copy carries the source dimensions and derived area.
    await duplicateRow.getByRole('button', { name: new RegExp(`^${bed.name} 2`) }).click();
    const editDialog = page.getByRole('dialog');
    await expect(editDialog.getByLabel('Länge (m)', { exact: true })).toHaveValue('2');
    await expect(editDialog.getByLabel('Breite (m)', { exact: true })).toHaveValue('3');
    await page.screenshot({ path: test.info().outputPath('duplicate-bed-dimensions.png'), animations: 'disabled' });
  });

  test('an unsaved desktop bed draft cannot be duplicated after resizing to mobile', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-duplicate-draft', { loginAsAdmin: true });
    const { field } = await seedHierarchy(page, 'Mobile List Duplicate Draft');
    await page.goto('/app/fields-beds');

    await page.locator(`[role="row"][data-id="field-${field.id}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Beet hinzufügen/ }).click();

    const draftRow = page.locator('[role="row"][data-id^="-"]');
    await expect(draftRow).toBeVisible();
    const draftId = await draftRow.getAttribute('data-id');

    await page.setViewportSize({ width: 375, height: 800 });
    await page.locator(`[data-hierarchy-mobile-row-id="${draftId}"]`).getByRole('button').first().click();

    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Weitere Aktionen' }).click();
    await expect(page.getByRole('menuitem', { name: /^Beet duplizieren/ })).toHaveCount(0);
  });

  test('duplicating a bed with unsaved sheet edits asks before discarding them', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-list-duplicate-dirty', { loginAsAdmin: true });
    const { location, field, bed } = await seedHierarchy(page, 'Mobile List Duplicate Dirty');
    await page.goto('/app/fields-beds');

    const locationRow = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    await locationRow.getByRole('button', { name: /^Aufklappen:/ }).click();
    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${field.id}"]`);
    await fieldRow.getByRole('button', { name: /^Aufklappen:/ }).click();
    await page.locator(`[data-hierarchy-mobile-row-id="${bed.id}"]`).getByRole('button', { name: new RegExp(`^${bed.name}`) }).click();

    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Länge (m)', { exact: true }).fill('4');

    const openDuplicate = async (): Promise<void> => {
      await dialog.getByRole('button', { name: 'Weitere Aktionen' }).click();
      await page.getByRole('menuitem', { name: /^Beet duplizieren/ }).click();
    };

    // Keeping the edits cancels the duplicate and leaves the sheet open.
    await openDuplicate();
    const discardDialog = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
    await expect(discardDialog).toBeVisible();
    await discardDialog.getByRole('button', { name: 'Weiter bearbeiten' }).click();
    await expect(page.getByRole('dialog', { name: 'Änderungen verwerfen?' })).toHaveCount(0);
    await expect(dialog.getByLabel('Länge (m)', { exact: true })).toHaveValue('4');
    await expect(page.locator(`[data-hierarchy-mobile-row-id="${bed.id}"]`)).toHaveCount(1);
    await expect(page.locator('[data-hierarchy-mobile-row-id]').filter({ hasText: `${bed.name} 2` })).toHaveCount(0);

    // Discarding closes the sheet and duplicates the saved bed (2 × 3, not 4 × 3).
    const createResponsePromise = page.waitForResponse((response) => (
      response.url().includes('/api/beds/') && response.request().method() === 'POST' && response.status() === 201
    ));
    await openDuplicate();
    await page.getByRole('dialog', { name: 'Änderungen verwerfen?' }).getByRole('button', { name: 'Verwerfen' }).click();
    const created = await (await createResponsePromise).json() as { id: number; length_m: number; width_m: number };
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(`Beet „${bed.name} 2“ angelegt`)).toBeVisible();
    expect(created.length_m).toBe(2);
    expect(created.width_m).toBe(3);
  });

  test('new empty project shows phone setup hints and reveals the first parcel and bed after saving (#3314)', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-mobile-first-setup', { loginAsAdmin: true });
    await page.goto('/app/fields-beds');

    await expect(page.getByText('Tippe auf den gewünschten Standort und wähle im Dreipunktmenü „Parzelle hinzufügen“.')).toBeVisible();

    const locationRow = page.locator('[data-hierarchy-mobile-row-type="location"]').first();
    await expect(locationRow).toBeVisible();
    await locationRow.locator('button').last().click();

    const locationSheet = page.getByRole('dialog');
    await expect(locationSheet.getByRole('heading', { name: 'Standort bearbeiten' })).toBeVisible();
    await locationSheet.getByRole('button', { name: 'Weitere Aktionen' }).click();
    await page.getByRole('menuitem', { name: /^Parzelle hinzufügen/ }).click();

    const createFieldSheet = page.getByRole('dialog');
    await expect(createFieldSheet.getByRole('heading', { name: 'Parzelle hinzufügen' })).toBeVisible();
    await createFieldSheet.getByLabel('Name', { exact: true }).fill('Erste Parzelle');
    const createFieldResponse = page.waitForResponse((response) => (
      response.url().includes('/api/fields/') && response.request().method() === 'POST' && response.status() === 201
    ));
    await createFieldSheet.getByRole('button', { name: 'Speichern', exact: true }).click();
    const createdField = await (await createFieldResponse).json() as { id: number };

    await expect(page.getByRole('dialog')).toHaveCount(0);
    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${createdField.id}"]`);
    await expect(fieldRow).toBeVisible();
    await expect(page.getByText('Tippe auf die jeweilige Parzelle und wähle im Dreipunktmenü „Beet hinzufügen“.')).toBeVisible();

    await fieldRow.getByRole('button', { name: /^Erste Parzelle/ }).click();
    const fieldSheet = page.getByRole('dialog');
    await expect(fieldSheet.getByRole('heading', { name: 'Parzelle bearbeiten' })).toBeVisible();
    await fieldSheet.getByRole('button', { name: 'Weitere Aktionen' }).click();
    await page.getByRole('menuitem', { name: /^Beet hinzufügen/ }).click();

    const createBedSheet = page.getByRole('dialog');
    await expect(createBedSheet.getByRole('heading', { name: 'Beet hinzufügen' })).toBeVisible();
    await createBedSheet.getByLabel('Name', { exact: true }).fill('Erstes Beet');
    const createBedResponse = page.waitForResponse((response) => (
      response.url().includes('/api/beds/') && response.request().method() === 'POST' && response.status() === 201
    ));
    await createBedSheet.getByRole('button', { name: 'Speichern', exact: true }).click();
    const createdBed = await (await createBedResponse).json() as { id: number };

    await expect(page.getByRole('dialog')).toHaveCount(0);
    const bedRow = page.locator(`[data-hierarchy-mobile-row-id="${createdBed.id}"]`);
    await expect(bedRow).toBeVisible();
    await expect(page.getByText('Es sind noch keine Beete vorhanden.')).toHaveCount(0);
  });
});
