import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import {
  apiRequest, expectNoHorizontalPageOverflow, fillLoginForm, invokeE2EAction, logInFixtureInvitee,
  loginWithDeterministicProject, resetE2EScenario, submitLoginFormAndAwaitApp, waitForPageStable,
} from './utils';
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import en from '../src/i18n/locales/en/crops.json' with { type: 'json' };
import es from '../src/i18n/locales/es/crops.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/crops.json' with { type: 'json' };
import it from '../src/i18n/locales/it/crops.json' with { type: 'json' };
import nl from '../src/i18n/locales/nl/crops.json' with { type: 'json' };
import pt from '../src/i18n/locales/pt/crops.json' with { type: 'json' };
import sv from '../src/i18n/locales/sv/crops.json' with { type: 'json' };

const MODERATION_TEXTS = Object.fromEntries(
  Object.entries({ de, en, fr, es, it, pt, nl, sv }).map(([code, texts]) => [code, texts.library.moderation]),
);

const CONTRIBUTION_TEXTS = Object.fromEntries(
  Object.entries({ de, en, fr, es, it, pt, nl, sv }).map(([code, texts]) => [code, texts.library.contributions]),
);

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

test('a removed entry says which one it is and when it can be restored (#3474)', async ({ page, request }, testInfo) => {
  test.setTimeout(150_000);
  const scenario = `moderation-removed-${Date.now()}`;
  const created: number[] = [];
  const sizes = [[375, 800], [800, 375], [1440, 900]] as const;
  const message = 'Die Kulturart wurde abgelehnt. Der Eintrag kann unter dieser Kulturart nicht veröffentlicht werden. '
    + 'Das geht wieder, sobald die Kulturart erneut vorgeschlagen wurde.';
  const variety = 'Außergewöhnlich langer Sortenname Spätsommerfreiland Selektion';
  /** A published entry under a species proposal of its own. */
  const publishUnderNewSpecies = async (name: string): Promise<{ species: number; entry: number }> => {
    const { id: species } = await apiRequest<{ id: number }>(page, 'POST', '/crop-species/', { name });
    created.push(species);
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name, variety, crop_species: species, cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'], growth_duration_days: 42, harvest_duration_days: 14,
    });
    const published = await apiRequest<{ public_crop: { id: number } }>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
      accepted_public_library_terms: true, crop_species_id: species, original_language_code: 'de',
    });
    return { species, entry: published.public_crop.id };
  };
  /** A screenshot and the overflow check at every reviewed size, ending on desktop. */
  const review = async (name: string, focus: Locator): Promise<void> => {
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await waitForPageStable(page);
      await focus.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`${name}-${width}x${height}.png`), animations: 'disabled' });
    }
  };
  try {
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, libraryModerator: true });
    const rejectedName = `Synthetische Scheinkultur ${scenario}`;
    const revivedName = `Synthetische Neukultur ${scenario}`;
    const rejected = await publishUnderNewSpecies(rejectedName);
    const revived = await publishUnderNewSpecies(revivedName);
    const withdrawn = await publishUnderNewSpecies(`Synthetische Rückzugskultur ${scenario}`);
    await apiRequest(page, 'POST', `/public-crops/${withdrawn.entry}/remove/`, {});
    await apiRequest(page, 'POST', `/crop-species/${rejected.species}/reject/`, {});
    await apiRequest(page, 'POST', `/crop-species/${revived.species}/reject/`, {});
    await apiRequest(page, 'POST', '/crop-species/', { name: revivedName });

    await page.goto('/app/public-library-moderation?tab=published');
    const table = page.getByRole('table', { name: 'Entfernte Kulturen' });
    const rejectedRow = table.getByRole('row', { name: `${rejectedName} · ${variety}` });
    const revivedRow = table.getByRole('row', { name: `${revivedName} · ${variety}` });
    const note = 'Kulturart noch abgelehnt';
    await expect(rejectedRow.getByText(note)).toBeVisible();
    await expect(revivedRow).toBeVisible();
    await expect(revivedRow.getByText(note)).toHaveCount(0);
    await review('removed-list', rejectedRow);
    for (const [width, height] of sizes.slice(0, 2)) {
      await page.setViewportSize({ width, height });
      await rejectedRow.getByText(note).scrollIntoViewIfNeeded();
      await expect(rejectedRow.getByText(note)).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: testInfo.outputPath(`removed-note-${width}x${height}.png`), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await rejectedRow.getByRole('button', { name: 'Wiederherstellen' }).click();
    await expect(page.getByText(message)).toBeVisible();
    await expect(rejectedRow).toBeVisible();

    await page.goto(`/app/crop-library?cropId=${rejected.entry}`);
    const notice = page.getByRole('alert').filter({ hasText: 'nicht mehr in der Kulturbibliothek' });
    await expect(notice).toContainText(`${rejectedName} (${variety})`);
    await expect(notice).toContainText('Grund: Kulturart-Vorschlag abgelehnt');
    await review('notice-removed', notice);
    await notice.getByRole('button', { name: 'Wiederherstellen' }).click();
    await expect(page.getByText(message)).toBeVisible();
    await review('notice-restore-refused', page.getByText(message));
    await expect(notice).toContainText('Dieser Eintrag wurde entfernt');

    await page.goto(`/app/crop-library?cropId=${withdrawn.entry}`);
    const withdrawnNotice = page.getByRole('alert').filter({ hasText: 'Dieser Eintrag wurde zurückgezogen' });
    await expect(withdrawnNotice).toContainText(variety);
    await expect(withdrawnNotice).not.toContainText('Grund:');
    await review('notice-withdrawn', withdrawnNotice);
  } finally {
    // Species proposals are global, so they must not stay behind for other specs.
    for (const id of created) {
      await apiRequest(page, 'POST', `/crop-species/${id}/reject/`, {}).catch(() => undefined);
    }
    await resetE2EScenario(request, scenario);
  }
});

/** The whole element lies inside the viewport, give or take the pixel sub-pixel layout can cost. */
async function expectInsideViewport(element: Locator): Promise<void> {
  const box = (await element.boundingBox())!;
  const viewport = element.page().viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(-1);
  expect(box.y).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
}

test('the review button and the merge notice fit on phones in every app language (#3460, #3503)', async ({ page, browser, request }, testInfo) => {
  test.setTimeout(240_000);
  const LONGEST_ROW = 999_999;
  const scenario = `moderation-phone-${Date.now()}`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();
  const entries = new Map<number, number>();
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await invokeE2EAction(request, 'reset', { scenario_id: scenario });
    const fixture = await invokeE2EAction(request, 'setup', {
      scenario_id: scenario, invitation_state: 'pending', library_moderator: true, invitee_new_trust: true,
    }) as { inviteUrl: string; admin: { email: string; password: string }; invitee: { email: string; password: string } };
    await page.goto('/login');
    await fillLoginForm(page, fixture.admin);
    await submitLoginFormAndAwaitApp(page, fixture.admin);
    const species = (await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/crop-species/?page_size=1')).results[0];
    await logInFixtureInvitee(memberPage, fixture);
    /** A contribution of the new account to an entry of the moderator. */
    const contribute = async (variety: string): Promise<number> => {
      const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
        name: species.name, variety, crop_species: species.id, cultivation_types: ['direct_sowing'],
        growth_duration_days: 42, harvest_duration_days: 14,
      });
      const { public_crop: entry } = await apiRequest<{ public_crop: { id: number } }>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
        accepted_public_library_terms: true, crop_species_id: species.id, original_language_code: 'de',
      });
      const copy = await apiRequest<{ crop: { id: number } }>(memberPage, 'POST', `/public-crops/${entry.id}/import/`, { mode: 'new' });
      await apiRequest(memberPage, 'PATCH', `/crops/${copy.crop.id}/`, { growth_duration_days: 58 });
      await apiRequest(memberPage, 'POST', `/crops/${copy.crop.id}/public-sync/`, {
        public_crop_id: entry.id, base_version: 1, pull_fields: [], push_fields: ['growth_duration_days'],
        accepted_public_library_terms: true,
      });
      const pending = await apiRequest<{ results: { id: number; public_crop: number }[] }>(page, 'GET', '/public-crops/pending-change-proposals/');
      const proposal = pending.results.find((row) => row.public_crop === entry.id)!;
      entries.set(proposal.id, entry.id);
      return proposal.id;
    };
    const open = await contribute(`Spätsommerfreiland ${scenario}`);
    const rejected = await contribute(`Wintergewächshaus ${scenario}`);
    await apiRequest(page, 'POST', `/public-crops/${entries.get(rejected)}/change-proposals/${rejected}/reject/`, { review_note: 'Test' });
    // The longest row: a species correction with every marker.
    await page.route(/\/public-crops\/pending-change-proposals\/(\?.*)?$/, async (route) => {
      const response = await route.fetch();
      const body = await response.json() as { results: { id: number }[] };
      await route.fulfill({ response, json: { ...body, results: body.results.flatMap((row) => (row.id === open ? [row, {
        ...row, id: LONGEST_ROW, kind: 'species_correction', message_state: 'reply_received', internal_note_count: 2,
        ai_suggestion: { recommendation: 'approve', outdated: true },
      }] : [row])) } });
    });
    // The server combines new contributions of one person, so only older ones still get this notice.
    await page.route(`**/change-proposals/${open}/review/`, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), merge_candidates: [{
        proposal_id: 4711, can_merge: true, match_reason: 'same_contributor_duplicate', created_at: '2026-12-24T10:00:00Z',
        public_crop_label: species.name, contributor: null, blocks_bulk_approval: false,
      }] } });
    });

    for (const [code, { contributions: text }] of Object.entries(MODERATION_TEXTS)) {
      await page.setViewportSize({ width: 375, height: 800 });
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: code });
      await page.evaluate((choice) => {
        localStorage.setItem('ui.language', choice);
        localStorage.setItem('ui.language.pendingChoice', choice);
      }, code);
      await page.goto('/app/public-library-moderation');
      const list = page.getByRole('table', { name: text.title });
      const frame = list.locator('xpath=..');
      const row = (id: number) => list.locator(`[data-decision-row="proposal:${id}"]`);
      /** The list does not scroll sideways, and the row's button lies inside it. */
      const expectActionFits = async (id: number, name: string) => {
        await waitForPageStable(page);
        const action = row(id).getByRole('button', { name, exact: true });
        await action.scrollIntoViewIfNeeded();
        await expectInsideViewport(action);
        expect(await frame.evaluate((element) => element.scrollWidth - element.clientWidth), `${code}: ${name}`).toBe(0);
      };
      await expectActionFits(open, text.review);
      await expectActionFits(LONGEST_ROW, text.review);
      await page.screenshot({ path: testInfo.outputPath(`list-${code}-375x800.png`), animations: 'disabled' });

      await row(open).getByRole('button', { name: text.review, exact: true }).click();
      const notice = page.getByRole('alert').filter({ hasText: '#4711' });
      const message = notice.locator('.MuiAlert-message');
      const merge = notice.getByRole('button', { name: text.mergeCandidates.mergeAction });
      const boxes = async () => {
        await waitForPageStable(page);
        await merge.scrollIntoViewIfNeeded();
        await expectInsideViewport(merge);
        return Promise.all([notice, message, merge].map(async (part) => (await part.boundingBox())!));
      };
      for (const [width, height] of [[320, 700], [375, 800], [430, 900]] as const) {
        await page.setViewportSize({ width, height });
        const [outer, textBox, button] = await boxes();
        // Only the icon and the padding of the notice are beside the text.
        expect(textBox.width, `${code} at ${width}px`).toBeGreaterThan(outer.width - 70);
        expect(button.y).toBeGreaterThanOrEqual(textBox.y + textBox.height - 1);
        expect(button.x).toBeGreaterThanOrEqual(outer.x);
        expect(button.x + button.width).toBeLessThanOrEqual(outer.x + outer.width);
        await page.screenshot({ path: testInfo.outputPath(`notice-${code}-${width}x${height}.png`), animations: 'disabled' });
      }
      for (const [width, height] of [[800, 375], [768, 900]] as const) {
        await page.setViewportSize({ width, height });
        const [, textBox, button] = await boxes();
        expect(button.x).toBeGreaterThanOrEqual(textBox.x + textBox.width);
        expect(button.y).toBeLessThan(textBox.y + textBox.height);
      }

      await page.setViewportSize({ width: 375, height: 800 });
      await page.goto('/app/public-library-moderation');
      await page.getByRole('button', { name: text.statusFilter.rejected }).click();
      await expectActionFits(rejected, text.reopen);
    }
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenario);
  }
});

/** An open contribution of a new account that was updated once after its submission. */
async function setUpUpdatedContribution(
  page: Page, memberPage: Page, request: APIRequestContext, scenario: string,
): Promise<number> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await invokeE2EAction(request, 'reset', { scenario_id: scenario });
  const fixture = await invokeE2EAction(request, 'setup', {
    scenario_id: scenario, invitation_state: 'pending', library_moderator: true, invitee_new_trust: true,
  }) as { inviteUrl: string; admin: { email: string; password: string }; invitee: { email: string; password: string } };
  await page.goto('/login');
  await fillLoginForm(page, fixture.admin);
  await submitLoginFormAndAwaitApp(page, fixture.admin);
  const species = (await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/crop-species/?page_size=1')).results[0];
  await logInFixtureInvitee(memberPage, fixture);
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: species.name, variety: `Prüfdialog ${scenario}`, crop_species: species.id,
    cultivation_types: ['direct_sowing'], growth_duration_days: 42, harvest_duration_days: 14,
  });
  const { public_crop: entry } = await apiRequest<{ public_crop: { id: number } }>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
    accepted_public_library_terms: true, crop_species_id: species.id, original_language_code: 'de',
  });
  const copy = await apiRequest<{ crop: { id: number } }>(memberPage, 'POST', `/public-crops/${entry.id}/import/`, { mode: 'new' });
  // The second submission updates the open contribution.
  for (const days of [58, 59]) {
    await apiRequest(memberPage, 'PATCH', `/crops/${copy.crop.id}/`, { growth_duration_days: days });
    await apiRequest(memberPage, 'POST', `/crops/${copy.crop.id}/public-sync/`, {
      public_crop_id: entry.id, base_version: 1, pull_fields: [], push_fields: ['growth_duration_days'],
      accepted_public_library_terms: true,
    });
  }

  const pending = await apiRequest<{ results: { id: number; public_crop: number }[] }>(page, 'GET', '/public-crops/pending-change-proposals/');
  return pending.results.find((row) => row.public_crop === entry.id)!.id;
}

test('the review dialog on a phone keeps its input after a failed decision, under a readable label, and both dialogs show the last update (#3510, #3494, #3495)', async ({ page, browser, request }, testInfo) => {
  test.setTimeout(180_000);
  const scenario = `moderation-review-dialog-${Date.now()}`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();
  try {
    const proposalId = await setUpUpdatedContribution(page, memberPage, request, scenario);
    const SIZES = [[375, 800], [800, 375], [768, 900], [1440, 900]] as const;

    await page.setViewportSize({ width: 375, height: 800 });
    for (const [code, { contributions: text, reject }] of Object.entries(MODERATION_TEXTS)) {
      const updatedLine = new RegExp(`^${CONTRIBUTION_TEXTS[code].updatedAt.replace('{{date}}', '\\d')}`);
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: code });
      await page.evaluate((choice) => {
        localStorage.setItem('ui.language', choice);
        localStorage.setItem('ui.language.pendingChoice', choice);
      }, code);
      await page.goto('/app/public-library-moderation');
      // Other runs leave contributions in the shared queue.
      await page.locator(`[data-decision-row="proposal:${proposalId}"]`)
        .getByRole('button', { name: text.review, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: text.dialogTitle });
      await expect(dialog.getByText(updatedLine)).toBeVisible();
      if (code === 'de' || code === 'fr') {
        for (const [width, height] of SIZES) {
          await page.setViewportSize({ width, height });
          await waitForPageStable(page);
          await dialog.getByText(updatedLine).scrollIntoViewIfNeeded();
          await expectNoHorizontalPageOverflow(page);
          await page.screenshot({ path: testInfo.outputPath(`review-updated-${code}-${width}x${height}.png`), animations: 'disabled' });
        }
        await page.setViewportSize({ width: 375, height: 800 });
      }
      const field = dialog.getByRole('textbox', { name: text.reviewNote });
      const label = dialog.locator('label').filter({ hasText: text.reviewNote });
      /** A cut-off MUI label is wider than its box. */
      const expectWholeLabel = async (state: string) => {
        await waitForPageStable(page);
        expect(await label.evaluate((element) => element.scrollWidth - element.clientWidth), `${code}: ${state}`)
          .toBeLessThanOrEqual(0);
      };
      await field.scrollIntoViewIfNeeded();
      await expect(field).toHaveAccessibleDescription(new RegExp(`^${text.reviewNoteHint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
      await expectWholeLabel('empty');
      await page.screenshot({ path: testInfo.outputPath(`label-empty-${code}-375x800.png`), animations: 'disabled' });
      await field.fill('Bitte Quelle nennen');
      await field.focus();
      await expectWholeLabel('focused');
      await page.screenshot({ path: testInfo.outputPath(`label-focused-${code}-375x800.png`), animations: 'disabled' });

      if (code !== 'de' && code !== 'fr') continue;
      await page.route('**/change-proposals/*/reject/', (route) => route.abort('internetdisconnected'));
      await dialog.getByRole('button', { name: reject, exact: true }).click();
      const alert = dialog.getByRole('alert').filter({ hasText: /\S/ }).last();
      for (const [width, height] of SIZES) {
        await page.setViewportSize({ width, height });
        await waitForPageStable(page);
        await expect(alert).toBeInViewport();
        await expect(dialog.getByRole('button', { name: reject, exact: true })).toBeInViewport();
        await expectNoHorizontalPageOverflow(page);
        await page.screenshot({ path: testInfo.outputPath(`error-${code}-${width}x${height}.png`), animations: 'disabled' });
        await field.scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`error-field-${code}-${width}x${height}.png`), animations: 'disabled' });
      }
      await expect(field).toHaveValue('Bitte Quelle nennen');
      await expect(dialog.getByRole('button', { name: reject, exact: true })).toBeFocused();
      await page.setViewportSize({ width: 375, height: 800 });
      await page.unroute('**/change-proposals/*/reject/');
    }

    for (const code of ['de', 'fr']) {
      await apiRequest(memberPage, 'PUT', '/auth/account/language/', { ui_language: code });
      await memberPage.evaluate((choice) => {
        localStorage.setItem('ui.language', choice);
        localStorage.setItem('ui.language.pendingChoice', choice);
      }, code);
      await memberPage.setViewportSize({ width: 375, height: 800 });
      await memberPage.goto('/app/crop-library?view=contributions');
      await memberPage.getByTestId(`contribution-open-${proposalId}`).click();
      const detail = memberPage.getByTestId('contribution-detail-dialog');
      const updated = detail.getByText(new RegExp(`^${CONTRIBUTION_TEXTS[code].updatedAt.replace('{{date}}', '\\d')}`));
      for (const [width, height] of SIZES) {
        await memberPage.setViewportSize({ width, height });
        await waitForPageStable(memberPage);
        await expect(updated).toBeVisible();
        await expectNoHorizontalPageOverflow(memberPage);
        await memberPage.screenshot({ path: testInfo.outputPath(`detail-updated-${code}-${width}x${height}.png`), animations: 'disabled' });
      }
    }
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenario);
  }
});

test('the keyboard focus stays in place in the contribution dialogs (#3391)', async ({ page, browser, request }) => {
  test.setTimeout(150_000);
  const scenario = `moderation-focus-${Date.now()}`;
  const memberContext = await browser.newContext({ locale: 'de-DE' });
  const memberPage = await memberContext.newPage();
  /** Keyboard only: reaching a control by focus and pressing Enter. */
  const press = async (control: Locator) => {
    await expect(control).toBeEnabled();
    await control.focus();
    await control.press('Enter');
  };
  try {
    const proposalId = await setUpUpdatedContribution(page, memberPage, request, scenario);
    await page.goto(`/app/public-library-moderation?contributionId=${proposalId}`);
    const dialog = page.getByRole('dialog', { name: 'Beitrag prüfen' });
    const addNote = dialog.getByRole('button', { name: 'Interne Notiz hinzufügen' });
    for (const text of ['Erste Notiz', 'Zweite Notiz']) {
      await press(addNote);
      await dialog.getByTestId('contribution-internal-note-input').fill(text);
      await press(dialog.getByTestId('contribution-internal-note-save'));
      await expect(addNote).toBeFocused();
    }

    const trash = dialog.getByRole('button', { name: 'Interne Notiz löschen' });
    const confirmation = page.getByRole('dialog', { name: 'Interne Notiz löschen?' });
    await press(trash.first());
    await expect(confirmation.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(confirmation).toBeHidden();
    await expect(trash.first()).toBeFocused();

    for (const remaining of [1, 0]) {
      await press(trash.first());
      await expect(confirmation.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await expect(trash).toHaveCount(remaining);
      await expect(remaining ? trash.first() : addNote).toBeFocused();
      if (remaining) {
        await page.keyboard.press('Tab');
        await expect(addNote).toBeFocused();
      }
    }

    const ask = dialog.getByRole('button', { name: 'Rückfrage stellen' });
    await press(ask);
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Abbrechen' }).first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(ask).toBeFocused();
    await press(ask);
    await page.keyboard.type('Welche Quelle?');
    await press(dialog.getByTestId('contribution-message-send'));
    await expect(ask).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    await memberPage.goto('/app/crop-library?view=contributions');
    await memberPage.getByTestId(`contribution-open-${proposalId}`).click();
    const detail = memberPage.getByTestId('contribution-detail-dialog');
    const reply = detail.getByRole('button', { name: 'Antworten' });
    await press(reply);
    await memberPage.keyboard.press('Tab');
    await memberPage.keyboard.press('Enter');
    await expect(reply).toBeFocused();
    await press(reply);
    await memberPage.keyboard.type('Aus dem Katalog.');
    await press(detail.getByTestId('contribution-message-send'));
    await expect(detail.getByTestId('contribution-message')).toHaveCount(2);
    await expect(reply).toBeFocused();
    await memberPage.keyboard.press('Escape');
    await expect(detail).toBeHidden();

    // "Mark as done" removes itself; the button to answer takes over.
    await page.goto(`/app/public-library-moderation?contributionId=${proposalId}`);
    await press(dialog.getByTestId('contribution-message-mark-done'));
    await expect(dialog.getByTestId('contribution-message-mark-done')).toHaveCount(0);
    await expect(ask).toBeFocused();
  } finally {
    await memberContext.close();
    await resetE2EScenario(request, scenario);
  }
});
