import { type Page } from '@playwright/test';

/** Follow the same destination in the desktop sidebar or the phone drawer. */
export async function openPlanningDestination(page: Page, destination: 'graphic-planning' | 'fields-beds') {
  // RootLayout changes navigation at the MUI md breakpoint. After a viewport
  // resize the old trigger can remain mounted briefly while React catches up.
  const desktop = await page.evaluate(() => matchMedia('(min-width: 900px)').matches);
  if (!desktop) await page.getByTestId('mobile-navigation-trigger').click();
  await page.locator(`a[href="/app/${destination}"][aria-label]:not([tabindex="-1"])`).click();
}
