import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { OverflowTooltip } from '../components/OverflowTooltip';
import { isTextClipped } from '../components/textClipping';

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

describe('OverflowTooltip', () => {
  it('does not show a tooltip when text is fully visible', async () => {
    mockFinePointer(true);
    const user = userEvent.setup();

    render(
      <OverflowTooltip title="Pflanzdatum">
        <span>Pflanzdatum</span>
      </OverflowTooltip>,
    );

    mockElementOverflow(screen.getByText('Pflanzdatum'), { clientWidth: 120, scrollWidth: 120 });
    await user.hover(screen.getByText('Pflanzdatum'));

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows the full value when the trigger actually overflows', async () => {
    mockFinePointer(true);
    const user = userEvent.setup();

    render(
      <OverflowTooltip title="Sehr langer Spaltenwert">
        <span>Sehr langer Spaltenwert</span>
      </OverflowTooltip>,
    );

    mockElementOverflow(screen.getByText('Sehr langer Spaltenwert'), { clientWidth: 60, scrollWidth: 180 });
    await user.hover(screen.getByText('Sehr langer Spaltenwert'));

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Sehr langer Spaltenwert');
  });

  it('updates tooltip behavior after a resize changes overflow', async () => {
    mockFinePointer(true);
    const user = userEvent.setup();

    render(
      <OverflowTooltip title="Dynamische Breite">
        <span>Dynamische Breite</span>
      </OverflowTooltip>,
    );

    const trigger = screen.getByText('Dynamische Breite');
    mockElementOverflow(trigger, { clientWidth: 180, scrollWidth: 180 });
    await user.hover(trigger);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    await user.unhover(trigger);
    mockElementOverflow(trigger, { clientWidth: 60, scrollWidth: 180 });
    await user.hover(trigger);

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Dynamische Breite');
  });

  it('reveals a clipped column label on keyboard focus with a coarse primary pointer', async () => {
    mockFinePointer(false);
    const user = userEvent.setup();

    render(
      <div role="columnheader" tabIndex={0}>
        <OverflowTooltip title="Pflanzung" focusWithinColumnHeader>
          <span>Pflanzung</span>
        </OverflowTooltip>
      </div>,
    );

    mockElementOverflow(screen.getByText('Pflanzung'), { clientWidth: 40, scrollWidth: 70 });
    await user.tab();

    expect(screen.getByRole('columnheader')).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Pflanzung');
  });

  it('does not add hover tooltip parity on coarse touch pointers', async () => {
    mockFinePointer(false);
    const user = userEvent.setup();

    render(
      <OverflowTooltip title="Mobile gekürzt">
        <span>Mobile gekürzt</span>
      </OverflowTooltip>,
    );

    mockElementOverflow(screen.getByText('Mobile gekürzt'), { clientWidth: 40, scrollWidth: 160 });
    await user.hover(screen.getByText('Mobile gekürzt'));

    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('pins and dismisses the tooltip on tap when openOnTap is enabled on coarse touch pointers', async () => {
    mockFinePointer(false);
    const user = userEvent.setup();

    render(
      <div>
        <OverflowTooltip title="Sehr langer Dateiname.xlsx" openOnTap>
          <span tabIndex={0}>Sehr langer Dateiname.xlsx</span>
        </OverflowTooltip>
        <button type="button">Outside</button>
      </div>,
    );

    const trigger = screen.getByText('Sehr langer Dateiname.xlsx');
    mockElementOverflow(trigger, { clientWidth: 40, scrollWidth: 220 });

    await user.click(trigger);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Sehr langer Dateiname.xlsx');

    // Second tap dismisses it.
    await user.click(trigger);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());

    // Tap again, then tapping outside dismisses it.
    await user.click(trigger);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Sehr langer Dateiname.xlsx');
    await user.click(screen.getByRole('button', { name: 'Outside' }));
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('keeps keyboard focus silent on coarse pointers unless openOnTap is enabled', async () => {
    mockFinePointer(false);
    const user = userEvent.setup();

    render(
      <div>
        <OverflowTooltip title="Standard gekürzt">
          <span tabIndex={0}>Standard gekürzt</span>
        </OverflowTooltip>
        <OverflowTooltip title="Tippen erlaubt.xlsx" openOnTap>
          <span tabIndex={0}>Tippen erlaubt.xlsx</span>
        </OverflowTooltip>
      </div>,
    );

    const defaultTrigger = screen.getByText('Standard gekürzt');
    const tapTrigger = screen.getByText('Tippen erlaubt.xlsx');
    mockElementOverflow(defaultTrigger, { clientWidth: 40, scrollWidth: 200 });
    mockElementOverflow(tapTrigger, { clientWidth: 40, scrollWidth: 200 });

    // Focusing default (non-openOnTap) OverflowTooltip on a coarse pointer opens nothing.
    await user.tab();
    expect(defaultTrigger).toHaveFocus();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // Focusing an openOnTap OverflowTooltip on a coarse pointer reveals the full text.
    await user.tab();
    expect(tapTrigger).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Tippen erlaubt.xlsx');

    // Escape dismisses focus tooltip, and tapping still opens it on a coarse pointer.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());

    await user.click(tapTrigger);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Tippen erlaubt.xlsx');
  });
});

describe('isTextClipped (#2373)', () => {
  const path = (): HTMLElement => {
    const cell = document.createElement('span');
    cell.innerHTML = '<span class="prefix">Standort / Feld</span><span class="name">Beet 12</span>';
    document.body.append(cell);
    for (const element of [cell, ...Array.from(cell.querySelectorAll<HTMLElement>('span'))]) {
      mockElementOverflow(element, { clientWidth: 80, scrollWidth: 80 });
    }
    return cell;
  };

  it('is false while every part of a path is fully visible', () => {
    expect(isTextClipped(path())).toBe(false);
  });

  it('is true when the element itself overflows', () => {
    const cell = path();
    mockElementOverflow(cell, { clientWidth: 80, scrollWidth: 140 });
    expect(isTextClipped(cell)).toBe(true);
  });

  it('is true when a nested part is ellipsised', () => {
    const cell = path();
    const prefix = cell.querySelector<HTMLElement>('.prefix') as HTMLElement;
    prefix.style.overflow = 'hidden';
    mockElementOverflow(prefix, { clientWidth: 40, scrollWidth: 90 });
    expect(isTextClipped(cell)).toBe(true);
  });

  it('ignores a descendant that overflows visibly or is not laid out', () => {
    const cell = path();
    const [prefix, name] = Array.from(cell.querySelectorAll<HTMLElement>('span'));
    mockElementOverflow(prefix, { clientWidth: 40, scrollWidth: 90 });
    name.style.overflow = 'hidden';
    mockElementOverflow(name, { clientWidth: 0, scrollWidth: 60 });
    expect(isTextClipped(cell)).toBe(false);
  });
});

describe('OverflowTooltip inside a table cell (#2373)', () => {
  it('waits for the hover delay before previewing a clipped cell value', async () => {
    mockFinePointer(true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <div role="gridcell">
          <OverflowTooltip title="Sehr langer Zellwert">
            <span>Sehr langer Zellwert</span>
          </OverflowTooltip>
        </div>,
      );
      mockElementOverflow(screen.getByText('Sehr langer Zellwert'), { clientWidth: 60, scrollWidth: 180 });
      await user.hover(screen.getByText('Sehr langer Zellwert'));
      await act(async () => { vi.advanceTimersByTime(300); });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(400); });
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Sehr langer Zellwert');
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens nothing when the pointer leaves before the delay', async () => {
    mockFinePointer(true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(
        <div role="gridcell">
          <OverflowTooltip title="Sehr langer Zellwert">
            <span>Sehr langer Zellwert</span>
          </OverflowTooltip>
        </div>,
      );
      mockElementOverflow(screen.getByText('Sehr langer Zellwert'), { clientWidth: 60, scrollWidth: 180 });
      await user.hover(screen.getByText('Sehr langer Zellwert'));
      await user.unhover(screen.getByText('Sehr langer Zellwert'));
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
