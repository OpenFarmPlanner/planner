import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { noteAttachmentAPI, plantingPlanAPI } from '../api/api';
import type { PlantingPlanDetail } from '../api/types';
import { CarriedOverPlanIndicator } from '../components/planting-plans/CarriedOverPlanIndicator';
import { PlantingPlanDetails } from '../planting-plans/PlantingPlanDetails';
import { areRowsSemanticallyEqual, type PlantingPlanRow } from '../pages/plantingPlansUtils';
import { NotesDrawer } from '../components/data-grid/NotesDrawer';

vi.mock('../hooks/useProjectRequirement', () => ({
  useProjectRequirement: () => ({
    activeProjectId: 1,
    activeProjectMembership: { role: 'admin' },
    isAuthLoading: false,
    missingProjectReason: undefined,
  }),
}));

vi.mock('../hooks/useNavigationBlocker', () => ({
  useNavigationBlocker: () => {},
}));

vi.mock('../components/data-grid/RichTextEditor', () => ({
  RichTextEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="notes-input" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

vi.mock('../api/api', () => ({
  noteAttachmentAPI: {
    list: vi.fn().mockResolvedValue({ data: [] }),
    upload: vi.fn().mockResolvedValue({ data: { id: 99, image_url: '/media/test.webp' } }),
    delete: vi.fn().mockResolvedValue({}),
  },
  plantingPlanAPI: {
    getAcrossSeasons: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    listForArea: vi.fn().mockResolvedValue({ results: [] }),
  },
  harvestAPI: {
    list: vi.fn().mockResolvedValue({ results: [] }),
  },
  cropLossAPI: {
    listForPlan: vi.fn().mockResolvedValue({ results: [] }),
  },
  taskAPI: {
    listForPlan: vi.fn().mockResolvedValue({ results: [] }),
  },
}));

const seasons = [
  { id: 2024, label: '2024', start_date: '2024-01-01', end_date: '2024-12-31' },
  { id: 2026, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
];

function basePlan(overrides: Partial<PlantingPlanDetail> = {}): PlantingPlanDetail {
  return {
    id: 42,
    project: 1,
    season: 2024,
    carried_over: true,
    can_edit_documentation: true,
    origin_season_label: '2024',
    crop: 10,
    crop_name: 'Spargel',
    crop_display_name: 'Spargel',
    crop_available: true,
    crop_life_cycle: 'perennial',
    planning_type: 'perennial',
    bed: 5,
    bed_name: 'Beet 1',
    area_usage_sqm: 8,
    cultivation_type: 'direct_sowing',
    planting_date: '2024-04-10',
    clearing_date: '2030-10-01',
    notes: '',
    note_attachment_count: 0,
    ...overrides,
  };
}

function renderDetails(plan: PlantingPlanDetail, activeSeasonId = 2026) {
  vi.mocked(plantingPlanAPI.getAcrossSeasons).mockResolvedValue({ data: plan } as never);
  const onChanged = vi.fn();
  const outletContext = {
    activeSeason: seasons.find((s) => s.id === activeSeasonId) ?? seasons[1],
    activeSeasonLoading: false,
    projectSeasons: seasons,
    switchActiveSeason: vi.fn(),
  };
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <Outlet context={outletContext} />,
        children: [
          {
            path: 'plans/:id',
            element: <PlantingPlanDetails planId={plan.id!} onBack={vi.fn()} onChanged={onChanged} />,
          },
        ],
      },
    ],
    { initialEntries: [`/plans/${plan.id}`] },
  );
  render(<RouterProvider router={router} />);
  return { onChanged };
}

describe('perennial later-season documentation (#2057)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(noteAttachmentAPI.list).mockResolvedValue({ data: [] } as never);
  });

  it('shows empty notes and photos action for continuing perennial while keeping planning fields locked', async () => {
    const user = userEvent.setup();
    vi.mocked(plantingPlanAPI.patch).mockResolvedValue({
      data: basePlan({ notes: 'Gesundes Austreiben 2026' }),
    } as never);
    const { onChanged } = renderDetails(basePlan());

    expect(await screen.findByText(/Planungsdaten schreibgeschützt \(Notizen und Fotos bearbeitbar\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Räumungsdatum ändern/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notiz oder Foto hinzufügen' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Notiz oder Foto hinzufügen' }));
    const editor = await screen.findByLabelText('notes-input');
    await user.type(editor, 'Gesundes Austreiben 2026');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    await waitFor(() => {
      expect(plantingPlanAPI.patch).toHaveBeenCalledWith(42, { notes: 'Gesundes Austreiben 2026' }, undefined);
    });
    expect(onChanged).toHaveBeenCalled();
  });

  it('preserves unsaved note text when saving fails', async () => {
    const user = userEvent.setup();
    vi.mocked(plantingPlanAPI.patch).mockRejectedValue(new Error('Network error'));
    renderDetails(basePlan({ notes: 'Alt' }));

    await user.click(await screen.findByRole('button', { name: 'Notizen und Fotos bearbeiten' }));
    const editor = await screen.findByLabelText('notes-input');
    await user.type(editor, ' + neu');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('notes-input')).toHaveValue('Alt + neu');
  });

  it('keeps annual carried-over plan documentation locked', async () => {
    renderDetails(basePlan({
      crop_life_cycle: 'annual',
      planning_type: 'annual',
      can_edit_documentation: false,
      notes: 'Nur lesen',
    }));

    expect(await screen.findByText(/Stammdaten schreibgeschützt/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Notiz(en)?/ })).not.toBeInTheDocument();
  });

  it('updates CarriedOverPlanIndicator wording when documentation is editable', () => {
    const { rerender } = render(<CarriedOverPlanIndicator season="2024" canDocument={false} />);
    expect(screen.getByLabelText('Läuft weiter aus Saison 2024. Hier nur lesbar.')).toBeInTheDocument();

    rerender(<CarriedOverPlanIndicator season="2024" canDocument={true} />);
    expect(
      screen.getByLabelText('Läuft weiter aus Saison 2024. Planungsdaten schreibgeschützt, Notizen und Fotos bearbeitbar.'),
    ).toBeInTheDocument();
  });

  it('detects note_attachment_count and can_edit_documentation changes in areRowsSemanticallyEqual', () => {
    const base = {
      id: 1,
      crop: 10,
      season: 2024,
      bed: 5,
      area_m2: 8,
      plants_count: 10,
      notes: '',
      note_attachment_count: 0,
      carried_over: true,
      can_edit_documentation: true,
    } as PlantingPlanRow;

    expect(areRowsSemanticallyEqual([base], [{ ...base, note_attachment_count: 1 }])).toBe(false);
    expect(areRowsSemanticallyEqual([base], [{ ...base, row_count: 4 }])).toBe(false);
    expect(areRowsSemanticallyEqual([base], [{ ...base, can_edit_documentation: false }])).toBe(false);
    expect(areRowsSemanticallyEqual([base], [{ ...base }])).toBe(true);
  });

  it('renders editable photo and text controls in NotesDrawer when readOnly is false and hides them when true', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <NotesDrawer
        open
        readOnly={false}
        title="Notizen"
        value="Entwurf 2026"
        onChange={vi.fn()}
        onSave={onSave}
        onClose={vi.fn()}
        noteId={42}
        saveError="Speichern fehlgeschlagen"
      />,
    );

    expect(await screen.findByText('Foto aufnehmen')).toBeInTheDocument();
    expect(screen.getByText('Aus Galerie wählen')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Speichern fehlgeschlagen');
    expect(screen.getByLabelText('notes-input')).toHaveValue('Entwurf 2026');
    await user.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(onSave).toHaveBeenCalled();

    rerender(
      <NotesDrawer
        open
        readOnly
        title="Notizen"
        value="Nur lesen"
        onChange={vi.fn()}
        onSave={onSave}
        onClose={vi.fn()}
        noteId={42}
      />,
    );
    expect(screen.queryByText('Foto aufnehmen')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schließen' })).toBeInTheDocument();
  });
});
