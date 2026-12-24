import { expect, findCrop, loginToFixtureProject, openCropEditDialog, test } from './fixtures';

// Regression test: with `referrerPolicy: 'no-referrer'` Firefox and WebKit sent
// the incident report with `Origin: null`, so the session CSRF check rejected
// every logged-in report with 403 (docs/application-incidents.md).

// The app's service worker passes API requests to the network (NetworkOnly).
// WebKit cannot page.route() requests that go through a service worker, so the
// rejected save would reach the backend there; Chromium and Firefox opt back in
// to the worker and cover the report's path through it.
test.use({ serviceWorkers: async ({ browserName }, provide) => provide(browserName === 'webkit' ? 'block' : 'allow') });

test('a logged-in API incident report is delivered with the site origin only', async ({ page }, testInfo) => {
  await loginToFixtureProject(page, testInfo);
  const crop = await findCrop(page, 'Tomate', null);
  const dialog = await openCropEditDialog(page, crop.id);

  const rotation = dialog.getByRole('textbox', { name: 'Anbaupause (Jahre)' });
  await rotation.fill((await rotation.inputValue()) === '5' ? '6' : '5');

  // Reject only this save; the report itself goes to the real backend.
  const target = `**/api/crops/${crop.id}/`;
  await page.route(target, (route) => route.request().method() === 'PUT'
    ? route.fulfill({ status: 400, json: { rotation_break_years: ['A valid integer is required.'] } })
    : route.fallback());
  const failures: string[] = [];
  page.on('requestfailed', (failed) => {
    failures.push(`${failed.method()} ${new URL(failed.url()).pathname}: ${failed.failure()?.errorText}`);
  });
  const rejectedSave = page.waitForResponse((response) => response.url().endsWith(`/api/crops/${crop.id}/`)
    && response.request().method() === 'PUT', { timeout: 15_000 });
  const report = page.waitForRequest((sent) => sent.url().endsWith('/api/client-errors/application/'), { timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await rejectedSave).status()).toBe(400);
  const request = await report;
  const received = await request.response();
  expect(received, `report not delivered: ${failures.join('; ') || 'no failure event'}`).not.toBeNull();

  expect(received!.status()).toBe(204);
  expect(request.postDataJSON()).toMatchObject({ operation: 'crop_save', status: 400, field: 'rotation_break_years' });
  const origin = new URL(page.url()).origin;
  const headers = await request.allHeaders();
  expect(headers.origin).toBe(origin);
  expect([undefined, `${origin}/`]).toContain(headers.referer);
  expect(headers).not.toHaveProperty('x-project-id');
  await expect(dialog.getByRole('alert').filter({
    hasText: 'Speichern fehlgeschlagen. Das hätte nicht passieren dürfen – wir wurden automatisch benachrichtigt.',
  })).toBeVisible();
});
