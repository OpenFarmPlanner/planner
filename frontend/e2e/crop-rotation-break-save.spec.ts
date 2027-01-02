import { expect, test, type Locator, type Page } from '@playwright/test';
import nl from '../src/i18n/locales/nl/crops.json' with { type: 'json' };
import { SUPPORTED_LANGUAGES } from '../src/i18n/languages';
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

type CropRow = { id: number; rotation_break_years: number | null; effective_rotation_break_years: number | null };

async function openRotationSection(dialog: Locator) {
  await dialog.getByRole('button', { name: 'Fruchtfolge-Eigenschaften', exact: true }).click();
}

async function openCropEditor(page: Page, id: number, variety: boolean) {
  await page.goto(`/app/crops?cropId=${id}&action=edit`);
  const dialog = page.getByRole('dialog', { name: variety ? 'Sorte bearbeiten' : 'Kultur bearbeiten' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('seed requirements save and reopen without overriding explicit, inherited or default crop rotation', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const scenario = `crop-rotation-break-save-${testInfo.workerIndex}`;
  await loginWithDeterministicProject(page, request, scenario, {
    loginAsAdmin: true, libraryModerator: true, languageCode: 'de',
  });
  const name = `Synthetic rotation ${testInfo.project.name} ${Date.now()}`;
  let speciesId: number | undefined;
  try {
    const species = await apiRequest<{ id: number }>(page, 'POST', '/crop-species/', { name });
    speciesId = species.id;
    await apiRequest(page, 'POST', `/crop-species/${speciesId}/approve/`, {
      translations: SUPPORTED_LANGUAGES.map(({ code }) => ({ language_code: code, common_name: name })),
    });
    const cultivation_types = ['pre_cultivation'];
    const general = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name, crop_species: speciesId, rotation_break_years: 4, cultivation_types,
    });
    const linked = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name, crop_species: speciesId, variety: 'Synthetic variety', cultivation_types,
    });
    const family = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: 'Synthetic family default', crop_family: 'Brassicaceae', cultivation_types,
    });
    const unset = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: 'Synthetic unset', cultivation_types,
    });

    for (const [crop, stored, effective, variety] of [
      [linked, null, 4, true],
      [general, 4, 4, false],
      [family, null, 4, false],
      [unset, null, null, false],
    ] as const) {
      const dialog = await openCropEditor(page, crop.id, variety);
      // Only a crop without any rotation value has its section closed (#3327).
      if (crop === unset) await openRotationSection(dialog);
      const rotation = dialog.getByRole('textbox', { name: 'Anbaupause (Jahre)' });
      await expect(rotation).toHaveValue(variety || stored !== null ? '4' : '');
      if (variety) await expect(rotation).toBeDisabled();
      if (crop === family) await expect(rotation).toHaveAttribute('placeholder', '4');
      const save = dialog.getByRole('button', { name: 'Speichern', exact: true });

      if (crop === general) {
        const blockedWrites: string[] = [];
        const recordBlockedWrite = (req: { url: () => string; method: () => string }) => {
          if (new URL(req.url()).pathname === `/api/crops/${crop.id}/` && req.method() === 'PUT') {
            blockedWrites.push(req.method());
          }
        };
        page.on('request', recordBlockedWrite);
        try {
          await rotation.fill('4,5');
          await expect(rotation).toHaveValue('4,5');
          await expect(rotation).toHaveAccessibleDescription(/Gib eine ganze Zahl/);
          await expect(save).toBeEnabled();
          await save.click();
          await expect(rotation).toHaveAttribute('aria-invalid', 'true');
          await expect(rotation).toBeFocused();
          await rotation.fill('4');
          await expect(rotation).not.toHaveAttribute('aria-invalid', 'true');

          const yieldUnit = dialog.getByRole('combobox', { name: 'Ertragseinheit' });
          const expectedYield = dialog.getByRole('textbox', { name: /Erwarteter Ertrag/ });
          await expectedYield.fill('1,2345');
          await expect(expectedYield).toHaveValue('1,2345');
          await expect(expectedYield).toHaveAttribute('aria-invalid', 'true');
          await expect(expectedYield).toHaveAccessibleDescription(/Gib höchstens 3 Nachkommastellen ein\./);
          await expect(save).toBeEnabled();
          await save.click();
          // Both fields are invalid on submit; visual order focuses yield unit first while expected yield keeps its error.
          await expect(yieldUnit).toHaveAttribute('aria-invalid', 'true');
          await expect(yieldUnit).toHaveAccessibleDescription(/Ertragseinheit ist bei angegebenem Ertrag erforderlich/);
          await expect(yieldUnit).toBeFocused();
          await expect(expectedYield).toHaveAttribute('aria-invalid', 'true');

          await yieldUnit.click();
          await page.getByRole('option', { name: 'Pro m²' }).click();
          await expect(yieldUnit).not.toHaveAttribute('aria-invalid', 'true');
          await save.click();
          await expect(expectedYield).toHaveAttribute('aria-invalid', 'true');
          await expect(expectedYield).toBeFocused();

          await expectedYield.fill('123456789');
          await expect(expectedYield).toHaveValue('123456789');
          await expect(expectedYield).toHaveAttribute('aria-invalid', 'true');
          await expect(expectedYield).toHaveAccessibleDescription(/Diese Zahl ist zu groß\./);
          await expect(save).toBeEnabled();
          await save.click();
          await expect(expectedYield).toHaveAttribute('aria-invalid', 'true');
          await expect(expectedYield).toBeFocused();

          for (const validYield of ['1,234', '0,012', '0,004']) {
            await expectedYield.fill(validYield);
            await expect(expectedYield).toHaveValue(validYield);
            await expect(expectedYield).not.toHaveAttribute('aria-invalid', 'true');
          }
          await expectedYield.fill('');
          await expect(expectedYield).not.toHaveAttribute('aria-invalid', 'true');
          await yieldUnit.click();
          await page.getByRole('option', { name: 'Keine Angabe' }).click();
          expect(blockedWrites).toEqual([]);
        } finally {
          page.off('request', recordBlockedWrite);
        }
      }

      await dialog.getByRole('textbox', { name: 'Menge', exact: true }).fill('1');
      await dialog.getByRole('combobox').filter({ hasText: 'Einheit auswählen' }).click();
      await page.getByRole('option', { name: 'Korn / Pflanze' }).click();
      await dialog.getByRole('textbox', { name: 'Sicherheitszuschlag für Saatgut (%)' }).fill('10');
      await dialog.getByRole('textbox', { name: /1000-Korn-Gewicht/ }).fill('4,2');
      await expect(save).toBeEnabled();
      if (crop === linked) {
        // Inline decimal-limit validation explains 4,234 and 10000 at the field without reporting an incident (#2568, #2711).
        const weight = dialog.getByRole('textbox', { name: /1000-Korn-Gewicht/ });
        const incidentsDuringInlineValidation: string[] = [];
        const blockedWrites: string[] = [];
        const recordRequest = (req: { url: () => string; method: () => string }) => {
          if (req.url().endsWith('/api/client-errors/application/')) {
            incidentsDuringInlineValidation.push(req.url());
          }
          if (new URL(req.url()).pathname === `/api/crops/${crop.id}/` && req.method() === 'PUT') {
            blockedWrites.push(req.method());
          }
        };
        page.on('request', recordRequest);
        try {
          await weight.fill('4,234');
          await expect(weight).toHaveValue('4,234');
          await expect(weight).toHaveAttribute('aria-invalid', 'true');
          await expect(weight).toHaveAccessibleDescription(/Gib höchstens 2 Nachkommastellen ein\./);
          await expect(save).toBeEnabled();
          await save.click();
          await expect(weight).toHaveAttribute('aria-invalid', 'true');
          await expect(weight).toBeFocused();
          await weight.fill('10000');
          await expect(weight).toHaveValue('10000');
          await expect(weight).toHaveAttribute('aria-invalid', 'true');
          await expect(weight).toHaveAccessibleDescription(/Diese Zahl ist zu groß\./);
          await expect(save).toBeEnabled();
          await save.click();
          await expect(weight).toHaveAttribute('aria-invalid', 'true');
          await expect(weight).toBeFocused();
          await weight.fill('4,2');
          await expect(weight).not.toHaveAttribute('aria-invalid', 'true');
          await expect(save).toBeEnabled();
          expect(incidentsDuringInlineValidation).toEqual([]);
          expect(blockedWrites).toEqual([]);
        } finally {
          page.off('request', recordRequest);
        }

        // Preserve #2547 coverage of a genuinely unresolved crop_save rejection via a synthetic backend-only failure.
        const cropUrlPattern = `**/api/crops/${crop.id}/`;
        let injectedUnexplainedRejection = false;
        await page.route(cropUrlPattern, async route => {
          if (route.request().method() !== 'PUT' || injectedUnexplainedRejection) {
            return route.continue();
          }
          injectedUnexplainedRejection = true;
          await route.continue({
            postData: JSON.stringify({ ...route.request().postDataJSON(), growth_duration_days: -1 }),
          });
        });
        try {
          const rejected = page.waitForResponse(response => response.url().endsWith(`/api/crops/${crop.id}/`)
            && response.request().method() === 'PUT');
          const incident = page.waitForResponse(response => response.url().endsWith('/api/client-errors/application/'));
          await save.click();
          const response = await rejected;
          expect(response.status()).toBe(400);
          expect(response.request().postDataJSON()).toMatchObject({
            growth_duration_days: -1, rotation_break_years: stored,
          });
          expect(Object.keys(await response.json())).toEqual(['growth_duration_days', 'code', 'field_errors']);
          const received = await incident;
          expect(received.status()).toBe(204);
          expect(received.request().postDataJSON()).toEqual({
            category: 'unknown_message', operation: 'crop_save', field: 'unknown',
            code: 'unknown', status: 400, locale: 'de',
            action: 'crop_update', source_field: 'growth_duration_days', rule: 'unavailable',
          });
          await expect(dialog.getByRole('alert').filter({
            hasText: 'Speichern fehlgeschlagen. Das hätte nicht passieren dürfen – wir wurden automatisch benachrichtigt.',
          })).toBeVisible();
          await expect(dialog.getByRole('textbox', { name: 'Menge', exact: true })).toHaveValue('1');
          await expect(weight).toHaveValue('4,2');
          await expect(save).toBeEnabled();
        } finally {
          await page.unroute(cropUrlPattern);
        }
      }
      const saveResponse = page.waitForResponse(response => response.url().includes(`/api/crops/${crop.id}/`)
        && response.request().method() === 'PUT', { timeout: 10_000 });
      await save.click();
      const response = await saveResponse;
      expect(response.status()).toBe(200);
      expect(response.request().postDataJSON()).toMatchObject({
        rotation_break_years: stored,
        seed_rate_by_cultivation: { pre_cultivation: { value: 1, unit: 'seeds_per_plant' } },
      });
      expect(await response.json()).toMatchObject({
        rotation_break_years: stored,
        effective_rotation_break_years: effective,
        sowing_calculation_safety_percent_pre_cultivation: 10,
        thousand_kernel_weight_g: 4.2,
      });
      await expect(dialog).toBeHidden();

      const reopened = await openCropEditor(page, crop.id, variety);
      await expect(reopened.getByRole('textbox', { name: 'Menge', exact: true })).toHaveValue('1');
      await expect(reopened.getByRole('combobox').filter({ hasText: 'Korn / Pflanze' })).toBeVisible();
      await expect(reopened.getByRole('textbox', { name: 'Sicherheitszuschlag für Saatgut (%)' })).toHaveValue('10');
      await expect(reopened.getByRole('textbox', { name: /1000-Korn-Gewicht/ })).toHaveValue('4,2');
      if (crop === unset) await openRotationSection(reopened);
      const reopenedRotation = reopened.getByRole('textbox', { name: 'Anbaupause (Jahre)' });
      await expect(reopenedRotation).toHaveValue(variety || stored !== null ? '4' : '');
      if (crop === family) await expect(reopenedRotation).toHaveAttribute('placeholder', '4');
      if (crop === linked) {
        const writes: string[] = [];
        page.on('request', request => {
          if (new URL(request.url()).pathname === `/api/crops/${crop.id}/` && request.method() !== 'GET') {
            writes.push(request.method());
          }
        });
        await reopened.getByRole('button', { name: 'Speichern', exact: true }).click();
        await expect(reopened).toBeHidden();
        expect(writes).toEqual([]);
        expect(await apiRequest(page, 'GET', `/crops/${crop.id}/`)).toMatchObject({
          rotation_break_years: null, effective_rotation_break_years: 4, thousand_kernel_weight_g: 4.2,
        });
      }
    }
  } finally {
    try {
      if (speciesId !== undefined) await apiRequest(page, 'DELETE', `/crop-species/${speciesId}/?include_proposed=true`);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  }
});

test('vascular plant families are searchable, preserve canonical identities, and keep unknown rotation defaults blank', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const scenario = `vascular-plant-families-${testInfo.workerIndex}`;
  await loginWithDeterministicProject(page, request, scenario, {
    loginAsAdmin: true,
  });
  try {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'nl' });
    const crop = await apiRequest<{ id: number; crop_family: string | null; effective_rotation_break_years: number | null }>(
      page,
      'POST',
      '/crops/',
      { name: 'Nieuw-Zeelandse spinazie', cultivation_types: ['direct_sowing'] },
    );

    await page.goto(`/app/crops?cropId=${crop.id}&action=edit`);
    const dialog = page.getByRole('dialog', { name: 'Gewas bewerken' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: nl.form.sectionCropRotation, exact: true }).click();
    const familyInput = dialog.getByRole('combobox', { name: 'Plantenfamilie' });
    await familyInput.click();
    const listbox = page.getByRole('listbox');
    await expect(listbox.getByText('Veelvoorkomende plantenfamilies')).toBeVisible();
    await expect(listbox.getByText('Overige plantenfamilies')).toBeVisible();

    // Search and verify Portulacaceae, Rosaceae, fern family Polypodiaceae, and scientific-only Acanthaceae.
    for (const [query, expectedOption] of [
      ['Portulacaceae', /Posteleinfamilie/],
      ['Rosaceae', /Rozenfamilie/],
      ['Polypodiaceae', /Eikvarenfamilie/],
      ['Acanthaceae', /^Acanthaceae$/],
    ] as const) {
      await familyInput.fill(query);
      await expect(page.getByRole('option', { name: expectedOption })).toBeVisible();
    }

    // Assign Aizoaceae to New Zealand spinach and verify rotation break stays blank (not 0).
    await familyInput.fill('Aizoaceae');
    await page.getByRole('option', { name: /IJskruidfamilie/ }).click();
    await expect(familyInput).toHaveValue('IJskruidfamilie');

    const rotationInput = dialog.getByRole('textbox', { name: 'Rotatiepauze (jaar)' });
    await expect(rotationInput).toHaveValue('');
    await expect(rotationInput).not.toHaveAttribute('placeholder', '0');

    const saveResponse = page.waitForResponse(
      (response) => response.url().includes(`/api/crops/${crop.id}/`) && response.request().method() === 'PUT',
      { timeout: 10_000 },
    );
    await dialog.getByRole('button', { name: 'Opslaan', exact: true }).click();
    const response = await saveResponse;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      crop_family: 'Aizoaceae',
      crop_family_display_name: 'IJskruidfamilie',
      rotation_break_years: null,
      effective_rotation_break_years: null,
    });
    await expect(dialog).toBeHidden();

    // Reopen and confirm canonical family persists and explicit crop-level override works.
    await page.goto(`/app/crops?cropId=${crop.id}&action=edit`);
    const reopened = page.getByRole('dialog', { name: 'Gewas bewerken' });
    await expect(reopened).toBeVisible();
    await expect(reopened.getByRole('combobox', { name: 'Plantenfamilie' })).toHaveValue('IJskruidfamilie');
    const reopenedRotation = reopened.getByRole('textbox', { name: 'Rotatiepauze (jaar)' });
    await expect(reopenedRotation).toHaveValue('');

    await reopenedRotation.fill('2');
    const overrideResponse = page.waitForResponse(
      (response) => response.url().includes(`/api/crops/${crop.id}/`) && response.request().method() === 'PUT',
      { timeout: 10_000 },
    );
    await reopened.getByRole('button', { name: 'Opslaan', exact: true }).click();
    expect((await overrideResponse).status()).toBe(200);
    expect(await apiRequest(page, 'GET', `/crops/${crop.id}/`)).toMatchObject({
      crop_family: 'Aizoaceae',
      rotation_break_years: 2,
      effective_rotation_break_years: 2,
    });
  } finally {
    await resetE2EScenario(request, scenario);
  }
});


