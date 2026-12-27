import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeployAnnouncementBanner } from '../DeployAnnouncementBanner';
import { beginWaitingRead, resetDeployStatusStore } from '../deployStatusStore';
import type { DeployAnnouncementController } from '../useDeployAnnouncement';

const reload = vi.fn();

function controller(overrides: Partial<DeployAnnouncementController>): DeployAnnouncementController {
  return {
    phase: 'idle',
    deadline: null,
    expectedDurationMs: 240_000,
    updateDeadline: null,
    receivedAt: 0,
    reload,
    realtime: { onEvent: vi.fn(), onFallbackPoll: vi.fn(), onReconnect: vi.fn() },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  reload.mockReset();
  resetDeployStatusStore();
});
afterEach(() => {
  resetDeployStatusStore();
  vi.useRealTimers();
});

describe('DeployAnnouncementBanner', () => {
  it('renders nothing visible while idle, but keeps an empty status region ready', () => {
    render(<DeployAnnouncementBanner controller={controller({})} />);
    expect(screen.queryByTestId('deploy-announcement')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('shows the German reference copy with countdown and expected duration', () => {
    render(<DeployAnnouncementBanner
      controller={controller({
        phase: 'countdown',
        deadline: performance.now() + 300_000,
        expectedDurationMs: 240_000,
      })}
    />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'OpenFarmPlanner wird in 5 Minuten aktualisiert. Bitte speichere bis dahin deine Eingaben. Danach ist Speichern für etwa 4 Minuten nicht möglich.',
    );
  });

  it('uses singular forms for 1 minute countdown and 1 minute expected duration', () => {
    render(<DeployAnnouncementBanner
      controller={controller({
        phase: 'countdown',
        deadline: performance.now() + 20_000,
        expectedDurationMs: 60_000,
      })}
    />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'OpenFarmPlanner wird in 1 Minute aktualisiert. Bitte speichere bis dahin deine Eingaben. Danach ist Speichern für etwa 1 Minute nicht möglich.',
    );
  });

  it('counts down visibly but announces to screen readers once, not on every tick', () => {
    const deadline = performance.now() + 185_000;
    render(<DeployAnnouncementBanner controller={controller({ phase: 'countdown', deadline })} />);
    const status = screen.getByRole('status');
    const announced = status.textContent;
    expect(announced).toContain('in 4 Minuten');
    act(() => { vi.advanceTimersByTime(70_000); });
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent('in 2 Minuten');
    expect(status.textContent).toBe(announced);
  });

  it('names the right minutes on the first render after sitting idle for a long time', () => {
    const { rerender } = render(<DeployAnnouncementBanner controller={controller({})} />);
    act(() => { vi.advanceTimersByTime(20 * 60_000); });
    const receivedAt = performance.now();
    rerender(<DeployAnnouncementBanner
      controller={controller({ phase: 'countdown', deadline: receivedAt + 185_000, receivedAt })}
    />);
    expect(screen.getByRole('status')).toHaveTextContent('in 4 Minuten');
  });

  it('is not a live region itself, so the changing text is not read out again', () => {
    render(<DeployAnnouncementBanner
      controller={controller({ phase: 'countdown', deadline: performance.now() + 300_000 })}
    />);
    expect(screen.getByTestId('deploy-announcement')).not.toHaveAttribute('role', 'alert');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('shows remaining time and decorative thin bar while updating, then hides the bar and switches to longer than expected', () => {
    const receivedAt = performance.now();
    const { rerender } = render(<DeployAnnouncementBanner
      controller={controller({ phase: 'countdown', deadline: receivedAt + 1_000, receivedAt })}
    />);
    rerender(<DeployAnnouncementBanner
      controller={controller({
        phase: 'updating',
        expectedDurationMs: 240_000,
        updateDeadline: receivedAt + 125_000,
        receivedAt,
      })}
    />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'OpenFarmPlanner wird gerade aktualisiert, noch etwa 3 Minuten. Speichern ist so lange nicht möglich. Lass diesen Tab offen, dann bleiben deine Eingaben erhalten.',
    );
    const bar = screen.getByTestId('deploy-announcement-progress');
    expect(bar).toHaveAttribute('aria-hidden', 'true');
    expect(bar).not.toHaveAttribute('role', 'progressbar');
    expect(screen.getByRole('status')).toHaveTextContent('noch etwa 3 Minuten');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    // Ticking within the expected duration keeps the same spoken announcement.
    const spokenWhileUpdating = screen.getByRole('status').textContent;
    act(() => { vi.advanceTimersByTime(65_000); });
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent('noch etwa 1 Minute.');
    expect(screen.getByRole('status').textContent).toBe(spokenWhileUpdating);

    // Once expected duration elapses, the bar disappears and the overtime text is announced once.
    act(() => { vi.advanceTimersByTime(61_000); });
    expect(screen.queryByTestId('deploy-announcement-progress')).not.toBeInTheDocument();
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'Die Aktualisierung dauert etwas länger als üblich. Deine Eingaben bleiben erhalten, solange dieser Tab offen ist.',
    );
    expect(screen.getByTestId('deploy-announcement')).toHaveAttribute('data-overtime', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('etwas länger als üblich');
  });

  it('shows the waiting-read hint while a view is waiting out the update', () => {
    const receivedAt = performance.now();
    act(() => { beginWaitingRead(); });
    render(<DeployAnnouncementBanner
      controller={controller({
        phase: 'updating',
        expectedDurationMs: 240_000,
        updateDeadline: receivedAt + 120_000,
        receivedAt,
      })}
    />);
    expect(screen.getByTestId('deploy-announcement-waiting')).toHaveTextContent(
      'Wird geladen, sobald die Aktualisierung fertig ist.',
    );
  });

  it('offers the reload button after the update', async () => {
    render(<DeployAnnouncementBanner controller={controller({ phase: 'updated' })} />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'OpenFarmPlanner wurde aktualisiert. Du kannst wieder speichern.',
    );
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(
      screen.getByRole('button', { name: 'Neu laden' }),
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
