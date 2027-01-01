import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bed, Field } from '../api/api';
import type { CropHistoryEntry, GeometryChangePreview, GeometryFactsPayload, GeometryPreviewRequired } from '../api/types';
import { GeometryChangeDialogHost } from '../components/hierarchy/geometryChange/GeometryChangeDialogHost';
import {
  GEOMETRY_CHANGE_COMMITTED_EVENT, requestGeometryChange, type GeometryChangeCommitted,
} from '../components/hierarchy/geometryChange/geometryChangeBridge';
import { saveParcel } from '../components/hierarchy/geometryChange/saveParcel';
import { GROWING_AREA_UNDONE_EVENT } from '../components/hierarchy/hooks/useHierarchyData';
import { bedAreaOverflow } from '../components/hierarchy/utils/parcelBedAreas';
import i18n, { loadLanguages } from '../i18n/config';
import { getBatchSummary } from '../pages/cropsHistoryUtils';
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from '../utils/globalSnackbar';
import { UsCustomaryProject } from './helpers/unitSystem';

const api = vi.hoisted(() => ({
  update: vi.fn(), preview: vi.fn(), confirm: vi.fn(), resetBeds: vi.fn(), revertBatch: vi.fn(),
}));
vi.mock('../api/api', () => ({
  fieldAPI: { update: api.update },
  growingAreaGeometryAPI: { preview: api.preview, confirm: api.confirm, resetBeds: api.resetBeds },
  growingAreaRemovalAPI: {},
  cropAPI: { revertBatch: api.revertBatch },
}));

const refused = (status: number, code?: string) => new AxiosError('refused', 'ERR', undefined, undefined, {
  status, statusText: '', headers: {}, config: { headers: new AxiosHeaders() }, data: { code },
});
const facts = (length: number): GeometryFactsPayload => ({
  length_m: length, width_m: 10, area_sqm: length * 10, measurement_basis: 'dimensions', parent_id: 1,
});
const request = (length: number): GeometryPreviewRequired => ({
  code: 'geometry_preview_required', kind: 'field', id: 1, name: 'Parzelle 1', season: 1, version_id: 5,
  revision: 1, version_effective_from: '2026-01-01', season_start: '2027-01-01',
  measurement_action: 'physical_change', previous: facts(20), proposed: facts(length),
});
const preview = (length: number, values: Partial<GeometryChangePreview> = {}) => ({
  data: {
    can_confirm: true, token: 'token', effective_from: '2027-01-01', interval_end: null,
    target_version: { id: 5, revision: 1, origin: 'measurement' }, previous: facts(20), proposed: facts(length),
    conflicts: [], warnings: [], affected_plans: { count: 0, results: [] },
    bed_lengths: { count: 8, previous_length_m: 20, length_m: length }, ...values,
  } as unknown as GeometryChangePreview,
});
const bedConflict = (number: number) => ({
  code: 'geometry_capacity_exceeded', used_area_sqm: 15, area_sqm: 13.5, bed_id: number, bed_name: `Beet ${number}`,
});

describe('beds follow the length of their parcel (#3358)', () => {
  let messages: GlobalSnackbarDetail[] = [];
  let refreshes = 0;
  const onSnackbar = (event: Event) => { messages.push((event as CustomEvent<GlobalSnackbarDetail>).detail); };
  const onRefresh = () => { refreshes += 1; };
  const lastMessage = () => messages[messages.length - 1];

  beforeAll(async () => {
    await loadLanguages(['de']);
    await i18n.changeLanguage('de');
  });
  beforeEach(() => {
    vi.resetAllMocks();
    messages = [];
    refreshes = 0;
    window.addEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);
    window.addEventListener(GROWING_AREA_UNDONE_EVENT, onRefresh);
  });
  afterEach(() => {
    window.removeEventListener(GLOBAL_SNACKBAR_EVENT, onSnackbar);
    window.removeEventListener(GROWING_AREA_UNDONE_EVENT, onRefresh);
  });

  const saveDirectly = async (length: number, previous: number | null = 20, count = 8) => {
    api.update.mockResolvedValueOnce({ data: {
      id: 1, name: 'Parzelle 1', length_m: length,
      bed_lengths: { count, previous_length_m: previous, length_m: length, batch_id: 7 },
    } });
    let saved: Field | undefined;
    await act(async () => { saved = await saveParcel(1, { name: 'Parzelle 1', location: 1 }); });
    return saved;
  };

  describe('after a save without a dialog', () => {
    it('names the beds and lengths, loads the areas again and offers undo for a shorter parcel', async () => {
      render(<GeometryChangeDialogHost canUndoRemoval />);
      const saved = await saveDirectly(18);

      expect(saved).toEqual({ id: 1, name: 'Parzelle 1', length_m: 18 });
      expect(messages).toHaveLength(1);
      expect(lastMessage()).toMatchObject({
        message: '8 Beete auch von 20 auf 18 m geändert.', severity: 'success', actionLabel: 'Rückgängig',
        autoHideDuration: 10000,
      });
      expect(refreshes).toBe(1);

      api.revertBatch.mockResolvedValueOnce({});
      await lastMessage().onAction?.();
      expect(api.revertBatch).toHaveBeenCalledWith(7);
      expect(lastMessage()).toMatchObject({ message: 'Gespeicherte Änderung rückgängig gemacht.' });
      expect(refreshes).toBe(2);
    });

    it('offers no undo to members, who may not revert', async () => {
      render(<GeometryChangeDialogHost />);
      await saveDirectly(18);
      expect(lastMessage().actionLabel).toBeUndefined();
    });

    it('leaves out an earlier length that differed between the beds', async () => {
      render(<GeometryChangeDialogHost />);
      await saveDirectly(10, null, 9);
      expect(lastMessage().message).toBe('9 Beete sind jetzt auch 10 m lang.');
    });

    it('offers only the earlier bed length for a longer parcel', async () => {
      render(<GeometryChangeDialogHost canUndoRemoval />);
      await saveDirectly(22);
      expect(lastMessage()).toMatchObject({
        message: '8 Beete auch von 20 auf 22 m geändert.', actionLabel: 'Beete wieder auf 20\u00a0m',
      });

      api.resetBeds.mockResolvedValueOnce({});
      await lastMessage().onAction?.();
      expect(api.resetBeds).toHaveBeenCalledWith(7, expect.any(String));
      expect(api.revertBatch).not.toHaveBeenCalled();
      expect(lastMessage().message).toBe('8 Beete sind wieder 20 m lang.');
      expect(refreshes).toBe(2);
    });

    it('explains a refused reset and offers an unconfirmed one again with the same request', async () => {
      render(<GeometryChangeDialogHost />);
      await saveDirectly(22);
      api.resetBeds.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'));
      await lastMessage().onAction?.();
      expect(lastMessage()).toMatchObject({ severity: 'error', actionLabel: 'Beete wieder auf 20\u00a0m' });

      api.resetBeds.mockRejectedValueOnce(refused(409, 'geometry_undo_changed'));
      await lastMessage().onAction?.();
      expect(api.resetBeds.mock.calls[1]).toEqual(api.resetBeds.mock.calls[0]);
      expect(lastMessage()).toEqual({
        severity: 'error',
        message: i18n.getFixedT('de', 'hierarchy')('geometryChange.errors.geometry_undo_changed'),
      });
    });

    it('uses the units of the project', async () => {
      render(<UsCustomaryProject><GeometryChangeDialogHost /></UsCustomaryProject>);
      await saveDirectly(21.9456, 20.0009);
      expect(lastMessage()).toMatchObject({
        message: '8 Beete auch von 65,62 auf 72 ft geändert.', actionLabel: 'Beete wieder auf 65,62\u00a0ft',
      });
    });

    it('says nothing about beds when none changed', async () => {
      render(<GeometryChangeDialogHost canUndoRemoval />);
      api.update.mockResolvedValueOnce({ data: { id: 1, length_m: 18 } });
      await saveParcel(1, { name: 'Parzelle 1', location: 1 });
      expect(messages).toEqual([]);
      expect(refreshes).toBe(0);
    });
  });

  describe('through the checked change', () => {
    it('saves without a dialog when no plan has to change, with one message for parcel and beds', async () => {
      api.preview.mockResolvedValueOnce(preview(18));
      api.confirm.mockResolvedValueOnce({ data: { batch_id: 9 } });
      render(<GeometryChangeDialogHost canUndoRemoval />);
      let done: Promise<unknown> = Promise.resolve();
      act(() => { done = requestGeometryChange(request(18)); });
      await expect(done).resolves.toBe(true);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(messages).toHaveLength(1);
      expect(lastMessage().message).toMatch(/^Ab .*2027 gelten 18 × 10 m .* 8 Beete auch von 20 auf 18 m geändert\.$/);
      api.revertBatch.mockResolvedValueOnce({});
      await lastMessage().onAction?.();
      expect(api.revertBatch).toHaveBeenCalledWith(9);
    });

    it('lists the plans of several beds once and saves all together', async () => {
      const plans = Array.from({ length: 7 }, (_, index) => ({
        id: index + 1, label: `Möhre · Beet ${index + 1}`, start: '2027-03-01', end: '2027-05-01',
        area_sqm: { old: 15, new: 13.5 }, row_length_m: null, row_count: null, plant_count: null,
      }));
      api.preview.mockResolvedValueOnce(preview(18, {
        can_confirm: false, token: null, conflicts: plans.map(plan => bedConflict(plan.id)),
        plan_shortening: { token: 'with-plans', plans },
      } as Partial<GeometryChangePreview>));
      api.confirm.mockResolvedValueOnce({ data: { batch_id: 9 } });
      render(<GeometryChangeDialogHost />, { wrapper: MemoryRouter });
      let done: Promise<unknown> = Promise.resolve();
      act(() => { done = requestGeometryChange(request(18)); });

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('8 Beete ändern sich mit: von 20 auf 18 m.')).toBeInTheDocument();
      expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
      expect(within(dialog).getByText('und 2 weitere')).toBeInTheDocument();
      expect(within(dialog).getAllByText(/15 → 13,5 m²/)).toHaveLength(7);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Alles zusammen kürzen' }));
      await expect(done).resolves.toBe(true);
      expect(api.confirm).toHaveBeenCalledWith('with-plans', expect.any(String));
    });

    it('names the beds that block the change and saves nothing on cancel', async () => {
      api.preview.mockResolvedValueOnce(preview(18, {
        can_confirm: false, token: null, conflicts: [1, 2, 3, 4, 5, 6, 7].map(bedConflict),
      }));
      render(<GeometryChangeDialogHost />);
      let done: Promise<unknown> = Promise.resolve();
      act(() => { done = requestGeometryChange(request(18)); });
      const dialog = await screen.findByRole('dialog');
      const alerts = within(dialog).getAllByRole('alert');
      expect(alerts).toHaveLength(5);
      expect(alerts[0]).toHaveTextContent(/^„Beet 1“: /);
      expect(within(dialog).getByText('und 2 weitere')).toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
      await expect(done).resolves.toBe(false);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(api.confirm).not.toHaveBeenCalled();
      expect(messages).toEqual([]);
    });
  });

  describe('from a resize in Graphic (#3364)', () => {
    const resized = (length: number): GeometryPreviewRequired => ({
      ...request(length),
      graphic_resize: { expected_revision: 3, view_season: 1, x: 0, y: 0 } as GeometryPreviewRequired['graphic_resize'],
    });
    const save = async (length: number) => {
      api.preview.mockResolvedValueOnce(preview(length));
      api.confirm.mockResolvedValueOnce({ data: { batch_id: 9, location_id: 1 } });
      render(<GeometryChangeDialogHost canUndoRemoval />);
      let done: Promise<unknown> = Promise.resolve();
      act(() => { done = requestGeometryChange(resized(length)); });
      await expect(done).resolves.toBe(true);
    };

    it.each([18, 22])('leaves the one message for %s m to Graphic, whose history undoes the same step', async length => {
      const committed: GeometryChangeCommitted[] = [];
      const showInGraphic = (event: Event) => {
        event.preventDefault();
        committed.push((event as CustomEvent<GeometryChangeCommitted>).detail);
      };
      window.addEventListener(GEOMETRY_CHANGE_COMMITTED_EVENT, showInGraphic);
      try {
        await save(length);
      } finally { window.removeEventListener(GEOMETRY_CHANGE_COMMITTED_EVENT, showInGraphic); }
      expect(committed).toHaveLength(1);
      expect(committed[0]).toMatchObject({ batchId: 9, graphicScope: { locationId: 1, season: 1 } });
      expect(committed[0].bedMessage).toMatch(new RegExp(`8 Beete auch von 20 auf ${length} m geändert\\.$`));
      expect(messages).toEqual([]);
    });

    it('offers undo of the whole step instead of only the beds when Graphic was left meanwhile', async () => {
      await save(22);
      expect(messages).toHaveLength(1);
      expect(lastMessage().actionLabel).toBe('Rückgängig');
      api.revertBatch.mockResolvedValueOnce({});
      await lastMessage().onAction?.();
      expect(api.revertBatch).toHaveBeenCalledWith(9);
      expect(api.resetBeds).not.toHaveBeenCalled();
    });
  });

  it('names the reset and its undo in the history', () => {
    const t = i18n.getFixedT('de', 'crops');
    const summary = (type: string, context: Record<string, unknown>) => getBatchSummary({
      is_batch: true, batch_operation_type: type, batch_context: { action: 'beds_reset', name: 'Parzelle 1', ...context },
    } as unknown as CropHistoryEntry, t);
    expect(summary('geometry_change', {})).toBe('Beete von Parzelle 1 auf frühere Länge gesetzt');
    expect(summary('batch_reverted', { reverted_operation_type: 'geometry_change' }))
      .toBe('Wiederhergestellt: Beete von Parzelle 1 auf frühere Länge gesetzt');
  });
});

describe('bedAreaOverflow', () => {
  const parcel = { id: 1, name: 'Parzelle', location: 1, length_m: 20, width_m: 6.75, area_sqm: 135 } as Field;
  const beds = (length: number, width = 0.75, count = 9) => Array.from({ length: count }, (_, id) => ({
    id, name: `Beet ${id}`, field: 1, length_m: length, width_m: width, area_sqm: length * width,
  } as Bed));

  it('counts beds of a shorter parcel with its new length, also where areas are rounded', () => {
    for (const length of [18, 18.33, 18.35, 7.77]) {
      const area = Math.round(length * 6.75 * 10) / 10;
      expect(bedAreaOverflow(beds(20), parcel, 1, { length, width: 6.75, area })).toBeNull();
    }
  });

  it('still refuses beds that are too wide together and a narrower parcel', () => {
    expect(bedAreaOverflow(beds(20, 0.8), parcel, 1, { length: 18, width: 6.75, area: 121.5 }))
      .toMatchObject({ limit: 121.5 });
    expect(bedAreaOverflow(beds(20), parcel, 1, { length: 20, width: 5, area: 100 })).toEqual({ sum: 135, limit: 100 });
  });

  it('keeps beds across the parcel and beds without both sides at their size', () => {
    const wide = { ...parcel, length_m: 20, width_m: 30, area_sqm: 600 } as Field;
    expect(bedAreaOverflow(beds(25, 1, 20), wide, 1, { length: 16, width: 30, area: 480 })?.sum).toBe(500);
    const declared = [{ id: 1, name: 'A', field: 1, area_sqm: 125 } as Bed];
    expect(bedAreaOverflow(declared, parcel, 1, { length: 18, width: 6.75, area: 121.5 })?.sum).toBe(125);
  });
});
