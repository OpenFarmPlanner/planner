import { expect, test, type Page } from '@playwright/test';
import { SUPPORTED_LANGUAGES } from '../src/i18n/languages';
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

type CropRow = { id: number; rotation_break_years: number | null; effective_rotation_break_years: number | null };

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
      const rotation = dialog.getByRole('textbox', { name: 'Anbaupause (Jahre)' });
      await expect(rotation).toHaveValue(variety || stored !== null ? '4' : '');
      if (variety) await expect(rotation).toBeDisabled();
      if (crop === family) await expect(rotation).toHaveAttribute('placeholder', '4');
      const save = dialog.getByRole('button', { name: 'Speichern', exact: true });

      if (crop === general) {
        await rotation.fill('4,5');
        await expect(rotation).toHaveValue('4,5');
        await expect(rotation).toHaveAccessibleDescription(/Gib eine ganze Zahl/);
        await expect(save).toBeDisabled();
        await rotation.fill('4');
        await expect(rotation).not.toHaveAttribute('aria-invalid', 'true');
      }

      await dialog.getByRole('textbox', { name: 'Menge', exact: true }).fill('1');
      await dialog.getByRole('combobox').filter({ hasText: 'Einheit auswählen' }).click();
      await page.getByRole('option', { name: 'Korn / Pflanze' }).click();
      await dialog.getByRole('textbox', { name: 'Sicherheitszuschlag für Saatgut (%)' }).fill('10');
      await dialog.getByRole('textbox', { name: /1000-Korn-Gewicht/ }).fill('4,2');
      await expect(save).toBeEnabled();
      if (crop === linked) {
        // This fixture owns the crop. Intercept its write once, then use the real
        // authenticated reporting endpoint and finish the normal save/reopen journey.
        const target = `**/api/crops/${crop.id}/`;
        await page.route(target, route => route.request().method() === 'PUT'
          ? route.fulfill({ status: 400, json: { rotation_break_years: ['A valid integer is required.'] } })
          : route.fallback());
        try {
          const incident = page.waitForResponse(response => response.url().endsWith('/api/client-errors/application/'));
          await save.click();
          const received = await incident;
          expect(received.status()).toBe(204);
          expect(received.request().postDataJSON()).toEqual({
            category: 'unknown_message', operation: 'crop_save', field: 'rotation_break_years',
            code: 'invalid_integer', status: 400, locale: 'de',
          });
          await expect(dialog.getByRole('alert').filter({ hasText: 'Bitte versuchen Sie es erneut' })).toBeVisible();
          await expect(dialog.getByRole('textbox', { name: 'Menge', exact: true })).toHaveValue('1');
          await expect(save).toBeEnabled();
        } finally {
          await page.unroute(target);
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
