import { useCallback, useMemo, useRef } from 'react';
import type { Crop, PublicCrop } from '../api/types';
import {
  applyLibraryValues,
  EMPTY_LIBRARY_FILL,
  followCultivationTypes,
  rememberLinkedDurations,
  takeBackLibraryValues,
  type LibraryFillMemory,
} from './libraryValueFill';

/** `applyLibraryValues` and its companions with their memory, for use inside a form-state updater. */
export function useLibraryValueFill() {
  const memoryRef = useRef(EMPTY_LIBRARY_FILL);
  // StrictMode runs an updater twice on the same input; both runs must see the same memory.
  const seenRef = useRef(new WeakMap<Partial<Crop>, LibraryFillMemory>());

  const remembered = useCallback((form: Partial<Crop>) => {
    const memory = seenRef.current.get(form) ?? memoryRef.current;
    seenRef.current.set(form, memory);
    return memory;
  }, []);

  const apply = useCallback((
    form: Partial<Crop>,
    values: Partial<Crop>,
    syncSpecies?: Parameters<typeof applyLibraryValues>[3],
  ) => {
    const result = applyLibraryValues(form, values, remembered(form), syncSpecies);
    memoryRef.current = result.memory;
    return result;
  }, [remembered]);

  const link = useCallback((form: Partial<Crop>, values: Partial<Crop>, entry: PublicCrop) => {
    memoryRef.current = rememberLinkedDurations(form, values, entry, remembered(form));
  }, [remembered]);

  /** `form` is the state before the cultivation type changed to the one in `next`. */
  const followTypes = useCallback((form: Partial<Crop>, next: Partial<Crop>) => {
    const result = followCultivationTypes(next, remembered(form));
    memoryRef.current = result.memory;
    return result.form;
  }, [remembered]);

  /** Takes a pick back when its entry names no cultivation type (#3597). */
  const takeBackUntyped = useCallback((form: Partial<Crop>) => {
    const memory = remembered(form);
    if (!memory.untyped) return form;
    memoryRef.current = EMPTY_LIBRARY_FILL;
    return takeBackLibraryValues(form, memory);
  }, [remembered]);

  const reset = useCallback(() => {
    memoryRef.current = EMPTY_LIBRARY_FILL;
    seenRef.current = new WeakMap();
  }, []);

  return useMemo(
    () => ({ apply, link, followTypes, takeBackUntyped, reset }),
    [apply, link, followTypes, takeBackUntyped, reset],
  );
}
