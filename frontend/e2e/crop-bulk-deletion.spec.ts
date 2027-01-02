import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Crop, CropHistoryEntry, PaginatedResponse } from '../src/api/types';
import { formatCropDisplayName } from '../src/crops/cropDisplay';
import { getCropSpeciesLabel } from '../src/crops/cropHierarchy';
import common from '../src/i18n/locales/de/common.json' with { type: 'json' };
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

test.use({ hasTouch: true });

const selectedLabel = (name: string) => de.library.batchImport.selectNamed.replace('{{name}}', name);
const scopeHeading = (dialog: Locator, name: string) => dialog.getByRole('heading', { name, exact: true });
const affected = (dialog: Locator) => dialog.getByRole('list', { name: de.bulkDelete.affectedList });

async function activeCropIds(page: Page) {
  const rows = await apiRequest<PaginatedResponse<Crop>>(page, 'GET', '/crops/');
  return rows.results.map(crop => crop.id);
}

test('edits an inherited color by keyboard and undoes a selected reset on a phone', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const scenario = `crop-color-phone-${randomUUID().slice(0, 8)}`;
  try {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
    const species = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/crop-species/?page_size=10');
    const general = await apiRequest<Crop>(page, 'POST', '/crops/', {
      name: 'Farbtest', crop_species: species.results[0].id, display_color: '#227744',
    });
    const variety = await apiRequest<Crop>(page, 'POST', '/crops/', {
      name: general.name, crop_species: general.crop_species, variety: 'Farbsorte',
    });
    const detail = `/app/crops?cropId=${variety.id}`;
    await page.goto(`${detail}&action=edit`);
    const editor = page.getByRole('dialog', { name: de.form.editVarietyTitle, exact: true });
    await editor.getByRole('button', { name: de.form.displayColor, exact: true }).press('Enter');
    await expect(editor.getByText(de.form.colorInherited, { exact: true })).toBeVisible();
    await expect(editor.getByText('#227744', { exact: true })).toBeVisible();
    const own = editor.getByRole('button', { name: de.form.colorUseOwn, exact: true });
    await own.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('inherited-color-phone.png'), animations: 'disabled' });
    await own.press('Enter');
    await expect(editor.getByRole('button', { name: de.form.colorReset, exact: true })).toBeFocused();
    await editor.getByRole('button', { name: de.form.save, exact: true }).click();
    const varietyUrl = `/crops/${variety.id}/`;
    await expect.poll(async () => (await apiRequest<Crop>(page, 'GET', varietyUrl)).display_color_override).toBe('#227744');
    await apiRequest(page, 'PATCH', `/crops/${general.id}/`, { display_color: '#993355' });
    await page.goto(detail);
    await expect(page.getByText(`${de.form.colorOwn} · #227744`, { exact: true })).toBeVisible();

    await page.getByRole('button', { name: de.selectCrop, exact: true }).tap();
    const picker = page.getByRole('dialog', { name: de.selectCrop, exact: true });
    await expect(picker.getByRole('option', { name: new RegExp(`^${getCropSpeciesLabel(general)}(,|$)`) })).toBeVisible();
    await expect(picker.getByRole('option', { name: /^Farbsorte(,|$)/ })).toBeVisible();
    await expect(picker.locator('[title$="#993355"], [title$="#227744"]')).toHaveCount(0);
    await picker.screenshot({ path: info.outputPath('culture-navigation-phone.png'), animations: 'disabled' });
    await picker.getByRole('button', { name: de.library.batchImport.selectCultures, exact: true }).tap();
    await expect(picker.getByRole('checkbox', { name: selectedLabel(formatCropDisplayName(general)), exact: true })).toBeVisible();
    await expect(picker.getByRole('checkbox', { name: /Farbsorte/ })).toBeVisible();
    await expect(picker.locator('[title$="#993355"], [title$="#227744"]')).toHaveCount(0);
    await picker.getByRole('textbox', { name: de.searchPlaceholder, exact: true }).fill('Farbsorte');
    await picker.getByRole('checkbox', { name: /Farbsorte/ }).tap();
    await picker.getByRole('button', { name: common.actions.moreActions, exact: true }).tap();
    await page.getByRole('menuitem', { name: de.colorReset.action.replace('{{count}}', '1'), exact: true }).tap();
    const confirmation = page.getByRole('dialog', { name: de.colorReset.confirmTitle, exact: true });
    await expect(confirmation.getByText(de.colorReset.confirm_one.replace('{{count}}', '1'), { exact: true })).toBeVisible();
    await expect(confirmation.getByRole('button', { name: common.actions.cancel, exact: true })).toBeFocused();
    await confirmation.getByRole('button', { name: de.form.colorReset, exact: true }).tap();
    await expect(page.getByTestId('crop-color-reset-undo')).toContainText(de.colorReset.done_one.replace('{{count}}', '1'));
    await expect(page.getByText(`${de.form.colorInherited} · #993355`, { exact: true })).toBeVisible();
    await page.getByTestId('crop-color-reset-undo').getByRole('button', { name: common.actions.undo }).tap();
    await expect(page.getByText(`${de.form.colorOwn} · #227744`, { exact: true })).toBeVisible();
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

async function filterByOrigin(page: Page, label: string) {
  await page.getByRole('button', { name: de.filters.openAdvanced }).click();
  await page.getByRole('combobox', { name: de.bulkDelete.origin.label }).click();
  await page.getByRole('option', { name: label, exact: true }).click();
  await page.keyboard.press('Escape');
}

test('project bulk deletion retains filtered selections, blocks plans and recovers a group', async ({ page, request }, info) => {
  test.setTimeout(100_000);
  const scenario = `crop-bulk-desktop-${randomUUID().slice(0, 12)}`;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
    const general = await apiRequest<Crop>(page, 'POST', '/crops/', { name: 'Manual tomato', display_color: '#227744' });
    const variety = await apiRequest<Crop>(page, 'POST', '/crops/', {
      name: general.name, variety: 'Roma', display_color: '#993355',
    });
    expect(general.display_color).toBe('#227744');
    expect(variety.display_color).toBe('#993355');
    const cherry = await apiRequest<Crop>(page, 'POST', '/crops/', { name: general.name, variety: 'Cherry' });
    const spare = await apiRequest<Crop>(page, 'POST', '/crops/', { name: 'Unselected chard' });
    const solo = await apiRequest<Crop>(page, 'POST', '/crops/', { name: 'Variety-only carrot', variety: 'Solo' });
    await apiRequest(page, 'POST', '/crops/import/apply/', {
      items: [{ name: 'File basil' }], phase: 'crops',
    });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Bulk garden' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { location: location.id, name: 'Bulk field' });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', { field: field.id, name: 'Bulk bed', area_sqm: 12 });
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: '2030-01-01', end_date: '2030-12-31',
    });
    const before = await activeCropIds(page);
    await page.goto('/app/crops');
    const list = page.getByRole('listbox', { name: de.title, exact: true });
    const toggle = page.getByRole('button', { name: de.library.batchImport.selectCultures, exact: true });
    await expect(list.getByRole('checkbox')).toHaveCount(0);
    const generalOption = list.getByRole('option', { name: general.name, exact: true });
    await generalOption.press('ArrowRight');
    await expect(list.getByRole('option', { name: /^Roma\b/ })).toBeVisible();
    await expect(list.locator('[title$="#993355"], [title$="#227744"]')).toHaveCount(0);
    await list.screenshot({ path: info.outputPath('culture-navigation-desktop.png'), animations: 'disabled' });
    await generalOption.press('ArrowLeft');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const selectionList = page.getByRole('list', { name: de.title, exact: true });
    const deleteSelection = page.getByRole('button', { name: common.actions.delete, exact: true });
    const selectionCount = (total: number) => page.getByText(
      (total === 1 ? de.library.batchImport.selectedCount_one : de.library.batchImport.selectedCount_other)
        .replace('{{count}}', String(total)),
      { exact: true },
    );
    await expect(deleteSelection).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Kulturaktionen', exact: true })).toHaveCount(0);
    await expect(selectionList.getByRole('checkbox', { name: /Solo/ })).toHaveCount(0);
    const visibleCount = before.length;
    await page.getByRole('checkbox', {
      name: de.library.batchImport.selectVisible.replace('{{count}}', String(visibleCount)), exact: true,
    }).click();
    await deleteSelection.click();
    const dialog = page.getByRole('dialog', { name: /löschen\?$/ });
    await expect(scopeHeading(dialog, '4 Kulturen und 3 Sorten löschen?')).toBeVisible();
    const includeVarieties = dialog.getByRole('checkbox', { name: de.bulkDelete.deleteVarieties, exact: true });
    await expect(includeVarieties).toHaveCount(0);
    await expect(affected(dialog).getByRole('listitem')).toHaveCount(before.length);
    await dialog.getByRole('button', { name: de.restoreDialog.cancel, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(await activeCropIds(page)).toEqual(before);
    await page.getByRole('checkbox', {
      name: de.library.batchImport.clearVisible.replace('{{count}}', String(visibleCount)), exact: true,
    }).click();

    const generalCheckbox = selectionList.getByRole('checkbox', { name: selectedLabel(general.name), exact: true });
    const generalButton = selectionList.getByRole('button', { name: general.name, exact: true });
    const romaCheckbox = selectionList.getByRole('checkbox', { name: /Roma/ });
    const cherryCheckbox = selectionList.getByRole('checkbox', { name: /Cherry/ });
    const confirm = dialog.getByRole('button', { name: de.bulkDelete.confirm, exact: true });
    await generalCheckbox.focus();
    await page.keyboard.press('Space');
    await expect(generalCheckbox).toBeChecked();
    await expect(selectionCount(3)).toBeVisible();
    await generalButton.press('ArrowRight');
    await expect(romaCheckbox).toBeChecked();
    await expect(cherryCheckbox).toBeChecked();
    await expect(selectionList.locator('[title$="#993355"], [title$="#227744"]')).toHaveCount(0);
    await cherryCheckbox.uncheck();
    await expect(generalCheckbox).toHaveAttribute('aria-checked', 'mixed');
    await expect(selectionCount(1)).toBeVisible();
    await cherryCheckbox.check();
    await expect(generalCheckbox).toHaveAttribute('aria-checked', 'mixed');
    await expect(selectionCount(2)).toBeVisible();
    await generalButton.press('ArrowLeft');
    await expect(romaCheckbox).toHaveCount(0);
    await expect(generalCheckbox).toHaveAttribute('aria-checked', 'mixed');
    await page.screenshot({ path: info.outputPath('collapsed-parent-with-varieties-selected.png'), animations: 'disabled' });
    await deleteSelection.click();
    await expect(scopeHeading(dialog, '2 Sorten löschen?')).toBeVisible();
    await expect(affected(dialog).getByText('Manual tomato (Roma)', { exact: true })).toBeVisible();
    await expect(affected(dialog).getByText('Manual tomato (Cherry)', { exact: true })).toBeVisible();
    const [varietiesDeleted] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/crops/bulk-delete/')),
      confirm.click(),
    ]);
    expect(varietiesDeleted.ok()).toBe(true);
    const varietiesRequest = varietiesDeleted.request().postDataJSON();
    expect(varietiesRequest.delete_varieties).toBe(false);
    expect(new Set(varietiesRequest.crop_ids)).toEqual(new Set([variety.id, cherry.id]));
    expect(await activeCropIds(page)).toEqual(before.filter(id => id !== variety.id && id !== cherry.id));
    const undo = page.getByTestId('bulk-crop-undo-snackbar').getByRole('button', { name: common.actions.undo });
    await undo.click();
    await expect(page.getByText(de.bulkDelete.recoveredCount_other.replace('{{count}}', '2'), { exact: true })).toBeVisible();
    await expect.poll(() => activeCropIds(page)).toEqual(before);
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await generalCheckbox.check();
    await expect(generalCheckbox).toBeChecked();
    await filterByOrigin(page, de.bulkDelete.origin.file_import);
    await expect(selectionList.getByRole('checkbox')).toHaveCount(1);
    await expect(selectionList.getByRole('checkbox', { name: selectedLabel('File basil'), exact: true })).toBeVisible();
    await page.getByRole('checkbox', { name: de.library.batchImport.selectVisible.replace('{{count}}', '1'), exact: true }).click();
    await filterByOrigin(page, de.filters.all);
    await expect(generalCheckbox).toBeChecked();
    await expect(selectionList.getByRole('checkbox', { name: selectedLabel('File basil'), exact: true })).toBeChecked();
    await deleteSelection.click();

    await expect(scopeHeading(dialog, '2 Kulturen und 2 Sorten löschen?')).toBeVisible();
    const tomatoGroup = affected(dialog).getByRole('listitem').filter({ hasText: 'Manual tomato' });
    await expect(tomatoGroup.getByRole('listitem')).toHaveCount(2);
    await expect(includeVarieties).toHaveCount(0);
    await expect(confirm).toBeEnabled();
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      crop: variety.id, bed: bed.id, season: season.id, planting_date: '2030-05-15', area_usage_sqm: 2,
    });
    const [stale] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/crops/bulk-delete/')),
      confirm.click(),
    ]);
    expect(stale.status()).toBe(409);
    expect(await stale.json()).toMatchObject({ blocked_count: 1, skipped_count: 3, deleted_count: 0 });
    expect(await activeCropIds(page)).toEqual(before);
    const refresh = dialog.getByRole('button', { name: de.restoreDialog.preview.refresh, exact: true });
    await refresh.click();
    await expect(dialog.getByText(de.bulkDelete.plantingPlans_one.replace('{{count}}', '1'))).toBeVisible();
    await expect(confirm).toBeDisabled();
    await page.screenshot({ path: info.outputPath('blocked-by-plan.png'), animations: 'disabled' });

    await apiRequest(page, 'DELETE', `/planting-plans/${plan.id}/`);
    await dialog.getByRole('button', { name: de.restoreDialog.cancel, exact: true }).click();
    await deleteSelection.click();
    await expect(confirm).toBeEnabled();
    const [deleted] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/crops/bulk-delete/')),
      confirm.click(),
    ]);
    expect(deleted.status()).toBe(200);
    const batch = await deleted.json() as { batch_id: number; deleted_count: number };
    expect(batch.deleted_count).toBe(4);
    await expect(list.getByText(spare.name, { exact: true })).toBeVisible();
    await expect(list.getByText(general.name, { exact: true })).toHaveCount(0);
    expect(solo.general_crop).not.toBeNull();
    expect((await activeCropIds(page)).sort()).toEqual([spare.id, solo.general_crop!, solo.id].sort());

    const [recovered] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/crops/bulk-delete/undo/')),
      undo.click(),
    ]);
    expect(recovered.status()).toBe(200);
    await expect(list.getByText(general.name, { exact: true })).toBeVisible();
    expect(await activeCropIds(page)).toEqual(before);
    const history = await apiRequest<CropHistoryEntry[]>(page, 'GET', '/history/project/');
    expect(history.filter(entry => entry.batch_id === batch.batch_id)).toHaveLength(1);
    expect(history.filter(entry => entry.batch_operation_type === 'crop_bulk_undelete')).toHaveLength(2);
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

for (const [width, height] of [[375, 800], [800, 375]]) {
  test(`deleting all visible cultures preserves filtered-out cultures at ${width}x${height}`, async ({ page, request }, info) => {
    test.setTimeout(90_000);
    const scenario = `crop-bulk-phone-${width}-${randomUUID().slice(0, 8)}`;
    try {
      await page.setViewportSize({ width, height });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const visible = await apiRequest<Crop>(page, 'POST', '/crops/', { name: 'Visible test herb' });
      const variety = await apiRequest<Crop>(page, 'POST', '/crops/', { name: visible.name, variety: 'Green' });
      const hidden = await apiRequest<Crop>(page, 'POST', '/crops/', { name: 'Hidden test herb' });
      await page.goto('/app/crops');
      await page.getByRole('button', { name: de.selectCrop, exact: true }).click();
      const picker = page.getByRole('dialog', { name: de.selectCrop, exact: true });
      const toggle = picker.getByRole('button', { name: de.library.batchImport.selectCultures, exact: true });
      await toggle.click();
      const input = picker.getByRole('textbox', { name: de.searchPlaceholder, exact: true });
      await input.fill('Visible test herb');
      await expect(picker.getByRole('list', { name: de.title, exact: true }).getByRole('checkbox')).toHaveCount(2);
      const parent = picker.getByRole('checkbox', { name: selectedLabel(visible.name), exact: true });
      const child = picker.getByRole('checkbox', { name: /Green/ });
      await child.tap();
      await expect(parent).toHaveAttribute('aria-checked', 'mixed');
      await page.screenshot({ path: info.outputPath('mobile-selection.png'), animations: 'disabled' });
      await parent.tap();
      await expect(parent).toBeChecked();
      await expect(child).toBeChecked();
      await parent.tap();
      await expect(parent).not.toBeChecked();
      await expect(child).not.toBeChecked();
      await expect(picker.getByRole('button', { name: 'Kulturaktionen', exact: true })).toHaveCount(0);
      await picker.getByRole('checkbox', {
        name: de.library.batchImport.selectVisible.replace('{{count}}', '2'), exact: true,
      }).click();
      await picker.getByRole('button', { name: common.actions.delete, exact: true }).click();
      const dialog = page.getByRole('dialog', { name: /löschen\?$/ });
      await expect(scopeHeading(dialog, '1 Kultur und 1 Sorte löschen?')).toBeVisible();
      for (const name of [visible.name, variety.variety]) {
        await expect(affected(dialog).getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
      }
      await expect(dialog.getByRole('checkbox')).toHaveCount(0);
      const cancel = dialog.getByRole('button', { name: de.restoreDialog.cancel, exact: true });
      await expect(cancel).toBeFocused();
      await cancel.click();
      await expect(dialog).toHaveCount(0);
      expect(await activeCropIds(page)).toEqual(expect.arrayContaining([visible.id, variety.id, hidden.id]));
      await page.getByRole('button', { name: de.selectCrop, exact: true }).click();
      await expect(picker.getByRole('checkbox', { name: selectedLabel(visible.name), exact: true })).toBeChecked();
      await picker.getByRole('button', { name: common.actions.delete, exact: true }).click();
      const confirm = dialog.getByRole('button', { name: de.bulkDelete.confirm, exact: true });
      await expect(confirm).toBeEnabled();
      await page.screenshot({ path: info.outputPath('mobile-delete-selection.png'), animations: 'disabled' });
      await confirm.click();
      await expect(dialog).toHaveCount(0);
      expect(await activeCropIds(page)).toEqual([hidden.id]);
      await expect(picker).toHaveCount(0);
      const undo = page.getByTestId('bulk-crop-undo-snackbar').getByRole('button', { name: common.actions.undo });
      const [recovered] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/crops/bulk-delete/undo/')),
        undo.click(),
      ]);
      expect(recovered.status()).toBe(200);
      expect(await activeCropIds(page)).toHaveLength(3);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
}
