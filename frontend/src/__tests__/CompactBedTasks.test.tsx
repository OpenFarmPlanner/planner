import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../api/types';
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
    expect(screen.getByRole('status')).toHaveTextContent(/^4 offene Aufgaben$/);
    rerender(list(tasks.filter(item => item.id >= 4)));
    expect(within(screen.getByRole('listitem')).getByText(i18n.t('dashboard:board.noDate'))).toBeVisible();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('expands the remaining open tasks in place and collapses them again (#2124)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    const tasks = [1, 2, 3, 4, 5].map(id => task(id, `2026-12-1${id}`));
    render(list(tasks));
    const more = screen.getByRole('button', { name: '+2 weitere Aufgaben' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    expect(screen.getAllByRole('listitem').map(row => row.textContent?.slice(0, 6)))
      .toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4', 'Task 5']);
    expect(screen.getByRole('status')).toHaveTextContent(/^5 offene Aufgaben$/);
    const fewer = screen.getByRole('button', { name: 'Weniger Aufgaben anzeigen' });
    expect(fewer).toHaveAttribute('aria-expanded', 'true');
    expect(fewer).toHaveAttribute('aria-controls', screen.getByRole('list').id);
    fireEvent.click(fewer);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('completes a task from its left checkbox, names its planting and offers a retry on failure (#2124)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 3, 12));
    const refresh = vi.fn();
    updateStatus.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({});
    render(list([task(1, '2026-12-03'), task(2, '2026-12-04')], {
      canComplete: true, refresh, renderContext: item => <span>{`Möhre · Anbauplan ${item.id}`}</span>,
    }));
    const [first] = screen.getAllByRole('listitem');
    const checkbox = within(first).getByRole('checkbox', { name: '„Task 1“ als erledigt markieren' });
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
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });
});
