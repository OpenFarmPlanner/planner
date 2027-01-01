import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type Konva from 'konva';
import {
  activateCanvasTool, apiRequest, canvasInteractionPoint, expectGraphicDisplayMode, graphicDisplayButton, graphicLegendButton, graphicWorkspaceToolbar, individualPlantsPanel, loginWithDeterministicProject, openGraphicLegend, placementTool, selectGraphicDisplay, toggleGraphicEdit, waitForGraphicWriteIdle,
} from './utils';

async function dismissOptionalPlanningHint(card: Locator) {
  const note = card.getByRole('note').filter({ hasText: 'Die grafische Planung ist optional.' });
  await expect(note).toContainText('Du kannst deinen gesamten Anbau auch ohne grafische Ansicht planen.');
  // By keyboard: the note sits above the canvas, so a click would leave the pointer over
  // the canvas tools that move up into its place and open their tooltip.
  await note.getByRole('button', { name: 'Schließen' }).focus();
  await note.page().keyboard.press('Enter');
  await expect(note).toHaveCount(0);
}
async function canvasRects(page: Page, prefix: string) {
  return page.evaluate(prefix => {
    const konva = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva;
    return (konva?.stages ?? []).filter(stage => stage.container()?.isConnected)
      .flatMap(stage => stage.find('Rect, Text').map(node => ({
        id: String(node.getAttr('data-testid') ?? ''),
        ...node.getAbsolutePosition(stage), width: node.width(), height: node.height(),
        rotation: node.rotation(), bounds: node.getClientRect(), issue: node.getAttr('data-geometry-issue') ?? null,
        annotation: node.getAttr('data-area-annotation-placement') ?? null,
        text: node.getClassName() === 'Text' ? node.getAttr('text') as string : null,
        screenSize: { width: node.width() * stage.scaleX(), height: node.height() * stage.scaleY() },
        stage: { width: stage.width(), height: stage.height() },
        container: { x: stage.container().getBoundingClientRect().x, y: stage.container().getBoundingClientRect().y },
      }))).filter(rect => rect.id.startsWith(prefix));
  }, prefix);
}

async function waitForParcelDragTarget(page: Page, fieldId: number) {
  await expect.poll(() => page.evaluate(fieldId => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    return stage?.find<Konva.Group>('Group').find(group => group.getAttr('data-testid') === `field-group-${fieldId}`)
      ?.draggable() ?? false;
  }, fieldId)).toBe(true);
}

test('fits unsaved plots together and shows readable beds in the schematic view', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, `graphical-layout-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Grafik913' });
  const fieldIds: number[] = [];
  const bedIds: number[] = [];
  const layoutWrites: string[] = [];
  page.on('request', request => {
    if (/\/layouts\/$/.test(new URL(request.url()).pathname) && request.method() !== 'GET') layoutWrites.push(request.method());
  });
  for (const [index, width, length] of [[1, 10, 20], [2, 24, 6], [3, 8, 8]]) {
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: `Parzelle ${index}`, location: location.id, width_m: width, length_m: length,
    });
    fieldIds.push(field.id);
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: `Beet ${index} mit einem langen lesbaren Namen`, field: field.id,
      width_m: 2,
      length_m: index === 1 ? 15 : 4,
    });
    bedIds.push(bed.id);
  }
  await page.goto('/app/fields-beds');
  // The project's own first location (named after the project, #1190) is
  // preselected, so pick the one this test fills.
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${location.id}/layouts/`));
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'Grafik913');
  await layouts;
  await page.waitForLoadState('networkidle');
  await page.getByRole('region', { name: 'Standort: Grafik913', exact: true }).scrollIntoViewIfNeeded();
  for (const viewport of [
    { width: 1440, height: 900 }, { width: 1024, height: 900 },
    { width: 768, height: 900 }, { width: 375, height: 800 }, { width: 800, height: 375 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.getByRole('region', { name: 'Standort: Grafik913', exact: true }).scrollIntoViewIfNeeded();
    // Wait for the actual canvas card to be measured after responsive reflow.
    await expect.poll(async () => {
      const field = (await canvasRects(page, `field-rect-${fieldIds[0]}`))[0];
      const bottom = field.container.y + field.stage.height;
      return field.stage.width <= viewport.width && bottom <= viewport.height && bottom >= viewport.height - 32;
    }).toBe(true);
    await expect.poll(async () => (await canvasRects(page, 'bed-rect-')).filter(bed => bedIds.includes(Number(bed.id.replace('bed-rect-', '')))).length).toBe(3);
    const fields = (await canvasRects(page, 'field-rect-')).filter(field => fieldIds.includes(Number(field.id.replace('field-rect-', ''))));
    expect(fields).toHaveLength(3);
    for (const field of fields) {
      expect(field.bounds.x).toBeGreaterThanOrEqual(0);
      // Konva bounds include the scaled stroke around the top fit inset.
      expect(field.bounds.y).toBeGreaterThanOrEqual(44);
      expect(field.bounds.x + field.bounds.width).toBeLessThanOrEqual(field.stage.width + 1);
      expect(field.bounds.y + field.bounds.height).toBeLessThanOrEqual(field.stage.height + 1);
    }
    expect(fields[0].width / fields[0].height).toBeCloseTo(2);
    expect(fields[1].width / fields[1].height).toBeCloseTo(1 / 4);
    for (const [index, field] of fields.entries()) {
      for (const other of fields.slice(index + 1)) {
        expect(field.x + field.width <= other.x || other.x + other.width <= field.x ||
          field.y + field.height <= other.y || other.y + other.height <= field.y).toBe(true);
      }
    }
    const beds = (await canvasRects(page, 'bed-rect-')).filter(bed => bedIds.includes(Number(bed.id.replace('bed-rect-', ''))));
    expect(beds[1].screenSize).toEqual(beds[2].screenSize);
    expect(beds[1].screenSize.width / fields[1].screenSize.width).toBeCloseTo(4 / 6);
    const labels = await canvasRects(page, 'bed-label-');
    for (const bed of beds) {
      const label = labels.find(label => label.id === bed.id.replace('bed-rect-', 'bed-label-'));
      if (bed.screenSize.height >= 13 && bed.screenSize.width >= 22) {
        expect(label).toBeDefined();
        expect(label!.rotation).toBe(0);
        expect(label!.bounds.x).toBeGreaterThanOrEqual(bed.bounds.x - 1);
        expect(label!.bounds.y).toBeGreaterThanOrEqual(bed.bounds.y - 1);
        expect(label!.bounds.x + label!.bounds.width).toBeLessThanOrEqual(bed.bounds.x + bed.bounds.width + 1);
        expect(label!.bounds.y + label!.bounds.height).toBeLessThanOrEqual(bed.bounds.y + bed.bounds.height + 1);
      }
    }
    await page.mouse.move(1, viewport.height - 1);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`graphical-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
    if (viewport.height === 375) {
      await page.getByRole('region', { name: 'Standort: Grafik913', exact: true })
        .screenshot({ path: testInfo.outputPath('graphical-landscape-card.png'), animations: 'disabled' });
    }
  }
  await page.setViewportSize({ width: 375, height: 800 });
  const card = page.getByRole('region', { name: 'Standort: Grafik913', exact: true });
  await expect.poll(async () => (await canvasRects(page, `bed-rect-${bedIds[0]}`))[0].stage.width).toBeLessThanOrEqual(375);
  await card.scrollIntoViewIfNeeded();
  const zoomTarget = (await canvasRects(page, `bed-rect-${bedIds[0]}`))[0];
  await page.mouse.move(zoomTarget.container.x + zoomTarget.bounds.x + zoomTarget.bounds.width / 2,
    zoomTarget.container.y + zoomTarget.bounds.y + zoomTarget.bounds.height / 2);
  for (let i = 0; i < 2; i += 1) {
    const before = (await canvasRects(page, `bed-rect-${bedIds[0]}`))[0].screenSize.height;
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await canvasRects(page, `bed-rect-${bedIds[0]}`))[0].screenSize.height).toBeGreaterThan(before);
  }
  await expect.poll(async () => (await canvasRects(page, `bed-label-${bedIds[0]}`)).length).toBe(1);
  let zoomedLabel = (await canvasRects(page, `bed-label-${bedIds[0]}`))[0];
  if (zoomedLabel.bounds.x + zoomedLabel.bounds.width > zoomedLabel.stage.width) {
    await page.keyboard.press('ArrowRight');
    zoomedLabel = (await canvasRects(page, `bed-label-${bedIds[0]}`))[0];
  }
  expect(zoomedLabel.bounds.x).toBeGreaterThanOrEqual(0);
  expect(zoomedLabel.bounds.y).toBeGreaterThanOrEqual(0);
  expect(zoomedLabel.bounds.x + zoomedLabel.bounds.width).toBeLessThanOrEqual(zoomedLabel.stage.width);
  await page.screenshot({ path: testInfo.outputPath('graphical-mobile-zoomed.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1600, height: 900 });
  const drawingColumn = card.locator('[data-graphical-workspace] > :first-child');
  await expect.poll(async () => {
    const availableWidth = await drawingColumn.evaluate(column => column.clientWidth);
    const [{ stage }] = await canvasRects(page, `field-rect-${fieldIds[0]}`);
    return stage.width === availableWidth && stage.width > zoomedLabel.stage.width;
  }).toBe(true);
  await activateCanvasTool(page, 'Alles einpassen');
  await page.getByRole('region', { name: 'Standort: Grafik913', exact: true }).scrollIntoViewIfNeeded();
  const fitsBounds = (field: Awaited<ReturnType<typeof canvasRects>>[number]) =>
    field.bounds.x >= 0
    // Konva bounds include the scaled stroke around the top fit inset.
    && field.bounds.y >= 44
    && field.bounds.x + field.bounds.width <= field.stage.width + 1
    && field.bounds.y + field.bounds.height <= field.stage.height + 1;
  await expect.poll(async () => {
    const field = (await canvasRects(page, `field-rect-${fieldIds[0]}`))[0];
    return Boolean(field && fitsBounds(field));
  }).toBe(true);
  const original = (await canvasRects(page, `field-rect-${fieldIds[0]}`))[0];
  for (let turn = 1; turn <= 4; turn += 1) {
    await card.getByRole('button', { name: 'Ansicht um 90° nach rechts drehen', exact: true }).click();
    const expectedRatio = turn % 2 ? 0.5 : 2;
    await expect.poll(async () => {
      const field = (await canvasRects(page, `field-rect-${fieldIds[0]}`))[0];
      if (!field || Math.abs(field.width / field.height - expectedRatio) >= 0.01) return false;
      const labels = await canvasRects(page, 'bed-label-');
      if (labels.some(label => label.rotation !== 0)) return false;
      return fitsBounds(field);
    }).toBe(true);
  }
  await expect.poll(async () => {
    const restored = (await canvasRects(page, `field-rect-${fieldIds[0]}`))[0];
    return restored ? Math.max(Math.abs(restored.x - original.x), Math.abs(restored.y - original.y)) : Infinity;
  }).toBeLessThanOrEqual(0.01);
  await card.getByRole('button', { name: 'Ansicht um 90° nach rechts drehen', exact: true }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('Ansicht um 90° nach rechts drehen (R)');
  await card.getByRole('button', { name: 'Ansicht um 90° nach links drehen', exact: true }).click();
  await card.getByRole('button', { name: 'Ansicht um 90° nach rechts drehen', exact: true }).click();
  const bed = (await canvasRects(page, `bed-rect-${bedIds[0]}`))[0];
  await page.mouse.click(bed.container.x + bed.bounds.x + bed.bounds.width / 2,
    bed.container.y + bed.bounds.y + bed.bounds.height / 2);
  const preview = page.getByRole('region', { name: 'Beet 1 mit einem langen lesbaren Namen', exact: true });
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('15 × 2 m');
  await expect(page).toHaveURL(/graphic-planning$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const camera = await activeCamera(page);
  await preview.getByRole('button', { name: 'Beetdetails öffnen' }).click();
  await expect(page).toHaveURL(new RegExp(`/fields-beds/beds/${bedIds[0]}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Beet 1 mit einem langen lesbaren Namen' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('graphical-bed-details.png'), animations: 'disabled' });
  expect(layoutWrites).toEqual([]);
  await page.getByRole('button', { name: 'Zurück zur Grafik' }).click();
  await expect(card).toBeVisible();
  await expect.poll(() => activeCamera(page)).toEqual(camera);
  const unmeasuredLocation = card.getByRole('button', { name: 'Standort · Grafik913' });
  await unmeasuredLocation.click();
  const locationPreview = page.getByRole('region', { name: 'Grafik913', exact: true });
  await expect(locationPreview).toBeVisible();
  await expect(locationPreview).not.toContainText('m²');
  await expect(locationPreview).not.toContainText(' × ');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    localStorage.setItem('ui.language', 'fr');
    localStorage.setItem('ui.language.pendingChoice', 'fr');
  });
  await page.setViewportSize({ width: 375, height: 800 });
  await page.reload();
  await page.getByRole('button', { name: 'Autres outils du plan', exact: true }).click();
  const rotateRight = page.getByRole('button', { name: 'Tourner la vue de 90° vers la droite', exact: true });
  await rotateRight.hover();
  await page.screenshot({ path: testInfo.outputPath('graphical-mobile-fr.png'), animations: 'disabled' });
  await rotateRight.click();
});

function shapePoint(shape: Awaited<ReturnType<typeof canvasRects>>[number], x = 0.5, y = 0.5) {
  return {
    x: shape.container.x + shape.bounds.x + shape.bounds.width * x,
    y: shape.container.y + shape.bounds.y + shape.bounds.height * y,
  };
}

async function selectionFixture(page: Page) {
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Lernhof', width_m: 24, length_m: 28,
  });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Lernparzelle', location: location.id, width_m: 12, length_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Lernbeet', field: parcel.id, width_m: 2, length_m: 4,
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'Lernhof');
  const card = page.getByRole('region', { name: 'Standort: Lernhof' });
  await card.scrollIntoViewIfNeeded();
  await expect.poll(async () => (await canvasRects(page, `bed-rect-${bed.id}`)).length).toBe(1);
  return { location, parcel, bed, card };
}

test('keeps growing-area annotations clear of dense beds and preserves access to suppressed names', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1060, height: 900 });
  await loginWithDeterministicProject(page, request, `annotation-layout-${testInfo.workerIndex}`, {
    demoProject: true, demoYear: 2026, loginAsAdmin: true,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Beschriftungsfläche', width_m: 48, length_m: 24,
  });
  const open = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Offene Parzelle', location: location.id, width_m: 12, length_m: 10,
  });
  const packed = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Volle Parzelle', location: location.id, width_m: 8, length_m: 8,
  });
  const longName = 'W'.repeat(135);
  const crowded = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: longName, location: location.id, width_m: 7, length_m: 8,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Flächenfüllendes Beet', field: packed.id, width_m: 8, length_m: 8,
  });
  const layoutsPath = `/locations/${location.id}/layouts/`;
  await apiRequest(page, 'PUT', layoutsPath, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [
      { field: open.id, x: 36, y: 36 }, { field: packed.id, x: 306, y: 108 },
      { field: crowded.id, x: 468, y: 108 },
    ],
    bed_layouts: [{ bed: bed.id, x: 0, y: 0 }],
  });
  const saved = await apiRequest(page, 'GET', layoutsPath);
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'Beschriftungsfläche');
  const card = page.getByRole('region', { name: 'Standort: Beschriftungsfläche' });
  await card.scrollIntoViewIfNeeded();
  const label = async (fieldId: number) => (await canvasRects(page, `field-label-${fieldId}`))[0];
  await expect.poll(async () => (await label(open.id))?.annotation).toBe('inside');
  await expect.poll(async () => (await label(packed.id))?.annotation).toBe('outside');
  await expect.poll(async () => (await canvasRects(page, `location-boundary-label-${location.id}`))[0]?.text)
    .toBe('Beschriftungsfläche · 24 × 48 m');
  const outside = await label(packed.id);
  const bedShape = (await canvasRects(page, `bed-rect-${bed.id}`))[0];
  const { x, y, width, height } = outside.bounds;
  expect(x + width <= bedShape.bounds.x || x >= bedShape.bounds.x + bedShape.bounds.width ||
    y + height <= bedShape.bounds.y || y >= bedShape.bounds.y + bedShape.bounds.height).toBe(true);
  const leaderListening = await page.evaluate(fieldId => {
    const konva = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva;
    const stage = konva.stages.find(item => item.container()?.isConnected)!;
    return stage.find('Line').find(node => node.getAttr('data-testid') === `field-label-${fieldId}-leader`)?.isListening();
  }, packed.id);
  expect(leaderListening).toBe(false);
  expect(await label(crowded.id)).toBeUndefined();
  await card.screenshot({ path: testInfo.outputPath('growing-area-annotations-desktop.png') });
  const point = shapePoint((await canvasRects(page, `field-rect-${crowded.id}`))[0]);
  await page.mouse.move(point.x, point.y);
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toHaveCount(0);
  await page.mouse.click(point.x, point.y);
  const preview = page.getByTestId('graphical-object-preview');
  await expect(preview).toHaveAccessibleName(longName);
  expect(await preview.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  const target = card.locator(`[data-graphical-object-target="field:${crowded.id}"]`);
  await target.press('Enter');
  await expect(preview).toHaveAccessibleName(longName);
  await page.keyboard.press('Escape');
  await expect(target).toBeFocused();
  expect(await target.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const openPlot = async () => (await canvasRects(page, `field-rect-${open.id}`))[0];
  await toggleGraphicEdit(page);
  await waitForParcelDragTarget(page, open.id);
  const beforeDrag = await openPlot();
  const labelBeforeDrag = await label(open.id);
  const grab = shapePoint(labelBeforeDrag);
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  await page.mouse.move(grab.x + 36, grab.y + 18, { steps: 4 });
  await expect.poll(async () => (await openPlot()).bounds.x).toBeGreaterThan(beforeDrag.bounds.x + 10);
  await expect.poll(async () => (await label(open.id)).bounds.x).toBeGreaterThan(labelBeforeDrag.bounds.x + 10);
  expect((await label(open.id)).bounds.height).toBeCloseTo(labelBeforeDrag.bounds.height);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(async () => (await label(open.id)).bounds.x).toBeCloseTo(labelBeforeDrag.bounds.x);
  await toggleGraphicEdit(page);
  const initial = await label(open.id);
  await activateCanvasTool(page, 'Hineinzoomen');
  await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(bedShape.screenSize.width / bedShape.width);
  expect((await label(open.id))?.bounds.height).toBeCloseTo(initial.bounds.height);
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await expect.poll(async () => (await label(open.id))?.rotation).toBe(0);
  expect(await apiRequest(page, 'GET', layoutsPath)).toEqual(saved);
  await selectLocation(page, 'Hofgarten');
  await expect.poll(async () => (await canvasRects(page, 'field-label-')).length).toBeGreaterThan(0);
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect.poll(async () => (await canvasRects(page, 'field-label-')).length).toBeGreaterThan(0);
  await page.getByRole('region', { name: 'Standort: Hofgarten' })
    .screenshot({ path: testInfo.outputPath('growing-area-annotations-hofgarten.png') });
});

test('selects the deepest object, keeps the native blank-canvas menu and supports keyboard details', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1050, height: 900 });
  await loginWithDeterministicProject(page, request, `graphic-selection-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const { location, parcel, bed, card } = await selectionFixture(page);
  const preview = page.getByTestId('graphical-object-preview');
  const hint = card.getByText(/Rechtsklick auf einen Standort/);
  // The optional-planning hint comes first; the gesture hint takes its place (#1582).
  await expect(hint).toHaveCount(0);
  await dismissOptionalPlanningHint(card);
  await expect(hint).toBeVisible();

  const at = async (id: string, x?: number, y?: number) => shapePoint((await canvasRects(page, id))[0], x, y);
  const bedPoint = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.move(bedPoint.x, bedPoint.y);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.mouse.click(bedPoint.x, bedPoint.y);
  await expect(preview).toHaveAccessibleName('Lernbeet');
  await expect(preview).toContainText('4 × 2 m');
  await expect(preview).toContainText('Lernparzelle');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(page).toHaveURL(/graphic-planning$/);

  const parcelPoint = await at(`field-rect-${parcel.id}`, 0.9, 0.17);
  await page.mouse.click(parcelPoint.x, parcelPoint.y);
  await expect(preview).toHaveAccessibleName('Lernparzelle');
  await expect(preview).toContainText('10 × 12 m');
  await expect(preview).toContainText('112 m²');

  const free = await at('graphical-free-area-site');
  await page.mouse.click(free.x, free.y);
  await expect(preview).toHaveAccessibleName('Lernhof');
  await expect(preview).toContainText('Freifläche außerhalb der Parzellen');
  await expect(preview).toContainText('552 m²');
  await expect(preview).toContainText('28 × 24 m');
  await page.screenshot({ path: testInfo.outputPath('graphical-location-preview.png') });
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);

  await page.mouse.move(free.x, free.y);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.mouse.click(free.x, free.y, { button: 'right' });
  await expect(page.getByRole('menu', { name: 'Lernhof' })).toBeVisible();
  await expect(page.getByText(/Rechtsklick auf einen Standort/)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('graphical-object-menu.png') });
  await page.keyboard.press('Escape');
  await expect(hint).toHaveCount(0);
  const locationTarget = card.locator(`[data-graphical-object-target="location:${location.id}"]`);
  await expect(locationTarget).toBeFocused();

  await page.evaluate(() => {
    const canvas = document.querySelector('.konvajs-content')!;
    document.addEventListener('contextmenu', event => {
      canvas.setAttribute('data-native-menu-handled', String(event.defaultPrevented));
    }, { once: true });
  });
  const shape = (await canvasRects(page, `bed-rect-${bed.id}`))[0];
  const blank = { x: shape.container.x + 5, y: shape.container.y + shape.stage.height - 8 };
  await page.mouse.click(blank.x, blank.y, { button: 'right' });
  await expect(page.locator('.konvajs-content')).toHaveAttribute('data-native-menu-handled', 'false');
  await expect(page.getByRole('menu')).toHaveCount(0);

  const keyboardBed = card.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await keyboardBed.press('Enter');
  await expect(preview).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(keyboardBed).toBeFocused();
  await keyboardBed.press('Shift+F10');
  const bedMenu = page.getByRole('menu', { name: 'Lernbeet' });
  await expect(bedMenu).toBeVisible();
  await bedMenu.getByRole('menuitem', { name: 'Beetdetails' }).press('Enter');
  await expect(page).toHaveURL(new RegExp(`/fields-beds/beds/${bed.id}$`));
  await page.getByRole('button', { name: 'Zurück zur Grafik' }).click();
  await expect(card).toBeVisible();
  await expect(hint).toHaveCount(0);

  const center = await at(`bed-rect-${bed.id}`);
  const beforeDoubleClick = await activeCamera(page);
  await page.mouse.dblclick(center.x, center.y);
  expect(await activeCamera(page)).toEqual(beforeDoubleClick);
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(page).toHaveURL(/graphic-planning$/);
  await selectGraphicDisplay(page, 'Aufgaben');
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await page.keyboard.press('ArrowLeft');
  const cameraBeforeDetails = await activeCamera(page);
  const parcelGeometry = (await canvasRects(page, `field-rect-${parcel.id}`))[0];
  await activateCanvasTool(page, 'Vollbild öffnen');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  await locationTarget.press('Shift+F10');
  const fullscreenMenu = page.getByRole('menu', { name: 'Lernhof' });
  await expect(fullscreenMenu).toBeVisible();
  expect(await fullscreenMenu.evaluate(node => document.fullscreenElement?.contains(node))).toBe(true);
  await fullscreenMenu.getByRole('menuitem', { name: 'Standortdetails' }).click();
  await expect(page).toHaveURL(new RegExp(`/fields-beds/locations/${location.id}$`));
  await expect(page.getByTestId('detail-remaining-area')).toContainText('552 m²');
  await expect(page.getByRole('img', { name: /552 m²/ })).toBeVisible();
  const details = page.getByTestId('growing-area-detail');
  const back = details.getByRole('button', { name: 'Zurück zur Grafik', exact: true });
  const heading = details.getByRole('heading', { level: 1 });
  await expect(back).toBeVisible();
  expect((await back.boundingBox())!.y).toBeLessThan((await heading.boundingBox())!.y);
  await details.getByTestId('detail-section-children').getByRole('link', { name: 'Lernparzelle' }).click();
  await expect(page).toHaveURL(new RegExp(`/fields-beds/fields/${parcel.id}$`));
  await expect(back).toBeVisible();
  await expect(page.getByTestId('detail-covered-area')).toContainText('8 m²');
  await details.getByTestId('detail-section-children').getByRole('link', { name: 'Lernbeet' }).click();
  await expect(page).toHaveURL(new RegExp(`/fields-beds/beds/${bed.id}$`));
  await expect(back).toBeVisible();
  await page.goBack();
  await expect(heading).toHaveText('Lernparzelle');
  await back.click();
  await expect(page).toHaveURL(/graphic-planning$/);
  await expect(card).toBeVisible();
  await expectGraphicDisplayMode(page, 'Aufgaben');
  await expect.poll(() => activeCamera(page)).toEqual(cameraBeforeDetails);
  expect((await canvasRects(page, `field-rect-${parcel.id}`))[0].width).toBe(parcelGeometry.width);
});

async function settledShapePoint(page: Page, id: string, xFraction = 0.5, yFraction = 0.5) {
  let point = { x: 0, y: 0 };
  await expect.poll(async () => {
    const settled = await page.locator('.konvajs-content').scrollIntoViewIfNeeded({ timeout: 1000 })
      .then(() => true, () => false);
    if (!settled) return 'canvas is not attached or stable yet';
    const target = await page.evaluate(async ({ id, xFraction, yFraction }) => {
      const getPoint = () => {
        const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
          .find(item => item.container()?.isConnected);
        const shape = stage?.find('Circle, Rect').find(item => item.getAttr('data-testid') === id);
        if (!stage || !shape) return 'canvas shape has not rendered';
        if (stage.width() !== stage.container().parentElement?.clientWidth) return 'canvas is still being resized';
        const canvas = stage.getContent().getBoundingClientRect();
        const bounds = shape.getClientRect();
        const x = Math.round(canvas.x + bounds.x + bounds.width * xFraction);
        const y = Math.round(canvas.y + bounds.y + bounds.height * yFraction);
        const element = document.elementFromPoint(x, y);
        if (element?.tagName !== 'CANVAS') return `canvas point is covered by ${element?.tagName ?? 'the viewport edge'}`;
        const hit = stage.getIntersection({ x: x - canvas.x, y: y - canvas.y });
        const hitId = String(hit?.getAttr('data-testid') ?? '');
        const matchesFreeArea = id === 'graphical-free-area-site' && hitId.startsWith('location-boundary-');
        if (hit !== shape && !matchesFreeArea) return `canvas point hits ${hitId || 'no target'}`;
        return { x, y };
      };
      const first = getPoint();
      if (typeof first === 'string') return first;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const next = getPoint();
      if (typeof next === 'string') return next;
      if (Math.abs(next.x - first.x) > 1 || Math.abs(next.y - first.y) > 1) return 'canvas shape is still moving';
      return next;
    }, { id, xFraction, yFraction });
    if (typeof target === 'string') return target;
    point = target;
    return 'ready';
  }).toBe('ready');
  return point;
}

test.describe('graphical object touch gestures', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('separates taps, long presses and cancelled presses, with a persistent touch hint', async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `graphic-touch-${testInfo.workerIndex}`, { loginAsAdmin: true });
    const { parcel, bed, card } = await selectionFixture(page);
    const touch = await page.context().newCDPSession(page);
    const preview = page.getByTestId('graphical-object-preview');
    const hint = card.getByText(/Standort, Parzelle oder Beet gedrückt halten/);
    await dismissOptionalPlanningHint(card);
    await expect(hint).toBeVisible();
    await expect(card.getByText(/Rechtsklick auf einen Standort/)).toHaveCount(0);
    const points = [
      { id: `bed-rect-${bed.id}`, name: 'Lernbeet' },
      { id: `field-rect-${parcel.id}`, name: 'Lernparzelle', x: 0.9, y: 0.17 },
      { id: 'graphical-free-area-site', name: 'Lernhof' },
    ];
    for (const { id, name, x, y } of points) {
      const point = await settledShapePoint(page, id, x, y);
      await page.touchscreen.tap(point.x, point.y);
      await expect(preview).toHaveAccessibleName(name);
      if (name === 'Lernbeet') await page.screenshot({ path: testInfo.outputPath('graphical-bed-preview-phone.png') });
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await expect(page).toHaveURL(/graphic-planning$/);
      await page.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);

      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      const menu = page.getByRole('menu', { name });
      await expect(menu).toBeVisible();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(menu).toBeVisible();
      await expect(preview).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(hint).toHaveCount(0);
    }

    const point = await settledShapePoint(page, `bed-rect-${bed.id}`);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 20, y: point.y + 20 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    // Wait past the gesture threshold so a leaked timer would open a menu.
    await page.waitForTimeout(500);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(preview).toHaveCount(0);
    const zoomPoint = await settledShapePoint(page, `bed-rect-${bed.id}`);
    const beforeZoom = (await activeCamera(page)).scale;
    await page.touchscreen.tap(zoomPoint.x, zoomPoint.y);
    await page.touchscreen.tap(zoomPoint.x, zoomPoint.y);
    await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(beforeZoom);
    await expect(preview).toHaveCount(0);
    await page.reload();
    await expect(card).toBeVisible();
    await expect(hint).toHaveCount(0);
    const bedPoint = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
    await page.touchscreen.tap(bedPoint.x, bedPoint.y);
    await expect(preview).toHaveAccessibleName('Lernbeet');
  });
});

async function activeCamera(page: Page) {
  return page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
      .find(stage => stage.container()?.isConnected)!;
    return { scale: stage.scaleX(), x: stage.x(), y: stage.y() };
  });
}

async function selectLocation(page: Page, name: string) {
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(page.getByRole('region', { name: `Standort: ${name}`, exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

test('uses the Graphic camera commands only with the appropriate workspace focus', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-camera-commands', { demoProject: true, loginAsAdmin: true });
  const { location, parcel, bed, card } = await selectionFixture(page);
  await dismissOptionalPlanningHint(card);
  const toolbar = card.getByTestId('graphical-canvas-tools');
  await expect(toolbar.getByRole('button', { name: /^Ansicht nach .+ verschieben$/ })).toHaveCount(0);
  const path = `/locations/${location.id}/layouts/`;
  const writes: unknown[] = [];
  page.on('request', item => {
    if (item.url().endsWith(path) && item.method() !== 'GET') writes.push(item.postDataJSON());
  });
  const original = await apiRequest(page, 'GET', path);
  const initial = await activeCamera(page);
  await card.press('1');
  expect(await activeCamera(page)).toEqual(initial);
  const search = page.getByRole('textbox', { name: 'Globale Suche' });
  await card.press('Alt+k');
  await search.fill('Auf Auswahl zoomen');
  await expect(page.getByText('Auf Auswahl zoomen', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  for (let count = 0; count < 5; count++) await activateCanvasTool(page, 'Hineinzoomen');
  await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(initial.scale);
  await card.press('0');
  await expect.poll(() => activeCamera(page)).toEqual(initial);

  const parcelWidth = async () => (await canvasRects(page, `field-rect-${parcel.id}`))[0].width;
  const width = await parcelWidth();
  await card.press('r');
  await expect.poll(parcelWidth).not.toEqual(width);
  const turned = await parcelWidth();
  await card.dispatchEvent('keydown', { key: 'r', repeat: true });
  await card.dispatchEvent('keydown', { key: 'r', isComposing: true });
  await card.press('Control+r');
  expect(await parcelWidth()).toBe(turned);
  await card.press('Shift+r');
  await expect.poll(parcelWidth).toBe(width);

  const parcelTarget = card.locator(`[data-graphical-object-target="field:${parcel.id}"]`);
  await parcelTarget.press('Enter');
  const preview = card.getByTestId('graphical-object-preview');
  await expect(preview).toHaveAccessibleName('Lernparzelle');
  await card.press('1');
  const parcelZoom = await activeCamera(page);
  expect(parcelZoom.scale).toBeGreaterThan(initial.scale);
  await expect(preview).toHaveAccessibleName('Lernparzelle');
  await card.press('0');
  const bedTarget = card.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await bedTarget.press('Enter');
  await expect(preview).toHaveAccessibleName('Lernbeet');
  await card.press('1');
  await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(parcelZoom.scale);
  await expect(preview).toHaveAccessibleName('Lernbeet');

  await card.press('Alt+k');
  await expect(search).toBeFocused();
  await search.fill('Auf Auswahl zoomen');
  await expect(page.getByText('Auf Auswahl zoomen', { exact: true })).toBeVisible();
  const beforeSearchKey = await activeCamera(page);
  await search.press('0');
  expect(await activeCamera(page)).toEqual(beforeSearchKey);
  await page.keyboard.press('Escape');
  await card.press('?');
  const help = page.getByRole('dialog', { name: /Tastenkürzel/ });
  for (const command of ['Alles einpassen', 'Auf Auswahl zoomen', 'Ansicht um 90° nach rechts drehen',
    'Ansicht um 90° nach links drehen', 'Vollbild öffnen']) {
    await expect(help.getByText(command, { exact: true })).toBeVisible();
  }
  await page.screenshot({ path: testInfo.outputPath('graphic-shortcuts-help.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');

  await bedTarget.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Lernbeet' });
  await expect(menu.getByRole('menuitem', { name: 'Auf Auswahl zoomen', exact: true })).toHaveAttribute('aria-keyshortcuts', '1');
  await page.keyboard.press('r');
  expect(await parcelWidth()).toBe(width);
  await page.keyboard.press('Escape');
  await card.press('f');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect(toolbar.getByRole('button', { name: 'Vollbild schließen' })).toHaveAttribute('aria-keyshortcuts', 'F');
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  expect(writes).toEqual([]);
  expect(await apiRequest(page, 'GET', path)).toEqual(original);

  await openPlanningDestination(page, 'fields-beds');
  await page.keyboard.press('Alt+k');
  await search.fill('Alles einpassen');
  await expect(page.getByText('Alles einpassen', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('complementary').getByRole('link', { name: 'Anbauplanung · Kalender', exact: true }).click();
  const occupancy = page.getByRole('button', { name: 'Feldbelegung', exact: true });
  const seedlings = page.getByRole('button', { name: 'Anzucht', exact: true });
  await expect(occupancy).toBeVisible();
  await seedlings.click();
  await page.keyboard.press('f');
  await expect(occupancy).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('1');
  await expect(page.getByRole('button', { name: 'Tag', exact: true })).toBeVisible();
  expect(await page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  await page.keyboard.press('Alt+k');
  await search.fill('Alles einpassen');
  await expect(page.getByText('Alles einpassen', { exact: true })).toHaveCount(0);
});

test('keeps camera shortcuts and hides position editing with read-only access', async ({ page, request }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-read-only-positioning', { loginAsAdmin: true });
  const { location, parcel, bed, card } = await selectionFixture(page);
  const path = `/locations/${location.id}/layouts/`;
  const initial = await apiRequest(page, 'GET', path);
  await page.route('**/api/auth/me/', async route => {
    const response = await route.fetch();
    const user = await response.json();
    const memberships = user.memberships.map((membership: { project_id: number }) => ({ ...membership, project_id: -1 }));
    await route.fulfill({ response, json: { ...user, memberships } });
  });
  await page.reload();
  await expect(card).toBeVisible();
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten' })).toHaveCount(0);
  const target = card.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await target.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Lernbeet' });
  await expect(menu.getByRole('menuitem', { name: 'Auf Auswahl zoomen', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Position bearbeiten' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await target.press('Enter');
  const start = await activeCamera(page);
  await card.press('1');
  await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(start.scale);
  const width = async () => (await canvasRects(page, `field-rect-${parcel.id}`))[0].width;
  const originalWidth = await width();
  await card.press('r');
  await expect.poll(width).not.toBe(originalWidth);
  const camera = await activeCamera(page);
  await card.press('ArrowLeft');
  await expect.poll(async () => (await activeCamera(page)).x).toBeGreaterThan(camera.x);
  const startPan = await activeCamera(page);
  const point = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(point.x + 24, point.y + 16, { steps: 4 });
  await page.mouse.up({ button: 'middle' });
  await expect.poll(async () => (await activeCamera(page)).x).toBeGreaterThan(startPan.x);
  // Ctrl + arrow and a drag with the hand tool pan a read-only view too (#2345).
  const beforeKeyboard = await activeCamera(page);
  await card.press('Control+ArrowLeft');
  await expect.poll(async () => (await activeCamera(page)).x).toBeGreaterThan(beforeKeyboard.x);
  await page.getByTestId('graphical-canvas-tools').getByRole('button', { name: 'Ansicht verschieben', exact: true }).click();
  const beforeHand = await activeCamera(page);
  const overBed = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.move(overBed.x, overBed.y);
  await page.mouse.down();
  await page.mouse.move(overBed.x + 24, overBed.y + 16, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await activeCamera(page)).x).toBeGreaterThan(beforeHand.x);
  expect(await apiRequest(page, 'GET', path)).toEqual(initial);
});

test.describe('responsive canvas tools', () => {
  test.use({ hasTouch: true });

  test('collapses compact navigation and keeps camera actions reachable', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithDeterministicProject(page, request, 'responsive-canvas-tools', { demoProject: true, loginAsAdmin: true });
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await selectLocation(page, 'Hofgarten');
    const toolbar = page.getByTestId('graphical-canvas-tools');
    const trigger = toolbar.getByRole('button', { name: 'Weitere Grafikwerkzeuge' });
    const individualPlants = toolbar.getByRole('button', { name: /^(Pflanzen|Pflanzen hinzufügen)$/ });
    const rotate = 'Ansicht um 90° nach rechts drehen';
    const directRotation = toolbar.getByRole('button', { name: rotate, exact: true });
    const zoom = toolbar.getByRole('button', { name: 'Hineinzoomen', exact: true });
    const zoomOut = toolbar.getByRole('button', { name: 'Herauszoomen', exact: true });
    const pan = toolbar.getByRole('button', { name: /^Ansicht nach .+ verschieben$/ });

    for (const viewport of [
      { width: 320, height: 800 }, { width: 375, height: 800 }, { width: 768, height: 900 },
      { width: 1024, height: 900 }, { width: 800, height: 375 },
    ]) {
      await page.setViewportSize(viewport);
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(toolbar.getByRole('button')).toHaveCount(1);
      await expect(graphicDisplayButton(page)).toBeVisible();
      const position = await trigger.boundingBox();
      await page.screenshot({ path: testInfo.outputPath(`canvas-collapsed-${viewport.width}.png`), animations: 'disabled' });
      await trigger.tap();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      expect(await trigger.boundingBox()).toEqual(position);
      await expect(pan).toHaveCount(0);
      await expect(directRotation).toBeVisible();
      await expect(page.getByRole('menu')).toHaveCount(0);
      for (const button of await toolbar.getByRole('button').all()) {
        const bounds = (await button.boundingBox())!;
        expect(bounds.width).toBeGreaterThanOrEqual(44);
        expect(bounds.height).toBeGreaterThanOrEqual(44);
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
      }
      expect(await toolbar.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath(`canvas-expanded-${viewport.width}.png`), animations: 'disabled' });
      await zoom.press('Escape');
      await expect(trigger).toBeFocused();
      await expect(zoom).toHaveCount(0);
    }

    await page.setViewportSize({ width: 375, height: 800 });
    await trigger.press('Enter');
    await toolbar.getByRole('button', { name: 'Alles einpassen', exact: true }).tap();
    const initial = await activeCamera(page);
    await zoom.tap();
    await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(initial.scale);
    await zoomOut.tap();
    await expect.poll(async () => (await activeCamera(page)).scale).toBeCloseTo(initial.scale);
    const originalWidth = (await canvasRects(page, 'field-rect-'))[0].width;
    await directRotation.tap();
    await expect.poll(async () => (await canvasRects(page, 'field-rect-'))[0].width).not.toBe(originalWidth);
    await toolbar.getByRole('button', { name: 'Ansicht um 90° nach links drehen' }).tap();
    await expect.poll(async () => (await canvasRects(page, 'field-rect-'))[0].width).toBe(originalWidth);
    await graphicDisplayButton(page).tap();
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.tap();
    await trigger.tap();
    await expect(zoom).toHaveCount(0);

    await trigger.press('Enter');
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect(zoom).toBeFocused();
    await expect(directRotation).toBeVisible();
    await expect(trigger).toHaveCount(0);
    await expect(pan).toHaveCount(0);
    for (let step = 0; step < 7; step += 1) await zoom.tap();
    const beforePan = await activeCamera(page);
    await zoom.press('ArrowLeft');
    await expect.poll(async () => (await activeCamera(page)).x).toBeGreaterThan(beforePan.x);
    // On wide layouts the sidebar offers the add action instead of the canvas tools (#1727, #1993).
    await expect(individualPlants).toHaveCount(0);
    const addPlants = page.getByRole('button', { name: 'Pflanzen hinzufügen', exact: true });
    await addPlants.press('Enter');
    // The planting editor opens directly with its three tools (#2117).
    const plants = individualPlantsPanel(page);
    await expect(plants).toBeVisible();
    const crop = plants.getByRole('combobox', { name: 'Kultur (Sorte)', exact: true });
    await crop.click();
    await page.getByRole('option').first().click();
    for (const tool of ['Einzeln', 'Reihe', 'Bereich'] as const) await expect(placementTool(plants, tool)).toBeVisible();
    // The open session owns Cancel in the editor's header (#1777, #2715); the editor is not modal,
    // so the mode switch stays visible but cannot leave it (#2117).
    await expect(addPlants).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Flächen bearbeiten' })).toBeDisabled();
    await page.getByRole('button', { name: 'Abbrechen', exact: true }).tap();
    await expect(plants).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Flächen bearbeiten' })).toBeEnabled();
    await expect(directRotation).toBeVisible();
    await page.getByRole('heading', { name: 'Grafische Anbauplanung', exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('canvas-tools-wide.png'), animations: 'disabled' });

    await page.setViewportSize({ width: 1920, height: 900 });
    await expect(individualPlants).toHaveCount(0);
    await expect(addPlants).toBeVisible();
    await toolbar.getByRole('button', { name: 'Vollbild öffnen' }).tap();
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
    await expect(individualPlants).toHaveCount(0);
    await expect(trigger).toHaveCount(0);
    await expect(directRotation).toBeVisible();
    await expect(zoom).toBeVisible();
    const fullscreenSettings = page.getByRole('button', { name: 'Grafikeinstellungen', exact: true });
    await expect.poll(async () => {
      const [settingsBounds, toolsBounds] = await Promise.all([fullscreenSettings.boundingBox(), toolbar.boundingBox()]);
      return Boolean(settingsBounds && toolsBounds && (settingsBounds.y + settingsBounds.height <= toolsBounds.y || settingsBounds.x + settingsBounds.width <= toolsBounds.x));
    }).toBe(true);
    await toolbar.getByRole('button', { name: 'Vollbild schließen' }).tap();
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);

    await page.setViewportSize({ width: 800, height: 375 });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await toolbar.getByRole('button', { name: 'Vollbild öffnen', exact: true }).tap();
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
    await expect(directRotation).toBeVisible();
    expect(await toolbar.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
    await expect(individualPlants).toHaveCount(0);
    await expect(pan).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('canvas-expanded-fullscreen.png'), animations: 'disabled' });
    await trigger.press('Escape');
    const display = graphicDisplayButton(page);
    expect(await display.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
    const tasks = await openGraphicLegend(page);
    await expect(tasks).toBeVisible();
    expect(await tasks.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
    await expect(tasks.getByRole('combobox')).toHaveCount(0);
    await expect(tasks.getByRole('button')).toHaveCount(0);
    await expect(tasks.getByText('Offen ohne Termin', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tasks).toHaveCount(0);
    await expect(graphicLegendButton(page)).toBeFocused();
    await activateCanvasTool(page, 'Vollbild schließen', 'touch');
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
    const layoutBefore = (await canvasRects(page, 'field-rect-')).map(rect => [rect.id, rect.x, rect.y]);
    await toggleGraphicEdit(page, 'touch');
    const editLegend = await openGraphicLegend(page, 'touch');
    await expect(editLegend.getByText('Anbauflächen', { exact: true })).toBeVisible();
    await expect(editLegend.getByText('Offen ohne Termin')).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect((await canvasRects(page, 'field-rect-')).map(rect => [rect.id, rect.x, rect.y])).toEqual(layoutBefore);
  });
});

test.describe('location spacing in a touch-capable browser', () => {
  test.use({ hasTouch: true });

  test('edits and resets isolated location spacing with keyboard and localized touch controls', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, 'graphical-spacing-settings', { demoProject: true, loginAsAdmin: true });
    const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
    const hofgarten = locations.find(location => location.name === 'Hofgarten')!;
    const layouts = `/locations/${hofgarten.id}/layouts/`;
    const originalGeometry = await apiRequest(page, 'GET', layouts);
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await selectLocation(page, 'Hofgarten');
    await expect(page.getByTestId('graphical-geometry-warnings')).toHaveCount(0);
    const trigger = page.getByRole('button', { name: 'Grafikeinstellungen', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Grafikeinstellungen' });
    const bed = dialog.getByRole('textbox', { name: 'Zwischen Beeten (cm)' });
    const parcel = dialog.getByRole('textbox', { name: 'Zwischen Parzellen (cm)' });
    const checkbox = dialog.getByRole('checkbox', { name: 'Pflanzen und Flächen an Abständen einrasten' });
    const apply = dialog.getByRole('button', { name: 'Übernehmen' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(bed).toBeFocused();
    await expect(dialog.getByText(/die Umschalttaste gedrückt halten/)).toBeVisible();
    await expect(bed).toHaveValue('30');
    await expect(parcel).toHaveValue('75');
    await expect(checkbox).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();

    await page.keyboard.press('Enter');
    await bed.fill('44');
    await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(bed).toHaveValue('30');
    await bed.fill('-1');
    await expect(bed).toHaveAttribute('aria-invalid', 'true');
    await expect(apply).toBeEnabled();
    let invalidSpacingWrites = 0;
    const trackSpacingWrite = (req: { method(): string; url(): string }) => {
      if (req.method() === 'PATCH' && new URL(req.url()).pathname === `/api/locations/${hofgarten.id}/`) {
        invalidSpacingWrites += 1;
      }
    };
    page.on('request', trackSpacingWrite);
    await apply.click();
    await expect(bed).toBeFocused();
    await expect(bed).toHaveValue('-1');
    await expect(dialog.getByText('Gib eine Zahl größer oder gleich 0 ein.')).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(invalidSpacingWrites).toBe(0);
    page.off('request', trackSpacingWrite);
    await bed.fill('0');
    await expect(bed).toHaveAttribute('aria-invalid', 'false');
    await parcel.fill('82,5');
    await checkbox.uncheck();
    await page.route(`**/locations/${hofgarten.id}/`, route => route.fulfill({ status: 503 }), { times: 1 });
    await apply.click();
    await expect(dialog.getByRole('alert')).toHaveText([
      'Die Abstände konnten nicht gespeichert werden.\nAuf dem Server ist ein Fehler aufgetreten. Versuche es gleich noch einmal.',
    ]);
    await expect(parcel).toHaveValue('82,5');
    await apply.click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.reload();
    await trigger.click();
    await expect(bed).toHaveValue('0');
    await expect(parcel).toHaveValue('82,5');
    await expect(checkbox).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Standardwerte' }).click();
    await apply.click();
    await expect(dialog).toHaveCount(0);
    expect(await apiRequest(page, 'GET', layouts)).toEqual(originalGeometry);

    await selectLocation(page, 'Acker am Bach');
    await expect(page.getByTestId('graphical-geometry-warnings')).toHaveCount(0);
    await trigger.click();
    await expect(bed).toHaveValue('45');
    await expect(parcel).toHaveValue('100');
    await page.keyboard.press('Escape');

    // Account language is a persisted preference, so each reload renders the
    // toolbar and the popover in the selected language.
    const scaleNames = { de: 'Maßstab', en: 'Metric scale', fr: 'Échelle métrique', es: 'Escala métrica',
      it: 'Scala metrica', pt: 'Escala métrica', nl: 'Metrische schaal' };
    for (const [locale, button, layerLabel, edit, shift, details, modeLabel, locationDetails] of [
      ['de', 'Grafikeinstellungen', 'Ebenen', 'Flächen bearbeiten', /Umschalttaste/, 'Standortdetails öffnen', 'Kulturen & Aufgaben', 'Standortdetails'],
      ['en', 'Graphic settings', 'Layers', 'Edit areas', /Hold Shift/, 'Open location details', 'Crops & tasks', 'Location details'],
      ['fr', 'Paramètres du graphique', 'Couches', 'Modifier les surfaces', /Maintenez Maj/, 'Ouvrir les détails du site', 'Cultures et tâches', 'Détails du site'],
      ['es', 'Ajustes del gráfico', 'Capas', 'Editar superficies', /tecla Mayús/, 'Abrir los detalles de la ubicación', 'Cultivos y tareas', 'Detalles de la ubicación'],
      ['it', 'Impostazioni grafiche', 'Livelli', 'Modifica superfici', /premuto Maiusc/, 'Apri i dettagli del sito', 'Colture e attività', 'Dettagli del sito'],
      ['pt', 'Definições do gráfico', 'Camadas', 'Editar áreas', /tecla Shift/, 'Abrir os detalhes da exploração', 'Culturas e tarefas', 'Detalhes da exploração'],
      ['nl', 'Grafiekinstellingen', 'Lagen', 'Oppervlakten bewerken', /Houd Shift/, 'Locatiedetails openen', 'Gewassen en taken', 'Locatiedetails'],
    ] as const) {
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: locale });
      await page.setViewportSize({ width: 375, height: 800 });
      await page.reload();
      const toolbar = graphicWorkspaceToolbar(page);
      const spacingButton = toolbar.getByRole('button', { name: button, exact: true });
      const editButton = toolbar.getByRole('button', { name: edit, exact: true });
      const layers = graphicDisplayButton(page);
      const date = toolbar.getByTestId('graphical-crop-date');
      await expect(editButton).toHaveAttribute('aria-pressed', 'false');
      await expect(layers).toHaveAccessibleName(`${layerLabel} · ${modeLabel}`);
      await expect(page.getByTestId('graphical-scale-indicator').getByRole('img'))
        .toHaveAccessibleName(new RegExp(`^${scaleNames[locale]} · `));
      await expect(spacingButton).toBeVisible();
      await expect.poll(async () => {
        const [dateBox, editBox, settingsBox] = await Promise.all([date, editButton, spacingButton].map(control => control.boundingBox()));
        return dateBox && editBox && settingsBox && [dateBox, editBox, settingsBox].every(box =>
          box.width >= 44 && box.height >= 44 && Math.abs(box.y - dateBox.y) <= 1)
          && dateBox.x >= editBox.x + editBox.width - 1
          && settingsBox.x + settingsBox.width <= 375;
      }).toBe(true);
      await layers.tap();
      await expect(page.getByRole('menuitemradio')).toHaveCount(3);
      await expect(page.getByRole('menuitemradio', { name: modeLabel, exact: true, checked: true })).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(layers).toBeFocused();
      await spacingButton.tap();
      const translated = page.getByRole('dialog', { name: button, exact: true });
      await expect(translated).toBeVisible();
      await expect(translated.getByRole('textbox').first()).toBeFocused();
      await expect(translated.getByText(shift)).toHaveCount(0);
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      const bounds = (await translated.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
      await page.screenshot({ path: testInfo.outputPath(`location-spacing-${locale}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(spacingButton).toBeFocused();
      const locationTarget = page.locator('[data-graphical-object-target^="location:"]');
      if (locale === 'de') {
        await spacingButton.press('Enter');
        await expect(translated.getByText(shift)).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(spacingButton).toBeFocused();
        await locationTarget.focus();
        await expect(locationTarget).toBeFocused();
        const locationKey = await locationTarget.getAttribute('data-graphical-object-target');
        await page.keyboard.press('Alt+k');
        await expect(page.getByRole('textbox', { name: 'Globale Suche' })).toBeFocused();
        const focusReturn = await page.evaluateHandle(objectKey => {
          let returned = false;
          let recaptured = false;
          const trackFocus = (event: FocusEvent) => {
            if (!(event.target instanceof Element)) return;
            if (event.target.getAttribute('data-graphical-object-target') === objectKey) returned = true;
            else if (returned && event.target.closest('[role="dialog"]')) recaptured = true;
          };
          document.addEventListener('focusin', trackFocus);
          return () => {
            document.removeEventListener('focusin', trackFocus);
            return { returned, recaptured };
          };
        }, locationKey);
        await page.keyboard.press('Escape');
        await expect(locationTarget).toBeFocused();
        expect(await focusReturn.evaluate(stopTracking => stopTracking())).toEqual({ returned: true, recaptured: false });
      } else {
        await locationTarget.focus();
      }
      await page.keyboard.press('Enter');
      const objectPreview = page.getByTestId('graphical-object-preview');
      await expect(objectPreview).toHaveAccessibleName('Acker am Bach');
      await expect(objectPreview).toBeFocused();
      await expect(objectPreview.getByRole('button', { name: details })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(objectPreview).toHaveCount(0);
      await expect(locationTarget).toBeFocused();
      await locationTarget.press('Shift+F10');
      await expect(page.getByRole('menuitem', { name: locationDetails })).toBeVisible();
      await page.keyboard.press('Escape');
    }
  });
});

test('snaps real bed and parcel edges and permits closer placement with Shift or snapping off', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 950 });
  await loginWithDeterministicProject(page, request, 'graphical-spacing-drag', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  const locationPath = `/locations/${location.id}/`;
  const layouts = `${locationPath}layouts/`;
  await apiRequest(page, 'PATCH', locationPath, { width_m: 30, length_m: 24 });
  const fields = [];
  for (const name of ['Feste Parzelle', 'Bewegliche Parzelle']) {
    fields.push(await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name, location: location.id, width_m: 8, length_m: 10,
    }));
  }
  const beds = [];
  for (const name of ['Festes Beet', 'Bewegliches Beet']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: fields[0].id, width_m: 1.2, length_m: 4,
    }));
  }
  await apiRequest(page, 'PUT', layouts, {
    location_boundary: { x: 20, y: 20 },
    field_layouts: fields.map((field, index) => ({ field: field.id, x: index === 0 ? 40 : 270, y: 40 })),
    bed_layouts: beds.map((bed, index) => ({ bed: bed.id, x: index === 0 ? 12 : 70, y: 40 })),
  });

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await activateCanvasTool(page, 'Ansicht um 90° nach links drehen');
  await page.getByRole('button', { name: 'Flächen bearbeiten', exact: true }).click();
  const findRect = async (id: string) => (await canvasRects(page, id)).find(rect => rect.id === id)!;
  const fieldId = `field-rect-${fields[1].id}`;
  const bedId = `bed-rect-${beds[1].id}`;
  const surfaceId = `field-usable-area-${fields[0].id}`;
  await expect.poll(async () => (await findRect(surfaceId))?.width ?? 0).toBeGreaterThan(0);
  const bedSurface = await findRect(surfaceId);
  const bedScale = bedSurface.width / 8;
  expect(bedSurface.height / 10).toBeCloseTo(bedScale);
  await expect.poll(async () => (await findRect(bedId))?.width).toBeCloseTo(1.2 * bedScale);
  const startDrag = async (id: string, targetX: number, grab: number | 'edge') => {
    const rect = await findRect(id);
    const { scale } = await activeCamera(page);
    // An unselected parcel moves from its edge, clear of the resize handles of a selected one; its
    // free interior draws the selection box (#2353).
    const x = rect.container.x + rect.bounds.x + rect.bounds.width / (grab === 'edge' ? 4 : 2);
    const y = rect.container.y + rect.bounds.y + (grab === 'edge' ? 5 : rect.bounds.height * grab);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (targetX - rect.x) * scale, y, { steps: 10 });
  };
  const finishDrag = async () => {
    const saved = page.waitForResponse(response => response.url().endsWith(layouts) && response.request().method() === 'PATCH');
    await page.mouse.up();
    expect((await saved).ok()).toBe(true);
    await waitForGraphicWriteIdle(page);
  };
  const guideLabels = () => page.evaluate(() => {
    const { stages } = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva;
    const stage = stages.find(item => item.container()?.isConnected)!;
    return stage.find('Text').filter(node => node.getAttr('data-testid') === 'graphical-snap-gap')
      .map(node => node.getAttr('text'));
  });

  const bedAnchor = await findRect(`bed-rect-${beds[0].id}`);
  const bedTarget = bedAnchor.x + bedAnchor.width + bedScale * 0.3;
  await startDrag(bedId, bedTarget + 4, 0.5);
  await expect.poll(async () => (await findRect(bedId)).x).toBeCloseTo(bedTarget);
  await expect.poll(guideLabels).toContain('30 cm');
  await finishDrag();

  const fieldTarget = 40 + 8 * 18 + 0.75 * 18;
  await startDrag(fieldId, fieldTarget + 5, 'edge');
  await expect.poll(async () => (await findRect(fieldId)).x).toBeCloseTo(fieldTarget);
  await expect.poll(guideLabels).toContain('75 cm');
  await page.screenshot({ path: testInfo.outputPath('location-spacing-gap.png'), animations: 'disabled' });
  await page.keyboard.down('Shift');
  await expect.poll(guideLabels).toEqual([]);
  await expect.poll(async () => (await findRect(fieldId)).x).toBeGreaterThan(fieldTarget + 2);
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await findRect(fieldId)).x).toBeCloseTo(fieldTarget);
  await finishDrag();

  await startDrag(fieldId, fieldTarget + 8, 'edge');
  await page.keyboard.down('Shift');
  await expect.poll(async () => (await findRect(fieldId)).x).toBeGreaterThan(fieldTarget + 5);
  await finishDrag();
  await page.keyboard.up('Shift');
  const storedAfterShift = await apiRequest<{ field_layouts: { field: number; x: number }[] }>(page, 'GET', layouts);
  expect(storedAfterShift.field_layouts.find(layout => layout.field === fields[1].id)!.x).toBeGreaterThan(fieldTarget + 5);

  await page.getByRole('button', { name: 'Grafikeinstellungen', exact: true }).click();
  const spacing = page.getByRole('dialog', { name: 'Grafikeinstellungen' });
  await spacing.getByRole('checkbox', { name: 'Pflanzen und Flächen an Abständen einrasten' }).uncheck();
  await spacing.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.locator('[role="dialog"][aria-modal="true"]')).toHaveCount(0);
  await startDrag(fieldId, 188, 'edge');
  await expect.poll(async () => (await findRect(fieldId)).x).toBeLessThan(fieldTarget - 5);
  await expect.poll(guideLabels).toEqual([]);
  await finishDrag();
  const { field_layouts: saved } = await apiRequest<{ field_layouts: { field: number; x: number }[] }>(page, 'GET', layouts);
  const moved = saved.find(layout => layout.field === fields[1].id)!;
  expect(moved.x).toBeGreaterThan(184);
  expect(moved.x).toBeLessThan(fieldTarget - 5);
});

test('retains selected location, camera and rotation through representation changes and fullscreen', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphical-workspace-camera', { demoProject: true, loginAsAdmin: true });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'Hofgarten');
  await expect(page.locator('.konvajs-content')).toHaveCount(1);
  await expect(page.locator('.MuiAccordion-root')).toHaveCount(0);
  const layers = graphicDisplayButton(page);
  const canvas = page.locator('.konvajs-content');
  const layersInset = async () => {
    const [controlBox, canvasBox] = await Promise.all([layers.boundingBox(), canvas.boundingBox()]);
    if (!controlBox || !canvasBox) return null;
    return {
      top: controlBox.y - canvasBox.y,
      right: canvasBox.x + canvasBox.width - controlBox.x - controlBox.width,
    };
  };
  await page.evaluate(() => document.fonts.ready);
  let lastInset: { top: number; right: number } | null = null;
  let initialInset: { top: number; right: number } | null = null;
  await expect.poll(async () => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const current = await layersInset();
    if (!current) {
      lastInset = null;
      return false;
    }
    const stable = lastInset !== null && lastInset.top === current.top && lastInset.right === current.right;
    lastInset = current;
    if (stable) initialInset = current;
    return stable;
  }).toBe(true);
  expect(initialInset).not.toBeNull();
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  for (let count = 0; count < 5; count++) await activateCanvasTool(page, 'Hineinzoomen');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(layersInset).toEqual(initialInset);
  let lastCameraJson = '';
  await expect.poll(async () => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const current = JSON.stringify(await activeCamera(page));
    const stable = current !== '' && current === lastCameraJson;
    lastCameraJson = current;
    return stable;
  }).toBe(true);
  const zoomedCamera = await activeCamera(page);
  const locationPicker = page.getByRole('combobox', { name: 'Standort', exact: true });
  const listbox = page.getByRole('listbox');
  await expect.poll(async () => {
    if (await listbox.isVisible().catch(() => false)) return true;
    await locationPicker.focus();
    await expect(locationPicker).toBeFocused();
    await page.keyboard.press('ArrowDown');
    return listbox.isVisible().catch(() => false);
  }).toBe(true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await expect(listbox).toBeHidden();
  await expect.poll(() => activeCamera(page)).toEqual(zoomedCamera);
  await page.getByRole('button', { name: 'Flächen bearbeiten', exact: true }).click();
  await expect.poll(() => activeCamera(page)).toEqual(zoomedCamera);
  await page.getByRole('button', { name: 'Anbauplanung', exact: true }).click();
  await selectLocation(page, 'Acker am Bach');
  await expect.poll(() => activeCamera(page)).not.toEqual(zoomedCamera);
  await selectLocation(page, 'Hofgarten');
  // Explicit site changes fit the destination. Leaving the workspace retains its camera.
  await expect.poll(() => activeCamera(page)).not.toEqual(zoomedCamera);
  const preZoomCamera = await activeCamera(page);
  await activateCanvasTool(page, 'Hineinzoomen');
  await expect.poll(() => activeCamera(page)).not.toEqual(preZoomCamera);
  const camera = await activeCamera(page);
  await expect.poll(async () => (await canvasRects(page, 'field-rect-')).length).toBeGreaterThan(0);
  const field = (await canvasRects(page, 'field-rect-'))[0];
  await openPlanningDestination(page, 'fields-beds');
  await expect(page.getByRole('combobox', { name: 'Standort', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten', exact: true })).toHaveCount(0);
  let releaseLayouts: () => void = () => {};
  const resumeLayouts = new Promise<void>(resolve => { releaseLayouts = resolve; });
  let finishLayoutRequest: () => void = () => {};
  const layoutRequestFinished = new Promise<void>(resolve => { finishLayoutRequest = resolve; });
  let layoutIntercepted = false;
  const layoutUrl = /\/locations\/\d+\/layouts\/$/;
  await page.route(layoutUrl, async route => {
    layoutIntercepted = true;
    await resumeLayouts;
    await route.continue();
    finishLayoutRequest();
  });
  await openPlanningDestination(page, 'graphic-planning');
  await expect(page.getByRole('combobox', { name: 'Standort', exact: true })).toHaveText('Hofgarten');
  await expect.poll(() => layoutIntercepted).toBe(true);
  await expect(page.locator('main').getByRole('progressbar')).toBeVisible();
  await expect(page.locator('.konvajs-content')).toHaveCount(0);
  releaseLayouts();
  await layoutRequestFinished;
  await page.unroute(layoutUrl);
  await expect(page.locator('.konvajs-content')).toHaveCount(1);
  await expect.poll(() => activeCamera(page)).toEqual(camera);
  await expect.poll(async () => (await canvasRects(page, 'field-rect-'))[0]?.width).toBeCloseTo(field.width, 1);
  await page.screenshot({ path: testInfo.outputPath('workspace-restored-camera.png'), animations: 'disabled' });
  await activateCanvasTool(page, 'Vollbild öffnen');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  await expect.poll(() => activeCamera(page)).toEqual(camera);
  await page.screenshot({ path: testInfo.outputPath('workspace-fullscreen.png'), animations: 'disabled' });
  await activateCanvasTool(page, 'Vollbild schließen');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await expect.poll(() => activeCamera(page)).toEqual(camera);
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Standort', exact: true })).toHaveText('Hofgarten');
  let failLayoutRead = true;
  await page.route(layoutUrl, route => failLayoutRead
    ? route.fulfill({ status: 503, json: { detail: 'Temporary test failure' } }) : route.continue());
  await page.reload();
  await expect(page.locator('main').getByRole('alert')).toHaveText(/Die Grafik konnte nicht geladen werden/);
  await expect(page.locator('.konvajs-content')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('workspace-layout-load-error.png'), animations: 'disabled' });
  failLayoutRead = false;
  await page.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
  await expect(page.locator('.konvajs-content')).toHaveCount(1);
  await expect(page.getByRole('combobox', { name: 'Standort', exact: true })).toHaveText('Hofgarten');
  await page.unroute(layoutUrl);
});

test('keeps the shared header in one row and Graphic controls above the canvas', async ({ page, request }, testInfo) => {
  test.slow(); // Visit both routes at every viewport.
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphical-workspace-responsive', { demoProject: true, loginAsAdmin: true });
  const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  const hofgarten = locations.find(location => location.name === 'Hofgarten')!;
  const longLocationName = 'Hofgarten mit besonders langem Namen für die schmale Grafik-Werkzeugleiste';
  await apiRequest(page, 'PATCH', `/locations/${hofgarten.id}/`, { name: longLocationName });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, longLocationName);
  const contextHint = page.getByRole('note').filter({ hasText: /Kontextmenü öffnen|öffnet das Kontextmenü/ });
  await dismissOptionalPlanningHint(page.locator('body'));
  await expect(contextHint).toBeVisible();
  for (const viewport of [
    { width: 2240, height: 1080 }, { width: 1920, height: 1080 }, { width: 1440, height: 900 },
    { width: 1200, height: 900 },
    { width: 1199, height: 900 }, { width: 1024, height: 768 }, { width: 768, height: 1024 },
    { width: 320, height: 800 }, { width: 375, height: 800 }, { width: 800, height: 375 },
    { width: 1024, height: 500 }, { width: 599, height: 800 }, { width: 600, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    const toolbar = graphicWorkspaceToolbar(page);
    const banner = page.getByRole('banner');
    const addLocation = banner.getByRole('button', { name: /^Standort hinzufügen/ });
    const modes = toolbar.getByTestId('graphical-mode-selector');
    const edit = modes.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
    const planning = modes.getByRole('button', { name: 'Anbauplanung', exact: true });
    const settings = toolbar.getByRole('button', { name: 'Grafikeinstellungen', exact: true });
    const date = toolbar.getByTestId('graphical-crop-date');
    // Add plants moved from the toolbar into the sidebar or bottom sheet (#1993).
    const plants = page.getByTestId('graphical-sidebar').getByRole('button', { name: 'Pflanzen hinzufügen', exact: true });
    const location = toolbar.getByRole('combobox', { name: /^Standort(?: · .+)?$/ });
    const display = graphicDisplayButton(page);
    const canvas = page.locator('.konvajs-content');
    const topbarPositions = () => Promise.all([
      banner,
      banner.getByRole('button', { name: 'Aktive Saison wechseln', exact: true }),
      ...(viewport.width >= 600 ? [banner.getByRole('button', { name: 'Aktives Projekt wechseln', exact: true })] : []),
      banner.getByRole('button', { name: /^(Benachrichtigungen|Mehr)$/ }).first(),
    ].map(control => control.boundingBox()));

    await expect(toolbar).toBeVisible();
    await expect(addLocation).toHaveCount(0);
    await expect(banner.getByTestId('graphical-workspace-controls')).toHaveCount(0);
    await expect(banner.getByTestId('topbar-workspace-row')).toHaveCount(0);
    await expect(page.getByRole('main').getByTestId('graphical-workspace-controls')).toBeVisible();
    await expect(location).toHaveText(longLocationName);
    await expect(edit).toBeVisible();
    await expect(display).toHaveText('');
    await expect.poll(async () => {
      const [layers, tools, drawing] = await Promise.all([display.boundingBox(),
        page.getByTestId('graphical-canvas-tools').boundingBox(), canvas.boundingBox()]);
      return Boolean(layers && tools && drawing && layers.width >= 44 && layers.height >= 44
        && layers.y >= drawing.y - 1 && layers.y + layers.height <= tools.y
        && layers.x + layers.width <= drawing.x + drawing.width + 1);
    }).toBe(true);
    await expect.poll(async () => {
      const [row, drawing, ...controls] = await Promise.all([
        toolbar, canvas, modes, location, date, settings,
      ].map(control => control.boundingBox()));
      return Boolean(row && drawing && row.y + row.height <= drawing.y + 1
        && controls.every((control, index) => {
          const previous = controls[index - 1];
          return control && control.width >= 44 && control.height >= 44
            && control.x >= row.x && control.x + control.width <= row.x + row.width + 1
            && Math.abs(control.y - row.y) <= 1
            && (!previous || previous.x + previous.width <= control.x + 1);
        }) && Math.abs(controls.at(-1)!.x + controls.at(-1)!.width - row.x - row.width) <= 1);
    }, { message: `Graphic controls fit in order at ${viewport.width}px` }).toBe(true);

    // The mode texts show whenever the toolbar has room; narrow toolbars keep the icons.
    const label = edit.locator('[data-mode-label]');
    if (viewport.width >= 768) await expect(label).toBeVisible();
    if (viewport.width < 600) await expect(label).toBeHidden();

    await expect.poll(async () => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1
      && document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await expect.poll(async () => (await canvasRects(page, 'field-rect-'))[0]?.stage.height ?? 0).toBeGreaterThan(96);
    const topbar = await topbarPositions();
    const fitsHeader = (boxes: typeof topbar) => boxes.every(box => box && box.x >= 0
      && box.x + box.width <= viewport.width + 1 && box.y >= 0 && box.y + box.height <= topbar[0]!.height + 1)
      && boxes.slice(1).every((box, index, controls) => {
        const next = controls[index + 1];
        return box && (!next || box.x + box.width <= next.x + 2);
      });
    expect(fitsHeader(topbar)).toBe(true);

    if ([1440, 768, 375, 320, 800].includes(viewport.width)) {
      const survivors = [edit, settings, location, canvas];
      const before = await Promise.all(survivors.map(control => control.boundingBox()));
      if (viewport.width === 1440) {
        // A visible text label needs no tooltip (#1993).
        await edit.hover();
        await expect(page.getByRole('tooltip')).toHaveCount(0);
      }
      await edit.press('Enter');
      await expect(edit).toHaveAttribute('aria-pressed', 'true');
      await expect(planning).toHaveAttribute('aria-pressed', 'false');
      await expect(addLocation).toBeVisible();
      await expect(plants).toHaveCount(0);
      await expect(date).toHaveCount(0);
      await expect.poll(() => Promise.all(survivors.map(control => control.boundingBox()))).toEqual(before);
      await expect.poll(topbarPositions).toEqual(topbar);
      await expect(display).toBeVisible();
      if (viewport.width === 375) {
        await settings.press('Enter');
        await expect(page.getByRole('dialog', { name: 'Grafikeinstellungen' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(settings).toBeFocused();
      }
      await page.screenshot({ path: testInfo.outputPath(`workspace-edit-${viewport.width}.png`), animations: 'disabled' });
      await planning.press('Enter');
      await expect(edit).toHaveAttribute('aria-pressed', 'false');
      await expect(addLocation).toHaveCount(0);
      await expect(plants).toBeVisible();

    }

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(1, viewport.height - 1);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`workspace-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
    await openPlanningDestination(page, 'fields-beds');
    await expect(toolbar).toHaveCount(0);
    await expect(display).toHaveCount(0);
    // The table has a different title and different page actions. Both routes
    // must keep every control in a single row of the same height.
    await expect.poll(async () => {
      const boxes = await topbarPositions();
      return boxes[0]?.height === topbar[0]!.height && fitsHeader(boxes);
    }).toBe(true);
    if ([1440, 320].includes(viewport.width)) {
      await addLocation.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Weiteren Standort hinzufügen', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    if (viewport.width === 1024) await page.screenshot({ path: testInfo.outputPath(`list-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
    await openPlanningDestination(page, 'graphic-planning');
    await expect(canvas).toHaveCount(1);
    await expect.poll(topbarPositions).toEqual(topbar);
    if ([1440, 320].includes(viewport.width)) {
      await expect(addLocation).toHaveCount(0);
      await edit.press('Enter');
      await addLocation.press('Enter');
      await expect(page.getByRole('dialog', { name: 'Weiteren Standort hinzufügen', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await planning.press('Enter');
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await contextHint.getByRole('button', { name: 'Schließen' }).click();
  await expect(contextHint).toHaveCount(0);
  for (const width of [320, 1200, 768, 1440, 375]) {
    await page.setViewportSize({ width, height: 800 });
  }
  const finalToolbar = graphicWorkspaceToolbar(page);
  const survivingControls = [
    finalToolbar.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }),
    finalToolbar.getByRole('button', { name: 'Flächen bearbeiten', exact: true }),
    finalToolbar.getByRole('button', { name: 'Grafikeinstellungen', exact: true }),
  ];
  const controlBounds = () => Promise.all(survivingControls.map(control => control.boundingBox()));
  const initialBounds = await controlBounds();
  await selectGraphicDisplay(page, 'Aufgaben');
  await expect(page.getByRole('button', { name: /^Stichtag für Kulturen · / })).toHaveCount(0);
  await expect.poll(controlBounds).toEqual(initialBounds);
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect(page.getByRole('button', { name: /^Stichtag für Kulturen · / })).toBeVisible();
  await expect(contextHint).toHaveCount(0);
  await expect.poll(async () => {
    const canvas = (await canvasRects(page, 'field-rect-'))[0];
    return Boolean(canvas && canvas.stage.width <= 375 && canvas.container.y + canvas.stage.height <= 801);
  }).toBe(true);
});

test.describe('Graphic location selection on a phone', () => {
  test.use({ hasTouch: true });

  test('shows an ordinary location name at 375px and opens full names at 320px', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.clock.setFixedTime(new Date(2026, 8, 24, 12));
    await loginWithDeterministicProject(page, request, 'graphic-phone-location-name', {
      loginAsAdmin: true, demoProject: true, demoYear: 2026,
    });
    const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
    const otherLocation = locations.find(({ name }) => name === 'Hofgarten')!;
    const longName = 'Acker am Bach hinter der alten Brücke und der Streuobstwiese';
    await apiRequest(page, 'PATCH', `/locations/${otherLocation.id}/`, { name: longName });
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');

    const toolbar = graphicWorkspaceToolbar(page);
    const selector = toolbar.getByRole('combobox', { name: /^Standort · / });
    const selectedName = selector.getByTestId('graphical-location-name');
    const edit = toolbar.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
    await selector.tap();
    await page.getByRole('option', { name: 'Acker am Bach', exact: true }).tap();
    await expect(selector).toHaveAccessibleName('Standort · Acker am Bach');
    await expect(selectedName).toHaveText('Acker am Bach');
    await expect.poll(() => selectedName.evaluate(element => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);
    const originalEdit = await edit.boundingBox();
    await selector.tap();
    await page.getByRole('option', { name: longName, exact: true }).tap();
    await expect(selector).toHaveAccessibleName(`Standort · ${longName}`);
    await expect.poll(() => edit.boundingBox()).toEqual(originalEdit);

    await page.setViewportSize({ width: 320, height: 800 });
    await expect(selector).toHaveAccessibleName(`Standort · ${longName}`);
    await selector.tap();
    const selectedOption = page.getByRole('option', { name: longName, exact: true, selected: true });
    await expect(selectedOption).toBeInViewport();
    await expect.poll(() => selectedOption.evaluate(element => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);
    await page.getByRole('option', { name: 'Acker am Bach', exact: true }).tap();
    await expect(selector).toHaveAccessibleName('Standort · Acker am Bach');
    await expect.poll(() => toolbar.evaluate(element => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);

    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.reload();
    const today = toolbar.getByTestId('graphical-crop-date').getByText('Aujourd’hui', { exact: true });
    await expect(today).toBeVisible();
    await expect.poll(() => today.evaluate(element => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);
    expect((await toolbar.boundingBox())?.height).toBe(44);

    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'es' });
    await page.reload();
    const date = toolbar.getByTestId('graphical-crop-date');
    await date.tap();
    const picker = page.getByRole('dialog', { name: 'Fecha de referencia de los cultivos' });
    await picker.getByRole('button', { name: 'Intervalo de fechas', exact: true }).tap();
    await picker.getByLabel('Desde', { exact: true }).fill('2026-09-01');
    await picker.getByLabel('Hasta', { exact: true }).fill('2026-10-31');
    await page.keyboard.press('Escape');
    await expect(date).toHaveAccessibleName(/Intervalo de fechas · Del 0?1\/0?9\/2026 al 31\/10\/2026/);
    await expect(date.getByText(/^Del .* al /)).toBeHidden();
    expect((await toolbar.boundingBox())?.height).toBe(44);
  });
});

test('keeps crop dates directly reachable and shows the selected year on a compact workspace', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.clock.setFixedTime(new Date(2026, 10, 14, 12));
  await loginWithDeterministicProject(page, request, 'graphical-cross-year-date', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-09-01', end_date: '2027-03-31' });
  await selectionFixture(page);
  const date = page.getByTestId('graphical-crop-date');
  const dateDialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
  for (const [iso, shortened, fullYear] of [
    ['2026-11-15', '15.11.26', /15\.11\.2026/],
    ['2027-01-01', '01.01.27', /0?1\.0?1\.2027/],
  ] as const) {
    await date.click();
    await dateDialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
    await dateDialog.locator('input[type="date"]').fill(iso);
    await page.keyboard.press('Escape');
    await expect(date).toHaveAccessibleName(fullYear);
    const compactDate = date.getByText(shortened, { exact: true });
    await expect(compactDate).toBeVisible();
    await expect.poll(() => compactDate.evaluate(element => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);
  }
  const workspace = graphicWorkspaceToolbar(page);
  const controls = [workspace.getByRole('combobox'), date,
    workspace.getByRole('button', { name: 'Flächen bearbeiten', exact: true }),
    workspace.getByRole('button', { name: 'Grafikeinstellungen', exact: true })];
  await expect.poll(async () => {
    const targets = await Promise.all(controls.map(control => control.boundingBox()));
    return targets.filter(box => !box || box.height < 44 || box.width < 44
      || box.x + box.width > 375 || Math.abs(box.y - targets[0]!.y) > 1);
  }).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('graphical-cross-year-375.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(date).toHaveAccessibleName(/0?1\.0?1\.2027/);
  await expect(date.getByText('01.01.27', { exact: true })).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(date).toHaveText(/0?1\.0?1\.2027/);
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten', exact: true })).toBeVisible();
  await date.click();
  await dateDialog.getByRole('button', { name: 'Ganze Saison' }).click();
  await expect(date).toHaveAccessibleName('Stichtag für Kulturen · Ganze Saison');
});

test.describe('crop time on a touch-capable phone', () => {
  test.use({ hasTouch: true });

  test('synchronizes the season slider and calendar through a leap day and in fullscreen', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.clock.setFixedTime(new Date(2024, 1, 28, 12));
    await loginWithDeterministicProject(page, request, 'graphical-leap-timeline', { loginAsAdmin: true });
    await apiRequest(page, 'POST', '/seasons/', {
      start_date: '2023-12-31', end_date: '2024-03-31', custom_label: 'Schaltjahrsaison',
    });
    await apiRequest(page, 'POST', '/seasons/', {
      start_date: '2024-04-01', end_date: '2024-12-31', custom_label: 'Folgesaison',
    });
    await selectionFixture(page);
    const switcher = page.getByRole('button', { name: 'Aktive Saison wechseln' });
    const switchSeason = async (label: string) => {
      await switcher.tap();
      await page.getByRole('menuitem').filter({ hasText: label }).tap();
      await expect(switcher).toContainText(label);
    };
    await switchSeason('Schaltjahrsaison');

    const trigger = page.getByTestId('graphical-crop-date');
    const dialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
    const picker = dialog.getByLabel('Stichtag', { exact: true });
    const slider = dialog.getByRole('slider', { name: 'Saisonzeitachse' });
    await trigger.tap();
    await expect(dialog.getByRole('button', { name: 'Heute' })).toHaveAttribute('aria-pressed', 'true');
    await dialog.getByRole('button', { name: 'Stichtag', exact: true }).tap();
    await expect(picker).toHaveValue('2024-02-28');
    await expect(slider).toHaveAttribute('aria-valuemax', '91');
    await slider.press('ArrowRight');
    await expect(picker).toHaveValue('2024-02-29');
    await expect(slider).toHaveAttribute('aria-valuetext', /29\.0?2\.2024/);
    await dialog.getByRole('button', { name: 'Nächster Tag' }).tap();
    await expect(picker).toHaveValue('2024-03-01');
    await slider.press('Home');
    await expect(picker).toHaveValue('2023-12-31');
    await expect(dialog.getByRole('button', { name: 'Vorheriger Tag' })).toBeDisabled();
    await slider.press('End');
    await expect(picker).toHaveValue('2024-03-31');
    await expect(dialog.getByRole('button', { name: 'Nächster Tag' })).toBeDisabled();
    await picker.fill('2024-01-01');
    await expect(slider).toHaveAttribute('aria-valuenow', '1');

    const track = (await dialog.locator('.MuiSlider-root').boundingBox())!;
    const camera = await activeCamera(page);
    const touch = await page.context().newCDPSession(page);
    const point = (fraction: number) => ({ x: Math.round(track.x + track.width * fraction), y: Math.round(track.y + track.height / 2) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(0.05)] });
    for (const fraction of [0.15, 0.3, 0.5]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(fraction)] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(picker).toHaveValue(/2024-02-1[345]/);
    expect(await activeCamera(page)).toEqual(camera);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();

    for (const viewport of [
      { width: 320, height: 800 }, { width: 375, height: 800 }, { width: 768, height: 1024 },
      { width: 1024, height: 900 }, { width: 1440, height: 900 }, { width: 800, height: 375 },
    ]) {
      await page.setViewportSize(viewport);
      await trigger.tap();
      await expect(slider).toBeVisible();
      const box = (await dialog.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      await page.screenshot({ path: testInfo.outputPath(`crop-timeline-${viewport.width}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({ width: 320, height: 800 });
    await activateCanvasTool(page, 'Vollbild öffnen', 'touch');
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
    await expect.poll(async () => {
      const settings = page.getByRole('button', { name: 'Grafikeinstellungen', exact: true });
      const [date, gear, layers, canvas] = await Promise.all([trigger.boundingBox(), settings.boundingBox(),
        graphicDisplayButton(page).boundingBox(), page.locator('.konvajs-content').boundingBox()]);
      return Boolean(date && gear && layers && canvas && Math.abs(date.y - gear.y) <= 1
        && date.x + date.width <= gear.x + 1 && gear.y + gear.height <= canvas.y + 1
        && layers.y >= canvas.y - 1 && layers.x + layers.width <= canvas.x + canvas.width + 1);
    }).toBe(true);
    const settings = page.getByRole('button', { name: 'Grafikeinstellungen', exact: true });
    await settings.tap();
    const settingsDialog = page.getByRole('dialog', { name: 'Grafikeinstellungen', exact: true });
    await expect(settingsDialog.getByRole('heading', { name: 'Wegeabstände', exact: true })).toBeVisible();
    expect(await settingsDialog.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(settings).toBeFocused();
    await trigger.tap();
    await expect(slider).toBeVisible();
    expect(await dialog.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
    await dialog.getByRole('button', { name: 'Zeitraum' }).tap();
    await expect(dialog.getByLabel('Von', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('Bis', { exact: true })).toBeVisible();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await dialog.getByLabel('Von', { exact: true }).fill('2023-12-31');
    await dialog.getByLabel('Bis', { exact: true }).fill('2024-03-01');
    await page.screenshot({ path: testInfo.outputPath('crop-timeline-fullscreen-320.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await activateCanvasTool(page, 'Vollbild schließen', 'touch');
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);

    await switchSeason('Folgesaison');
    await trigger.tap();
    // A range from another season does not apply: a season without today opens whole (#3329).
    await expect(dialog.getByRole('button', { name: 'Heute' })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Ganze Saison' })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAccessibleName('Stichtag für Kulturen · Ganze Saison');
    await switchSeason('Schaltjahrsaison');
    await expect(trigger).toHaveAccessibleName(/Zeitraum · .*31\.12\.2023.*0?1\.0?3\.2024/);
  });
});

test('keeps an individual plant task target and its open-task state across crop periods', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'graphical-individual-period', { loginAsAdmin: true });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const { bed } = await selectionFixture(page);
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Zeitraumkultur', growth_duration_days: 14, harvest_duration_days: 5,
  });
  const plan = await apiRequest<{ id: number; individual_positions: { id: string }[] }>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, planting_date: '2026-02-01',
    placement_mode: 'individual_bed', cultivation_type: 'direct_sowing', individual_positions: [{ x_m: 1, y_m: 1 }],
  });
  const { results: generated } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', `/tasks/?planting_plan=${plan.id}`);
  for (const task of generated) await apiRequest(page, 'PATCH', `/tasks/${task.id}/`, { status: 'completed' });
  for (const [title, due_date, status] of [
    ['Zeitraumstamm prüfen', '2026-05-14', 'pending'],
    ['Junge Triebe prüfen', '2026-05-19', 'pending'],
    ['Beet beobachten', '2026-06-15', 'pending'],
    ['Notizen ergänzen', null, 'pending'],
    ['Erledigte Stammaufgabe', '2026-05-01', 'completed'],
  ]) {
    await apiRequest(page, 'POST', '/tasks/', { title, due_date, status, season: season.id, planting_plan: plan.id });
  }
  await page.reload();
  await expectGraphicDisplayMode(page, 'Kulturen & Aufgaben');
  const [stem] = plan.individual_positions;
  const marker = page.locator(`[data-graphical-object-target="plant:${stem.id}"]`);
  await expect(marker).toHaveAccessibleDescription(/Überfällig.*4 offene Aufgaben/);
  await marker.press('Enter');
  const preview = page.getByTestId('graphical-object-preview');
  await expect(preview).toContainText('Außerhalb des gewählten Kulturzeitraums');
  await expect(preview).toContainText('Zeitraumstamm prüfen');
  await expect(preview).not.toContainText('Erledigte Stammaufgabe');

  const trigger = page.getByTestId('graphical-crop-date');
  const dialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
  await trigger.click();
  await dialog.getByRole('button', { name: 'Zeitraum' }).click();
  await dialog.getByLabel('Von', { exact: true }).fill('2026-02-01');
  await dialog.getByLabel('Bis', { exact: true }).fill('2026-02-15');
  await page.keyboard.press('Escape');
  await expect(preview).toContainText(/0?1\.0?2\.2026.*20\.0?2\.2026/);
  await expect(marker).toHaveAccessibleDescription(/Überfällig.*4 offene Aufgaben/);
  await expect(preview).not.toContainText('Geplantes Wachstum');

  await trigger.click();
  await dialog.getByRole('button', { name: 'Heute' }).click();
  await expect(preview).toContainText('Außerhalb des gewählten Kulturzeitraums');
  await expect(marker).toHaveAccessibleDescription(/Überfällig.*4 offene Aufgaben/);
  await preview.getByRole('checkbox', { name: /Zeitraumstamm prüfen.*als erledigt markieren/ }).click();
  await expect(marker).toHaveAccessibleDescription(/3 offene Aufgaben/);
  await expect(preview.getByRole('checkbox', { name: /Zeitraumstamm prüfen.*als erledigt markieren/ })).toHaveCount(0);
  await expect(preview.getByRole('checkbox', { name: /Zeitraumstamm prüfen.*wieder öffnen/ })).toBeChecked();
  await expect(preview.getByText(/3 offene Aufgaben/)).toHaveCount(1);
  await preview.getByRole('button', { name: 'Anbauplan öffnen', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/planting-plans/${plan.id}$`));
});

test('draws a sized location boundary and flags plots that cross it', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, `graphical-boundary-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const location = await apiRequest<{ id: number; area_sqm: number }>(page, 'POST', '/locations/', {
    name: 'Grenzhof', length_m: 30, width_m: 12.5,
  });
  expect(location.area_sqm).toBe(375);
  const inside = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Innen', location: location.id, width_m: 10, length_m: 10,
  });
  const outside = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    // Longer than both location sides, but not larger in area (#2593 containment).
    name: 'Zu groß', location: location.id, width_m: 5, length_m: 40,
  });
  const longBed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Beet außerhalb der Parzelle', field: inside.id, width_m: 2, length_m: 45,
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'Grenzhof');
  await expect.poll(async () => (await canvasRects(page, `location-boundary-${location.id}`)).length).toBe(1);
  await page.locator(`[data-graphical-object-target="location:${location.id}"]`).press('Enter');
  await expect(page.getByTestId('graphical-object-preview')).toContainText('30 × 12,5 m');
  await page.keyboard.press('Escape');
  const outsideFlags = await page.evaluate(ids => {
    const konva = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva;
    const stage = konva.stages.find(item => item.container()?.isConnected)!;
    return ids.map(id => Boolean(stage.find('Rect').find(node => node.getAttr('data-testid') === `field-rect-${id}`)?.getAttr('data-outside-location')));
  }, [inside.id, outside.id]);
  expect(outsideFlags).toEqual([false, true]);
  const hint = page.getByTestId('location-boundary-overflow-hint');
  await expect(hint).toHaveText('Mindestens eine Parzelle ragt über die Standortgrenze hinaus.');
  for (const viewport of [
    { width: 1440, height: 900 }, { width: 1024, height: 900 },
    { width: 768, height: 900 }, { width: 375, height: 800 }, { width: 800, height: 375 },
  ]) {
    await page.setViewportSize(viewport);
    await activateCanvasTool(page, 'Alles einpassen');
    const card = page.getByRole('region', { name: 'Standort: Grenzhof', exact: true });
    await card.scrollIntoViewIfNeeded();
    await expect(hint).toBeVisible();
    const [hintBox, cardBox] = [await hint.boundingBox(), await card.boundingBox()];
    expect(hintBox!.x + hintBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1);
    const boundary = (await canvasRects(page, `location-boundary-${location.id}`))[0];
    const bed = (await canvasRects(page, `bed-rect-${longBed.id}`))[0];
    expect(bed.issue).toBe('outside');
    expect(bed.bounds.x).toBeGreaterThanOrEqual(0);
    expect(bed.bounds.x + bed.bounds.width).toBeLessThanOrEqual(bed.stage.width + 1);
    expect(boundary.bounds.x).toBeGreaterThanOrEqual(0);
    expect(boundary.bounds.x + boundary.bounds.width).toBeLessThanOrEqual(boundary.stage.width + 1);
    await page.screenshot({ path: testInfo.outputPath(`boundary-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
  }
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [{ field: inside.id, x: 20, y: 20 }, { field: outside.id, x: 5000, y: 0 }],
    bed_layouts: [],
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.getByTestId('graphical-geometry-warnings').click();
  await page.getByRole('button', { name: 'Zu groß in der Grafik anzeigen', exact: true }).click();
  await expect.poll(async () => {
    const { bounds, stage } = (await canvasRects(page, `location-boundary-${location.id}`))[0];
    return bounds.x + bounds.width <= 0 || bounds.x >= stage.width
      || bounds.y + bounds.height <= 0 || bounds.y >= stage.height;
  }).toBe(true);
  const site = page.getByRole('button', { name: 'Standort · Grenzhof', exact: true });
  await expect(site).toBeInViewport();
  await site.click();
  await expect(page.getByTestId('graphical-object-preview')).toHaveAccessibleName('Grenzhof');
});

test('keeps a dragged plot inside the location boundary at any zoom and viewport', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `graphical-boundary-drag-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Klemmhof', length_m: 30, width_m: 20,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Schiebeparzelle', location: location.id, width_m: 8, length_m: 10,
  });
  const fieldRect = async () => (await canvasRects(page, `field-rect-${field.id}`))[0];
  const boundaryRect = async () => (await canvasRects(page, `location-boundary-${location.id}`))[0];
  const expectInside = async () => {
    const [plot, site] = [(await fieldRect()).bounds, (await boundaryRect()).bounds];
    expect(plot.x).toBeGreaterThanOrEqual(site.x - 1);
    expect(plot.y).toBeGreaterThanOrEqual(site.y - 1);
    expect(plot.x + plot.width).toBeLessThanOrEqual(site.x + site.width + 1);
    expect(plot.y + plot.height).toBeLessThanOrEqual(site.y + site.height + 1);
  };
  const dragPlotBy = async (dx: number, dy: number) => {
    const plot = await fieldRect();
    // An unselected parcel moves from its edge, clear of the resize handles of a selected one; its
    // free interior draws the selection box (#2353).
    const start = { x: plot.container.x + plot.bounds.x + plot.bounds.width / 4, y: plot.container.y + plot.bounds.y + 5 };
    await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, start)).toBe('CANVAS');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    const viewport = page.viewportSize()!;
    await page.mouse.move(Math.max(1, Math.min(viewport.width - 2, start.x + dx)),
      Math.max(1, Math.min(viewport.height - 2, start.y + dy)), { steps: 12 });
    const saved = page.waitForResponse(response => response.url().endsWith(`/locations/${location.id}/layouts/`)
      && response.request().method() === 'PATCH'
      && response.request().postDataJSON().kind === 'field');
    await page.mouse.up();
    await saved;
    // The dragged parcel stays selected and shows its measurements (#2336). On a phone that sheet
    // re-centres the drawing, so the next reads wait until two in a row agree.
    let previous = '';
    await expect.poll(async () => {
      const current = JSON.stringify([(await fieldRect()).bounds, (await boundaryRect()).bounds]);
      const settled = current === previous;
      previous = current;
      return settled;
    }).toBe(true);
    await waitForGraphicWriteIdle(page);
  };

  for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 800 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await selectLocation(page, 'Klemmhof');
    await expect.poll(async () => (await canvasRects(page, `location-boundary-${location.id}`)).length).toBe(1);
    await toggleGraphicEdit(page);
    await waitForParcelDragTarget(page, field.id);
    for (const zoomClicks of [0, 2]) {
      for (let i = 0; i < zoomClicks; i += 1) {
        await activateCanvasTool(page, 'Herauszoomen');
      }
      const site = (await boundaryRect()).bounds;
      for (const [fx, fy] of [[1, 1], [-1, -1], [1, -1]] as const) {
        await dragPlotBy(fx * site.width, fy * site.height);
        await expectInside();
      }
    }
    await expect(page.getByTestId('location-boundary-overflow-hint')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`boundary-drag-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
    if (viewport.width > 375) await page.getByRole('button', { name: 'Anbauplanung', exact: true }).click();
    await page.waitForLoadState('networkidle');
  }

  // After a reload the boundary and the plot are still where they were left.
  const [plotBefore, siteBefore] = [(await fieldRect()), (await boundaryRect())];
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'Klemmhof');
  await expect.poll(async () => (await canvasRects(page, `location-boundary-${location.id}`)).length).toBe(1);
  const [plotAfter, siteAfter] = [(await fieldRect()), (await boundaryRect())];
  expect([plotAfter.x - siteAfter.x, plotAfter.y - siteAfter.y]).toEqual([plotBefore.x - siteBefore.x, plotBefore.y - siteBefore.y]);
  await expectInside();
});

for (const input of ['mouse', 'touch'] as const) {
  test.describe(`plot drag with ${input}`, () => {
    test.use({ hasTouch: input === 'touch' });

    test('moves the beds before release, cancels together and persists their exact offsets', async ({ page, request }, testInfo) => {
      await page.setViewportSize(input === 'mouse' ? { width: 1440, height: 900 } : { width: 375, height: 800 });
      await loginWithDeterministicProject(page, request, `graphical-group-drag-${input}`, { loginAsAdmin: true });
      const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
      const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
        name: 'Parzelle mit Beeten', location: location.id, width_m: 10, length_m: 12,
      });
      const bedIds = [];
      for (const [index, width] of [[1, 2], [2, 3]]) {
        const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
          name: `Beet ${index}`, field: field.id, width_m: width, length_m: 4,
        });
        bedIds.push(bed.id);
      }
      const layoutsPath = `/locations/${location.id}/layouts/`;
      await apiRequest(page, 'PUT', layoutsPath, {
        field_layouts: [{ field: field.id, x: 1000, y: 700, version: 1 }],
        bed_layouts: bedIds.map((bed, index) => ({ bed, x: 20 + index * 55, y: 30 + index * 15, version: 1 })),
      });
      const initialLayouts = await apiRequest<{ bed_layouts: unknown[] }>(page, 'GET', layoutsPath);
      const fieldPrefix = `field-rect-${field.id}`;
      const plot = async () => (await canvasRects(page, fieldPrefix))[0];
      const bedOffsets = async () => {
        const parent = await plot();
        if (!parent) return [];
        return (await canvasRects(page, 'bed-rect-'))
          .filter(rect => bedIds.some(id => rect.id === `bed-rect-${id}`))
          .map(({ x, y, width, height }) => ({
            x: Number((x - parent.x).toFixed(8)),
            y: Number((y - parent.y).toFixed(8)),
            width,
            height,
          }));
      };

      await page.goto('/app/fields-beds');
      await openPlanningDestination(page, 'graphic-planning');
      await toggleGraphicEdit(page, input);
      await waitForParcelDragTarget(page, field.id);
      await expect.poll(async () => (await bedOffsets()).length).toBe(2);
      const before = await plot();
      const offsets = await bedOffsets();
      const touch = input === 'touch' ? await page.context().newCDPSession(page) : null;
      // A mouse moves an unselected parcel from its edge; its free interior draws the selection box (#2353).
      const start = {
        x: Math.round(before.container.x + before.bounds.x + before.bounds.width * 0.22),
        y: Math.round(before.container.y + before.bounds.y + (touch ? before.bounds.height * 0.21 : 5)),
      };
      await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, start)).toBe('CANVAS');
      const beginDrag = async () => {
        if (touch) {
          await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
        } else {
          await page.mouse.move(start.x, start.y);
          await page.mouse.down();
        }
        for (const distance of [18, 36]) {
          const point = { x: start.x + distance, y: start.y + distance };
          if (touch) {
            await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
          } else {
            await page.mouse.move(point.x, point.y);
          }
          await expect.poll(async () => (await plot()).x).not.toBe(before.x);
          expect(await bedOffsets()).toEqual(offsets);
        }
      };
      await beginDrag();
      if (touch) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      } else {
        await page.keyboard.press('Escape');
        await page.mouse.up();
      }
      await expect.poll(async () => (await plot()).x).toBe(before.x);
      expect(await bedOffsets()).toEqual(offsets);
      expect(await apiRequest(page, 'GET', layoutsPath)).toEqual(initialLayouts);

      await beginDrag();
      const droppedX = (await plot()).x;
      await page.screenshot({ path: testInfo.outputPath(`plot-drag-${input}.png`), animations: 'disabled' });
      const save = page.waitForResponse(response => response.url().endsWith(layoutsPath) && response.request().method() === 'PATCH');
      if (touch) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.mouse.up();
      }
      const response = await save;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toMatchObject({ kind: 'field', ids: [field.id] });
      const saved = await apiRequest<{ bed_layouts: unknown[] }>(page, 'GET', layoutsPath);
      expect(saved.bed_layouts).toEqual(initialLayouts.bed_layouts);
      await openPlanningDestination(page, 'fields-beds');
      await openPlanningDestination(page, 'graphic-planning');
      await expect.poll(async () => (await plot())?.x ?? NaN).toBeCloseTo(droppedX, 7);
      await expect.poll(bedOffsets).toEqual(offsets);
      await page.reload();
      await expect.poll(async () => (await plot())?.x ?? NaN).toBeCloseTo(droppedX, 7);
      await expect.poll(bedOffsets).toEqual(offsets);
    });
  });
}

test('shows dimensions along the selected Graphic location axes throughout a full turn', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphical-dimension-arrows', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  const dimensions = { length_m: 24, width_m: 12.5 };
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, dimensions);
  await apiRequest(page, 'POST', '/fields/', { name: 'Lange Parzelle', location: location.id, length_m: 18, width_m: 8 });
  const otherLocation = await apiRequest<{ name: string }>(page, 'POST', '/locations/', {
    name: 'Zweiter Standort', length_m: 20, width_m: 10,
  });
  await page.goto('/app/fields-beds');

  const row = page.locator(`[role="row"][data-id="location-${location.id}"]`);
  const arrowIsHorizontal = (label: string) => page.getByText(label, { exact: true }).locator('..')
    .locator('svg[aria-hidden="true"] path').evaluate(node => {
      const { width, height } = (node as SVGPathElement).getBBox();
      return width > height;
    });
  const expectDimensions = async (lengthHorizontal: boolean) => {
    await expect.poll(() => arrowIsHorizontal('Länge (m)')).toBe(lengthHorizontal);
    await expect.poll(() => arrowIsHorizontal('Breite (m)')).toBe(!lengthHorizontal);
    await expect(row.locator('[data-field="length_m"]')).toHaveText('24');
    await expect(row.locator('[data-field="width_m"]')).toHaveText('12,5');
  };
  await expectDimensions(true);
  const headers = page.locator('.MuiDataGrid-columnHeaders');
  await headers.screenshot({ path: testInfo.outputPath('dimension-headers-default.png') });
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, location.name);
  for (const lengthHorizontal of [false, true, false, true]) {
    await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
    await expect.poll(async () => {
      const [boundary] = await canvasRects(page, `location-boundary-${location.id}`);
      return boundary ? boundary.width > boundary.height : null;
    }).toBe(lengthHorizontal);
    if (!lengthHorizontal) {
      await activateCanvasTool(page, 'Hineinzoomen');
      await page.keyboard.press('ArrowLeft');
      await activateCanvasTool(page, 'Alles einpassen');
    }
    await openPlanningDestination(page, 'fields-beds');
    await expectDimensions(lengthHorizontal);
    if (!lengthHorizontal) await headers.screenshot({ path: testInfo.outputPath('dimension-headers-rotated.png') });
    await openPlanningDestination(page, 'graphic-planning');
    if (!lengthHorizontal) {
      await selectLocation(page, otherLocation.name);
      await openPlanningDestination(page, 'fields-beds');
      await expectDimensions(true);
      await openPlanningDestination(page, 'graphic-planning');
      await selectLocation(page, location.name);
    }
  }
  expect(await apiRequest(page, 'GET', `/locations/${location.id}/`)).toMatchObject(dimensions);
});

test('keeps the keyboard focus that moved on while the zoom menu was closing', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphical-zoom-focus', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { length_m: 20, width_m: 10 });
  await apiRequest(page, 'POST', '/fields/', { name: 'Fokusparzelle', location: location.id, length_m: 6, width_m: 4 });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  const zoomTo = page.getByRole('menuitem', { name: 'Auf Auswahl zoomen', exact: true });
  const parcelTarget = page.getByRole('button', { name: 'Parzelle · Fokusparzelle' });
  await parcelTarget.press('Shift+F10');
  // Moves the focus while the menu's exit transition is still running.
  await zoomTo.evaluate(async (item: HTMLElement) => {
    item.click();
    await new Promise(requestAnimationFrame);
    document.querySelector<HTMLElement>('[data-testid="graphical-display-mode"]')!.focus();
  });
  // The entries unmount at once; the empty menu stays until its exit transition ends.
  await expect(page.locator('.ofp-custom-context-menu')).toHaveCount(0);
  await expect(graphicDisplayButton(page)).toBeFocused();
  await selectGraphicDisplay(page, 'Kulturen');
});

test('uses one metric zoom range for fitting a large site and working on a small measured bed', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphical-metric-zoom', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { length_m: 2000, width_m: 1000 });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Messparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Kleines Messbeet', field: parcel.id, length_m: 0.8, width_m: 0.5,
  });
  const approximate = await apiRequest<{ id: number; name: string }>(page, 'POST', '/locations/', { name: 'Zweiter Standort ohne Maße' });
  await apiRequest(page, 'POST', '/fields/', { name: 'Schematische Parzelle', location: approximate.id });
  const layoutURL = `/locations/${location.id}/layouts/`;
  const layoutBefore = await apiRequest(page, 'GET', layoutURL);
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, location.name);
  await activateCanvasTool(page, 'Alles einpassen');
  const overview = await activeCamera(page);
  expect(overview.scale).toBeLessThan(0.035);
  const zoomOut = page.getByRole('button', { name: 'Herauszoomen', exact: true });
  const zoomIn = page.getByRole('button', { name: 'Hineinzoomen', exact: true });
  const scale = page.getByTestId('graphical-scale-indicator');
  await expect(zoomOut).toBeDisabled();
  await expect(scale.getByRole('img', { name: /Maßstab.*m/ })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('-');
  expect(await activeCamera(page)).toEqual(overview);
  await page.keyboard.press('+');
  await expect.poll(async () => (await activeCamera(page)).scale).toBeCloseTo(overview.scale * 1.2, 7);
  await page.keyboard.press('-');
  await expect(zoomOut).toBeDisabled();
  await expect.poll(async () => (await activeCamera(page)).scale).toBeCloseTo(overview.scale, 9);
  await page.screenshot({ path: testInfo.outputPath('metric-large-site-overview.png') });

  const zoomTo = page.getByRole('menuitem', { name: 'Auf Auswahl zoomen', exact: true });
  const parcelTarget = page.getByRole('button', { name: 'Parzelle · Messparzelle' });
  await parcelTarget.press('Shift+F10');
  await zoomTo.press('Enter');
  await expect(parcelTarget).toBeFocused();
  await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(3);
  const point = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await zoomTo.click();
  await expect(zoomIn).toBeDisabled();
  const detail = await activeCamera(page);
  expect(detail.scale * 18).toBeCloseTo(500, 8);
  await expect(scale.getByRole('img', { name: /Maßstab.*10\s*cm/ })).toBeVisible();
  expect((await page.getByTestId('graphical-metric-scale-bar').boundingBox())?.width).toBeCloseTo(50, 1);
  const bedAtLimit = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.move(bedAtLimit.x, bedAtLimit.y);
  await page.mouse.wheel(0, -120);
  await page.keyboard.press('+');
  expect(await activeCamera(page)).toEqual(detail);
  for (const mode of ['Kulturen', 'Aufgaben', 'Kulturen & Aufgaben']) {
    await selectGraphicDisplay(page, mode);
    expect(await activeCamera(page)).toEqual(detail);
  }
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await expect.poll(async () => (await activeCamera(page)).scale).toBeCloseTo(detail.scale, 8);
  await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await toggleGraphicEdit(page);
  await page.getByRole('button', { name: 'Beet · Kleines Messbeet' }).press('Shift+F10');
  await expect(page.getByRole('menuitem')).toHaveText([
    'Beetdetails', 'Auf Auswahl zoomen1', 'Position bearbeiten', 'Mehrere auswählen', 'Abmessungen bearbeiten',
    'Falsche Maße berichtigen', 'Beet duplizieren', 'Entfernen',
  ]);
  await zoomTo.press('Enter');
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await toggleGraphicEdit(page);
  await activateCanvasTool(page, 'Vollbild öffnen');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect(scale.getByRole('img', { name: /Maßstab.*10\s*cm/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('metric-bed-fullscreen.png') });
  await activateCanvasTool(page, 'Vollbild schließen');
  await selectLocation(page, approximate.name);
  // Nothing is measured here: no indicator and the approximate zoom limit (#2372).
  await expect(scale).toHaveCount(0);
  await activateCanvasTool(page, 'Alles einpassen');
  for (let step = 0; step < 20; step += 1) await page.keyboard.press('+');
  await expect(zoomIn).toBeDisabled();
  await expect.poll(async () => (await activeCamera(page)).scale).toBeCloseTo(3, 8);
  await selectLocation(page, location.name);
  await expect.poll(async () => {
    const [boundary] = await canvasRects(page, `location-boundary-${location.id}`);
    if (!boundary) return false;
    const { bounds, stage } = boundary;
    return bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= stage.width + 1
      && bounds.y + bounds.height <= stage.height + 1;
  }).toBe(true);
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(async () => (await activeCamera(page)).scale).toBeLessThan(0.035);
  await page.reload();
  expect(await apiRequest(page, 'GET', layoutURL)).toEqual(layoutBefore);
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 0.8, width_m: 0.5 });
});

test('shows the scale for measured beds and keeps it clear of the canvas tools on a short canvas', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphical-scale-beds-only', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Parzelle ohne Maße', location: location.id });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Messbeet', field: parcel.id, length_m: 4, width_m: 1.2,
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  const scale = page.getByTestId('graphical-scale-indicator');
  // The indicator is one line: the distance above the bar.
  await expect(scale).toHaveText(/^\d[\d.,]*\s(cm|m)$/);
  await expect(scale.getByRole('img')).toHaveAccessibleName(/^Maßstab · [\d.,]+\s(cm|m)$/);
  await activateCanvasTool(page, 'Alles einpassen');
  for (let step = 0; step < 30; step += 1) await page.keyboard.press('+');
  expect((await activeCamera(page)).scale).toBeGreaterThan(3);
  await page.screenshot({ path: testInfo.outputPath('scale-beds-only.png'), animations: 'disabled' });

  // A bed longer than the measured parcel adds the geometry warnings button beside the tools.
  const measured = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Messparzelle', location: location.id, length_m: 10, width_m: 8,
  });
  await apiRequest(page, 'POST', '/beds/', { name: 'Zu langes Beet', field: measured.id, length_m: 30, width_m: 2 });
  // A small site boundary adds the hint that shares the legend row.
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { length_m: 9, width_m: 10 });
  await page.setViewportSize({ width: 812, height: 375 });
  await page.reload();
  const controls = [
    graphicDisplayButton(page),
    page.getByTestId('graphical-canvas-tools'),
    page.getByTestId('graphical-canvas-tools').getByRole('button', { name: 'Weitere Grafikwerkzeuge' }),
    page.getByTestId('graphical-geometry-warnings'),
  ];
  await expect(scale).toBeVisible();
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  await expect(page.locator('section[data-graphical-sidebar]')).toBeVisible();
  // The short canvas moves the scale beside the legend button.
  const legend = graphicLegendButton(page);
  await expect.poll(async () => (await scale.boundingBox())!.x).toBeLessThan(812 / 2);
  const canvas = (await page.locator('.konvajs-content').boundingBox())!;
  const [layers, tools, trigger, warnings, bar, legendBox] = await Promise.all(
    [...controls, scale, legend].map(async control => (await control.boundingBox())!));
  expect(legendBox.x + legendBox.width).toBeLessThanOrEqual(bar.x);
  expect(bar.x + bar.width).toBeLessThan(tools.x);
  for (const box of [layers, tools, trigger, warnings]) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.y + box.height).toBeLessThanOrEqual(canvas.y + canvas.height);
  }
  expect(layers.y + layers.height).toBeLessThanOrEqual(tools.y);
  expect(warnings.x + warnings.width).toBeLessThanOrEqual(trigger.x + 1);
  await page.screenshot({ path: testInfo.outputPath('scale-yields-812x375.png'), animations: 'disabled' });

  // Zooming changes the bar but leaves the boundary hint beside it where it is.
  const hint = page.getByTestId('location-boundary-overflow-hint');
  const hintX = (await hint.boundingBox())!.x;
  const barWidth = async () => (await page.getByTestId('graphical-metric-scale-bar').boundingBox())!.width;
  const widths = new Set([await barWidth()]);
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  for (let step = 0; step < 4; step += 1) {
    const { scale: before } = await activeCamera(page);
    await page.mouse.wheel(0, -120);
    await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(before);
    expect((await hint.boundingBox())!.x).toBe(hintX);
    widths.add(await barWidth());
  }
  expect(widths.size).toBeGreaterThan(1);

  // Closing the sheet frees the canvas and the scale returns below the tools.
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await scale.boundingBox())!.x).toBeGreaterThan(812 / 2);
});

test.describe('metric zoom on a touch-capable phone', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('zooms on a touch double-tap but keeps the camera still on mouse double-clicks', async ({ page, request }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await loginWithDeterministicProject(page, request, 'graphical-double-tap', { loginAsAdmin: true });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Doppeltipp' });
    const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Parzelle', location: location.id, length_m: 12, width_m: 8,
    });
    const writes: string[] = [];
    page.on('request', item => {
      if (['PUT', 'PATCH', 'POST', 'DELETE'].includes(item.method()) && new URL(item.url()).pathname.includes('/api/')) {
        writes.push(item.method() + ' ' + new URL(item.url()).pathname);
      }
    });
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await selectLocation(page, 'Doppeltipp');
    const canvas = page.locator('.konvajs-content');
    const blankPoint = async () => {
      const bounds = (await canvas.boundingBox())!;
      return { x: bounds.x + bounds.width - 80, y: bounds.y + bounds.height - 70 };
    };
    const parcelPoint = () => canvasInteractionPoint(page, `field-rect-${parcel.id}`);
    const verifyDoubleClick = async ({ x, y }: { x: number; y: number }) => {
      const before = await activeCamera(page);
      await page.mouse.dblclick(x, y);
      expect(await activeCamera(page)).toEqual(before);
    };
    await verifyDoubleClick(await blankPoint());
    await verifyDoubleClick(await parcelPoint());
    await toggleGraphicEdit(page);
    await verifyDoubleClick(await blankPoint());
    const target = await parcelPoint();
    await page.mouse.click(target.x, target.y);
    await expect(page.getByTestId('graphical-area-dimensions')).toBeVisible();
    await verifyDoubleClick(await parcelPoint());
    await toggleGraphicEdit(page);

    const before = await activeCamera(page);
    const touch = await parcelPoint();
    await page.touchscreen.tap(touch.x, touch.y);
    await page.touchscreen.tap(touch.x, touch.y);
    await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(before.scale);
    expect(writes).toEqual([]);
  });

  test('anchors a moving pinch and fits a bed through its read-only long-press menu', async ({ page, request, browserName }, testInfo) => {
    test.skip(browserName !== 'chromium', 'Uses real two-finger touch input through Chromium');
    await loginWithDeterministicProject(page, request, 'graphical-metric-pinch', { loginAsAdmin: true });
    const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
    await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { length_m: 60, width_m: 42 });
    const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Parzelle zum Einpassen', location: location.id, length_m: 12, width_m: 8,
    });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: 'Beet zum Einpassen', field: parcel.id, length_m: 3, width_m: 2,
    });
    await page.route('**/api/auth/me/', async route => {
      const response = await route.fetch();
      const user = await response.json();
      const memberships = user.memberships.map((membership: { project_id: number }) => ({ ...membership, project_id: -1 }));
      await route.fulfill({ response, json: { ...user, memberships } });
    });
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET' && /\/(layouts|graphic-move|graphic-placement)\/$/.test(new URL(request.url()).pathname)) {
        writes.push(request.url());
      }
    });
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await activateCanvasTool(page, 'Alles einpassen', 'touch');
    await expect(graphicWorkspaceToolbar(page).getByRole('button', { name: 'Grafikeinstellungen', exact: true })).toHaveCount(0);
    await page.keyboard.press('Alt+e');
    await expect(page.getByRole('button', { name: 'Ziel wählen', exact: true })).toHaveCount(0);
    for (let step = 0; step < 10; step++) await activateCanvasTool(page, 'Hineinzoomen', 'touch');
    const before = await activeCamera(page);
    const canvas = (await page.locator('.konvajs-content').boundingBox())!;
    const center = { x: canvas.x + canvas.width * 0.48, y: canvas.y + canvas.height * 0.58 };
    const next = { x: center.x + 14, y: center.y + 8 };
    const fingers = ({ x, y }: { x: number; y: number }, separation: number) => [
      { id: 0, x: x - separation, y }, { id: 1, x: x + separation, y },
    ];
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(center, 22) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(center, 34) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(next, 56) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(before.scale * 1.3);
    const after = await activeCamera(page);
    expect((next.x - canvas.x - after.x) / after.scale).toBeCloseTo((center.x - canvas.x - before.x) / before.scale, 1);
    expect((next.y - canvas.y - after.y) / after.scale).toBeCloseTo((center.y - canvas.y - before.y) / before.scale, 1);
    await expect(page.getByTestId('graphical-object-preview')).toHaveCount(0);

    await activateCanvasTool(page, 'Alles einpassen', 'touch');
    const target = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [target] });
    const zoomTo = page.getByRole('menuitem', { name: 'Auf Auswahl zoomen', exact: true });
    await expect(zoomTo).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await zoomTo.tap();
    await expect.poll(async () => (await activeCamera(page)).scale).toBeGreaterThan(3);
    const bar = page.getByTestId('graphical-scale-indicator');
    await expect(bar.getByRole('img', { name: /Maßstab/ })).toBeVisible();
    const barBounds = (await bar.boundingBox())!;
    const toolBounds = (await page.getByTestId('graphical-canvas-tools').boundingBox())!;
    expect(toolBounds.y + toolBounds.height).toBeLessThan(barBounds.y);
    expect(writes).toEqual([]);
    await expect(zoomTo).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('metric-read-only-touch.png'), animations: 'disabled' });
  });
});

test('shows the only location with its name and gross area in the list and the graphic', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, `single-location-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { length_m: 20, width_m: 12.5 });
  await apiRequest(page, 'POST', '/fields/', { name: 'Einzige Parzelle', location: location.id, width_m: 8, length_m: 15 });
  await page.goto('/app/fields-beds');
  for (const viewport of [
    { width: 1440, height: 900 }, { width: 1024, height: 900 },
    { width: 768, height: 900 }, { width: 375, height: 800 }, { width: 800, height: 375 },
  ]) {
    await page.setViewportSize(viewport);
    const locationRow = page.locator(`[role="row"][data-id="location-${location.id}"]`);
    const locationCard = page.locator(`[data-hierarchy-mobile-row-id="location-${location.id}"]`);
    const visibleLocation = locationRow.or(locationCard).filter({ visible: true }).first();
    await expect(visibleLocation).toBeVisible();
    await expect(visibleLocation).toContainText(location.name);
    await expect(page.getByText('Einzige Parzelle', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    // Narrower grids virtualise columns, so the area cell is checked where all fit.
    if (viewport.width === 1440) {
      await expect(locationRow.locator('[data-field="area_sqm"]')).toContainText('250');
    }
    await page.screenshot({ path: testInfo.outputPath(`single-location-list-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await openPlanningDestination(page, 'graphic-planning');
  await expect(page.getByRole('combobox', { name: 'Standort', exact: true })).toHaveCount(0);
  // A single location has no toolbar control; the canvas names it (#2352).
  await expect(graphicWorkspaceToolbar(page).getByTestId('graphical-location-name')).toHaveCount(0);
  await expect.poll(async () => (await canvasRects(page, `location-boundary-${location.id}`)).length).toBe(1);
  await expect.poll(async () => (await canvasRects(page, `location-boundary-label-${location.id}`))[0]?.text).toContain(location.name);
  await expect(page.getByTestId('location-boundary-overflow-hint')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('single-location-graphic-1440.png'), animations: 'disabled' });
});

test('shows the location selector only while there is a choice of locations', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, `empty-graphic-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  await page.goto('/app/fields-beds');
  await expect(page.getByRole('heading', { name: 'Parzelle fehlt', exact: true })).toBeVisible();
  await openPlanningDestination(page, 'graphic-planning');
  const workspace = graphicWorkspaceToolbar(page);
  const selector = workspace.getByRole('combobox', { name: 'Standort', exact: true });
  const addLocation = page.getByRole('button', { name: /^Standort hinzufügen(?: \(|$)/ });
  await expect(selector).toHaveCount(0);
  await expect(workspace.getByTestId('graphical-location-name')).toHaveCount(0);
  await expect(addLocation).toHaveCount(0);
  await expect(page.getByText('Noch keine Parzellen', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Parzelle fehlt', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: `Standort · ${location.name}`, exact: true }).click();
  const preview = page.getByTestId('graphical-object-preview');
  await expect(preview).toHaveAccessibleName(location.name);
  await expect(preview).not.toContainText('m²');
  await preview.getByRole('button', { name: 'Standortdetails öffnen' }).click();
  await expect(page).toHaveURL(new RegExp(`/fields-beds/locations/${location.id}$`));
  await page.getByRole('button', { name: 'Zurück zur Grafik', exact: true }).click();
  await expect(selector).toHaveCount(0);

  await toggleGraphicEdit(page);
  await addLocation.click();
  const dialog = page.getByRole('dialog', { name: 'Weiteren Standort hinzufügen', exact: true });
  await dialog.getByRole('textbox', { name: 'Name des Standorts', exact: true }).fill('Zweiter Hof');
  const created = page.waitForResponse(response => response.url().endsWith('/locations/') && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Standort anlegen', exact: true }).click();
  const { id: addedId } = await (await created).json() as { id: number };
  await expect(selector).toHaveText(location.name);
  await selectLocation(page, 'Zweiter Hof');
  await selectLocation(page, location.name);
  await selectLocation(page, 'Zweiter Hof');
  await expect(addLocation).toBeVisible();

  await openPlanningDestination(page, 'fields-beds');
  const addedRow = page.locator(`[role="row"][data-id="location-${addedId}"]`);
  await addedRow.click({ button: 'right' });
  const deleted = page.waitForResponse(response => response.url().endsWith('/growing-area-removal/confirm/')
    && response.request().method() === 'POST');
  await page.getByRole('menuitem', { name: 'Entfernen', exact: true }).click();
  const receipt = await deleted;
  expect(receipt.ok()).toBe(true);
  expect(await receipt.json()).toMatchObject({ targets: [{ id: addedId, outcome: 'delete' }] });
  await expect(addedRow).toHaveCount(0);
  await openPlanningDestination(page, 'graphic-planning');
  await expect(page.getByRole('region', { name: `Standort: ${location.name}`, exact: true })).toBeVisible();
  await expect(selector).toHaveCount(0);
  await expect(workspace.getByTestId('graphical-location-name')).toHaveCount(0);
  await expect(addLocation).toHaveCount(0);
});

test('projects demo crops by date, preserves real task urgency and remembers the display mode', async ({ page, request }, testInfo) => {
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, `graphic-display-${testInfo.workerIndex}`, { demoProject: true, demoYear: 2026, loginAsAdmin: true });
  const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  const site = locations.find(location => location.name === 'Pachtacker Lindenhof')!;
  const { results: beds } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/beds/');
  const id = (name: string) => beds.find(bed => bed.name === name)!.id;
  const growth = id('Wachstumsbeet');
  const harvest = id('Erntebeet');
  const mixed = id('Misch- und Folgebeet');
  const free = id('Freies Beispielbeet');
  // These examples exercise bed-level summaries. A bed with only a known area
  // has no proposed strip taking ownership of its phase, tasks or pointer target.
  for (const bedId of [growth, harvest, mixed]) {
    const bed = await apiRequest<{ area_sqm: string; geometry: { version_id: number; revision: number } }>(
      page, 'GET', `/beds/${bedId}/`);
    const change = await apiRequest<{ token: string }>(page, 'POST', '/growing-area-geometry/preview/', {
      kind: 'bed', id: bedId, action: 'correction', version_id: bed.geometry.version_id, revision: bed.geometry.revision,
      length_m: null, width_m: null, area_sqm: bed.area_sqm,
    });
    await apiRequest(page, 'POST', '/growing-area-geometry/confirm/', { token: change.token, request_id: crypto.randomUUID() });
  }
  await apiRequest(page, 'PUT', `/locations/${site.id}/layouts/`, {
    bed_layouts: [{ bed: growth, x: 8, y: 310 }, { bed: harvest, x: 110, y: 310 }, { bed: mixed, x: 8, y: 432 }],
    field_layouts: [],
  });
  const { results: mixedPlans } = await apiRequest<{ results: {
    crop_name: string; crop_display_name: string | null; crop_variety: string | null; planting_date: string;
  }[] }>(page, 'GET', `/planting-plans/?bed=${mixed}`);
  const chronologicalNames = mixedPlans.sort((a, b) => a.planting_date.localeCompare(b.planting_date))
    .map(plan => (plan.crop_display_name || plan.crop_name) + (plan.crop_variety ? ` (${plan.crop_variety})` : ''));
  const { results: growthPlans } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', `/planting-plans/?bed=${growth}`);
  for (const plan of growthPlans) {
    const { results: tasks } = await apiRequest<{ results: { id: number; status: string }[] }>(page, 'GET', `/tasks/?planting_plan=${plan.id}`);
    for (const task of tasks.filter(task => task.status === 'pending' || task.status === 'in_progress')) {
      await apiRequest(page, 'PATCH', `/tasks/${task.id}/`, { status: 'completed' });
    }
  }
  const reads: URL[] = [];
  const writes: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname.endsWith('/planting-plans/')) reads.push(url);
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method()) &&
      /\/(planting-plans|seasons|tasks)\//.test(url.pathname)) writes.push(url.pathname);
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, site.name);
  const display = graphicDisplayButton(page);
  await expectGraphicDisplayMode(page, 'Kulturen & Aufgaben');
  const dateButton = page.getByTestId('graphical-crop-date');
  await expect(dateButton).toHaveAccessibleName(/^Stichtag für Kulturen · Heute(?: · .*2026)?$/);

  const shape = (id: number) => page.evaluate(id => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const bed = stage?.find('Rect').find(rect => rect.getAttr('data-testid') === `bed-rect-${id}`);
    return { phase: bed?.getAttr('data-crop-phase') ?? null, urgency: bed?.getAttr('data-task-urgency') ?? null,
      fill: bed?.getAttr('fill') ?? null };
  }, id);
  await expect.poll(async () => (await shape(growth)).phase).toBe('growth');
  await expect.poll(async () => (await shape(harvest)).phase).toBe('harvest');
  await expect.poll(async () => (await shape(mixed)).phase).toBe('mixed');
  await expect.poll(async () => (await shape(free)).phase).toBeNull();
  // Task urgency arrives with the task request, independently of the crop phases.
  await expect.poll(async () => (await shape(harvest)).urgency).toBeTruthy();
  const harvestUrgency = (await shape(harvest)).urgency;
  const combinedHarvest = await shape(harvest);
  const normalFill = (await shape(free)).fill;
  expect(combinedHarvest.fill).not.toBe(normalFill);
  expect((await shape(growth)).fill).toBe(normalFill);
  const hover = page.getByRole('tooltip').filter({ hasText: 'Erntebeet' });
  const harvestPoint = await canvasInteractionPoint(page, `bed-rect-${harvest}`);
  await page.mouse.move(harvestPoint.x, harvestPoint.y);
  await expect(hover).toHaveCount(0);
  await page.mouse.click(harvestPoint.x, harvestPoint.y);
  const preview = page.getByTestId('graphical-object-preview');
  await expect(preview).toContainText('Erntereife prüfen');
  await expect(preview).toContainText('Geplante Ernte');
  await expect(preview).not.toContainText('Erntewerkzeug vorbereiten');
  await page.screenshot({ path: testInfo.outputPath('graphic-display-task-preview.png') });
  await page.keyboard.press('Escape');

  const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
  await target(mixed).press('Enter');
  await expect(preview).toHaveAccessibleName('Misch- und Folgebeet');
  await expect(preview).toContainText('Geplantes Wachstum');
  await expect(preview).toContainText('Geplante Ernte');
  await expect.poll(async () => {
    const [sheet, canvas] = await Promise.all([preview.boundingBox(), page.locator('.konvajs-content').boundingBox()]);
    return Boolean(sheet && canvas && sheet.y + sheet.height <= canvas.y + canvas.height + 1);
  }).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('graphic-display-combined.png') });
  await page.keyboard.press('Escape');

  await dateButton.click();
  const dateDialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
  await dateDialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
  await dateDialog.locator('input[type="date"]').fill('2026-04-15');
  await expect(dateDialog.getByText(/heutige Datum/)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dateButton).not.toHaveAccessibleName('Stichtag für Kulturen · Heute');
  await expect.poll(async () => (await shape(mixed)).phase).toBe('growth');
  await expect.poll(async () => (await shape(harvest)).urgency).toBe(harvestUrgency);

  await target(mixed).press('Enter');
  await dateButton.click();
  await dateDialog.getByRole('button', { name: 'Zeitraum' }).click();
  const from = dateDialog.getByLabel('Von', { exact: true });
  const to = dateDialog.getByLabel('Bis', { exact: true });
  await from.fill('2026-04-01');
  await to.fill('2026-06-10');
  await from.fill('2026-06-11');
  await expect(dateDialog.getByRole('alert')).toContainText('Enddatum');
  await from.fill('');
  await expect(dateDialog.getByRole('alert')).toHaveText('Gib beide Daten ein.');
  await from.fill('2025-12-31');
  await expect(dateDialog.getByRole('alert')).toContainText('ausgewählten Saison');
  await expect(dateDialog.getByText(/Gezeigter Zeitraum: .*0?1\.0?4\.2026.*10\.0?6\.2026/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dateButton).toBeFocused();
  await expect(dateButton).toHaveAccessibleName(/Zeitraum · .*0?1\.0?4\.2026.*10\.0?6\.2026/);
  await expect(preview).toHaveAccessibleName('Misch- und Folgebeet');
  const projected = preview.getByRole('region', { name: 'Pflanzungen' });
  await expect(projected.getByRole('listitem').locator('p')).toHaveText(chronologicalNames);
  await expect(projected).not.toContainText(/Geplantes Wachstum|Geplante Ernte/);
  await expect(projected.getByRole('listitem').first()).toContainText(/2026.*2026/);
  await expect.poll(async () => (await shape(harvest)).urgency).toBe(harvestUrgency);

  await dateButton.click();
  await from.fill('2026-04-15');
  await to.fill('2026-04-15');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await shape(mixed)).phase).toBe('growth');
  await expect(projected.getByRole('listitem')).toHaveCount(1);
  await dateButton.click();
  await dateDialog.getByRole('button', { name: 'Ganze Saison' }).click();
  await target(mixed).press('Enter');
  await expect(preview.getByRole('region', { name: 'Pflanzungen' }).getByRole('listitem')).toHaveCount(3);
  await expect(preview).not.toContainText('Geplantes Wachstum');
  await page.keyboard.press('Escape');
  expect(reads.filter(url => url.searchParams.get('location') === String(site.id))).toHaveLength(1);
  expect(reads.filter(url => url.searchParams.has('bed'))).toHaveLength(0);

  await page.setViewportSize({ width: 375, height: 800 });
  await selectGraphicDisplay(page, 'Kulturen');
  await expect(dateButton).toHaveAccessibleName('Stichtag für Kulturen · Ganze Saison');
  expect((await shape(harvest)).urgency).toBeNull();
  expect((await shape(harvest)).fill).not.toBe(combinedHarvest.fill);
  await page.reload();
  await expectGraphicDisplayMode(page, 'Kulturen');
  await selectGraphicDisplay(page, 'Aufgaben');
  await expect(dateButton).toHaveCount(0);
  expect((await shape(harvest)).phase).toBeNull();
  await expect.poll(async () => (await shape(harvest)).fill).toBe(combinedHarvest.fill);
  await page.reload();
  await expectGraphicDisplayMode(page, 'Aufgaben');
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect(dateButton).toHaveAccessibleName(/^Stichtag für Kulturen · Heute · .*2026$/);
  await page.reload();
  await expectGraphicDisplayMode(page, 'Kulturen & Aufgaben');
  await expect.poll(() => shape(harvest)).toMatchObject(combinedHarvest);
  await page.screenshot({ path: testInfo.outputPath('graphic-display-combined-375.png') });
  await display.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: 'Kulturen & Aufgaben' })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: testInfo.outputPath('graphic-display-dropdown-375.png') });
  await page.keyboard.press('Escape');
  await selectGraphicDisplay(page, 'Kulturen');
  await page.reload();
  await expectGraphicDisplayMode(page, 'Kulturen');
  // The saved crop view uses the selected crop date after reload.
  await expect(dateButton).toHaveAccessibleName(/^Stichtag für Kulturen · Heute · .*2026$/);
  await target(harvest).press('Enter');
  await expect(preview).toContainText('Geplante Ernte');
  await expect(preview.getByText(/offene Aufgaben?/)).toBeVisible();
  expect(writes).toEqual([]);
  await page.keyboard.press('Escape');
});

// The general workspace toolbar stays compact (#1777, #1993): the mode
// selector, a neutral date control and a secondary Add location; Add plants
// lives in the sidebar, and Edit areas shows only physical editing actions.
test('keeps the Graphic workspace toolbar compact and focused on the current mode', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-compact-toolbar', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Kompakthof', length_m: 60, width_m: 40 });
  await apiRequest(page, 'POST', '/locations/', { name: 'Zweithof', length_m: 30, width_m: 20 });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Kompaktparzelle', location: location.id, length_m: 20, width_m: 10,
  });
  await apiRequest(page, 'POST', '/beds/', { name: 'Kompaktbeet', field: field.id, length_m: 5, width_m: 1.2 });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/(locations|fields|beds|planting-plans)\//.test(new URL(request.url()).pathname)) {
      writes.push(request.url());
    }
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Kompakthof', exact: true }).click();
  await page.waitForLoadState('networkidle');

  const plants = page.getByTestId('graphical-sidebar').getByRole('button', { name: 'Pflanzen hinzufügen', exact: true });
  await expect(plants).toHaveText('Pflanzen hinzufügen');
  await expect(graphicWorkspaceToolbar(page).getByRole('button', { name: 'Pflanzen hinzufügen' })).toHaveCount(0);
  const date = page.getByTestId('graphical-crop-date');
  await expect(date).toBeVisible();
  const addLocation = page.getByRole('button', { name: /^Standort hinzufügen/ });
  await expect(addLocation).toHaveCount(0);
  const edit = page.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
  await date.click();
  const dateDialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
  await dateDialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
  await dateDialog.locator('input[type="date"]').fill('2026-06-19');
  await page.keyboard.press('Escape');
  await expect(date).toHaveAccessibleName(/19\.6\.2026/);
  await expect(edit).toHaveAttribute('aria-pressed', 'false');
  await plants.click();
  const plantEditor = individualPlantsPanel(page);
  await expect(plantEditor).toBeVisible();
  await page.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(plantEditor).toHaveCount(0);
  await expect(edit).toHaveAttribute('aria-pressed', 'false');
  expect(writes).toEqual([]);
  // Everything fits without horizontal scrolling.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);

  // Edit areas keeps navigation, settings and Add location, without plant creation or the crop date.
  await page.getByRole('button', { name: 'Flächen bearbeiten' }).click();
  await expect(plants).toHaveCount(0);
  await expect(date).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten' })).toHaveAttribute('aria-pressed', 'true');
  await expect(addLocation).toBeVisible();
  await expect(addLocation).toHaveClass(/MuiButton-outlined/);
  await page.getByRole('button', { name: 'Anbauplanung', exact: true }).click();
  await expect(plants).toBeVisible();
  await expect(date).toBeVisible();

  // On a smaller desktop Add location is icon-only and keeps its name.
  await page.setViewportSize({ width: 1024, height: 900 });
  await edit.click();
  await expect(addLocation).toBeVisible();
  await expect.poll(async () => (await addLocation.boundingBox())?.width ?? 0).toBeLessThan(60);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
  await page.setViewportSize({ width: 375, height: 800 });
  await page.reload();
  const banner = page.getByRole('banner');
  const frenchAdd = banner.getByRole('button', { name: /^Ajouter un site/ });
  await expect(graphicWorkspaceToolbar(page).getByRole('button', { name: 'Modifier les surfaces', exact: true })).toBeVisible();
  await expect(page.getByTestId('graphical-sidebar').getByRole('button', { name: 'Ajouter des plants', exact: true })).toBeVisible();
  const header = await banner.boundingBox();
  await expect(frenchAdd).toHaveCount(0);
  await openPlanningDestination(page, 'fields-beds');
  await expect(graphicWorkspaceToolbar(page)).toHaveCount(0);
  await expect.poll(() => banner.boundingBox()).toEqual(header);
  const addPosition = await frenchAdd.boundingBox();
  expect(addPosition).not.toBeNull();
  await openPlanningDestination(page, 'graphic-planning');
  await expect(graphicWorkspaceToolbar(page).getByRole('button', { name: 'Paramètres du graphique', exact: true })).toBeVisible();
  await expect(frenchAdd).toHaveCount(0);
  await graphicWorkspaceToolbar(page).getByRole('button', { name: 'Modifier les surfaces', exact: true }).click();
  await expect.poll(() => frenchAdd.boundingBox()).toEqual(addPosition);

});

test.describe('phone sheet stability (#3026)', () => {
  test.use({ hasTouch: true, viewport: { width: 412, height: 700 } });

  test('keeps drawing, expanded detail sheet, planting editor and individual plants panel steady while scrolling and URL bar moves', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'graphic-phone-sheet-steady', { loginAsAdmin: true });
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: '2026-01-01', end_date: '2026-12-31',
    });
    const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
      name: 'Ruhighof', width_m: 10, length_m: 12,
    });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Nordparzelle', location: site.id, width_m: 6, length_m: 8,
    });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      field: field.id, name: 'Testbeet', width_m: 3, length_m: 5,
    });
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Salat', cultivation_type: 'direct_sowing', growth_duration_days: 60,
    });
    const layout = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      bed: bed.id, season: season.id, crop: crop.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01',
      layout: { kind: 'area', x_m: 0.3, y_m: 0.4, width_m: 1.5, length_m: 2 },
    });
    for (let i = 1; i <= 8; i += 1) {
      await apiRequest(page, 'POST', '/tasks/', {
        title: `Pflegeaufgabe ${i} für langes Detailblatt zum Scrollen`,
        due_date: `2026-05-${String(10 + i).padStart(2, '0')}`,
        planting_plan: layout.id,
        season: season.id,
      });
    }

    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
    await page.getByRole('option', { name: 'Ruhighof', exact: true }).click();
    await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
    await page.waitForLoadState('networkidle');

    // Emulate Chrome Android small viewport height (svh) and a 100vh shell that allows scrolling.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--graphic-small-viewport-height', '700px');
      const root = document.getElementById('root');
      if (root) root.style.minHeight = '756px';
    });

    const sampleRange = async (sheetSelector: string, contentSelector?: string) => {
      const read = () => page.evaluate(({ sheetSel, contentSel }) => {
        const canvas = document.querySelector('.konvajs-content') as HTMLElement | null;
        const sheet = document.querySelector(sheetSel) as HTMLElement | null;
        const content = contentSel ? document.querySelector(contentSel) as HTMLElement | null : null;
        return {
          drawingHeight: canvas ? Math.round(canvas.getBoundingClientRect().height * 10) / 10 : null,
          sheetHeight: sheet ? Math.round(sheet.getBoundingClientRect().height * 10) / 10 : null,
          contentScrollTop: content ? Math.round(content.scrollTop * 10) / 10 : null,
        };
      }, { sheetSel: sheetSelector, contentSel: contentSelector });

      const samples: Array<{ h: number; scrollY: number; drawingHeight: number | null; sheetHeight: number | null; contentScrollTop: number | null }> = [];
      for (const h of [700, 712, 728, 744, 756, 740, 724, 712, 700]) {
        const scrollY = h - 700;
        await page.setViewportSize({ width: 412, height: h });
        await page.evaluate((y) => {
          window.scrollTo(0, y);
        }, scrollY);
        // Wait two frames so ResizeObserver/rAF callbacks would fire if the bug were present.
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        samples.push({ h, scrollY, ...(await read()) });
      }
      return samples;
    };

    const assertSteady = (label: string, samples: Awaited<ReturnType<typeof sampleRange>>, checkScroll = false) => {
      const drawingHeights = samples.map(s => s.drawingHeight!);
      const sheetHeights = samples.map(s => s.sheetHeight!);
      const drawingSpread = Math.max(...drawingHeights) - Math.min(...drawingHeights);
      const sheetSpread = Math.max(...sheetHeights) - Math.min(...sheetHeights);
      expect(drawingSpread, `${label} drawingHeight spread: ${JSON.stringify(samples)}`).toBeLessThanOrEqual(1);
      expect(sheetSpread, `${label} sheetHeight spread: ${JSON.stringify(samples)}`).toBeLessThanOrEqual(1);
      if (checkScroll) {
        const scrolls = samples.map(s => s.contentScrollTop!);
        const scrollSpread = Math.max(...scrolls) - Math.min(...scrolls);
        expect(scrollSpread, `${label} contentScrollTop spread: ${JSON.stringify(samples)}`).toBeLessThanOrEqual(1);
      }
    };

    // 1. Expanded detail sheet with scrollable task content.
    const layoutPoint = await canvasInteractionPoint(page, `crop-layout-region-${layout.id}`);
    await page.touchscreen.tap(layoutPoint.x, layoutPoint.y);
    const sheet = page.getByTestId('graphical-sidebar');
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Bereich vergrößern' }).tap();
    await expect(sheet).toHaveAttribute('data-expanded', 'true');
    const moreTasks = sheet.getByRole('button', { name: /weitere Aufgaben/ });
    if (await moreTasks.isVisible()) {
      await moreTasks.tap();
    }
    const scrollable = await page.evaluate(() => {
      const content = document.querySelector('[data-graphical-sidebar-content]') as HTMLElement | null;
      if (!content) return false;
      content.scrollTop = content.scrollHeight;
      return content.scrollHeight > content.clientHeight && content.scrollTop > 0;
    });
    expect(scrollable).toBe(true);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    const detailSamples = await sampleRange('[data-testid="graphical-sidebar"]', '[data-graphical-sidebar-content]');
    assertSteady('detail sheet', detailSamples, true);

    // 2. Collapse/expand sheet settles cleanly without an intermediate collapse.
    const expandedHeight = detailSamples[0].drawingHeight!;
    await sheet.getByRole('button', { name: 'Bereich verkleinern' }).tap();
    await expect(sheet).toHaveAttribute('data-expanded', 'false');
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const collapsedHeight = await page.evaluate(() => document.querySelector('.konvajs-content')?.getBoundingClientRect().height ?? 0);
    expect(collapsedHeight).toBeGreaterThan(expandedHeight);

    // 3. Keyboard shrinks drawing and restores to small viewport height (700 px, not 756 px).
    await sheet.getByRole('button', { name: 'Bereich vergrößern' }).tap();
    await expect(sheet).toHaveAttribute('data-expanded', 'true');
    await page.setViewportSize({ width: 412, height: 420 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const keyboardHeight = await page.evaluate(() => document.querySelector('.konvajs-content')?.getBoundingClientRect().height ?? 0);
    expect(keyboardHeight).toBeLessThan(expandedHeight);
    await page.setViewportSize({ width: 412, height: 756 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const restoredHeight = await page.evaluate(() => document.querySelector('.konvajs-content')?.getBoundingClientRect().height ?? 0);
    expect(Math.abs(restoredHeight - expandedHeight)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 412, height: 700 });

    // 4. Rotation updates drawing height cleanly.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--graphic-small-viewport-height', '360px');
    });
    await page.setViewportSize({ width: 700, height: 360 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const landscapeHeight = await page.evaluate(() => document.querySelector('.konvajs-content')?.getBoundingClientRect().height ?? 0);
    expect(landscapeHeight).toBeGreaterThanOrEqual(90);
    expect(landscapeHeight).toBeLessThan(expandedHeight);
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--graphic-small-viewport-height', '700px');
    });
    await page.setViewportSize({ width: 412, height: 700 });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

    // 5. Individual plants panel stays steady while scrolling and URL bar moves.
    await sheet.getByRole('button', { name: 'Bereich verkleinern' }).tap();
    await sheet.getByRole('button', { name: 'Pflanzen hinzufügen', exact: true }).tap();
    await expect(page.locator('[data-individual-plants-panel]')).toBeVisible();
    const individualSamples = await sampleRange('[data-individual-plants-panel]');
    assertSteady('individual plants panel', individualSamples);
  });
});
