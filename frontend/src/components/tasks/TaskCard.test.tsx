import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { ThemeProvider, createTheme } from '@mui/material';
import type { Task } from '../../api/types';
import i18n from '../../i18n';
import TaskCard from './TaskCard';
import { BOARD_STATUSES, type BoardStatus } from './taskBoard';

const STATUS_LABELS: Record<BoardStatus, string> = {
  pending: 'Offen',
  in_progress: 'In Arbeit',
  completed: 'Erledigt',
};

function makeTask(status: BoardStatus): Task {
  return {
    id: 42,
    project: 1,
    season: 1,
    planting_plan: null,
    crop: null,
    field: null,
    assigned_to: null,
    origin: 'manual',
    source_key: '',
    occurrence_index: 0,
    title: 'Mulch beds',
    description: '',
    due_date: '2026-05-01',
    calculated_due_date: null,
    due_date_overridden: false,
    status,
    created_at: '2026-04-01T08:00:00Z',
    updated_at: '2026-04-01T08:00:00Z',
  };
}

async function renderCard(status: BoardStatus) {
  await i18n.changeLanguage('de');
  const onStatusChange = vi.fn();
  const onEdit = vi.fn();
  const onDelete = vi.fn();
  render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider theme={createTheme()}>
        <MemoryRouter>
          <TaskCard
            task={makeTask(status)}
            compact={false}
            saving={false}
            onStatusChange={onStatusChange}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        </MemoryRouter>
      </ThemeProvider>
    </I18nextProvider>,
  );
  return { onStatusChange, onEdit, onDelete };
}

describe('TaskCard menu', () => {
  it.each(BOARD_STATUSES)('shows heading and only the two other columns for %s', async (currentStatus) => {
    const { onStatusChange } = await renderCard(currentStatus);
    fireEvent.click(screen.getByRole('button', { name: 'Status ändern: Mulch beds' }));

    const heading = screen.getByText('Verschieben nach');
    expect(heading).toHaveAttribute('id');
    expect(heading).not.toHaveAttribute('tabindex');

    const expectedTargets = BOARD_STATUSES.filter((status) => status !== currentStatus);
    const items = screen.getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      ...expectedTargets.map((status) => STATUS_LABELS[status]),
      'Aufgabe bearbeiten',
      'Aufgabe löschen',
    ]);

    expect(screen.queryByRole('menuitem', { name: STATUS_LABELS[currentStatus] })).toBeNull();

    for (const target of expectedTargets) {
      const item = screen.getByRole('menuitem', { name: STATUS_LABELS[target] });
      expect(item).toHaveAttribute('aria-describedby', heading.id);
      const dot = item.querySelector('[aria-hidden="true"]');
      expect(dot).not.toBeNull();
    }

    fireEvent.click(screen.getByRole('menuitem', { name: STATUS_LABELS[expectedTargets[1]] }));
    expect(onStatusChange).toHaveBeenCalledWith(42, expectedTargets[1]);
  });

  it('keeps heading unfocusable and supports arrow, Home, and End navigation', async () => {
    await renderCard('in_progress');
    fireEvent.click(screen.getByRole('button', { name: 'Status ändern: Mulch beds' }));

    const open = screen.getByRole('menuitem', { name: 'Offen' });
    const done = screen.getByRole('menuitem', { name: 'Erledigt' });
    const edit = screen.getByRole('menuitem', { name: 'Aufgabe bearbeiten' });
    const remove = screen.getByRole('menuitem', { name: 'Aufgabe löschen' });
    const menu = screen.getByRole('menu');

    await waitFor(() => expect(open).toHaveFocus());

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(done).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(edit).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(remove).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'Home' });
    expect(open).toHaveFocus();

    fireEvent.keyDown(menu, { key: 'End' });
    expect(remove).toHaveFocus();
  });
});
