import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cropAPI, publicCropAPI } from '../api/api';
import type { PublicCrop, PublicCropSyncFieldChange } from '../api/types';
import {
  batchImportSection, buildBatchImportPlan, loadBatchImportPreview, needsOwnReview, toBatchImportComparedFields,
  withoutValueSelection, withReview, withRowAction, withValueSelection,
  type BatchImportChoice,
} from '../crop-library/batchImport';
import { testMeasurements } from './helpers/measurements';

vi.mock('../api/api', () => ({
  cropAPI: { publicSyncPreview: vi.fn() },
  publicCropAPI: { importPreview: vi.fn(), listAll: vi.fn() },
}));

const fresh = { id: 1, name: 'Tomato', crop_species: 1, version: 3 } as PublicCrop;
const matched = { id: 2, name: 'Chard', crop_species: 2, version: 4 } as PublicCrop;
const linked = {
  id: 3, name: 'Carrot', crop_species: 3, version: 5,
  project_import_status: { crop_id: 21, crop_name: 'Carrot', is_up_to_date: true, is_modified_from_source: false },
} as PublicCrop;
const ambiguous = { id: 4, name: 'Lettuce', crop_species: 4, version: 1 } as PublicCrop;
const unsafe = { id: 5, name: 'Kale', crop_species: 5, version: 1 } as PublicCrop;
const variety = { ...fresh, id: 6, variety: 'Roma' };
const linkedVariety = { ...variety, id: 7, crop_species: linked.crop_species };
const ambiguousVariety = { ...variety, id: 8, crop_species: ambiguous.crop_species };
const candidate = { id: 20, name: matched.name, variety: '', source_public_crop: null, species_match: true };
const defaultLink = (crop: PublicCrop) => ({ public_crop_id: crop.id, base_version: crop.version, link_to_library: true });
const syncResponse = (crop: PublicCrop, changes: PublicCropSyncFieldChange[]) => ({
  data: {
    public_crop_id: crop.id, public_version: crop.version, crop_updated_at: '2026-11-21T09:00:00+00:00',
    requires_moderation: false, changes,
  },
}) as Awaited<ReturnType<typeof cropAPI.publicSyncPreview>>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(publicCropAPI.listAll).mockResolvedValue({
    results: [fresh, matched, linked, ambiguous, unsafe, variety, linkedVariety, ambiguousVariety],
  } as Awaited<ReturnType<typeof publicCropAPI.listAll>>);
  vi.mocked(publicCropAPI.importPreview).mockImplementation(async id => ({
    data: { candidates: id === matched.id || id === unsafe.id ? [candidate]
      : id === ambiguous.id ? [candidate, { ...candidate, id: 22 }] : [] },
  }) as Awaited<ReturnType<typeof publicCropAPI.importPreview>>);
  vi.mocked(cropAPI.publicSyncPreview).mockImplementation(async (_id, publicId) => publicId === unsafe.id
    ? syncResponse(unsafe, [{ field: 'name', local_value: 'Local name', public_value: 'Kale', pushable: false }])
    : syncResponse(matched, [
      { field: 'growth_duration_days', local_value: 95, public_value: 78, pushable: true, pinnable: true },
      { field: 'notes', local_value: 'Private', public_value: 'Shared', pushable: false, pinnable: true, pinned: true },
      { field: 'harvest_duration_days', local_value: null, public_value: 20, pushable: false },
    ]));
});

describe('public library batch defaults', () => {
  it('links fresh and unique safe matches, protects pinned fields, and excludes unresolved parents and their varieties', async () => {
    const progress = vi.fn();
    const preview = await loadBatchImportPreview([fresh, matched, linked, ambiguous, unsafe], true, vi.fn(), progress, testMeasurements());
    const plan = buildBatchImportPlan(preview, new Map(), 'link');
    expect(plan.groups).toEqual([
      { parent_id: fresh.id, decisions: [defaultLink(fresh), defaultLink(variety)] },
      { parent_id: matched.id, decisions: [{
        ...defaultLink(matched), target_id: candidate.id, expected_updated_at: '2026-11-21T09:00:00+00:00',
        pull_fields: ['harvest_duration_days'], pin_fields: ['growth_duration_days', 'notes'],
      }] },
      { parent_id: linked.id, decisions: [defaultLink(linked), defaultLink(linkedVariety)] },
    ]);
    expect(plan).toMatchObject({ ready: 4, needsReview: 3, skipped: [linked.id] });
    expect(plan.rows[1][0]).toMatchObject({ status: 'ready', differences: 3 });
    expect(plan.rows[3][1]).toMatchObject({ status: 'needsReview', parentBlocked: true, decision: null });
    expect(plan.rows[4][0]).toMatchObject({ status: 'needsReview', differences: 1, decision: null });
    expect(cropAPI.publicSyncPreview).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenLastCalledWith(8);
  });

  it('honors individual copy and skip decisions when the batch default changes', async () => {
    const preview = await loadBatchImportPreview([fresh, matched, ambiguous], true, vi.fn(), vi.fn(), testMeasurements());
    const copy = { ...defaultLink(fresh), link_to_library: false };
    const [freshEntry] = preview.groups[0];
    const [ambiguousEntry] = preview.groups[2];
    const choices = new Map<number, BatchImportChoice>([
      [fresh.id, withRowAction(undefined, freshEntry, 'copy', preview.id)],
      [ambiguous.id, withRowAction(undefined, ambiguousEntry, 'skip', preview.id)],
    ]);
    const plan = buildBatchImportPlan(preview, choices, 'skip');
    expect(plan.groups).toEqual([{ parent_id: fresh.id, decisions: [copy] }]);
    expect(plan.skipped).toEqual([variety.id, matched.id, ambiguous.id, ambiguousVariety.id]);
    expect(buildBatchImportPlan(preview, choices, 'link').groups[0].decisions).toEqual([copy, defaultLink(variety)]);
  });

  it('rechecks a retained choice against the refreshed local target, even when the public version stays the same', async () => {
    const preview = await loadBatchImportPreview([matched], true, vi.fn(), vi.fn(), testMeasurements());
    const decision = { ...preview.groups[0][0].defaultDecision!, link_to_library: false, pin_fields: [] };
    const choices = new Map<number, BatchImportChoice>([
      [matched.id, withRowAction(undefined, preview.groups[0][0], 'copy', preview.id)],
    ]);
    const unchanged = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    expect(buildBatchImportPlan(unchanged, choices, 'link').groups[0].decisions).toEqual([decision]);

    const updated = syncResponse(matched, []);
    updated.data.crop_updated_at = '2026-11-21T10:00:00+00:00';
    vi.mocked(cropAPI.publicSyncPreview).mockResolvedValueOnce(updated);
    const refreshed = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    const plan = buildBatchImportPlan(refreshed, choices, 'link');
    expect(plan).toMatchObject({ groups: [], ready: 0, needsReview: 1 });
    expect(plan.rows[0][0]).toMatchObject({ decision: null, reviewDecision: { link_to_library: false, target_id: candidate.id } });
  });

  it('does not reapply a stale explicit decision or write a linked-only group', async () => {
    const preview = await loadBatchImportPreview([fresh, linked], false, vi.fn(), vi.fn(), testMeasurements());
    const choices = new Map<number, BatchImportChoice>([
      [fresh.id, { action: { value: 'copy', basis: { previewId: Symbol(), baseVersion: 1, target: null } } }],
    ]);
    const plan = buildBatchImportPlan(preview, choices, 'link');
    expect(plan).toMatchObject({ groups: [], ready: 0, needsReview: 1, skipped: [linked.id] });
    choices.set(fresh.id, { ...withRowAction(undefined, preview.groups[0][0], 'link', preview.id), reviewAgain: true });
    expect(buildBatchImportPlan(preview, choices, 'link').groups).toEqual([]);
  });

  it('describes what happens to the values of a matched entry and follows the batch default', async () => {
    const preview = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    const [entry] = preview.groups[0];
    expect(entry.comparedFields).toEqual([
      { field: 'growth_duration_days', localEmpty: false, pinnable: true, canonicalName: false },
      { field: 'notes', localEmpty: false, pinnable: true, canonicalName: false },
      { field: 'harvest_duration_days', localEmpty: true, pinnable: false, canonicalName: false },
    ]);
    const link = buildBatchImportPlan(preview, new Map(), 'link').rows[0][0];
    expect(link).toMatchObject({ status: 'ready', action: 'link', valueResult: { filled: 1, kept: 2, replaced: 0 } });
    const copy = buildBatchImportPlan(preview, new Map(), 'copy').rows[0][0];
    expect(copy).toMatchObject({ status: 'ready', action: 'copy', valueResult: { filled: 1, kept: 2, replaced: 0 } });
    expect(copy.decision).toEqual({
      ...link.decision, link_to_library: false, pull_fields: ['harvest_duration_days'], pin_fields: [],
    });
    expect(copy.reviewDecision).toEqual(copy.decision);
    const skipped = buildBatchImportPlan(preview, new Map(), 'skip').rows[0][0];
    expect(skipped).toMatchObject({ status: 'skipped', action: 'skip', decision: null, valueResult: null });
    expect(skipped.reviewDecision).toEqual(link.decision);
  });

  it('counts a library value chosen for a filled field as replaced', async () => {
    const preview = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    const decision = {
      ...preview.groups[0][0].defaultDecision!, pull_fields: ['growth_duration_days', 'harvest_duration_days'],
      pin_fields: ['notes'],
    };
    const choice = withReview(decision, preview.groups[0][0].comparedFields, preview.id);
    const row = buildBatchImportPlan(preview, new Map([[matched.id, choice]]), 'copy').rows[0][0];
    expect(row.valueResult).toEqual({ filled: 1, kept: 1, replaced: 1 });
  });

  it('keeps entries that need review in review for every batch default', async () => {
    const preview = await loadBatchImportPreview([ambiguous, unsafe], false, vi.fn(), vi.fn(), testMeasurements());
    for (const action of ['link', 'copy'] as const) {
      const plan = buildBatchImportPlan(preview, new Map(), action);
      expect(plan).toMatchObject({ groups: [], ready: 0, needsReview: 2 });
      expect(plan.rows.flat().every(row => row.action === null)).toBe(true);
    }
  });

  it('plans new entries from the batch default and from individual row selections', async () => {
    const preview = await loadBatchImportPreview([fresh], true, vi.fn(), vi.fn(), testMeasurements());
    const [parentEntry, varietyEntry] = preview.groups[0];
    expect(parentEntry.candidates).toEqual([]);
    expect(buildBatchImportPlan(preview, new Map(), 'copy').groups).toEqual([{
      parent_id: fresh.id, decisions: [{ ...defaultLink(fresh), link_to_library: false }, { ...defaultLink(variety), link_to_library: false }],
    }]);
    const choices = new Map<number, BatchImportChoice>([
      [fresh.id, withRowAction(undefined, parentEntry, 'link', preview.id)],
      [variety.id, withRowAction(undefined, varietyEntry, 'copy', preview.id)],
    ]);
    const plan = buildBatchImportPlan(preview, choices, 'skip');
    expect(plan.groups).toEqual([{
      parent_id: fresh.id, decisions: [defaultLink(fresh), { ...defaultLink(variety), link_to_library: false }],
    }]);
    expect(plan).toMatchObject({ ready: 2, skipped: [] });
    expect(plan.rows[0].map(row => row.action)).toEqual(['link', 'copy']);
  });

  it('blocks varieties when the new parent is skipped and frees them when an import action is selected again', async () => {
    const preview = await loadBatchImportPreview([fresh], true, vi.fn(), vi.fn(), testMeasurements());
    const [parentEntry] = preview.groups[0];
    const skipParent = new Map<number, BatchImportChoice>([[fresh.id, withRowAction(undefined, parentEntry, 'skip', preview.id)]]);
    const blocked = buildBatchImportPlan(preview, skipParent, 'link');
    expect(blocked.groups).toEqual([]);
    expect(blocked.rows[0][1]).toMatchObject({ parentBlocked: true, status: 'skipped', action: null });
    expect(blocked.skipped).toEqual([fresh.id, variety.id]);
    skipParent.set(fresh.id, withRowAction(undefined, parentEntry, 'copy', preview.id));
    const freed = buildBatchImportPlan(preview, skipParent, 'link');
    expect(freed.rows[0][1]).toMatchObject({ parentBlocked: false, status: 'ready', action: 'link' });
    expect(freed.groups[0].decisions).toHaveLength(2);
  });

  it('computes the value result of a row resolved through Prüfen in copy, link and replace flows (#2725)', async () => {
    const preview = await loadBatchImportPreview([ambiguous], false, vi.fn(), vi.fn(), testMeasurements());
    const [entry] = preview.groups[0];
    expect(entry.comparedFields).toEqual([]);
    const fields = toBatchImportComparedFields([
      { field: 'propagation_duration_days', local_value: null },
      { field: 'yield_per_sqm', local_value: '' },
      { field: 'growth_duration_days', local_value: 65, pinnable: true },
      { field: 'harvest_duration_days', local_value: 21, pinnable: true },
      { field: 'row_spacing_m', local_value: 0.45, pinnable: true },
    ]);
    const base = {
      public_crop_id: ambiguous.id,
      base_version: ambiguous.version,
      target_id: 20,
      expected_updated_at: '2026-11-21T09:00:00+00:00',
    };
    const rowFor = (decision: Parameters<typeof withReview>[0]) => buildBatchImportPlan(
      preview, new Map([[ambiguous.id, withReview(decision, fields, preview.id)]]), 'link',
    ).rows[0][0];

    expect(rowFor({ ...base, link_to_library: false, pull_fields: ['propagation_duration_days', 'yield_per_sqm'], pin_fields: [] }))
      .toMatchObject({
        status: 'ready', action: 'copy', reviewed: true, valuesSelectable: false,
        valueResult: { filled: 2, kept: 3, replaced: 0 },
      });
    expect(rowFor({
      ...base, link_to_library: true, pull_fields: ['propagation_duration_days', 'yield_per_sqm'],
      pin_fields: ['growth_duration_days', 'harvest_duration_days', 'row_spacing_m'],
    })).toMatchObject({ status: 'ready', action: 'link', valueResult: { filled: 2, kept: 3, replaced: 0 } });
    expect(rowFor({
      ...base, link_to_library: true,
      pull_fields: ['propagation_duration_days', 'yield_per_sqm', 'growth_duration_days'],
      pin_fields: ['harvest_duration_days', 'row_spacing_m'],
    })).toMatchObject({ status: 'ready', action: 'link', valueResult: { filled: 2, kept: 2, replaced: 1 } });
  });

  it('follows the target chosen in Prüfen and has no value result for identical targets or new crops (#2725)', async () => {
    const preview = await loadBatchImportPreview([ambiguous], false, vi.fn(), vi.fn(), testMeasurements());
    const decision = {
      public_crop_id: ambiguous.id, base_version: ambiguous.version, link_to_library: true, target_id: 22,
      expected_updated_at: '2026-11-21T09:00:00+00:00', pull_fields: ['propagation_duration_days'], pin_fields: [],
    };
    const rowFor = (choice: BatchImportChoice) => buildBatchImportPlan(preview, new Map([[ambiguous.id, choice]]), 'link').rows[0][0];

    const fields = toBatchImportComparedFields([{ field: 'propagation_duration_days', local_value: null }]);
    expect(rowFor(withReview(decision, fields, preview.id)))
      .toMatchObject({ status: 'ready', valueResult: { filled: 1, kept: 0, replaced: 0 } });
    expect(rowFor(withReview({ ...decision, pull_fields: [] }, [], preview.id)))
      .toMatchObject({ status: 'ready', valueResult: null, decision: { target_id: 22 } });
    const created = withReview(
      { public_crop_id: ambiguous.id, base_version: ambiguous.version, link_to_library: true, mode: 'new' }, [], preview.id,
    );
    expect(rowFor(created)).toMatchObject({ status: 'ready', valueResult: null, decision: { mode: 'new' } });
  });

  it('stores the row action and the value selection independently (#2922)', async () => {
    const preview = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    const [entry] = preview.groups[0];
    const values = {
      target: entry.targetSnapshot!, publicVersion: matched.version, fields: entry.comparedFields,
      libraryFields: ['growth_duration_days', 'harvest_duration_days'],
    };
    const own = withValueSelection(undefined, values, 'link', preview.id);
    const rowFor = (choice: BatchImportChoice, defaultAction: 'link' | 'copy' | 'skip' = 'link', data = preview) => (
      buildBatchImportPlan(data, new Map([[matched.id, choice]]), defaultAction).rows[0][0]
    );

    // Values alone follow "Standardaktion", including "Überspringen", and come back with it.
    expect(rowFor(own)).toMatchObject({
      status: 'ready', action: 'link', ownValues: true, valueResult: { filled: 1, kept: 1, replaced: 1 },
      decision: { pull_fields: ['growth_duration_days', 'harvest_duration_days'], pin_fields: ['notes'] },
    });
    expect(rowFor(own, 'copy').decision).toMatchObject({
      link_to_library: false, pull_fields: ['growth_duration_days', 'harvest_duration_days'], pin_fields: [],
    });
    expect(rowFor(own, 'skip')).toMatchObject({ status: 'skipped', action: 'skip', ownValues: false });

    const skipped = withRowAction(own, entry, 'skip', preview.id);
    expect(rowFor(skipped)).toMatchObject({ status: 'skipped' });
    expect(rowFor(withRowAction(skipped, entry, 'copy', preview.id))).toMatchObject({
      status: 'ready', action: 'copy', ownValues: true, valueResult: { filled: 1, kept: 1, replaced: 1 },
    });

    const reset = withoutValueSelection(withRowAction(own, entry, 'copy', preview.id))!;
    expect(rowFor(reset)).toMatchObject({ action: 'copy', ownValues: false, valueResult: { filled: 1, kept: 2, replaced: 0 } });
    expect(withoutValueSelection(own)).toBeNull();

    const refreshed = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    expect(rowFor(own, 'link', refreshed)).toMatchObject({ status: 'ready', ownValues: true });
    const changed = syncResponse(matched, []);
    changed.data.crop_updated_at = '2026-11-21T10:00:00+00:00';
    vi.mocked(cropAPI.publicSyncPreview).mockResolvedValueOnce(changed);
    const stale = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    expect(rowFor(own, 'link', stale)).toMatchObject({ status: 'needsReview', decision: null });
  });

  it('never carries the aligned canonical name from a linked into a one-time import (#2922)', async () => {
    const preview = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    const [entry] = preview.groups[0];
    const fields = toBatchImportComparedFields(
      [
        { field: 'name', local_value: 'Chard', pinnable: false, pin_blocked_reason: 'identity' },
        { field: 'notes', local_value: 'Private', pinnable: true },
      ],
      { ...candidate, species_match: false, match_type: 'official_name' },
    );
    const choice = withValueSelection(
      undefined, { target: entry.targetSnapshot!, publicVersion: matched.version, fields, libraryFields: ['name'] },
      'link', preview.id,
    );
    const rowFor = (defaultAction: 'link' | 'copy') => buildBatchImportPlan(
      preview, new Map([[matched.id, choice]]), defaultAction,
    ).rows[0][0];
    expect(rowFor('link').decision).toMatchObject({ pull_fields: ['name'], pin_fields: ['notes'] });
    expect(rowFor('copy').decision).toMatchObject({ pull_fields: [], pin_fields: [] });
  });

  it('returns a linked row that would keep a value which cannot be pinned to review (#2922)', async () => {
    const preview = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn(), testMeasurements());
    const [entry] = preview.groups[0];
    const fields = toBatchImportComparedFields([
      { field: 'name', local_value: 'Chard', pinnable: false, pin_blocked_reason: 'identity' },
      { field: 'notes', local_value: 'Private', pinnable: true },
    ]);
    const copy = withReview({
      public_crop_id: matched.id, base_version: matched.version, link_to_library: false,
      target_id: entry.targetSnapshot!.id, expected_updated_at: entry.targetSnapshot!.updatedAt,
      pull_fields: [], pin_fields: [],
    }, fields, preview.id);
    const planFor = (choice: BatchImportChoice, defaultAction: 'link' | 'copy' = 'link') => (
      buildBatchImportPlan(preview, new Map([[matched.id, choice]]), defaultAction)
    );

    expect(planFor(copy).rows[0][0]).toMatchObject({ status: 'ready', action: 'copy' });
    const linkedPlan = planFor(withRowAction(copy, entry, 'link', preview.id));
    expect(linkedPlan.rows[0][0]).toMatchObject({ status: 'needsReview', decision: null, reviewReason: null });
    expect(linkedPlan.groups).toEqual([]);

    // The same for values chosen for a one-time import that then follow "Für alle" back to linking.
    const values = withValueSelection(undefined, {
      target: entry.targetSnapshot!, publicVersion: matched.version, fields, libraryFields: [],
    }, 'copy', preview.id);
    expect(planFor(values, 'copy').rows[0][0]).toMatchObject({ status: 'ready' });
    expect(planFor(values, 'link').rows[0][0]).toMatchObject({ status: 'needsReview', decision: null });
  });

  it('blocks every not yet linked variety of a skipped or unresolved parent and groups the crops (#2922)', async () => {
    const preview = await loadBatchImportPreview([fresh, linked, ambiguous], true, vi.fn(), vi.fn(), testMeasurements());
    const [, varietyEntry] = preview.groups[0];
    const skipBoth = new Map<number, BatchImportChoice>([
      [fresh.id, withRowAction(undefined, preview.groups[0][0], 'skip', preview.id)],
      [variety.id, withRowAction(undefined, varietyEntry, 'copy', preview.id)],
    ]);
    const skipped = buildBatchImportPlan(preview, skipBoth, 'link');
    expect(skipped.rows[0][1]).toMatchObject({ parentBlocked: true, status: 'skipped', action: null });
    // The variety keeps its own choice for when the general crop is imported again.
    skipBoth.delete(fresh.id);
    expect(buildBatchImportPlan(preview, skipBoth, 'link').rows[0][1]).toMatchObject({ status: 'ready', action: 'copy' });

    const plan = buildBatchImportPlan(preview, new Map(), 'link');
    expect(plan.rows.map(batchImportSection)).toEqual(['ready', 'ready', 'needsDecision']);
    expect(plan.rows[2].map(needsOwnReview)).toEqual([true, false]);
    expect(buildBatchImportPlan(preview, new Map(), 'skip').rows.map(batchImportSection))
      .toEqual(['ready', 'ready', 'needsDecision']);
    const onlyLinked = await loadBatchImportPreview([linked], false, vi.fn(), vi.fn(), testMeasurements());
    expect(batchImportSection(buildBatchImportPlan(onlyLinked, new Map(), 'link').rows[0])).toBe('alreadyLinked');
  });

  it('offers no value choice for a match without differing values (#2782)', async () => {
    const identical = { id: 9, name: 'Fava Bean', crop_species: 9, version: 2 } as PublicCrop;
    const identicalVariety = { ...identical, id: 10, variety: 'Hangdown' };
    const staleIdentical = { id: 11, name: 'Pea', crop_species: 11, version: 3 } as PublicCrop;
    const nameOnly = { id: 12, name: 'Spinach', crop_species: 12, version: 1 } as PublicCrop;
    const identicalCandidate = { id: 29, name: identical.name, variety: '', source_public_crop: null, species_match: true };

    vi.mocked(publicCropAPI.listAll).mockResolvedValue({
      results: [fresh, matched, linked, ambiguous, identical, identicalVariety, staleIdentical, nameOnly],
    } as Awaited<ReturnType<typeof publicCropAPI.listAll>>);
    vi.mocked(publicCropAPI.importPreview).mockImplementation(async id => ({
      data: {
        candidates: id === matched.id ? [candidate]
          : id === ambiguous.id ? [candidate, { ...candidate, id: 22 }]
            : id === identical.id || id === staleIdentical.id ? [identicalCandidate]
              : id === nameOnly.id ? [{ ...identicalCandidate, id: 30, species_match: false }]
                : [],
      },
    }) as Awaited<ReturnType<typeof publicCropAPI.importPreview>>);
    vi.mocked(cropAPI.publicSyncPreview).mockImplementation(async (_id, publicId) => {
      if (publicId === identical.id) return syncResponse(identical, []);
      if (publicId === staleIdentical.id) {
        return {
          data: {
            public_crop_id: staleIdentical.id,
            public_version: staleIdentical.version - 1,
            crop_updated_at: '2026-11-21T09:00:00+00:00',
            requires_moderation: false,
            changes: [],
          },
        } as Awaited<ReturnType<typeof cropAPI.publicSyncPreview>>;
      }
      return syncResponse(matched, [
        { field: 'growth_duration_days', local_value: 95, public_value: 78, pushable: true, pinnable: true },
      ]);
    });

    const preview = await loadBatchImportPreview(
      [fresh, matched, linked, ambiguous, identical, staleIdentical, nameOnly],
      true,
      vi.fn(),
      vi.fn(),
      testMeasurements(),
    );
    const [, , , , identicalGroup] = preview.groups;
    const [identicalEntry] = identicalGroup;

    const valueChoices = buildBatchImportPlan(preview, new Map(), 'link').rows.map(rows => rows[0].valuesSelectable);
    expect(valueChoices).toEqual([false, true, false, false, false, false, false]);
    expect(identicalEntry.differences).toBe(0);

    // Without individual choice, identical match follows defaultAction (link, copy, skip).
    const linkRow = buildBatchImportPlan(preview, new Map(), 'link').rows[4][0];
    expect(linkRow).toMatchObject({
      status: 'ready',
      action: 'link',
      valueResult: null,
      decision: {
        public_crop_id: identical.id,
        base_version: identical.version,
        link_to_library: true,
        target_id: identicalCandidate.id,
        expected_updated_at: '2026-11-21T09:00:00+00:00',
        pull_fields: [],
        pin_fields: [],
      },
    });
    const copyRow = buildBatchImportPlan(preview, new Map(), 'copy').rows[4][0];
    expect(copyRow).toMatchObject({ status: 'ready', action: 'copy', decision: { link_to_library: false, target_id: identicalCandidate.id } });
    const skipRow = buildBatchImportPlan(preview, new Map(), 'skip').rows[4][0];
    expect(skipRow).toMatchObject({ status: 'skipped', action: 'skip', decision: null });

    // Individual choice via the row selection overrides defaultAction and survives a refreshed preview with the same snapshot.
    const choices = new Map<number, BatchImportChoice>([[identical.id, withRowAction(undefined, identicalEntry, 'copy', preview.id)]]);
    expect(buildBatchImportPlan(preview, choices, 'skip').rows[4][0]).toMatchObject({ status: 'ready', action: 'copy' });
    const refreshed = await loadBatchImportPreview([identical], false, vi.fn(), vi.fn(), testMeasurements());
    expect(buildBatchImportPlan(refreshed, choices, 'link').rows[0][0]).toMatchObject({ status: 'ready', action: 'copy' });

    // Skipping the identical matched general parent blocks its variety and selecting link/copy frees it again.
    const skipParent = new Map<number, BatchImportChoice>([[identical.id, withRowAction(undefined, identicalEntry, 'skip', preview.id)]]);
    const blocked = buildBatchImportPlan(preview, skipParent, 'link');
    expect(blocked.rows[4][1]).toMatchObject({ parentBlocked: true, status: 'skipped', action: null });
    skipParent.set(identical.id, withRowAction(undefined, identicalEntry, 'link', preview.id));
    const freed = buildBatchImportPlan(preview, skipParent, 'link');
    expect(freed.rows[4][1]).toMatchObject({ parentBlocked: false, status: 'ready', action: 'link' });
  });

  it('marks unambiguous official-name matches ready without review and classifies review reasons (#2841)', async () => {
    const broccoli = { id: 40, name: 'Brokkoli', crop_species: 40, version: 2 } as PublicCrop;
    const calabrese = { ...broccoli, id: 41, variety: 'Calabrese' };
    const marathon = { ...broccoli, id: 42, variety: 'Marathon' };
    const identicalOfficial = { id: 43, name: 'Buschbohne', crop_species: 43, version: 1 } as PublicCrop;
    const synonymCrop = { id: 44, name: 'Tomate', crop_species: 44, version: 1 } as PublicCrop;
    const synonymVariety = { ...synonymCrop, id: 45, variety: 'Harzfeuer' };
    const ambiguousNameCrop = { id: 46, name: 'Endivie', crop_species: 46, version: 1 } as PublicCrop;
    const multiMatchCrop = { id: 47, name: 'Erbse', crop_species: 47, version: 1 } as PublicCrop;
    const conflictSpecies = { id: 48, name: 'Mangold', crop_species: 48, version: 1 } as PublicCrop;
    const linkedElsewhere = { id: 49, name: 'Spinat', crop_species: 49, version: 1 } as PublicCrop;
    const crossLangBroccoli = { id: 50, name: 'Brokkoli', crop_species: 50, version: 2 } as PublicCrop;
    const crossLangVariety = { ...crossLangBroccoli, id: 51, variety: 'Calabrese' };
    const crossLangIdentical = { id: 52, name: 'Brokkoli', crop_species: 52, version: 1 } as PublicCrop;

    vi.mocked(publicCropAPI.listAll).mockResolvedValue({
      results: [
        broccoli, calabrese, marathon, identicalOfficial, synonymCrop, synonymVariety,
        ambiguousNameCrop, multiMatchCrop, conflictSpecies, linkedElsewhere,
        crossLangBroccoli, crossLangVariety, crossLangIdentical,
      ],
    } as Awaited<ReturnType<typeof publicCropAPI.listAll>>);
    vi.mocked(publicCropAPI.importPreview).mockImplementation(async id => ({
      data: {
        candidates: id === broccoli.id
          ? [{ id: 400, name: 'Brokkoli', variety: '', source_public_crop: null, species_match: false, match_type: 'official_name' as const }]
          : id === identicalOfficial.id
            ? [{ id: 403, name: 'Buschbohne', variety: '', source_public_crop: null, species_match: false, match_type: 'official_name' as const }]
            : id === synonymCrop.id
              ? [{ id: 404, name: 'Paradeiser', variety: '', source_public_crop: null, species_match: false, match_type: 'alias' as const }]
              : id === ambiguousNameCrop.id
                ? [{ id: 406, name: 'Endivie', variety: '', source_public_crop: null, species_match: false, match_type: 'ambiguous_name' as const }]
                : id === multiMatchCrop.id
                  ? [
                    { id: 407, name: 'Erbse', variety: '', source_public_crop: null, species_match: false, match_type: 'official_name' as const },
                    { id: 408, name: 'Zuckererbse', variety: '', source_public_crop: null, species_match: false, match_type: 'alias' as const },
                  ]
                  : id === conflictSpecies.id
                    ? [{ id: 409, name: 'Mangold lokal', variety: '', source_public_crop: null, species_match: true, match_type: 'species' as const }]
                    : id === linkedElsewhere.id
                      ? [{ id: 410, name: 'Spinat', variety: '', source_public_crop: 999, species_match: false, match_type: 'official_name' as const }]
                      : id === crossLangBroccoli.id
                        ? [{ id: 411, name: 'Broccoli', variety: '', source_public_crop: null, species_match: false, match_type: 'official_name' as const }]
                        : id === crossLangIdentical.id
                          ? [{ id: 412, name: 'Broccoli', variety: '', source_public_crop: null, species_match: false, match_type: 'official_name' as const }]
                          : [],
      },
    }) as Awaited<ReturnType<typeof publicCropAPI.importPreview>>);
    vi.mocked(cropAPI.publicSyncPreview).mockImplementation(async (_id, publicId) => {
      if (publicId === broccoli.id) {
        return syncResponse(broccoli, [
          { field: 'propagation_duration_days', local_value: null, public_value: 28, pushable: false },
          { field: 'growth_duration_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
          { field: 'harvest_duration_days', local_value: 21, public_value: 30, pushable: false, pinnable: true },
        ]);
      }
      if (publicId === identicalOfficial.id) return syncResponse(identicalOfficial, []);
      if (publicId === crossLangBroccoli.id) {
        return syncResponse(crossLangBroccoli, [
          { field: 'name', local_value: 'Broccoli', public_value: 'Brokkoli', pushable: false, pinnable: false, pin_blocked_reason: 'identity' },
          { field: 'propagation_duration_days', local_value: null, public_value: 28, pushable: false },
          { field: 'growth_duration_days', local_value: 65, public_value: 80, pushable: false, pinnable: true },
        ]);
      }
      if (publicId === crossLangIdentical.id) {
        return syncResponse(crossLangIdentical, [
          { field: 'name', local_value: 'Broccoli', public_value: 'Brokkoli', pushable: false, pinnable: false, pin_blocked_reason: 'identity' },
        ]);
      }
      return syncResponse(conflictSpecies, [
        { field: 'name', local_value: 'Mangold lokal', public_value: 'Mangold', pushable: false, pinnable: false, pin_blocked_reason: 'identity' },
      ]);
    });

    const preview = await loadBatchImportPreview(
      [
        broccoli, identicalOfficial, synonymCrop, ambiguousNameCrop, multiMatchCrop,
        conflictSpecies, linkedElsewhere, crossLangBroccoli, crossLangIdentical,
      ],
      true,
      vi.fn(),
      vi.fn(),
      testMeasurements(),
    );
    // Only unambiguous species/official-name matches trigger publicSyncPreview.
    expect(cropAPI.publicSyncPreview).toHaveBeenCalledTimes(5);

    const plan = buildBatchImportPlan(preview, new Map(), 'link');
    const [
      broccoliGroup, identicalGroup, synonymGroup, ambiguousGroup, multiGroup,
      conflictGroup, linkedGroup, crossLangGroup, crossLangIdenticalGroup,
    ] = plan.rows;

    // Exact official-name match with safe diffs is ready and unblocks its varieties.
    expect(broccoliGroup[0]).toMatchObject({
      status: 'ready',
      action: 'link',
      reviewReason: null,
      valueResult: { filled: 1, kept: 2, replaced: 0 },
      decision: {
        public_crop_id: broccoli.id,
        target_id: 400,
        link_to_library: true,
        pull_fields: ['propagation_duration_days'],
        pin_fields: ['growth_duration_days', 'harvest_duration_days'],
      },
    });
    expect(broccoliGroup[1]).toMatchObject({ status: 'ready', parentBlocked: false, action: 'link' });
    expect(broccoliGroup[2]).toMatchObject({ status: 'ready', parentBlocked: false, action: 'link' });

    // Cross-language official-name match ("Broccoli" -> "Brokkoli") is ready without review,
    // aligns the canonical name in link mode without counting it as an overwritten own value,
    // keeps the local name in copy mode, and unblocks its variety.
    expect(crossLangGroup[0]).toMatchObject({
      status: 'ready',
      action: 'link',
      reviewReason: null,
      differences: 2,
      valueResult: { filled: 1, kept: 1, replaced: 0 },
      decision: {
        public_crop_id: crossLangBroccoli.id,
        target_id: 411,
        link_to_library: true,
        pull_fields: ['name', 'propagation_duration_days'],
        pin_fields: ['growth_duration_days'],
      },
    });
    expect(crossLangGroup[1]).toMatchObject({ status: 'ready', parentBlocked: false, action: 'link' });
    expect(buildBatchImportPlan(preview, new Map(), 'copy').rows[7][0]).toMatchObject({
      status: 'ready',
      action: 'copy',
      valueResult: { filled: 1, kept: 1, replaced: 0 },
      decision: { link_to_library: false, target_id: 411, pull_fields: ['propagation_duration_days'], pin_fields: [] },
    });

    // Cross-language official-name match with no other differing fields qualifies as an identical match (#2782).
    expect(preview.groups[8][0].differences).toBe(0);
    expect(crossLangIdenticalGroup[0]).toMatchObject({
      status: 'ready',
      action: 'link',
      differences: 0,
      valueResult: null,
      decision: { target_id: 412, link_to_library: true, pull_fields: ['name'], pin_fields: [] },
    });

    // Exact official-name match with zero diffs uses the inline action selection from #2782.
    expect(preview.groups[1][0].differences).toBe(0);
    expect(identicalGroup[0]).toMatchObject({ status: 'ready', action: 'link', reviewReason: null });

    // Follows batch default (copy / skip).
    const copyBroccoli = buildBatchImportPlan(preview, new Map(), 'copy').rows[0][0];
    expect(copyBroccoli).toMatchObject({
      status: 'ready',
      action: 'copy',
      decision: { link_to_library: false, target_id: 400, pull_fields: ['propagation_duration_days'], pin_fields: [] },
    });
    const skipBroccoli = buildBatchImportPlan(preview, new Map(), 'skip').rows[0];
    expect(skipBroccoli[0]).toMatchObject({ status: 'skipped', action: 'skip', decision: null });
    expect(skipBroccoli[1]).toMatchObject({ status: 'skipped', action: null, parentBlocked: true, decision: null });
    const skipOnlyParent = buildBatchImportPlan(preview, new Map([[broccoli.id, { action: { value: 'skip' as const } }]]), 'link').rows[0];
    expect(skipOnlyParent[0]).toMatchObject({ status: 'skipped', action: 'skip', decision: null });
    expect(skipOnlyParent[1]).toMatchObject({ status: 'skipped', parentBlocked: true, action: null });

    // Synonym, ambiguous official name, and multiple matches stay in review with specific reasons.
    expect(synonymGroup[0]).toMatchObject({ status: 'needsReview', reviewReason: 'synonym', decision: null });
    expect(synonymGroup[1]).toMatchObject({ status: 'needsReview', parentBlocked: true, reviewReason: null });
    expect(ambiguousGroup[0]).toMatchObject({ status: 'needsReview', reviewReason: 'ambiguousName', decision: null });
    expect(multiGroup[0]).toMatchObject({ status: 'needsReview', reviewReason: 'multipleMatches', decision: null });

    // Other review causes (custom local name on a species match, linked candidate) keep reviewReason: null.
    expect(conflictGroup[0]).toMatchObject({ status: 'needsReview', reviewReason: null, differences: 1 });
    expect(linkedGroup[0]).toMatchObject({ status: 'needsReview', reviewReason: null });
  });
});
