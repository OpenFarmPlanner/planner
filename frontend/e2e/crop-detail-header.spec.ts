import { expect, test, type Locator } from '@playwright/test';
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, setViewportPreset, VIEWPORTS, waitForPageStable } from './utils';

// The Kultur detail header pins its actions top-right and lets the crop name
// wrap instead: a long name must never push "Bearbeiten"/"Anbauplan hinzufügen"
// onto a line of their own, and must never slide underneath them either.
// Asserted geometrically rather than by screenshot so the failure message says
// which of the two broke, at which viewport.
const SHORT_NAME = 'Kresse';
const LONG_NAME = 'Blattsenf Grün im Schnee (Winter)';

// Matches ACTION_LABEL_BREAKPOINT in components/buttons/segmentedControlStyles.ts.
const LABEL_BREAKPOINT_PX = 1200;

async function boundingBox(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test('keeps the Kultur header actions top-right at every viewport', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `crop-header-${testInfo.workerIndex}`);
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const cropIds: Record<string, number> = {};
  for (const name of [SHORT_NAME, LONG_NAME]) {
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name });
    cropIds[name] = crop.id;
  }

  for (const viewport of VIEWPORTS) {
    await setViewportPreset(page, viewport);
    const labelsCollapsed = viewport.width < LABEL_BREAKPOINT_PX;

    for (const name of [SHORT_NAME, LONG_NAME]) {
      await page.goto(`/app/crops?cropId=${cropIds[name]}`);
      await waitForPageStable(page, /Kulturbibliothek/i);

      const header = page.getByTestId('crop-detail-header');
      await expect(header).toBeVisible();
      const title = header.locator('h2, [data-testid="crop-title-selector-label"]').first();
      const editButton = header.getByRole('button', { name: 'Bearbeiten' });

      const headerBox = await boundingBox(header);
      const titleBox = await boundingBox(title);
      const editBox = await boundingBox(editButton);

      expect(
        editBox.y - headerBox.y,
        `${viewport.key}/${name}: actions were pushed below the title row`,
      ).toBeLessThan(8);
      expect(
        titleBox.x + titleBox.width,
        `${viewport.key}/${name}: the title runs underneath the actions`,
      ).toBeLessThanOrEqual(editBox.x + 1);

      const editLabel = editButton.getByTestId('detail-page-action-label');
      if (labelsCollapsed) {
        await expect(editLabel).toBeHidden();
        await editButton.hover();
        await expect(page.getByRole('tooltip')).toHaveText('Bearbeiten');
        await page.mouse.move(0, 0);
      } else {
        await expect(editLabel).toBeVisible();
      }
    }
  }
});

// A library entry can carry a variety name with no break opportunity, such as a
// URL (#2901). It must wrap inside the header card instead of running past it.
test('wraps a long unbreakable variety name inside the Kultur header card', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `crop-header-variety-${testInfo.workerIndex}`);
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const longVariety = `https://example.org/${'b'.repeat(120)}`;
  const normalVariety = 'Rote Sorte';
  const cropIds: Record<string, number> = {};
  for (const variety of [longVariety, normalVariety]) {
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: SHORT_NAME, variety });
    cropIds[variety] = crop.id;
  }

  const viewports = [
    { key: 'phone', width: 375, height: 800 },
    { key: 'phone-landscape', width: 800, height: 375 },
    { key: 'desktop', width: 1440, height: 900 },
  ];
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    for (const variety of [longVariety, normalVariety]) {
      await page.goto(`/app/crops?cropId=${cropIds[variety]}`);
      await waitForPageStable(page, /Kulturbibliothek/i);

      const header = page.getByTestId('crop-detail-header');
      const varietyText = page.getByTestId('crop-detail-variety');
      await expect(varietyText).toHaveText(variety);
      const card = header.locator('xpath=ancestor::*[contains(@class, "MuiCard-root")][1]');
      const cardBox = await boundingBox(card);
      const varietyBox = await boundingBox(varietyText);
      expect(
        varietyBox.x + varietyBox.width,
        `${viewport.key}/${variety.slice(0, 20)}: the variety box runs past the header card`,
      ).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
      // The text itself may overflow a box that still fits the card.
      const textOverflow = await varietyText.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(textOverflow, `${viewport.key}/${variety.slice(0, 20)}: the variety text overflows its line`)
        .toBeLessThanOrEqual(1);
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({
        path: testInfo.outputPath(`crop-header-variety-${viewport.key}-${variety === longVariety ? 'long' : 'normal'}.png`),
      });
    }
  }
});

// The "variety renamed" notice of the library update dialog quotes both
// variety names and must wrap an unbreakable one as well (#2901).
test.describe('library update dialog variety notice', () => {
test('wraps a long unbreakable variety name in the library update dialog notice', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(
    page, request, `crop-update-variety-${testInfo.workerIndex}`, { loginAsAdmin: true, libraryModerator: true },
  );
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const species = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/crop-species/');
  const speciesId = species.results[0]?.id;
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: species.results[0]?.name,
    variety: `Wandelsorte ${Date.now()}`,
    crop_species: speciesId,
    growth_duration_days: 40,
    harvest_duration_days: 14,
  });
  const published = await apiRequest<{ public_crop: { id: number } }>(
    page,
    'POST',
    `/crops/${crop.id}/publish-public/`,
    { accepted_public_library_terms: true, crop_species_id: speciesId, original_language_code: 'de' },
  );
  await apiRequest(page, 'PATCH', `/public-crops/${published.public_crop.id}/`, { growth_duration_days: 55 });

  // Renaming a public variety needs a platform administrator, so the rename is
  // injected into the otherwise real update response.
  const longVariety = `https://example.org/${'b'.repeat(120)}`;
  await page.route(new RegExp(`/crops/${crop.id}/public-update/(\\?.*)?$`), async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.changes = [
      { ...body.changes[0], field: 'variety', local_value: 'Kurz', public_value: longVariety },
      ...body.changes,
    ];
    await route.fulfill({ response, json: body });
  });

  const dialog = page.getByRole('dialog', { name: 'Aktualisierung aus der Bibliothek' });
  for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.goto(`/app/crops?cropId=${crop.id}`);
    await waitForPageStable(page, /Kulturbibliothek/i);
    await page.getByTestId('crop-detail-badge-row').getByRole('button', { name: 'Aus Bibliothek übernehmen' }).click();
    const notice = dialog.getByTestId('crop-public-update-variety-change');
    await expect(notice).toBeVisible();
    const textOverflow = await notice.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(textOverflow, `${viewport.width}px: the variety notice overflows`).toBeLessThanOrEqual(1);
    const message = notice.locator('.MuiAlert-message');
    expect(await message.evaluate((el) => el.scrollWidth - el.clientWidth), `${viewport.width}px: the notice text overflows`)
      .toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`update-dialog-variety-${viewport.width}.png`) });
    // A phone gets the whole screen (#3451), wider layouts keep the margin.
    const box = await dialog.boundingBox();
    expect(box?.width === viewport.width && box?.height === viewport.height, `${viewport.width}px: full screen`)
      .toBe(viewport.width < 600);
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeHidden();
  }
});
});
