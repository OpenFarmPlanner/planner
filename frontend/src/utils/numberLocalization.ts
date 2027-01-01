/**
 * Utilities for locale-aware number formatting and parsing.
 *
 * These helpers are intended for UI formatting and user input parsing only.
 * API payloads and persisted values must remain numeric.
 */

import i18n from "i18next";

// Canonical regional variant used to format numbers, dates and month names
// for each UI language (docs/i18n-glossary.md: fr-FR and es-ES are canonical).
const FORMATTING_LOCALES: Record<string, string> = {
  de: "de-DE",
  en: "en-US",
  fr: "fr-FR",
  es: "es-ES",
  it: "it-IT",
  pt: "pt-PT",
  nl: "nl-NL",
  sv: "sv-SE",
};

export function resolveLocaleFromLanguage(language: string | undefined): string {
  if (!language) {
    return FORMATTING_LOCALES.en;
  }
  const base = language.toLowerCase().replace(/_/g, "-").split("-")[0];
  return FORMATTING_LOCALES[base] ?? language;
}

/**
 * Formatting locale of the UI language currently rendered. For helpers that
 * run outside a component; read at call time so a language switch applies on
 * the next render.
 */
export function getActiveFormattingLocale(): string {
  return resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
}

// Constructing an Intl.NumberFormat is one to two orders of magnitude more
// expensive than formatting with an existing one, and grid cells format
// numbers on every render — building one per call was a measurable share of
// the time spent scrolling large tables. The set of (locale, options) pairs an
// app run uses is small and fixed, so they are simply kept.
const numberFormatCache = new Map<string, Intl.NumberFormat>();

function getNumberFormat(
  locale: string,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const cacheKey = options ? `${locale}|${JSON.stringify(options)}` : locale;
  const cached = numberFormatCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  const formatter = new Intl.NumberFormat(locale, options);
  numberFormatCache.set(cacheKey, formatter);
  return formatter;
}

export function formatLocalizedNumber(
  value: number,
  locale: string,
  options?: Intl.NumberFormatOptions,
): string {
  if (!Number.isFinite(value)) {
    return "";
  }
  return getNumberFormat(locale, options).format(value);
}

export function formatLocalizedNumberForInput(
  value: number,
  locale: string,
  options?: Intl.NumberFormatOptions,
): string {
  return formatLocalizedNumber(value, locale, {
    useGrouping: false,
    maximumFractionDigits: 6,
    ...options,
  });
}

function getNumberSeparators(locale: string): {
  group: string;
  decimal: string;
} {
  const parts = getNumberFormat(locale).formatToParts(12345.6);
  const group = parts.find((part) => part.type === "group")?.value ?? ",";
  const decimal = parts.find((part) => part.type === "decimal")?.value ?? ".";
  return { group, decimal };
}

const WHITESPACE_GROUP_SEPARATORS = "[ \\u00a0\\u202f]";
const WHITESPACE_GROUPED_INT_RE = new RegExp(
  `^[1-9]\\d{0,2}(?:${WHITESPACE_GROUP_SEPARATORS}\\d{3})+$`,
);
const PLAIN_DIGITS_RE = /^\d+$/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isGroupedInteger(value: string, groupSeparator: string): boolean {
  const escaped = escapeRegExp(groupSeparator);
  return new RegExp(`^[1-9]\\d{0,2}(?:${escaped}\\d{3})+$`).test(value);
}

/**
 * Parses a localized user-entered number string into a finite number, or null
 * when the text is empty or not a valid number.
 *
 * - The locale's decimal separator always separates decimals (`.` in en-US,
 *   `,` in de/fr/es/it/pt/nl/sv).
 * - Thousands separators must form valid 3-digit groups (`1,000` / `1,000.5` in
 *   en-US; `1.000` / `1.000,5` in comma-decimal locales; `1 000` / `1\u202f000`
 *   / `1\u00a0000` in whitespace-grouping locales such as fr/pt/sv).
 * - A single alternate decimal separator (`,` in en-US, `.` in comma-decimal
 *   locales) still parses as a decimal whenever it is not a valid thousands
 *   grouping (`1,5`, `1,25`, `0,75`, `0,125` in en-US; `1.5`, `1.25`, `0.75`,
 *   `0.125` in comma-decimal locales).
 * - Trailing text, units, scientific notation, lone signs/separators, and
 *   malformed groupings return null.
 */
export function parseLocalizedNumber(
  rawInput: string,
  locale: string,
): number | null {
  const input = rawInput.trim();
  if (input === "") {
    return null;
  }

  const isNegative = input.startsWith("-") || input.startsWith("\u2212");
  const sign = isNegative ? -1 : 1;
  const unsigned =
    isNegative || input.startsWith("+") ? input.slice(1) : input;
  if (unsigned === "") {
    return null;
  }

  const { group, decimal } = getNumberSeparators(locale);
  const groupIsWhitespace = /^\s+$/.test(group);
  const alternateDecimal = decimal === "." ? "," : ".";
  // Comma-decimal locales with whitespace grouping (fr, pt, sv) also treat
  // dot-grouped thousands (e.g. "1.000", "1.000,5") as thousands rather than
  // silently reading "1.000" as 1.
  const nonWhitespaceGroup = groupIsWhitespace
    ? decimal === ","
      ? "."
      : null
    : group;

  const parseNormalized = (intPart: string, fracPart: string): number | null => {
    if (intPart === "" && fracPart === "") {
      return null;
    }
    if (!/^\d*$/.test(intPart) || !/^\d*$/.test(fracPart)) {
      return null;
    }
    const normalized = fracPart === "" ? intPart : `${intPart || "0"}.${fracPart}`;
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed)) {
      return null;
    }
    const signed = sign * parsed;
    return Object.is(signed, -0) ? 0 : signed;
  };

  if (PLAIN_DIGITS_RE.test(unsigned)) {
    return parseNormalized(unsigned, "");
  }

  if (/\s/.test(unsigned)) {
    if (!groupIsWhitespace) {
      return null;
    }
    const hasDecimal = unsigned.includes(decimal);
    const hasAltDecimal = unsigned.includes(alternateDecimal);
    if (hasDecimal && hasAltDecimal) {
      return null;
    }
    const sep = hasDecimal ? decimal : hasAltDecimal ? alternateDecimal : null;
    if (sep === null) {
      if (!WHITESPACE_GROUPED_INT_RE.test(unsigned)) {
        return null;
      }
      return parseNormalized(unsigned.replace(/\s/g, ""), "");
    }
    const parts = unsigned.split(sep);
    if (parts.length !== 2) {
      return null;
    }
    const [intPart, fracPart] = parts;
    if (!WHITESPACE_GROUPED_INT_RE.test(intPart) || !/^\d*$/.test(fracPart)) {
      return null;
    }
    return parseNormalized(intPart.replace(/\s/g, ""), fracPart);
  }

  if (unsigned.includes(decimal)) {
    const parts = unsigned.split(decimal);
    if (parts.length !== 2) {
      return null;
    }
    const [intPart, fracPart] = parts;
    if (!/^\d*$/.test(fracPart)) {
      return null;
    }
    if (intPart === "" || PLAIN_DIGITS_RE.test(intPart)) {
      return parseNormalized(intPart, fracPart);
    }
    if (nonWhitespaceGroup && isGroupedInteger(intPart, nonWhitespaceGroup)) {
      return parseNormalized(intPart.split(nonWhitespaceGroup).join(""), fracPart);
    }
    return null;
  }

  if (nonWhitespaceGroup && isGroupedInteger(unsigned, nonWhitespaceGroup)) {
    return parseNormalized(unsigned.split(nonWhitespaceGroup).join(""), "");
  }

  if (unsigned.includes(alternateDecimal)) {
    const parts = unsigned.split(alternateDecimal);
    if (parts.length !== 2) {
      return null;
    }
    const [intPart, fracPart] = parts;
    return parseNormalized(intPart, fracPart);
  }

  return null;
}

/**
 * A whole number as typed for a count: plain digits, or grouped as the locale
 * groups thousands (`1.000` in German, `1,000` in English). Decimals are null,
 * also trailing zeros such as `1.00`.
 */
export function parseLocalizedWholeNumber(rawInput: string, locale: string): number | null {
  const input = rawInput.trim();
  if (PLAIN_DIGITS_RE.test(input)) {
    return Number(input);
  }
  const { group, decimal } = getNumberSeparators(locale);
  const groupIsWhitespace = /^\s+$/.test(group);
  if (groupIsWhitespace && WHITESPACE_GROUPED_INT_RE.test(input)) {
    return Number(input.replace(/\s/g, ""));
  }
  // As in parseLocalizedNumber: dots also group where the locale uses spaces and a decimal comma.
  const separator = groupIsWhitespace ? (decimal === "," ? "." : null) : group;
  return separator && isGroupedInteger(input, separator)
    ? Number(input.split(separator).join(""))
    : null;
}
