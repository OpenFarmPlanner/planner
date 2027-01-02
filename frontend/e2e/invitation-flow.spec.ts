import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { expectNoHorizontalPageOverflow, openInvitationLogin } from './utils';

type InviteFixture = {
  projectName: string;
  projectSlug: string;
  inviteToken: string;
  inviteUrl: string;
  invitee: { email: string; password: string };
  outsider: { email: string; password: string };
  admin: { email: string; password: string };
};

// Must default to the same BACKEND_PORT used to configure the backend webServer in
// playwright.config.ts, or fixture setup silently hits whatever else happens to be
// running on port 8000 (e.g. a developer's own long-running dev backend) instead of
// the backend actually under test.
const defaultBackendPort = process.env.BACKEND_PORT ?? '8000';
const e2eApiBase =
  process.env.PLAYWRIGHT_E2E_API_BASE ??
  `http://127.0.0.1:${defaultBackendPort}/api/__e2e__/invite-flow/`;
const e2eToken = process.env.E2E_TEST_TOKEN || 'openfarmplanner-e2e-token';

async function invokeE2EAction(
  request: APIRequestContext,
  action: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await request.post(e2eApiBase, {
    headers: { 'X-E2E-Token': e2eToken },
    data: { action, ...payload },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as Record<string, unknown>;
}

async function setupInviteFixture(
  request: APIRequestContext,
  scenarioId: string,
  invitationState: 'pending' | 'accepted' | 'revoked' = 'pending',
): Promise<InviteFixture> {
  await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
  return (await invokeE2EAction(request, 'setup', {
    scenario_id: scenarioId,
    invitation_state: invitationState,
  })) as InviteFixture;
}

async function removeInviteeMembership(
  request: APIRequestContext,
  scenarioId: string,
): Promise<void> {
  await invokeE2EAction(request, 'remove_member', { scenario_id: scenarioId });
}

function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  return `${local[0]}***@${domain}`;
}

async function loginViaUi(page: Page, email: string, password: string): Promise<void> {
  await page.getByLabel('E-Mail').fill(email);
  // getByLabel('Passwort') also matches the MUI show/hide password toggle button
  // (aria-label "Passwort anzeigen"), so scope directly to the password input.
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
}

async function expectActiveProject(page: Page, projectName: string): Promise<void> {
  const switcher = page.getByRole('button', { name: 'Aktives Projekt wechseln', exact: true });
  await expect(switcher.getByText(projectName, { exact: true })).toBeVisible();
}

test.describe('project invitation flow', () => {
  test('offers signing in and creating an account alike, with or without an account (#3326)', async ({ browser, page, request }, testInfo) => {
    const scenarioId = `invite-choice-${testInfo.workerIndex}`;
    const fixture = await setupInviteFixture(request, scenarioId);

    // An admin invites an address that has no account.
    const admin = await (await browser.newContext()).newPage();
    await admin.goto('/login');
    await loginViaUi(admin, fixture.admin.email, fixture.admin.password);
    await expect(admin).toHaveURL(/\/app\//);
    const unknownAddress = `nobody-${scenarioId}@example.com`;
    const unknownLink = await admin.evaluate(async (email) => {
      const csrf = decodeURIComponent(document.cookie.match(/csrftoken=([^;]+)/)?.[1] ?? '');
      const me = await (await fetch('/api/auth/me/', { credentials: 'include' })).json() as { memberships: { project_id: number }[] };
      const response = await fetch(`/api/projects/${me.memberships[0].project_id}/invitations/`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf },
        body: JSON.stringify({ email, role: 'member' }),
      });
      return ((await response.json()) as { invite_link: string }).invite_link;
    }, unknownAddress);
    await admin.context().close();

    const login = page.locator('a[href^="/login?next="]');
    const register = page.locator('a[href^="/register?next="]');
    const pageText = async (inviteUrl: string, email: string): Promise<string> => {
      await page.context().clearCookies();
      await page.goto(inviteUrl);
      await expect(page.getByText(fixture.projectName)).toBeVisible();
      await expect(login).toHaveText('Anmelden');
      await expect(register).toHaveText('Konto erstellen');
      return (await page.locator('#root').innerText()).replace(maskEmail(email), 'ADDRESS');
    };
    const unknownToken = new URL(unknownLink).searchParams.get('token') as string;
    const unknownPage = await pageText(`/invite/accept?token=${unknownToken}`, unknownAddress);
    expect(await pageText(fixture.inviteUrl, fixture.invitee.email)).toBe(unknownPage);

    for (const [width, height] of [[375, 800], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      const first = (await login.boundingBox())!;
      const second = (await register.boundingBox())!;
      expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(first.height - second.height)).toBeLessThanOrEqual(1);
      expect(first.y < second.y || first.x < second.x, 'signing in comes first').toBe(true);
      await expectNoHorizontalPageOverflow(page);
    }

    // The registration keeps the invitation, reached with the keyboard.
    await login.focus();
    await page.keyboard.press('Tab');
    await expect(register).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/register\?next=/);
    await expect(page.getByText(/eingeladen\. Registriere dich mit/)).toBeVisible();
  });

  test('continues invite context through login and accepts the invitation', async ({ page, request }, testInfo) => {
    const scenarioId = `invite-login-${testInfo.workerIndex}`;
    const fixture = await setupInviteFixture(request, scenarioId);

    await openInvitationLogin(page, fixture.inviteUrl);
    await loginViaUi(page, fixture.invitee.email, fixture.invitee.password);

    await expect(page).toHaveURL(/\/app\/fields-beds/);
    await expectActiveProject(page, fixture.projectName);
  });

  test('keeps the new login when an anonymous request sent before it is answered after it', async ({ page, request }, testInfo) => {
    // Regression: logging in rotates the session. An anonymous request that
    // left the browser before the login but was handled after it used to come
    // back deleting the session cookie — the *new* one — so every request
    // after accepting the invitation failed with 403 and the user landed on
    // /login (an intermittent CI failure of the test above).
    const scenarioId = `invite-late-anonymous-${testInfo.workerIndex}`;
    const fixture = await setupInviteFixture(request, scenarioId);
    const loginAnswered = page.waitForResponse((response) => response.url().includes('/api/auth/login/'));
    const invitationAccepted = page.waitForResponse((response) => /\/api\/project-invitations\/[^/]+\/accept\/$/.test(new URL(response.url()).pathname));
    let heldOnce = false;
    await page.route('**/api/project-invitations/pending/', async (route) => {
      if (heldOnce) {
        await route.continue();
        return;
      }
      heldOnce = true;
      const anonymousCookies = (await page.context().cookies())
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join('; ');
      await loginAnswered;
      const lateResponse = await route.fetch({ headers: { ...route.request().headers(), cookie: anonymousCookies } });
      await invitationAccepted;
      await route.fulfill({ response: lateResponse });
    });

    await openInvitationLogin(page, fixture.inviteUrl);
    await loginViaUi(page, fixture.invitee.email, fixture.invitee.password);

    await expect(page).toHaveURL(/\/app\/fields-beds/);
    await expectActiveProject(page, fixture.projectName);
  });

  test('rejects a second use of the same invitation link with a clear error state', async ({ page, request }, testInfo) => {
    const scenarioId = `invite-reuse-${testInfo.workerIndex}`;
    const fixture = await setupInviteFixture(request, scenarioId);

    await openInvitationLogin(page, fixture.inviteUrl);
    await loginViaUi(page, fixture.invitee.email, fixture.invitee.password);
    await expect(page).toHaveURL(/\/app\/fields-beds/);
    await expectActiveProject(page, fixture.projectName);

    await page.goto(fixture.inviteUrl);
    await expect(page.getByText('Diese Einladung wurde bereits verwendet.')).toBeVisible();
  });

  test('does not allow rejoin through an old link after the member was removed', async ({ page, request }, testInfo) => {
    const scenarioId = `invite-remove-${testInfo.workerIndex}`;
    const fixture = await setupInviteFixture(request, scenarioId);

    await openInvitationLogin(page, fixture.inviteUrl);
    await loginViaUi(page, fixture.invitee.email, fixture.invitee.password);
    await expect(page).toHaveURL(/\/app\/fields-beds/);
    await expectActiveProject(page, fixture.projectName);

    await removeInviteeMembership(request, scenarioId);

    await page.goto(fixture.inviteUrl);
    await expect(page.getByText('Diese Einladung wurde bereits verwendet.')).toBeVisible();
  });

  test('shows a clear mismatch error for the wrong logged-in user', async ({ page, request }, testInfo) => {
    const scenarioId = `invite-mismatch-${testInfo.workerIndex}`;
    const fixture = await setupInviteFixture(request, scenarioId);

    await openInvitationLogin(page, fixture.inviteUrl);
    await loginViaUi(page, fixture.outsider.email, fixture.outsider.password);

    await expect(
      page.getByText(
        `Diese Einladung ist für ${maskEmail(fixture.invitee.email)} bestimmt, du bist aber als ${fixture.outsider.email} eingeloggt.`,
      ),
    ).toBeVisible();
  });

  test('shows a safe terminal error for revoked and invalid invitation links', async ({ page, request }, testInfo) => {
    const scenarioId = `invite-revoked-${testInfo.workerIndex}`;
    const revokedFixture = await setupInviteFixture(request, scenarioId, 'revoked');

    await page.goto(revokedFixture.inviteUrl);
    await expect(page.getByText('Diese Einladung wurde widerrufen.')).toBeVisible();

    await page.goto('/invite/accept?token=this-token-does-not-exist');
    await expect(page.getByText('Ungültiger Einladungslink.')).toBeVisible();
  });

  test('explains member and admin permissions for admins and members and matches enforced backend rights', async ({
    browser,
    page,
    request,
  }, testInfo) => {
    const scenarioId = `role-permissions-${testInfo.workerIndex}`;
    const fixture = await setupInviteFixture(request, scenarioId, 'accepted');

    // --- 1. Admin flow on desktop ---
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await loginViaUi(page, fixture.admin.email, fixture.admin.password);
    await expect(page).toHaveURL(/\/app\//);
    await page.goto('/app/project-settings#members');

    const membersSection = page.locator('#members');
    await expect(membersSection).toBeVisible();
    await expect(membersSection.getByText(fixture.invitee.email)).toBeVisible();

    const roleSelect = membersSection.getByRole('combobox', { name: 'Rolle' });
    await expect(roleSelect).toHaveText('Mitglied');
    await expect(
      membersSection.getByText('Mitglieder können Projektdaten wie Anbauflächen, Kulturen und Anbaupläne ansehen, anlegen, bearbeiten und löschen.'),
    ).toBeVisible();

    // Dropdown shows concise descriptions and updates the live sentence below.
    await roleSelect.click();
    const memberOption = page.getByRole('option', { name: 'Mitglied' });
    const adminOption = page.getByRole('option', { name: 'Admin' });
    await expect(memberOption.getByText('Projektdaten ansehen, bearbeiten und löschen')).toBeVisible();
    await expect(adminOption.getByText('Zusätzlich Einstellungen, Mitglieder, Verlauf und Projektlöschung')).toBeVisible();
    await adminOption.click();

    await expect(roleSelect).toHaveText('Admin');
    await expect(
      membersSection.getByText('Admins haben dieselben Rechte und verwalten zusätzlich Projekteinstellungen, Mitglieder, Versionswiederherstellung und Projektlöschung.'),
    ).toBeVisible();

    // Keyboard-accessible Roles and permissions comparison popover.
    const overviewTrigger = membersSection.getByRole('button', { name: 'Rollen und Rechte' });
    await overviewTrigger.focus();
    await page.keyboard.press('Enter');
    const overviewDialog = page.getByRole('dialog', { name: 'Rollen und Rechte im Projekt' });
    await expect(overviewDialog).toBeVisible();
    await expect(overviewDialog.getByText(/Projektdaten ansehen, anlegen, bearbeiten und löschen/)).toBeVisible();
    await expect(overviewDialog.getByText(/Projekteinstellungen bearbeiten/)).toBeVisible();
    await expect(overviewDialog.getByText(/Frühere Projektstände im Versionsverlauf wiederherstellen/)).toBeVisible();
    await expect(overviewDialog.getByText(/Projekt löschen, innerhalb von 30 Tagen wiederherstellen/)).toBeVisible();
    await expect(overviewDialog.getByText(/nicht für Plattform-Administration/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(overviewDialog).toBeHidden();
    await expect(overviewTrigger).toBeFocused();

    // Existing member role-change menu exposes descriptions and the shared overview, and preserves role changes.
    const inviteeRow = membersSection.locator('li').filter({ hasText: fixture.invitee.email });
    const memberActionsButton = inviteeRow.getByRole('button');
    await memberActionsButton.click();
    const makeAdminItem = page.getByRole('menuitem', { name: 'Zum Admin machen' });
    await expect(makeAdminItem.getByText('Zusätzlich Einstellungen, Mitglieder, Verlauf und Projektlöschung')).toBeVisible();
    await page.getByRole('menuitem', { name: 'Rollen und Rechte' }).click();
    await expect(overviewDialog).toBeVisible();
    await overviewDialog.getByRole('button', { name: 'Schließen' }).click();
    await expect(overviewDialog).toBeHidden();

    // Promote and demote back to member so existing workflow stays verified.
    await memberActionsButton.click();
    await page.getByRole('menuitem', { name: 'Zum Admin machen' }).click();
    await expect(inviteeRow.getByText('Admin', { exact: true })).toBeVisible();
    await memberActionsButton.click();
    const makeMemberItem = page.getByRole('menuitem', { name: 'Zum Mitglied machen' });
    await expect(makeMemberItem.getByText('Projektdaten ansehen, bearbeiten und löschen')).toBeVisible();
    await makeMemberItem.click();
    await expect(inviteeRow.getByText('Mitglied', { exact: true })).toBeVisible();

    // --- 2. Non-admin member flow + real backend permission verification + mobile/landscape ---
    const memberContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const memberPage = await memberContext.newPage();
      await memberPage.goto('/login');
      await loginViaUi(memberPage, fixture.invitee.email, fixture.invitee.password);
      await expect(memberPage).toHaveURL(/\/app\//);
      await memberPage.goto('/app/project-settings#members');

      const memberSection = memberPage.locator('#members');
      await expect(memberSection).toBeVisible();
      await expect(memberSection.getByText(/Für die Mitgliederverwaltung benötigst du Admin-Rechte/)).toBeVisible();
      await expect(memberSection.getByRole('heading', { name: 'Person einladen' })).toHaveCount(0);
      await expect(memberSection.getByRole('heading', { name: 'Offene Einladungen' })).toHaveCount(0);
      await expect(memberPage.getByRole('heading', { name: 'Projekt löschen' })).toHaveCount(0);

      // Member can open the same permission overview.
      const memberOverviewTrigger = memberSection.getByRole('button', { name: 'Rollen und Rechte' });
      await memberOverviewTrigger.click();
      const memberDialog = memberPage.getByRole('dialog', { name: 'Rollen und Rechte im Projekt' });
      await expect(memberDialog).toBeVisible();
      await expect(memberDialog.getByText(/Projektdaten ansehen, anlegen, bearbeiten und löschen/)).toBeVisible();
      await memberPage.keyboard.press('Escape');
      await expect(memberDialog).toBeHidden();

      // Verify actual enforced backend rights match the displayed claims:
      // ordinary member CAN create, edit and delete ordinary project data (crops),
      // and CANNOT edit project settings, invite members or delete the project.
      const permissionCheck = await memberPage.evaluate(async () => {
        const csrfMatch = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
        const csrfToken = csrfMatch ? decodeURIComponent(csrfMatch[1]) : '';
        const meRes = await fetch('/api/auth/me/', { credentials: 'include' });
        const me = (await meRes.json()) as { memberships?: Array<{ project_id: number; role: string }> };
        const projectId = me.memberships?.[0]?.project_id;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'X-CSRFToken': csrfToken,
          'X-Project-Id': String(projectId),
        };

        const createCrop = await fetch('/api/crops/', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ name: 'Member Permission Check Crop', cultivation_types: ['direct_sowing'] }),
        });
        const created = createCrop.ok ? ((await createCrop.json()) as { id: number }) : null;
        const editCrop = created
          ? await fetch(`/api/crops/${created.id}/`, {
              method: 'PATCH',
              credentials: 'include',
              headers,
              body: JSON.stringify({ notes: 'edited by member' }),
            })
          : null;
        const deleteCrop = created
          ? await fetch(`/api/crops/${created.id}/`, {
              method: 'DELETE',
              credentials: 'include',
              headers,
            })
          : null;

        const patchProject = await fetch(`/api/projects/${projectId}/`, {
          method: 'PATCH',
          credentials: 'include',
          headers,
          body: JSON.stringify({ name: 'Unauthorized Rename' }),
        });
        const postInvite = await fetch(`/api/projects/${projectId}/invitations/`, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify({ email: 'blocked@example.com', role: 'member' }),
        });
        const deleteProject = await fetch(`/api/projects/${projectId}/`, {
          method: 'DELETE',
          credentials: 'include',
          headers,
        });

        return {
          createCropStatus: createCrop.status,
          editCropStatus: editCrop?.status ?? 0,
          deleteCropStatus: deleteCrop?.status ?? 0,
          patchProjectStatus: patchProject.status,
          postInviteStatus: postInvite.status,
          deleteProjectStatus: deleteProject.status,
        };
      });

      expect(permissionCheck.createCropStatus).toBe(201);
      expect(permissionCheck.editCropStatus).toBe(200);
      expect(permissionCheck.deleteCropStatus).toBe(204);
      expect(permissionCheck.patchProjectStatus).toBe(403);
      expect(permissionCheck.postInviteStatus).toBe(403);
      expect(permissionCheck.deleteProjectStatus).toBe(403);

      // Narrow phone portrait (375x800) and short phone landscape (667x375):
      // full-screen dialog, no horizontal overflow, accessible close.
      for (const viewport of [
        { width: 375, height: 800 },
        { width: 667, height: 375 },
      ]) {
        await memberPage.setViewportSize(viewport);
        const overflowBefore = await memberPage.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflowBefore).toBeLessThanOrEqual(1);

        await memberOverviewTrigger.click();
        const mobileDialog = memberPage.getByRole('dialog', { name: 'Rollen und Rechte im Projekt' });
        await expect(mobileDialog).toBeVisible();
        await expect(mobileDialog).toHaveClass(/MuiDialog-paperFullScreen/);
        const dialogOverflow = await memberPage.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(dialogOverflow).toBeLessThanOrEqual(1);
        await mobileDialog.getByRole('button', { name: 'Schließen' }).click();
        await expect(mobileDialog).toBeHidden();
      }
    } finally {
      await memberContext.close();
    }
  });
});
