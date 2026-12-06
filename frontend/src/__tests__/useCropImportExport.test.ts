import { act, renderHook } from '@testing-library/react';
import * as batches from '../pages/cropImportBatches';
import { useCropImportExport } from '../pages/useCropImportExport';
import type { Crop } from '../api/api';

const api = vi.hoisted(() => ({
  importPreview: vi.fn(),
  importApply: vi.fn(),
  seedRateConstraints: vi.fn(),
  listAll: vi.fn(),
  listCompanions: vi.fn(),
}));
const spreadsheet = vi.hoisted(() => ({ parse: vi.fn(), exportToSpreadsheet: vi.fn() }));
const json = vi.hoisted(() => ({ downloadJson: vi.fn(), readFileAsText: vi.fn(), analyze: vi.fn() }));
const language = vi.hoisted(() => ({ resolvedLanguage: 'de' }));

vi.mock('../api/api', () => ({
  cropAPI: {
    importPreview: api.importPreview,
    importApply: api.importApply,
    listAll: api.listAll,
    seedRateConstraints: api.seedRateConstraints,
  },
  cropCompanionAPI: { list: api.listCompanions },
}));
vi.mock('../crops/plantFamilies', () => ({
  usePlantFamilies: () => ({ getName: (key: string) => key }),
}));
vi.mock('../i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: language }) }));
vi.mock('../crops/spreadsheetImport', () => ({ parseSpreadsheetFile: spreadsheet.parse }));
vi.mock('../crops/spreadsheetExport', () => ({
  exportCropsToSpreadsheet: spreadsheet.exportToSpreadsheet,
  buildSpreadsheetFilename: () => 'crops.xlsx',
}));
vi.mock('../crops/exportUtils', () => ({
  buildAllCropsExport: (crops: unknown) => ({ crops }),
  buildAllCropsFilename: () => 'all.json',
  buildSingleCropExport: (crop: unknown) => ({ crop }),
  buildSingleCropFilename: () => 'one.json',
  downloadJsonFile: json.downloadJson,
}));
vi.mock('../pages/cropsImportUtils', async (importOriginal) => ({
  ...await importOriginal<typeof import('../pages/cropsImportUtils')>(),
  readFileAsText: json.readFileAsText,
  analyzeCropImportJson: json.analyze,
}));

const CROP = { id: 1, name: 'Tomate' } as Crop;
const file = (name: string) => new File(['x'], name);

/**
 * Pass `null` for "no crop selected". Not `undefined` — that would trigger the
 * default parameter and silently give the hook a selection after all.
 */
function setup(selectedCrop: Crop | null = CROP) {
  const refreshCropsAfterImport = vi.fn().mockResolvedValue(true);
  const showSnackbar = vi.fn();
  const view = renderHook(() => useCropImportExport({
    activeProjectId: 42,
    projectName: 'Sonnenacker',
    selectedCrop: selectedCrop ?? undefined,
    refreshCropsAfterImport,
    showSnackbar,
  }));
  return { ...view, refreshCropsAfterImport, showSnackbar };
}

describe('useCropImportExport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    language.resolvedLanguage = 'de';
    window.localStorage.clear();
    window.localStorage.setItem('activeProjectId', '42');
    api.importPreview.mockImplementation(async (items) => ({ data: { results: items.map((item: Record<string, unknown>, index: number) => ({ index, status: 'create', import_data: item, normalized_identity: { name: String(item.name).toLowerCase(), variety: null } })) } }));
    api.importApply.mockImplementation(async ({ items, phase }) => ({ data: { created_count: phase === 'crops' ? items.length : 0, updated_count: 0, skipped_count: 0, errors: [], results: items.map((_: unknown, index: number) => ({ index, status: phase === 'crops' ? 'created' : 'companions_applied', crop_id: index + 1 })) } }));
    api.listAll.mockResolvedValue({ results: [CROP] });
    api.listCompanions.mockResolvedValue({ data: [] });
    api.seedRateConstraints.mockResolvedValue({ data: { units: { seeds_per_plant: { value_type: 'integer', step: 1, minimum: 1 } } } });
    spreadsheet.parse.mockResolvedValue({ entries: [{ name: 'Tomate' }], rowNumbers: [2], skippedRows: 0, warnings: [] });
    json.readFileAsText.mockResolvedValue('[]');
    json.analyze.mockReturnValue({ status: 'ready', validEntries: [{ name: 'Tomate' }], rowNumbers: [1], originalCount: 1, invalidEntries: [] });
  });

  it('preserves spreadsheet source rows and reports duplicate skips separately', async () => {
    const entries = [{ name: 'Tomate' }, { name: 'Tomate' }];
    spreadsheet.parse.mockResolvedValue({ entries, rowNumbers: [5, 12], skippedRows: 0, warnings: [] });
    api.importPreview.mockResolvedValue({ data: { results: [
      { index: 0, status: 'create', import_data: entries[0], normalized_identity: { name: 'tomate', variety: null } },
      { index: 1, status: 'duplicate', duplicate_of_index: 0, import_data: entries[1], normalized_identity: { name: 'tomate', variety: null } },
    ] } });
    const view = setup();
    await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });
    expect(view.result.current.importState.previewResults[1]).toMatchObject({
      status: 'duplicate', row_number: 12, duplicate_of_row_number: 5,
    });
    await act(async () => { await view.result.current.handleImportStart(); });
    expect(api.importApply).toHaveBeenCalledWith({ phase: 'crops', items: [entries[0]], confirm_updates: false, companion_note_language: 'de', expected_project_id: 42, import_operation_id: expect.any(String) });
    const operationIds = api.importApply.mock.calls.map(([payload]) => payload.import_operation_id);
    expect(new Set(operationIds).size).toBe(1);
    expect(operationIds[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(view.showSnackbar).toHaveBeenCalledWith('import.created, import.duplicatesSkipped', 'success');
  });

  describe('choosing a file', () => {
    it.each([
      ['csv', 'fr-CA', 'fr'], ['xlsx', 'es-ES', 'es'], ['ods', 'en-GB', 'en'],
    ])('imports %s notes in the current UI language and keeps it through apply', async (extension, uiLanguage, expected) => {
      const entries = [{ name: 'Tomate', good_companions: [{ name: 'Salat', note: 'Source' }] }];
      spreadsheet.parse.mockResolvedValue({ entries, rowNumbers: [2], skippedRows: 0, warnings: [] });
      const view = setup();
      act(() => { view.result.current.handleImportFileTrigger(); });
      language.resolvedLanguage = uiLanguage;
      view.rerender();
      await act(async () => { await view.result.current.handleImportFileSelected(file(`c.${extension}`)); });
      expect(api.importPreview.mock.calls[0][1]).toBe(expected);
      language.resolvedLanguage = 'de';
      view.rerender();
      await act(async () => { await view.result.current.handleImportStart(); });
      for (const [body] of api.importApply.mock.calls) {
        expect(body.companion_note_language).toBe(expected);
        expect(body).not.toHaveProperty('replace_companion_notes');
      }
      expect(api.importApply).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'companions', items: [{ crop_id: 1, good_companions: entries[0].good_companions }],
      }));
    });

    it('preserves every explicit JSON note language independently of the UI language', async () => {
      language.resolvedLanguage = 'es';
      const companions = [{ name: 'Salat', notes: { de: 'Quelle', en: 'Source', fr: 'Source FR', es: '' } }];
      json.analyze.mockReturnValue({ status: 'ready', validEntries: [{ name: 'Tomate', good_companions: companions }], rowNumbers: [1], originalCount: 1, invalidEntries: [] });
      const view = setup();
      await act(async () => { await view.result.current.handleImportFileSelected(file('c.json')); });
      expect(api.importPreview.mock.calls[0][0][0].good_companions).toEqual(companions);
      await act(async () => { await view.result.current.handleImportStart(); });
      expect(api.importApply).toHaveBeenCalledWith(expect.objectContaining({
        phase: 'companions', items: [{ crop_id: 1, good_companions: companions }],
      }));
    });

    it('requires a project binding before reading or previewing a file', async () => {
      window.localStorage.removeItem('activeProjectId');
      const view = setup();
      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });
      expect(api.importPreview).not.toHaveBeenCalled();
      expect(spreadsheet.parse).not.toHaveBeenCalled();
      expect(view.result.current.importState.previewError).toBe('import.errors.projectChanged');
    });
    it.each([['xlsx'], ['ods'], ['csv']])('parses a .%s file as a spreadsheet', async (ext) => {
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file(`c.${ext}`)); });

      expect(spreadsheet.parse).toHaveBeenCalled();
      expect(json.readFileAsText).not.toHaveBeenCalled();
    });

    it('reads a .json file as JSON', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.json')); });

      expect(json.readFileAsText).toHaveBeenCalled();
      expect(spreadsheet.parse).not.toHaveBeenCalled();
    });

    it('ignores the case of the extension', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.XLSX')); });

      expect(spreadsheet.parse).toHaveBeenCalled();
    });

    it('rejects any other extension without reading the file', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.pdf')); });

      expect(spreadsheet.parse).not.toHaveBeenCalled();
      expect(json.readFileAsText).not.toHaveBeenCalled();
      expect(view.result.current.importState.status).toBe('preview_error');
      expect(view.result.current.importDialogOpen).toBe(true);
    });

    it('rejects a file with no extension at all', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('crops')); });

      expect(view.result.current.importState.status).toBe('preview_error');
    });
  });

  describe('the preview step', () => {
    it('keeps the start dialog open and busy until the preview is ready', async () => {
      let resolvePreview: (value: unknown) => void = () => undefined;
      api.importPreview.mockReturnValue(new Promise((resolve) => { resolvePreview = resolve; }));
      const view = setup();
      act(() => { view.result.current.handleImportFileTrigger(); });

      let pending: Promise<void> = Promise.resolve();
      await act(async () => { pending = view.result.current.handleImportFileSelected(file('c.csv')); });

      expect(view.result.current.importPreparing).toBe(true);
      expect(view.result.current.importStartDialogOpen).toBe(true);
      expect(view.result.current.importDialogOpen).toBe(false);

      await act(async () => { resolvePreview({ data: { results: [] } }); await pending; });

      expect(view.result.current.importPreparing).toBe(false);
      expect(view.result.current.importStartDialogOpen).toBe(false);
      expect(view.result.current.importDialogOpen).toBe(true);
    });

    it('ignores a second file while the first is still being prepared', async () => {
      let resolvePreview: (value: unknown) => void = () => undefined;
      api.importPreview.mockReturnValue(new Promise((resolve) => { resolvePreview = resolve; }));
      const view = setup();

      let pending: Promise<void> = Promise.resolve();
      await act(async () => { pending = view.result.current.handleImportFileSelected(file('a.csv')); });
      await act(async () => { await view.result.current.handleImportFileSelected(file('b.csv')); });
      await act(async () => { resolvePreview({ data: { results: [] } }); await pending; });

      expect(spreadsheet.parse).toHaveBeenCalledTimes(1);
      expect(api.importPreview).toHaveBeenCalledTimes(1);
    });

    it('stops preparing when the preview fails, so another file can be chosen', async () => {
      api.importPreview.mockRejectedValue(new Error('offline'));
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });

      expect(view.result.current.importPreparing).toBe(false);
      expect(view.result.current.importState.previewError).toBe('import.errors.network');
    });

    it('opens the dialog with a preview when the file has entries', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });

      expect(api.importPreview).toHaveBeenCalledWith([{ name: 'Tomate' }], 'de', undefined, 42);
      expect(view.result.current.importDialogOpen).toBe(true);
      expect(view.result.current.hasImportableEntries).toBe(true);
    });

    it('reports the file’s own warnings when it yields no entries', async () => {
      spreadsheet.parse.mockResolvedValue({ entries: [], skippedRows: 2, warnings: ['unbekannte Spalte'] });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });

      expect(api.importPreview).not.toHaveBeenCalled();
      expect(view.result.current.importState.status).toBe('preview_error');
      expect(view.result.current.importState.previewError).toContain('unbekannte Spalte');
    });

    it('counts skipped rows alongside the imported ones', async () => {
      spreadsheet.parse.mockResolvedValue({ entries: [{ name: 'A' }], rowNumbers: [2], skippedRows: 3, warnings: [] });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });

      expect(view.result.current.importState.previewCount).toBe(4);
      expect(view.result.current.importState.validCount).toBe(1);
    });

    it('reports the source row and a localized error for a malformed supplier list', async () => {
      const row = { name: 'Synthetic crop', supplier_names: 'Seeds; Roots' };
      spreadsheet.parse.mockResolvedValue({ entries: [row], rowNumbers: [4], skippedRows: 0, warnings: [] });
      api.importPreview.mockResolvedValue({ data: { results: [{
        index: 0, import_data: row, error: 'Invalid supplier list', error_code: 'invalid_supplier_names',
        normalized_identity: { name: 'synthetic crop', variety: null },
      }] } });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.ods')); });

      expect(view.result.current.importState.invalidEntries).toEqual([
        'import.invalidEntry 4. import.errors.supplierNamesInvalid',
      ]);
      expect(view.result.current.hasImportableEntries).toBe(false);
    });

    it('lists neighbours kept as text as a warning, never as an invalid entry (#2109)', async () => {
      const entries = [{ name: 'Tomate', good_companions: [{ name: 'Blühstreifen' }] }, { name: 'Gurke' }];
      spreadsheet.parse.mockResolvedValue({ entries, rowNumbers: [2, 3], skippedRows: 0, warnings: ['unknown column'] });
      api.importPreview.mockResolvedValue({ data: { results: entries.map((item, index) => ({
        index, status: 'update_candidate', matched_crop_id: index + 1, diff: [], import_data: item,
        normalized_identity: { name: item.name.toLowerCase(), variety: null },
        ...(index === 0 ? { companions: { count: 1, unresolved: ['Blühstreifen'] } } : {}),
      })) } });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.xlsx')); });

      expect(view.result.current.importState.invalidEntries).toEqual([]);
      expect(view.result.current.importState.warnings).toEqual(['unknown column', 'companions.import.unresolved']);
      // Every row matches its crop: nothing to import.
      expect(view.result.current.hasImportableEntries).toBe(false);
      await act(async () => { await view.result.current.handleImportStart(); });
      expect(api.importApply).not.toHaveBeenCalled();
    });

    it('lists every rejected row once and keeps the file importable while other rows change', async () => {
      const entries = [{ name: 'A' }, { name: 'B', display_color: 'rot' }, { name: 'C' }];
      spreadsheet.parse.mockResolvedValue({ entries, rowNumbers: [2, 3, 5], skippedRows: 1, warnings: [] });
      api.importPreview.mockResolvedValue({ data: { results: [
        { index: 0, status: 'create', import_data: entries[0], normalized_identity: { name: 'a', variety: null } },
        { index: 1, import_data: entries[1], error: 'Invalid color', error_code: 'invalid_color',
          normalized_identity: { name: 'b', variety: null } },
        { index: 2, status: 'update_candidate', matched_crop_id: 9, diff: [], import_data: entries[2],
          normalized_identity: { name: 'c', variety: null } },
      ] } });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.ods')); });

      expect(view.result.current.importState.invalidEntries).toEqual([
        'import.skippedRows', 'import.invalidEntry 3. form.displayColorError',
      ]);
      expect(view.result.current.importState.warnings).toEqual([]);
      expect(view.result.current.hasImportableEntries).toBe(true);
      api.importApply.mockResolvedValueOnce({ data: { created_count: 1, updated_count: 0, skipped_count: 1, errors: [],
        results: [{ index: 0, status: 'created', crop_id: 1 }, { index: 1, status: 'skipped', crop_id: 9 }] } });
      await act(async () => { await view.result.current.handleImportStart(); });
      expect(api.importApply.mock.calls[0][0]).toMatchObject({ phase: 'crops', items: [entries[0], entries[2]] });
      // The rejected row stays reported; the backend skips the unchanged one.
      expect(view.result.current.importState.result).toMatchObject({
        savedSummary: 'import.created', details: 'import.skipped', confirmedRows: [2],
      });
      expect(view.result.current.importState.result?.failedEntries.map(entry => entry.row_number)).toEqual([3]);
    });

    it('sorts a JSON file the same way: warnings apart, invalid entries kept', async () => {
      const entries = [{ name: 'Tomate', good_companions: [{ name: 'Blühstreifen' }] }];
      json.analyze.mockReturnValue({
        status: 'ready', validEntries: entries, rowNumbers: [2], originalCount: 2, invalidEntries: ['Zeile 1'],
      });
      api.importPreview.mockResolvedValue({ data: { results: [{
        index: 0, status: 'update_candidate', matched_crop_id: 1, diff: [], import_data: entries[0],
        normalized_identity: { name: 'tomate', variety: null }, companions: { count: 1, unresolved: ['Blühstreifen'] },
      }] } });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.json')); });

      expect(view.result.current.importState.invalidEntries).toEqual(['Zeile 1']);
      expect(view.result.current.importState.warnings).toEqual(['companions.import.unresolved']);
      expect(view.result.current.hasImportableEntries).toBe(false);
    });

    it('blocks a portable archive with broken table links before any preview request (#2000)', async () => {
      spreadsheet.parse.mockResolvedValue({
        entries: [], rowNumbers: [], skippedRows: 0, warnings: [], blockingErrors: ['Offers, row 3: unknown key C9'],
      });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('kulturen.ZIP')); });

      expect(api.importPreview).not.toHaveBeenCalled();
      expect(view.result.current.importState.previewError).toBe('import.exchange.blocked');
      expect(view.result.current.importState.invalidEntries).toEqual(['Offers, row 3: unknown key C9']);
      expect(view.result.current.hasImportableEntries).toBe(false);
    });

    it('surfaces a failing preview request as an error', async () => {
      api.importPreview.mockRejectedValue(new Error('boom'));
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });

      expect(view.result.current.importState.status).toBe('preview_error');
      expect(view.result.current.importDialogOpen).toBe(true);
    });

    it('surfaces an unreadable file as an error', async () => {
      spreadsheet.parse.mockRejectedValue(new Error('boom'));
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });

      expect(view.result.current.importState.status).toBe('preview_error');
    });

    it('stops before the preview when the JSON is rejected', async () => {
      json.analyze.mockReturnValue({
        status: 'error', errorKey: 'import.errors.parse', originalCount: 2, invalidEntries: ['Zeile 1'],
      });
      const view = setup();

      await act(async () => { await view.result.current.handleImportFileSelected(file('c.json')); });

      expect(api.importPreview).not.toHaveBeenCalled();
      expect(view.result.current.importState.status).toBe('preview_error');
      expect(view.result.current.importState.invalidEntries).toEqual(['Zeile 1']);
    });
  });

  describe('applying the import', () => {
    async function reachPreview(view: ReturnType<typeof setup>) {
      await act(async () => { await view.result.current.handleImportFileSelected(file('c.csv')); });
    }

    it('requires fresh update confirmation for another file', async () => {
      const view = setup();
      await reachPreview(view);
      act(() => { view.result.current.setConfirmUpdates(true); });
      await reachPreview(view);
      expect(view.result.current.confirmUpdates).toBe(false);
    });

    it('keeps the preview project binding when another tab switches projects', async () => {
      window.localStorage.setItem('activeProjectId', '42');
      const view = setup();
      await reachPreview(view);
      expect(api.importPreview).toHaveBeenCalledWith([{ name: 'Tomate' }], 'de', undefined, 42);
      window.localStorage.setItem('activeProjectId', '43');
      await act(async () => { await view.result.current.handleImportStart(); });
      for (const [body] of api.importApply.mock.calls) expect(body.expected_project_id).toBe(42);
      expect(view.refreshCropsAfterImport).not.toHaveBeenCalled();
      expect(view.result.current.importState.result?.error).toContain('import.errors.projectChanged');
    });

    it('blocks concurrent clicks and another file while apply is in flight', async () => {
      let resolveApply: (value: unknown) => void = () => undefined;
      api.importApply.mockReturnValueOnce(new Promise(resolve => { resolveApply = resolve; }));
      const view = setup();
      await reachPreview(view);
      let pending = Promise.resolve();
      await act(async () => { pending = view.result.current.handleImportStart(); });
      await act(async () => {
        await view.result.current.handleImportStart();
        await view.result.current.handleImportFileSelected(file('another.csv'));
      });
      expect(api.importApply).toHaveBeenCalledTimes(1);
      expect(spreadsheet.parse).toHaveBeenCalledTimes(1);
      await act(async () => {
        resolveApply({ data: { created_count: 1, updated_count: 0, skipped_count: 0,
          errors: [], results: [{ index: 0, status: 'created', crop_id: 5 }] } });
        await pending;
      });
      expect(view.result.current.importState.result?.outcome).toBe('complete');
    });

    it('retains confirmed writes when refreshing the crop list fails', async () => {
      const view = setup();
      view.refreshCropsAfterImport.mockResolvedValueOnce(false);
      await reachPreview(view);
      await act(async () => { await view.result.current.handleImportStart(); });
      expect(view.result.current.importState.result?.confirmedRows).toEqual([2]);
      expect(view.result.current.importState.result?.savedSummary).toBe('import.created');
      expect(view.result.current.importState.result?.error).toBe('import.errors.refresh');
      expect(view.result.current.importDialogOpen).toBe(true);
      expect(view.showSnackbar).not.toHaveBeenCalled();
      expect(view.refreshCropsAfterImport).toHaveBeenCalledWith(42);
    });

    it('shows a terminal reload error even with zero counts and no row details', async () => {
      const apply = vi.spyOn(batches, 'applyCropImportBatches').mockResolvedValueOnce({
        attempted: true, created_count: 0, updated_count: 0, skipped_count: 0, duplicate_count: 0,
        outcomes: [], errors: [],
      });
      try {
        const view = setup();
        view.refreshCropsAfterImport.mockResolvedValueOnce(false);
        await reachPreview(view);
        await act(async () => { await view.result.current.handleImportStart(); });
        expect(view.result.current.importState.status).toBe('finished');
        expect(view.result.current.importState.result).toMatchObject({
          outcome: 'complete', error: 'import.errors.refresh',
          savedSummary: '', confirmedRows: [], failedEntries: [],
        });
        expect(view.result.current.hasImportableEntries).toBe(false);
        expect(view.showSnackbar).not.toHaveBeenCalled();
      } finally {
        apply.mockRestore();
      }
    });

    it('sends the previewed entries and the confirm flag', async () => {
      const view = setup();
      await reachPreview(view);
      act(() => { view.result.current.setConfirmUpdates(true); });

      await act(async () => { await view.result.current.handleImportStart(); });

      expect(api.importApply).toHaveBeenCalledWith({
        items: [{ name: 'Tomate' }], phase: 'crops',
        confirm_updates: true,
        companion_note_language: 'de',
        expected_project_id: 42,
        import_operation_id: expect.any(String),
      });
    });

    it('reloads the crop list once the import succeeds', async () => {
      const view = setup();
      await reachPreview(view);

      await act(async () => { await view.result.current.handleImportStart(); });

      expect(view.refreshCropsAfterImport).toHaveBeenCalled();
      expect(view.result.current.importState.result?.outcome).toBe('complete');
    });

    it('closes the dialog and reports the result in a snackbar once everything went through', async () => {
      const view = setup();
      await reachPreview(view);

      await act(async () => { await view.result.current.handleImportStart(); });

      expect(view.result.current.importDialogOpen).toBe(false);
      expect(view.showSnackbar).toHaveBeenCalledWith(expect.any(String), 'success');
    });

    it('keeps confirmed writes and source rows when a later row fails', async () => {
      spreadsheet.parse.mockResolvedValue({ entries: [{ name: 'First' }, { name: 'Second' }], rowNumbers: [5, 12], skippedRows: 0, warnings: [] });
      api.importApply.mockResolvedValueOnce({ data: { created_count: 1, updated_count: 0, skipped_count: 0,
        errors: [{ index: 1, error: 'nope' }], results: [{ index: 0, status: 'created', crop_id: 4 }, { index: 1, status: 'error' }],
      } });
      const view = setup();
      await reachPreview(view);
      await act(async () => { await view.result.current.handleImportStart(); });
      expect(view.refreshCropsAfterImport).toHaveBeenCalledTimes(1);
      expect(view.result.current.importDialogOpen).toBe(true);
      expect(view.result.current.importState.result?.savedSummary).toBeTruthy();
      expect(view.result.current.importState.result?.confirmedRows).toEqual([5]);
      expect(view.result.current.importState.result?.failedEntries).toMatchObject([{ index: 1, row_number: 12 }]);
      expect(view.showSnackbar).not.toHaveBeenCalled();
      const attempts = api.importApply.mock.calls.length;
      await act(async () => { await view.result.current.handleImportStart(); });
      expect(api.importApply).toHaveBeenCalledTimes(attempts);
    });

    it('loads the seed-rate rules to explain failed rows, and still reports when that fails', async () => {
      api.importApply.mockResolvedValue({
        data: { created_count: 0, updated_count: 0, skipped_count: 0, errors: [{ index: 0, error: 'nope' }], results: [{ index: 0, status: 'error' }] },
      });
      api.seedRateConstraints.mockRejectedValue(new Error('offline'));
      const view = setup();
      await reachPreview(view);

      await act(async () => { await view.result.current.handleImportStart(); });

      expect(api.seedRateConstraints).toHaveBeenCalled();
      expect(view.result.current.importState.result?.failedEntries).toHaveLength(1);
      expect(view.result.current.importState.result?.seedRateConstraints).toBeNull();
    });

    it('reloads after an apply attempt even when rows failed', async () => {
      api.importApply.mockResolvedValue({
        data: { created_count: 0, updated_count: 0, skipped_count: 0, errors: [{ index: 0, error: 'nope' }], results: [{ index: 0, status: 'error' }] },
      });
      const view = setup();
      await reachPreview(view);

      await act(async () => { await view.result.current.handleImportStart(); });

      expect(view.refreshCropsAfterImport).toHaveBeenCalledTimes(1);
      expect(view.result.current.importState.result?.outcome).not.toBe('complete');
    });

    it('reloads after a failed request to surface potentially saved rows', async () => {
      api.importApply.mockRejectedValue(new Error('boom'));
      const view = setup();
      await reachPreview(view);

      await act(async () => { await view.result.current.handleImportStart(); });

      expect(view.refreshCropsAfterImport).toHaveBeenCalledTimes(1);
      expect(view.result.current.importState.status).toBe('finished');
      expect(view.result.current.importState.result?.outcome).toBe('unknown');
      expect(view.result.current.importState.result?.error).toBe('import.errors.unconfirmed');
      expect(view.result.current.importState.result?.savedSummary).toBe('');
      expect(view.showSnackbar).not.toHaveBeenCalled();
      expect(view.result.current.importState.result?.failedEntries[0].error_code).toBe('unknown');
      await act(async () => { await view.result.current.handleImportStart(); });
      expect(api.importApply).toHaveBeenCalledTimes(1);
    });

    it('finishes unexpectedly rejected apply with uncertainty and no success feedback', async () => {
      const apply = vi.spyOn(batches, 'applyCropImportBatches').mockRejectedValueOnce(new Error('offline'));
      try {
        const view = setup();
        await reachPreview(view);
        await act(async () => { await view.result.current.handleImportStart(); });
        expect(view.result.current.importState.status).toBe('finished');
        expect(view.result.current.importState.result).toMatchObject({
          outcome: 'unknown', error: 'import.errors.unconfirmed', savedSummary: '',
          confirmedRows: [], failedEntries: [],
        });
        expect(view.result.current.hasImportableEntries).toBe(false);
        expect(view.showSnackbar).not.toHaveBeenCalled();
      } finally {
        apply.mockRestore();
      }
    });

    it('does nothing when there is nothing to import', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleImportStart(); });

      expect(api.importApply).not.toHaveBeenCalled();
    });
  });

  describe('exporting', () => {
    it.each(['ods', 'xlsx', 'csv'] as const)('uses the UI language at export time for %s', async (format) => {
      const view = setup();
      act(() => { view.result.current.handleOpenExportDialog(); });
      language.resolvedLanguage = 'fr-CA';
      view.rerender();
      await act(async () => { await view.result.current.handleExport('all', format); });
      expect(spreadsheet.exportToSpreadsheet).toHaveBeenCalledWith(
        [CROP], format, 'crops.xlsx', expect.any(Function), expect.any(Map), 'fr',
      );
    });

    it('captures the export language before loading data', async () => {
      let resolve!: (value: { results: Crop[] }) => void;
      api.listAll.mockImplementationOnce(() => new Promise(res => { resolve = res; }));
      language.resolvedLanguage = 'es';
      const view = setup();
      let exportRequest!: Promise<boolean>;
      act(() => { exportRequest = view.result.current.handleExport('all', 'ods'); });
      language.resolvedLanguage = 'de';
      view.rerender();
      await act(async () => { resolve({ results: [CROP] }); await exportRequest; });
      expect(spreadsheet.exportToSpreadsheet.mock.calls[0][5]).toBe('es');
    });

    it('exports only the selected crop as JSON, loading the list for its neighbours\' names', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleExport('current', 'json'); });

      expect(api.listAll).toHaveBeenCalled();
      expect(api.listCompanions).toHaveBeenCalled();
      expect(json.downloadJson).toHaveBeenCalledWith({ crop: CROP }, 'one.json');
    });

    it('uses the fetched supplier associations for a single crop export', async () => {
      const current = { ...CROP, supplier_data: [{ supplier_name: 'Recently added' }] };
      api.listAll.mockResolvedValueOnce({ results: [current] });
      const view = setup();

      await act(async () => { await view.result.current.handleExport('current', 'json'); });

      expect(json.downloadJson).toHaveBeenCalledWith({ crop: current }, 'one.json');
    });

    it('fetches every crop for an "all" export', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleExport('all', 'json'); });

      expect(api.listAll).toHaveBeenCalled();
      expect(json.downloadJson).toHaveBeenCalledWith({ crops: [CROP] }, 'all.json');
    });

    it.each(['ods', 'xlsx', 'csv', 'json'] as const)('rejects stale or missing selections in %s', async format => {
      for (const selected of [null, { id: 99, name: 'Previous project' } as Crop]) {
        const view = setup(selected);
        await act(async () => { expect(await view.result.current.handleExport('current', format)).toBe(false); });
      }
      expect(json.downloadJson).not.toHaveBeenCalled();
      expect(spreadsheet.exportToSpreadsheet).not.toHaveBeenCalled();
    });

    it('pins both sources and discards results after a project switch', async () => {
      api.listCompanions.mockImplementationOnce(async () => {
        window.localStorage.setItem('activeProjectId', '43');
        return { data: [] };
      });
      const view = setup();
      await act(async () => { expect(await view.result.current.handleExport('all', 'ods')).toBe(false); });
      expect(api.listAll).toHaveBeenCalledWith(undefined, 42);
      expect(api.listCompanions).toHaveBeenCalledWith(42);
      expect(spreadsheet.exportToSpreadsheet).not.toHaveBeenCalled();
    });

    it('writes a spreadsheet for a spreadsheet format', async () => {
      const view = setup();

      await act(async () => { await view.result.current.handleExport('current', 'xlsx'); });

      expect(spreadsheet.exportToSpreadsheet).toHaveBeenCalled();
      expect(json.downloadJson).not.toHaveBeenCalled();
    });

    it('reports a failure rather than leaving the user guessing', async () => {
      api.listAll.mockRejectedValue(new Error('boom'));
      const view = setup();

      let success: boolean | undefined;
      await act(async () => { success = await view.result.current.handleExport('all', 'json'); });

      expect(view.showSnackbar).toHaveBeenCalledWith(expect.any(String), 'error');
      expect(success).toBe(false);
    });
  });

  describe('dialogs', () => {
    it('opens the start dialog on the import trigger', () => {
      const view = setup();

      act(() => { view.result.current.handleImportFileTrigger(); });

      expect(view.result.current.importStartDialogOpen).toBe(true);
    });

    it('opens the export dialog scoped to the current crop', () => {
      const view = setup();

      act(() => { view.result.current.handleExportCurrentCrop(); });

      expect(view.result.current.exportDialogOpen).toBe(true);
      expect(view.result.current.exportDialogInitialScope).toBe('current');
    });

    it('opens the export dialog scoped to everything', () => {
      const view = setup();

      act(() => { view.result.current.handleExportAllCrops(); });

      expect(view.result.current.exportDialogInitialScope).toBe('all');
    });
  });
});
