import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

const backendPort = process.env.BACKEND_PORT ?? '8000';
const apiBase = `http://127.0.0.1:${backendPort}/api`;

interface LocalizedDateFixture {
  planId: number;
  getPlan: () => Promise<PlantingPlan>;
}

async function createLocalizedDateFixture(
  page: Page,
  request: APIRequestContext,
  scenario: string,
  language: 'nl' | 'fr' | 'en',
): Promise<LocalizedDateFixture> {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
  await page.evaluate((code) => {
    localStorage.setItem('ui.language', code);
    localStorage.setItem('ui.language.pendingChoice', code);
  }, language);

  const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
  const csrfToken = await page.evaluate(() =>
    document.cookie.split('; ').find((row) => row.startsWith('csrftoken='))?.split('=')[1] ?? '');

  const api = async <T,>(path: string, data: Record<string, unknown>): Promise<T> => {
    const response = await page.request.post(`${apiBase}${path}`, {
      headers: {
        'X-CSRFToken': csrfToken,
        'Content-Type': 'application/json',
        'X-Project-Id': String(projectId),
      },
      data: { ...data, project: projectId },
    });
    expect(response.ok(), `${path} -> ${response.status()}: ${await response.text()}`).toBeTruthy();
    return response.json() as Promise<T>;
  };

  const season = await api<{ id: number }>('/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await api<{ id: number }>('/locations/', { name: `Localized-${language}-Farm` });
  const field = await api<{ id: number }>('/fields/', { name: `Localized-${language}-Field`, location: location.id });
  const bed = await api<{ id: number }>('/beds/', { name: `Localized-${language}-Bed`, field: field.id, area_sqm: 10 });
  const crop = await api<{ id: number }>('/crops/', {
    name: `Localized-${language}-Crop`,
    cultivation_type: 'direct_sowing',
    cultivation_types: ['direct_sowing'],
    plants_per_m2: 4,
  });
  const plan = await api<{ id: number }>('/planting-plans/', {
    bed: bed.id,
    crop: crop.id,
    season: season.id,
    cultivation_type: 'direct_sowing',
    planting_date: '2026-05-01',
    area_usage_sqm: 1,
  });

  const getPlan = async (): Promise<PlantingPlan> => {
    const response = await page.request.get(`${apiBase}/planting-plans/${plan.id}/`, {
      headers: { 'X-Project-Id': String(projectId) },
    });
    expect(response.ok(), `GET plan -> ${response.status()}: ${await response.text()}`).toBeTruthy();
    return response.json() as Promise<PlantingPlan>;
  };

  return { planId: plan.id, getPlan };
}

test.describe('planting plans localized dates (#3073)', () => {
  test('Dutch UI displays Dutch notation, accepts dashes and dots, and uses DD-MM-JJJJ on mobile', async ({ browser, request }) => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1400, height: 900 } });
    await context.addInitScript(() => {
      if (!window.localStorage.getItem('ui.language')) {
        window.localStorage.setItem('ui.language', 'de');
      }
    });
    const page = await context.newPage();
    try {
      const fixture = await createLocalizedDateFixture(page, request, `localized-dates-nl-${Date.now()}`, 'nl');
      await page.goto('/app/planting-plans');
      await page.getByRole('button', { name: /^Datumweergave / }).click();
      await page.getByRole('menuitemradio', { name: 'Gepland', exact: true }).click();

      const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
      const cell = row.locator('[data-field="sowing_date"]');
      const input = cell.getByRole('textbox');
      await expect(cell).toHaveText('1-5-2026');

      await cell.dblclick();
      await expect(input).toHaveAttribute('placeholder', 'DD-MM-JJJJ');
      await input.fill('31-1-2026');
      const saveDash = page.waitForResponse((res) =>
        new URL(res.url()).pathname === `/api/planting-plans/${fixture.planId}/` && res.request().method() === 'PUT');
      await input.press('Enter');
      expect((await saveDash).ok()).toBeTruthy();
      await expect(cell).toHaveText('31-1-2026');
      expect((await fixture.getPlan()).planting_date).toBe('2026-01-31');

      await cell.dblclick();
      await expect(input).toHaveValue('31-01-2026');
      await input.fill('31.1.2026');
      await input.press('Enter');
      await expect(cell).toHaveText('31-1-2026');
      expect((await fixture.getPlan()).planting_date).toBe('2026-01-31');

      await page.setViewportSize({ width: 375, height: 812 });
      await page.getByRole('button', { name: /^Teelt toevoegen/ }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Teelt toevoegen' });
      const dateField = dialog.getByRole('textbox', { name: 'Plantdatum' });
      await expect(dateField).toHaveAttribute('placeholder', 'DD-MM-JJJJ');
    } finally {
      await context.close();
    }
  });

  test('French UI accepts slash dates and shows slash placeholder and editor text', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createLocalizedDateFixture(page, request, `localized-dates-fr-${Date.now()}`, 'fr');
    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: /^Affichage des dates / }).click();
    await page.getByRole('menuitemradio', { name: 'Prévues', exact: true }).click();

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const cell = row.locator('[data-field="sowing_date"]');
    const input = cell.getByRole('textbox');

    await cell.dblclick();
    await expect(input).toHaveAttribute('placeholder', 'JJ/MM/AAAA');
    await input.fill('31/1/2026');
    const saveSlash = page.waitForResponse((res) =>
      new URL(res.url()).pathname === `/api/planting-plans/${fixture.planId}/` && res.request().method() === 'PUT');
    await input.press('Enter');
    expect((await saveSlash).ok()).toBeTruthy();
    expect((await fixture.getPlan()).planting_date).toBe('2026-01-31');

    await cell.dblclick();
    await expect(input).toHaveValue('31/01/2026');
  });

  test('English UI rejects ambiguous slash dates and reports the date validation error', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createLocalizedDateFixture(page, request, `localized-dates-en-${Date.now()}`, 'en');
    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: /^Date view / }).click();
    await page.getByRole('menuitemradio', { name: 'Planned', exact: true }).click();

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const cell = row.locator('[data-field="sowing_date"]');
    const input = cell.getByRole('textbox');

    const puts: string[] = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === `/api/planting-plans/${fixture.planId}/` && req.method() === 'PUT') {
        puts.push(req.url());
      }
    });

    await cell.dblclick();
    await expect(input).toHaveAttribute('placeholder', 'DD.MM.YYYY');
    await input.fill('1/2/2006');
    await input.press('Enter');

    await expect(page.getByText('Enter a valid sowing date.')).toBeVisible();
    expect(puts).toEqual([]);
    expect((await fixture.getPlan()).planting_date).toBe('2026-05-01');
  });
});
