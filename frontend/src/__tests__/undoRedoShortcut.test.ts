import { afterEach, describe, expect, it, vi } from 'vitest';
import { undoRedoShortcut } from '../utils/platform';

const press = (key: string, modifiers: Partial<KeyboardEventInit> = {}) => new KeyboardEvent('keydown', { key, ...modifiers });

describe('undoRedoShortcut', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('maps Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z outside Apple platforms', () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });
    expect(undoRedoShortcut(press('z', { ctrlKey: true }))).toBe('undo');
    expect(undoRedoShortcut(press('y', { ctrlKey: true }))).toBe('redo');
    expect(undoRedoShortcut(press('Z', { ctrlKey: true, shiftKey: true }))).toBe('redo');
    expect(undoRedoShortcut(press('z', { metaKey: true }))).toBeNull();
    expect(undoRedoShortcut(press('z', { ctrlKey: true, altKey: true }))).toBeNull();
    expect(undoRedoShortcut(press('z'))).toBeNull();
  });

  it('uses Command on Apple platforms', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    expect(undoRedoShortcut(press('z', { metaKey: true }))).toBe('undo');
    expect(undoRedoShortcut(press('z', { metaKey: true, shiftKey: true }))).toBe('redo');
    expect(undoRedoShortcut(press('z', { ctrlKey: true }))).toBeNull();
  });
});
