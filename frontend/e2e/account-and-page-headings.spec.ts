import { expect, test } from '@playwright/test';
import de from '../src/i18n/locales/de/account.json' with { type: 'json' };
import en from '../src/i18n/locales/en/account.json' with { type: 'json' };
import es from '../src/i18n/locales/es/account.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/account.json' with { type: 'json' };
import it from '../src/i18n/locales/it/account.json' with { type: 'json' };
import nl from '../src/i18n/locales/nl/account.json' with { type: 'json' };
import pt from '../src/i18n/locales/pt/account.json' with { type: 'json' };
import frCrops from '../src/i18n/locales/fr/crops.json' with { type: 'json' };
import frNavigation from '../src/i18n/locales/fr/navigation.json' with { type: 'json' };
import frNotifications from '../src/i18n/locales/fr/notifications.json' with { type: 'json' };
import { apiRequest, expectNoHorizontalPageOverflow, expectTopbarControlsSeparate, loginWithDeterministicProject } from './utils';

test('moderation and notification history have one fully readable heading', async ({ page, request }, info) => {
  await loginWithDeterministicProject(page, request, 'account-copy-headings', { loginAsAdmin: true, libraryModerator: true });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
  for (const [width, height] of [[375, 800], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    const main = page.getByRole('main');
    for (const [route, title] of [
      ['public-library-moderation', frNavigation.publicLibraryModeration],
      ['notifications', frNotifications.history.title],
    ]) {
      await page.goto('/app/' + route);
      const heading = page.getByRole('heading', { level: 1, name: title, exact: true });
      await expect(heading).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(main.getByText(title, { exact: true })).toHaveCount(0);
      expect(await heading.evaluate(element => element.scrollWidth <= element.clientWidth + 1
        && element.scrollHeight <= element.clientHeight + 1
        && element.clientHeight <= 2 * parseFloat(getComputedStyle(element).lineHeight) + 1)).toBe(true);
      await expect(page).toHaveTitle(title + ' – OpenFarmPlanner');
      if (route === 'public-library-moderation') {
        const contributions = frCrops.library.moderation.contributions.title;
        const queue = main.getByRole('region', { name: contributions, exact: true });
        await expect(queue.getByRole('heading', { level: 2, name: contributions, exact: true })).toBeVisible();
      } else {
        await expect(main.getByRole('button', { name: frNotifications.history.back, exact: true })).toBeVisible();
        await expect(main.getByRole('button', { name: frNotifications.markAllRead.label, exact: true })).toBeDisabled();
      }
      await expectNoHorizontalPageOverflow(page);
      await expectTopbarControlsSeparate(page);
      await page.screenshot({path: info.outputPath(route + '-' + width + '.png'), animations: 'disabled'});
    }
  }
});

test('the delete dialog presents one complete alert and keeps the confirmation gates', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await loginWithDeterministicProject(page, request, 'account-copy-deletion', { loginAsAdmin: true });
  await page.goto('/app/account-settings#delete-account');
  const deletionRequests: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/auth/account/delete-request/')) deletionRequests.push(request.method());
  });

  for (const [language, text] of Object.entries({ de, en, es, fr, it, nl, pt })) {
    const width = language === 'de' ? 1440 : 375;
    await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await page.getByRole('button', { name: text.deleteButton, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: text.dialogTitle, exact: true });
    const consequences = text.deleteDescription + ' ' + text.restoreDescription;
    await expect(dialog.getByRole('alert')).toHaveText(consequences);
    await expect(dialog).toHaveAccessibleDescription(consequences);
    await expect(dialog.getByText(text.deleteDescription, { exact: false })).toHaveCount(1);
    const confirm = dialog.getByRole('button', { name: text.confirmDelete, exact: true });
    const password = dialog.getByLabel(text.currentPassword, { exact: true });
    const phrase = dialog.getByRole('textbox', { name: text.deletePhraseLabel, exact: true });
    await expect(confirm).toBeDisabled();
    await phrase.fill(text.deletePhrase);
    await expect(confirm).toBeDisabled();
    await expectNoHorizontalPageOverflow(page);
    if (['de', 'es', 'fr'].includes(language)) {
      await page.screenshot({path: info.outputPath('deletion-' + language + '-' + width + '.png'), animations: 'disabled'});
    }
    await password.fill('test password entered only to inspect the confirmation state');
    await expect(confirm).toBeEnabled();
    await phrase.fill('wrong phrase');
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('button', { name: text.cancel, exact: true }).click();
    await expect(dialog).toBeHidden();
  }
  expect(deletionRequests).toEqual([]);
});
