import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { ThemeProvider } from '@mui/material';
import type { Task } from '../../api/types';
import i18n from '../../i18n';
import theme from '../../theme';
import { createHintHarness } from '../../__tests__/helpers/accountHints';
import TaskBoard from './TaskBoard';
import { EMPTY_TASK_FILTERS, type TaskFilters } from './taskBoard';

const openTask: Task = {
  id: 1, project: 1, season: 1, planting_plan: null, crop: null, field: null, assigned_to: null,
  origin: 'manual', source_key: '', occurrence_index: 0, title: 'Jäten', description: '',
  due_date: '2026-05-01', calculated_due_date: null, due_date_overridden: false, status: 'pending',
  created_at: '', updated_at: '',
};

/** Answers the board's two media queries: the compact width and the primary pointer. */
function mockMedia({ compact = false, coarse = false }) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' ? coarse : compact && query.includes('max-width'),
    media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
}

async function renderBoard({ tasks = [openTask], filters = EMPTY_TASK_FILTERS }: {
  tasks?: Task[]; filters?: TaskFilters;
} = {}) {
  await i18n.changeLanguage('de');
  const onFiltersChange = vi.fn();
  const { Wrapper } = createHintHarness();
  render(<Wrapper><ThemeProvider theme={theme}><MemoryRouter>
    <TaskBoard tasks={tasks} crops={[]} fields={[]} beds={[]} plans={[]} members={[]} savingIds={[]}
      filters={filters} onFiltersChange={onFiltersChange} onStatusChange={vi.fn()} onCreate={vi.fn()}
      hasSeason onEdit={vi.fn()} onDelete={vi.fn()} />
  </MemoryRouter></ThemeProvider></Wrapper>);
  return { onFiltersChange };
}

const invertedRange: TaskFilters = { ...EMPTY_TASK_FILTERS, period: 'custom', from: '2026-06-02', to: '2026-06-01' };

describe('TaskBoard', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{}, 'Ziehe Aufgaben in eine andere Spalte, um ihren Status zu ändern.'],
    [{ coarse: true }, 'Halte eine Aufgabe gedrückt und ziehe sie in eine andere Spalte.'],
    [{ compact: true }, 'Ändere den Status einer Aufgabe über ihr Menü.'],
    [{ compact: true, coarse: true }, 'Ändere den Status einer Aufgabe über ihr Menü.'],
  ])('words the drag hint for the layout and pointer %o', async (media, text) => {
    mockMedia(media);
    await renderBoard();
    expect(screen.getByTestId('task-drag-hint')).toHaveTextContent(text);
  });

  it('keeps reset reachable while the compact filters are closed', async () => {
    mockMedia({ compact: true });
    const { onFiltersChange } = await renderBoard({ filters: { ...EMPTY_TASK_FILTERS, crop: '9' } });
    expect(screen.getByRole('button', { name: 'Aufgaben filtern' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(/Keine Aufgaben passen zu diesen Filtern\./)).toHaveAttribute('role', 'status');
    fireEvent.click(screen.getByRole('button', { name: 'Filter zurücksetzen' }));
    expect(onFiltersChange).toHaveBeenCalledWith(EMPTY_TASK_FILTERS);
  });

  it.each([false, true])('offers no reset without an active filter (compact %s)', async (compact) => {
    mockMedia({ compact });
    await renderBoard();
    expect(screen.queryByRole('button', { name: 'Filter zurücksetzen' })).not.toBeInTheDocument();
  });

  it('names an inverted date range instead of showing an empty result', async () => {
    mockMedia({ compact: true });
    await renderBoard({ filters: invertedRange });
    expect(screen.getByText(/Ungültiger Zeitraum/)).toHaveAttribute('role', 'status');
    expect(screen.queryByText(/Keine Aufgaben passen/)).not.toBeInTheDocument();
    const column = screen.getByRole('region', { name: 'Offen' });
    expect(within(column).getByText('–')).toBeInTheDocument();
    expect(within(column).queryByText('Keine Aufgaben')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter zurücksetzen' })).toBeInTheDocument();
  });

  it('reports a season without tasks as empty even when a filter is active', async () => {
    mockMedia({});
    await renderBoard({ tasks: [], filters: { ...EMPTY_TASK_FILTERS, period: 'today' } });
    expect(screen.getByText(/Noch keine Aufgaben in dieser Saison\./)).toHaveAttribute('role', 'status');
  });
});
