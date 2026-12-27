import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { TableExportAction, type TableExportRequest } from '../export/TableExportAction';
import { clearStoredActiveSeasonId, setStoredActiveSeasonId } from '../seasons/activeSeasonStorage';
import type { RootLayoutOutletContext } from '../navigation/topbarTypes';

const downloadTabularFile = vi.fn();
vi.mock('../export/tabularFile', () => ({
  downloadTabularFile: (...args: unknown[]) => downloadTabularFile(...args),
}));

const PROJECT_ID = 42;
const SEASON_ID = 7;

function makeContext(overrides: Partial<RootLayoutOutletContext> = {}): RootLayoutOutletContext {
  return {
    activeProject: { project_id: PROJECT_ID, project_name: 'Hof Nord' },
    activeSeason: null,
    activeSeasonYear: null,
    activeSeasonLoading: true,
    activeSeasonLoaded: false,
    hasSeasons: true,
    setTopbarContextActions: vi.fn(),
    setTopbarTitleActions: vi.fn(),
    requestSeasonCreation: vi.fn(),
    reloadActiveSeason: vi.fn(),
    notifications: {} as RootLayoutOutletContext['notifications'],
    ...overrides,
  };
}

function renderAction(
  context: RootLayoutOutletContext,
  load: (req: TableExportRequest) => Promise<readonly (readonly string[])[]>,
) {
  return render(
    <MemoryRouter initialEntries={['/app/seed-demand']}>
      <Routes>
        <Route element={<Outlet context={context} />}>
          <Route
            path="/app/seed-demand"
            element={<TableExportAction projectId={PROJECT_ID} title="Saatgutbedarf" load={load} />}
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('TableExportAction', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('activeProjectId', String(PROJECT_ID));
    clearStoredActiveSeasonId(PROJECT_ID);
    downloadTabularFile.mockReset();
  });

  it('uses the stored active season while seasons are still loading', async () => {
    const user = userEvent.setup();
    setStoredActiveSeasonId(PROJECT_ID, SEASON_ID);
    const load = vi.fn(async (req: TableExportRequest) => {
      expect(req.season).toBe(SEASON_ID);
      return [['Kultur', 'Menge'], ['Tomate', '10']];
    });

    renderAction(makeContext({ activeSeason: null, activeSeasonLoaded: false, activeSeasonLoading: true }), load);

    await user.click(screen.getByRole('button', { name: 'Tabelle exportieren' }));
    await user.click(screen.getByRole('button', { name: 'Exportieren' }));

    await waitFor(() => expect(downloadTabularFile).toHaveBeenCalledTimes(1));
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('rejects export when localStorage season changes mid-export', async () => {
    const user = userEvent.setup();
    setStoredActiveSeasonId(PROJECT_ID, SEASON_ID);
    const load = vi.fn(async () => {
      setStoredActiveSeasonId(PROJECT_ID, SEASON_ID + 1);
      return [['Kultur'], ['Tomate']];
    });

    renderAction(makeContext({ activeSeason: null, activeSeasonLoaded: false }), load);

    await user.click(screen.getByRole('button', { name: 'Tabelle exportieren' }));
    await user.click(screen.getByRole('button', { name: 'Exportieren' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(downloadTabularFile).not.toHaveBeenCalled();
  });

  it('still rejects a stored season mismatch once seasons have finished loading with no active season', async () => {
    const user = userEvent.setup();
    setStoredActiveSeasonId(PROJECT_ID, SEASON_ID);
    const load = vi.fn(async () => [['Kultur'], ['Tomate']]);

    renderAction(makeContext({ activeSeason: null, activeSeasonLoaded: true, activeSeasonLoading: false }), load);

    await user.click(screen.getByRole('button', { name: 'Tabelle exportieren' }));
    await user.click(screen.getByRole('button', { name: 'Exportieren' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(load).not.toHaveBeenCalled();
    expect(downloadTabularFile).not.toHaveBeenCalled();
  });
});
