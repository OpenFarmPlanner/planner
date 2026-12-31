import { apiRequest } from '../e2e/utils';
import { expect, gotoAppPage, isMobileProject, loginToFixtureProject, test } from './fixtures';

// The first key typed over a selected cell opens the editor and is typed into
// it by the browser itself, so every engine has to deliver it there (#3504).
test('keys typed over a selected table cell all reach its editor', async ({ page }, testInfo) => {
  test.skip(isMobileProject(testInfo), 'Phones edit in a form instead of the table.');
  await loginToFixtureProject(page, testInfo);
  const beds = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/beds/');
  const bed = beds.results.find(({ name }) => name === 'Tunnel 3')!;
  await gotoAppPage(page, '/app/fields-beds', 'Anbauflächen');

  const saved = page.waitForResponse((response) => (
    new URL(response.url()).pathname === `/api/beds/${bed.id}/` && response.request().method() === 'PUT'
  ));
  await page.getByTestId('hierarchy-name-text').getByText(bed.name, { exact: true }).click();
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
  await page.keyboard.type('Beet 8');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('7');
  await page.keyboard.press('Enter');

  expect((await saved).status()).toBe(200);
  expect((await apiRequest<{ name: string }>(page, 'GET', `/beds/${bed.id}/`)).name).toBe('Beet 7');
});
