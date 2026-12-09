import { cropAPI } from '../api/api';
import {
  applyCropImportBatches, buildCropImportBatches, CROP_IMPORT_BATCH_BYTES,
  previewCropImportBatches, isCropLimitError, isImportBodyLimitError,
} from '../pages/cropImportBatches';
import type { ImportPreviewResult } from '../pages/cropsPageUtils';

vi.mock('../api/api', () => ({ cropAPI: { importPreview: vi.fn(), importApply: vi.fn() } }));
const previewAPI = vi.mocked(cropAPI.importPreview);
const applyAPI = vi.mocked(cropAPI.importApply);
const options = { confirm_updates: false, companion_note_language: 'fr' };
const progress = vi.fn();
type Row = Record<string, unknown>;
const rows = (count: number): Row[] => Array.from({ length: count }, (_, index) => ({ name: `Crop ${index}` }));
const previews = (items: Row[]): ImportPreviewResult[] => items.map((item, index) => ({
  index, status: 'create', import_data: item as ImportPreviewResult['import_data'],
  normalized_identity: { name: String(item.name).toLowerCase(), variety: item.variety ? String(item.variety) : null },
}));
function successfulApply() {
  applyAPI.mockImplementation(async ({ items, phase }) => ({ data: {
    created_count: phase === 'crops' ? items.length : 0, updated_count: 0, skipped_count: 0,
    errors: [], results: items.map((_, index) => ({ index,
      status: phase === 'crops' ? 'created' : 'companions_applied', crop_id: index + 1,
    })),
  } }) as Awaited<ReturnType<typeof cropAPI.importApply>>);
}

beforeEach(() => {
  vi.resetAllMocks();
  previewAPI.mockImplementation(async items => ({ data: { results: previews(items) } }) as Awaited<ReturnType<typeof cropAPI.importPreview>>);
  successfulApply();
});

it('bounds row count and exact UTF-8 bytes including all envelope options', () => {
  const body = (items: Row[]) => ({ items, ...options, phase: 'crops' });
  const items = rows(401).map((data, index) => ({ data, index }));
  expect(buildCropImportBatches(items, body).map(batch => batch.length)).toEqual([200, 200, 1]);
  const large = [0, 1, 2].map(index => ({ index, data: { name: 'é'.repeat(180000) } }));
  const batches = buildCropImportBatches(large, body);
  expect(batches.map(batch => batch.length)).toEqual([2, 1]);
  for (const batch of batches) expect(new TextEncoder().encode(JSON.stringify(body(batch.map(row => row.data)))).length)
    .toBeLessThanOrEqual(CROP_IMPORT_BATCH_BYTES);
  const overhead = new TextEncoder().encode(JSON.stringify(body([{ name: '' }]))).length;
  const exact = { index: 9, data: { name: 'x'.repeat(CROP_IMPORT_BATCH_BYTES - overhead) } };
  expect(buildCropImportBatches([exact], body)).toHaveLength(1);
  expect(() => buildCropImportBatches([{ ...exact, data: { name: exact.data.name + 'x' } }], body))
    .toThrow('too_large');
});

it('rejects oversized context before sending a preview', async () => {
  await expect(previewCropImportBatches([{ name: 'x'.repeat(CROP_IMPORT_BATCH_BYTES), good_companions: [] }], 'fr', progress))
    .rejects.toThrow('too_large');
  expect(previewAPI).not.toHaveBeenCalled();
});

it('deduplicates across batches using backend Unicode identities and preserves the invalid first occurrence', async () => {
  const payload = rows(201);
  payload[0] = { name: 'Straße' };
  payload[200] = { name: 'STRASSE' };
  previewAPI.mockImplementation(async items => ({ data: { results: previews(items).map(row => ({ ...row,
    normalized_identity: { name: ['Straße', 'STRASSE'].includes(String(row.import_data.name)) ? 'strasse' : String(row.import_data.name), variety: null },
    ...(row.import_data.name === 'Straße' ? { error: 'invalid first row' } : {}),
  })) } }) as Awaited<ReturnType<typeof cropAPI.importPreview>>);
  const result = await previewCropImportBatches(payload, 'fr', progress);
  expect(previewAPI).toHaveBeenCalledTimes(2);
  expect(result[200]).toMatchObject({ index: 200, status: 'duplicate', duplicate_of_index: 0 });
  expect(result[0].error).toBeTruthy();
  expect(progress).toHaveBeenLastCalledWith({ stage: 'preview', completed: 201, total: 201 });
});

it('passes the whole file name context to every companion preview batch', async () => {
  const payload = rows(201);
  payload[0].good_companions = [{ name: 'Crop 200', legacy: true }];
  await previewCropImportBatches(payload, 'fr', progress);
  for (const call of previewAPI.mock.calls) expect(call[2]).toEqual(payload.map(row => row.name));
});

it('keeps companion inputs eligible when a variety relinks in a later preview batch', async () => {
  const payload = rows(201);
  payload[0] = { name: 'Kartoffel', good_companions: [{ name: 'Salattomate' }] };
  payload[200] = { name: 'Tomate', variety: 'Salattomate', crop_species: 42 };
  previewAPI.mockImplementation(async items => ({ data: { results: previews(items).map(row => ({
    ...row,
    status: 'update_candidate',
    diff: row.import_data.variety ? [{ field: 'crop_species', current: 'Tomate', new: 'Andere Art' }] : [],
  })) } }) as Awaited<ReturnType<typeof cropAPI.importPreview>>);

  const result = await previewCropImportBatches(payload, 'de', progress);
  expect(result[0]).toMatchObject({ status: 'update_candidate', diff: [], has_uncompared_fields: true });
  expect(result[1].has_uncompared_fields).toBeUndefined();
  expect(result[200].diff).toEqual([{ field: 'crop_species', current: 'Tomate', new: 'Andere Art' }]);
});

it('replans retained companions after discarding a duplicate from an earlier batch', async () => {
  const payload = rows(202);
  payload[0] = { name: 'Straße' };
  payload[200] = { name: 'STRASSE', bad_companions: [{ name: 'Basilikum' }] };
  payload[201] = { name: 'Basilikum', good_companions: [{ name: 'Straße' }] };
  previewAPI.mockImplementation(async items => ({ data: { results: previews(items).map(row => {
    const name = String(row.import_data.name);
    const diff = name === 'Basilikum' && items.length === 1
      ? [{ field: 'good_companions', action: 'add', neighbour: 'Straße', current: null, new: 'Straße' }]
      : [];
    return {
      ...row, status: 'update_candidate', diff,
      normalized_identity: { name: ['Straße', 'STRASSE'].includes(name) ? 'strasse' : name, variety: null },
    };
  }) } }) as Awaited<ReturnType<typeof cropAPI.importPreview>>);

  const result = await previewCropImportBatches(payload, 'de', progress, 42);
  expect(previewAPI).toHaveBeenCalledTimes(3);
  expect(previewAPI).toHaveBeenLastCalledWith([payload[201]], 'de', payload.map(row => row.name), 42);
  expect(result[200]).toMatchObject({ index: 200, status: 'duplicate', duplicate_of_index: 0 });
  expect(result[201]).toMatchObject({
    index: 201, status: 'update_candidate', diff: [{ action: 'add', neighbour: 'Straße' }],
  });
  expect(progress).toHaveBeenLastCalledWith({ stage: 'preview', completed: 202, total: 202 });
});

it('gives a later preview batch the earlier kind for the same canonical companion pair', async () => {
  const payload = rows(201);
  payload[0] = { name: 'Tomate', good_companions: [{ name: 'Kartoffel' }] };
  payload[200] = { name: 'Kartoffel', bad_companions: [{ name: 'Tomate' }] };
  previewAPI.mockImplementation(async (items, _language, _names, _project, prior) => ({
    data: {
      companion_plan: { '11:20': prior?.['11:20'] ?? [items[0].name === 'Tomate' ? 'good' : 'bad', {}] },
      results: previews(items).map(row => ({
        ...row,
        status: 'update_candidate',
        diff: prior ? [] : [{ field: 'good_companions', current: null, new: 'Kartoffel' }],
        ...(prior ? { companions: { count: 1, unresolved: [], conflicts: ['Tomate'] } } : {}),
      })),
    },
  }) as Awaited<ReturnType<typeof cropAPI.importPreview>>);

  const result = await previewCropImportBatches(payload, 'de', progress, 42);
  expect(previewAPI).toHaveBeenLastCalledWith([payload[200]], 'de', payload.map(row => row.name), 42, {
    '11:20': ['good', {}],
  });
  expect(result[200]).toMatchObject({ index: 200, diff: [], companions: { conflicts: ['Tomate'] } });
});

it('splits a replay that exceeds the byte limit with its earlier companion state', async () => {
  const payload = rows(202);
  payload[0] = { name: 'Tomate', good_companions: [{ name: 'Kartoffel' }] };
  payload[200] = { name: 'Kartoffel', bad_companions: [{ name: 'Tomate' }], notes: '' };
  payload[201] = { name: 'Basilikum', notes: '' };
  const names = payload.map(row => row.name);
  const bytes = new TextEncoder().encode(JSON.stringify({
    items: payload.slice(200), known_crop_names: names, expected_project_id: 42,
  })).length;
  const padding = Math.floor((CROP_IMPORT_BATCH_BYTES - bytes - 10) / 2);
  payload[200].notes = 'x'.repeat(padding);
  payload[201].notes = 'x'.repeat(padding);

  previewAPI.mockImplementation(async (items, _language, _names, _project, prior) => ({
    data: {
      companion_plan: items.some(item => item.name === 'Tomate' || item.name === 'Kartoffel')
        ? { '11:20': prior?.['11:20'] ?? ['good', {}] } : {},
      results: previews(items).map(row => ({
        ...row,
        status: 'update_candidate',
        ...(prior ? { companions: { count: 1, unresolved: [], conflicts: ['Tomate'] } } : {}),
      })),
    },
  }) as Awaited<ReturnType<typeof cropAPI.importPreview>>);

  const result = await previewCropImportBatches(payload, 'de', progress, 42);
  expect(previewAPI).toHaveBeenCalledWith(payload.slice(200), 'de', names, 42);
  expect(previewAPI).toHaveBeenCalledWith([payload[200]], 'de', names, 42, { '11:20': ['good', {}] });
  expect(result[200].companions?.conflicts).toEqual(['Tomate']);
  expect(result[201].index).toBe(201);
  expect(progress).toHaveBeenLastCalledWith({ stage: 'preview', completed: 202, total: 202 });
});

it('rejects missing preview rows or backend identities', async () => {
  previewAPI.mockResolvedValue({ data: { results: [] } } as never);
  await expect(previewCropImportBatches(rows(1), 'fr', progress)).rejects.toThrow('invalid_response');
  previewAPI.mockResolvedValue({ data: { results: [{ index: 0, status: 'create', import_data: { name: 'X' } }] } } as never);
  await expect(previewCropImportBatches(rows(1), 'fr', progress)).rejects.toThrow('invalid_response');
});

it('writes general crops first, links companions in original order, and counts crop writes once', async () => {
  const payload = [{ name: 'A', variety: 'Variety', good_companions: [{ name: 'B' }] },
    { name: 'B', bad_companions: [{ name: 'A' }] }, { name: 'A' }];
  const result = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(applyAPI.mock.calls.map(([body]) => body.phase)).toEqual(['crops', 'companions', 'finalize']);
  // Neighbours ride along so the backend can tell an unchanged row (#2109); it links them later.
  expect(applyAPI.mock.calls[0][0]).toEqual({ items: [payload[1], payload[2], payload[0]], ...options, phase: 'crops', import_operation_id: expect.any(String) });
  const ids = applyAPI.mock.calls.map(([body]) => body.import_operation_id);
  expect(new Set(ids).size).toBe(1);
  expect(applyAPI.mock.calls[1][0].items).toEqual([
    { crop_id: 3, good_companions: [{ name: 'B' }] }, { crop_id: 1, bad_companions: [{ name: 'A' }] },
  ]);
  expect(result.created_count).toBe(3);
  expect(result.outcomes[0]).toMatchObject({ status: 'created', companions: 'applied' });
});

it.each([new Error('offline'), { response: { status: 500 } }])('keeps confirmed rows and stops after an uncertain later batch', async error => {
  const payload = rows(401);
  const success = applyAPI.getMockImplementation()!;
  applyAPI.mockImplementationOnce(success).mockRejectedValueOnce(error);
  const result = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(applyAPI).toHaveBeenCalledTimes(2);
  expect(result.created_count).toBe(200);
  expect(result.outcomes[199].status).toBe('created');
  expect(result.outcomes[200].status).toBe('unknown');
  expect(result.outcomes[400].status).toBe('not_sent');
});

it('treats body rejection as unsaved, and missing receipts as an unknown outcome', async () => {
  const payload = rows(2);
  applyAPI.mockRejectedValueOnce({ response: { status: 413 } });
  const rejected = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(rejected.outcomes.every(row => row.status === 'not_sent')).toBe(true);
  expect(rejected.interrupted?.kind).toBe('too_large');
  applyAPI.mockResolvedValueOnce({ data: { created_count: 2, updated_count: 0, skipped_count: 0, errors: [] } } as never);
  const uncertain = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(uncertain.created_count).toBe(0);
  expect(uncertain.outcomes.every(row => row.status === 'unknown')).toBe(true);
});

it('refuses the whole file in the preview when its new crops exceed the project ceiling (#2379)', async () => {
  const capacity = (available: number) => previewAPI.mockImplementation(async items => ({ data: {
    results: previews(items), crop_capacity: { limit: 20000, available },
  } }) as Awaited<ReturnType<typeof cropAPI.importPreview>>);
  capacity(201);
  await expect(previewCropImportBatches(rows(201), 'de', progress)).resolves.toHaveLength(201);
  capacity(200);
  const refused = previewCropImportBatches(rows(201), 'de', progress);
  await expect(refused).rejects.toSatisfy(isCropLimitError);
  expect(applyAPI).not.toHaveBeenCalled();
});

it('stops a batch the server refuses at the crop ceiling without reporting it as unknown (#2379)', async () => {
  const payload = rows(2);
  applyAPI.mockRejectedValueOnce({ response: { status: 409, data: { code: 'project_crop_limit_reached' } } });
  const result = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(result.interrupted?.kind).toBe('crop_limit');
  expect(result.outcomes.every(row => row.status === 'not_sent')).toBe(true);
});

it('stops on a project switch and retains the original binding and confirmed outcomes', async () => {
  const payload = rows(401);
  const success = applyAPI.getMockImplementation()!;
  applyAPI.mockImplementationOnce(success).mockRejectedValueOnce({
    response: { status: 409, data: { code: 'crop_import_project_changed' } },
  });
  const result = await applyCropImportBatches(payload, previews(payload), { ...options, expected_project_id: 42 }, progress);
  expect(result.created_count).toBe(200);
  expect(result.interrupted?.kind).toBe('project_changed');
  expect(result.outcomes[200].status).toBe('not_sent');
  expect(applyAPI).toHaveBeenCalledTimes(2);
  for (const [body] of applyAPI.mock.calls) expect(body.expected_project_id).toBe(42);
});

it('stops when another import of the project is running and keeps the unsent rows unsaved', async () => {
  const payload = rows(201);
  const success = applyAPI.getMockImplementation()!;
  applyAPI.mockImplementationOnce(success).mockRejectedValueOnce({
    response: { status: 409, data: { code: 'crop_import_in_progress', retry_after: 30 } },
  });
  const result = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(result.created_count).toBe(200);
  expect(result.interrupted?.kind).toBe('in_progress');
  expect(result.outcomes[200].status).toBe('not_sent');
});

it('retains confirmed crop writes when the companion phase or final linking fails', async () => {
  const payload = [{ name: 'A', good_companions: [{ name: 'B' }] }];
  const success = applyAPI.getMockImplementation()!;
  applyAPI.mockImplementationOnce(success).mockRejectedValueOnce(new Error('offline'));
  const result = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(result.created_count).toBe(1);
  expect(result.outcomes[0]).toMatchObject({ status: 'created', companions: 'unknown' });
  expect(applyAPI).toHaveBeenCalledTimes(2);
  successfulApply();
  applyAPI.mockImplementationOnce(success).mockImplementationOnce(success).mockRejectedValueOnce(new Error('offline'));
  const finalized = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(finalized.created_count).toBe(1);
  expect(finalized.interrupted?.stage).toBe('finalize');
});

it('keeps update confirmation and excludes companions for an unconfirmed match', async () => {
  const payload = [{ name: 'A', good_companions: [{ name: 'B' }] }];
  applyAPI.mockResolvedValueOnce({ data: { created_count: 0, updated_count: 0, skipped_count: 1,
    errors: [], results: [{ index: 0, status: 'skipped', crop_id: 7 }],
  } } as never);
  const result = await applyCropImportBatches(payload, previews(payload), options, progress);
  expect(result.skipped_count).toBe(1);
  expect(applyAPI.mock.calls.map(([body]) => body.phase)).toEqual(['crops', 'finalize']);
  expect(applyAPI.mock.calls[0][0].confirm_updates).toBe(false);
});

it('rechecks skipped companion inputs after an acknowledged species change in a later crop batch', async () => {
  const payload = rows(201);
  payload[0] = { name: 'Kartoffel', good_companions: [{ name: 'Salattomate' }] };
  payload[200] = { name: 'Tomate', variety: 'Salattomate', crop_species: 42 };
  const preview = previews(payload);
  preview[0] = { ...preview[0], status: 'update_candidate', matched_crop_id: 11, diff: [] };
  preview[200] = { ...preview[200], status: 'update_candidate', matched_crop_id: 22,
    diff: [{ field: 'crop_species', current: 'Tomate', new: 'Andere Art' }] };
  applyAPI.mockResolvedValueOnce({ data: { created_count: 199, updated_count: 0, skipped_count: 1,
    errors: [], results: [{ index: 0, status: 'skipped', crop_id: 11 }, ...rows(199).map((_, index) => ({
      index: index + 1, status: 'created', crop_id: 100 + index,
    }))],
  } } as never).mockResolvedValueOnce({ data: { created_count: 0, updated_count: 1, skipped_count: 0,
    errors: [], results: [{ index: 0, status: 'updated', crop_id: 22, species_changed: true }],
  } } as never);

  const result = await applyCropImportBatches(payload, preview, { ...options, confirm_updates: true }, progress);
  expect(applyAPI.mock.calls.map(([body]) => body.phase)).toEqual(['crops', 'crops', 'companions', 'finalize']);
  expect(applyAPI.mock.calls[2][0].items).toEqual([{ crop_id: 11, good_companions: payload[0].good_companions }]);
  expect(result).toMatchObject({ created_count: 199, updated_count: 1, skipped_count: 1, errors: [] });
  expect(result.outcomes[0]).toMatchObject({ status: 'skipped', crop_id: 11, companions: 'applied' });
});

it('sends rows the preview showed unchanged and lets the backend skip them (#2109)', async () => {
  const payload = [
    { name: 'Same', good_companions: [{ name: 'Basil' }] },
    { name: 'Changed', notes: 'new' },
    { name: 'New' },
  ];
  const preview: ImportPreviewResult[] = [
    { ...previews(payload)[0], status: 'update_candidate', matched_crop_id: 11, diff: [] },
    { ...previews(payload)[1], status: 'update_candidate', matched_crop_id: 12,
      diff: [{ field: 'notes', current: 'old', new: 'new' }] },
    previews(payload)[2],
  ];
  applyAPI.mockResolvedValueOnce({ data: { created_count: 1, updated_count: 1, skipped_count: 1, errors: [],
    results: [{ index: 0, status: 'skipped', crop_id: 11 }, { index: 1, status: 'updated', crop_id: 12 },
      { index: 2, status: 'created', crop_id: 13 }],
  } } as never);
  const result = await applyCropImportBatches(payload, preview, { ...options, confirm_updates: true }, progress);
  // The whole row, neighbours included, so the backend compares against the crop as it is now.
  expect(applyAPI.mock.calls[0][0].items).toEqual(payload);
  // A skipped row's neighbours already match: no companion phase.
  expect(applyAPI.mock.calls.map(([body]) => body.phase)).toEqual(['crops', 'finalize']);
  expect(result).toMatchObject({ created_count: 1, updated_count: 1, skipped_count: 1, errors: [] });
  expect(result.outcomes[0]).toEqual({ index: 0, status: 'skipped', crop_id: 11 });
});

it('applies a row the preview showed unchanged when its crop changed since (#2109)', async () => {
  const payload = [{ name: 'Same', notes: 'file', good_companions: [{ name: 'Basil' }] }];
  const preview: ImportPreviewResult[] = [
    { ...previews(payload)[0], status: 'update_candidate', matched_crop_id: 11, diff: [] },
  ];
  applyAPI.mockResolvedValueOnce({ data: { created_count: 0, updated_count: 1, skipped_count: 0, errors: [],
    results: [{ index: 0, status: 'updated', crop_id: 11 }],
  } } as never);
  const result = await applyCropImportBatches(payload, preview, { ...options, confirm_updates: true }, progress);
  expect(result).toMatchObject({ updated_count: 1, skipped_count: 0 });
  expect(applyAPI).toHaveBeenCalledWith(expect.objectContaining({
    phase: 'companions', items: [{ crop_id: 11, good_companions: payload[0].good_companions }],
  }));
});

it('recognizes server body-limit pages without rendering them', () => {
  expect(isImportBodyLimitError({ response: { status: 400, data: '<!doctype html>RequestDataTooBig' } })).toBe(true);
  expect(isImportBodyLimitError({ response: { status: 400, data: { detail: 'Invalid context' } } })).toBe(false);
});
