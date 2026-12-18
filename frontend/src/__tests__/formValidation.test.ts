import { describe, expect, it, vi } from 'vitest';
import { focusFirstInvalidField } from '../utils/formValidation';

describe('focusFirstInvalidField', () => {
  it('scrolls and focuses the first non-empty invalid field target in order', () => {
    const container = document.createElement('div');
    const firstInput = document.createElement('input');
    const secondInput = document.createElement('input');
    container.appendChild(firstInput);
    document.body.append(container, secondInput);

    const scrollContainer = vi.fn();
    const scrollSecond = vi.fn();
    container.scrollIntoView = scrollContainer;
    secondInput.scrollIntoView = scrollSecond;

    try {
      const focused = focusFirstInvalidField([
        false,
        null,
        { focusTarget: firstInput, scrollTarget: container },
        secondInput,
      ]);

      expect(focused).toBe(true);
      expect(scrollContainer).toHaveBeenCalledWith({ block: 'nearest' });
      expect(scrollSecond).not.toHaveBeenCalled();
      expect(firstInput).toHaveFocus();
    } finally {
      container.remove();
      secondInput.remove();
    }
  });

  it('returns false when no valid target is provided', () => {
    expect(focusFirstInvalidField([false, null, undefined, { focusTarget: null }])).toBe(false);
  });
});
