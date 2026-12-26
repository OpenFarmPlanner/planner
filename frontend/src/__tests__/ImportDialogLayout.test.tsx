import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImportDialogActions, ImportPreviewFileRow } from '../components/ImportDialogLayout';
import { expectNoTooltip, tooltipOf } from './helpers/disabledActionTooltip';

function mockFinePointer(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      matches,
      media: query,
      onchange: null,
      removeEventListener: vi.fn(),
    })),
  });
}

function mockElementOverflow(element: HTMLElement, sizes: { clientWidth: number; scrollWidth: number }): void {
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: sizes.clientWidth });
  Object.defineProperty(element, 'scrollWidth', { configurable: true, value: sizes.scrollWidth });
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: 20 });
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 20 });
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  callback: ResizeObserverCallback;

  targets: Element[] = [];

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.targets.push(target);
  }

  unobserve(target: Element): void {
    this.targets = this.targets.filter(t => t !== target);
  }

  disconnect(): void {
    this.targets = [];
  }

  trigger(): void {
    this.callback([], this as unknown as ResizeObserver);
  }
}

describe('ImportPreviewFileRow', () => {
  it('shows the file name, short visible button text, full accessible name, and fires callback', async () => {
    const user = userEvent.setup();
    const onChooseAnotherFile = vi.fn();

    render(
      <ImportPreviewFileRow
        fileName="anbauplaene-2026.ods"
        actionLabel="Andere Datei"
        actionAriaLabel="Andere Datei wählen"
        onChooseAnotherFile={onChooseAnotherFile}
      />,
    );

    expect(screen.getByTestId('import-preview-file-name')).toHaveTextContent('anbauplaene-2026.ods');
    const button = screen.getByRole('button', { name: 'Andere Datei wählen' });
    expect(button).toHaveTextContent('Andere Datei');
    expect(button).toBeEnabled();

    await user.click(button);
    expect(onChooseAnotherFile).toHaveBeenCalledTimes(1);
  });

  it('disables the action button when disabled is true', () => {
    render(
      <ImportPreviewFileRow
        fileName="anbauplaene-2026.ods"
        actionLabel="Andere Datei"
        actionAriaLabel="Andere Datei wählen"
        disabled
        onChooseAnotherFile={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Andere Datei wählen' })).toBeDisabled();
  });

  it('reveals a truncated file name via mouse hover, keyboard focus (with Escape isolation), and touch tap', async () => {
    const longFileName = 'sehr_langer_dateiname_fuer_den_anbauplan_import_betrieb_sonnenacker_2026.xlsx';
    const onParentKeyDown = vi.fn();

    mockFinePointer(true);
    const user = userEvent.setup();

    render(
      <div onKeyDown={onParentKeyDown}>
        <ImportPreviewFileRow
          fileName={longFileName}
          actionLabel="Andere Datei"
          actionAriaLabel="Andere Datei wählen"
          onChooseAnotherFile={vi.fn()}
        />
        <button type="button">Outside</button>
      </div>,
    );

    const fileNameEl = screen.getByTestId('import-preview-file-name');
    mockElementOverflow(fileNameEl, { clientWidth: 120, scrollWidth: 480 });

    // Mouse hover reveals full file name.
    await user.hover(fileNameEl);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(longFileName);
    await user.unhover(fileNameEl);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());

    // Keyboard focus reveals full file name; Escape closes only the tooltip (does not bubble).
    await user.tab();
    expect(fileNameEl).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(longFileName);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    expect(onParentKeyDown).not.toHaveBeenCalled();

    // Touch / coarse pointer: tapping pins tooltip open, stays open on unhover, closes on outside tap.
    mockFinePointer(false);
    await user.click(fileNameEl);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(longFileName);
    await user.unhover(fileNameEl);
    expect(screen.getByRole('tooltip')).toHaveTextContent(longFileName);

    await user.click(screen.getByRole('button', { name: 'Outside' }));
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('shows no tooltip when the file name fits on one line', async () => {
    mockFinePointer(true);
    const user = userEvent.setup();

    render(
      <ImportPreviewFileRow
        fileName="kurz.csv"
        actionLabel="Andere Datei"
        actionAriaLabel="Andere Datei wählen"
        onChooseAnotherFile={vi.fn()}
      />,
    );

    const fileNameEl = screen.getByTestId('import-preview-file-name');
    mockElementOverflow(fileNameEl, { clientWidth: 200, scrollWidth: 60 });

    await user.hover(fileNameEl);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await user.click(fileNameEl);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});

describe('ImportDialogActions', () => {
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    MockResizeObserver.instances = [];
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver;
    vi.restoreAllMocks();
  });

  function mockRectWidth(element: HTMLElement, width: number): void {
    Object.defineProperty(element, 'clientWidth', { configurable: true, value: width });
    Object.defineProperty(element, 'offsetWidth', { configurable: true, value: width });
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: 36,
      right: width,
      width,
      height: 36,
      toJSON: () => ({}),
    });
  }

  function mockContainerWidth(element: HTMLElement, outerWidth: number, horizontalPadding = 8): void {
    element.style.paddingLeft = `${horizontalPadding}px`;
    element.style.paddingRight = `${horizontalPadding}px`;
    mockRectWidth(element, outerWidth);
  }

  it('keeps Cancel then Import in one row with matching Tab order when both fit', async () => {
    const user = userEvent.setup();

    render(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        onCancel={vi.fn()}
        primaryAction={{ label: '5 importieren', onClick: vi.fn() }}
      />,
    );

    const container = screen.getByTestId('import-dialog-actions');
    const cancelBtn = screen.getByRole('button', { name: 'Abbrechen' });
    const importBtn = screen.getByRole('button', { name: '5 importieren' });

    // 375px phone dialog: 311px outer - 16px horizontal padding = 295px available; 108 + 8 + 152 = 268px fits.
    mockContainerWidth(container, 311);
    mockRectWidth(cancelBtn, 108);
    mockRectWidth(importBtn, 152);

    act(() => {
      MockResizeObserver.instances.forEach(instance => instance.trigger());
    });

    expect(container).toHaveAttribute('data-layout', 'row');
    expect(cancelBtn.compareDocumentPosition(importBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.tab();
    expect(cancelBtn).toHaveFocus();
    await user.tab();
    expect(importBtn).toHaveFocus();
  });

  it('stacks with Import on top and Cancel below with matching Tab order when buttons do not fit, and restores row when widened', async () => {
    const user = userEvent.setup();

    render(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        onCancel={vi.fn()}
        primaryAction={{ label: '1234 importieren', onClick: vi.fn() }}
      />,
    );

    const container = screen.getByTestId('import-dialog-actions');
    const cancelBtn = screen.getByRole('button', { name: 'Abbrechen' });
    const importBtn = screen.getByRole('button', { name: '1234 importieren' });

    // 108 + 8 + 188 = 304 > 295 available width (311 - 16 padding) -> must stack.
    mockContainerWidth(container, 311);
    mockRectWidth(cancelBtn, 108);
    mockRectWidth(importBtn, 188);

    act(() => {
      MockResizeObserver.instances.forEach(instance => instance.trigger());
    });

    expect(container).toHaveAttribute('data-layout', 'stacked');
    // Visual top-to-bottom order matches DOM/Tab order: Import first, Cancel second.
    expect(importBtn.compareDocumentPosition(cancelBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.tab();
    expect(importBtn).toHaveFocus();
    await user.tab();
    expect(cancelBtn).toHaveFocus();

    // Widening the dialog restores the single right-aligned row.
    mockRectWidth(container, 600);
    act(() => {
      MockResizeObserver.instances.forEach(instance => instance.trigger());
    });

    expect(container).toHaveAttribute('data-layout', 'row');
    expect(cancelBtn.compareDocumentPosition(importBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders Cancel as a text button and Import as a contained button', () => {
    render(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        onCancel={vi.fn()}
        primaryAction={{ label: 'Importieren', onClick: vi.fn() }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Abbrechen' })).toHaveClass('MuiButton-text');
    expect(screen.getByRole('button', { name: 'Importieren' })).toHaveClass('MuiButton-contained');
  });

  it('re-measures when the primary label grows from 1 digit to 4 digits', () => {
    const { rerender } = render(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        onCancel={vi.fn()}
        primaryAction={{ label: '5 importieren', onClick: vi.fn() }}
      />,
    );

    const container = screen.getByTestId('import-dialog-actions');
    const cancelBtn = screen.getByRole('button', { name: 'Abbrechen' });
    const importBtn = screen.getByRole('button', { name: '5 importieren' });

    mockContainerWidth(container, 311);
    mockRectWidth(cancelBtn, 108);
    mockRectWidth(importBtn, 152);
    act(() => {
      MockResizeObserver.instances.forEach(instance => instance.trigger());
    });
    expect(container).toHaveAttribute('data-layout', 'row');

    // Simulate label growing to 4-digit count.
    mockRectWidth(importBtn, 192);
    rerender(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        onCancel={vi.fn()}
        primaryAction={{ label: '1234 importieren', onClick: vi.fn() }}
      />,
    );

    expect(container).toHaveAttribute('data-layout', 'stacked');
    expect(fireEvent.click(screen.getByRole('button', { name: '1234 importieren' }))).toBe(true);
  });

  it('supports cancelVariant="outlined" without changing the default text variant', () => {
    render(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        cancelVariant="outlined"
        onCancel={vi.fn()}
        primaryAction={{ label: 'Exportieren', onClick: vi.fn() }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Abbrechen' })).toHaveClass('MuiButton-outlined');
    expect(screen.getByRole('button', { name: 'Exportieren' })).toHaveClass('MuiButton-contained');
  });

  it('shows disabled tooltips when provided and still stacks and unstacks on resize', async () => {
    const user = userEvent.setup();

    render(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        cancelDisabled
        cancelDisabledTooltip="Aktion wird gerade verarbeitet."
        cancelVariant="outlined"
        onCancel={vi.fn()}
        primaryAction={{
          label: 'Exportieren',
          disabled: true,
          disabledTooltip: 'Keine Kultur ausgewählt',
          onClick: vi.fn(),
        }}
      />,
    );

    const container = screen.getByTestId('import-dialog-actions');
    const cancelBtn = screen.getByRole('button', { name: 'Abbrechen' });
    const exportBtn = screen.getByRole('button', { name: 'Exportieren' });

    expect(await tooltipOf(user, cancelBtn)).toHaveTextContent('Aktion wird gerade verarbeitet.');
    expect(await tooltipOf(user, exportBtn)).toHaveTextContent('Keine Kultur ausgewählt');

    mockContainerWidth(container, 256);
    mockRectWidth(cancelBtn, 128);
    mockRectWidth(exportBtn, 136);
    act(() => {
      MockResizeObserver.instances.forEach(instance => instance.trigger());
    });
    expect(container).toHaveAttribute('data-layout', 'stacked');
    expect(exportBtn.compareDocumentPosition(cancelBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    mockRectWidth(container, 360);
    act(() => {
      MockResizeObserver.instances.forEach(instance => instance.trigger());
    });
    expect(container).toHaveAttribute('data-layout', 'row');
    expect(cancelBtn.compareDocumentPosition(exportBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows no tooltip when disabledTooltip props are empty strings', async () => {
    const user = userEvent.setup();

    render(
      <ImportDialogActions
        cancelLabel="Abbrechen"
        cancelDisabledTooltip=""
        cancelVariant="outlined"
        onCancel={vi.fn()}
        primaryAction={{
          label: 'Exportieren',
          disabledTooltip: '',
          onClick: vi.fn(),
        }}
      />,
    );

    await expectNoTooltip(user, screen.getByRole('button', { name: 'Abbrechen' }));
    await expectNoTooltip(user, screen.getByRole('button', { name: 'Exportieren' }));
  });
});
