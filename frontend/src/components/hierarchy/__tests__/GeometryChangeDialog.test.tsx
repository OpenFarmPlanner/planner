import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';

import type { AreaRemovalEntries, AreaRemovalPreview, GeometryChangePreview, GeometryPreviewRequired, GeometryShortenedPlan } from '../../../api/types';
import i18n from '../../../i18n';
import type { UnitSystem } from '../../../utils/measurementConversion';
import { AffectedPlanList } from '../geometryChange/AffectedPlanList';
import { AreaRemovalDialog } from '../geometryChange/AreaRemovalDialog';
import { GeometryChangeDialog } from '../geometryChange/GeometryChangeDialog';
import {
  geometryPreviewRequest,
  registerAreaRemovalHandler,
  registerGeometryChangeHandler,
  requestGeometryChange,
  retireInsteadOfDelete,
} from '../geometryChange/geometryChangeBridge';

const { previewMock, confirmMock, removalPreviewMock, removalConfirmMock } = vi.hoisted(() => ({
  previewMock: vi.fn(), confirmMock: vi.fn(), removalPreviewMock: vi.fn(), removalConfirmMock: vi.fn(),
}));
vi.mock('../../../api/api', () => ({
  growingAreaGeometryAPI: { preview: previewMock, confirm: confirmMock },
  growingAreaRemovalAPI: { preview: removalPreviewMock, confirm: removalConfirmMock },
}));

const { unitSystem } = vi.hoisted(() => ({ unitSystem: { current: 'metric' as UnitSystem } }));
vi.mock('../../../hooks/useUnitSystem', () => ({ useUnitSystem: () => unitSystem.current }));

const facts = (width: number) => ({
  length_m: 10, width_m: width, area_sqm: 10 * width, measurement_basis: 'dimensions' as const,
  parent_id: 3,
});

const request: GeometryPreviewRequired = {
  code: 'geometry_preview_required', kind: 'bed', id: 42, name: 'Beet 42',
  version_id: 7, revision: 1, version_effective_from: '2025-10-01',
  season: 9, season_start: '2026-10-01', season_label: '26/27',
  previous: facts(1), proposed: facts(1.5),
};

function preview(overrides: Partial<GeometryChangePreview> = {}): GeometryChangePreview {
  return {
    kind: 'bed', id: 42, name: 'Beet 42', action: 'physical_change',
    effective_from: '2026-10-01', interval_end: null,
    target_version: { id: 7, revision: 1, effective_from: '2025-10-01', origin: 'legacy_observation' },
    continues_after: null, previous: facts(1), proposed: facts(1.5),
    affected_plans: { count: 1, results: [{ id: 5, label: 'Salat / Beet 42', start: '2026-09-25', end: '2026-10-15' }] },
    descendant_count: 0, conflicts: [], warnings: [], can_confirm: true, token: 'signed', ...overrides,
  };
}

describe('GeometryChangeDialog', () => {
  beforeEach(() => {
    previewMock.mockReset();
    confirmMock.mockReset();
  });

  it('keeps the full remaining count when a linked geometry preview has no pager', () => {
    const results = Array.from({ length: 20 }, (_, id) => ({
      id: id + 1, label: `Anbauplan ${id + 1}`, start: null, end: null,
    }));
    render(<MemoryRouter><AffectedPlanList plans={{ count: 25, results }} linked locale="de-AT" /></MemoryRouter>);
    expect(screen.getAllByRole('link')).toHaveLength(5);
    expect(screen.getByText('und 20 weitere')).toBeVisible();
  });

  it.each(['de', 'en', 'fr', 'es', 'it', 'pt', 'nl', 'sv'])(
    'shows recorded weights in the short form of the harvest list in %s (#3294)',
    async (language) => {
      await i18n.changeLanguage(language);
      try {
        const harvest = (quantity: string, unit: string) => ({
          kind: 'harvest' as const, quantity, unit,
        });
        const results = [{
          id: 1, label: 'Plan 1', start: null, end: null,
          facts: [harvest('3', 'kg'), harvest('500', 'g'), harvest('4', 'piece'), harvest('2', 'bunch')],
        }];
        render(<AffectedPlanList plans={{ count: 1, results }} locale={language} removal deleting />);
        const [kg, g, piece, bunch] = screen.getAllByRole('listitem').slice(1)
          .map((item) => item.textContent?.replace(/\s/g, ' '));
        expect(kg).toMatch(/3 kg$/);
        expect(g).toMatch(/500 g$/);
        expect(piece).toContain(`4 ${i18n.t('harvests:units.piece')}`);
        expect(bunch).toContain(`2 ${i18n.t('harvests:units.bunch')}`);
      } finally {
        await i18n.changeLanguage('de');
      }
    },
  );

  it('shows recorded weights in pounds and ounces in a US customary project (#3294)', () => {
    unitSystem.current = 'us_customary';
    try {
      const results = [{
        id: 1, label: 'Plan 1', start: null, end: null,
        facts: [
          { kind: 'harvest' as const, quantity: '3', unit: 'kg' },
          { kind: 'harvest' as const, quantity: '500', unit: 'g' },
        ],
      }];
      render(<AffectedPlanList plans={{ count: 1, results }} locale="de" removal deleting />);
      const [kg, g] = screen.getAllByRole('listitem').slice(1).map((item) => item.textContent?.replace(/\s/g, ' '));
      expect(kg).toMatch(/6,61 lb$/);
      expect(g).toMatch(/17,64 oz$/);
    } finally {
      unitSystem.current = 'metric';
    }
  });

  it('previews a physical change from the selected season and confirms it', async () => {
    previewMock.mockResolvedValue({ data: preview({
      warnings: [{ code: 'geometry_later_version_kept', effective_from: '2027-10-01' }],
    }) });
    confirmMock.mockResolvedValue({ data: {} });
    const onDone = vi.fn();
    render(<GeometryChangeDialog request={request} onDone={onDone} />);

    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(previewMock).toHaveBeenCalledWith(expect.objectContaining({
      action: 'physical_change', season: 9, width_m: 1.5, parent_id: 3,
    }));
    expect(confirmMock).toHaveBeenCalledWith('signed', expect.any(String));
  });

  it('shows blocking conflicts and keeps the confirmation disabled', async () => {
    previewMock.mockResolvedValue({ data: preview({
      can_confirm: false, token: null,
      conflicts: [{ code: 'geometry_capacity_exceeded', used_area_sqm: 12, area_sqm: 10 }],
    }) });
    render(<MemoryRouter><GeometryChangeDialog request={request} onDone={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText(/bis zu 12 m²/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Maße speichern' })).toBeDisabled();
  });

  describe('shortening the plans with their bed (#3357)', () => {
    const shortened = (id: number, overrides: Partial<GeometryShortenedPlan> = {}): GeometryShortenedPlan => ({
      id, label: `Kultur ${id} / Beet 42`, start: '2026-10-05', season: null, linkable: true,
      area_sqm: { old: 24, new: 21.6 }, row_count: null, row_length_m: null, plant_count: null, ...overrides,
    });
    const blocked = (plans: GeometryShortenedPlan[] | null) => preview({
      can_confirm: false, token: null,
      conflicts: [{ code: 'geometry_capacity_exceeded', used_area_sqm: 24, area_sqm: 21.6 }],
      plan_shortening: plans && { plans, token: 'signed-with-plans' },
    });
    const open = (onDone = vi.fn()) => {
      render(<MemoryRouter><GeometryChangeDialog request={request} onDone={onDone} /></MemoryRouter>);
      return onDone;
    };

    it('lists every new value and saves the bed and its plans with the keyboard', async () => {
      previewMock.mockResolvedValue({ data: blocked([
        shortened(5, { row_length_m: { old: 20, new: 18 }, plant_count: { old: 790, new: 720 } }),
        shortened(6, { row_count: { old: 66, new: 60 } }),
      ]) });
      confirmMock.mockResolvedValue({ data: {} });
      const onDone = open();
      const action = await screen.findByRole('button', { name: 'Beet und Anbaupläne kürzen' });
      const rows = screen.getAllByRole('listitem').map(item => item.textContent?.replaceAll('\u00a0', ' '));
      expect(rows).toEqual([
        'Kultur 5 / Beet 42: 24 → 21,6 m² · Reihenlänge 20 → 18 m · Pflanzen 790 → 720',
        'Kultur 6 / Beet 42: 24 → 21,6 m² · Reihen 66 → 60',
      ]);
      expect(screen.getByRole('button', { name: 'Maße speichern' })).toBeDisabled();
      expect(confirmMock).not.toHaveBeenCalled();

      action.focus();
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
      expect(confirmMock).toHaveBeenCalledExactlyOnceWith('signed-with-plans', expect.any(String));
    });

    it('shows feet and square feet in US projects', async () => {
      unitSystem.current = 'us_customary';
      try {
        previewMock.mockResolvedValue({ data: blocked([shortened(5, {
          area_sqm: { old: 18.580608, new: 13.935456 }, row_length_m: { old: 15.24, new: 11.43 },
        })]) });
        open();
        const item = await screen.findByRole('listitem');
        expect(item.textContent?.replaceAll('\u00a0', ' ')).toBe(
          'Kultur 5 / Beet 42: 200 → 150 ft² · Reihenlänge 50 → 37,5 ft',
        );
      } finally {
        unitSystem.current = 'metric';
      }
    });

    it('changes nothing on cancel', async () => {
      previewMock.mockResolvedValue({ data: blocked([shortened(5)]) });
      const onDone = open();
      expect(await screen.findByRole('button', { name: 'Beet und Anbauplan kürzen' })).toBeEnabled();
      await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
      expect(onDone).toHaveBeenCalledWith(false);
      expect(confirmMock).not.toHaveBeenCalled();
    });

    it('keeps the refusal with its plan list when nothing is offered', async () => {
      previewMock.mockResolvedValue({ data: blocked(null) });
      open();
      expect(await screen.findByRole('link', { name: 'Salat / Beet 42' })).toBeVisible();
      expect(screen.queryByRole('button', { name: /kürzen/ })).not.toBeInTheDocument();
    });

    it('collapses many plans and tells plans of the same crop apart', async () => {
      previewMock.mockResolvedValue({ data: blocked(Array.from({ length: 8 }, (_, index) => (
        shortened(index + 1, { label: 'Salat / Beet 42', start: `2026-10-0${index + 1}` })
      ))) });
      open();
      expect(await screen.findByRole('link', { name: /^Salat \/ Beet 42 · 0?1\.10\.2026$/ })).toBeVisible();
      const more = screen.getByText('und 3 weitere');
      expect(more.closest('details')).not.toHaveAttribute('open');
      await userEvent.click(more);
      expect(more.closest('details')).toHaveAttribute('open');
      expect(screen.getAllByRole('link')).toHaveLength(8);
    });

    it('checks again after a stale offer and keeps the focus in the dialog', async () => {
      previewMock.mockResolvedValueOnce({ data: blocked([shortened(5)]) })
        .mockResolvedValueOnce({ data: blocked([shortened(5, { area_sqm: { old: 22, new: 19.8 } })]) });
      confirmMock.mockRejectedValue(new AxiosError('stale', '409', undefined, undefined, {
        status: 409, data: { code: 'geometry_preview_stale' }, statusText: '', headers: {}, config: { headers: new AxiosHeaders() },
      }));
      const onDone = open();
      await userEvent.click(await screen.findByRole('button', { name: 'Beet und Anbauplan kürzen' }));
      expect(await screen.findByText(/22 → 19,8 m²/)).toBeInTheDocument();
      expect(screen.getByText(/haben sich inzwischen geändert/)).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /Maße von/ })).toHaveFocus();
      expect(onDone).not.toHaveBeenCalled();
    });
  });

  it('lets the grower preview and confirm a later season without changing the original selection', async () => {
    previewMock.mockResolvedValueOnce({ data: preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      suggested_season: { id: 10, label: '27/28', start_date: '2027-10-01' },
    }) }).mockResolvedValueOnce({ data: preview({
      effective_from: '2027-10-01', previous: facts(1.2), token: 'signed-later',
    }) });
    confirmMock.mockResolvedValue({ data: {} });
    const onDone = vi.fn();
    render(<MemoryRouter><GeometryChangeDialog request={{
      ...request, version_effective_from: '2026-11-28', physical_change_available: true,
    }} onDone={onDone} /></MemoryRouter>);

    expect(await screen.findByRole('heading', {
      name: 'Maße von „Beet 42“ können für 26/27 nicht geändert werden',
    })).toBeInTheDocument();
    expect(screen.getByText(/Auf diesem Beet wurde 26\/27 bereits angebaut oder der Pflanztermin ist erreicht:/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Maße speichern' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schließen' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Saison 27/28 wählen' }));
    expect(previewMock).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'physical_change', season: 10 }));
    expect(await screen.findByText(/Bisher: 10 × 1,2 m/)).toBeInTheDocument();
    expect(confirmMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Maße speichern' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith('later_season'));
    expect(confirmMock).toHaveBeenCalledWith('signed-later', expect.any(String));
  });

  it('explains no later season, switches to correction with focus, and saves only after confirmation', async () => {
    previewMock.mockResolvedValueOnce({ data: preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      suggested_season: null,
      later_season_block: { reason: 'no_later_season' },
    }) }).mockResolvedValueOnce({ data: preview({
      action: 'correction', effective_from: '2025-10-01', interval_end: '2026-09-30',
      target_version: { id: 7, revision: 1, effective_from: '2025-10-01', origin: 'new_area' },
      token: 'signed-correction',
    }) });
    confirmMock.mockResolvedValue({ data: { batch_id: 99 } });
    const onDone = vi.fn();
    render(<MemoryRouter><GeometryChangeDialog request={{ ...request, correction_available: true }} onDone={onDone} /></MemoryRouter>);

    expect(await screen.findByText(/Wurde das Beet wirklich umgebaut\? Lege zuerst die nächste Saison an/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Salat / Beet 42' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Maße speichern' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Falsche Maße berichtigen' }));
    const heading = await screen.findByRole('heading', { name: 'Falsche Maße berichtigen' });
    expect(heading).toHaveFocus();
    expect(previewMock).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'correction', version_id: 7, revision: 1, width_m: 1.5, length_m: 10,
    }));
    expect(await screen.findByText(/ändern sich rückwirkend/)).toBeInTheDocument();
    expect(confirmMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Maße speichern' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
    expect(confirmMock).toHaveBeenCalledWith('signed-correction', expect.any(String));
  });

  it('hides the correction button without permission or an active recorded version', async () => {
    const blocked = preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      later_season_block: { reason: 'no_later_season' },
    });
    previewMock.mockResolvedValue({ data: blocked });

    const { unmount } = render(
      <MemoryRouter>
        <GeometryChangeDialog request={{ ...request, correction_available: true }} canCorrectMeasurements={false} onDone={vi.fn()} />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Wurde das Beet wirklich umgebaut/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Falsche Maße berichtigen' })).not.toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter>
        <GeometryChangeDialog request={{ ...request, correction_available: false }} onDone={vi.fn()} />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Wurde das Beet wirklich umgebaut/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Falsche Maße berichtigen' })).not.toBeInTheDocument();
  });

  it('shows the specific conflict and saves nothing when a switched correction does not fit', async () => {
    previewMock.mockResolvedValueOnce({ data: preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      later_season_block: { reason: 'no_later_season' },
    }) }).mockResolvedValueOnce({ data: preview({
      action: 'correction', can_confirm: false, token: null,
      conflicts: [{ code: 'bed_larger_than_parcel', area_sqm: 30, limit: 20 }],
    }) });
    const onDone = vi.fn();
    render(<MemoryRouter><GeometryChangeDialog request={{ ...request, correction_available: true }} onDone={onDone} /></MemoryRouter>);

    await userEvent.click(await screen.findByRole('button', { name: 'Falsche Maße berichtigen' }));
    expect(await screen.findByText('Das Beet ist größer als die Parzelle (20 m²).')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Maße speichern' })).toBeDisabled();
    expect(confirmMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(onDone).toHaveBeenCalledWith(false);
  });

  it('names continuing cultivation with harvest end for annuals and unlocks the later season on recheck', async () => {
    previewMock.mockResolvedValueOnce({ data: preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      later_season_block: {
        reason: 'continuing_cultivation',
        season: { id: 10, label: '27/28', start_date: '2027-10-01' },
        plans: [{ id: 5, label: 'Karotten / Beet 42', is_perennial: false, linkable: true }],
        plan_count: 1,
      },
    }) }).mockResolvedValueOnce({ data: preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      suggested_season: { id: 10, label: '27/28', start_date: '2027-10-01' },
      later_season_block: null,
    }) });
    render(<MemoryRouter><GeometryChangeDialog request={request} onDone={vi.fn()} /></MemoryRouter>);

    expect(await screen.findByText('Karotten / Beet 42 läuft noch. Erfasse zuerst das Ernteende oder den Räumungstermin.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Erneut prüfen' }));
    expect(await screen.findByRole('button', { name: 'Saison 27/28 wählen' })).toBeInTheDocument();
  });

  it('asks only for the clearing date when a perennial crop blocks later seasons', async () => {
    previewMock.mockResolvedValue({ data: preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      later_season_block: {
        reason: 'continuing_cultivation',
        season: { id: 10, label: '27/28', start_date: '2027-10-01' },
        plans: [{ id: 8, label: 'Spargel / Beet 42', is_perennial: true, linkable: true }],
        plan_count: 1,
      },
    }) });
    render(<MemoryRouter><GeometryChangeDialog request={request} onDone={vi.fn()} /></MemoryRouter>);

    expect(await screen.findByText('Spargel / Beet 42 läuft noch. Erfasse zuerst den Räumungstermin.')).toBeInTheDocument();
    expect(screen.queryByText(/Ernteende/)).not.toBeInTheDocument();
  });

  it('names another check failure in a later season instead of continuing cultivation', async () => {
    previewMock.mockResolvedValue({ data: preview({
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'plans', plans: preview().affected_plans },
      later_season_block: {
        reason: 'conflict',
        season: { id: 10, label: '27/28', start_date: '2027-10-01' },
        conflicts: [{ code: 'geometry_capacity_exceeded', used_area_sqm: 12, area_sqm: 10 }],
      },
    }) });
    render(<MemoryRouter><GeometryChangeDialog request={request} onDone={vi.fn()} /></MemoryRouter>);

    expect(await screen.findByText(
      'In Saison 27/28 nicht möglich: Die Anbaupläne belegen hier bis zu 12 m², die Fläche hätte nur 10 m².',
    )).toBeInTheDocument();
    expect(screen.queryByText(/läuft noch/)).not.toBeInTheDocument();
  });

  it('reports a task-only block without pointing to a planting plan', async () => {
    previewMock.mockResolvedValue({ data: preview({
      kind: 'field', name: 'Parzelle Nord',
      can_confirm: false, token: null, conflicts: [{ code: 'geometry_physical_use' }],
      physical_use: { source: 'tasks', plans: { count: 0, results: [] } },
      later_season_block: { reason: 'no_later_season' },
    }) });
    render(<MemoryRouter><GeometryChangeDialog request={{ ...request, kind: 'field', name: 'Parzelle Nord' }} onDone={vi.fn()} /></MemoryRouter>);

    expect(await screen.findByText('Auf dieser Parzelle gibt es für 26/27 bereits begonnene oder erledigte Aufgaben.')).toBeInTheDocument();
    expect(screen.queryByText(/angebaut oder der Pflanztermin/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Salat / Beet 42' })).not.toBeInTheDocument();
  });

  it('requires a separate confirmation for an explicit correction', async () => {
    previewMock.mockResolvedValue({ data: preview({
      action: 'correction', effective_from: '2025-10-01', interval_end: '2026-09-30',
      target_version: { id: 7, revision: 1, effective_from: '2025-10-01', origin: 'new_area' },
    }) });
    confirmMock.mockResolvedValue({ data: {} });
    const onDone = vi.fn();
    render(<GeometryChangeDialog request={{ ...request, measurement_action: 'correction' }} onDone={onDone} />);
    expect(await screen.findByText(/ändern sich rückwirkend/)).toBeInTheDocument();
    expect(previewMock).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'correction', version_id: 7, revision: 1,
    }));
    expect(confirmMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Maße speichern' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
  });

  it('keeps the normal edit season-effective if the chronology requires attention', async () => {
    previewMock.mockRejectedValue(new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', headers: {}, config: { headers: new AxiosHeaders() },
      data: { code: 'geometry_not_recorded_at_date' },
    }));
    render(<GeometryChangeDialog request={{ ...request, season_start: '2025-01-01' }} onDone={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Zum Beginn dieser Saison fehlen Maße.');
    expect(previewMock).toHaveBeenCalledWith(expect.objectContaining({ action: 'physical_change', season: 9 }));
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it('rechecks a stale automatic preview without silently confirming the replacement', async () => {
    previewMock.mockResolvedValueOnce({ data: preview() }).mockResolvedValueOnce({ data: preview({ token: 'fresh' }) });
    confirmMock.mockRejectedValueOnce(new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', headers: {}, config: { headers: new AxiosHeaders() },
      data: { code: 'geometry_preview_stale' },
    })).mockResolvedValueOnce({ data: {} });
    const onDone = vi.fn();
    render(<GeometryChangeDialog request={request} onDone={onDone} />);
    const save = await screen.findByRole('button', { name: 'Maße speichern' });
    await waitFor(() => expect(save).toBeEnabled());
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    await userEvent.click(save);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
    expect(confirmMock).toHaveBeenLastCalledWith('fresh', expect.any(String));
  });

});

describe('geometryChangeBridge', () => {
  it('recognizes the conflict and hands it to the registered handler', async () => {
    const error = new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: request, headers: {},
      config: { headers: new AxiosHeaders() },
    });
    expect(geometryPreviewRequest(error)).toEqual(request);
    expect(geometryPreviewRequest(new Error('other'))).toBeNull();
    expect(await requestGeometryChange(request)).toBe(false);
    const unregister = registerGeometryChangeHandler(async () => true);
    expect(await requestGeometryChange(request)).toBe(true);
    unregister();
    expect(await requestGeometryChange(request)).toBe(false);
  });
});

describe('checked removal bridge', () => {
  const inUse = {
    code: 'area_in_use' as const, kind: 'bed' as const, id: 42, name: 'Beet 42',
    version_id: 7, revision: 1, version_effective_from: '2025-10-01',
    season: 9, season_start: '2026-10-01', season_label: '26/27',
  };

  it('routes only protected-area deletions to the shared removal preview', async () => {
    const refused = new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: inUse, headers: {},
      config: { headers: new AxiosHeaders() },
    });
    expect(await retireInsteadOfDelete(new Error('other'))).toBeNull();
    expect(await retireInsteadOfDelete(refused)).toBe(false);
    const handler = vi.fn(async () => ({
      kind: 'bed' as const, name: 'Beet 42', count: 1, season_label: '26/27', batch_id: 7,
      targets: [{ id: 42, name: 'Beet 42', outcome: 'retire' as const }],
    }));
    const unregister = registerAreaRemovalHandler(handler);
    try {
      expect(await retireInsteadOfDelete(refused)).toBe(true);
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'bed', targets: [{ id: 42, name: 'Beet 42' }], season: 9,
      }));
    } finally {
      unregister();
    }
  });
});

describe('AreaRemovalDialog', () => {
  const removal = (overrides: Partial<AreaRemovalPreview> = {}): AreaRemovalPreview => ({
    kind: 'field', season: 9, season_label: '2026',
    targets: [{
      id: 5, name: 'Frühbeete Nord', outcome: 'retire', descendants: { total: 2 },
      effective_from: '2026-01-01', suggested_season: null, conflicts: [],
    }],
    conflicts: [], can_confirm: true, suggested_season: null, token: 'signed', ...overrides,
  });

  beforeEach(() => {
    removalPreviewMock.mockReset();
    removalConfirmMock.mockReset();
  });

  it('immediately confirms one matching reversible preview without opening a dialog', async () => {
    removalPreviewMock.mockResolvedValue({ data: removal() });
    removalConfirmMock.mockResolvedValue({ data: { batch_id: 18 } });
    const onDone = vi.fn();
    render(<AreaRemovalDialog canUndoRemoval request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9,
    }} onDone={onDone} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ batch_id: 18 }));
    expect(removalConfirmMock).toHaveBeenCalledExactlyOnceWith({
      token: 'signed', request_id: expect.any(String), graphic_layout: undefined, graphic_history: undefined,
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reports a failed check without sending a mutation', async () => {
    removalPreviewMock.mockRejectedValue(new Error('Preview unavailable'));
    render(<AreaRemovalDialog canUndoRemoval request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9,
    }} onDone={vi.fn()} />);
    expect(await screen.findByText('Die Entfernung konnte nicht geprüft werden.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();
    expect(removalConfirmMock).not.toHaveBeenCalled();
  });

  it('reconciles an automatic attempt made stale by another removal', async () => {
    removalPreviewMock.mockResolvedValueOnce({ data: removal() }).mockResolvedValueOnce({ data: removal({
      token: null, can_confirm: false, conflicts: [{ code: 'geometry_area_retired' }],
    }) });
    removalConfirmMock.mockRejectedValue(new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: { code: 'geometry_preview_stale' }, headers: {},
      config: { headers: new AxiosHeaders() },
    }));
    const onDone = vi.fn();
    const onReconcile = vi.fn();
    render(<AreaRemovalDialog canUndoRemoval request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9, onReconcile,
    }} onDone={onDone} />);
    expect(await screen.findByText(/bereits nicht mehr verfügbar/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();
    expect(removalPreviewMock).toHaveBeenCalledTimes(2);
    expect(removalConfirmMock).toHaveBeenCalledTimes(1);
    expect(onReconcile).toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('only offers removal from a later valid season for a future-created area with a plan', async () => {
    const first = { code: 'geometry_retirement_before_creation', effective_from: '2027-01-01', area_id: 5 };
    const planned = { code: 'geometry_retirement_plans', count: 1, area_id: 5 };
    removalPreviewMock.mockResolvedValueOnce({ data: removal({
      kind: 'bed', can_confirm: false, token: null, conflicts: [first, planned],
      suggested_season: { id: 11, label: '2028', start_date: '2028-01-01' },
      targets: [{
        ...removal().targets[0], name: 'Planbeet 4', effective_from: '2026-01-01',
        conflicts: [first, planned], affected_plans: { count: 1, results: [{
          id: 17, label: 'Salat / Planbeet 4', start: '2027-04-01', end: '2027-06-01',
          season: { id: 10, label: '2027', start_date: '2027-01-01' },
        }] },
      }],
    }) }).mockResolvedValueOnce({ data: removal({ season: 11, season_label: '2028' }) });
    render(<MemoryRouter><AreaRemovalDialog canUndoRemoval request={{
      kind: 'bed', targets: [{ id: 5, name: 'Planbeet 4' }], season: 9,
    }} onDone={vi.fn()} /></MemoryRouter>);
    expect(await screen.findByText('Entfernen ist in der ausgewählten Saison nicht möglich.')).toBeVisible();
    expect(screen.getByRole('link', { name: /Salat \/ Planbeet 4/ }))
      .toHaveAttribute('href', '/app/planting-plans/17?sourceSeason=10');
    expect(screen.queryByText(/Wird .*ab Saison 2026 entfernt/)).not.toBeInTheDocument();
    expect(screen.queryByText(/In früheren Saisonen/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();
    expect(screen.getByText(/Frühestmögliche Entfernung: Saison 2028/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Saison 2028 wählen' }));
    expect(await screen.findByText(/ab Saison 2028 entfernt/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeEnabled();
    expect(removalConfirmMock).not.toHaveBeenCalled();
  });

  it('names the real conflict and rechecks from the suggested season without a measurement edit', async () => {
    removalPreviewMock.mockResolvedValueOnce({ data: removal({
      can_confirm: false, token: null,
      conflicts: [{ code: 'geometry_retirement_before_record', effective_from: '2026-11-28', area_id: 5 }],
      suggested_season: { id: 10, label: '2027', start_date: '2027-01-01' },
    }) }).mockResolvedValueOnce({ data: removal({
      season: 10, season_label: '2027',
      targets: [{
        id: 5, name: 'Frühbeete Nord', outcome: 'retire', descendants: { total: 2 },
        effective_from: '2027-01-01', suggested_season: null, conflicts: [],
      }],
    }) });
    removalConfirmMock.mockResolvedValue({ data: { batch_id: 1 } });
    const onDone = vi.fn();
    render(<AreaRemovalDialog request={{ kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9 }}
      onDone={onDone} />);
    expect(await screen.findByText(/Die Fläche ist erst ab 28\.11\.2026 dokumentiert/)).toBeInTheDocument();
    expect(screen.queryByText(/Korrigiere/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Saison 2027 wählen' }));
    expect(removalPreviewMock).toHaveBeenLastCalledWith({ kind: 'field', ids: [5], season: 10, resolution: 'keep' }, expect.any(AbortSignal));
    expect(await screen.findByText(/ab Saison 2027 entfernt/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Entfernen' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Entfernen' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ batch_id: 1 }));
    expect(removalConfirmMock).toHaveBeenCalledWith({
      token: 'signed', request_id: expect.any(String), graphic_layout: undefined, graphic_history: undefined,
    });
  });

  it('shows no season choice when no later season is valid', async () => {
    removalPreviewMock.mockResolvedValue({ data: removal({
      can_confirm: false, token: null,
      conflicts: [{ code: 'geometry_retirement_plans', count: 1, area_id: 5 }],
    }) });
    render(<AreaRemovalDialog request={{ kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9 }}
      onDone={vi.fn()} />);
    expect(await screen.findByText(/1 Anbauplan reicht in diese oder eine spätere Saison/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /wählen/ })).not.toBeInTheDocument();
  });

  it('links to an affected future plan and rechecks the same season after deliberate resolution', async () => {
    const conflict = { code: 'geometry_retirement_plans', count: 1, area_id: 5 };
    removalPreviewMock.mockResolvedValueOnce({ data: removal({
      can_confirm: false, token: null, conflicts: [conflict],
      targets: [{
        id: 5, name: 'Frühbeete Nord', outcome: 'retire', descendants: { total: 2 },
        effective_from: '2026-01-01', suggested_season: null, conflicts: [conflict],
        affected_plans: { count: 1, results: [{
          id: 15, label: 'Herbstsalat', start: null, end: null, linkable: true,
          season: { id: 10, label: '2027', start_date: '2027-01-01' },
        }] },
      }],
    }) }).mockResolvedValueOnce({ data: removal() });
    const onDone = vi.fn();
    render(<MemoryRouter><AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9,
    }} onDone={onDone} /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'Herbstsalat · 2027' });
    expect(link).toHaveAttribute('href', '/app/planting-plans/15?sourceSeason=10');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Erneut prüfen' })).toBeNull();
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Entfernen' })).toBeEnabled());
    expect(removalPreviewMock).toHaveBeenLastCalledWith({ kind: 'field', ids: [5], season: 9, resolution: 'keep' }, expect.any(AbortSignal));
    expect(removalConfirmMock).not.toHaveBeenCalled();
  });

  it('links recorded-use plans and exact tasks, keeps missing targets as text, and refreshes on return', async () => {
    const origin = { id: 9, label: '2026', start_date: '2026-01-01' };
    const conflict = {
      code: 'geometry_retirement_recorded_use', area_id: 5,
      tasks: [{ id: 95, title: 'Jäten', season: origin, linkable: true },
        { id: 96, title: 'Ältere Aufgabe', linkable: false }],
    };
    const recorded = removal({
      season: 9, can_confirm: false, token: null, conflicts: [conflict],
      targets: [{
        ...removal().targets[0], conflicts: [conflict],
        affected_plans: { count: 2, results: [
          { id: 15, label: 'Salat / Frühbeete Nord', start: null, end: null, season: origin },
          { id: 16, label: 'Aus archivierter Saison', start: null, end: null, linkable: false },
        ] },
      }],
    });
    removalPreviewMock.mockResolvedValue({ data: recorded });
    const onDone = vi.fn();
    render(<MemoryRouter><AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9,
    }} onDone={onDone} /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: 'Salat / Frühbeete Nord · 2026' }))
      .toHaveAttribute('href', '/app/planting-plans/15?sourceSeason=9');
    const task = screen.getByRole('link', { name: 'Jäten · 2026' });
    expect(task).toHaveAttribute('href', '/app/dashboard?taskId=95&taskSeason=9');
    expect(screen.getByText('Aus archivierter Saison').closest('a')).toBeNull();
    expect(screen.getByText('Ältere Aufgabe').closest('a')).toBeNull();
    task.addEventListener('click', event => event.preventDefault());
    fireEvent.click(task);
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(removalPreviewMock).toHaveBeenCalledTimes(2));
    expect(removalPreviewMock).toHaveBeenLastCalledWith({ kind: 'field', ids: [5], season: 9, resolution: 'keep' }, expect.any(AbortSignal));
    expect(screen.queryByRole('button', { name: 'Erneut prüfen' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();
    expect(removalConfirmMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('localizes automatic plan tasks in a German removal preview and preserves manual titles', async () => {
    const season = { id: 9, label: '2026', start_date: '2026-01-01' };
    const tasks: AreaRemovalEntries['tasks'] = [
      { id: 95, title: 'Direct sowing', origin: 'automatic', source_key: 'plan:15:event:sowing', status: 'completed', season },
      { id: 96, title: 'Transplant', origin: 'automatic', source_key: 'plan:15:event:planting', status: 'pending', season },
      { id: 97, title: 'Start harvesting', origin: 'automatic', source_key: 'plan:15:event:harvest_start', status: 'pending', season },
      { id: 98, title: 'Direct sowing', origin: 'manual', status: 'pending', season },
      { id: 99, title: 'Direktsaat', origin: 'manual', status: 'completed', season },
    ];
    removalPreviewMock.mockResolvedValue({ data: removal({
      targets: [{
        ...removal().targets[0], entries: {
          tasks, task_count: tasks.length, plan_count: 1, unassign_plans: 0, unassign_tasks: 0, actuals: 0,
          allocations: 0, losses: 0, completed_tasks: 2, attachments: 0, delete_restricted: true,
        },
      }],
    }) });
    render(<MemoryRouter><AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9,
    }} onDone={vi.fn()} /></MemoryRouter>);

    expect(await screen.findByRole('link', { name: 'Direktsaat · 2026 · Erledigt · #95' }))
      .toHaveAttribute('href', '/app/dashboard?taskId=95&taskSeason=9');
    expect(screen.getByRole('link', { name: 'Direktsaat · 2026 · Erledigt · #99' }))
      .toHaveAttribute('href', '/app/dashboard?taskId=99&taskSeason=9');
    expect(screen.getByRole('link', { name: 'Pflanzen · 2026 · Offen' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Ernte beginnen · 2026 · Offen' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Direct sowing · 2026 · Offen' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /Transplant|Start harvesting/ })).not.toBeInTheDocument();
  });

  it('checks the positions Graphic currently shows and refreshes an outdated layout before a recheck', async () => {
    const stale = new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: { code: 'geometry_preview_stale' }, headers: {},
      config: { headers: new AxiosHeaders() },
    });
    removalPreviewMock.mockRejectedValueOnce(stale).mockResolvedValueOnce({ data: removal() });
    removalConfirmMock.mockResolvedValue({ data: { batch_id: 18 } });
    const shown = [
      { scene_revision: 'a'.repeat(64), inferred_positions: [{ id: 6, x: 20, y: 30 }] },
      { scene_revision: 'b'.repeat(64), inferred_positions: [{ id: 6, x: 20, y: 30 }],
        location_boundary: { x: 10, y: 10 } },
    ];
    const graphicLayout = vi.fn(() => shown[graphicLayout.mock.calls.length - 1]);
    const onReconcile = vi.fn();
    const onDone = vi.fn();
    render(<AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9, onReconcile, graphicLayout,
      graphicHistory: true,
    }} onDone={onDone} />);
    expect(await screen.findByText('Die Prüfung ist abgelaufen. Prüfe die Änderung erneut.')).toBeVisible();
    expect(onReconcile).toHaveBeenCalledTimes(1);
    expect(removalPreviewMock.mock.calls[0][0]).toMatchObject({ graphic_layout: shown[0] });
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'Erneut prüfen' }));
    expect(removalPreviewMock.mock.calls[1][0]).toMatchObject({ graphic_layout: shown[1] });
    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ batch_id: 18 }));
    expect(removalConfirmMock).toHaveBeenCalledExactlyOnceWith({
      token: 'signed', request_id: expect.any(String), graphic_layout: shown[1], graphic_history: true,
    });
  });

  it('keeps a stale check busy until Graphic shows the refreshed layout', async () => {
    const stale = new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: { code: 'geometry_preview_stale' }, headers: {},
      config: { headers: new AxiosHeaders() },
    });
    removalPreviewMock.mockRejectedValueOnce(stale).mockResolvedValueOnce({ data: removal() });
    const before = { scene_revision: 'a'.repeat(64), inferred_positions: [{ id: 6, x: 20, y: 30 }] };
    const after = { scene_revision: 'b'.repeat(64), inferred_positions: [{ id: 6, x: 25, y: 30 }] };
    let shown = before;
    let showRefreshed!: () => void;
    const onReconcile = vi.fn(() => new Promise<void>(resolve => {
      showRefreshed = () => { shown = after; resolve(); };
    }));
    render(<AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9, onReconcile,
      graphicLayout: () => shown,
    }} onDone={vi.fn()} />);
    await waitFor(() => expect(onReconcile).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('status')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Erneut prüfen' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entfernen' })).toBeDisabled();

    await act(async () => { showRefreshed(); });
    expect(await screen.findByText('Die Prüfung ist abgelaufen. Prüfe die Änderung erneut.')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Erneut prüfen' }));
    expect(removalPreviewMock.mock.calls[1][0]).toMatchObject({ graphic_layout: after });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Entfernen' })).toBeEnabled());
  });

  it('does not recheck when the refresh finishes after the removal dialog closed', async () => {
    removalPreviewMock.mockResolvedValue({ data: removal() });
    removalConfirmMock.mockRejectedValueOnce(new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: { code: 'geometry_preview_stale' }, headers: {},
      config: { headers: new AxiosHeaders() },
    }));
    let showRefreshed!: () => void;
    const onReconcile = vi.fn(() => new Promise<void>(resolve => { showRefreshed = resolve; }));
    const { unmount } = render(<AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9, onReconcile,
    }} onDone={vi.fn()} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }));
    await waitFor(() => expect(onReconcile).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => { showRefreshed(); });
    expect(removalPreviewMock).toHaveBeenCalledTimes(1);
    expect(removalConfirmMock).toHaveBeenCalledTimes(1);
  });

  it('rechecks a removal that became stale only after Graphic shows the refreshed layout', async () => {
    const stale = new AxiosError('Conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: { code: 'geometry_preview_stale' }, headers: {},
      config: { headers: new AxiosHeaders() },
    });
    removalPreviewMock.mockResolvedValue({ data: removal() });
    removalConfirmMock.mockRejectedValueOnce(stale).mockResolvedValueOnce({ data: { batch_id: 18 } });
    const before = { scene_revision: 'a'.repeat(64), inferred_positions: [{ id: 6, x: 20, y: 30 }] };
    const after = { scene_revision: 'b'.repeat(64), inferred_positions: [{ id: 6, x: 25, y: 30 }] };
    let shown = before;
    let showRefreshed!: () => void;
    const onReconcile = vi.fn(() => new Promise<void>(resolve => {
      showRefreshed = () => { shown = after; resolve(); };
    }));
    const onDone = vi.fn();
    render(<AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season: 9, onReconcile,
      graphicLayout: () => shown, graphicHistory: true,
    }} onDone={onDone} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Entfernen' }));
    await waitFor(() => expect(onReconcile).toHaveBeenCalledTimes(1));
    expect(removalConfirmMock).toHaveBeenNthCalledWith(1, {
      token: 'signed', request_id: expect.any(String), graphic_layout: before, graphic_history: true,
    });
    expect(removalPreviewMock).toHaveBeenCalledTimes(1);

    await act(async () => { showRefreshed(); });
    expect(await screen.findByText('Die Fläche oder ihre Anbaudaten wurden geändert. Die Prüfung wurde aktualisiert.'))
      .toBeVisible();
    expect(removalPreviewMock).toHaveBeenCalledTimes(2);
    expect(removalPreviewMock.mock.calls[1][0]).toMatchObject({ graphic_layout: after });
    expect(screen.queryByText('Die Prüfung ist abgelaufen. Prüfe die Änderung erneut.')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Entfernen' }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ batch_id: 18 }));
    expect(removalConfirmMock).toHaveBeenLastCalledWith({
      token: 'signed', request_id: expect.any(String), graphic_layout: after, graphic_history: true,
    });
  });

  it('ignores a delayed preview from an earlier request', async () => {
    let finishOld!: (result: { data: AreaRemovalPreview }) => void;
    const old = new Promise<{ data: AreaRemovalPreview }>(resolve => { finishOld = resolve; });
    removalPreviewMock.mockReturnValueOnce(old).mockResolvedValueOnce({ data: removal({ season: 10, season_label: '2027' }) });
    const onDone = vi.fn();
    const display = (season: number) => <AreaRemovalDialog request={{
      kind: 'field', targets: [{ id: 5, name: 'Frühbeete Nord' }], season,
    }} onDone={onDone} />;
    const { rerender } = render(display(9));
    await waitFor(() => expect(removalPreviewMock).toHaveBeenCalledTimes(1));
    const oldSignal: AbortSignal = removalPreviewMock.mock.calls[0][1];
    rerender(display(10));
    expect(oldSignal.aborted).toBe(true);
    expect(await screen.findByText(/ab Saison 2027 entfernt/)).toBeVisible();
    await act(async () => finishOld({ data: removal({ token: 'stale' }) }));
    expect(screen.getByText(/ab Saison 2027 entfernt/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    expect(onDone).toHaveBeenCalledWith(null);
    expect(removalConfirmMock).not.toHaveBeenCalled();
  });
});
