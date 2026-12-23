import axios from 'axios';

import { GROWING_METHOD_ERROR_KEYS, GROWING_METHODS_FIELD, MAX_GROWING_METHODS } from './growingMethods';

type T = (key: string, options?: Record<string, unknown>) => string;

/**
 * A rejected crop save's growing-method errors as form field errors (#2912):
 * list rules under `growing_methods`, an item's under
 * `growing_methods.<index>.<field>` (windows `…timing_windows.<n>`), and the
 * error without them for the generic handler, which would otherwise show an
 * item's `name` error at the crop's name. Codes are localized here; a raw
 * code or message never reaches the UI.
 */
export interface GrowingMethodServerErrors {
  fields: Record<string, string>;
  /** The error without its method entries; null when nothing else was rejected. */
  remaining: unknown;
}

const ITEM_CODE_KEYS: Readonly<Record<string, string>> = {
  required: 'crops:growingMethods.errors.nameRequired',
  blank: 'crops:growingMethods.errors.nameRequired',
  null: 'crops:growingMethods.errors.nameRequired',
  max_length: 'crops:growingMethods.errors.nameTooLong',
  min_value: 'crops:growingMethods.errors.notNegative',
  max_value: 'crops:growingMethods.errors.daysRange',
  invalid: 'crops:growingMethods.errors.invalid',
  invalid_choice: 'crops:growingMethods.errors.cultivationTypeNotOffered',
};

const codeOf = (entry: unknown): string | undefined => (
  entry && typeof entry === 'object' && 'code' in entry && typeof entry.code === 'string' ? entry.code : undefined
);

function listMessages(value: unknown, t: T): string | undefined {
  const entries = Array.isArray(value) ? value : [value];
  const messages = entries.flatMap((entry) => {
    const code = codeOf(entry);
    if (code && Object.hasOwn(GROWING_METHOD_ERROR_KEYS, code)) return [t(GROWING_METHOD_ERROR_KEYS[code])];
    if (code === 'max_length') return [t('crops:growingMethods.errors.tooMany', { limit: MAX_GROWING_METHODS })];
    return code ? [t('crops:growingMethods.errors.invalid')] : [];
  });
  return messages.length ? messages.join(' ') : undefined;
}

function itemMessage(value: unknown, t: T): string {
  const entries = Array.isArray(value) ? value : [value];
  const code = entries.map(codeOf).find(Boolean);
  const key = code && Object.hasOwn(ITEM_CODE_KEYS, code) ? ITEM_CODE_KEYS[code] : 'crops:growingMethods.errors.invalid';
  return t(key, { limit: 100, max: 3650 });
}

function collectItemErrors(item: Record<string, unknown>, prefix: string, t: T, fields: Record<string, string>): void {
  for (const [field, value] of Object.entries(item)) {
    const nested = field === 'timing_windows' && value && typeof value === 'object' && !Array.isArray(value);
    if (nested) {
      for (const windowIndex of Object.keys(value as Record<string, unknown>)) {
        fields[`${prefix}timing_windows.${windowIndex}`] = t('crops:timingWindows.incomplete');
      }
    } else {
      fields[`${prefix}${field}`] = itemMessage(value, t);
    }
  }
}

export function growingMethodServerErrors(error: unknown, t: T): GrowingMethodServerErrors {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return { fields: {}, remaining: error };
  const data = error.response.data as Record<string, unknown> | undefined;
  const tree = (data?.field_errors as Record<string, unknown> | undefined) ?? data;
  const value = tree && typeof tree === 'object' ? tree[GROWING_METHODS_FIELD] : undefined;
  if (value === undefined) return { fields: {}, remaining: error };

  const fields: Record<string, string> = {};
  if (value && typeof value === 'object' && !Array.isArray(value) && !codeOf(value)) {
    for (const [index, item] of Object.entries(value as Record<string, unknown>)) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        collectItemErrors(item as Record<string, unknown>, `${GROWING_METHODS_FIELD}.${index}.`, t, fields);
      }
    }
  } else {
    const message = listMessages(value, t);
    fields[GROWING_METHODS_FIELD] = message ?? t('crops:growingMethods.errors.invalid');
  }

  const without = (record: Record<string, unknown> | undefined) => (
    record ? Object.fromEntries(Object.entries(record).filter(([key]) => key !== GROWING_METHODS_FIELD)) : record
  );
  const strippedData = { ...without(data), ...(data?.field_errors ? { field_errors: without(data.field_errors as Record<string, unknown>) } : {}) };
  const otherFields = Object.keys(without(tree) ?? {}).filter((key) => key !== 'code' && key !== 'detail');
  const remaining = otherFields.length === 0 ? null : Object.assign(
    Object.create(Object.getPrototypeOf(error) as object) as object,
    error,
    { response: { ...error.response, data: strippedData } },
  );
  return { fields, remaining };
}
