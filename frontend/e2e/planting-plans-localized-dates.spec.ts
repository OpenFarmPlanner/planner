import { expect, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

const backendPort = process.env.BACKEND_PORT ?? '8000';
const apiBase = `http://127.0.0.1:${backendPort}/api`;

async function chooseLanguage(page: Page, language: string): Promise<void> {
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
  await page.evaluate((code) => {
    localStorage.setItem('ui.language', code);
    localStorage.setItem('ui.language.pendingChoice', code);
  }, language);
}

/** Neither the date nor the placeholder overflows the input, and the calendar button stays in the cell. */
async function expectWholeDateVisible(cell: Locator): Promise<void> {
  const input = cell.getByRole('textbox');
  await expect(input).toBeVisible();
  await expect.poll(() => input.evaluate((element: HTMLInputElement) => {
    const value = element.value;
    const overflows = [value, element.placeholder].map((text) => {
      element.value = text;
      return element.scrollWidth - element.clientWidth;
    });
    element.value = value;
    return Math.max(...overflows);
  })).toBeLessThanOrEqual(0);
  const cellBox = (await cell.boundingBox())!;
  const buttonBox = (await cell.getByRole('button').boundingBox())!;
  expect(buttonBox.x).toBeGreaterThanOrEqual(cellBox.x);
  expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(cellBox.x + cellBox.width);
}

interface LocalizedDateFixture {
  planId: number;
  getPlan: () => Promise<PlantingPlan>;
}

async function createLocalizedDateFixture(
  page: Page,
  request: APIRequestContext,
  scenario: string,
  language: 'de' | 'nl' | 'fr' | 'en' | 'en-US' | 'sv' | 'auto',
  year = 2026,
): Promise<LocalizedDateFixture> {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  await chooseLanguage(page, language);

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

  const season = await api<{ id: number }>('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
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
    planting_date: `${year}-05-01`,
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

  test('English UI shows day-first slashes, reads them as day/month/year and rejects impossible dates', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createLocalizedDateFixture(page, request, `localized-dates-en-${Date.now()}`, 'en');
    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: /^Date view / }).click();
    await page.getByRole('menuitemradio', { name: 'Planned', exact: true }).click();

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const cell = row.locator('[data-field="sowing_date"]');
    const input = cell.getByRole('textbox');
    await expect(cell).toHaveText('01/05/2026');

    await cell.dblclick();
    await expect(input).toHaveAttribute('placeholder', 'DD/MM/YYYY');
    await expect(input).toHaveValue('01/05/2026');
    await input.fill('2/4/2026');
    const save = page.waitForResponse((res) =>
      new URL(res.url()).pathname === `/api/planting-plans/${fixture.planId}/` && res.request().method() === 'PUT');
    await input.press('Enter');
    expect((await save).ok()).toBeTruthy();
    await expect(cell).toHaveText('02/04/2026');
    expect((await fixture.getPlan()).planting_date).toBe('2026-04-02');

    await cell.dblclick();
    await input.fill('31/4/2026');
    await input.press('Enter');
    await expect(page.getByText('Enter a valid sowing date.')).toBeVisible();
    expect((await fixture.getPlan()).planting_date).toBe('2026-04-02');
  });

  test('Swedish UI shows and reads year-month-day and moves through the segments in that order', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createLocalizedDateFixture(page, request, `localized-dates-sv-${Date.now()}`, 'sv');
    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: /^Datumvy / }).click();
    await page.getByRole('menuitemradio', { name: 'Planerade', exact: true }).click();

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const cell = row.locator('[data-field="sowing_date"]');
    const input = cell.getByRole('textbox');
    const selected = () => input.evaluate((element: HTMLInputElement) =>
      element.value.slice(element.selectionStart ?? 0, element.selectionEnd ?? 0));
    await expect(cell).toHaveText('2026-05-01');

    await cell.dblclick();
    await expect(input).toHaveAttribute('placeholder', 'ÅÅÅÅ-MM-DD');
    await expect.poll(selected).toBe('2026');
    await input.press('ArrowRight');
    await expect.poll(selected).toBe('05');
    await input.press('ArrowRight');
    await expect.poll(selected).toBe('01');
    // The narrow cell cuts the date off, so the day at its end has to be scrolled into view.
    await expect.poll(() => input.evaluate((element: HTMLInputElement) =>
      element.scrollWidth - element.clientWidth - element.scrollLeft)).toBeLessThanOrEqual(1);
    await input.press('ArrowLeft');
    await input.press('ArrowDown');
    await expect(input).toHaveValue('2026-04-01');

    await input.fill('2026-04-02');
    const save = page.waitForResponse((res) =>
      new URL(res.url()).pathname === `/api/planting-plans/${fixture.planId}/` && res.request().method() === 'PUT');
    await input.press('Enter');
    expect((await save).ok()).toBeTruthy();
    await expect(cell).toHaveText('2026-04-02');
    expect((await fixture.getPlan()).planting_date).toBe('2026-04-02');
  });

  test('automatic English follows a US browser in a US time zone, and an explicit choice travels with the account (#3230)', async ({ browser, request }) => {
    const viewport = { width: 1400, height: 900 };
    const boston = await browser.newContext({ locale: 'en-US', timezoneId: 'America/New_York', viewport });
    const vienna = await browser.newContext({ locale: 'en-US', timezoneId: 'Europe/Vienna', viewport });
    const toronto = await browser.newContext({ locale: 'en-CA', timezoneId: 'America/Toronto', viewport });
    // The sign-in helper reads German labels; the fixture then switches this device to automatic.
    await boston.addInitScript(() => {
      if (!window.localStorage.getItem('ui.language')) window.localStorage.setItem('ui.language', 'de');
    });
    try {
      const page = await boston.newPage();
      const scenario = `localized-dates-us-${Date.now()}`;
      const fixture = await createLocalizedDateFixture(page, request, scenario, 'auto');
      const sowingCell = (target: Page) =>
        target.locator(`[role="row"][data-id="${fixture.planId}"] [data-field="sowing_date"]`);
      const openPlans = async (target: Page) => {
        await target.goto('/app/planting-plans');
        await target.getByRole('button', { name: /^Date view / }).click();
        await target.getByRole('menuitemradio', { name: 'Planned', exact: true }).click();
      };
      /** Signs in on another device with the account the first one created. */
      const signInElsewhere = async (context: BrowserContext) => {
        const other = await context.newPage();
        await other.goto('/login');
        await other.context().addCookies(await boston.cookies());
        await other.evaluate(
          (projectId) => window.localStorage.setItem('activeProjectId', projectId),
          await page.evaluate(() => window.localStorage.getItem('activeProjectId') ?? ''),
        );
        return other;
      };

      await openPlans(page);
      const cell = sowingCell(page);
      const input = cell.getByRole('textbox');
      await expect(cell).toHaveText('5/1/2026');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');

      await cell.dblclick();
      await expect(input).toHaveAttribute('placeholder', 'MM/DD/YYYY');
      await expect(input).toHaveValue('05/01/2026');
      await input.fill('4/1/2026');
      const save = page.waitForResponse((res) =>
        new URL(res.url()).pathname === `/api/planting-plans/${fixture.planId}/` && res.request().method() === 'PUT');
      await input.press('Enter');
      expect((await save).ok()).toBeTruthy();
      await expect(cell).toHaveText('4/1/2026');
      expect((await fixture.getPlan()).planting_date).toBe('2026-04-01');

      await cell.dblclick();
      await input.fill('13/1/2026');
      await input.press('Enter');
      await expect(page.getByText('Enter a valid sowing date.')).toBeVisible();
      expect((await fixture.getPlan()).planting_date).toBe('2026-04-01');
      await input.press('Escape');

      const search = page.getByRole('searchbox', { name: 'Search planting plans' });
      await search.fill('4/1/2026');
      await expect(cell).toHaveText('4/1/2026');
      await search.fill('1/4/2026');
      await expect(cell).toHaveCount(0);

      for (const context of [vienna, toronto]) {
        const other = await signInElsewhere(context);
        await openPlans(other);
        await expect(sowingCell(other)).toHaveText('01/04/2026');
        await other.close();
      }

      // An explicit choice wins over the device, at once and on the next one.
      await page.goto('/app/account-settings');
      await page.getByRole('combobox', { name: 'Language' }).click();
      const stored = page.waitForResponse((res) => res.url().includes('/auth/account/language/'));
      await page.getByRole('option', { name: 'English (US)' }).click();
      expect((await stored).ok()).toBeTruthy();
      await expect(page.getByRole('combobox', { name: 'Language' })).toHaveText('English (US)');

      const elsewhere = await signInElsewhere(vienna);
      await openPlans(elsewhere);
      await expect(sowingCell(elsewhere)).toHaveText('4/1/2026');
    } finally {
      await Promise.all([boston.close(), vienna.close(), toronto.close()]);
    }
  });

  test('the table date editor shows the whole date and keeps a width set by hand (#3259)', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createLocalizedDateFixture(page, request, `date-editor-width-${Date.now()}`, 'de');
    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const cell = row.locator('[data-field="sowing_date"]');
    const input = cell.getByRole('textbox');
    const header = page.locator('.MuiDataGrid-columnHeader[data-field="sowing_date"]');
    const headerWidth = async () => (await header.boundingBox())!.width;
    const openPlans = async () => {
      await page.goto('/app/planting-plans');
      await expect(page.locator('.MuiDataGrid-root')).toHaveAttribute('aria-busy', 'false');
    };

    // The languages with the widest placeholders, and German as reported.
    for (const language of ['de', 'en', 'it', 'sv']) {
      await chooseLanguage(page, language);
      for (const width of [1024, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await openPlans();
        const rowHeight = (await row.boundingBox())!.height;
        await cell.dblclick();
        await expectWholeDateVisible(cell);
        expect((await row.boundingBox())!.height).toBe(rowHeight);
        await input.press('Escape');
      }
    }

    // The editor of a recorded date is a variant of its own.
    await chooseLanguage(page, 'de');
    await openPlans();
    await page.getByRole('button', { name: /^Terminansicht / }).click();
    await page.getByRole('menuitemradio', { name: 'Tatsächlich', exact: true }).click();
    await cell.dblclick();
    await expectWholeDateVisible(cell);
    await input.press('Escape');

    await header.hover();
    const divider = (await header.locator('.MuiDataGrid-columnSeparator--resizable').boundingBox())!;
    await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
    await page.mouse.down();
    await page.mouse.move(divider.x - 200, divider.y + divider.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(headerWidth).toBeLessThan(100);
    const chosenWidth = await headerWidth();
    await openPlans();
    await expect.poll(headerWidth).toBe(chosenWidth);
    await cell.dblclick();
    await expect(input).toBeVisible();
    expect(await headerWidth()).toBe(chosenWidth);
  });

  // Day, month and year of the current year, so that the season of the fixture holds them.
  const typedCases = [
    {
      language: 'de', add: 'Anbauplan hinzufügen', view: /^Terminansicht /, planned: 'Geplant',
      invalid: 'Gib einen gültigen Aussaattermin ein.',
      write: (d: string, m: string, y: number) => `${d}.${m}.${y}`,
      keys: (d: string, m: string, y: number) => [`${d}.${m}.${y}`, `${d}${m}${y}`, `${d}-${m}-${y}`, `${d}/${m}/${y}`],
      shown: (d: number, m: number, y: number) => `${d}.${m}.${y}`,
    },
    {
      language: 'en-US', add: 'Add planting plan', view: /^Date view /, planned: 'Planned',
      invalid: 'Enter a valid sowing date.',
      write: (d: string, m: string, y: number) => `${m}/${d}/${y}`,
      keys: (d: string, m: string, y: number) => [`${m}${d}${y}`, `${m}/${d}/${y}`],
      shown: (d: number, m: number, y: number) => `${m}/${d}/${y}`,
    },
    {
      language: 'sv', add: 'Lägg till odlingsplan', view: /^Datumvy /, planned: 'Planerade',
      invalid: null,
      write: (d: string, m: string, y: number) => `${y}-${m}-${d}`,
      keys: (d: string, m: string, y: number) => [`${y}${m}${d}`, `${y}-${m}-${d}`],
      shown: (d: number, m: number, y: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    },
  ] as const;

  for (const typed of typedCases) {
    test(`a date typed key by key fills day, month and year in ${typed.language} (#3376)`, async ({ page, request }, testInfo) => {
      await page.setViewportSize({ width: 1400, height: 900 });
      const year = new Date().getFullYear();
      const fixture = await createLocalizedDateFixture(
        page, request, `typed-dates-${typed.language}-${Date.now()}`, typed.language, year,
      );
      await page.goto('/app/planting-plans');
      await page.getByRole('button', { name: typed.view }).click();
      await page.getByRole('menuitemradio', { name: typed.planned, exact: true }).click();

      const cell = page.locator(`[role="row"][data-id="${fixture.planId}"] [data-field="sowing_date"]`);
      const input = cell.getByRole('textbox');
      const saved = () => page.waitForResponse((res) =>
        new URL(res.url()).pathname === `/api/planting-plans/${fixture.planId}/` && res.request().method() === 'PUT');

      // Every way of typing it, after a double click, Enter and F2.
      const openers = [() => cell.dblclick(), () => cell.press('Enter'), () => cell.press('F2')];
      for (const [index, keys] of typed.keys('14', '06', year).entries()) {
        await cell.click();
        await openers[index % openers.length]();
        await expect(input).toBeFocused();
        await page.keyboard.type(keys);
        await expect(input).toHaveValue(typed.write('14', '06', year));
        await input.press('Escape');
        await expect(input).toHaveCount(0);
      }

      await cell.dblclick();
      await expect(input).toBeFocused();
      await page.keyboard.type(typed.keys('14', '06', year)[0]);
      const typedSave = saved();
      await input.press('Enter');
      expect((await typedSave).ok()).toBeTruthy();
      await expect(cell).toHaveText(typed.shown(14, 6, year));
      expect((await fixture.getPlan()).planting_date).toBe(`${year}-06-14`);

      // Typing on a cell that is only selected replaces its date.
      await cell.click();
      await page.keyboard.type(typed.keys('15', '07', year)[0], { delay: 30 });
      await expect(input).toHaveValue(typed.write('15', '07', year));
      const replacedSave = saved();
      await input.press('Enter');
      expect((await replacedSave).ok()).toBeTruthy();
      expect((await fixture.getPlan()).planting_date).toBe(`${year}-07-15`);

      // An impossible date is still refused.
      await cell.dblclick();
      await expect(input).toBeFocused();
      await page.keyboard.type(typed.keys('31', '02', year)[0]);
      await expect(input).toHaveValue(typed.write('31', '02', year));
      await input.press('Enter');
      if (typed.invalid) await expect(page.getByText(typed.invalid)).toBeVisible();
      await expect(input).toBeVisible();
      expect((await fixture.getPlan()).planting_date).toBe(`${year}-07-15`);
      await input.press('Escape');

      // The empty date of a new row takes digits alone.
      await page.getByRole('button', { name: typed.add, exact: true }).click();
      const newRow = page.locator('.MuiDataGrid-row--editing');
      await newRow.locator('[data-field="crop"]').getByRole('combobox').fill(`Localized-${typed.language}-Crop`);
      await page.getByRole('option', { name: `Localized-${typed.language}-Crop`, exact: true }).click();
      const newDate = newRow.locator('[data-field="sowing_date"]').getByRole('textbox');
      await newRow.locator('[data-field="sowing_date"]').click();
      await expect(newDate).toBeFocused();
      await expect(newDate).toHaveValue('');
      await page.keyboard.type(typed.keys('02', '04', year)[0]);
      await expect(newDate).toHaveValue(typed.write('02', '04', year));
      await page.screenshot({ path: testInfo.outputPath(`typed-date-new-row-${typed.language}.png`), animations: 'disabled' });
    });
  }
});
