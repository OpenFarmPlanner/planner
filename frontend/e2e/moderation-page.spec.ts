import { expect, test } from '@playwright/test';
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, resetE2EScenario, waitForPageStable } from './utils';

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
        const species = await apiRequest<{ id: number }>(page, 'POST', '/crop-species/', {
          name: `${prefix} ${String(index).padStart(2, '0')}`,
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
      const decided = rows.filter({ hasText: `${prefix} 07` });
      const next = rows.filter({ hasText: `${prefix} 08` });
      await decided.evaluate((row) => row.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: testInfo.outputPath(`moderation-before-decision-${width}.png`), animations: 'disabled' });
      const before = (await decided.boundingBox())!;
      await decided.getByRole('button', { name: 'Ablehnen' }).click();

      await expect(rows).toHaveCount(13);
      await expect(next.getByRole('button', { name: 'Annehmen' })).toBeFocused();
      await expect(next).toBeInViewport();
      expect(Math.abs((await next.boundingBox())!.y - before.y)).toBeLessThanOrEqual(2);
      await page.screenshot({ path: testInfo.outputPath(`moderation-after-decision-${width}.png`), animations: 'disabled' });

      // A reload and Back lead to the same tab again.
      await page.reload();
      await expect(page.getByRole('tab', { name: /^Kulturarten/ })).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('tab', { name: /^Mitwirkende/ }).click();
      await waitForPageStable(page);
      await expectNoHorizontalPageOverflow(page);
      await expect(page.getByRole('tab', { name: /^Mitwirkende/ })).toBeInViewport();
      await page.screenshot({ path: testInfo.outputPath(`moderation-tabs-contributors-${width}.png`), animations: 'disabled' });
      await page.goBack();
      await expect(page.getByRole('tab', { name: /^Kulturarten/ })).toHaveAttribute('aria-selected', 'true');
      for (const name of [/^Krankheiten & Schädlinge/, /^Veröffentlicht & entfernt/]) {
        await page.getByRole('tab', { name }).click();
        await waitForPageStable(page);
        await expectNoHorizontalPageOverflow(page);
        await page.screenshot({
          path: testInfo.outputPath(`moderation-tab-${name.source.slice(1, 6)}-${width}.png`),
          animations: 'disabled',
        });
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
