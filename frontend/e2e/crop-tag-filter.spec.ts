import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import en from '../src/i18n/locales/en/crops.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/crops.json' with { type: 'json' };
import es from '../src/i18n/locales/es/crops.json' with { type: 'json' };
import it from '../src/i18n/locales/it/crops.json' with { type: 'json' };
import nl from '../src/i18n/locales/nl/crops.json' with { type: 'json' };
import pt from '../src/i18n/locales/pt/crops.json' with { type: 'json' };
import sv from '../src/i18n/locales/sv/crops.json' with { type: 'json' };
import { apiRequest, loginWithDeterministicProject } from './utils';

const languages = { de, en, fr, es };
type Language = keyof typeof languages;
const tagA = 'Aromatic';
const tagB = 'Flowering';
const longTag = 'A deliberately long project tag that wraps on narrow screens';

async function checkTagFilter(
  page: Page,
  request: APIRequestContext,
  testInfo: TestInfo,
  language: Language,
  width: number,
  height: number,
  touch = false,
): Promise<void> {
  const text = languages[language];
  await loginWithDeterministicProject(page, request, `tag-filter-${language}-${width}-${height}-${touch}`, { loginAsAdmin: true });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
  await page.evaluate(choice => {
    localStorage.setItem('ui.language', choice);
    localStorage.setItem('ui.language.pendingChoice', choice);
  }, language);
  const both = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Both tags', tags: [tagA, tagB],
  });
  for (const [name, tags] of [
    ['First tag only', [tagA]], ['Second tag only', [tagB]], ['Long tag only', [longTag]],
  ] as const) {
    await apiRequest(page, 'POST', '/crops/', { name, tags });
  }
  await page.setViewportSize({ width, height });
  await page.goto(`/app/crops?cropId=${both.id}`);
  await expect(page.locator('html')).toHaveAttribute('lang', language);
  if (width < 600 || (width < 900 && height <= 560)) {
    await page.getByRole('button', { name: text.selectCrop, exact: true }).click();
  }
  const openFilters = page.getByRole('button', { name: text.filters.openAdvanced, exact: true });
  const tags = page.getByRole('combobox', { name: text.filters.tag, exact: true });
  const choose = async (label: string): Promise<void> => {
    const option = page.getByRole('option', { name: label, exact: true });
    if (touch) await option.tap();
    else if (width === 1440) await option.press('Enter');
    else await option.click();
  };
  const openTagMenu = async (): Promise<void> => {
    if (touch) {
      await openFilters.tap();
      await tags.tap();
    } else {
      await openFilters.click();
      await tags.click();
    }
  };

  await openTagMenu();
  await choose(tagA);
  await choose(tagB);
  const menu = page.getByRole('listbox', { name: text.filters.tag, exact: true });
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('aria-multiselectable', 'true');
  for (const name of [tagA, tagB]) {
    await expect(menu.getByRole('option', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
  }
  expect(await menu.evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
  const bounds = await menu.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height);
  await page.screenshot({ path: testInfo.outputPath('tag-menu.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(tags).toHaveText(text.filters.tagsSelected_other.replace('{{count}}', '2'));
  await page.screenshot({ path: testInfo.outputPath('tag-summary.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option', { name: /^Both tags(,|$)/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /^First tag only(,|$)/ })).toHaveCount(0);
  await expect(page.getByRole('option', { name: /^Second tag only(,|$)/ })).toHaveCount(0);

  await openTagMenu();
  await choose(tagB);
  await expect(menu.getByRole('option', { name: tagB, exact: true })).toHaveAttribute('aria-selected', 'false');
  await choose(text.filters.clearSelection);
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option', { name: /^First tag only(,|$)/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /^Second tag only(,|$)/ })).toBeVisible();

  await openTagMenu();
  await choose(tagA);
  await choose(tagB);
  await page.keyboard.press('Escape');
  const reset = page.getByRole('button', { name: text.filters.reset, exact: true });
  if (touch) await reset.tap();
  else await reset.click();
  await expect(page.getByRole('option', { name: /^First tag only(,|$)/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /^Second tag only(,|$)/ })).toBeVisible();
}

for (const [language, width, height] of [
  ['en', 375, 800], ['en', 768, 900], ['en', 1024, 900], ['en', 1440, 900], ['en', 800, 375],
  ['de', 375, 800], ['fr', 375, 800], ['es', 375, 800],
] as const) {
  test(`AND tag filter in ${language} at ${width}x${height}`, async ({ page, request }, testInfo) => {
    await checkTagFilter(page, request, testInfo, language, width, height);
  });
}

test.describe('touch tag filtering', () => {
  test.use({ hasTouch: true });
  test('selects, deselects, clears and resets tags by touch', async ({ page, request }, testInfo) => {
    await checkTagFilter(page, request, testInfo, 'en', 375, 800, true);
  });
});

test('filter labels are shown in full and clear of the arrow in every language', async ({ page, request }, testInfo) => {
  test.setTimeout(420_000);
  await loginWithDeterministicProject(page, request, 'filter-labels', { loginAsAdmin: true });
  // A tag, so the tag field is offered too.
  const species = (await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/crop-species/')).results[0];
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: species.name, variety: `Filter labels ${Date.now()}`, crop_species: species.id, tags: [tagA],
    cultivation_types: ['pre_cultivation'], cultivation_type: 'pre_cultivation',
    growth_duration_pre_cultivation_days: 42, harvest_duration_days: 14,
  });
  // A selected entry, so the library offers its filters at every width.
  const { public_crop: entry } = await apiRequest<{ public_crop: { id: number } }>(
    page, 'POST', `/crops/${crop.id}/publish-public/`,
    { accepted_public_library_terms: true, crop_species_id: species.id, original_language_code: 'de' },
  );
  const cutOff: string[] = [];
  for (const [language, text] of Object.entries({ de, en, fr, es, it, pt, nl, sv })) {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
    await page.evaluate(choice => {
      localStorage.setItem('ui.language', choice);
      localStorage.setItem('ui.language.pendingChoice', choice);
    }, language);
    for (const width of [1440, 1024, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [view, path, popoverId] of [
        ['my-crops', `/app/crops?cropId=${crop.id}`, '#crop-filters-popover'],
        ['library', `/app/crop-library?cropId=${entry.id}`, '#public-crop-filters-popover'],
      ]) {
        // The app may still be reloading itself after the language change.
        await expect(async () => { await page.goto(path); }).toPass();
        await expect(page.locator('html')).toHaveAttribute('lang', language);
        const open = page.getByRole('button', { name: text.filters.openAdvanced, exact: true });
        const selector = page.getByRole('button', { name: text.selectCrop, exact: true });
        await expect(open.or(selector).first()).toBeVisible();
        if (!await open.isVisible()) await selector.click();
        await open.click();
        const popover = page.locator(popoverId);
        await expect(popover.locator('label', { hasText: text.filters.nutrientDemand })).toBeVisible();
        if (view === 'my-crops') {
          // A chosen sowing month adds the growing environment field.
          const environment = popover.locator('#crop-sowing-environment-filter-label');
          if (!await environment.isVisible()) {
            await popover.getByRole('combobox', { name: text.filters.sowingMonth, exact: true }).click();
            await page.getByRole('option').nth(1).click();
          }
          await expect(environment).toBeVisible();
        }
        const name = `${view}-${language}-${width}`;
        await page.screenshot({ path: testInfo.outputPath(`filters-${name}.png`), animations: 'disabled' });
        const hidden = await popover.locator('.MuiFormControl-root').evaluateAll(fields => fields.flatMap(field => {
          const label = field.querySelector(':scope > label');
          if (!label) return [];
          const arrow = field.querySelector('.MuiSelect-icon, .MuiAutocomplete-popupIndicator');
          // A label moved into the outline is clear of the arrow.
          const covered = arrow !== null && label.getAttribute('data-shrink') !== 'true'
            && label.getBoundingClientRect().right > arrow.getBoundingClientRect().left;
          return covered || label.scrollWidth > label.clientWidth ? [label.textContent] : [];
        }));
        cutOff.push(...hidden.map(label => `${name}: ${label}`));
        await page.keyboard.press('Escape');
      }
    }
  }
  expect(cutOff).toEqual([]);
});
