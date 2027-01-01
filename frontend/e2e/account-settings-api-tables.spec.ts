import { expect, test, type Locator, type Page } from '@playwright/test';
import de from '../src/i18n/locales/de/account.json' with { type: 'json' };
import en from '../src/i18n/locales/en/account.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/account.json' with { type: 'json' };
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject } from './utils';

const LONG_NAME = 'Gemüsegarten Planungsassistent mit sehr langem Namen für Wochenmarkt-Auswertung';
// Fixed moments with a two-digit day and month: the widest date and time each language writes (#3464).
const CREATED = '2025-12-21T16:51:00Z';
const LAST_USED = '2025-11-22T16:51:00Z';
const PAST = '2025-12-24T16:51:00Z';
const FUTURE = '2099-12-23T16:51:00Z';

function projectToken(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `Token ${id}`,
    project: 1,
    project_name: 'Hofgarten Süd mit langem Projektnamen',
    scope: 'write',
    library_direct_edit: false,
    library_prepare_changes: false,
    library_changes: null,
    library_moderation_read: false,
    library_moderation_suggest: false,
    token_prefix: `ofp_${id}`,
    status: 'active',
    created_at: CREATED,
    expires_at: FUTURE,
    last_used_at: LAST_USED,
    revoked_at: null,
    ...overrides,
  };
}

function libraryToken(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `Bibliothek ${id}`,
    scope: 'write',
    token_prefix: `ofl_${id}`,
    status: 'active',
    created_at: CREATED,
    expires_at: null,
    last_used_at: null,
    revoked_at: null,
    ...overrides,
  };
}

function mcpConnection(id: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    client_id: `client-${id}`,
    client_name: `Claude Desktop ${id}`,
    client_uri: '',
    projects: [
      { id: 1, name: 'Hofgarten Süd', scope: 'write' },
      { id: 2, name: 'Gewächshaus Nord', scope: 'read' },
    ],
    auto_add_new_projects: false,
    library_moderation_read: true,
    library_moderation_suggest: true,
    status: 'active',
    created_at: CREATED,
    last_used_at: LAST_USED,
    revoked_at: null,
    ...overrides,
  };
}

function isAbortedByNavigation(error: unknown): boolean {
  return error instanceof Error && /has been disposed|Target (page, context or browser )?has been closed|Target closed/.test(error.message);
}

async function mockAccessLists(page: Page): Promise<void> {
  // The crop-library token card is shown to platform admins only.
  await page.route(/\/api\/auth\/me\/$/, async route => {
    try {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), is_superuser: true } });
    } catch (error) {
      // A navigation disposes the in-flight response; that request was abandoned by the page.
      if (!isAbortedByNavigation(error)) throw error;
    }
  });
  const json = (body: unknown) => (route: { fulfill: (options: { json: unknown }) => Promise<void> }) => route.fulfill({ json: body });
  await page.route(/\/api\/api-tokens\/$/, json([
    projectToken(1, { name: LONG_NAME, library_direct_edit: true, library_changes: 'prepare', library_moderation_read: true, library_moderation_suggest: true }),
    projectToken(2),
    projectToken(3, { name: 'Abgelaufen', status: 'expired', expires_at: PAST }),
    projectToken(4, { name: 'Widerrufen', status: 'revoked', revoked_at: PAST }),
  ]));
  await page.route(/\/api\/crop-library-tokens\/$/, json([
    libraryToken(1, { name: LONG_NAME }),
    libraryToken(2, { scope: 'read', expires_at: FUTURE, last_used_at: LAST_USED }),
    libraryToken(3, { name: 'Widerrufen', status: 'revoked', revoked_at: PAST }),
  ]));
  await page.route(/\/api\/mcp\/oauth\/connections\/$/, json([
    mcpConnection(1, { client_name: LONG_NAME }),
    mcpConnection(2, { projects: [], library_moderation_read: false, library_moderation_suggest: false }),
    mcpConnection(3, { status: 'revoked', revoked_at: PAST }),
  ]));
}

async function expectGridFits(grid: Locator, label: string): Promise<void> {
  const scroller = grid.locator('.MuiDataGrid-virtualScroller');
  await expect.poll(
    () => scroller.evaluate(node => node.scrollWidth - node.clientWidth),
    { message: `${label} scrolls horizontally` },
  ).toBeLessThanOrEqual(1);
  const headers = grid.locator('.MuiDataGrid-columnHeaderTitle');
  for (let index = 0; index < await headers.count(); index += 1) {
    const clipped = await headers.nth(index).evaluate(node => node.scrollWidth > node.clientWidth + 1);
    expect(clipped, `${label}: header ${index} is cut off`).toBe(false);
  }
  const gridBox = await grid.boundingBox();
  for (const button of await grid.getByRole('button').all()) {
    const box = await button.boundingBox();
    expect(box && gridBox && box.x >= gridBox.x - 1 && box.x + box.width <= gridBox.x + gridBox.width + 1,
      `${label}: an action button is outside the table`).toBe(true);
  }
}

async function expectDatesInFull(grid: Locator, label: string): Promise<void> {
  const cells = grid.locator(['created_at', 'expires_at', 'last_used_at']
    .map(field => `.MuiDataGrid-cell[data-field="${field}"]`).join(', '));
  await expect(cells.first()).toBeVisible();
  const clipped = await cells.evaluateAll(nodes => nodes.flatMap(cell => {
    const style = getComputedStyle(cell);
    const room = cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const text = cell.firstElementChild;
    const width = text ? text.scrollWidth : 0;
    return width > room + 0.5 ? [`${cell.getAttribute('data-field')} "${text!.textContent}" ${width}>${room}`] : [];
  }));
  expect(clipped, `${label}: a date is cut off`).toEqual([]);
  const chips = await grid.locator('.MuiChip-label').evaluateAll(
    labels => labels.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent),
  );
  expect(chips, `${label}: a chip label is truncated`).toEqual([]);
}

async function expectRowCellsCentred(grid: Locator, label: string): Promise<void> {
  const offsets = await grid.locator('.MuiDataGrid-row').first().evaluate(row => {
    const bounds = row.getBoundingClientRect();
    return [...row.querySelectorAll('.MuiDataGrid-cell')].map(cell => {
      const content = cell.firstElementChild ?? cell;
      const box = content.getBoundingClientRect();
      return box.height === 0 ? 0 : Math.abs(box.top + box.height / 2 - (bounds.top + bounds.height / 2));
    });
  });
  for (const offset of offsets) expect(offset, `${label}: a cell is not vertically centred`).toBeLessThanOrEqual(2);
}

const widths = [[1440, 900], [1920, 1080]] as const;
// 'en' is British English.
const languages = [['de', de], ['fr', fr], ['en-US', en], ['en', en]] as const;

test('the API-access tables fit without horizontal scrolling and keep every column visible', async ({ page, request }, info) => {
  test.setTimeout(240_000);
  await loginWithDeterministicProject(page, request, 'account-api-tables', { loginAsAdmin: true });
  await mockAccessLists(page);

  for (const [language, text] of languages) {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
    for (const [width, height] of widths) {
      await page.setViewportSize({ width, height });
      await page.goto('/app/account-settings#api-access');
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('lang', language.slice(0, 2));
      const titles = [text.apiTokens.title, text.cropLibraryToken.title, text.mcpOAuth.connections.title];
      for (const title of titles) {
        const section = page.locator('section').filter({
          has: page.getByRole('heading', { level: 3, name: title, exact: true }),
        }).last();
        const grid = section.getByRole('grid').first();
        await expect(grid).toBeVisible();
        await grid.scrollIntoViewIfNeeded();
        const label = `${language} ${width}px ${title}`;
        await expectGridFits(grid, label);
        await expectRowCellsCentred(grid, label);
        await expectDatesInFull(grid, label);
        await section.getByRole('button', { name: /\(\d+\)/ }).click({ timeout: 10_000 });
        const inactiveGrid = section.getByRole('grid').nth(1);
        await expect(inactiveGrid).toBeVisible();
        await expectGridFits(inactiveGrid, `${label} (inactive)`);
        await expectRowCellsCentred(inactiveGrid, `${label} (inactive)`);
        await expectDatesInFull(inactiveGrid, `${label} (inactive)`);
      }
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: info.outputPath(`api-tables-${language}-${width}.png`), fullPage: true, animations: 'disabled' });
    }
  }
});

test('the settings pages never scroll horizontally on tablet and phone', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'account-api-tables-narrow', { loginAsAdmin: true });
  await mockAccessLists(page);
  for (const [width, height] of [[375, 800], [768, 900], [1024, 900]] as const) {
    await page.setViewportSize({ width, height });
    for (const route of ['/app/account-settings#api-access', '/app/project-settings']) {
      await page.goto(route);
      await expect(page.getByRole('main')).toBeVisible();
      await expectNoHorizontalPageOverflow(page);
    }
  }
});

async function expectTokenRightsChipsVisible(page: Page, label: string): Promise<void> {
  const rightsCell = page.locator('.MuiDataGrid-row[data-id="1"] .MuiDataGrid-cell[data-field="scope"]').first();
  await rightsCell.scrollIntoViewIfNeeded();
  const chips = rightsCell.locator('.MuiChip-root');
  await expect(chips).toHaveCount(4);
  const outside = await rightsCell.evaluate(cell => {
    const bounds = cell.getBoundingClientRect();
    return [...cell.querySelectorAll('.MuiChip-root')].map(chip => {
      const box = chip.getBoundingClientRect();
      return box.left >= bounds.left - 1 && box.right <= bounds.right + 1
        && box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1;
    });
  });
  expect(outside, `${label}: a rights chip is cut off by its cell`).toEqual([true, true, true, true]);
  const truncated = await chips.locator('.MuiChip-label').evaluateAll(
    labels => labels.map(node => node.scrollWidth > node.clientWidth + 1),
  );
  expect(truncated, `${label}: a rights chip label is truncated`).toEqual([false, false, false, false]);
}

test('the rights chips of a project API token are fully visible on phones, tablets and desktop', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await loginWithDeterministicProject(page, request, 'account-api-token-rights', { loginAsAdmin: true });
  await mockAccessLists(page);
  const viewports = [[375, 800], [768, 900], [800, 375], [1024, 900], [1440, 900]] as const;
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    await page.goto('/app/account-settings#api-access');
    await page.reload();
    const grid = page.getByRole('grid').first();
    await expect(grid).toBeVisible();
    await expectTokenRightsChipsVisible(page, `${width}x${height}`);
    await expectNoHorizontalPageOverflow(page);
    await grid.screenshot({ path: info.outputPath(`api-token-rights-${width}x${height}.png`), animations: 'disabled' });
  }
});

test('account forms show missing input at the field and keep their buttons enabled', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  await loginWithDeterministicProject(page, request, `account-field-errors-${testInfo.workerIndex}`);
  await mockAccessLists(page);
  await page.route(/\/api\/mcp\/oauth\/authorize\/context\//, route => route.fulfill({ json: {
    client_id: 'ofp_mcp_cli_test', client_name: 'Claude', client_id_host: 'claude.ai', client_uri: '',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback', redirect_host: 'claude.ai',
    requested_scope: 'write', allowed_scopes: ['read', 'write'], resource: '', state: 'xyz',
    projects: [{ id: 7, name: 'Sonnenhof' }, { id: 9, name: 'Bergfeld' }], can_read_library_moderation: false,
  } }));

  /** Presses the submit button and checks that the first field takes focus and says what is missing. */
  const submitEmpty = async (button: Locator, field: Locator, error: string, shot: string): Promise<void> => {
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeEnabled();
    await button.click();
    await expect(field).toBeFocused();
    await expect(field).toBeInViewport();
    // The sticky top bar must not cover the field.
    // The authorization page has no top bar.
    const appBar = page.locator('header');
    const appBarBottom = await appBar.count() ? (await appBar.first().boundingBox())!.height : 0;
    await expect.poll(async () => (await field.boundingBox())!.y).toBeGreaterThanOrEqual(appBarBottom);
    await expect(field).toHaveAccessibleDescription(new RegExp(error));
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`${shot}.png`), animations: 'disabled' });
  };

  for (const viewport of [{ width: 375, height: 800 }, { width: 1440, height: 900 }]) {
    const at = viewport.width;
    await page.setViewportSize(viewport);
    await page.goto('/app/account-settings');
    const card = page.getByRole('region', { name: de.sections.security });

    await card.getByRole('button', { name: de.security.changeEmailTitle }).click();
    await submitEmpty(card.getByRole('button', { name: de.actions.sendConfirmationLink }),
      card.getByRole('textbox', { name: de.security.newEmail }), de.security.errors.newEmailRequired, `email-${at}`);

    await card.getByRole('button', { name: de.security.changePasswordTitle }).click();
    await submitEmpty(card.getByRole('button', { name: de.actions.savePassword }),
      card.getByLabel(de.currentPassword), de.security.errors.currentPasswordRequired, `password-${at}`);

    const api = page.getByRole('region', { name: de.sections.apiAccess });
    for (const [texts, shot] of [[de.apiTokens, 'api-token'], [de.cropLibraryToken, 'library-token']] as const) {
      const create = api.getByRole('button', { name: texts.actions.create }).nth(0);
      await create.click();
      await submitEmpty(create, api.getByRole('textbox', { name: texts.form.name }), texts.form.nameRequired, `${shot}-${at}`);
      await api.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(api.getByRole('textbox', { name: texts.form.name })).toBeHidden();
    }

    await submitEmpty(page.getByRole('button', { name: de.moderatorRequest.submit }),
      page.getByRole('textbox', { name: de.moderatorRequest.motivationLabel }),
      de.moderatorRequest.motivationRequired, `moderator-${at}`);

    await page.goto('/app/mcp/authorize?client_id=ofp_mcp_cli_test');
    await submitEmpty(page.getByRole('button', { name: de.mcpOAuth.authorize.approve }),
      page.getByRole('checkbox', { name: de.mcpOAuth.selection.selectAll }),
      de.mcpOAuth.authorize.selectionRequired, `mcp-authorize-${at}`);
  }
});
