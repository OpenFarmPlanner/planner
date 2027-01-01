import { expect, test, type Page } from '@playwright/test';
import {
  apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, resetE2EScenario,
} from './utils';

// Beds follow when the length of their parcel changes (#3358): eight beds as long as the
// parcel (20 m) and one of 12 m.

interface Setup { season: number; site: number; field: number; beds: number[]; plans: number[] }

async function setup(page: Page, { planArea }: { planArea?: string } = {}): Promise<Setup> {
  const year = new Date().getFullYear() + 1;
  const post = (path: string, data: Record<string, unknown>) => (
    apiRequest<{ id: number }>(page, 'POST', path, data)
  );
  const season = await post('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const { results: [site] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const field = await post('/fields/', { name: 'Längenparzelle', location: site.id, length_m: 20, width_m: 10 });
  const beds: number[] = [];
  for (let number = 1; number <= 9; number += 1) {
    beds.push((await post('/beds/', {
      name: `Beet ${number}`, field: field.id, length_m: number === 9 ? 12 : 20, width_m: 0.75,
    })).id);
  }
  const plans: number[] = [];
  if (planArea) {
    const crop = await post('/crops/', { name: 'Möhren', growth_duration_days: 50, harvest_duration_days: 15 });
    for (const bed of beds.slice(0, 2)) {
      plans.push((await post('/planting-plans/', {
        crop: crop.id, bed, season: season.id, planting_date: `${year}-03-01`, area_usage_sqm: planArea,
      })).id);
    }
  }
  return { season: season.id, site: site.id, field: field.id, beds, plans };
}

async function open(page: Page, path: string, season: number | null): Promise<void> {
  await page.goto(path);
  await page.evaluate((id) => {
    const key = `activeSeasonId:${localStorage.getItem('activeProjectId')}`;
    if (id === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(id));
  }, season);
  await page.reload();
  await page.waitForLoadState('networkidle');
}

/** Lengths recorded for the season, as the server holds them. */
async function lengths(page: Page, { season, field, beds }: Setup): Promise<[number, number[]]> {
  const read = async (kind: string, ids: number[]) => {
    const { results } = await apiRequest<{ results: Array<{ id: number; length_m: number }> }>(
      page, 'GET', `/growing-area-geometry/?season=${season}&kind=${kind}&ids=${ids.join(',')}`,
    );
    return ids.map(id => results.find(entry => entry.id === id)?.length_m ?? 0);
  };
  return [(await read('field', [field]))[0], await read('bed', beds)];
}

const areas = (page: Page, plans: number[]) => Promise.all(plans.map(async id => Number(
  (await apiRequest<{ area_usage_sqm: string }>(page, 'GET', `/planting-plans/${id}/`)).area_usage_sqm,
)));

const all = (length: number, last = 12) => [...Array<number>(8).fill(length), last];
const message = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text });

test.describe('beds follow the length of their parcel (#3358)', () => {
  const lengthCell = (page: Page, id: string) => page.locator(
    `[role="row"][data-id="${id}"] [role="gridcell"][data-field="length_m"]`,
  );

  async function enterLength(page: Page, field: number, value: string): Promise<void> {
    await lengthCell(page, `field-${field}`).dblclick();
    const input = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
    await input.fill(value);
    await input.press('Enter');
  }

  async function pressByKeyboard(page: Page, name: string): Promise<void> {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    await button.focus();
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
  }

  test('saves without a dialog in the list and shows the new lengths at once', async ({ page, request }, info) => {
    const scenario = `parcel-length-list-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const data = await setup(page);
      const [first, , , , , , , , short] = data.beds;
      await open(page, '/app/fields-beds', data.season);

      await enterLength(page, data.field, '18');
      await expect(message(page, '8 Beete auch von 20 auf 18 m geändert.')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(lengthCell(page, String(first))).toHaveText(/^18/);
      await expect(lengthCell(page, String(short))).toHaveText(/^12/);
      expect(await lengths(page, data)).toEqual([18, all(18)]);

      // One undo for the parcel and its beds.
      await pressByKeyboard(page, 'Rückgängig');
      await expect(lengthCell(page, String(first))).toHaveText(/^20/);
      await expect(lengthCell(page, `field-${data.field}`)).toHaveText(/^20/);
      expect(await lengths(page, data)).toEqual([20, all(20)]);

      // A longer parcel: the message sets only the beds back.
      await enterLength(page, data.field, '22');
      await expect(message(page, '8 Beete auch von 20 auf 22 m geändert.')).toBeVisible();
      await expect(lengthCell(page, String(first))).toHaveText(/^22/);
      await pressByKeyboard(page, 'Beete wieder auf 20 m');
      await expect(message(page, '8 Beete sind wieder 20 m lang.')).toBeVisible();
      await expect(lengthCell(page, String(first))).toHaveText(/^20/);
      await page.reload();
      await expect(lengthCell(page, String(first))).toHaveText(/^20/);
      await expect(lengthCell(page, `field-${data.field}`)).toHaveText(/^22/);
      expect(await lengths(page, data)).toEqual([22, all(20)]);

      // Shorter than every bed: all nine get the new length.
      await enterLength(page, data.field, '10');
      await expect(message(page, '9 Beete sind jetzt auch 10 m lang.')).toBeVisible();
      expect(await lengths(page, data)).toEqual([10, all(10, 10)]);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });

  test('shows the plans to shorten in one dialog, and the keyboard saves and undoes all together', async ({ page, request }, info) => {
    const scenario = `parcel-length-plans-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const data = await setup(page, { planArea: '15' });
      await open(page, '/app/fields-beds', data.season);

      await enterLength(page, data.field, '18');
      const dialog = page.getByRole('dialog', { name: 'Maße von „Längenparzelle“ ändern' });
      await expect(dialog).toContainText('8 Beete ändern sich mit: von 20 auf 18 m.');
      await expect(dialog).toContainText('Möhren / Beet 1: 15 → 13,5 m²');
      await expect(dialog).toContainText('Möhren / Beet 2: 15 → 13,5 m²');
      await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      expect(await lengths(page, data)).toEqual([20, all(20)]);
      expect(await areas(page, data.plans)).toEqual([15, 15]);

      const input = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await input.click();
      await input.press('Enter');
      const accept = dialog.getByRole('button', { name: 'Alles zusammen kürzen' });
      await expect(accept).toBeVisible();
      for (let presses = 0; presses < 12 && !await accept.evaluate(node => node === document.activeElement); presses += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(accept).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(message(page, '8 Beete auch von 20 auf 18 m geändert.')).toBeVisible();
      await expect(lengthCell(page, String(data.beds[0]))).toHaveText(/^18/);
      expect(await lengths(page, data)).toEqual([18, all(18)]);
      expect(await areas(page, data.plans)).toEqual([13.5, 13.5]);

      await pressByKeyboard(page, 'Rückgängig');
      await expect(lengthCell(page, String(data.beds[0]))).toHaveText(/^20/);
      expect(await lengths(page, data)).toEqual([20, all(20)]);
      expect(await areas(page, data.plans)).toEqual([15, 15]);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });

  for (const [width, height] of [[375, 800], [800, 375]]) {
    test(`works by touch at ${width}x${height}`, async ({ browser, request }, info) => {
      const scenario = `parcel-length-touch-${width}-${info.workerIndex}`;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      const fits = async (name: string) => {
        const action = page.getByRole('button', { name, exact: true });
        await expect(action).toBeInViewport({ ratio: 1 });
        await expectNoHorizontalPageOverflow(page);
        return action;
      };
      try {
        await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
        const data = await setup(page, { planArea: '15' });

        await open(page, '/app/fields-beds', data.season);
        const openRow = async () => {
          const row = page.locator(`[data-hierarchy-mobile-row-id="field-${data.field}"]`);
          if (await row.count() === 0) {
            await page.locator(`[data-hierarchy-mobile-row-id="location-${data.site}"]`)
              .getByRole('button', { name: /^Aufklappen:/ }).tap();
          }
          await row.getByRole('button', { name: /^Längenparzelle/ }).tap();
        };
        await openRow();
        const sheet = page.getByRole('dialog', { name: 'Parzelle bearbeiten' });
        await sheet.getByLabel('Länge (m)', { exact: true }).fill('22');
        await sheet.getByRole('button', { name: 'Speichern' }).tap();
        await expect(message(page, '8 Beete auch von 20 auf 22 m geändert.')).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await (await fits('Beete wieder auf 20 m')).tap();
        await expect(message(page, '8 Beete sind wieder 20 m lang.')).toBeVisible();
        expect(await lengths(page, data)).toEqual([22, all(20)]);

        await open(page, `/app/fields-beds/fields/${data.field}`, data.season);
        await page.getByRole('button', { name: 'Bearbeiten', exact: true }).tap();
        await page.getByRole('textbox', { name: 'Länge (m)' }).fill('18');
        await page.getByRole('button', { name: 'Speichern', exact: true }).tap();
        const dialog = page.getByRole('dialog', { name: 'Maße von „Längenparzelle“ ändern' });
        const accept = dialog.getByRole('button', { name: 'Alles zusammen kürzen' });
        await accept.scrollIntoViewIfNeeded();
        await expect(accept).toBeInViewport({ ratio: 1 });
        await expectNoHorizontalPageOverflow(page);
        await accept.tap();
        await expect(dialog).toHaveCount(0);
        await fits('Rückgängig');
        expect(await lengths(page, data)).toEqual([18, all(18)]);
        expect(await areas(page, data.plans)).toEqual([13.5, 13.5]);
        await page.reload();
        await expect(page.getByText('180 m²', { exact: true })).toBeVisible();
      } finally {
        await resetE2EScenario(request, scenario);
        await context.close();
      }
    });
  }

  test('an unused parcel without a season saves directly with its beds', async ({ page, request }, info) => {
    const scenario = `parcel-length-direct-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const data = await setup(page);
      await open(page, `/app/fields-beds/fields/${data.field}`, null);
      const previews: string[] = [];
      page.on('request', sent => { if (sent.url().includes('/growing-area-geometry/preview/')) previews.push(sent.url()); });
      await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
      await page.getByRole('textbox', { name: 'Länge (m)' }).fill('18');
      await page.getByRole('button', { name: 'Speichern', exact: true }).click();
      await expect(message(page, '8 Beete auch von 20 auf 18 m geändert.')).toBeVisible();
      expect(await lengths(page, data)).toEqual([18, all(18)]);
      expect(previews.length).toBeLessThanOrEqual(1);
      await pressByKeyboard(page, 'Rückgängig');
      await expect(message(page, 'Gespeicherte Änderung rückgängig gemacht.')).toBeVisible();
      expect(await lengths(page, data)).toEqual([20, all(20)]);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
});
