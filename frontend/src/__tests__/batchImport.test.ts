import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cropAPI, publicCropAPI } from '../api/api';
import type { PublicCrop, PublicCropSyncFieldChange } from '../api/types';
import {
  buildBatchImportPlan, choiceForAction, isIdenticalBatchMatch, isNewBatchEntry, loadBatchImportPreview, toBatchImportChangedFields,
  type BatchImportChoice,
} from '../crop-library/batchImport';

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
    const preview = await loadBatchImportPreview([fresh, matched, linked, ambiguous, unsafe], true, vi.fn(), progress);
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
    const preview = await loadBatchImportPreview([fresh, matched, ambiguous], true, vi.fn(), vi.fn());
    const copy = { ...defaultLink(fresh), link_to_library: false };
    const choices = new Map<number, BatchImportChoice>([[fresh.id, { decision: copy, previewId: preview.id }], [ambiguous.id, null]]);
    const plan = buildBatchImportPlan(preview, choices, 'skip');
    expect(plan.groups).toEqual([{ parent_id: fresh.id, decisions: [copy] }]);
    expect(plan.skipped).toEqual([variety.id, matched.id, ambiguous.id, ambiguousVariety.id]);
    expect(buildBatchImportPlan(preview, choices, 'link').groups[0].decisions).toEqual([copy, defaultLink(variety)]);
  });

  it('rechecks a retained choice against the refreshed local target, even when the public version stays the same', async () => {
    const preview = await loadBatchImportPreview([matched], true, vi.fn(), vi.fn());
    const decision = { ...preview.groups[0][0].defaultDecision!, link_to_library: false, pin_fields: [] };
    const choices = new Map<number, BatchImportChoice>([[matched.id, { decision, previewId: preview.id }]]);
    const unchanged = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn());
    expect(buildBatchImportPlan(unchanged, choices, 'link').groups[0].decisions).toEqual([decision]);

    const updated = syncResponse(matched, []);
    updated.data.crop_updated_at = '2026-11-21T10:00:00+00:00';
    vi.mocked(cropAPI.publicSyncPreview).mockResolvedValueOnce(updated);
    const refreshed = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn());
    const plan = buildBatchImportPlan(refreshed, choices, 'link');
    expect(plan).toMatchObject({ groups: [], ready: 0, needsReview: 1 });
    expect(plan.rows[0][0]).toMatchObject({ decision: null, reviewDecision: decision });
  });

  it('does not reapply a stale explicit decision or write a linked-only group', async () => {
    const preview = await loadBatchImportPreview([fresh, linked], false, vi.fn(), vi.fn());
    const choices = new Map<number, BatchImportChoice>([
      [fresh.id, { decision: { ...defaultLink(fresh), link_to_library: false, base_version: 1 }, previewId: Symbol() }],
    ]);
    const plan = buildBatchImportPlan(preview, choices, 'link');
    expect(plan).toMatchObject({ groups: [], ready: 0, needsReview: 1, skipped: [linked.id] });
    choices.set(fresh.id, { decision: defaultLink(fresh), previewId: preview.id, reviewAgain: true });
    expect(buildBatchImportPlan(preview, choices, 'link').groups).toEqual([]);
  });

  it('describes what happens to the values of a matched entry and follows the batch default', async () => {
    const preview = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn());
    const [entry] = preview.groups[0];
    expect(entry.changedFields).toEqual([
      { field: 'growth_duration_days', localEmpty: false },
      { field: 'notes', localEmpty: false },
      { field: 'harvest_duration_days', localEmpty: true },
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
    const preview = await loadBatchImportPreview([matched], false, vi.fn(), vi.fn());
    const decision = {
      ...preview.groups[0][0].defaultDecision!, pull_fields: ['growth_duration_days', 'harvest_duration_days'],
      pin_fields: ['notes'],
    };
    const row = buildBatchImportPlan(preview, new Map([[matched.id, { decision, previewId: preview.id }]]), 'copy').rows[0][0];
    expect(row.valueResult).toEqual({ filled: 1, kept: 1, replaced: 1 });
  });

  it('keeps entries that need review in review for every batch default', async () => {
    const preview = await loadBatchImportPreview([ambiguous, unsafe], false, vi.fn(), vi.fn());
    for (const action of ['link', 'copy'] as const) {
      const plan = buildBatchImportPlan(preview, new Map(), action);
      expect(plan).toMatchObject({ groups: [], ready: 0, needsReview: 2 });
      expect(plan.rows.flat().every(row => row.action === null)).toBe(true);
    }
  });

  it('plans new entries from the batch default and from individual row selections', async () => {
    const preview = await loadBatchImportPreview([fresh], true, vi.fn(), vi.fn());
    const [parentEntry, varietyEntry] = preview.groups[0];
    expect(isNewBatchEntry(parentEntry)).toBe(true);
    expect(buildBatchImportPlan(preview, new Map(), 'copy').groups).toEqual([{
      parent_id: fresh.id, decisions: [{ ...defaultLink(fresh), link_to_library: false }, { ...defaultLink(variety), link_to_library: false }],
    }]);
    const choices = new Map<number, BatchImportChoice>([
      [fresh.id, choiceForAction(parentEntry, 'link', preview.id)!],
      [variety.id, choiceForAction(varietyEntry, 'copy', preview.id)!],
    ]);
    const plan = buildBatchImportPlan(preview, choices, 'skip');
    expect(plan.groups).toEqual([{
      parent_id: fresh.id, decisions: [defaultLink(fresh), { ...defaultLink(variety), link_to_library: false }],
    }]);
    expect(plan).toMatchObject({ ready: 2, skipped: [] });
    expect(plan.rows[0].map(row => row.action)).toEqual(['link', 'copy']);
  });

  it('blocks varieties when the new parent is skipped and frees them when an import action is selected again', async () => {
    const preview = await loadBatchImportPreview([fresh], true, vi.fn(), vi.fn());
    const [parentEntry] = preview.groups[0];
    const skipParent = new Map<number, BatchImportChoice>([[fresh.id, choiceForAction(parentEntry, 'skip', preview.id)!]]);
    const blocked = buildBatchImportPlan(preview, skipParent, 'link');
    expect(blocked.groups).toEqual([]);
    expect(blocked.rows[0][1]).toMatchObject({ parentBlocked: true, status: 'skipped', action: null });
    expect(blocked.skipped).toEqual([fresh.id, variety.id]);
    skipParent.set(fresh.id, choiceForAction(parentEntry, 'copy', preview.id)!);
    const freed = buildBatchImportPlan(preview, skipParent, 'link');
    expect(freed.rows[0][1]).toMatchObject({ parentBlocked: false, status: 'ready', action: 'link' });
    expect(freed.groups[0].decisions).toHaveLength(2);
  });

  it('computes valueResult from choice changedFields for needs-review rows in copy, link and replace flows (#2725)', async () => {
    const preview = await loadBatchImportPreview([ambiguous], false, vi.fn(), vi.fn());
    const [entry] = preview.groups[0];
    expect(entry.changedFields).toEqual([]);
    const changedFields = toBatchImportChangedFields([
      { field: 'propagation_duration_days', local_value: null },
      { field: 'yield_per_sqm', local_value: '' },
      { field: 'growth_duration_days', local_value: 65 },
      { field: 'harvest_duration_days', local_value: 21 },
      { field: 'row_spacing_m', local_value: 0.45 },
    ]);
    const base = {
      public_crop_id: ambiguous.id,
      base_version: ambiguous.version,
      target_id: 20,
      expected_updated_at: '2026-11-21T09:00:00+00:00',
    };

    const copyRow = buildBatchImportPlan(preview, new Map([[ambiguous.id, {
      decision: { ...base, link_to_library: false, pull_fields: ['propagation_duration_days', 'yield_per_sqm'], pin_fields: [] },
      previewId: preview.id,
      changedFields,
    }]]), 'link').rows[0][0];
    expect(copyRow).toMatchObject({ status: 'ready', action: 'copy', valueResult: { filled: 2, kept: 3, replaced: 0 } });

    const linkRow = buildBatchImportPlan(preview, new Map([[ambiguous.id, {
      decision: {
        ...base,
        link_to_library: true,
        pull_fields: ['propagation_duration_days', 'yield_per_sqm'],
        pin_fields: ['growth_duration_days', 'harvest_duration_days', 'row_spacing_m'],
      },
      previewId: preview.id,
      changedFields,
    }]]), 'link').rows[0][0];
    expect(linkRow).toMatchObject({ status: 'ready', action: 'link', valueResult: { filled: 2, kept: 3, replaced: 0 } });

    const replacedRow = buildBatchImportPlan(preview, new Map([[ambiguous.id, {
      decision: {
        ...base,
        link_to_library: true,
        pull_fields: ['propagation_duration_days', 'yield_per_sqm', 'growth_duration_days'],
        pin_fields: ['harvest_duration_days', 'row_spacing_m'],
      },
      previewId: preview.id,
      changedFields,
    }]]), 'link').rows[0][0];
    expect(replacedRow).toMatchObject({ status: 'ready', action: 'link', valueResult: { filled: 2, kept: 2, replaced: 1 } });
  });

  it('follows target switches and returns null valueResult for genuinely identical targets or new-crop choices (#2725)', async () => {
    const preview = await loadBatchImportPreview([ambiguous, matched], false, vi.fn(), vi.fn());
    const otherTargetChanges = toBatchImportChangedFields([
      { field: 'propagation_duration_days', local_value: null },
    ]);

    const switchedTarget = buildBatchImportPlan(preview, new Map([[ambiguous.id, {
      decision: {
        public_crop_id: ambiguous.id,
        base_version: ambiguous.version,
        link_to_library: true,
        target_id: 22,
        expected_updated_at: '2026-11-21T09:00:00+00:00',
        pull_fields: ['propagation_duration_days'],
        pin_fields: [],
      },
      previewId: preview.id,
      changedFields: otherTargetChanges,
    }]]), 'link').rows[0][0];
    expect(switchedTarget).toMatchObject({ status: 'ready', valueResult: { filled: 1, kept: 0, replaced: 0 } });

    const identicalTarget = buildBatchImportPlan(preview, new Map([[ambiguous.id, {
      decision: {
        public_crop_id: ambiguous.id,
        base_version: ambiguous.version,
        link_to_library: true,
        target_id: 22,
        expected_updated_at: '2026-11-21T09:00:00+00:00',
        pull_fields: [],
        pin_fields: [],
      },
      previewId: preview.id,
      changedFields: [],
    }]]), 'link').rows[0][0];
    expect(identicalTarget).toMatchObject({ status: 'ready', valueResult: null });
    expect(identicalTarget.decision?.target_id).toBe(22);

    // Switching a preselected match to a different target without choice changedFields never reuses the old target's changedFields.
    const mismatchedFallback = buildBatchImportPlan(preview, new Map([[matched.id, {
      decision: {
        ...preview.groups[1][0].defaultDecision!,
        target_id: 99,
      },
      previewId: preview.id,
    }]]), 'link').rows[1][0];
    expect(mismatchedFallback.valueResult).toBeNull();
  });

  it('classifies only single preselected matches with zero differences as identical batch matches (#2782)', async () => {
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
    );
    const [freshGroup, matchedGroup, linkedGroup, ambiguousGroup, identicalGroup, staleGroup, nameOnlyGroup] = preview.groups;
    const [identicalEntry, identicalChildEntry] = identicalGroup;

    expect(isIdenticalBatchMatch(identicalEntry)).toBe(true);
    expect(isIdenticalBatchMatch(freshGroup[0])).toBe(false);
    expect(isIdenticalBatchMatch(matchedGroup[0])).toBe(false);
    expect(isIdenticalBatchMatch(linkedGroup[0])).toBe(false);
    expect(isIdenticalBatchMatch(ambiguousGroup[0])).toBe(false);
    expect(isIdenticalBatchMatch(staleGroup[0])).toBe(false);
    expect(isIdenticalBatchMatch(nameOnlyGroup[0])).toBe(false);
    expect(isIdenticalBatchMatch(identicalChildEntry)).toBe(false);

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

    // Individual choice via choiceForAction overrides defaultAction and survives a refreshed preview with the same snapshot.
    const choices = new Map<number, BatchImportChoice>([[identical.id, choiceForAction(identicalEntry, 'copy', preview.id)!]]);
    expect(buildBatchImportPlan(preview, choices, 'skip').rows[4][0]).toMatchObject({ status: 'ready', action: 'copy' });
    const refreshed = await loadBatchImportPreview([identical], false, vi.fn(), vi.fn());
    expect(buildBatchImportPlan(refreshed, choices, 'link').rows[0][0]).toMatchObject({ status: 'ready', action: 'copy' });

    // Skipping the identical matched general parent blocks its variety and selecting link/copy frees it again.
    const skipParent = new Map<number, BatchImportChoice>([[identical.id, choiceForAction(identicalEntry, 'skip', preview.id)!]]);
    const blocked = buildBatchImportPlan(preview, skipParent, 'link');
    expect(blocked.rows[4][1]).toMatchObject({ parentBlocked: true, status: 'skipped', action: null });
    skipParent.set(identical.id, choiceForAction(identicalEntry, 'link', preview.id)!);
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
      true, vi.fn(), vi.fn(),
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
    expect(isIdenticalBatchMatch(preview.groups[8][0])).toBe(true);
    expect(crossLangIdenticalGroup[0]).toMatchObject({
      status: 'ready',
      action: 'link',
      differences: 0,
      valueResult: null,
      decision: { target_id: 412, link_to_library: true, pull_fields: ['name'], pin_fields: [] },
    });

    // Exact official-name match with zero diffs uses the inline action selection from #2782.
    expect(isIdenticalBatchMatch(preview.groups[1][0])).toBe(true);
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
    expect(skipBroccoli[1]).toMatchObject({ status: 'skipped', action: 'skip', decision: null });
    const skipOnlyParent = buildBatchImportPlan(preview, new Map([[broccoli.id, null]]), 'link').rows[0];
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
