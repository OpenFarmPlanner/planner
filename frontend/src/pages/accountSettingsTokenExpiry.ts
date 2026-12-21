// Expiry-date bounds and error handling shared by the two API-token creation forms.

import { extractApiErrorMessage } from '../api/errors';

/** Mirrors MAX_TOKEN_LIFETIME_DAYS in backend/farm/agent_api/serializers.py (#2766). */
export const TOKEN_MAX_LIFETIME_DAYS = 365;

/** The local date `days` from now as a date-input value (YYYY-MM-DD). */
export function dateInputInDays(days: number, now: Date = new Date()): string {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The `min`/`max` attributes of an expiry date input: tomorrow up to `maxDays` ahead. */
export function expiryDateLimits(maxDays: number): { min: string; max: string } {
  return { min: dateInputInDays(1), max: dateInputInDays(maxDays) };
}

type Translate = Parameters<typeof extractApiErrorMessage>[1];

/**
 * The localized reason a picked expiry date lies outside tomorrow … `maxDays` ahead.
 *
 * The forms skip the browser's constraint check, so a typed date outside the
 * picker limits is explained at the field, in the page language, before any request.
 */
export function expiryRangeError(value: string, maxDays: number, t: Translate): string | null {
  if (!value) return null;
  const { min, max } = expiryDateLimits(maxDays);
  if (value < min) return t('common:validation.expiryInPast');
  if (value > max) return t('common:validation.expiryTooFar', { limit: maxDays });
  return null;
}

export interface TokenCreateError {
  /** The message for the form alert; null when the date field carries the whole error. */
  formError: string | null;
  /** The localized rejection of the expiry date, shown at the date field. */
  expiryError: string | null;
}

/** Split a rejected token creation into the date-field error and the remaining form error. */
export function tokenCreateError(
  error: unknown, t: Translate, fallback: string,
): TokenCreateError {
  let expiryError: string | null = null;
  const message = extractApiErrorMessage(error, t, fallback, 'api_action', (fields) => {
    if (Object.keys(fields).every((field) => field === 'expires_at')) {
      expiryError = fields.expires_at ?? null;
    }
  });
  return expiryError ? { formError: null, expiryError } : { formError: message, expiryError: null };
}
