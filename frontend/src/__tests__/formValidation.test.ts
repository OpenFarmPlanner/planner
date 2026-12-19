import { describe, expect, it, vi } from 'vitest';
import { findFirstInvalidControl, focusFirstInvalidField } from '../utils/formValidation';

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

describe('findFirstInvalidControl', () => {
  it('returns the first invalid input in DOM order', () => {
    const form = document.createElement('form');
    const validInput = document.createElement('input');
    const invalidInput = document.createElement('input');
    invalidInput.setAttribute('aria-invalid', 'true');
    form.append(validInput, invalidInput);
    document.body.append(form);

    try {
      expect(findFirstInvalidControl(form)?.focusTarget).toBe(invalidInput);
    } finally {
      form.remove();
    }
  });

  it('focuses the first interactive child when aria-invalid sits on a group container', () => {
    const form = document.createElement('form');
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-invalid-scroll-target', 'true');
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-invalid', 'true');
    const chipButton = document.createElement('button');
    chipButton.type = 'button';
    group.appendChild(chipButton);
    wrapper.appendChild(group);
    form.appendChild(wrapper);
    document.body.append(form);

    try {
      const target = findFirstInvalidControl(form);
      expect(target?.focusTarget).toBe(chipButton);
      expect(target?.scrollTarget).toBe(wrapper);
    } finally {
      form.remove();
    }
  });

  it('returns null when nothing is invalid', () => {
    const form = document.createElement('form');
    form.appendChild(document.createElement('input'));
    expect(findFirstInvalidControl(form)).toBeNull();
    expect(findFirstInvalidControl(null)).toBeNull();
  });
});

