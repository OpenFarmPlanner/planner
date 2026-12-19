import { expect, test, type Locator, type Page } from '@playwright/test';
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from '../src/utils/globalSnackbar';
import deCommon from '../src/i18n/locales/de/common.json' with { type: 'json' };
import deCrops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import deNavigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };
import { apiRequest, loginWithDeterministicProject, waitForPageStable } from './utils';

// Browser routing cannot intercept requests handled by a service worker.
test.use({ serviceWorkers: 'block' });

const RESPONSIVE_VIEWPORTS: ReadonlyArray<readonly [number, number]> = [
  [1440, 900],
  [375, 800],
  [800, 375],
];

async function expectSnackbarVisibleAboveDialog(
  page: Page,
  dialog: Locator,
  alert: Locator,
  label: string,
): Promise<void> {
  await expect(dialog, `${label}: dialog must stay visible`).toBeVisible();
  await expect(alert, `${label}: alert snackbar must be visible`).toBeVisible();

  const readMetrics = () => alert.evaluate((alertEl) => {
    const snackbarRoot = alertEl.closest('.MuiSnackbar-root') as HTMLElement | null;
    const dialogEl = document.querySelector('[role="dialog"]') as HTMLElement | null;
    const modalRoot = dialogEl?.closest('.MuiModal-root') as HTMLElement | null;
    const messageEl = alertEl.querySelector('.MuiAlert-message') as HTMLElement | null;
    const closeBtn = alertEl.querySelector('button') as HTMLElement | null;

    const withinViewport = (rect: DOMRect | null) => {
      if (!rect || rect.width <= 0 || rect.height <= 0) return false;
      return (
        rect.left >= -1
        && rect.top >= -1
        && rect.right <= window.innerWidth + 1
        && rect.bottom <= window.innerHeight + 1
      );
    };

    const hitTestInside = (target: HTMLElement | null, container: HTMLElement) => {
      if (!target) return false;
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return Boolean(hit && (hit === container || container.contains(hit)));
    };

    let effectiveOpacity = 1;
    let cursor: HTMLElement | null = alertEl as HTMLElement;
    while (cursor) {
      const opacity = Number.parseFloat(window.getComputedStyle(cursor).opacity || '1');
      if (!Number.isNaN(opacity)) effectiveOpacity *= opacity;
      cursor = cursor.parentElement;
    }

    return {
      portaledToBody: snackbarRoot?.parentElement === document.body,
      ariaHiddenAncestor: alertEl.closest('[aria-hidden="true"]') !== null,
      snackbarZIndex: snackbarRoot ? Number(window.getComputedStyle(snackbarRoot).zIndex) : 0,
      modalZIndex: modalRoot ? Number(window.getComputedStyle(modalRoot).zIndex) : 0,
      effectiveOpacity,
      alertInViewport: withinViewport(alertEl.getBoundingClientRect()),
      messageInViewport: withinViewport(messageEl?.getBoundingClientRect() ?? null),
      closeInViewport: withinViewport(closeBtn?.getBoundingClientRect() ?? null),
      messageUnoccluded: hitTestInside(messageEl, alertEl as HTMLElement),
      closeButtonUnoccluded: closeBtn ? hitTestInside(closeBtn, closeBtn) : false,
      horizontalPageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });

  // Wait for MUI Snackbar's Grow enter transition to settle before measuring opacity and hit-testing.
  await expect.poll(async () => (await readMetrics()).effectiveOpacity, {
    message: `${label}: snackbar enter transition must reach full opacity`,
  }).toBeGreaterThan(0.95);

  const metrics = await readMetrics();
  expect(metrics.portaledToBody, `${label}: snackbar must portal directly into document.body`).toBe(true);
  expect(metrics.ariaHiddenAncestor, `${label}: snackbar must not sit inside aria-hidden="true"`).toBe(false);
  expect(metrics.snackbarZIndex, `${label}: snackbar zIndex must exceed dialog modal zIndex`).toBeGreaterThan(metrics.modalZIndex);
  expect(metrics.effectiveOpacity, `${label}: snackbar must not be dimmed`).toBeGreaterThan(0.95);
  expect(metrics.alertInViewport, `${label}: alert box must fit inside viewport`).toBe(true);
  expect(metrics.messageInViewport, `${label}: message text must fit inside viewport`).toBe(true);
  expect(metrics.closeInViewport, `${label}: close button must fit inside viewport`).toBe(true);
  expect(metrics.messageUnoccluded, `${label}: alert message must not be covered by dialog or backdrop`).toBe(true);
  expect(metrics.closeButtonUnoccluded, `${label}: close button must be top hit target`).toBe(true);
  expect(metrics.horizontalPageOverflow, `${label}: must not introduce horizontal page overflow`).toBeLessThanOrEqual(1);
}

test('keeps error snackbar visible, accessible and dismissible above the Update from library dialog', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(
    page,
    request,
    `snackbar-update-dialog-${testInfo.workerIndex}`,
    { loginAsAdmin: true, libraryModerator: true },
  );
  await page.goto('/app/crops');
  await waitForPageStable(page, /Kulturbibliothek/i);

  const species = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/crop-species/');
  const speciesId = species.results[0]?.id;
  const suffix = Date.now();
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: `Snackbar Update ${suffix}`,
    variety: `Sorte ${suffix}`,
    crop_species: speciesId,
    growth_duration_days: 45,
    harvest_duration_days: 14,
  });
  const published = await apiRequest<{ public_crop: { id: number } }>(
    page,
    'POST',
    `/crops/${crop.id}/publish-public/`,
    { accepted_public_library_terms: true, crop_species_id: speciesId, original_language_code: 'de' },
  );
  await apiRequest(page, 'PATCH', `/public-crops/${published.public_crop.id}/`, {
    growth_duration_days: 60,
  });
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, {
    growth_duration_days: 50,
  });

  await page.route(
    new RegExp(`/api/public-crops/${published.public_crop.id}/import/?$`),
    (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'Simulated apply error' }) }),
  );

  await page.goto(`/app/crops?cropId=${crop.id}`);
  await waitForPageStable(page, /Kulturbibliothek/i);

  const pullButton = page.getByTestId('crop-detail-badge-row').getByRole('button', {
    name: deCrops.library.libraryAction.pullUpdate,
  });
  await expect(pullButton).toBeVisible();
  await pullButton.click();

  const dialog = page.getByRole('dialog', { name: deCrops.library.publicUpdate.dialogTitle });
  await expect(dialog).toBeVisible();

  const [failed] = await Promise.all([
    page.waitForResponse((response) => response.url().includes(`/public-crops/${published.public_crop.id}/import/`) && response.status() === 500),
    dialog.getByRole('button', { name: deCrops.library.publicUpdate.apply }).click(),
  ]);
  expect(failed.status()).toBe(500);

  // Locate without includeHidden so accessibility exposure is asserted directly.
  const alert = page.getByRole('alert').filter({ hasText: deCrops.library.publicUpdate.applyError });
  for (const [width, height] of RESPONSIVE_VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await expectSnackbarVisibleAboveDialog(page, dialog, alert, `PublicCropUpdateDialog ${width}x${height}`);
  }

  // Clicking inside the dialog must not dismiss the error snackbar via clickaway.
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.getByRole('heading', { name: deCrops.library.publicUpdate.dialogTitle }).click();
  await expect(alert).toBeVisible();

  // Keyboard Tab stays trapped inside the open dialog.
  await page.keyboard.press('Tab');
  const focusInsideDialog = await dialog.evaluate((el) => el.contains(document.activeElement));
  expect(focusInsideDialog).toBe(true);

  // Dismissing the snackbar closes only the snackbar and keeps the dialog usable.
  await alert.getByRole('button', { name: deCommon.actions.close }).click();
  await expect(alert).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: deCommon.actions.cancel }).click();
  await expect(dialog).toBeHidden();
});

test('keeps page-level and global error snackbars visible above Versionsverlauf and export dialogs on Crops', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(
    page,
    request,
    `snackbar-crops-dialogs-${testInfo.workerIndex}`,
    { loginAsAdmin: true },
  );
  const crop = await apiRequest<{ id: number; name: string }>(page, 'POST', '/crops/', {
    name: `Snackbar Versions ${Date.now()}`,
    growth_duration_days: 40,
    harvest_duration_days: 12,
    notes: 'Version 1',
  });
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { notes: 'Version 2' });

  // 1) Page-level Crops AlertSnackbar while the Crops export dialog is open.
  const companionList = /\/api\/crop-companions\/(?:\?.*)?$/;
  await page.route(companionList, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
  await page.goto(`/app/crops?cropId=${crop.id}`);
  await expect(page.getByRole('heading', { name: crop.name, exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');

  await page.getByRole('button', { name: deNavigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: deNavigation.commandPalette.allPageShortcuts.crops.exportAll }).click();
  const exportDialog = page.getByRole('dialog', { name: deCrops.export.dialogTitle, exact: true });
  await expect(exportDialog).toBeVisible();

  const [exportFailed] = await Promise.all([
    page.waitForResponse((response) => response.url().includes('/api/crop-companions/') && response.status() === 503),
    exportDialog.getByRole('button', { name: deCrops.export.submit, exact: true }).click(),
  ]);
  expect(exportFailed.status()).toBe(503);

  const exportAlert = page.getByRole('alert').filter({ hasText: deCrops.messages.fetchError });
  for (const [width, height] of RESPONSIVE_VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await expectSnackbarVisibleAboveDialog(page, exportDialog, exportAlert, `CropsExportDialog ${width}x${height}`);
  }
  await exportAlert.getByRole('button').click();
  await expect(exportAlert).toBeHidden();
  await expect(exportDialog).toBeVisible();
  await exportDialog.getByRole('button', { name: deCrops.export.cancel, exact: true }).click();
  await expect(exportDialog).toBeHidden();
  await page.unroute(companionList);

  // 2) Versionsverlauf (CropsHistoryDialog) open while a global error snackbar is shown.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: deCrops.buttons.moreActions, exact: true }).click();
  await page.getByRole('menuitem', { name: deCrops.buttons.versions, exact: true }).click();
  const historyDialog = page.getByRole('dialog', { name: deCrops.history.titles.crop, exact: true });
  await expect(historyDialog).toBeVisible();

  await page.evaluate(
    ([eventName, detail]) => {
      window.dispatchEvent(new CustomEvent<GlobalSnackbarDetail>(eventName, { detail }));
    },
    [GLOBAL_SNACKBAR_EVENT, { message: deCrops.messages.fetchError, severity: 'error' }] as const,
  );

  const historyAlert = page.locator('.MuiSnackbar-root').getByRole('alert').filter({
    hasText: deCrops.messages.fetchError,
  });
  for (const [width, height] of RESPONSIVE_VIEWPORTS) {
    await page.setViewportSize({ width, height });
    await expectSnackbarVisibleAboveDialog(page, historyDialog, historyAlert, `CropsHistoryDialog ${width}x${height}`);
  }

  // Keyboard Tab remains trapped inside Versionsverlauf and dismiss leaves it open.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Tab');
  const historyFocusInside = await historyDialog.evaluate((el) => el.contains(document.activeElement));
  expect(historyFocusInside).toBe(true);

  await historyAlert.getByRole('button', { name: deCommon.actions.close }).click();
  await expect(historyAlert).toBeHidden();
  await expect(historyDialog).toBeVisible();
});
