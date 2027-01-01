import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Dashboard from '../pages/Dashboard';
import { peekSeasonSwitchState, stashSeasonSwitchState } from '../seasons/seasonSwitchState';
import type { Task } from '../api/types';

const mocks = vi.hoisted(() => ({
  locationList: vi.fn(),
  fieldList: vi.fn(),
  bedList: vi.fn(),
  cropList: vi.fn(),
  planList: vi.fn(),
  taskList: vi.fn(),
  taskUpdate: vi.fn(),
  taskCreate: vi.fn(),
  taskEdit: vi.fn(),
  taskDelete: vi.fn(),
  members: vi.fn(),
}));

const outletState = vi.hoisted(() => ({
  activeSeason: { id: 1 } as { id: number } | null, activeSeasonLoaded: true, hasSeasons: true,
  requestSeasonCreation: vi.fn(),
}));

const projectRequirementState = vi.hoisted(() => ({
  activeProjectId: 1,
  shouldShowProjectRequiredState: false,
  missingProjectReason: null as null | 'no_projects' | 'no_active_project',
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    taskAPI: { listAll: mocks.taskList, updateStatus: mocks.taskUpdate, create: mocks.taskCreate, update: mocks.taskEdit, delete: mocks.taskDelete },
    projectAPI: { ...actual.projectAPI, listMembers: mocks.members },
    locationAPI: { ...actual.locationAPI, list: mocks.locationList, listAll: async () => (await mocks.locationList()).data },
    fieldAPI: { ...actual.fieldAPI, list: mocks.fieldList, listAll: async () => (await mocks.fieldList()).data },
    bedAPI: { ...actual.bedAPI, list: mocks.bedList, listAll: async () => (await mocks.bedList()).data },
    cropAPI: { ...actual.cropAPI, list: mocks.cropList, listAll: async () => (await mocks.cropList()).data },
    plantingPlanAPI: { ...actual.plantingPlanAPI, list: mocks.planList, listAll: async () => (await mocks.planList()).data },
  };
});

vi.mock('react-router', async () => ({
  ...await vi.importActual<typeof import('react-router')>('react-router'),
  useOutletContext: () => ({ ...outletState }),
}));

vi.mock('../hooks/useProjectRequirement', () => ({ useProjectRequirement: () => projectRequirementState }));

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 1, project: 1, season: 1, title: 'Jäten', description: '', status: 'pending',
    due_date: '2026-11-05', planting_plan: null, crop: null, assigned_to: null,
    origin: 'manual', calculated_due_date: null, due_date_overridden: false,
    source_key: '', occurrence_index: 0, created_at: '', updated_at: '', ...overrides,
  };
}

describe('Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    outletState.activeSeason = { id: 1 };
    outletState.activeSeasonLoaded = true;
    outletState.hasSeasons = true;
    window.sessionStorage.clear();
    projectRequirementState.shouldShowProjectRequiredState = false;
    projectRequirementState.missingProjectReason = null;
    mocks.locationList.mockResolvedValue({ data: { results: [] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [] } });
    mocks.bedList.mockResolvedValue({ data: { results: [] } });
    mocks.cropList.mockResolvedValue({ data: { results: [] } });
    mocks.planList.mockResolvedValue({ data: { results: [] } });
    mocks.taskList.mockResolvedValue({ results: [] });
    mocks.members.mockResolvedValue({ data: [] });
  });

  it('waits for initial season resolution before fetching or exposing the board', async () => {
    outletState.activeSeasonLoaded = false;
    outletState.activeSeason = null;
    const view = render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(mocks.taskList).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Aufgabe hinzufügen' })).not.toBeInTheDocument();
    outletState.activeSeasonLoaded = true;
    outletState.activeSeason = { id: 1 };
    view.rerender(<MemoryRouter><Dashboard /></MemoryRouter>);
    await waitFor(() => expect(mocks.taskList).toHaveBeenCalledTimes(1));
  });

  it('retries a failed load without showing the onboarding checklist', async () => {
    mocks.taskList.mockRejectedValueOnce(new Error('offline'));
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const retry = await screen.findByRole('button', { name: 'Erneut versuchen' });
    expect(screen.queryByText('Projektstart')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Parzelle hinzufügen' })).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByText('Projektstart')).toBeInTheDocument();
    await waitFor(() => expect(mocks.taskList).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows unified onboarding checklist for a completely empty project', async () => {
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(await screen.findByText('Projektstart')).toBeInTheDocument();
    expect(screen.getByText('OpenFarmPlanner unterstützt dich bei der strukturierten Planung von Flächen, Kulturen und Anbauzyklen.')).toBeInTheDocument();
    expect(screen.queryByText('Standort hinzufügen')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Parzelle hinzufügen' })).toHaveAttribute('href', '/app/fields-beds?action=add-parcel');
    expect(screen.queryByText('Anstehende Aufgaben')).not.toBeInTheDocument();
  });

  it('keeps the same onboarding card for partially configured projects', async () => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });

    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    expect(await screen.findByText('Projektstart')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Parzelle hinzufügen' })).toHaveAttribute(
      'href',
      '/app/fields-beds?action=add-parcel',
    );
    expect(screen.queryByText('Starte deine Anbauplanung')).not.toBeInTheDocument();
  });

  it('shows the crop library as the primary next action when crops are missing', async () => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });

    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    const libraryLink = await screen.findByRole('link', { name: 'Kulturbibliothek öffnen' });
    const createCropLink = screen.getByRole('link', { name: 'Kultur hinzufügen' });

    expect(libraryLink).toHaveAttribute('href', '/app/crops?library=true');
    expect(libraryLink.className).toContain('MuiButton-contained');
    expect(createCropLink).toHaveAttribute('href', '/app/crops?create=true');
    expect(createCropLink.className).toContain('MuiButton-outlined');
  });

  const readyForPlanning = (): void => {
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Salat' }] } });
  };
  const withoutSeason = (): void => {
    outletState.activeSeason = null;
    outletState.hasSeasons = false;
  };
  const stepState = (label: string): string => {
    const row = screen.getByText(label, { selector: 'p' }).parentElement as HTMLElement;
    return within(row).queryByTestId('CheckBoxIcon') ? 'done' : 'open';
  };

  it.each([
    ['an empty project', 'Parzelle hinzufügen', () => {}],
    ['a parcel only', 'Anbauflächen öffnen', () => {
      mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    }],
    ['a parcel and bed', 'Kultur hinzufügen', () => {
      mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
      mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    }],
  ])('keeps the season step open and unoffered for %s', async (_stage, nextAction, arrange) => {
    withoutSeason();
    arrange();
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(await screen.findByRole('link', { name: nextAction })).toBeInTheDocument();
    expect(stepState('Saison anlegen')).toBe('open');
    expect(screen.queryByRole('button', { name: 'Saison anlegen' })).not.toBeInTheDocument();
  });

  it('asks for the season before the first planting plan and opens the season dialog', async () => {
    withoutSeason();
    readyForPlanning();
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const create = await screen.findByRole('button', { name: 'Saison anlegen' });
    expect(screen.queryByRole('link', { name: 'Anbauplan hinzufügen' })).not.toBeInTheDocument();
    const season = screen.getByText('Saison anlegen', { selector: 'p' });
    const plan = screen.getByText('Anbauplan hinzufügen', { selector: 'p' });
    expect(season.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(create);
    expect(outletState.requestSeasonCreation).toHaveBeenCalledTimes(1);
  });

  it('ticks the season step and offers the planting plan once a season exists', async () => {
    readyForPlanning();
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const add = await screen.findByRole('link', { name: 'Anbauplan hinzufügen' });
    expect(stepState('Saison anlegen')).toBe('done');
    expect(stepState('Anbauplan hinzufügen')).toBe('open');
    expect(add).not.toHaveFocus();
  });

  it('focuses the planting-plan action after the reload that follows creating the season here', async () => {
    withoutSeason();
    readyForPlanning();
    const view = render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Saison anlegen' }));
    stashSeasonSwitchState(1);
    view.unmount();
    outletState.activeSeason = { id: 1 };
    outletState.hasSeasons = true;
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('link', { name: 'Anbauplan hinzufügen' })).toHaveFocus());
    expect(peekSeasonSwitchState(1, 'dashboardSeasonStep')).toBeNull();
  });

  it('shows no checklist for perennial plans of an earlier season without asking for a season (#3111)', async () => {
    withoutSeason();
    readyForPlanning();
    mocks.planList.mockResolvedValue({ data: { results: [{ id: 5, crop: 4, bed: 3, carried_over: true }] } });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(await screen.findByRole('heading', { name: 'Aufgaben', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText('Projektstart')).not.toBeInTheDocument();
  });

  it('shows persisted tasks and ready state when setup is complete', async () => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Salat', growth_duration_days: 10 }] } });
    mocks.planList.mockResolvedValue({ data: { results: [{ id: 5, crop: 4, bed: 3, planting_date: '2099-01-01', crop_name: 'Salat' }] } });

    mocks.taskList.mockResolvedValue({ results: [task()] });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Aufgaben', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText('Standort hinzufügen')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Parzelle hinzufügen' })).not.toBeInTheDocument();
    expect(screen.queryByText('Dein Projekt ist eingerichtet.')).not.toBeInTheDocument();
    expect(screen.queryByText('Starte deine Anbauplanung')).not.toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Jäten' })).toBeInTheDocument();
    expect(screen.queryByText('Keine anstehenden Aufgaben vorhanden')).not.toBeInTheDocument();
  });

  it('shows compact tasks empty state when setup is complete but there are no upcoming tasks', async () => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Salat' }] } });
    mocks.planList.mockResolvedValue({ data: { results: [{ id: 5, crop: 4, bed: 3, planting_date: '2020-01-01', crop_name: 'Salat' }] } });

    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    expect(await screen.findByText(/Noch keine Aufgaben in dieser Saison/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Offen' })).toBeInTheDocument();
  });

  it('optimistically moves a task via the status menu and rolls back a failed save', async () => {
    mocks.taskList.mockResolvedValue({ results: [task()] });
    let rejectSave: (reason: Error) => void = () => {};
    mocks.taskUpdate.mockReturnValue(new Promise((_resolve, reject) => { rejectSave = reject; }));
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Status ändern: Jäten' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'In Arbeit' }));
    expect(within(screen.getByRole('region', { name: 'In Arbeit' })).getByRole('article', { name: 'Jäten' })).toHaveAttribute('aria-busy', 'true');
    expect(mocks.taskUpdate).toHaveBeenCalledWith(1, 'in_progress');
    rejectSave(new Error('offline'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Änderung wurde zurückgenommen');
    expect(within(screen.getByRole('region', { name: 'Offen' })).getByRole('article', { name: 'Jäten' })).toHaveAttribute('aria-busy', 'false');
  });

  it('persists a successful status change without changing other task data', async () => {
    mocks.taskList.mockResolvedValue({ results: [task()] });
    mocks.taskUpdate.mockResolvedValue({ data: task({ status: 'completed' }) });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Status ändern: Jäten' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Erledigt' }));
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Erledigt' })).getByRole('article', { name: 'Jäten' })).toHaveAttribute('aria-busy', 'false'));
    expect(mocks.taskUpdate).toHaveBeenCalledWith(1, 'completed');
  });

  it('does not show an empty board when loading tasks fails', async () => {
    mocks.taskList.mockRejectedValue(new Error('offline'));
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Aufgaben', level: 1 })).not.toBeInTheDocument();
    expect(screen.queryByText(/Noch keine Aufgaben/)).not.toBeInTheDocument();
  });


  it('filters linked tasks through their crop, planting-plan field and assignee', async () => {
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Salat' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Nord' }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 2, field: 3 }] } });
    mocks.planList.mockResolvedValue({ data: { results: [{ id: 5, bed: 2 }] } });
    mocks.members.mockResolvedValue({ data: [{ id: 1, user: 7, user_display_name: 'Alex' }] });
    mocks.taskList.mockResolvedValue({ results: [
      task({ planting_plan: 5, crop: 4, assigned_to: 7 }), task({ id: 2, title: 'Andere' }),
    ] });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    await screen.findByRole('article', { name: 'Andere' });
    for (const [label, option] of [['Kultur', 'Salat'], ['Parzelle', 'Nord'], ['Verantwortlich', 'Alex']]) {
      fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
      fireEvent.click(screen.getByRole('option', { name: option }));
      expect(await screen.findByRole('article', { name: 'Jäten' })).toBeInTheDocument();
      expect(screen.queryByRole('article', { name: 'Andere' })).not.toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }));
    expect(await screen.findByRole('article', { name: 'Andere' })).toBeInTheDocument();
  });


  it('creates a task without crop or plan and shows a field error before saving when title is empty', async () => {
    mocks.taskCreate.mockResolvedValue({ data: task({ id: 8, title: 'Zaun reparieren', due_date: null }) });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aufgabe hinzufügen' }));
    const dialog = screen.getByRole('dialog', { name: 'Aufgabe hinzufügen' });
    const title = within(dialog).getByRole('textbox', { name: 'Titel' });
    const save = within(dialog).getByRole('button', { name: 'Speichern' });

    expect(save).toBeEnabled();
    expect(title).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(save);
    expect(mocks.taskCreate).not.toHaveBeenCalled();
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(title).toHaveAccessibleDescription('Gib einen Titel ein.');
    expect(title).toHaveFocus();

    fireEvent.change(title, { target: { value: 'Zaun reparieren' } });
    expect(title).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(save);
    expect(await screen.findByRole('article', { name: 'Zaun reparieren' })).toBeInTheDocument();
    expect(mocks.taskCreate).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Zaun reparieren', crop: null, field: null, planting_plan: null,
      assigned_to: null, due_date: null, season: 1,
    }));
  });

  it('links crop and field on a compact card without drag handle or origin badge', async () => {
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Salat' }] } });
    mocks.planList.mockResolvedValue({ data: { results: [{ id: 5, crop: 4, bed: 3, crop_name: 'Salat' }] } });
    mocks.taskList.mockResolvedValue({ results: [task({ origin: 'automatic', planting_plan: 5, crop: 4 })] });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const card = await screen.findByRole('article', { name: 'Jäten' });
    expect(within(card).getByRole('link', { name: 'Salat' })).toHaveAttribute('href', '/app/crops?cropId=4');
    expect(within(card).getByRole('link', { name: 'Nord' })).toHaveAttribute('href', '/app/fields-beds?highlight=field:2');
    expect(within(card).queryByRole('link', { name: 'Jäten' })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /Aufgabe verschieben/ })).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent('Automatisch');
    expect(within(card).getAllByRole('button')).toHaveLength(1);
  });

  it('shows the task origin in the edit dialog', async () => {
    mocks.taskList.mockResolvedValue({ results: [task({ origin: 'automatic' })] });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Status ändern: Jäten' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Aufgabe bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Aufgabe bearbeiten' });
    expect(within(dialog).getByRole('textbox', { name: 'Herkunft' })).toHaveValue('Automatisch');
    expect(within(dialog).getByRole('textbox', { name: 'Herkunft' })).toBeDisabled();
  });

  it('editing a generated task without changing its date leaves the override untouched', async () => {
    const generated = task({ origin: 'automatic', calculated_due_date: '2026-11-05' });
    mocks.taskList.mockResolvedValue({ results: [generated] });
    mocks.taskEdit.mockResolvedValue({ data: { ...generated, description: 'North bed' } });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Status ändern: Jäten' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Aufgabe bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Aufgabe bearbeiten' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Beschreibung' }), { target: { value: 'North bed' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(mocks.taskEdit).toHaveBeenCalled());
    expect(mocks.taskEdit.mock.calls[0][1]).not.toHaveProperty('due_date');
    expect(mocks.taskEdit.mock.calls[0][1]).not.toHaveProperty('due_date_overridden');
    expect(mocks.taskEdit.mock.calls[0][1]).not.toHaveProperty('origin');
  });

  it('keeps a draft open after a save error', async () => {
    mocks.taskCreate.mockRejectedValue(new Error('offline'));
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Aufgabe hinzufügen' }));
    const dialog = screen.getByRole('dialog', { name: 'Aufgabe hinzufügen' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Titel' }), { target: { value: 'Entwurf' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Die Aufgabe konnte nicht gespeichert werden');
    expect(within(dialog).getByRole('textbox', { name: 'Titel' })).toHaveValue('Entwurf');
  });

  it('deletes only after explicit confirmation and defaults focus to cancel', async () => {
    mocks.taskList.mockResolvedValue({ results: [task()] });
    mocks.taskDelete.mockResolvedValue({});
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Status ändern: Jäten' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Aufgabe löschen' }));
    const dialog = await screen.findByRole('dialog');
    expect(mocks.taskDelete).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Jäten' })).not.toBeInTheDocument());
    expect(mocks.taskDelete).toHaveBeenCalledWith(1);
  });


  it('keeps first-project onboarding focused until a season or tasks exist', async () => {
    outletState.activeSeason = null;
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(await screen.findByText('Projektstart')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Parzelle hinzufügen' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Aufgaben', level: 1 })).not.toBeInTheDocument();
  });


  it.each([
    { status: 'pending', name: 'New field', field: null },
    { status: 'completed', name: 'Old field', field: 3 },
  ] as const)('uses the correct parcel when editing a $status linked task', async ({ status, name, field }) => {
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Old field' }, { id: 4, name: 'New field' }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 2, field: 4 }] } });
    mocks.planList.mockResolvedValue({ data: { results: [{ id: 5, bed: 2, crop: null }] } });
    const linked = task({ planting_plan: 5, field: 3, status });
    mocks.taskList.mockResolvedValue({ results: [linked] });
    mocks.taskEdit.mockResolvedValue({ data: { ...linked, field } });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    const before = await screen.findByRole('article', { name: 'Jäten' });
    expect(before).toHaveTextContent(name);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Parzelle' }));
    fireEvent.click(screen.getByRole('option', { name }));
    expect(await screen.findByRole('article', { name: 'Jäten' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Status ändern: Jäten' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Aufgabe bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Aufgabe bearbeiten' });
    expect(within(dialog).getByRole('combobox', { name: 'Parzelle' })).toHaveTextContent(name);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(mocks.taskEdit).toHaveBeenCalled());
    expect(mocks.taskEdit.mock.calls[0][1]).toMatchObject({ planting_plan: 5, field });
    const card = await screen.findByRole('article', { name: 'Jäten' });
    expect(card).toHaveTextContent(name);
  });


  it('displays generated events in the UI language and keeps their canonical title on unchanged edit', async () => {
    const generated = task({ origin: 'automatic', title: 'Start propagation',
      source_key: 'plan:5:event:propagation_start' });
    mocks.taskList.mockResolvedValue({ results: [generated] });
    mocks.taskEdit.mockResolvedValue({ data: generated });
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    expect(await screen.findByRole('article', { name: 'Anzucht beginnen' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Status ändern: Anzucht beginnen' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Aufgabe bearbeiten' }));
    const dialog = await screen.findByRole('dialog', { name: 'Aufgabe bearbeiten' });
    expect(within(dialog).getByRole('textbox', { name: 'Titel' })).toHaveValue('Anzucht beginnen');
    expect(within(dialog).getByRole('combobox', { name: 'Anbauplan (optional)' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(mocks.taskEdit).toHaveBeenCalled());
    expect(mocks.taskEdit.mock.calls[0][1].title).toBe('Start propagation');
    expect(mocks.taskEdit.mock.calls[0][1]).not.toHaveProperty('planting_plan');
    expect(mocks.taskEdit.mock.calls[0][1]).not.toHaveProperty('crop');
  });

  it('rolls back only the failed task while another concurrent move remains saved', async () => {
    const firstTask = task();
    const secondTask = task({ id: 2, title: 'Wässern' });
    mocks.taskList.mockResolvedValue({ results: [firstTask, secondTask] });
    let rejectFirst!: (reason: Error) => void;
    let resolveSecond!: (value: { data: Task }) => void;
    const first = new Promise<{ data: Task }>((_resolve, reject) => { rejectFirst = reject; });
    const second = new Promise<{ data: Task }>((resolve) => { resolveSecond = resolve; });
    mocks.taskUpdate.mockImplementation((id: number) => id === 1 ? first : second);
    render(<MemoryRouter><Dashboard /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Status ändern: Jäten' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'In Arbeit', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Status ändern: Wässern' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Erledigt', exact: true }));
    await act(async () => { resolveSecond({ data: { ...secondTask, status: 'completed' } }); });
    await act(async () => { rejectFirst(new Error('offline')); });
    expect(within(screen.getByRole('region', { name: 'Offen', exact: true })).getByRole('article', { name: 'Jäten', exact: true })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Erledigt', exact: true })).getByRole('article', { name: 'Wässern', exact: true })).toBeInTheDocument();
  });

  it('hides the project start checklist when only continuing plans exist and keeps task form and board filters unchanged', async () => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Spargel' }] } });
    mocks.planList.mockResolvedValue({ data: { results: [
      { id: 5, crop: 4, bed: 3, planting_date: '2026-03-01', crop_name: 'Spargel', carried_over: true },
    ] } });
    mocks.taskList.mockResolvedValue({ results: [task({ id: 1, title: 'Mulchen', planting_plan: 5, crop: 4 })] });

    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    expect(await screen.findByRole('heading', { name: 'Aufgaben', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText('Projektstart')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Anbauplan hinzufügen' })).not.toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Mulchen' })).toBeInTheDocument();

    // Continuing plans remain excluded from board parcel filtering (same as before)
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Parzelle' }));
    fireEvent.click(screen.getByRole('option', { name: 'Nord' }));
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Mulchen' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }));
    expect(await screen.findByRole('article', { name: 'Mulchen' })).toBeInTheDocument();

    // Continuing plans remain excluded from the task form plan choices
    fireEvent.click(screen.getByRole('button', { name: 'Aufgabe hinzufügen' }));
    const dialog = screen.getByRole('dialog', { name: 'Aufgabe hinzufügen' });
    fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Anbauplan (optional)' }));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).queryByRole('option', { name: /Spargel/ })).not.toBeInTheDocument();
  });

  it('keeps own plans in task form choices and board filters while hiding continuing plans alongside them', async () => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Spargel' }, { id: 6, name: 'Salat' }] } });
    mocks.planList.mockResolvedValue({ data: { results: [
      { id: 5, crop: 4, bed: 3, planting_date: '2026-03-01', crop_name: 'Spargel', carried_over: true },
      { id: 7, crop: 6, bed: 3, planting_date: '2027-04-01', crop_name: 'Salat', carried_over: false },
    ] } });
    mocks.taskList.mockResolvedValue({ results: [
      task({ id: 1, title: 'Mulchen', planting_plan: 5, crop: 4 }),
      task({ id: 2, title: 'Ernten', planting_plan: 7, crop: 6 }),
    ] });

    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    expect(await screen.findByRole('article', { name: 'Ernten' })).toBeInTheDocument();
    expect(screen.queryByText('Projektstart')).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Parzelle' }));
    fireEvent.click(screen.getByRole('option', { name: 'Nord' }));
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Mulchen' })).not.toBeInTheDocument());
    expect(screen.getByRole('article', { name: 'Ernten' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Aufgabe hinzufügen' }));
    const dialog = screen.getByRole('dialog', { name: 'Aufgabe hinzufügen' });
    fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: 'Anbauplan (optional)' }));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByRole('option', { name: /Salat/ })).toBeInTheDocument();
    expect(within(listbox).queryByRole('option', { name: /Spargel/ })).not.toBeInTheDocument();
  });

  it('shows the project start checklist when a season has neither own nor continuing plans', async () => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: [{ id: 2, name: 'Nord', location: 1 }] } });
    mocks.bedList.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet A', field: 2 }] } });
    mocks.cropList.mockResolvedValue({ data: { results: [{ id: 4, name: 'Spargel' }] } });
    mocks.planList.mockResolvedValue({ data: { results: [] } });

    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    expect(await screen.findByText('Projektstart')).toBeInTheDocument();
    const createPlanLink = screen.getByRole('link', { name: 'Anbauplan hinzufügen' });
    expect(createPlanLink).toHaveAttribute('href', '/app/planting-plans?create=true');
    expect(createPlanLink.className).toContain('MuiButton-contained');
  });

  it.each([
    { missing: 'parcels', fields: [], beds: [{ id: 3, name: 'Beet A', field: 2 }], crops: [{ id: 4, name: 'Spargel' }], linkName: 'Parzelle hinzufügen', href: '/app/fields-beds?action=add-parcel' },
    { missing: 'beds', fields: [{ id: 2, name: 'Nord', location: 1 }], beds: [], crops: [{ id: 4, name: 'Spargel' }], linkName: 'Anbauflächen öffnen', href: '/app/fields-beds' },
    { missing: 'crops', fields: [{ id: 2, name: 'Nord', location: 1 }], beds: [{ id: 3, name: 'Beet A', field: 2 }], crops: [], linkName: 'Kulturbibliothek öffnen', href: '/app/crops?library=true' },
  ])('keeps the same open checklist step when $missing are missing even if a continuing plan exists', async ({ fields, beds, crops, linkName, href }) => {
    mocks.locationList.mockResolvedValue({ data: { results: [{ id: 1, name: 'Hof' }] } });
    mocks.fieldList.mockResolvedValue({ data: { results: fields } });
    mocks.bedList.mockResolvedValue({ data: { results: beds } });
    mocks.cropList.mockResolvedValue({ data: { results: crops } });
    mocks.planList.mockResolvedValue({ data: { results: [
      { id: 5, crop: 4, bed: 3, planting_date: '2026-03-01', crop_name: 'Spargel', carried_over: true },
    ] } });

    render(<MemoryRouter><Dashboard /></MemoryRouter>);

    expect(await screen.findByText('Projektstart')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: linkName })).toHaveAttribute('href', href);
  });

});
