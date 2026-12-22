import { expect, test } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

type SavedCrop = { id: number; name: string };
type Relation = { id: number; crop: number; companion_crop: number; kind: string; note: string };

for (const width of [375, 1440]) {
  test(`shared companion editor creates, moves and removes reciprocal pairs at ${width}px`, async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, `companion-editor-${width}`, { loginAsAdmin: true });
    const owner = await apiRequest<SavedCrop>(page, 'POST', '/crops/', { name: 'Editor owner' });
    const neighbor = await apiRequest<SavedCrop>(page, 'POST', '/crops/', { name: 'Editor neighbor' });
    const variety = await apiRequest<SavedCrop>(page, 'POST', '/crops/', { name: owner.name, variety: 'Shared variety' });
    await page.goto(`/app/crops?cropId=${variety.id}`);
    await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
    const section = page.getByTestId('crop-companions-section');
    await section.getByRole('button', { name: 'Nachbarn hinzufügen', exact: true }).click();
    let dialog = page.getByRole('dialog', { name: 'Mischkultur bearbeiten', exact: true });
    await expect(dialog).toContainText('Gilt für alle Sorten von Editor owner.');
    await dialog.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }).click();
    await dialog.getByRole('combobox', { name: 'Nachbar', exact: true }).fill(neighbor.name);
    await page.getByRole('option', { name: neighbor.name, exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Notiz', exact: true }).fill('Shared source');
    await page.screenshot({ path: testInfo.outputPath(`companion-create-${width}.png`), animations: 'disabled' });
    if (width === 375) {
      await page.route('**/api/crop-companions/replace/', route => route.fulfill({ status: 500, json: { detail: 'Simulated write failure' } }));
      await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
      await expect(dialog.getByRole('alert')).toHaveText('Die Nachbarn konnten nicht gespeichert werden. Deine Änderungen bleiben erhalten.');
      await expect(dialog.getByRole('textbox', { name: 'Notiz', exact: true })).toHaveValue('Shared source');
      await page.screenshot({ path: testInfo.outputPath(`companion-save-retry-${width}.png`), animations: 'disabled' });
      await page.unroute('**/api/crop-companions/replace/');
    }
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    let relations = await apiRequest<Relation[]>(page, 'GET', '/crop-companions/');
    expect(relations).toHaveLength(1);
    expect([relations[0].crop, relations[0].companion_crop].sort()).toEqual([owner.id, neighbor.id].sort());
    expect(relations[0].kind).toBe('good');
    await section.getByRole('button', { name: neighbor.name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`cropId=${neighbor.id}(?:&|$)`));
    await expect(section.getByRole('button', { name: owner.name, exact: true })).toBeVisible();

    await section.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Mischkultur bearbeiten', exact: true });
    await expect(dialog.getByTestId('companion-compact-row')).toContainText(owner.name);
    await expect(dialog.getByRole('combobox', { name: 'Nachbar', exact: true })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`companion-compact-${width}.png`), animations: 'disabled' });
    await dialog.getByRole('button', { name: `${owner.name} bearbeiten`, exact: true }).click();
    await dialog.getByRole('button', { name: 'Zu den schlechten Nachbarn verschieben' }).click();
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    relations = await apiRequest<Relation[]>(page, 'GET', '/crop-companions/');
    expect(relations).toHaveLength(1);
    expect(relations[0].kind).toBe('bad');
    expect(relations[0].note).toBe('Shared source');
    await expect(section.getByTestId('companion-kind-bad')).toContainText(owner.name);

    await section.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    dialog = page.getByRole('dialog', { name: 'Mischkultur bearbeiten', exact: true });
    await dialog.getByRole('button', { name: 'Nachbar entfernen' }).click();
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await apiRequest<Relation[]>(page, 'GET', '/crop-companions/')).toEqual([]);
    await page.goto(`/app/crops?cropId=${variety.id}`);
    await expect(section.getByRole('button', { name: 'Nachbarn hinzufügen', exact: true })).toBeVisible();
    await expect(section.getByText(neighbor.name, { exact: true })).toHaveCount(0);
  });
}

for (const width of [375, 1440]) {
  test(`neighbour field keeps typed text and lists what a species group covers at ${width}px`, async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, `companion-group-${width}`, { loginAsAdmin: true, libraryModerator: true });
    // Species are global, so each run flags a binomial of its own.
    const run = Date.now().toString(36).replace(/\d/g, digit => 'abcdefghij'[Number(digit)]);
    const groupName = `Testtomate ${run}`;
    const groupLabel = `${groupName} (alle Kulturarten)`;
    const addSpecies = async (name: string, scientificName: string) => {
      const species = await apiRequest<{ id: number }>(page, 'POST', '/crop-species/', {
        name, scientific_name: scientificName,
        translations: ['de', 'en', 'fr', 'es'].map(language_code => ({ language_code, common_name: name })),
      });
      await apiRequest(page, 'POST', `/crop-species/${species.id}/approve/`, {});
      return species;
    };
    const group = await addSpecies(groupName, `Testgenus ${run}`);
    for (const member of ['Soßentomate', 'Fleischtomate', 'Salattomate', 'Kirschtomate']) {
      await addSpecies(`${member} ${run}`, `Testgenus ${run} var. ${member === 'Soßentomate' ? 'sugo' : member.toLowerCase()}`);
    }
    await apiRequest(page, 'PATCH', `/crop-species/${group.id}/`, { is_species_group: true });
    const owner = await apiRequest<SavedCrop>(page, 'POST', '/crops/', { name: 'Group owner' });
    const ownCrop = await apiRequest<SavedCrop>(page, 'POST', '/crops/', { name: groupName });

    await page.goto(`/app/crops?cropId=${owner.id}`);
    await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
    const section = page.getByTestId('crop-companions-section');
    await section.getByRole('button', { name: 'Nachbarn hinzufügen', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Mischkultur bearbeiten', exact: true });
    await dialog.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }).click();
    const field = dialog.getByRole('combobox', { name: 'Nachbar', exact: true });
    const covers = dialog.getByText(`Umfasst: Fleischtomate ${run}, Kirschtomate ${run}, Salattomate ${run}, Soßentomate ${run}`);

    await field.pressSequentially(groupName);
    await expect(field).toHaveValue(groupName);
    for (let length = groupName.length - 1; length >= 0; length -= 1) {
      await field.press('Backspace');
      await expect(field).toHaveValue(groupName.slice(0, length));
    }
    await field.pressSequentially(`${groupName} gelb`);
    await expect(field).toHaveValue(`${groupName} gelb`);
    await field.fill('');
    await field.pressSequentially(groupName);
    await field.press('Tab');
    await expect(field).toHaveValue(groupLabel);
    await expect(covers).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`companion-group-${width}.png`), animations: 'disabled' });

    // The buttons below the field stay under the pointer although leaving it adds a line.
    const typeAgain = async () => {
      await field.fill('');
      await field.pressSequentially(groupName);
      await page.keyboard.press('Escape');
    };
    const editGroupRow = dialog.getByRole('button', { name: `${groupLabel} bearbeiten`, exact: true });
    await typeAgain();
    await dialog.getByRole('button', { name: 'Schließen', exact: true }).click();
    await expect(editGroupRow).toBeVisible();
    await expect(field).toHaveCount(0);
    await editGroupRow.click();
    await typeAgain();
    await dialog.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }).click();
    await expect(editGroupRow).toBeVisible();
    await expect(field).toHaveValue('');
    await dialog.getByTestId('crop-companion-form-row').getByRole('button', { name: 'Nachbar entfernen' }).click();
    await editGroupRow.click();

    // The row's own buttons move too: from md up the centred dialog re-centres.
    const formRow = dialog.getByTestId('crop-companion-form-row');
    await typeAgain();
    await formRow.getByRole('button', { name: 'Zu den schlechten Nachbarn verschieben' }).click();
    await expect(dialog.getByTestId('companion-form-group-bad').getByRole('combobox', { name: 'Nachbar', exact: true }))
      .toHaveValue(groupLabel);
    await typeAgain();
    await formRow.getByRole('button', { name: 'Nachbar entfernen' }).click();
    await expect(formRow).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }).click();

    // Enter resolves the typed name and leaves the editor open.
    await typeAgain();
    await field.press('Enter');
    await expect(field).toHaveValue(groupLabel);
    await expect(dialog).toBeVisible();
    expect(await apiRequest<unknown[]>(page, 'GET', '/crop-companions/')).toEqual([]);

    // Saving directly from the field stores the group, not the text.
    await field.fill('');
    await field.pressSequentially(groupName);
    await page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    type GroupRelation = { companion_species: number | null; companion_crop: number | null; companion_text: string };
    let relations = await apiRequest<GroupRelation[]>(page, 'GET', '/crop-companions/');
    expect(relations).toEqual([expect.objectContaining({ companion_species: group.id, companion_text: '' })]);

    // A crop of the same name picked from the list stays the crop.
    await section.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await dialog.getByRole('button', { name: `${groupLabel} bearbeiten`, exact: true }).click();
    await field.fill(groupName);
    await page.getByRole('option', { name: groupName, exact: true }).click();
    await field.press('Tab');
    await expect(field).toHaveValue(groupName);
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    relations = await apiRequest<GroupRelation[]>(page, 'GET', '/crop-companions/');
    expect(relations).toHaveLength(1);
    expect([relations[0].companion_species, relations[0].companion_text]).toEqual([null, '']);
    await section.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await dialog.getByRole('button', { name: `${groupName} bearbeiten`, exact: true }).click();
    await field.focus();
    await field.press('Tab');
    await expect(field).toHaveValue(groupName);
    await expect(covers).toBeHidden();
    expect(ownCrop.id).toBeTruthy();
  });
}
