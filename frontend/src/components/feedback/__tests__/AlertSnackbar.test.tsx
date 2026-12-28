import { useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import theme from '../../../theme';
import { AlertSnackbar } from '../AlertSnackbar';
import { computeSnackbarBottomOffset } from '../openDialogLayering';

describe('AlertSnackbar', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(document, 'fullscreenElement');
  });

  it('portals to document.body by default, moves into a fullscreen element, and returns to document.body afterwards', () => {
    const fullscreen = document.createElement('div');
    document.body.append(fullscreen);
    let current: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => current });
    const change = (element: Element | null) => act(() => {
      current = element;
      document.dispatchEvent(new Event('fullscreenchange'));
    });

    const { container } = render(
      <div style={{ isolation: 'isolate' }} data-testid="isolated-shell">
        <AlertSnackbar open message="Saved" severity="info" onClose={() => undefined} />
      </div>,
    );
    const alert = screen.getByRole('alert');
    expect(container).not.toContainElement(alert);
    expect(document.body).toContainElement(alert);

    change(fullscreen);
    expect(fullscreen).toContainElement(screen.getByRole('alert'));

    change(null);
    const restoredAlert = screen.getByRole('alert');
    expect(fullscreen).not.toContainElement(restoredAlert);
    expect(container).not.toContainElement(restoredAlert);
    expect(document.body).toContainElement(restoredAlert);
    fullscreen.remove();
  });

  it('layers above an open Dialog, stays exposed to assistive technology, and dismisses without closing the Dialog', async () => {
    const user = userEvent.setup();

    function DialogWithSnackbarHarness() {
      const [dialogOpen, setDialogOpen] = useState(true);
      const [snackbarOpen, setSnackbarOpen] = useState(false);
      return (
        <ThemeProvider theme={theme}>
          <div style={{ isolation: 'isolate' }} data-testid="app-shell">
            <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)}>
              <DialogTitle>Versionsverlauf</DialogTitle>
              <DialogContent>
                <Button onClick={() => setSnackbarOpen(true)}>Trigger error</Button>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setDialogOpen(false)}>Schließen</Button>
              </DialogActions>
            </Dialog>
            <AlertSnackbar
              open={snackbarOpen}
              message="Die Aktualisierung konnte nicht übernommen werden."
              severity="error"
              closeText="Schließen"
              onClose={() => setSnackbarOpen(false)}
            />
          </div>
        </ThemeProvider>
      );
    }

    render(<DialogWithSnackbarHarness />);
    const dialog = screen.getByRole('dialog', { name: 'Versionsverlauf' });
    expect(dialog).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Trigger error' }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Die Aktualisierung konnte nicht übernommen werden.');

    const snackbarRoot = alert.closest('.MuiSnackbar-root') as HTMLElement;
    const modalRoot = dialog.closest('.MuiModal-root') as HTMLElement;
    expect(snackbarRoot).not.toBeNull();
    expect(modalRoot).not.toBeNull();
    expect(screen.getByTestId('app-shell')).not.toContainElement(snackbarRoot);
    expect(snackbarRoot.closest('[aria-hidden="true"]')).toBeNull();
    expect(Number(window.getComputedStyle(snackbarRoot).zIndex))
      .toBeGreaterThan(Number(window.getComputedStyle(modalRoot).zIndex));

    // Clicking inside the dialog must not dismiss the error snackbar via clickaway.
    await user.click(screen.getByText('Versionsverlauf'));
    expect(screen.getByRole('alert')).toBeVisible();

    // Dismissing the snackbar closes only the snackbar and keeps the dialog open.
    await user.click(within(alert).getByRole('button', { name: 'Schließen' }));
    await waitFor(() => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('dialog', { name: 'Versionsverlauf' })).toBeVisible();
  });

  it('strips aria-hidden if a Dialog opens while the snackbar is already visible', async () => {
    function SnackbarBeforeDialogHarness() {
      const [dialogOpen, setDialogOpen] = useState(false);
      return (
        <ThemeProvider theme={theme}>
          <button type="button" onClick={() => setDialogOpen(true)}>Open dialog</button>
          <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)}>
            <DialogTitle>Update from library</DialogTitle>
          </Dialog>
          <AlertSnackbar
            open
            message="Update failed"
            severity="error"
            onClose={() => undefined}
          />
        </ThemeProvider>
      );
    }

    render(<SnackbarBeforeDialogHarness />);
    const snackbarRoot = screen.getByRole('alert').closest('.MuiSnackbar-root') as HTMLElement;
    expect(snackbarRoot.getAttribute('aria-hidden')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open dialog' }));
    expect(screen.getByRole('dialog', { name: 'Update from library' })).toBeVisible();

    await waitFor(() => {
      expect(snackbarRoot.getAttribute('aria-hidden')).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent('Update failed');
    });
  });

  it('keeps error snackbars open while a Dialog is open and resumes auto-hide after the Dialog closes', async () => {
    vi.useFakeTimers();
    const onClose = vi.fn();

    const { rerender } = render(
      <ThemeProvider theme={theme}>
        <Dialog open onClose={() => undefined}>
          <DialogTitle>Open dialog</DialogTitle>
        </Dialog>
        <AlertSnackbar open message="Apply failed" severity="error" onClose={onClose} />
      </ThemeProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(onClose).not.toHaveBeenCalled();

    // Closing the dialog finishes its exit transition and restores the standard auto-hide timer.
    rerender(
      <ThemeProvider theme={theme}>
        <Dialog open={false} onClose={() => undefined}>
          <DialogTitle>Open dialog</DialogTitle>
        </Dialog>
        <AlertSnackbar open message="Apply failed" severity="error" onClose={onClose} />
      </ThemeProvider>,
    );

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('preserves standard auto-hide and clickaway behavior when no Dialog is open', () => {
    vi.useFakeTimers();
    const onErrorClose = vi.fn();
    render(
      <ThemeProvider theme={theme}>
        <AlertSnackbar open message="Page error" severity="error" onClose={onErrorClose} />
      </ThemeProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onErrorClose).toHaveBeenCalledTimes(1);

    const onInfoClose = vi.fn();
    render(
      <ThemeProvider theme={theme}>
        <AlertSnackbar open message="Saved" severity="info" onClose={onInfoClose} />
      </ThemeProvider>,
    );

    act(() => {
      // MUI's ClickAwayListener arms on a 0ms timeout so the opening click does not dismiss it.
      vi.advanceTimersByTime(0);
      document.body.click();
    });
    expect(onInfoClose).toHaveBeenCalledTimes(1);
  });

  it('lifts the snackbar clear of dialog actions that reach the bottom of the viewport and drops back once the dialog closes', async () => {
    // jsdom has no layout: place the dialog footer at the bottom of a 900px viewport.
    const viewportHeight = window.innerHeight;
    const actionsTop = viewportHeight - 70;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      if (this.classList.contains('MuiDialogActions-root')) {
        return DOMRect.fromRect({ x: 400, y: actionsTop, width: 600, height: 60 });
      }
      if (this.classList.contains('MuiSnackbar-root')) {
        return DOMRect.fromRect({ x: 380, y: viewportHeight - 72, width: 680, height: 48 });
      }
      return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
    });

    function LongDialogHarness({ dialogOpen, snackbarOpen = true }: { dialogOpen: boolean; snackbarOpen?: boolean }) {
      return (
        <ThemeProvider theme={theme}>
          <Dialog open={dialogOpen} onClose={() => undefined}>
            <DialogTitle>Update from library</DialogTitle>
            <DialogActions>
              <Button>Cancel</Button>
              <Button>Apply</Button>
            </DialogActions>
          </Dialog>
          <AlertSnackbar open={snackbarOpen} message="Apply failed" severity="error" onClose={() => undefined} />
        </ThemeProvider>
      );
    }

    const { rerender } = render(<LongDialogHarness dialogOpen />);
    let snackbarRoot = screen.getByRole('alert').closest('.MuiSnackbar-root') as HTMLElement;
    // 8px theme gap above the footer.
    await waitFor(() => expect(snackbarRoot.style.bottom).toBe(`${viewportHeight - actionsTop + 8}px`));

    // While it fades out it must not drop onto the dialog's buttons.
    rerender(<LongDialogHarness dialogOpen snackbarOpen={false} />);
    expect(snackbarRoot).toBeInTheDocument();
    expect(snackbarRoot.style.bottom).toBe(`${viewportHeight - actionsTop + 8}px`);
    await waitFor(() => expect(snackbarRoot).not.toBeInTheDocument());

    rerender(<LongDialogHarness dialogOpen />);
    snackbarRoot = screen.getByRole('alert').closest('.MuiSnackbar-root') as HTMLElement;
    await waitFor(() => expect(snackbarRoot.style.bottom).toBe(`${viewportHeight - actionsTop + 8}px`));

    rerender(<LongDialogHarness dialogOpen={false} />);
    await waitFor(() => expect(snackbarRoot.style.bottom).toBe(''));
  });

  it('keeps the default position when no dialog is open', () => {
    render(
      <ThemeProvider theme={theme}>
        <AlertSnackbar open message="Page error" severity="error" onClose={() => undefined} />
      </ThemeProvider>,
    );
    const snackbarRoot = screen.getByRole('alert').closest('.MuiSnackbar-root') as HTMLElement;
    expect(snackbarRoot.style.bottom).toBe('');
  });
});

describe('computeSnackbarBottomOffset', () => {
  const base = { snackbarHeight: 48, viewportHeight: 900, defaultOffset: 24, gap: 8 };

  it('keeps the default position without dialog actions', () => {
    expect(computeSnackbarBottomOffset({ ...base, actionsRect: null })).toBeNull();
  });

  it('keeps the default position when the dialog footer sits above the snackbar', () => {
    // Default snackbar top: 900 - 24 - 48 = 828.
    expect(computeSnackbarBottomOffset({ ...base, actionsRect: { top: 760, bottom: 828 } })).toBeNull();
  });

  it('rises just above a dialog footer that reaches into the snackbar area', () => {
    expect(computeSnackbarBottomOffset({ ...base, actionsRect: { top: 820, bottom: 868 } })).toBe(88);
  });

  it('never rises above the top of the viewport', () => {
    expect(computeSnackbarBottomOffset({ ...base, viewportHeight: 120, actionsRect: { top: 20, bottom: 110 } }))
      .toBe(120 - 48 - 8);
  });
});
