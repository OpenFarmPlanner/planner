import {
  formatLocalizedNumber,
  formatLocalizedNumberForInput,
  parseLocalizedNumber,
  parseLocalizedWholeNumber,
  resolveLocaleFromLanguage,
} from "../utils/numberLocalization";

describe("numberLocalization utilities", () => {
  it("formats decimals with comma in German locale", () => {
    expect(
      formatLocalizedNumber(12.75, "de-DE", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    ).toBe("12,75");
  });

  it("parses German decimal input with comma", () => {
    expect(parseLocalizedNumber("1,5", "de-DE")).toBe(1.5);
  });

  it("parses decimal input with dot in German locale", () => {
    expect(parseLocalizedNumber("1.5", "de-DE")).toBe(1.5);
  });

  it("returns null for invalid localized number input", () => {
    expect(parseLocalizedNumber("abc", "de-DE")).toBeNull();
  });

  it("parses English thousands separators and keeps comma decimals working (#3290)", () => {
    expect(parseLocalizedNumber("1,000", "en-US")).toBe(1000);
    expect(parseLocalizedNumber("1,250", "en-US")).toBe(1250);
    expect(parseLocalizedNumber("1,000.5", "en-US")).toBe(1000.5);
    expect(parseLocalizedNumber("1,234,567.89", "en-US")).toBe(1234567.89);
    expect(parseLocalizedNumber("-1,000", "en-US")).toBe(-1000);
    expect(parseLocalizedNumber("1.000", "en-US")).toBe(1);
    expect(parseLocalizedNumber("1.250", "en-US")).toBe(1.25);
    expect(parseLocalizedNumber("1,5", "en-US")).toBe(1.5);
    expect(parseLocalizedNumber("1,25", "en-US")).toBe(1.25);
    expect(parseLocalizedNumber("0,75", "en-US")).toBe(0.75);
    expect(parseLocalizedNumber("0,125", "en-US")).toBe(0.125);
    expect(parseLocalizedNumber("1.5", "en-US")).toBe(1.5);
    expect(parseLocalizedNumber("0.75", "en-US")).toBe(0.75);
  });

  it("parses German/European dot thousands separators and keeps dot decimals working (#3290)", () => {
    for (const locale of ["de-DE", "es-ES", "it-IT", "nl-NL"]) {
      expect(parseLocalizedNumber("1.000", locale)).toBe(1000);
      expect(parseLocalizedNumber("1.250", locale)).toBe(1250);
      expect(parseLocalizedNumber("1.000,5", locale)).toBe(1000.5);
      expect(parseLocalizedNumber("1.234.567,89", locale)).toBe(1234567.89);
      expect(parseLocalizedNumber("-1.000", locale)).toBe(-1000);
      expect(parseLocalizedNumber("1,000", locale)).toBe(1);
      expect(parseLocalizedNumber("1,250", locale)).toBe(1.25);
      expect(parseLocalizedNumber("1.5", locale)).toBe(1.5);
      expect(parseLocalizedNumber("1.25", locale)).toBe(1.25);
      expect(parseLocalizedNumber("0.75", locale)).toBe(0.75);
      expect(parseLocalizedNumber("0.125", locale)).toBe(0.125);
      expect(parseLocalizedNumber("1,5", locale)).toBe(1.5);
    }
  });

  it("parses space, NBSP and NNBSP thousands separators in fr/pt/sv locales (#3290)", () => {
    for (const locale of ["fr-FR", "pt-PT", "sv-SE"]) {
      expect(parseLocalizedNumber("1 000", locale)).toBe(1000);
      expect(parseLocalizedNumber("1\u202f000", locale)).toBe(1000);
      expect(parseLocalizedNumber("1\u00a0000", locale)).toBe(1000);
      expect(parseLocalizedNumber("1 234 567,89", locale)).toBe(1234567.89);
      expect(parseLocalizedNumber("1\u202f000,5", locale)).toBe(1000.5);
      expect(parseLocalizedNumber("1\u00a0000,5", locale)).toBe(1000.5);
      expect(parseLocalizedNumber("1.000", locale)).toBe(1000);
      expect(parseLocalizedNumber("1.000,5", locale)).toBe(1000.5);
      expect(parseLocalizedNumber("1,000", locale)).toBe(1);
      expect(parseLocalizedNumber("1,5", locale)).toBe(1.5);
      expect(parseLocalizedNumber("1.5", locale)).toBe(1.5);
      expect(parseLocalizedNumber("0.125", locale)).toBe(0.125);
      expect(parseLocalizedNumber("1 2", locale)).toBeNull();
      expect(parseLocalizedNumber("12 34", locale)).toBeNull();
      expect(parseLocalizedNumber("0 000", locale)).toBeNull();
    }
  });

  it("rejects trailing text, malformed groupings and lone punctuation in every locale (#3290)", () => {
    const locales = ["de-DE", "en-US", "fr-FR", "es-ES", "it-IT", "pt-PT", "nl-NL", "sv-SE"];
    const alwaysInvalid = [
      "",
      "   ",
      ".",
      ",",
      "+",
      "-",
      "+.",
      "-,",
      "12abc",
      "10m",
      "2,5 m",
      "1,000 ft",
      "1.5.2",
      "1,2,3",
      "1,23.5",
      "1.23,5",
      "1e3",
      "Infinity",
      "1 2",
      "12 34",
    ];
    for (const locale of locales) {
      for (const sample of alwaysInvalid) {
        expect(parseLocalizedNumber(sample, locale), `${locale}: ${JSON.stringify(sample)}`).toBeNull();
      }
    }
    expect(parseLocalizedNumber("1.000,5", "en-US")).toBeNull();
    expect(parseLocalizedNumber("1,000.5", "de-DE")).toBeNull();
    expect(parseLocalizedNumber("1 000", "en-US")).toBeNull();
    expect(parseLocalizedNumber("1 000", "de-DE")).toBeNull();
  });

  it("round-trips formatted numbers across all 8 supported languages (#3290)", () => {
    const languages = ["de", "en", "fr", "es", "it", "pt", "nl", "sv"];
    const samples = [0, 0.75, 1.5, 1.25, 1000, 1234.5, 12345.67, 1000000, -1234.5];
    for (const lang of languages) {
      const locale = resolveLocaleFromLanguage(lang);
      for (const value of samples) {
        expect(parseLocalizedNumber(formatLocalizedNumber(value, locale), locale)).toBe(value);
        expect(parseLocalizedNumber(formatLocalizedNumberForInput(value, locale), locale)).toBe(value);
      }
      expect(
        parseLocalizedNumber(formatLocalizedNumber(1.5, locale, { minimumFractionDigits: 3 }), locale),
      ).toBe(1.5);
    }
  });

  it("allows mid-typing decimal separators", () => {
    expect(parseLocalizedNumber("0,", "de-DE")).toBe(0);
    expect(parseLocalizedNumber("0.", "en-US")).toBe(0);
    expect(parseLocalizedNumber("1,000.", "en-US")).toBe(1000);
    expect(parseLocalizedNumber("1.000,", "de-DE")).toBe(1000);
    expect(parseLocalizedNumber(",5", "de-DE")).toBe(0.5);
    expect(parseLocalizedNumber(".5", "en-US")).toBe(0.5);
  });

  it("resolves language codes to locale tags", () => {
    expect(resolveLocaleFromLanguage("de")).toBe("de-DE");
    expect(resolveLocaleFromLanguage("en")).toBe("en-US");
  });

  it("formats editable values without grouping and allows precision overrides", () => {
    expect(formatLocalizedNumberForInput(1234.5678912, "de-DE")).toBe("1234,567891");
    expect(
      formatLocalizedNumberForInput(1234.567, "en-US", { maximumFractionDigits: 2 }),
    ).toBe("1234.57");
  });
});

describe('formatLocalizedNumber caching', () => {
  it('reuses one Intl.NumberFormat per locale and options', () => {
    // Grid cells format numbers on every render, and constructing a formatter
    // costs far more than using one — see numberLocalization.ts.
    const options = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
    formatLocalizedNumber(0, 'de-DE', options);

    const constructorSpy = vi.spyOn(Intl, 'NumberFormat');
    try {
      for (let i = 0; i < 25; i += 1) {
        expect(formatLocalizedNumber(i, 'de-DE', options)).toContain(',');
      }
      expect(constructorSpy).not.toHaveBeenCalled();
    } finally {
      constructorSpy.mockRestore();
    }
  });

  it('keeps formatters for different options apart', () => {
    expect(formatLocalizedNumber(1.5, 'de-DE', { minimumFractionDigits: 3 })).toBe('1,500');
    expect(formatLocalizedNumber(1.5, 'de-DE', { minimumFractionDigits: 1 })).toBe('1,5');
    expect(formatLocalizedNumber(1.5, 'en-US', { minimumFractionDigits: 1 })).toBe('1.5');
  });
});

describe("parseLocalizedWholeNumber (#3547)", () => {
  it.each([
    ["1000", "de-DE", 1000],
    ["1.000", "de-DE", 1000],
    [" 40.000 ", "de-DE", 40000],
    ["1,000", "en-US", 1000],
    ["1.000", "es-ES", 1000],
    ["1\u202f000", "fr-FR", 1000],
    ["1 000", "sv-SE", 1000],
    ["1.000", "pt-PT", 1000],
  ])("reads %s in %s as %d", (input, locale, expected) => {
    expect(parseLocalizedWholeNumber(input, locale)).toBe(expected);
  });

  it.each([
    ["1,5", "de-DE"], ["1.5", "en-US"], ["1.5", "de-DE"], ["1,5", "en-US"], ["1.00", "de-DE"],
    ["1,00", "en-US"], ["1,000", "de-DE"], ["1.000", "en-US"], ["1.0000", "de-DE"], ["-3", "de-DE"], ["", "de-DE"],
  ])("rejects %s in %s", (input, locale) => {
    expect(parseLocalizedWholeNumber(input, locale)).toBeNull();
  });
});
