import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type Konva from 'konva';

export async function graphicSelectionMarker(page: Page, testId: string) {
  return page.evaluate(id => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const marker = stage?.findOne((shape: Konva.Node) => shape.getAttr('data-testid') === id);
    if (!marker) return null;
    return {
      rect: marker.getClientRect({ skipStroke: true }),
      width: marker.getAttr('strokeWidth'),
      scalesStroke: marker.getAttr('strokeScaleEnabled'),
      listening: marker.isListening(),
      dash: marker.getAttr('dash') ?? [],
    };
  }, testId);
}

/** The keys of every drawn selection outline, e.g. `layout:12` or `bed:3`, sorted (#2305). */
export async function graphicSelectionKeys(page: Page) {
  return page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    return (stage?.find((shape: Konva.Node) => typeof shape.getAttr('data-selection-key') === 'string') ?? [])
      .map(shape => String(shape.getAttr('data-selection-key'))).sort();
  });
}

/** The page position of a Konva Transformer handle, such as `bottom-right`, and the screen pixels of one metre. */
export const transformerAnchorPoint = (page: Page, name: string) => page.evaluate(anchorName => {
  const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
    .find(item => item.container()?.isConnected);
  const anchor = stage?.findOne<Konva.Transformer>('Transformer')?.findOne(`.${anchorName}`);
  if (!stage || !anchor) return null;
  const frame = stage.container().getBoundingClientRect();
  const rect = anchor.getClientRect();
  return { x: frame.left + rect.x + rect.width / 2, y: frame.top + rect.y + rect.height / 2, meter: 18 * stage.scaleX() };
}, name);

export async function canvasInteractionPoint(
  page: Page,
  testId: string,
  position: { xRatio?: number; yRatio?: number } = {},
) {
  const xRatio = position.xRatio ?? 0.5;
  const yRatio = position.yRatio ?? 0.5;
  let point = { x: 0, y: 0 };
  await expect.poll(async () => {
    // The stage can be replaced or resized while the layout settles (e.g. when the inspector closes),
    // so the canvas is resolved afresh on every attempt instead of scrolled once.
    const settled = await page.locator('.konvajs-content').scrollIntoViewIfNeeded({ timeout: 1000 })
      .then(() => true, () => false);
    if (!settled) return 'canvas is not attached or stable yet';
    const target = await page.evaluate(async ({ id, rx, ry }) => {
      const getPoint = () => {
        const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
          .find(item => item.container()?.isConnected);
        const shape = stage?.find('Circle, Rect').find(item => item.getAttr('data-testid') === id);
        if (!stage || !shape) return 'canvas shape has not rendered';
        // The stage takes its width from the box around it a few frames after that box changes size.
        if (stage.width() !== stage.container().parentElement?.clientWidth) return 'canvas is still being resized';
        const canvas = stage.getContent().getBoundingClientRect();
        const bounds = shape.getClientRect();
        const x = Math.round(canvas.x + bounds.x + bounds.width * rx);
        const y = Math.round(canvas.y + bounds.y + bounds.height * ry);
        const element = document.elementFromPoint(x, y);
        if (element?.tagName !== 'CANVAS') return `canvas point is covered by ${element?.tagName ?? 'the viewport edge'}`;
        const hit = stage.getIntersection({ x: x - canvas.x, y: y - canvas.y });
        if (hit !== shape) return `canvas point hits ${hit?.getAttr('data-testid') ?? 'no target'}`;
        return { x, y };
      };
      const first = getPoint();
      if (typeof first === 'string') return first;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const next = getPoint();
      if (typeof next === 'string') return next;
      return first.x === next.x && first.y === next.y ? next : 'canvas target is moving';
    }, { id: testId, rx: xRatio, ry: yRatio });
    if (typeof target === 'string') return target;
    point = target;
    return 'ready';
  }, { message: `Pointer target ${testId} is ready` }).toBe('ready');
  return point;
}

/**
 * A point of the drawing where nothing is drawn. Right after a zoom or pan the
 * camera and Konva's hit graph can still be settling, so this waits, like
 * `canvasInteractionPoint`, until the same empty point is found on two frames.
 */
export async function emptyCanvasPoint(page: Page) {
  let point = { x: 0, y: 0 };
  await expect.poll(async () => {
    const found = await page.evaluate(async () => {
      const find = () => {
        const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
          .find(item => item.container()?.isConnected);
        if (!stage || stage.width() !== stage.container().parentElement?.clientWidth) return null;
        const box = stage.container().getBoundingClientRect();
        for (let y = 0.2; y < 0.85; y += 0.05) {
          for (let x = 0.1; x < 0.9; x += 0.05) {
            const local = { x: box.width * x, y: box.height * y };
            const element = document.elementFromPoint(box.x + local.x, box.y + local.y);
            if (!stage.getIntersection(local) && element?.tagName === 'CANVAS') {
              return { x: box.x + local.x, y: box.y + local.y };
            }
          }
        }
        return null;
      };
      const first = find();
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const next = find();
      return first && next && first.x === next.x && first.y === next.y ? next : null;
    });
    if (found) point = found;
    return found !== null;
  }, { message: 'an empty spot of the drawing' }).toBe(true);
  return point;
}

/** MUI's default `md` breakpoint, which the theme keeps: the navigation is a permanent sidebar from here on. */
const DESKTOP_NAVIGATION_MIN_WIDTH = 900;

/**
 * Resizes the viewport of a page showing the Graphic, then waits until the window has the new size
 * and the navigation matches its width: the permanent sidebar from 900 px, the mobile menu button
 * below (#2778). The CSS layout follows at once, but the navigation and the Graphic's sidebar
 * follow their media queries a few frames later, and the stage is measured after that. Each
 * layout in between can stand still for a frame, so a canvas point taken in it lands elsewhere
 * once the navigation appears beside the drawing. The stage width is not checked here:
 * `canvasInteractionPoint` and `emptyCanvasPoint` wait for it.
 */
export async function setGraphicViewportSize(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await expect.poll(() => page.evaluate(({ width, height, desktopMinWidth }) => {
    if (window.innerWidth !== width || window.innerHeight !== height) return 'the page has not been resized yet';
    const desktop = window.matchMedia(`(min-width: ${desktopMinWidth}px)`).matches;
    const mobileNavigation = document.querySelector('[data-testid="mobile-navigation-trigger"]') !== null;
    return desktop === mobileNavigation ? 'the navigation has not switched layout yet' : 'ready';
  }, { ...size, desktopMinWidth: DESKTOP_NAVIGATION_MIN_WIDTH }), {
    message: `The app is laid out for ${size.width}x${size.height}`,
  }).toBe('ready');
}

// Must default to the same BACKEND_PORT used to configure the backend webServer in
// playwright.config.ts, or fixture setup silently hits whatever else happens to be
// running on port 8000 (e.g. a developer's own long-running dev backend) instead of
// the backend actually under test.
const defaultBackendPort = process.env.BACKEND_PORT ?? '8000';
const e2eApiBase = process.env.PLAYWRIGHT_E2E_API_BASE ?? `http://127.0.0.1:${defaultBackendPort}/api/__e2e__/invite-flow/`;
const e2eToken = process.env.E2E_TEST_TOKEN || 'openfarmplanner-e2e-token';

export const graphicDisplayButton = (page: Page) => page.getByTestId('graphical-display-mode');
export const graphicWorkspaceToolbar = (page: Page) => page.getByTestId('graphical-workspace-controls');
export const graphicLegendButton = (page: Page) => page.getByRole('button', { name: 'Legende', exact: true });

export async function expectGraphicDisplayMode(page: Page, mode: string) {
  const trigger = graphicDisplayButton(page);
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveAccessibleName(`Ebenen · ${mode}`);
}

export async function selectGraphicDisplay(page: Page, mode: string) {
  await graphicDisplayButton(page).press('Enter');
  const item = page.getByRole('menuitemradio', { name: mode, exact: true });
  await item.press('Enter');
  await expectGraphicDisplayMode(page, mode);
  // The closing menu keeps its invisible backdrop over the drawing until its exit transition ends.
  await expect(page.getByRole('menuitemradio', { name: mode, exact: true, includeHidden: true })).toHaveCount(0);
}

/** The Graphic's current zoom, read from the drawing; the numeric zoom readout is gone (#1993). */
export async function graphicZoom(page: Page): Promise<number> {
  return page.evaluate(() => {
    const stages = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement | null; scaleX(): number }> } })
      .Konva?.stages ?? [];
    const stage = stages.find(item => item.container()?.isConnected);
    return stage ? Math.abs(stage.scaleX()) : Number.NaN;
  });
}

export const graphicModeButton = (page: Page, mode: 'Anbauplanung' | 'Flächen bearbeiten') =>
  graphicWorkspaceToolbar(page).getByTestId('graphical-mode-selector').getByRole('button', { name: mode, exact: true });

/** Switches between the Planning and Edit areas modes of the Graphic (#1993). */
export async function toggleGraphicEdit(page: Page, input: 'mouse' | 'touch' = 'mouse') {
  const editing = await graphicModeButton(page, 'Flächen bearbeiten').getAttribute('aria-pressed') === 'true';
  const button = graphicModeButton(page, editing ? 'Anbauplanung' : 'Flächen bearbeiten');
  if (input === 'touch') await button.tap();
  else await button.click();
}

export async function openGraphicLegend(page: Page, input: 'keyboard' | 'touch' = 'keyboard') {
  const button = graphicLegendButton(page);
  if (input === 'touch') await button.tap();
  else await button.press('Enter');
  const legend = page.getByRole('dialog', { name: 'Legende', exact: true });
  await expect(legend).toBeVisible();
  return legend;
}

/** The contextual individual-plant panel while adding plants or editing a plan's positions (#1727). */
export const individualPlantsPanel = (page: Page) => page.getByRole('region', {
  name: /^(Pflanzen hinzufügen|Positionen bearbeiten)$/,
});

const PLACEMENT_TOOL = /^(Einzeln|Reihe|Bereich)$/;

/** One of the planting editor's direct tools (#2117). */
export const placementTool = (panel: Locator, name: 'Einzeln' | 'Reihe' | 'Bereich') =>
  panel.getByRole('button', { name, exact: true });

/** Pauses placement by releasing the active planting tool (#2117). */
export async function pausePlacement(panel: Locator, input: 'mouse' | 'touch' = 'mouse') {
  await panel.getByRole('button', { name: PLACEMENT_TOOL, pressed: true })[input === 'touch' ? 'tap' : 'click']();
  await expect(panel.getByRole('button', { name: PLACEMENT_TOOL, pressed: true })).toHaveCount(0);
}

/** Chooses the crop in the planting editor that Add plants opens directly (#2117). */
export async function continueIndividualPlacement(page: Page, crop: string) {
  const panel = individualPlantsPanel(page);
  await expect(panel).toBeVisible();
  await panel.getByRole('combobox', { name: 'Kultur (Sorte)', exact: true }).click();
  await page.getByRole('option', { name: crop, exact: true }).click();
  await expect(panel.getByRole('combobox', { name: 'Kultur (Sorte)', exact: true })).toHaveText(crop);
  // The backdrop of the closing list still covers the drawing and would swallow the next tap.
  await expect(page.getByRole('listbox', { includeHidden: true })).toHaveCount(0);
}

/** Starts adding plants from the Graphic sidebar, or its bottom sheet on narrow layouts (#1993). */
export async function openAddIndividualPlants(page: Page, crop: string, input: 'mouse' | 'touch' = 'mouse') {
  const action = page.getByRole('button', { name: 'Pflanzen hinzufügen', exact: true }).first();
  const toolbar = page.getByTestId('graphical-canvas-tools');
  const menu = page.getByRole('menu', { name: 'Weitere Grafikwerkzeuge' });
  const menuItem = menu.getByRole('menuitem', { name: 'Pflanzen hinzufügen', exact: true });
  const activate = input === 'touch' ? 'tap' : 'click';
  const panel = individualPlantsPanel(page);
  // Wait for the drawing to mount before inspecting its responsive controls.
  await expect(toolbar).toBeVisible();
  await expect(async () => {
    // A previous click can have opened the editor before its actionability timeout.
    if (await panel.isVisible()) return;
    if (await action.isVisible()) {
      await action[activate]({ timeout: 1000 });
      return;
    }
    const collapse = await expandCompactCanvasTools(page, input);
    if (!collapse) {
      const overflow = toolbar.getByRole('button', { name: 'Weitere Grafikwerkzeuge', expanded: false });
      if (await overflow.isVisible()) await overflow[activate]({ timeout: 1000 });
    }
    if (await action.isVisible()) {
      await action[activate]({ timeout: 1000 });
      return;
    }
    if (await menuItem.isVisible()) {
      await menuItem[activate]({ timeout: 1000 });
      return;
    }
    throw new Error('Add plants is still loading.');
  }).toPass({ timeout: 10_000 });
  await continueIndividualPlacement(page, crop);
}

/** Exposes the direct compact buttons when the canvas uses a disclosure. */
export async function expandCompactCanvasTools(page: Page, input: 'mouse' | 'touch' = 'mouse') {
  const toolbar = page.getByTestId('graphical-canvas-tools');
  await expect(toolbar).toBeVisible();
  const collapsed = toolbar.locator('button[aria-expanded="false"][aria-controls]:not([aria-haspopup])');
  if (await collapsed.isVisible()) {
    await collapsed[input === 'touch' ? 'tap' : 'click']();
    return toolbar.locator('button[aria-expanded="true"][aria-controls]:not([aria-haspopup])');
  }
  return null;
}

export async function activateCanvasTool(page: Page, name: string, input: 'mouse' | 'touch' = 'mouse') {
  const toolbar = page.getByTestId('graphical-canvas-tools');
  await expect(toolbar).toBeVisible();
  const direct = toolbar.getByRole('button', { name, exact: true });
  const tapOrClick = input === 'touch' ? 'tap' : 'click';
  // Wide workspaces keep Undo and Redo in the toolbar (#1993).
  const workspaceTool = page.getByTestId('graphical-history-tools').getByRole('button', { name, exact: true });
  if (await workspaceTool.isVisible()) {
    await workspaceTool[tapOrClick]();
    return;
  }
  if (await direct.isVisible()) {
    await direct[tapOrClick]();
    return;
  }
  const collapse = await expandCompactCanvasTools(page, input);
  if (collapse) {
    await direct[tapOrClick]();
    // Fullscreen can replace the disclosure while the action is taking effect.
    await collapse.evaluateAll(([button]) => {
      if (button instanceof HTMLButtonElement && button.getClientRects().length) button.click();
    });
    return;
  }
  const trigger = toolbar.getByRole('button', { name: 'Weitere Grafikwerkzeuge' });
  await trigger[tapOrClick]();
  const menu = page.getByRole('menu', { name: 'Weitere Grafikwerkzeuge' });
  await menu.getByRole('menuitem', { name, exact: true })[tapOrClick]();
}

const COMPACT_GRAPHIC_TOOLBAR_BREAKPOINT_PX = 1200; // MUI default `lg` breakpoint (FieldsBedsPage.tsx).

/**
 * Waits until no Graphic move, undo, or redo write is still pending.
 *
 * `savedHistoryBlocked` disables both Undo and Redo while `moveSaving` runs and
 * clears them together in `finally`, so wide layouts wait for history buttons;
 * compact layouts (< 1200 px) do not render those buttons and wait for the save
 * status indicator instead (#3020).
 */
export async function waitForGraphicWriteIdle(page: Page, direction?: 'undo' | 'redo'): Promise<void> {
  const width = page.viewportSize()?.width ?? 1440;
  if (width >= COMPACT_GRAPHIC_TOOLBAR_BREAKPOINT_PX) {
    const history = page.getByTestId('graphical-history-tools');
    if (direction === 'undo') {
      await expect(history.getByRole('button', { name: 'Rückgängig' })).toBeEnabled();
    } else if (direction === 'redo') {
      await expect(history.getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
    } else {
      await expect(history.locator(
        '[data-canvas-tool="undo"]:not([aria-disabled="true"]), [data-canvas-tool="redo"]:not([aria-disabled="true"])',
      ).first()).toBeVisible();
    }
    return;
  }
  await expect(page.getByTestId('graphical-save-status')).toHaveAttribute('data-status', 'saved');
}

export const VIEWPORTS = [
  { key: 'mobile', width: 375, height: 800 },
  { key: 'tablet', width: 768, height: 900 },
  { key: 'small-desktop', width: 1024, height: 900 },
  { key: 'desktop', width: 1440, height: 900 },
] as const;

export const MAIN_ROUTES = [
  { key: 'dashboard', path: '/app/dashboard', ready: /Übersicht|Dashboard/i },
  { key: 'anbauflaechen', path: '/app/fields-beds', ready: /Anbauflächen|Parzellen|Beete/i },
  { key: 'kulturen', path: '/app/crops', ready: /Kulturbibliothek/i },
  { key: 'anbauplaene', path: '/app/anbauplaene', ready: /Anbaupläne|Anbauplan/i },
  { key: 'anbaukalender', path: '/app/gantt-chart', ready: /Anbaukalender|Kalender/i },
  { key: 'ertragsuebersicht', path: '/app/yield-overview', ready: /Ertragsübersicht|Ertragsverteilung|Ertragsprognose/i },
  { key: 'saatgutbedarf', path: '/app/seed-demand', ready: /Saatgutbedarf/i },
  { key: 'lieferanten', path: '/app/suppliers', ready: /Lieferanten/i },
] as const;

export async function invokeE2EAction(request: APIRequestContext, action: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  return test.step(`Fixture: ${action}`, async () => {
    const response = await request.post(e2eApiBase, {
      headers: { 'X-E2E-Token': e2eToken },
      data: { action, ...payload },
    });
    expect(response.ok()).toBeTruthy();
    return (await response.json()) as Record<string, unknown>;
  });
}

export async function setupUserWithoutProjects(
  request: APIRequestContext,
  scenarioId: string,
): Promise<{ email: string; password: string }> {
  await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
  const fixture = await invokeE2EAction(request, 'setup_empty_user', { scenario_id: scenarioId }) as {
    user: { email: string; password: string };
  };
  return fixture.user;
}

export async function resetE2EScenario(
  request: APIRequestContext,
  scenarioId: string,
): Promise<void> {
  await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
}

export interface LoginCredentials {
  email: string;
  password: string;
}

const LOGIN_SUBMIT_ATTEMPTS = 3;
const LOGIN_RETRY_BACKOFF_MS = 1_000;

export async function fillLoginForm(page: Page, credentials: LoginCredentials): Promise<void> {
  await page.getByLabel('E-Mail').fill(credentials.email);
  await page.locator('input[type="password"]').fill(credentials.password);
}

// Submits the already-filled login form and waits for the app shell. Every
// spec starts here, so one transient failure costs a whole test — and two
// different causes produce the identical symptom (form still on screen, URL
// still /login), which is why they are retried the same way:
//
//  - The form can be re-rendered after the fields were filled. The typed values
//    are then gone and the submit posts empty credentials, which only produces
//    an error alert. Passing `credentials` lets each attempt re-assert the
//    fields, which is the only way to recover from that one.
//  - A login POST can fail transiently under CI load (a throttled burst, a
//    backend hiccup), leaving the same error alert.
//
// A form that has already disappeared means a navigation is under way and
// just slower than the wait, so that case rethrows rather than resubmitting.
// A failure that survives every attempt reports the form's own alert text, so
// the next CI failure says why instead of only "still on /login".
export async function submitLoginFormAndAwaitApp(
  page: Page,
  credentials?: LoginCredentials,
): Promise<void> {
  const submit = page.getByRole('button', { name: 'Anmelden', exact: true });
  const emailField = page.getByLabel('E-Mail');

  for (let attempt = 1; attempt <= LOGIN_SUBMIT_ATTEMPTS; attempt += 1) {
    if (credentials && (await emailField.inputValue().catch(() => '')) !== credentials.email) {
      await fillLoginForm(page, credentials);
    }

    // The button is disabled while a submit is in flight, so this also keeps a
    // retry from clicking into the previous attempt.
    await expect(submit).toBeEnabled();
    await submit.click();

    try {
      await expect(page).toHaveURL(/\/app\//, { timeout: 10_000 });
      return;
    } catch (error) {
      if (!(await submit.isVisible().catch(() => false))) {
        throw error;
      }
      if (attempt === LOGIN_SUBMIT_ATTEMPTS) {
        const alerts = await page.getByRole('alert').allTextContents().catch(() => []);
        const reported = alerts.map((text) => text.trim()).filter(Boolean).join(' | ');
        throw new Error(
          `Login did not reach the app shell after ${LOGIN_SUBMIT_ATTEMPTS} attempts. `
          + `URL: ${page.url()}. Form alerts: ${reported || 'none'}.`,
          { cause: error },
        );
      }
      await page.waitForTimeout(LOGIN_RETRY_BACKOFF_MS);
    }
  }
}

/** Opens an invitation link signed out and takes its way to the login form. */
export async function openInvitationLogin(page: Page, inviteUrl: string): Promise<void> {
  await page.goto(inviteUrl);
  // By target: the server's pre-rendered start page, visible until the app has loaded, has sign-in links of its own.
  await page.locator('a[href^="/login?next="]').click();
  await expect(page).toHaveURL(/\/login\?next=/);
}

export async function loginWithDeterministicProject(
  page: Page,
  request: APIRequestContext,
  scenarioId: string,
  options: {
    demoProject?: boolean;
    /**
     * Seeds the cross-browser screenshot suite's fixed dataset
     * (backend/farm/e2e_cross_browser_data.py) instead of an empty project.
     */
    crossBrowserData?: boolean;
    loginAsAdmin?: boolean;
    languageCode?: 'de' | 'en';
    /** Grants the admin fixture user crop-library moderator rights. */
    libraryModerator?: boolean;
    /** Makes the admin fixture user a crop-library admin (platform staff). */
    libraryAdmin?: boolean;
    /** Seeds the demo project's current season for this year instead of today's. */
    demoYear?: number;
  } = {},
): Promise<{
  /** The second fixture account and the link with which it joins the project. */
  inviteUrl: string;
  invitee: { email: string; password: string };
}> {
  await invokeE2EAction(request, 'reset', { scenario_id: scenarioId });
  const setupAction = options.crossBrowserData ? 'setup_cross_browser' : options.demoProject ? 'setup_demo' : 'setup';
  const fixture = await invokeE2EAction(request, setupAction, {
    scenario_id: scenarioId,
    invitation_state: 'pending',
    ...(options.languageCode ? { language_code: options.languageCode } : {}),
    ...(options.libraryModerator ? { library_moderator: true } : {}),
    ...(options.libraryAdmin ? { library_admin: true } : {}),
    ...(options.demoYear ? { demo_year: options.demoYear } : {}),
  }) as {
    inviteUrl: string;
    admin: { email: string; password: string };
    invitee: { email: string; password: string };
  };

  const loginUser = options.loginAsAdmin ? fixture.admin : fixture.invitee;
  if (options.loginAsAdmin) {
    await page.goto('/login');
  } else {
    await openInvitationLogin(page, fixture.inviteUrl);
  }
  await fillLoginForm(page, loginUser);
  await submitLoginFormAndAwaitApp(page, loginUser);
  return fixture;
}

/** Signs the second fixture account in, in a page of its own. */
export async function logInFixtureInvitee(
  page: Page,
  fixture: { inviteUrl: string; invitee: { email: string; password: string } },
): Promise<void> {
  await openInvitationLogin(page, fixture.inviteUrl);
  await fillLoginForm(page, fixture.invitee);
  await submitLoginFormAndAwaitApp(page, fixture.invitee);
}

// Saves a fields-beds hierarchy row by tabbing through the editable cells, then
// forcing a blur. The row has a non-editable "notes" cell after width_m;
// tabbing past it moves focus outside the grid entirely without MUI ever
// firing rowEditStop, so the row stays visually in edit mode until something
// else blurs it explicitly.
export async function tabSaveHierarchyRow(page: Page): Promise<void> {
  // Lets MUI's internal (debounced) cell-edit commit for the name field flush
  // before tabbing away, since tabbing away immediately can lose that edit and
  // cause the row to be wrongly treated as empty on blur.
  await page.waitForTimeout(100);
  await page.keyboard.press('Tab'); // name → length_m
  await page.keyboard.press('Tab'); // length_m → width_m
  await page.keyboard.press('Tab'); // width_m → notes (focusable but not editable)
  // Let MUI finish processing the last Tab (committing the row's tracked edit
  // state) before the click-away triggers the save; clicking immediately can
  // read an incomplete edit state and wrongly treat the row as empty.
  await page.waitForTimeout(200);
  await page.locator('h1', { hasText: 'Anbauflächen' }).click();
}

/**
 * Starts a new plot (Parzelle) the way users do: from the add action of the
 * first location row in the Growing Areas list. The topbar only adds locations.
 */
export async function startNewFieldFromLocationRow(page: Page): Promise<void> {
  const locationRow = page.locator('[role="row"][data-id^="location-"]').first();
  await locationRow.hover();
  await locationRow.getByRole('button', { name: 'Parzelle', exact: true }).click();
}

/** A fixture request that hangs fails by name instead of silently using up the test timeout (#2592). */
const API_REQUEST_TIMEOUT_MS = 60_000;

/**
 * Calls the project API from inside the page, reusing the logged-in session,
 * its CSRF cookie and the active project - the shortest way for a spec to set
 * up domain data that has no dedicated E2E fixture action.
 */
export async function apiRequest<T>(
  page: Page,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  data?: Record<string, unknown>,
  sourceSeason?: number,
): Promise<T> {
  const activeProjectId = await page.evaluate(() => window.localStorage.getItem('activeProjectId'));
  const csrfToken = await page.evaluate(() =>
    document.cookie.split('; ').find((row) => row.startsWith('csrftoken='))?.split('=')[1] ?? '');

  const result = await page.evaluate(async ({
    requestMethod, requestPath, requestData, requestProjectId, requestCsrfToken, requestSeason, timeoutMs,
  }) => {
    try {
      const response = await fetch(`/api${requestPath}`, {
        method: requestMethod,
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRFToken': requestCsrfToken,
          'X-Project-Id': String(requestProjectId),
          ...(requestSeason !== undefined && { 'X-Season-Id': String(requestSeason) }),
        },
        body: requestMethod === 'GET' || requestMethod === 'DELETE' ? undefined : JSON.stringify(requestData ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      return {
        ok: response.ok,
        status: response.status,
        text,
      };
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'TimeoutError')) throw error;
      return { ok: false, status: 0, text: `no response within ${timeoutMs / 1000} s` };
    }
  }, {
    requestMethod: method,
    requestPath: path,
    requestData: data,
    requestProjectId: activeProjectId,
    requestCsrfToken: csrfToken,
    requestSeason: sourceSeason,
    timeoutMs: API_REQUEST_TIMEOUT_MS,
  });

  expect(result.ok, `${method} ${path} -> ${result.status}: ${result.text}`).toBeTruthy();
  return (result.text ? JSON.parse(result.text) : undefined) as T;
}

/** Switches the units of the active project (#3231) through its settings page and stays there. */
export async function selectProjectUnits(page: Page, units: 'metric' | 'us_customary'): Promise<void> {
  await page.goto('/app/project-settings');
  const general = page.getByRole('region', { name: 'Allgemein', exact: true });
  await general.getByRole('combobox', { name: 'Einheiten', exact: true }).click();
  await page.getByRole('option', { name: units === 'metric' ? 'Metrisch' : 'US-amerikanisch', exact: true }).click();
  const saved = page.waitForResponse(response => /\/projects\/\d+\/$/.test(new URL(response.url()).pathname)
    && response.request().method() === 'PATCH');
  await general.getByRole('button', { name: 'Speichern' }).click();
  const response = await saved;
  expect(response.request().postDataJSON()).toEqual({ unit_system: units });
  expect(response.status()).toBe(200);
  await expect(page.getByText('Projekteinstellungen gespeichert.')).toBeVisible();
}

export async function setViewportPreset(page: Page, preset: (typeof VIEWPORTS)[number]): Promise<void> {
  await page.setViewportSize({ width: preset.width, height: preset.height });
}

export async function waitForPageStable(page: Page, readyPattern?: RegExp): Promise<void> {
  await page.waitForLoadState('networkidle');
  if (readyPattern) {
    await expect(page.getByText(readyPattern).first()).toBeVisible();
  }
  await expect(page.locator('main, [role="main"]').first()).toBeVisible();
}

/**
 * Collects `console.error` and uncaught page errors into the returned array
 * for the rest of the test to assert against. Filters out "Failed to load
 * resource" console noise, which duplicates whatever a response-level (4xx/5xx)
 * check already reports.
 */
export function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') {
      return;
    }
    const text = message.text();
    if (text.includes('Failed to load resource')) {
      return;
    }
    errors.push(`console.error: ${text}`);
  });
  page.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  return errors;
}

// The data grids render their rows continuously (EditableDataGrid's
// `scrollMode="continuous"`), so the number of rendered `[role="row"]` elements
// keeps growing for a moment after the grid's first paint. Tests that snapshot a
// "row count before" and assert the same count afterwards have to wait for that
// growth to finish first, or they compare a partially rendered grid against a
// fully rendered one and fail with a larger count than they captured.
export async function waitForStableRowCount(page: Page): Promise<number> {
  const rows = page.locator('[role="row"][data-id]');
  await expect(rows.first()).toBeVisible();

  let previousCount = -1;
  let stableCount = await rows.count();
  const deadline = Date.now() + 10_000;

  while (previousCount !== stableCount && Date.now() < deadline) {
    previousCount = stableCount;
    await page.waitForTimeout(250);
    stableCount = await rows.count();
  }

  expect(stableCount, 'grid row count did not settle').toBe(previousCount);
  return stableCount;
}

export async function expectNoHorizontalPageOverflow(page: Page): Promise<void> {
  let summary = '';
  const settled = await expect.poll(async () => {
    const result = await page.evaluate(() => {
      const clientWidth = document.documentElement.clientWidth;
      const docOverflow = document.documentElement.scrollWidth - clientWidth;
      const bodyOverflow = document.body.scrollWidth - clientWidth;
      if (docOverflow <= 1 && bodyOverflow <= 1) {
        return { ok: true, summary: '' };
      }
      let widest: { label: string; right: number; excess: number } | null = null;
      for (const el of document.querySelectorAll('*')) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const excess = Math.round(rect.right - clientWidth);
        if (excess > 1 && (!widest || excess > widest.excess)) {
          const id = el.id ? `#${el.id}` : '';
          const cls = typeof el.className === 'string' && el.className.trim()
            ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
            : '';
          widest = { label: `${el.tagName.toLowerCase()}${id}${cls}`, right: Math.round(rect.right), excess };
        }
      }
      const culprit = widest
        ? `; widest=${widest.label} right=${widest.right}px/${clientWidth}px (+${widest.excess}px)`
        : '';
      return {
        ok: false,
        summary: `document=${docOverflow}px, body=${bodyOverflow}px${culprit}`,
      };
    });
    summary = result.summary;
    return result.ok;
  }, { timeout: 2_000 }).toBe(true).then(() => true, () => false);
  expect(settled, `page scrolls horizontally (${summary})`).toBe(true);
}

export async function expectNoHorizontalElementOverflow(element: Locator): Promise<void> {
  const { excess, left, right, viewport } = await element.evaluate(node => {
    const bounds = node.getBoundingClientRect();
    return {
      excess: node.scrollWidth - node.clientWidth,
      left: bounds.left,
      right: bounds.right,
      viewport: document.documentElement.clientWidth,
    };
  });
  expect(excess, 'element scrolls horizontally').toBeLessThanOrEqual(1);
  expect(left, 'element extends beyond the left viewport edge').toBeGreaterThanOrEqual(-1);
  expect(right, 'element extends beyond the right viewport edge').toBeLessThanOrEqual(viewport + 1);
}

/**
 * The shared topbar's visible title and controls stay inside the viewport,
 * never intersect each other and each receives a click at its own centre.
 * Page-level overflow checks miss a control drawn over the title (#930).
 */
export async function expectTopbarControlsSeparate(page: Page): Promise<void> {
  const problems = await page.getByRole('banner').evaluate((banner) => {
    const label = (node: Element) => node.getAttribute('aria-label') || node.textContent?.trim() || node.tagName;
    const controls = Array.from(banner.querySelectorAll('h1, button')).filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden';
    });
    const issues: string[] = [];
    controls.forEach((control, index) => {
      const rect = control.getBoundingClientRect();
      if (rect.left < -1 || rect.right > window.innerWidth + 1) issues.push(`${label(control)} leaves the viewport`);
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const clickable = getComputedStyle(control).pointerEvents !== 'none';
      if (clickable && (!hit || !control.contains(hit))) issues.push(`${label(control)} is covered by ${hit ? label(hit) : 'nothing'}`);
      for (const other of controls.slice(index + 1)) {
        if (control.contains(other) || other.contains(control)) continue;
        const box = other.getBoundingClientRect();
        // Grouped outlined buttons share a 1px border.
        const overlapX = Math.min(rect.right, box.right) - Math.max(rect.left, box.left);
        const overlapY = Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top);
        if (overlapX > 1 && overlapY > 1) issues.push(`${label(control)} overlaps ${label(other)}`);
      }
    });
    return issues;
  });
  expect(problems, 'topbar controls overlap, leave the viewport or are covered').toEqual([]);
}
