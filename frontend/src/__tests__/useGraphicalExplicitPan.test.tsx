import { renderHook, act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type Konva from 'konva';
import { isSpaceKey, spaceBelongsToControl, useGraphicalExplicitPan } from '../pages/useGraphicalExplicitPan';

function fakeStage() {
  const container = document.createElement('div');
  const content = document.createElement('div');
  container.appendChild(content);
  document.body.appendChild(container);
  const stage = { container: () => container, getContent: () => content } as unknown as Konva.Stage;
  return { stage, container, content };
}

function pointer(type: string, init: PointerEventInit & { pointerType?: string }) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' });
  return event;
}

function setup(canStart = true, handTool = false) {
  const handlers = {
    acceptsSpace: vi.fn(() => true),
    canStart: vi.fn(() => canStart),
    handTool: vi.fn(() => handTool),
    onStart: vi.fn(),
    onMove: vi.fn(),
    onEnd: vi.fn(),
  };
  const hook = renderHook(() => useGraphicalExplicitPan(handlers));
  const { stage, container, content } = fakeStage();
  act(() => hook.result.current.sync({ 1: stage }));
  return { handlers, hook, container, content };
}

describe('useGraphicalExplicitPan', () => {
  it('recognizes Space and controls that own it', () => {
    expect(isSpaceKey({ key: ' ', code: 'Space' })).toBe(true);
    expect(isSpaceKey({ key: 'a', code: 'KeyA' })).toBe(false);
    const button = document.createElement('button');
    expect(spaceBelongsToControl(button)).toBe(true);
    expect(spaceBelongsToControl(document.createElement('div'))).toBe(false);
  });

  it('pans with the middle button and ends on release', () => {
    const { handlers, hook, container } = setup();
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 1, buttons: 4 })); });
    expect(handlers.onStart).toHaveBeenCalledWith(1, expect.any(Object));
    expect(hook.result.current.isPanning()).toBe(true);
    act(() => { container.dispatchEvent(pointer('pointermove', { buttons: 4 })); });
    expect(handlers.onMove).toHaveBeenCalledTimes(1);
    act(() => { container.dispatchEvent(pointer('pointerup', { button: 1 })); });
    expect(handlers.onEnd).toHaveBeenCalledWith(1);
    expect(hook.result.current.isPanning()).toBe(false);
  });

  it('ignores a primary press without Space and touch pointers', () => {
    const { handlers, container } = setup();
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 0, buttons: 1 })); });
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 1, buttons: 4, pointerType: 'touch' })); });
    expect(handlers.onStart).not.toHaveBeenCalled();
  });

  it('pans with Space plus primary drag and stops when Space is released', () => {
    const { handlers, container } = setup();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', cancelable: true })); });
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 0, buttons: 1 })); });
    expect(handlers.onStart).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ' })); });
    expect(handlers.onEnd).toHaveBeenCalledWith(1);
  });

  it('pans with a primary drag while the hand tool is on, and shows a grab cursor (#2345)', () => {
    const { handlers, hook, container, content } = setup(true, true);
    expect(content.style.cursor).toBe('grab');
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 0, buttons: 1 })); });
    expect(handlers.onStart).toHaveBeenCalledTimes(1);
    expect(content.style.cursor).toBe('grabbing');
    act(() => { container.dispatchEvent(pointer('pointerup', { button: 0 })); });
    expect(handlers.onEnd).toHaveBeenCalledWith(1);
    expect(hook.result.current.isPanning()).toBe(false);
    expect(content.style.cursor).toBe('grab');
  });

  it('leaves touch, secondary and chorded presses to other gestures with the hand tool on', () => {
    const { handlers, container } = setup(true, true);
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 0, buttons: 1, pointerType: 'touch' })); });
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 2, buttons: 2 })); });
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 0, buttons: 3 })); });
    expect(handlers.onStart).not.toHaveBeenCalled();
  });

  it('ends a hand-tool pan on Escape without another key handler seeing it', () => {
    const { handlers, container } = setup(true, true);
    const later = vi.fn();
    window.addEventListener('keydown', later);
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 0, buttons: 1 })); });
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(handlers.onEnd).toHaveBeenCalledWith(1);
    expect(later).not.toHaveBeenCalled();
    window.removeEventListener('keydown', later);
  });

  it('does not start while the canvas refuses a pan', () => {
    const { handlers, container } = setup(false);
    act(() => { container.dispatchEvent(pointer('pointerdown', { button: 1, buttons: 4 })); });
    expect(handlers.onStart).not.toHaveBeenCalled();
  });
});
