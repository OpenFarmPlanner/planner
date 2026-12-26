import { AxiosError, AxiosHeaders } from 'axios';
import { describe, expect, it } from 'vitest';

import type { CropGrowingMethod } from '../api/types';
import {
  applyGrowingMethodChange,
  duplicateGrowingMethod,
  emptyGrowingMethod,
  growingMethodChanged,
  growingMethodErrors,
  methodCultivationTypes,
  moveGrowingMethod,
  toGrowingMethodPayload,
  validateGrowingMethods,
  withCultivationType,
} from '../crops/growingMethods';
import { growingMethodServerErrors } from '../crops/growingMethodServerErrors';
import { emptyTimingWindow } from '../crops/timingWindows';

const t = (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key);

const method = (fields: Partial<CropGrowingMethod>): CropGrowingMethod => ({ ...emptyGrowingMethod('pre_cultivation'), ...fields });

const rejected = (data: unknown, status = 400): AxiosError => new AxiosError('Bad Request', 'ERR_BAD_REQUEST', undefined, undefined, {
  status, statusText: '', headers: {}, config: { headers: new AxiosHeaders() }, data,
});

describe('growing method helpers (#2912)', () => {
  it('drops the windows and propagation a new cultivation type does not use', () => {
    const sets = method({
      propagation_duration_days: 30,
      timing_windows: [emptyTimingWindow('pre_cultivation', 'decade'), emptyTimingWindow('harvest', 'decade')],
    });
    const direct = withCultivationType(sets, 'direct_sowing');
    expect(direct.propagation_duration_days).toBeNull();
    expect(direct.timing_windows.map(window => window.kind)).toEqual(['harvest']);
  });

  it('moves a method and ignores a move past either end', () => {
    expect(moveGrowingMethod(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveGrowingMethod(['a', 'b'], 1, 2)).toEqual(['a', 'b']);
    expect(moveGrowingMethod(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });

  it('writes trimmed names and keeps the id only for the same crop', () => {
    const own = method({ id: 4, name: ' Steckzwiebel ' });
    expect(toGrowingMethodPayload(own)).toMatchObject({ id: 4, name: 'Steckzwiebel' });
    expect(toGrowingMethodPayload(own, false)).not.toHaveProperty('id');
  });

  it('sees a change only when a written value changed', () => {
    const before = method({ id: 1, name: 'A' });
    expect(growingMethodChanged(before, method({ id: 1, name: ' A ' }))).toBe(false);
    expect(growingMethodChanged(before, method({ id: 1, name: 'A', row_spacing_cm: 30 }))).toBe(true);
  });

  it('duplicates a method without its id under a name the crop does not use', () => {
    const names = (key: string, options?: Record<string, unknown>) => (options ? `(copy ${options.number})` : '(copy)');
    const own = method({ id: 4, name: 'Seed onion', timing_windows: [emptyTimingWindow('harvest', 'decade')] });
    const copy = duplicateGrowingMethod(own, [own], names);
    expect(copy).toMatchObject({ id: undefined, name: 'Seed onion (copy)' });
    expect(copy.timing_windows).toEqual(own.timing_windows);
    expect(copy.timing_windows[0]).not.toBe(own.timing_windows[0]);
    expect(duplicateGrowingMethod(own, [own, method({ name: 'seed onion (COPY)' })], names).name).toBe('Seed onion (copy 2)');
    const long = method({ id: 5, name: 'x'.repeat(100) });
    expect(duplicateGrowingMethod(long, [long], names).name).toHaveLength(100);
  });

  it('applies one change to the stored list and leaves the other methods alone', () => {
    const stored = [method({ id: 1, name: 'A' }), method({ id: 2, name: 'B' }), method({ id: 3, name: 'C' })];
    const ids = (change: Parameters<typeof applyGrowingMethodChange>[1]) => (
      applyGrowingMethodChange(stored, change)?.methods.map(({ id, name }) => `${id ?? 'new'}:${name}`));
    expect(ids({ type: 'save', method: method({ id: 2, name: 'B2' }) })).toEqual(['1:A', '2:B2', '3:C']);
    expect(ids({ type: 'save', method: method({ name: 'D' }) })).toEqual(['1:A', '2:B', '3:C', 'new:D']);
    expect(ids({ type: 'move', id: 3, to: 'up' })).toEqual(['1:A', '3:C', '2:B']);
    expect(ids({ type: 'move', id: 3, to: 'down' })).toEqual(['1:A', '2:B', '3:C']);
    expect(ids({ type: 'delete', id: 1 })).toEqual(['2:B', '3:C']);
    // Deleted elsewhere since the page loaded: never recreated silently.
    expect(applyGrowingMethodChange(stored, { type: 'save', method: method({ id: 9, name: 'X' }) })).toBeNull();
    expect(applyGrowingMethodChange(stored, { type: 'delete', id: 9 })).toBeNull();
  });

  it('offers the crop types with the default first, and both when the crop names none', () => {
    expect(methodCultivationTypes({ cultivation_types: ['pre_cultivation', 'direct_sowing'], cultivation_type: 'direct_sowing' }))
      .toEqual(['direct_sowing', 'pre_cultivation']);
    expect(methodCultivationTypes({ cultivation_types: [] })).toEqual(['pre_cultivation', 'direct_sowing']);
  });

  it('validates names, types, days, spacings and windows per method', () => {
    const methods = [
      method({ name: 'Steckzwiebel', growth_duration_days: 3651 }),
      method({ name: ' steckzwiebel ', row_spacing_cm: -1 }),
      method({ name: '', cultivation_type: 'direct_sowing', timing_windows: [emptyTimingWindow('harvest', 'decade')] }),
      method({ name: 'x'.repeat(101) }),
    ];
    const submit = validateGrowingMethods(methods, ['pre_cultivation'], t, 'submit');
    expect(submit).toEqual({
      'growing_methods.0.growth_duration_days': 'growingMethods.errors.daysRange {"max":3650}',
      'growing_methods.1.name': 'growingMethods.errors.nameDuplicate',
      'growing_methods.1.row_spacing_cm': 'growingMethods.errors.notNegative',
      'growing_methods.2.name': 'growingMethods.errors.nameRequired',
      'growing_methods.2.cultivation_type': 'growingMethods.errors.cultivationTypeNotOffered',
      'growing_methods.2.timing_windows.0': 'timingWindows.incomplete',
      'growing_methods.3.name': 'growingMethods.errors.nameTooLong {"limit":100}',
    });
    // While typing, an empty name or an unfinished window is not an error yet.
    const change = validateGrowingMethods(methods, ['pre_cultivation'], t, 'change');
    expect(change).not.toHaveProperty('growing_methods.2.name');
    expect(change).not.toHaveProperty('growing_methods.2.timing_windows.0');
    expect(growingMethodErrors(submit, 2)).toEqual({
      name: 'growingMethods.errors.nameRequired',
      cultivation_type: 'growingMethods.errors.cultivationTypeNotOffered',
      'timing_windows.0': 'timingWindows.incomplete',
    });
  });
});

describe('growingMethodServerErrors (#2912)', () => {
  it.each([
    ['growing_methods_on_variety', 'crops:growingMethods.errors.onVariety'],
    ['growing_method_unknown', 'crops:growingMethods.errors.unknown'],
    ['growing_method_name_duplicate', 'crops:growingMethods.errors.nameDuplicate'],
    ['growing_method_cultivation_type_not_offered', 'crops:growingMethods.errors.cultivationTypeNotOffered'],
    ['growing_method_id_duplicate', 'crops:growingMethods.errors.idDuplicate'],
  ])('maps the list code %s to a localized message', (code, key) => {
    const error = rejected({ code: 'validation_error', growing_methods: ['raw'], field_errors: { growing_methods: [{ code }] } });
    expect(growingMethodServerErrors(error, t)).toEqual({ fields: { growing_methods: key }, remaining: null });
  });

  it('puts item errors at the method field and never shows a raw code', () => {
    const error = rejected({
      code: 'validation_error',
      field_errors: { growing_methods: {
        0: { name: [{ code: 'max_length' }], growth_duration_days: [{ code: 'max_value' }] },
        2: { timing_windows: { 1: { end_month: [{ code: 'required' }] } }, cultivation_type: [{ code: 'something_new' }] },
      } },
    });
    expect(growingMethodServerErrors(error, t).fields).toEqual({
      'growing_methods.0.name': 'crops:growingMethods.errors.nameTooLong {"limit":100,"max":3650}',
      'growing_methods.0.growth_duration_days': 'crops:growingMethods.errors.daysRange {"limit":100,"max":3650}',
      'growing_methods.2.timing_windows.1': 'crops:timingWindows.incomplete',
      'growing_methods.2.cultivation_type': 'crops:growingMethods.errors.invalid {"limit":100,"max":3650}',
    });
  });

  it('leaves the other rejected fields to the generic handler', () => {
    const error = rejected({
      code: 'validation_error', name: ['taken'], growing_methods: ['raw'],
      field_errors: { name: [{ code: 'unique' }], growing_methods: [{ code: 'growing_method_unknown' }] },
    });
    const { remaining } = growingMethodServerErrors(error, t);
    expect(remaining).toBeInstanceOf(AxiosError);
    const data = (remaining as AxiosError).response?.data;
    expect(data).toEqual({ code: 'validation_error', name: ['taken'], field_errors: { name: [{ code: 'unique' }] } });
  });

  it('passes other errors through untouched', () => {
    const conflict = rejected({ detail: 'gone' }, 409);
    expect(growingMethodServerErrors(conflict, t)).toEqual({ fields: {}, remaining: conflict });
    const other = rejected({ code: 'validation_error', field_errors: { name: [{ code: 'blank' }] } });
    expect(growingMethodServerErrors(other, t)).toEqual({ fields: {}, remaining: other });
  });
});
