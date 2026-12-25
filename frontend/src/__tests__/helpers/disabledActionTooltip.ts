import { screen, waitFor } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { expect } from 'vitest';

const TOOLTIP_ENTER_DELAY_MS = 100;

type User = ReturnType<typeof userEvent.setup>;

/**
 * Hovers a control wrapped in `DisabledActionTooltip` and returns *its* tooltip.
 *
 * The wrapper puts the control inside a span and MUI points that span's
 * `aria-describedby` at the popper it renders. Going through the attribute is
 * what ties the text to the control being hovered: a plain
 * `findByRole('tooltip')` returns whichever popper happens to be open, and
 * clicking a button leaves the pointer on it, so its own tooltip is often still
 * showing while a second control is asserted.
 *
 * The pointer first leaves the wrapper and the helper waits until its tooltip
 * has closed. MUI opens a tooltip from a timer that keeps the `open` value of
 * the render it was hovered in, so hovering while a close is still uncommitted
 * (a slow click opens the tooltip before the control turns disabled) leaves it
 * shut for good once the close lands.
 */
export const tooltipOf = async (user: User, control: HTMLElement): Promise<HTMLElement> => {
  const wrapper = control.parentElement as HTMLElement;
  await user.pointer({ target: wrapper.ownerDocument.body });
  await waitFor(() => expect(wrapper).not.toHaveAttribute('aria-describedby'));
  // Let any queued 0 ms MUI leaveTimer settle before hovering back onto the wrapper (#3036).
  await new Promise((resolve) => setTimeout(resolve, 0));
  await user.hover(wrapper);
  return waitFor(() => {
    const id = wrapper.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    const tooltip = document.getElementById(id as string);
    expect(tooltip).toBeTruthy();
    return tooltip as HTMLElement;
  }, { timeout: 3000 });
};

/** Asserts that a `DisabledActionTooltip`-wrapped control explains nothing. */
export const expectNoTooltip = async (user: User, control: HTMLElement): Promise<void> => {
  const wrapper = control.parentElement as HTMLElement;
  await user.hover(wrapper);
  // MUI opens tooltips after a 100 ms enter delay; asserting immediately would pass vacuously.
  await new Promise((resolve) => setTimeout(resolve, TOOLTIP_ENTER_DELAY_MS * 2));
  expect(wrapper).not.toHaveAttribute('aria-describedby');
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
};
