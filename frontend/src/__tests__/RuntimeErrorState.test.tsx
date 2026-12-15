import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RuntimeErrorState from '../components/runtime/RuntimeErrorState';

const reloadForManualRecovery = vi.hoisted(() => vi.fn());

vi.mock('../runtime/chunkLoadErrors', async () => {
  const actual = await vi.importActual<typeof import('../runtime/chunkLoadErrors')>(
    '../runtime/chunkLoadErrors',
  );
  return { ...actual, reloadForManualRecovery };
});

describe('RuntimeErrorState', () => {
  beforeEach(() => {
    reloadForManualRecovery.mockClear();
  });

  it('shows the outer route fallback with updated copy and full-viewport layout', () => {
    const { container } = render(<RuntimeErrorState variant="routeError" />);

    expect(screen.getByText('Die Seite konnte nicht angezeigt werden.')).toBeInTheDocument();
    expect(screen.queryByText(/wiederhergestellt/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    expect(getComputedStyle(container.firstElementChild as HTMLElement).minHeight).toBe(
      `${window.innerHeight}px`,
    );
  });

  it('shows the content-area route fallback without a 100vh full-viewport wrapper', () => {
    const { container } = render(<RuntimeErrorState variant="routeError" surface="content" />);

    expect(
      screen.getByText(
        'Dieser Bereich konnte nicht angezeigt werden. Bitte lade die Seite neu oder wähle im Menü einen anderen Bereich.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    const minHeight = getComputedStyle(container.firstElementChild as HTMLElement).minHeight;
    expect(minHeight).not.toBe('100vh');
    expect(minHeight).not.toBe(`${window.innerHeight}px`);
  });

  it('renders a secondary escape link when provided on the outer fallback', () => {
    render(
      <RuntimeErrorState
        variant="routeError"
        secondaryAction={{ label: 'Zur Übersicht', href: '/app/dashboard' }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Seite neu laden' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Zur Übersicht' });
    expect(link).toHaveAttribute('href', '/app/dashboard');
  });

  it('shows the application update fallback with a manual reload action in both surfaces', () => {
    const { rerender, container } = render(<RuntimeErrorState variant="applicationUpdated" />);

    expect(
      screen.getByText('Die Anwendung konnte nicht automatisch aktualisiert werden. Bitte lade die Seite neu.'),
    ).toBeInTheDocument();
    expect(getComputedStyle(container.firstElementChild as HTMLElement).minHeight).toBe(
      `${window.innerHeight}px`,
    );

    rerender(<RuntimeErrorState variant="applicationUpdated" surface="content" />);
    expect(
      screen.getByText('Die Anwendung konnte nicht automatisch aktualisiert werden. Bitte lade die Seite neu.'),
    ).toBeInTheDocument();
    const contentMinHeight = getComputedStyle(container.firstElementChild as HTMLElement).minHeight;
    expect(contentMinHeight).not.toBe('100vh');
    expect(contentMinHeight).not.toBe(`${window.innerHeight}px`);
  });

  it('triggers the manual recovery reload when the action is used', () => {
    render(<RuntimeErrorState variant="applicationUpdated" />);

    fireEvent.click(screen.getByRole('button', { name: 'Seite neu laden' }));

    expect(reloadForManualRecovery).toHaveBeenCalledTimes(1);
  });

  it('triggers onRetry for the serverUnavailable variant', () => {
    const onRetry = vi.fn();
    render(<RuntimeErrorState variant="serverUnavailable" onRetry={onRetry} />);

    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(reloadForManualRecovery).not.toHaveBeenCalled();
  });
});
