import { test, expect, type CDPSession, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('Expected a visible crop control');
  return bounds;
}

async function drag(page: Page, touch: CDPSession | undefined, target: Locator, dx: number, dy: number, offset = 0) {
  const bounds = await box(target);
  const x = Math.round(bounds.x + bounds.width / 2 + offset);
  const y = Math.round(bounds.y + bounds.height / 2 + offset);
  if (touch) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  }
}

for (const touch of [true, false]) {
  const input = touch ? 'touch' : 'mouse';
  test.describe(input, () => {
    test.use({ hasTouch: touch, isMobile: touch, viewport: touch ? { width: 375, height: 800 } : { width: 1440, height: 900 } });
    test('resizes all boundaries, moves and saves the intended selection', async ({ page, request }) => {
      const scenario = 'notes-image-crop-' + input;
      try {
        await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
        const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
        const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Foto-Test' });
        const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', { crop: crop.id, season: season.id });
        const path = `/notes/${plan.id}/attachments/`;
        await page.goto('/app/anbauplaene/' + plan.id);
        await page.getByRole('button', { name: 'Notiz oder Foto hinzufügen' }).click();
        const png = await page.evaluate(() => {
          const canvas = document.createElement('canvas');
          canvas.width = 800;
          canvas.height = 600;
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = '#206040';
          ctx.fillRect(0, 0, 400, 600);
          ctx.fillStyle = '#f0d080';
          ctx.fillRect(400, 0, 400, 600);
          return canvas.toDataURL('image/png').split(',')[1];
        });
        const upload = () => page.locator('input[type=file]:not([capture])').setInputFiles({
          name: 'crop.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
        });
        await upload();
        const stage = page.getByTestId('crop-stage');
        const dialog = page.getByRole('dialog').filter({ has: stage });
        const handle = (name: string) => stage.getByTestId('crop-handle-' + name);
        const selection = stage.getByTestId('crop-selection');
        const reset = dialog.getByRole('button', { name: 'Zurücksetzen' });
        const session = touch ? await page.context().newCDPSession(page) : undefined;
        await expect(selection).toBeVisible();

        if (touch) {
          await page.setViewportSize({ width: 320, height: 700 });
          const buttons = await dialog.getByRole('button').all();
          const areas = await Promise.all(buttons.map(box));
          for (const [i, a] of areas.entries()) {
            expect(a.height).toBeGreaterThanOrEqual(44);
            expect(a.x).toBeGreaterThanOrEqual(0);
            expect(a.x + a.width).toBeLessThanOrEqual(320);
            for (const b of areas.slice(i + 1)) {
              expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y).toBe(true);
            }
          }
          await page.setViewportSize({ width: 375, height: 800 });
        }
        const scroll = () => stage.evaluate(element => {
          const positions = [window.scrollY];
          for (let node: HTMLElement | null = element; node; node = node.parentElement) positions.push(node.scrollTop);
          return positions;
        });
        const initialScroll = await scroll();

        // All eight targets start inside the image even before the first resize.
        for (const side of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
          const image = await box(stage);
          const target = await box(handle(side));
          if (touch) {
            expect(target.width).toBeGreaterThanOrEqual(44);
            expect(target.height).toBeGreaterThanOrEqual(44);
          }
          expect(target.x).toBeGreaterThanOrEqual(image.x - 0.1);
          expect(target.y).toBeGreaterThanOrEqual(image.y - 0.1);
          expect(target.x + target.width).toBeLessThanOrEqual(image.x + image.width + 0.1);
          expect(target.y + target.height).toBeLessThanOrEqual(image.y + image.height + 0.1);
          const dx = side.includes('w') ? 18 : side.includes('e') ? -18 : 0;
          const dy = side.includes('n') ? 16 : side.includes('s') ? -16 : 0;
          await drag(page, session, handle(side), dx, dy);
          const rect = await box(selection);
          expect(rect.x - image.x).toBeCloseTo(Math.max(0, dx), 0);
          expect(rect.y - image.y).toBeCloseTo(Math.max(0, dy), 0);
          expect(image.width - rect.width).toBeCloseTo(Math.abs(dx), 0);
          expect(image.height - rect.height).toBeCloseTo(Math.abs(dy), 0);
          await reset.click();
        }

        expect(await scroll()).toEqual(initialScroll);
        const full = await box(stage);
        await drag(page, session, handle('se'), -Math.ceil(full.width), -Math.ceil(full.height));
        const small = await box(selection);
        expect(small.width).toBeCloseTo(24, 0);
        expect(small.height).toBeCloseTo(24, 0);
        if (touch) {
          const large = page.getByTestId('crop-large-handles');
          await expect(large).toBeVisible();
          const control = (mode: string) => large.locator(`[data-crop-mode="${mode}"]`);
          for (const cell of await large.locator('[data-crop-mode]').all()) {
            const target = await box(cell);
            expect(target.width).toBeGreaterThanOrEqual(44);
            expect(target.height).toBeGreaterThanOrEqual(44);
          }
          // Grab away from the target centers with a fingertip. Cross most of the photo,
          // then resize at its far boundary and come back without losing the full-image view.
          await drag(page, session, control('move'), Math.floor(full.width), 0, -14);
          let atEdge = await box(selection);
          expect(atEdge.x + atEdge.width).toBeCloseTo(full.x + full.width, 0);
          await drag(page, session, control('w'), -20, 0, 14);
          atEdge = await box(selection);
          expect(atEdge.width).toBeCloseTo(44, 0);
          await drag(page, session, control('move'), -Math.ceil(full.width), 0, 12);
          expect((await box(selection)).x).toBeCloseTo(full.x, 0);
        } else {
          await drag(page, session, handle('move'), 9, 8);
          expect((await box(selection)).x).toBeCloseTo(small.x + 9, 0);
        }
        // Start in the dimmed center and drag past both image boundaries.
        await drag(page, session, stage, Math.ceil(full.width), Math.ceil(full.height));
        const drawn = await box(selection);
        expect(drawn.x).toBeCloseTo(Math.round(full.x + full.width / 2), 0);
        expect(drawn.y).toBeCloseTo(Math.round(full.y + full.height / 2), 0);
        expect(drawn.x + drawn.width).toBeCloseTo(full.x + full.width, 0);
        expect(drawn.y + drawn.height).toBeCloseTo(full.y + full.height, 0);
        await reset.click();
        await drag(page, session, handle('nw'), 44, 35);
        await drag(page, session, handle('se'), -52, -40);
        let selected = await box(selection);
        await drag(page, session, handle('move'), 9, 12);
        const moved = await box(selection);
        expect(moved.x - selected.x).toBeCloseTo(9, 0);
        expect(moved.y - selected.y).toBeCloseTo(12, 0);
        expect(moved.width).toBeCloseTo(selected.width, 0);
        expect(moved.height).toBeCloseTo(selected.height, 0);
        let image = await box(stage);
        const widthFraction = moved.width / image.width;
        const heightFraction = moved.height / image.height;
        if (touch) {
          await page.setViewportSize({ width: 800, height: 375 });
          image = await box(stage);
          selected = await box(selection);
          expect(selected.width / image.width).toBeCloseTo(widthFraction, 3);
          expect(selected.height / image.height).toBeCloseTo(heightFraction, 3);
          await drag(page, session, handle('e'), -14, 0);
          expect((await box(selection)).width).toBeCloseTo(selected.width - 14, 0);
        } else {
          await stage.focus();
          await stage.press('Shift+ArrowLeft');
          expect((await box(selection)).width).toBeCloseTo(moved.width - 1, 0);
        }
        selected = await box(selection);
        const saved = page.waitForResponse(r => r.url().endsWith(path) && r.request().method() === 'POST');
        await dialog.getByRole('button', { name: 'Speichern' }).click();
        expect((await saved).status()).toBe(201);
        await expect(stage).toHaveCount(0);
        const files = await apiRequest<{ width: number; height: number; image_url: string }[]>(page, 'GET', path);
        expect(files).toHaveLength(1);
        expect(Math.abs(files[0].width - selected.width / image.width * 800)).toBeLessThan(1);
        expect(Math.abs(files[0].height - selected.height / image.height * 600)).toBeLessThan(1);
        // Locate the synthetic image's green/yellow boundary in the stored crop.
        const media = await request.get(new URL(files[0].image_url).pathname);
        expect(media.ok()).toBe(true);
        const firstYellow = await page.evaluate(async base64 => {
          const img = new Image();
          img.src = 'data:image/webp;base64,' + base64;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = 1;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(img, 0, 0);
          const pixels = ctx.getImageData(0, 0, img.width, 1).data;
          for (let x = 0; x < img.width; x++) if (pixels[x * 4] > 128) return x;
          return -1;
        }, (await media.body()).toString('base64'));
        expect(Math.abs(firstYellow - (400 - (selected.x - image.x) / image.width * 800))).toBeLessThan(2);
        await upload();
        await drag(page, session, handle('sw'), 18, -16);
        await dialog.getByRole('button', { name: 'Abbrechen' }).click();
        await expect(stage).toHaveCount(0);
        expect(await apiRequest(page, 'GET', path)).toHaveLength(1);
      } finally {
        await resetE2EScenario(request, scenario);
      }
    });
  });
}

for (const viewport of [{ width: 375, height: 800 }, { width: 1440, height: 900 }]) {
  test(`names the plan and keeps photo thumbnails in their tiles at ${viewport.width}px`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    const scenario = 'notes-photo-row-' + viewport.width;
    try {
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const year = new Date().getFullYear();
      const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
        start_date: `${year}-01-01`, end_date: `${year}-12-31`,
      });
      const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Rhabarber' });
      const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hof' });
      const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
        name: 'Nord', location: location.id, length_m: 10, width_m: 10,
      });
      const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
        name: 'Beet 1', field: field.id, length_m: 5, width_m: 1,
      });
      await apiRequest(page, 'POST', '/planting-plans/', {
        crop: crop.id, season: season.id, bed: bed.id, planting_date: `${year}-05-10`,
      });
      await page.goto('/app/planting-plans');
      if (viewport.width < 900) {
        await page.getByRole('button', { name: 'Details anzeigen' }).click();
        await page.getByRole('button', { name: 'Notizen und Fotos öffnen' }).click();
      } else {
        await expect(page.getByRole('gridcell', { name: 'Rhabarber' })).toBeVisible();
        await page.locator('.MuiDataGrid-virtualScroller').evaluate(scroller => { scroller.scrollLeft = scroller.scrollWidth; });
        await page.getByRole('row').locator('[data-field="notes"]').last().getByRole('button').first().click();
      }
      await expect(page.getByRole('heading', { name: 'Notizen und Fotos – Rhabarber' })).toBeVisible();

      const photos = page.getByRole('img', { name: 'Anhang' });
      const addPhoto = async (width: number, height: number) => {
        const png = await page.evaluate(([w, h]) => {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = '#206040';
          ctx.fillRect(0, 0, w, h);
          return canvas.toDataURL('image/png').split(',')[1];
        }, [width, height]);
        const count = await photos.count();
        await page.locator('input[type=file]:not([capture])').setInputFiles({
          name: `photo-${count}.png`, mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
        });
        const cropDialog = page.getByRole('dialog').filter({ has: page.getByTestId('crop-stage') });
        await cropDialog.getByRole('button', { name: 'Speichern' }).click();
        await expect(cropDialog).toBeHidden();
        await expect(photos).toHaveCount(count + 1);
      };
      const row = page.locator('ul').filter({ has: photos });
      const measure = () => row.evaluate(list => ({
        scrolls: list.scrollHeight > list.clientHeight || list.scrollWidth > list.clientWidth,
        tiles: [...list.querySelectorAll('li')].map(tile => {
          const image = tile.querySelector('img')!.getBoundingClientRect();
          const bounds = tile.getBoundingClientRect();
          return { overflow: Math.max(image.height - bounds.height, image.width - bounds.width),
            height: Math.round(image.height), width: Math.round(image.width) };
        }),
      }));

      for (const [index, [width, height]] of [[800, 500], [500, 800], [900, 450], [450, 900]].entries()) {
        await addPhoto(width, height);
        await expect.poll(() => photos.evaluateAll(all => all.every(image => (image as HTMLImageElement).complete))).toBe(true);
        const layout = await measure();
        expect(layout.scrolls).toBe(false);
        expect(layout.tiles).toHaveLength(index + 1);
        for (const tile of layout.tiles) expect(tile.overflow).toBeLessThanOrEqual(0.5);
        expect(new Set(layout.tiles.map(tile => `${tile.width}x${tile.height}`)).size).toBe(1);
      }
      await addPhoto(800, 500);
      await photos.last().scrollIntoViewIfNeeded();
      await expect(photos.last()).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath(`photo-row-${viewport.width}.png`) });
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
}
