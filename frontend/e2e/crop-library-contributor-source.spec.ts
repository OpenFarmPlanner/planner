import germanCrops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import { expect, test, type Page } from '@playwright/test';
import {
  apiRequest,
  expectNoHorizontalElementOverflow,
  loginWithDeterministicProject,
  resetE2EScenario,
} from './utils';

// Contributor source flow (#2579, #2629): the optional source in the publish
// dialog and in the sync dialog reaches the stored provenance. The queue and
// live-feed rows for another contributor's source are covered by the backend
// API tests (test_live_crop_library_contributions.py). Functional assertions
// plus layout bounds; the screenshots are review artifacts, not baselines.

const contributor = germanCrops.library.provenance.contributor;
const VIEWPORTS = [
  { width: 375, height: 800 },
  { width: 768, height: 900 },
  { width: 1024, height: 900 },
  { width: 1440, height: 900 },
  { width: 800, height: 375 },
];

interface CropSpecies { id: number; name: string }
interface CropRow { id: number; name: string; source_public_crop: number | null; source_public_version: number | null }
interface Provenance { status: string; sources: Array<{ kind?: string; title: string; url: string }> }
interface PublicEntry { id: number; field_provenance: Record<string, Provenance | undefined> }
async function createApprovedSpecies(page: Page, scenario: string): Promise<CropSpecies> {
  const species = await apiRequest<CropSpecies>(page, 'POST', '/crop-species/', {
    name: `Synthetic source species ${scenario}`,
  });
  await apiRequest(page, 'POST', `/crop-species/${species.id}/approve/`, {
    translations: ['de', 'en', 'fr', 'es', 'it', 'pt', 'nl'].map((language_code) => ({
      language_code, common_name: species.name,
    })),
  });
  return species;
}

test('a source entered while publishing is stored live and the dialog fits every viewport', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const scenario = `library-source-publish-${Date.now()}`;
  try {
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, libraryModerator: true });
    const species = await createApprovedSpecies(page, scenario);
    const crop = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: species.name, variety: '', growth_duration_days: 40, harvest_duration_days: 20,
    });
    await page.goto(`/app/crops?cropId=${crop.id}`);
    await page.getByTestId('crop-detail-publish-action').click();
    const dialog = page.getByRole('dialog', { name: germanCrops.library.publishWizard.title, exact: true });
    const publish = dialog.getByRole('button', { name: germanCrops.library.publishWizard.publishNow, exact: true });
    await expect(publish).toBeEnabled();

    const toggle = dialog.getByTestId('contributor-source-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(dialog.getByText(contributor.sourceQuestion, { exact: true })).toBeVisible();
    for (const label of Object.values(contributor.kinds)) {
      await expect(dialog.getByRole('button', { name: label, exact: true, pressed: false })).toBeVisible();
    }

    await dialog.getByRole('button', { name: contributor.kinds.reference, exact: true }).click();
    await expect(dialog.getByLabel(contributor.titleLabel, { exact: true })).toHaveAttribute(
      'placeholder', contributor.titlePlaceholders.reference,
    );
    await expect(dialog.getByLabel(contributor.urlLabel, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: contributor.kinds.community, exact: true }).click();
    await expect(dialog.getByLabel(contributor.urlLabel, { exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: contributor.addSpecific, exact: true }).click();
    const block = dialog.getByTestId('contributor-source-specific');
    await block.getByRole('button', { name: contributor.kinds.seed_supplier, exact: true }).click();
    await expect(publish).toBeEnabled();
    await publish.click();
    await expect(dialog.getByText(contributor.specificNeedsGroups, { exact: true })).toBeVisible();
    await expect(dialog.getByRole('group', { name: contributor.appliesTo, exact: true })).toHaveAttribute('aria-invalid', 'true');
    await expect(dialog.getByRole('checkbox', { name: germanCrops.library.publishConfirm.acceptLicense, exact: true })).toHaveCount(0);
    await dialog.getByRole('group', { name: contributor.appliesTo, exact: true })
      .getByRole('button', { name: /Erntedauer/ }).click();
    await expect(dialog.getByText(contributor.specificNeedsGroups, { exact: true })).toHaveCount(0);
    await expect(publish).toBeEnabled();

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await expectNoHorizontalElementOverflow(dialog);
      await expect(toggle).toBeVisible();
      await block.scrollIntoViewIfNeeded();
      await expect(block).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`publish-source-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    await publish.click();
    const consent = dialog.getByRole('checkbox', { name: germanCrops.library.publishConfirm.acceptLicense, exact: true });
    await expect(consent).toBeVisible();
    await consent.check();
    await publish.click();
    await expect(dialog).toBeHidden();

    const published = await apiRequest<CropRow>(page, 'GET', `/crops/${crop.id}/`);
    expect(published.source_public_crop).not.toBeNull();
    const entry = await apiRequest<PublicEntry>(page, 'GET', `/public-crops/${published.source_public_crop}/`);
    expect(entry.field_provenance.growth_duration_pre_cultivation_days?.sources[0]).toMatchObject({ kind: 'community', title: '', url: '' });
    expect(entry.field_provenance.harvest_duration_days?.sources[0]).toMatchObject({ kind: 'seed_supplier' });
    expect(entry.field_provenance.growth_duration_pre_cultivation_days?.status).toBe('community');
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test('a source entered while syncing a linked crop is stored with the shared value', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const scenario = `library-source-sync-${Date.now()}`;
  try {
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, libraryModerator: true });
    const species = await createApprovedSpecies(page, scenario);
    const crop = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name: species.name, variety: '', growth_duration_days: 40, harvest_duration_days: 20,
    });
    await apiRequest(page, 'POST', `/crops/${crop.id}/publish-public/`, {
      accepted_public_library_terms: true, crop_species_id: species.id,
      publish_as_general: true, original_language_code: 'de',
    });
    await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { thousand_kernel_weight_g: 4.2 });

    await page.goto(`/app/crops?cropId=${crop.id}`);
    await page.getByTestId('crop-detail-publish-action').click();
    const dialog = page.getByRole('dialog', { name: germanCrops.library.libraryAction.pushUpdate, exact: true });
    await dialog.getByRole('button', { name: germanCrops.library.sync.allShare, exact: true }).click();
    await dialog.getByTestId('contributor-source-toggle').click();
    await dialog.getByRole('button', { name: contributor.kinds.reference, exact: true }).click();
    await dialog.getByLabel(contributor.urlLabel, { exact: true }).fill('https://example.org/guide');
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await expectNoHorizontalElementOverflow(dialog);
      await page.screenshot({ path: testInfo.outputPath(`sync-source-${viewport.width}x${viewport.height}.png`), animations: 'disabled' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await dialog.getByRole('button', { name: germanCrops.library.publishWizard.contribute, exact: true }).click();
    await expect(dialog).toBeHidden();

    const linked = await apiRequest<CropRow>(page, 'GET', `/crops/${crop.id}/`);
    const entryId = linked.source_public_crop as number;
    const entry = await apiRequest<PublicEntry>(page, 'GET', `/public-crops/${entryId}/`);
    expect(entry.field_provenance.thousand_kernel_weight_g?.sources[0]).toMatchObject({
      kind: 'reference', title: '', url: 'https://example.org/guide',
    });
  } finally {
    await resetE2EScenario(request, scenario);
  }
});
