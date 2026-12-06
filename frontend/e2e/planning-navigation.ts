import { type Page } from '@playwright/test';

/** Follow the same destination in the desktop sidebar or the phone drawer. */
export async function openPlanningDestination(page: Page, destination: 'graphic-planning' | 'fields-beds') {
  const menu = page.getByTestId('mobile-navigation-trigger');
  await page.getByRole('banner').waitFor();
  if (await menu.isVisible()) await menu.click();
  await page.locator(`a[href="/app/${destination}"][aria-label]:not([tabindex="-1"])`).click();
}
