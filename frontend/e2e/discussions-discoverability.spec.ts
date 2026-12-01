import { expect, test, type Locator } from '@playwright/test';
import { loginWithDeterministicProject } from './utils';

const discussionsUrl = 'https://github.com/OpenFarmPlanner/planner/discussions';
const viewports = [
  { width: 375, height: 800 },
  { width: 800, height: 375 },
  { width: 1440, height: 900 },
];

test.use({ serviceWorkers: 'block' });

async function checkDiscussionLink(link: Locator, width: number) {
  await expect(link).toHaveAttribute('href', discussionsUrl);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeInViewport();
  const bounds = (await link.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
}

for (const viewport of viewports) {
  test(`shows community links on both public pages at ${viewport.width} × ${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/#open-source');

    const section = page.locator('#open-source');
    const source = section.getByRole('link', { name: 'Quellcode auf GitHub' });
    await expect(source).toBeVisible();
    await checkDiscussionLink(section.getByRole('link', { name: 'Community & Ideen' }), viewport.width);
    await checkDiscussionLink(page.getByRole('contentinfo').getByRole('link', { name: 'Community' }), viewport.width);

    await page.goto('/ueber');
    await checkDiscussionLink(page.getByRole('link', { name: 'Ideen diskutieren und mitwirken' }), viewport.width);
    await expect(page.getByRole('link', { name: 'info@openfarmplanner.org', exact: true }))
      .toHaveAttribute('href', 'mailto:info@openfarmplanner.org');
    await checkDiscussionLink(page.getByRole('contentinfo').getByRole('link', { name: 'Community' }), viewport.width);
  });
}

test('opens public Discussions with the keyboard while keeping the private feedback draft', async ({ context, page, request }) => {
  await loginWithDeterministicProject(page, request, 'feedback-community', { loginAsAdmin: true });
  await page.goto('/app/fields-beds');
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Feedback geben' }).click();

  const dialog = page.getByRole('dialog', { name: 'Feedback geben' });
  const community = dialog.getByRole('link', { name: 'GitHub Discussions öffnen' });
  const message = dialog.getByRole('textbox');
  const consent = dialog.getByRole('checkbox');
  const category = dialog.getByRole('button', { name: 'Fehler' });
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await checkDiscussionLink(community, viewport.width);
    await expect(dialog.getByRole('heading', { name: 'Privates Feedback' })).toBeVisible();
  }
  await category.click();
  await message.fill('Mein privater Entwurf');
  await consent.check();

  const submissions: unknown[] = [];
  await page.route(/\/api\/feedback\/$/, async route => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill({ json: { id: 1, email_delivered: true } });
  });
  await context.route('https://github.com/**', route => route.fulfill({ contentType: 'text/html', body: 'GitHub Discussions' }));
  await community.focus();
  await expect(community).toBeFocused();
  const [delivery, popup] = await Promise.all([
    context.waitForEvent('request', request => request.url().startsWith('https://github.com/')),
    context.waitForEvent('page'),
    page.keyboard.press('Enter'),
  ]);
  await expect(popup).toHaveURL(discussionsUrl);
  expect(delivery.url()).toBe(discussionsUrl);
  expect(delivery.method()).toBe('GET');
  expect(delivery.postData()).toBeNull();
  expect(delivery.headers().referer).toBeUndefined();
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  await popup.close();
  expect(submissions).toEqual([]);
  await expect(message).toHaveValue('Mein privater Entwurf');
  await expect(consent).toBeChecked();
  await expect(category).toHaveAttribute('aria-pressed', 'true');

  await dialog.getByRole('button', { name: 'Absenden' }).click();
  await expect(page.getByRole('heading', { name: 'Danke für dein Feedback!' })).toBeVisible();
  expect(submissions).toEqual([expect.objectContaining({
    message: 'Mein privater Entwurf', category: 'bug', contact_consent: true, route: '/app/fields-beds',
  })]);
});
