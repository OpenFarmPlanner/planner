import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeployAnnouncementBanner } from '../DeployAnnouncementBanner';
import type { DeployAnnouncementController } from '../useDeployAnnouncement';

const reload = vi.fn();

function controller(overrides: Partial<DeployAnnouncementController>): DeployAnnouncementController {
  return {
    phase: 'idle',
    deadline: null,
    receivedAt: 0,
    reload,
    realtime: { onEvent: vi.fn(), onFallbackPoll: vi.fn(), onReconnect: vi.fn() },
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  reload.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('DeployAnnouncementBanner', () => {
  it('renders nothing visible while idle, but keeps an empty status region ready', () => {
    render(<DeployAnnouncementBanner controller={controller({})} />);
    expect(screen.queryByTestId('deploy-announcement')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('shows the German reference copy with the minutes left', () => {
    render(<DeployAnnouncementBanner
      controller={controller({ phase: 'countdown', deadline: performance.now() + 300_000 })}
    />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'OpenFarmPlanner wird in 5 Minuten aktualisiert. Bitte speichere deine Eingaben.',
    );
  });

  it('uses the singular for the last minute', () => {
    render(<DeployAnnouncementBanner
      controller={controller({ phase: 'countdown', deadline: performance.now() + 20_000 })}
    />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent('in 1 Minute aktualisiert');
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

  it('announces the updating state when it appears', () => {
    const { rerender } = render(<DeployAnnouncementBanner
      controller={controller({ phase: 'countdown', deadline: performance.now() + 1_000 })}
    />);
    rerender(<DeployAnnouncementBanner controller={controller({ phase: 'updating' })} />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.',
    );
    expect(screen.getByRole('status')).toHaveTextContent('wird gerade aktualisiert');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers the reload button after the update', async () => {
    render(<DeployAnnouncementBanner controller={controller({ phase: 'updated' })} />);
    expect(screen.getByTestId('deploy-announcement')).toHaveTextContent(
      'Eine neue Version von OpenFarmPlanner ist verfügbar.',
    );
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(
      screen.getByRole('button', { name: 'Neu laden' }),
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
