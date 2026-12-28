import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getStoredViewStateKeys,
  projectViewStateKey,
  readStoredViewState,
  removeStoredViewState,
  updateStoredViewState,
  writeStoredViewState,
} from '../utils/viewStateStorage';

describe('viewStateStorage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('builds project-scoped keys only for positive finite project ids', () => {
    expect(projectViewStateKey('foo', 7)).toBe('foo.7');
    expect(projectViewStateKey('foo', null)).toBeUndefined();
    expect(projectViewStateKey('foo', undefined)).toBeUndefined();
    expect(projectViewStateKey('foo', 0)).toBeUndefined();
    expect(projectViewStateKey('foo', -3)).toBeUndefined();
    expect(projectViewStateKey('foo', Number.NaN)).toBeUndefined();
  });

  it('round-trips valid JSON values and rejects invalid ones', () => {
    writeStoredViewState('test.key', { mode: 'compact' });
    expect(
      readStoredViewState('test.key', (value) => (
        value && typeof value === 'object' && 'mode' in value ? (value as { mode: string }).mode : undefined
      )),
    ).toBe('compact');

    window.localStorage.setItem('test.bad', '{not-json');
    expect(readStoredViewState('test.bad', (value) => value)).toBeUndefined();

    window.localStorage.setItem('test.wrongType', JSON.stringify(42));
    expect(readStoredViewState('test.wrongType', (value) => (typeof value === 'string' ? value : undefined))).toBeUndefined();
  });

  it('distinguishes absent entries from stored empty arrays', () => {
    expect(readStoredViewState('test.arr', (v) => (Array.isArray(v) ? v : undefined))).toBeUndefined();
    writeStoredViewState('test.arr', []);
    expect(readStoredViewState('test.arr', (v) => (Array.isArray(v) ? v : undefined))).toEqual([]);
  });

  it('lists keys by prefix, updates entries and removes when updater returns undefined', () => {
    writeStoredViewState('prefix.1', ['a', 'b']);
    writeStoredViewState('prefix.2', ['c']);
    writeStoredViewState('other.1', ['x']);

    expect(getStoredViewStateKeys('prefix.').sort()).toEqual(['prefix.1', 'prefix.2']);

    updateStoredViewState('prefix.1', (val) => (Array.isArray(val) ? val.filter((v) => v !== 'a') : val));
    expect(JSON.parse(window.localStorage.getItem('prefix.1') ?? 'null')).toEqual(['b']);

    updateStoredViewState('prefix.2', () => undefined);
    expect(window.localStorage.getItem('prefix.2')).toBeNull();

    removeStoredViewState('prefix.1');
    expect(window.localStorage.getItem('prefix.1')).toBeNull();
  });

  it('never throws when localStorage is blocked or full', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const removeSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const keySpy = vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });

    expect(readStoredViewState('x', (v) => v)).toBeUndefined();
    expect(() => writeStoredViewState('x', { a: 1 })).not.toThrow();
    expect(() => removeStoredViewState('x')).not.toThrow();
    expect(() => updateStoredViewState('x', (v) => v)).not.toThrow();
    expect(getStoredViewStateKeys('x')).toEqual([]);

    getSpy.mockRestore();
    setSpy.mockRestore();
    removeSpy.mockRestore();
    keySpy.mockRestore();
  });
});
