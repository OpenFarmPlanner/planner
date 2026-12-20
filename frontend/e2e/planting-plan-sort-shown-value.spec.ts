import { expect, test } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

test.use({ serviceWorkers: 'block' });

// #2862: a column sorts by the value it shows, not by the stored ID.
test('sorts the Location and Crop columns by their shown names', async ({ page, request }) => {
  const scenario = `plans-sort-shown-${Date.now()}`;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
    const create = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
    const season = await create('/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
    const location = await create('/locations/', { name: 'Sortierhof' });
    const field = await create('/fields/', { location: location.id, name: 'Sortierfeld' });
    // Created in the opposite order of their names, so the bed ID order differs.
    const beds = [];
    for (const name of ['Beet C', 'Beet 10', 'Beet 2', 'Beet A']) {
      beds.push(await create('/beds/', { field: field.id, name, area_sqm: 10 }));
    }
    const crops = [];
    for (const name of ['Zucchini Sortiertest', 'Mangold Sortiertest', 'Aubergine Sortiertest', 'Bohne Sortiertest']) {
      crops.push(await create('/crops/', { name }));
    }
    for (const [index, bed] of beds.entries()) {
      await create('/planting-plans/', {
        crop: crops[index].id, bed: bed.id, season: season.id, planting_date: '2026-05-01', area_usage_sqm: 4,
      });
    }
    await page.evaluate(seasonId => {
      const projectId = window.localStorage.getItem('activeProjectId');
      window.localStorage.setItem(`activeSeasonId:${projectId}`, String(seasonId));
    }, season.id);

    await page.goto('/app/planting-plans');
    await page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' }).fill('Sortiertest');
    const rows = page.locator('[role="row"][data-id]');
    await expect(rows).toHaveCount(4);

    const sortBy = async (field: string) => {
      const header = page.locator(`[role="columnheader"][data-field="${field}"]`);
      await header.click();
      await expect(header).toHaveAttribute('aria-sort', 'ascending');
    };
    await sortBy('bed');
    await expect(rows.locator('[data-field="bed"]')).toHaveText([
      /Beet 2$/, /Beet 10$/, /Beet A$/, /Beet C$/,
    ]);
    await sortBy('crop');
    await expect(rows.locator('[data-field="crop"]')).toHaveText([
      /^Aubergine/, /^Bohne/, /^Mangold/, /^Zucchini/,
    ]);
  } finally {
    await resetE2EScenario(request, scenario);
  }
});
