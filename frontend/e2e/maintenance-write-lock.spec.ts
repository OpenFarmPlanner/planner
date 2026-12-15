import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { maintenanceStateDir } from '../playwright.webservers';
import { apiRequest, loginWithDeterministicProject } from './utils';

// The deploy write lock end to end (docs/maintenance-mode.md): the backend
// reads the same sentinel files the deploy tooling sets, and a refused inline
// table save keeps the typed value as an unsaved edit until the user saves
// again. The suite runs with one worker, so a global lock cannot disturb
// other specs as long as it is released again.

const REFUSAL = 'OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.';

function setLock(kind: 'write-lock' | 'maintenance', on: boolean): void {
  mkdirSync(maintenanceStateDir, { recursive: true });
  const file = join(maintenanceStateDir, kind);
  if (on) writeFileSync(file, JSON.stringify({ since: new Date().toISOString(), retry_after: 5 }));
  else rmSync(file, { force: true });
}

const editingRows = (page: Page): Locator => page.locator('.MuiDataGrid-row--editing');
const nameCell = (page: Page, rowName: string): Locator =>
  page.locator('[role="row"][data-id]').filter({ hasText: rowName }).locator('[role="gridcell"][data-field="name"]');

async function seedBed(page: Page): Promise<void> {
  const locations = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const locationId = locations.results[0]?.id
    ?? (await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hof' })).id;
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Sperrparzelle', location: locationId });
  await apiRequest(page, 'POST', '/beds/', { name: 'Sperrbeet', field: field.id, length_m: 10, width_m: 1.2 });
}

test.describe('deploy write lock', () => {
  test.beforeEach(async ({ page, request }) => {
    setLock('write-lock', false);
    setLock('maintenance', false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, 'maintenance-write-lock-0', { loginAsAdmin: true });
    await page.goto('/app/fields-beds');
    await page.waitForLoadState('networkidle');
    await seedBed(page);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(nameCell(page, 'Sperrbeet')).toBeVisible();
  });

  test.afterEach(() => {
    setLock('write-lock', false);
    setLock('maintenance', false);
  });

  test('a refused cell save stays an unsaved edit and is saved again without retyping', async ({ page }) => {
    await nameCell(page, 'Sperrbeet').dblclick();
    const input = editingRows(page).locator('[data-field="name"] input');
    await input.fill('Sperrbeet neu');
    await page.waitForTimeout(300);

    setLock('write-lock', true);
    const writes: number[] = [];
    page.on('response', response => {
      if (response.request().method() === 'PUT' && new URL(response.url()).pathname.startsWith('/api/beds/')) {
        writes.push(response.status());
      }
    });
    await page.keyboard.press('Enter');

    await expect(page.getByRole('alert').filter({ hasText: REFUSAL })).toBeVisible();
    await expect(editingRows(page)).toHaveCount(1);
    await expect(editingRows(page).locator('[data-field="name"] input')).toHaveValue('Sperrbeet neu');
    // Reads continue under the write lock; the server still holds the old name.
    const stored = await apiRequest<{ results: Array<{ name: string }> }>(page, 'GET', '/beds/');
    expect(stored.results.map(bed => bed.name)).toContain('Sperrbeet');
    expect(stored.results.map(bed => bed.name)).not.toContain('Sperrbeet neu');
    // Nothing is replayed on its own.
    await page.waitForTimeout(1500);
    expect(writes).toEqual([503]);

    setLock('write-lock', false);
    await page.keyboard.press('Enter');
    await expect(editingRows(page)).toHaveCount(0);
    await expect(nameCell(page, 'Sperrbeet neu')).toBeVisible();
    expect(writes).toEqual([503, 200]);
  });

  test('maintenance mode answers the 503 contract for reads and keeps the health probe', async ({ page }) => {
    setLock('maintenance', true);
    const answers = await page.evaluate(async () => {
      const describe = async (path: string) => {
        const response = await fetch(path, { credentials: 'include' });
        return {
          status: response.status,
          retryAfter: response.headers.get('retry-after'),
          cacheControl: response.headers.get('cache-control'),
          body: response.status === 503 ? await response.json() : null,
        };
      };
      return { beds: await describe('/api/beds/'), health: await describe('/api/health/') };
    });
    expect(answers.beds).toEqual({
      status: 503, retryAfter: '5', cacheControl: 'no-store',
      body: {
        code: 'maintenance', detail: 'OpenFarmPlanner is being updated. Try again shortly.', retry_after: 5,
      },
    });
    expect(answers.health.status).toBe(200);
  });
});
