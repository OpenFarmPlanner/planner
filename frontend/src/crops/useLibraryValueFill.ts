import { useCallback, useMemo, useRef } from 'react';
import type { Crop } from '../api/types';
import { applyLibraryValues, EMPTY_LIBRARY_FILL, type LibraryFillMemory } from './libraryValueFill';

/** `applyLibraryValues` with its memory, for use inside a form-state updater. */
export function useLibraryValueFill() {
  const memoryRef = useRef(EMPTY_LIBRARY_FILL);
  // StrictMode runs an updater twice on the same input; both runs must see the same memory.
  const seenRef = useRef(new WeakMap<Partial<Crop>, LibraryFillMemory>());

  const apply = useCallback((
    form: Partial<Crop>,
    values: Partial<Crop>,
    syncSpecies?: Parameters<typeof applyLibraryValues>[3],
  ) => {
    const memory = seenRef.current.get(form) ?? memoryRef.current;
    seenRef.current.set(form, memory);
    const result = applyLibraryValues(form, values, memory, syncSpecies);
    memoryRef.current = result.memory;
    return result;
  }, []);

  const reset = useCallback(() => {
    memoryRef.current = EMPTY_LIBRARY_FILL;
    seenRef.current = new WeakMap();
  }, []);

  return useMemo(() => ({ apply, reset }), [apply, reset]);
}
