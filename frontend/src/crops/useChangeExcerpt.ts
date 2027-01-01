import { useEffect, useLayoutEffect, useState } from 'react';

/** The last clamped line is faded out, so a change there does not count as visible. */
const VISIBLE_SHARE = 0.75;
/** A text that moves anyway shows the change in its first half, so more of it can be read. */
const MOVED_VISIBLE_SHARE = 0.5;

function changeIsHidden(content: Element, visibleShare: number): boolean {
  const anchor = content.querySelector('[data-change-anchor]');
  if (!anchor || content.scrollHeight <= content.clientHeight + 1) return false;
  // The changed word can wrap to the line after the anchor; measure the word itself.
  const next = anchor.nextElementSibling;
  const change = next?.hasAttribute('data-change') ? next.getClientRects()[0] : undefined;
  const depth = (change ?? anchor.getBoundingClientRect()).bottom - content.getBoundingClientRect().top;
  return depth > content.clientHeight * visibleShare + 1;
}

/**
 * How far the shortened values of a row have to start later because their
 * change is below the clamped lines: `0` not at all, `1` a few words before the
 * change, `2` the word before it, `3` at the change itself. It measures the
 * full text first, then each step, and starts over whenever the row's width
 * changes. A change so far down that no column can show it starts at step `1`,
 * which saves rendering a long note.
 */
export function useChangeExcerpt(comparison: object | null, expanded: boolean, firstStep = 0, steps = 3): {
  rowRef: (element: HTMLElement | null) => void;
  excerptStep: number;
} {
  const [row, setRow] = useState<HTMLElement | null>(null);
  const [measured, setMeasured] = useState<{
    comparison: object; width: number; step: number; settled: boolean;
  } | null>(null);
  const current = measured && measured.comparison === comparison ? measured : null;

  useLayoutEffect(() => {
    if (!row || !comparison || expanded || current?.settled) return;
    const step = current?.step ?? firstStep;
    const share = step === 0 ? VISIBLE_SHARE : MOVED_VISIBLE_SHARE;
    const hidden = step < steps && Array.from(row.querySelectorAll('[data-clamped-value]'))
      .some((content) => changeIsHidden(content, share));
    // Measuring needs the rendered text; the updates happen before paint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMeasured({ comparison, width: row.clientWidth, step: hidden ? step + 1 : step, settled: !hidden });
  }, [row, comparison, expanded, current, firstStep, steps]);

  useEffect(() => {
    if (!row || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      setMeasured((previous) => (previous && previous.width !== row.clientWidth ? null : previous));
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [row]);

  return { rowRef: setRow, excerptStep: current?.step ?? firstStep };
}
