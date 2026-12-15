import { afterEach, describe, expect, it } from 'vitest';
import { isSafeAppOpeningPoint, isSafeBackgroundReloadPoint } from '../safeOpeningPoint';

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

afterEach(() => {
  setVisibility('visible');
  document.body.innerHTML = '';
});

describe('safe opening points', () => {
  it('the app opening point still requires a visible tab', () => {
    setVisibility('visible');
    expect(isSafeAppOpeningPoint()).toBe(true);
    setVisibility('hidden');
    expect(isSafeAppOpeningPoint()).toBe(false);
  });

  it('the background reload point requires a hidden tab', () => {
    setVisibility('visible');
    expect(isSafeBackgroundReloadPoint()).toBe(false);
    setVisibility('hidden');
    expect(isSafeBackgroundReloadPoint()).toBe(true);
  });

  it('both refuse an open dialog, an active edit and typed text', () => {
    for (const markup of [
      '<div role="dialog"></div>',
      '<div class="MuiDataGrid-cell--editing"></div>',
      '<textarea id="note"></textarea>',
    ]) {
      document.body.innerHTML = markup;
      (document.getElementById('note') as HTMLTextAreaElement | null)?.focus();
      setVisibility('visible');
      expect(isSafeAppOpeningPoint()).toBe(false);
      setVisibility('hidden');
      expect(isSafeBackgroundReloadPoint()).toBe(false);
    }
  });
});
