import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AlertSnackbar } from '../AlertSnackbar';

describe('AlertSnackbar', () => {
  afterEach(() => {
    Reflect.deleteProperty(document, 'fullscreenElement');
  });

  it('shows its message inside a fullscreen element and back in place afterwards', () => {
    const fullscreen = document.createElement('div');
    document.body.append(fullscreen);
    let current: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => current });
    const change = (element: Element | null) => act(() => {
      current = element;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    const { container } = render(<AlertSnackbar open message="Saved" severity="info" onClose={() => undefined} />);
    expect(container).toContainElement(screen.getByRole('alert'));

    change(fullscreen);
    expect(fullscreen).toContainElement(screen.getByRole('alert'));
    change(null);
    expect(container).toContainElement(screen.getByRole('alert'));
    fullscreen.remove();
  });
});
