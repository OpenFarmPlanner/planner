import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  apiRequest, expectNoHorizontalPageOverflow, logInFixtureInvitee, loginWithDeterministicProject, resetE2EScenario,
  waitForPageStable,
} from './utils';

/** The whole row checkbox lies in its cell, uncovered and on the axis of "select all". */
async function expectWholeRowCheckbox(table: Locator, row: Locator): Promise<void> {
  const cell = row.locator('td').first();
  const checkbox = cell.locator('.MuiCheckbox-root');
  const header = (await table.locator('thead th').first().locator('.MuiCheckbox-root').boundingBox())!;
  await checkbox.scrollIntoViewIfNeeded();
  const cellBox = (await cell.boundingBox())!;
  const box = (await checkbox.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.x).toBeGreaterThanOrEqual(cellBox.x - 0.5);
  expect(box.x + box.width).toBeLessThanOrEqual(cellBox.x + cellBox.width + 0.5);
  expect(Math.abs(box.x - header.x)).toBeLessThanOrEqual(0.5);
  // The pinned name column would paint over an overflowing checkbox.
  expect(await checkbox.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    // A disabled checkbox takes no pointer events, so the hit is its wrapper in the cell.
    return element.closest('td')!.contains(document.elementFromPoint(rect.right - 2, rect.top + rect.height / 2));
  })).toBe(true);
}

for (const { width, height } of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
  test(`a moderation decision keeps the moderator in place in its tab at ${width}px`, async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    const scenario = `moderation-in-place-${width}-${Date.now()}`;
    const prefix = `Synthetic queue ${scenario}`;
    const created: number[] = [];
    await page.setViewportSize({ width, height });
    try {
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, libraryModerator: true });
      for (let index = 0; index < 14; index++) {
        const name = `${prefix} ${String(index).padStart(2, '0')}`;
        // Only the first proposal is complete, so it has the one enabled row checkbox.
        const species = await apiRequest<{ id: number }>(page, 'POST', '/crop-species/', {
          name,
          translations: index === 0 ? ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv']
            .map((code) => ({ language_code: code, common_name: `${name} ${code}` })) : [],
        });
        created.push(species.id);
      }
      await page.goto('/app/public-library-moderation');
      await waitForPageStable(page);
      await page.screenshot({ path: testInfo.outputPath(`moderation-tabs-default-${width}.png`), animations: 'disabled' });
      await page.getByRole('tab', { name: /^Kulturarten/ }).click();
      await expect(page).toHaveURL(/\?tab=species$/);
      await expect(page.getByRole('tab', { name: /^Kulturarten \(\d+\)$/ })).toHaveAttribute('aria-selected', 'true');
      await expectNoHorizontalPageOverflow(page);

      const table = page.getByRole('table', { name: 'Kulturart-Vorschläge' });
      const rows = table.locator('tbody tr').filter({ hasText: prefix });
      await expect(rows).toHaveCount(14);
      await expectWholeRowCheckbox(table, rows.filter({ hasText: `${prefix} 00` }));
      await expectWholeRowCheckbox(table, rows.filter({ hasText: `${prefix} 01` }));
      const region = page.getByRole('region', { name: 'Kulturart-Vorschläge' });
      await region.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
      await expectWholeRowCheckbox(table, rows.filter({ hasText: `${prefix} 00` }));
      await region.evaluate((element) => { element.scrollLeft = 0; });
      if (width === 1440) {
        await rows.filter({ hasText: `${prefix} 01` }).locator('td .MuiCheckbox-root').hover({ force: true });
        // Named, because the tooltip the pointer came from may still be closing.
        await expect(page.getByRole('tooltip').filter({ hasText: 'Für das gesammelte Annehmen' })).toBeVisible();
      }
      const decided = rows.filter({ hasText: `${prefix} 07` });
      const next = rows.filter({ hasText: `${prefix} 08` });
      await decided.evaluate((row) => row.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: testInfo.outputPath(`moderation-before-decision-${width}.png`), animations: 'disabled' });
      const before = (await decided.boundingBox())!;
      await decided.getByRole('button', { name: 'Ablehnen' }).focus();
      await page.keyboard.press('Enter');

      await expect(rows).toHaveCount(13);
      // Focus goes to the next entry, never onto an action, so a second Enter does nothing.
      await expect(next).toBeFocused();
      // The row shows the keyboard focus on its cells.
      await expect(next.locator('td').first()).not.toHaveCSS('box-shadow', 'none');
      await page.keyboard.press('Enter');
      await expect(rows).toHaveCount(13);
      await expect(next).toBeInViewport();
      expect(Math.abs((await next.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2);
      await page.screenshot({ path: testInfo.outputPath(`moderation-after-decision-${width}.png`), animations: 'disabled' });

      // A reload and Back lead to the same tab again.
      await page.reload();
      await expect(page.getByRole('tab', { name: /^Kulturarten/ })).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('tab', { name: /^Mitwirkende/ }).click();
      await expect(page.getByRole('tab', { name: /^Mitwirkende/ })).toHaveAttribute('aria-selected', 'true');
      await waitForPageStable(page);
      await expectNoHorizontalPageOverflow(page);
      await expect(page.getByRole('tab', { name: /^Mitwirkende/ })).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`moderation-tabs-contributors-${width}.png`), animations: 'disabled' });
      await page.goBack();
      await expect(page.getByRole('tab', { name: /^Kulturarten/ })).toHaveAttribute('aria-selected', 'true');
      const tabs = [
        ['contributions', /^Beiträge/], ['species', /^Kulturarten/], ['plant-health', /^Krankheiten & Schädlinge/],
        ['published', /^Veröffentlicht & entfernt/], ['contributors', /^Mitwirkende/],
      ] as const;
      for (const [id, name] of tabs) {
        const tab = page.getByRole('tab', { name });
        await tab.click();
        // The switch paints after the click; without this the previous tab gets checked.
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tabpanel', { name })).toBeVisible();
        // The tab bar scrolls the chosen tab into view with a short animation.
        await expect(tab).toBeInViewport({ ratio: 0.99 });
        await waitForPageStable(page);
        await expectNoHorizontalPageOverflow(page);
        await page.screenshot({ path: testInfo.outputPath(`moderation-tab-${id}-${width}.png`), animations: 'disabled' });
      }
    } finally {
      // Species proposals are global, so they must not stay behind for other specs.
      for (const id of created) {
        await apiRequest(page, 'POST', `/crop-species/${id}/reject/`, {}).catch(() => undefined);
      }
      await resetE2EScenario(request, scenario);
    }
  });
}

test('an admin invites a moderator, who accepts in the account settings and can be removed', async ({ page, request, browser }, testInfo) => {
  test.setTimeout(180_000);
  const scenario = `moderator-role-${Date.now()}`;
  const sizes = [[375, 800], [768, 900], [1024, 900], [1440, 900], [800, 375]] as const;
  const invitedContext = await browser.newContext({ locale: 'de-DE' });
  const invited = await invitedContext.newPage();
  /** A screenshot and the overflow check at every reviewed size, ending on desktop. */
  const review = async (target: Page, name: string, focus: Locator): Promise<void> => {
    for (const [width, height] of sizes) {
      await target.setViewportSize({ width, height });
      await waitForPageStable(target);
      await focus.evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await expectNoHorizontalPageOverflow(target);
      await target.screenshot({ path: testInfo.outputPath(`${name}-${width}x${height}.png`), animations: 'disabled' });
    }
    await target.setViewportSize({ width: 1440, height: 900 });
  };
  try {
    const fixture = await loginWithDeterministicProject(page, request, scenario, {
      loginAsAdmin: true, libraryAdmin: true,
    });
    await page.goto('/app/public-library-moderation?tab=contributors');
    await page.getByRole('button', { name: 'Moderator einladen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Moderator einladen' });
    await dialog.getByRole('button', { name: 'Einladen' }).click();
    await expect(dialog.getByRole('textbox', { name: 'E-Mail-Adresse' })).toBeFocused();
    await expect(dialog.getByText('Bitte gib eine E-Mail-Adresse ein.')).toBeVisible();
    await page.setViewportSize({ width: 375, height: 800 });
    await page.screenshot({ path: testInfo.outputPath('invite-dialog-375x800.png'), animations: 'disabled' });
    await dialog.getByRole('textbox', { name: 'E-Mail-Adresse' }).fill(fixture.invitee.email);
    await dialog.getByRole('button', { name: 'Einladen' }).click();
    await expect(dialog).toBeHidden();
    const invitations = page.getByRole('list', { name: 'Offene Einladungen' });
    await expect(invitations).toContainText(fixture.invitee.email);
    await review(page, 'moderators-invited', invitations);

    await logInFixtureInvitee(invited, fixture);
    await invited.goto('/app/account-settings#moderator-role');
    const accept = invited.getByRole('button', { name: 'Einladung annehmen' });
    await expect(accept).toBeInViewport();
    await review(invited, 'account-invitation', accept);
    await invited.getByRole('textbox', { name: 'Name im Moderationsteam' }).fill('E2E Moderationsteam');
    await accept.click();
    const giveUp = invited.getByRole('button', { name: 'Moderatorrolle abgeben' });
    await expect(giveUp).toBeVisible();
    await review(invited, 'account-moderator', giveUp);

    await page.reload();
    const moderators = page.getByRole('list', { name: 'Moderatoren' });
    // The list is global, so other specs' moderators may be in it too.
    const remove = moderators.getByRole('button', { name: `${fixture.invitee.email} die Rolle entziehen` });
    await expect(remove).toHaveCount(1);
    await page.getByRole('button', { name: 'Verlauf anzeigen' }).click();
    await expect(page.getByRole('list', { name: 'Verlauf der Moderatorrolle' })).toContainText('angenommen');
    await review(page, 'moderators-list', remove);
    await remove.click();
    const confirm = page.getByRole('dialog', { name: 'Moderatorrolle entziehen?' });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.screenshot({ path: testInfo.outputPath('remove-confirm-375x800.png'), animations: 'disabled' });
    await confirm.getByRole('button', { name: 'Rolle entziehen' }).click();
    await expect(remove).toHaveCount(0);

    await invited.reload();
    await expect(invited.getByRole('textbox', { name: 'Warum möchtest du moderieren?' })).toBeVisible();
  } finally {
    await invitedContext.close();
    await resetE2EScenario(request, scenario);
  }
});
