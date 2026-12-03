import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { apiRequest, loginWithDeterministicProject } from './utils';

test('downloads project workbooks and a multi-file CSV archive from project settings', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, 'project-tabular-export', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/crops/', { name: 'Échalote 豆', growth_duration_days: 45, notes: '=example' });
  await page.goto('/app/project-settings#project-export');
  const section = page.locator('#project-export');
  await section.scrollIntoViewIfNeeded();
  await testInfo.attach('project-export-settings', { body: await section.screenshot(), contentType: 'image/png' });
  const formats = section.getByRole('radio');
  await expect(formats).toHaveCount(3);
  await expect(formats.nth(0)).toBeChecked();
  for (const [index, ext] of ['ods', 'xlsx', 'zip'].entries()) {
    await formats.nth(index).check();
    const pending = page.waitForEvent('download');
    await section.getByRole('button', { name: 'Exportieren', exact: true }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(new RegExp(`^Projektdaten_\\d+_\\d{4}-\\d{2}-\\d{2}\\.${ext}$`));
    const path = testInfo.outputPath('project.' + ext);
    await download.saveAs(path);
    const files = unzipSync(await readFile(path));
    if (ext === 'ods') expect(strFromU8(files['content.xml'])).toContain('Échalote 豆');
    if (ext === 'xlsx') expect(strFromU8(files['xl/workbook.xml'])).toContain('Exportübersicht');
    if (ext === 'zip') {
      expect(Object.keys(files)).toHaveLength(26);
      expect(strFromU8(files['Kultur.csv'])).toContain("'=example");
      expect(strFromU8(files['Exportübersicht.csv'])).toContain('project_id');
    }
  }
  await page.reload();
  await expect(formats.nth(2)).toBeChecked();
  await section.getByRole('button', { name: /Versionsverlauf/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
