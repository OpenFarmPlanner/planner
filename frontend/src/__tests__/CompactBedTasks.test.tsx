import { useEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task, TaskStatus } from '../api/types';
import { BedTaskList } from '../components/tasks/BedTaskList';
import i18n from '../i18n';

const { updateStatus } = vi.hoisted(() => ({ updateStatus: vi.fn() }));
vi.mock('../api/api', () => ({ taskAPI: { updateStatus } }));

const task = (id: number, due_date: string | null, status: Task['status'] = 'pending'): Task => ({
  id, project: 1, season: 1, planting_plan: 1, crop: 1, title: `Task ${id}`, due_date, status,
  description: '', assigned_to: null, origin: 'manual', calculated_due_date: null,
  due_date_overridden: false, source_key: '', occurrence_index: 0, created_at: '', updated_at: '',
});

const list = (tasks: Task[], props: Partial<Parameters<typeof BedTaskList>[0]> = {}) => (
  <BedTaskList tasks={tasks} loading={false} failed={false} refresh={vi.fn()} canComplete={false}
    compact {...props} />
);

function StatefulCompactList({ initialTasks, canComplete = true, listKey = 'bed:1', noOpenTasksLabel }: {
  initialTasks: Task[];
  canComplete?: boolean;
  listKey?: string;
  noOpenTasksLabel?: string;
}) {
  const [tasks, setTasks] = useState(initialTasks);
  const serverTasks = useRef(initialTasks);
  useEffect(() => {
    updateStatus.mockImplementation(async (id: number, status: TaskStatus) => {
      serverTasks.current = serverTasks.current.map(item => item.id === id ? { ...item, status } : item);
      return {};
    });
  }, []);
  const refresh = () => setTasks([...serverTasks.current]);
  return (
    <BedTaskList key={listKey} tasks={tasks} loading={false} failed={false} refresh={refresh}
      canComplete={canComplete} noOpenTasksLabel={noOpenTasksLabel} compact />
  );
}

afterEach(async () => { vi.useRealTimers(); updateStatus.mockReset(); await i18n.changeLanguage('de'); });

describe('Graphic selection tasks', () => {
  it.each([
    ['de', 'Heute', 'Morgen', 'in 3 Tagen'], ['en', 'Today', 'Tomorrow', 'in 3 days'],
    ['fr', 'Aujourd’hui', 'Demain', 'dans 3 jours'], ['es', 'Hoy', 'Mañana', 'dentro de 3 días'],
    ['it', 'Oggi', 'Domani', 'tra 3 giorni'], ['pt', 'Hoje', 'Amanhã', 'dentro de 3 dias'],
    ['nl', 'Vandaag', 'Morgen', 'over 3 dagen'],
  ])('pairs each title with its localized near-term date in %s', async (language, today, tomorrow, inThreeDays) => {
    await i18n.changeLanguage(language);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 2, 28, 12));
    render(list([task(9, '2026-03-31'), task(1, '2026-03-28'), task(3, '2026-03-29')]));
    const dates = screen.getAllByRole('listitem').map(row => row.querySelector('time')?.textContent);
    expect(dates).toEqual([today, tomorrow, inThreeDays]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('orders equal dates by identity, limits open tasks and keeps overdue and undated work explicit', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    const tasks = [task(3, '2027-01-29'), task(2, '2027-01-29'), task(4, null),
      task(1, '2026-12-02'), task(7, '2026-11-01', 'completed'), task(8, null, 'cancelled')];
    const { rerender } = render(list(tasks));
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/Task 1.*Überfällig.*2.12.2026/);
    expect(rows[1]).toHaveTextContent('Task 229.1.2027');
    expect(rows[2]).toHaveTextContent('Task 329.1.2027');
    expect(screen.getByRole('button', { name: '+1 weitere Aufgabe' })).toBeVisible();
    const completedToggle = screen.getByRole('button', { name: '1 erledigte Aufgabe' });
    expect(completedToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('status')).toHaveTextContent(/^4 offene Aufgaben$/);
    rerender(list(tasks.filter(item => item.id >= 4)));
    expect(within(screen.getByRole('listitem')).getByText(i18n.t('dashboard:board.noDate'))).toBeVisible();
    expect(screen.queryByRole('button', { name: /weitere Aufgabe|Weniger Aufgaben/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 erledigte Aufgabe' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('expands the remaining open tasks in place and collapses them again independently of completed tasks (#2124, #2710)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    const tasks = [
      ...[1, 2, 3, 4, 5].map(id => task(id, `2026-12-1${id}`)),
      task(9, '2026-11-01', 'completed'),
    ];
    render(list(tasks));
    const more = screen.getByRole('button', { name: '+2 weitere Aufgaben' });
    const completedToggle = screen.getByRole('button', { name: '1 erledigte Aufgabe' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(completedToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(screen.getAllByRole('listitem').map(row => row.textContent?.slice(0, 6)))
      .toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5']);
    expect(completedToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('status')).toHaveTextContent(/^5 offene Aufgaben$/);
    const fewer = screen.getByRole('button', { name: 'Weniger Aufgaben anzeigen' });
    expect(fewer).toHaveAttribute('aria-expanded', 'true');
    expect(fewer).toHaveAttribute('aria-controls', screen.getByRole('list').id);
    fireEvent.click(completedToggle);
    expect(completedToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('listitem')).toHaveLength(6);
    fireEvent.click(fewer);
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(completedToggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('completes a task from its left checkbox, omits checkbox tooltip, names its planting and offers a retry on failure (#2124, #2710)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    const refresh = vi.fn();
    updateStatus.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
    render(list([task(1, '2026-12-03'), task(2, '2026-12-04')], {
      canComplete: true, refresh, renderContext: item => <span>{`Möhre · Anbauplan ${item.id}`}</span>,
    }));
    const [first] = screen.getAllByRole('listitem');
    const checkbox = within(first).getByRole('checkbox', { name: '„Task 1“ als erledigt markieren' });
    fireEvent.mouseOver(checkbox);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(first.firstElementChild).toContainElement(checkbox);
    expect(first.lastElementChild).toHaveTextContent('Heute');
    expect(first).toHaveTextContent('Möhre · Anbauplan 1');
    fireEvent.click(checkbox);
    expect(updateStatus).toHaveBeenCalledWith(1, 'completed');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Der Aufgabenstatus konnte nicht gespeichert werden.');
    expect(checkbox).not.toBeChecked();
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(within(alert).getByRole('button'));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(updateStatus).toHaveBeenLastCalledWith(1, 'completed');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a refused completion as not saved: checkbox back to open, update message, no replay (#584)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    const refresh = vi.fn();
    const refusal = new AxiosError('Service Unavailable', 'ERR_BAD_RESPONSE', { method: 'patch' } as never, undefined, {
      status: 503, statusText: 'Service Unavailable', headers: {}, config: {} as never,
      data: { code: 'write_locked', detail: 'OpenFarmPlanner is being updated.', retry_after: 60 },
    });
    updateStatus.mockRejectedValueOnce(refusal).mockResolvedValueOnce({});
    render(list([task(1, '2026-12-03')], { canComplete: true, refresh }));
    const checkbox = screen.getByRole('checkbox', { name: '„Task 1“ als erledigt markieren' });
    fireEvent.click(checkbox);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.');
    expect(checkbox).not.toBeChecked();
    expect(screen.getByText('Task 1')).toBeVisible();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(updateStatus).toHaveBeenCalledTimes(1);
    // The user saves again on purpose once the update is over.
    fireEvent.click(within(alert).getByRole('button'));
    await waitFor(() => expect(updateStatus).toHaveBeenCalledTimes(2));
  });

  it('moves a ticked task to the top of the completed group, opens it and unticking restores in_progress or pending (#2710)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    render(
      <StatefulCompactList initialTasks={[
        task(1, '2026-12-03', 'in_progress'),
        task(2, '2026-12-04', 'pending'),
        task(3, '2026-11-01', 'completed'),
      ]} />,
    );

    const completedToggle = screen.getByRole('button', { name: '1 erledigte Aufgabe' });
    expect(completedToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('status')).toHaveTextContent(/^2 offene Aufgaben$/);

    // Tick the in_progress task: completed group opens with the just-completed task listed first.
    const task1Checkbox = screen.getByRole('checkbox', { name: '„Task 1“ als erledigt markieren' });
    task1Checkbox.focus();
    fireEvent.click(task1Checkbox);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^1 offene Aufgabe$/));
    expect(updateStatus).toHaveBeenCalledWith(1, 'completed');

    const updatedToggle = screen.getByRole('button', { name: '2 erledigte Aufgaben' });
    expect(updatedToggle).toHaveAttribute('aria-expanded', 'true');
    const completedList = screen.getByRole('list', { name: '2 erledigte Aufgaben' });
    const completedRows = within(completedList).getAllByRole('listitem');
    expect(completedRows.map(row => row.textContent?.slice(0, 6))).toEqual(['Task 1', 'Task 3']);
    const task1Reopen = within(completedRows[0]).getByRole('checkbox', { name: '„Task 1“ wieder öffnen' });
    expect(task1Reopen).toBeChecked();
    expect(within(completedRows[0]).getByText('Task 1')).toHaveStyle({ textDecoration: 'line-through' });
    // Focus moved to the remaining open task after ticking Task 1.
    expect(screen.getByRole('checkbox', { name: '„Task 2“ als erledigt markieren' })).toHaveFocus();

    // Untick Task 1 (completed in current view from in_progress) -> restores in_progress.
    task1Reopen.focus();
    fireEvent.click(task1Reopen);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^2 offene Aufgaben$/));
    expect(updateStatus).toHaveBeenLastCalledWith(1, 'in_progress');
    expect(screen.getByRole('checkbox', { name: '„Task 1“ als erledigt markieren' })).toHaveFocus();

    // Untick Task 3 (already completed before this view) -> becomes pending.
    const task3Reopen = within(completedList).getByRole('checkbox', { name: '„Task 3“ wieder öffnen' });
    fireEvent.click(task3Reopen);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^3 offene Aufgaben$/));
    expect(updateStatus).toHaveBeenLastCalledWith(3, 'pending');
    expect(screen.queryByRole('button', { name: /erledigte Aufgabe/ })).not.toBeInTheDocument();
  });

  it('keeps the no-open-tasks message above the completed group when all tasks are done and collapses again on selection change (#2710)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    const initial = [task(1, '2026-12-03', 'pending'), task(2, '2026-11-01', 'completed')];
    const { rerender } = render(<StatefulCompactList initialTasks={initial} listKey="bed:1" />);

    const openCheckbox = screen.getByRole('checkbox', { name: '„Task 1“ als erledigt markieren' });
    openCheckbox.focus();
    fireEvent.click(openCheckbox);

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Keine offenen Aufgaben für dieses Beet.'));
    const completedToggle = screen.getByRole('button', { name: '2 erledigte Aufgaben' });
    expect(completedToggle).toHaveAttribute('aria-expanded', 'true');
    // When the last open task is completed, focus moves to its ticked checkbox in the opened completed group.
    expect(screen.getByRole('checkbox', { name: '„Task 1“ wieder öffnen' })).toHaveFocus();

    // Switching selection remounts with a new key -> completed group is collapsed by default again.
    rerender(<StatefulCompactList initialTasks={initial} listKey="bed:2" />);
    const resetToggle = screen.getByRole('button', { name: '2 erledigte Aufgaben' });
    expect(resetToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('checkbox', { name: '„Task 2“ wieder öffnen' })).not.toBeInTheDocument();

    // Expanding after remount and reopening a previously completed task sets status to pending.
    fireEvent.click(resetToggle);
    fireEvent.click(screen.getByRole('checkbox', { name: '„Task 1“ wieder öffnen' }));
    await waitFor(() => expect(updateStatus).toHaveBeenLastCalledWith(1, 'pending'));
  });

  it('focuses the +N more button when reopening a task that lands past the compact open-task limit (#2710)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    render(
      <StatefulCompactList initialTasks={[
        task(1, '2026-12-03', 'pending'),
        task(2, '2026-12-04', 'pending'),
        task(3, '2026-12-05', 'pending'),
        task(4, '2026-12-20', 'completed'),
      ]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: '1 erledigte Aufgabe' }));
    const reopenBox = screen.getByRole('checkbox', { name: '„Task 4“ wieder öffnen' });
    reopenBox.focus();
    fireEvent.click(reopenBox);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/^4 offene Aufgaben$/));
    expect(screen.getByRole('button', { name: '+1 weitere Aufgabe' })).toHaveFocus();
  });

  it('explains an unavailable parcel on reopen without retry and offers retry for transient reopen failures (#2710)', async () => {
    const refresh = vi.fn();
    const unavailableParcel = new AxiosError('Bad Request', 'ERR_BAD_REQUEST', { method: 'patch' } as never, undefined, {
      status: 400, statusText: 'Bad Request', headers: {}, config: {} as never,
      data: { field: ['This growing area is unavailable on the task date.'] },
    });
    updateStatus
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(unavailableParcel);

    render(list([task(1, '2026-11-01', 'completed')], { canComplete: true, refresh }));
    fireEvent.click(screen.getByRole('button', { name: '1 erledigte Aufgabe' }));
    const checkbox = screen.getByRole('checkbox', { name: '„Task 1“ wieder öffnen' });
    checkbox.focus();

    // Transient reopen failure leaves task completed, shows error + retry, and restores focus.
    fireEvent.click(checkbox);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Der Aufgabenstatus konnte nicht gespeichert werden.');
    expect(checkbox).toBeChecked();
    expect(checkbox).toHaveFocus();
    const retry = within(alert).getByRole('button', { name: 'Erneut versuchen' });

    // Retrying hits the unavailable parcel error -> explains reason, omits retry button.
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
      'Die Aufgabe kann nicht wieder geöffnet werden, weil die zugeordnete Parzelle am Aufgabentermin nicht verfügbar ist.',
    ));
    expect(within(screen.getByRole('alert')).queryByRole('button')).not.toBeInTheDocument();
    expect(checkbox).toBeChecked();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows completed tasks read-only without checkboxes when the user cannot complete tasks (#2710)', () => {
    render(list([task(1, '2026-11-01', 'completed')], { canComplete: false }));
    const toggle = screen.getByRole('button', { name: '1 erledigte Aufgabe' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const completedList = screen.getByRole('list', { name: '1 erledigte Aufgabe' });
    expect(within(completedList).getByText('Task 1')).toHaveStyle({ textDecoration: 'line-through' });
    expect(within(completedList).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('updates dates and urgency across local midnight while the selection stays open', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59));
    render(list([task(1, '2026-12-31'), task(2, '2027-01-01'), task(3, '2027-01-08')]));
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Heute');
    expect(rows[1]).toHaveTextContent('Morgen');
    expect(rows[2]).toHaveTextContent('8.1.2027');
    act(() => vi.advanceTimersByTime(1000));
    expect(rows[0]).toHaveTextContent(/Überfällig.*31.12.2026/);
    expect(rows[1]).toHaveTextContent('Heute');
    expect(rows[2]).toHaveTextContent('in 7 Tagen');
  });

  it('distinguishes loading, read failure and no outstanding tasks', () => {
    const { rerender } = render(list([], { loading: true }));
    expect(screen.getByRole('progressbar')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    rerender(list([], { failed: true }));
    expect(within(screen.getByRole('alert')).getByRole('button')).toBeVisible();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    rerender(list([task(1, null, 'completed')]));
    expect(screen.getByRole('status')).toHaveTextContent('Keine offenen Aufgaben für dieses Beet.');
    expect(screen.getByRole('button', { name: '1 erledigte Aufgabe' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it.each([
    [
      'offline',
      new AxiosError('Network Error', 'ERR_NETWORK'),
      'Der Aufgabenstatus konnte nicht gespeichert werden.',
      'Keine Verbindung zum Server.',
      true,
    ],
    [
      'timeout',
      new AxiosError('timeout of 60000ms exceeded', 'ECONNABORTED'),
      'Das Speichern des Aufgabenstatus wurde nicht bestätigt.',
      'Die Antwort hat zu lange gedauert.',
      true,
    ],
    [
      'server error',
      new AxiosError('Server Error', 'ERR_BAD_RESPONSE', { method: 'patch' } as never, undefined, {
        status: 500, statusText: 'Server Error', headers: {}, config: {} as never, data: { detail: 'raw 500' },
      }),
      'Der Aufgabenstatus konnte nicht gespeichert werden.',
      'Auf dem Server ist ein Fehler aufgetreten.',
      true,
    ],
    [
      'maintenance',
      new AxiosError('Service Unavailable', 'ERR_BAD_RESPONSE', { method: 'patch' } as never, undefined, {
        status: 503, statusText: 'Service Unavailable', headers: {}, config: {} as never,
        data: { code: 'write_locked', detail: 'Locked' },
      }),
      'Der Aufgabenstatus konnte nicht gespeichert werden.',
      'OpenFarmPlanner wird gerade aktualisiert.',
      true,
    ],
    [
      'missing permission',
      new AxiosError('Forbidden', 'ERR_BAD_REQUEST', { method: 'patch' } as never, undefined, {
        status: 403, statusText: 'Forbidden', headers: {}, config: {} as never, data: { detail: 'Permission denied' },
      }),
      'Der Aufgabenstatus konnte nicht gespeichert werden.',
      'Dir fehlt die Berechtigung dafür.',
      false,
    ],
    [
      'deleted task',
      new AxiosError('Not Found', 'ERR_BAD_REQUEST', { method: 'patch' } as never, undefined, {
        status: 404, statusText: 'Not Found', headers: {}, config: {} as never, data: { detail: 'Not found.' },
      }),
      'Der Aufgabenstatus konnte nicht gespeichert werden.',
      'Der Eintrag existiert nicht mehr.',
      false,
    ],
    [
      'expired session',
      new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', { method: 'patch' } as never, undefined, {
        status: 401, statusText: 'Unauthorized', headers: {}, config: {} as never, data: { detail: 'Not authenticated' },
      }),
      'Der Aufgabenstatus konnte nicht gespeichert werden.',
      'Deine Sitzung ist abgelaufen.',
      false,
    ],
  ])('explains %s on task status save and shows retry only when retryable (#2777)', async (_label, failure, headline, detail, retryable) => {
    updateStatus.mockRejectedValueOnce(failure);
    render(list([task(1, '2026-11-01', 'pending')], { canComplete: true }));
    fireEvent.click(screen.getByRole('checkbox', { name: '„Task 1“ als erledigt markieren' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(headline);
    expect(alert).toHaveTextContent(detail);
    if (retryable) {
      expect(within(alert).getByRole('button', { name: 'Erneut versuchen' })).toBeInTheDocument();
    } else {
      expect(within(alert).queryByRole('button', { name: 'Erneut versuchen' })).not.toBeInTheDocument();
    }
  });
});
