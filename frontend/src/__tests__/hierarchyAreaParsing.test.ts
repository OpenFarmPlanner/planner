import {
  areaFromSides,
  findInvalidDimension,
  normalizeAreaValue,
  parseAreaExpression,
  parseAreaValue,
  parseDimensionValue,
} from '../components/hierarchy/utils/hierarchyAreaParsing';

describe('parseAreaExpression', () => {
  it('reads a plain number', () => {
    expect(parseAreaExpression('12')).toBe(12);
    expect(parseAreaExpression('12.5')).toBe(12.5);
  });

  it('accepts the German decimal comma', () => {
    expect(parseAreaExpression('12,5')).toBe(12.5);
  });

  it('multiplies out a bed measured as length by width', () => {
    expect(parseAreaExpression('10*2')).toBe(20);
    expect(parseAreaExpression('10 x 2')).toBe(20);
    expect(parseAreaExpression('10 × 2')).toBe(20);
    expect(parseAreaExpression('10 X 2')).toBe(20);
  });

  it('multiplies more than two factors', () => {
    expect(parseAreaExpression('2*3*4')).toBe(24);
  });

  it('combines commas and multiplication', () => {
    expect(parseAreaExpression('1,5 x 2,5')).toBe(3.75);
  });

  it('ignores surrounding whitespace', () => {
    expect(parseAreaExpression('  7  ')).toBe(7);
  });

  it('returns undefined for empty input', () => {
    expect(parseAreaExpression('')).toBeUndefined();
    expect(parseAreaExpression('   ')).toBeUndefined();
  });

  it('rejects anything that is not a bare number, rather than guessing', () => {
    expect(parseAreaExpression('10 m²')).toBeUndefined();
    expect(parseAreaExpression('zehn')).toBeUndefined();
    expect(parseAreaExpression('10+2')).toBeUndefined();
    expect(parseAreaExpression('1e3')).toBeUndefined();
  });

  it('rejects a negative area, since a bed cannot have one', () => {
    expect(parseAreaExpression('-5')).toBeUndefined();
    expect(parseAreaExpression('10 * -2')).toBeUndefined();
  });

  it('rejects a factor that is not a number even when the others are', () => {
    expect(parseAreaExpression('10 x abc')).toBeUndefined();
  });

  it('drops empty factors from a trailing or doubled operator', () => {
    expect(parseAreaExpression('10*')).toBe(10);
    expect(parseAreaExpression('10**2')).toBe(20);
  });

  it('returns undefined when only operators were typed', () => {
    expect(parseAreaExpression('***')).toBeUndefined();
  });

  it('keeps full precision rather than rounding', () => {
    expect(parseAreaExpression('1,05 x 3')).toBeCloseTo(3.15, 10);
  });
});

describe('normalizeAreaValue', () => {
  it('rounds to one decimal, which is the precision the form stores', () => {
    expect(normalizeAreaValue(3.14159)).toBe(3.1);
    expect(normalizeAreaValue(3.15)).toBe(3.2);
    expect(normalizeAreaValue(3.14)).toBe(3.1);
  });

  it('leaves a value that is already one decimal alone', () => {
    expect(normalizeAreaValue(20)).toBe(20);
    expect(normalizeAreaValue(20.5)).toBe(20.5);
  });

  it('rounds a negative value away from zero at the half', () => {
    expect(normalizeAreaValue(-3.15)).toBe(-3.1);
  });

  it('keeps an area measured in feet exact and rounds others as before (#3231)', () => {
    expect(areaFromSides(30.48, 0.762)).toBe(23.22576);
    expect(areaFromSides(28.8, 0.75)).toBe(21.6);
    expect(areaFromSides(10.33, 1.27)).toBe(13.1);
    expect(normalizeAreaValue(23.22576)).toBe(23.22576);
    expect(normalizeAreaValue(23.22)).toBe(23.2);
  });

  it('passes undefined and non-finite values through as undefined', () => {
    expect(normalizeAreaValue(undefined)).toBeUndefined();
    expect(normalizeAreaValue(Number.NaN)).toBeUndefined();
    expect(normalizeAreaValue(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it('keeps zero, which is a real value and not "unset"', () => {
    expect(normalizeAreaValue(0)).toBe(0);
  });
});

describe('parseAreaValue', () => {
  it('takes a number straight through without parsing it', () => {
    expect(parseAreaValue(20)).toBe(20);
    expect(parseAreaValue(0)).toBe(0);
    expect(parseAreaValue(-5)).toBe(-5);
  });

  it('rejects a non-finite number', () => {
    expect(parseAreaValue(Number.NaN)).toBeUndefined();
    expect(parseAreaValue(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it('parses a string through the expression parser', () => {
    expect(parseAreaValue('10 x 2')).toBe(20);
    expect(parseAreaValue('unsinn')).toBeUndefined();
  });

  it('treats an empty or blank string as no value', () => {
    expect(parseAreaValue('')).toBeUndefined();
    expect(parseAreaValue('   ')).toBeUndefined();
  });

  it('treats undefined as no value', () => {
    expect(parseAreaValue(undefined)).toBeUndefined();
  });
});

describe('parseDimensionValue', () => {
  it('distinguishes "cleared" from "not understood"', () => {
    // null means the user emptied the field; undefined means the input could
    // not be read, and the caller must not overwrite the stored value with it.
    expect(parseDimensionValue('')).toBeNull();
    expect(parseDimensionValue('   ')).toBeNull();
    expect(parseDimensionValue(null)).toBeNull();
    expect(parseDimensionValue('unsinn')).toBeUndefined();
    expect(parseDimensionValue(undefined)).toBeUndefined();
  });

  it('reads a number straight through', () => {
    expect(parseDimensionValue(2.5)).toBe(2.5);
    expect(parseDimensionValue(0)).toBe(0);
  });

  it('rejects a non-finite number', () => {
    expect(parseDimensionValue(Number.NaN)).toBeUndefined();
  });

  it('accepts the German decimal comma', () => {
    expect(parseDimensionValue('2,5')).toBe(2.5);
  });

  it('accepts a negative dimension, unlike an area expression', () => {
    expect(parseDimensionValue('-2.5')).toBe(-2.5);
  });

  it('rejects trailing text, units and malformed separators instead of silently truncating (#3290)', () => {
    expect(parseDimensionValue('2,5 m', 'de-DE')).toBeUndefined();
    expect(parseDimensionValue('12abc', 'en-US')).toBeUndefined();
    expect(parseDimensionValue('10m', 'en-US')).toBeUndefined();
    expect(parseDimensionValue('1.5.2', 'en-US')).toBeUndefined();
    expect(parseDimensionValue('1,2,3', 'en-US')).toBeUndefined();
  });

  it('parses thousands separators and cross-locale decimals identically to parseLocalizedNumber (#3290)', () => {
    expect(parseDimensionValue('1,000', 'en-US')).toBe(1000);
    expect(parseDimensionValue('1,000.5', 'en-US')).toBe(1000.5);
    expect(parseDimensionValue('1,5', 'en-US')).toBe(1.5);
    expect(parseDimensionValue('1.5', 'en-US')).toBe(1.5);

    expect(parseDimensionValue('1.000', 'de-DE')).toBe(1000);
    expect(parseDimensionValue('1.000,5', 'de-DE')).toBe(1000.5);
    expect(parseDimensionValue('1.5', 'de-DE')).toBe(1.5);
    expect(parseDimensionValue('1,5', 'de-DE')).toBe(1.5);

    expect(parseDimensionValue('1 000', 'fr-FR')).toBe(1000);
    expect(parseDimensionValue('1\u202f000', 'fr-FR')).toBe(1000);
    expect(parseDimensionValue('1\u00a0000', 'sv-SE')).toBe(1000);
    expect(parseDimensionValue('1 000,5', 'pt-PT')).toBe(1000.5);
  });
});

describe('findInvalidDimension (#3458)', () => {
  it('allows empty, missing and non-negative values of a parcel or bed', () => {
    expect(findInvalidDimension({ type: 'bed', length_m: '', width_m: 0 }, 'de')).toBeNull();
    expect(findInvalidDimension({ type: 'field', width_m: '12,5' }, 'de')).toBeNull();
  });

  it('names the first unreadable or negative value, the preferred field first', () => {
    const row = { type: 'bed' as const, length_m: '12abc', width_m: -5 };
    expect(findInvalidDimension(row, 'de')).toEqual({ field: 'length_m', error: 'validation.lengthNotANumber' });
    expect(findInvalidDimension(row, 'de', 'width_m')).toEqual({ field: 'width_m', error: 'validation.widthNonNegative' });
    expect(findInvalidDimension(row, 'de', 'name')?.field).toBe('length_m');
  });

  it('requires a location value to be positive, as the phone form does', () => {
    expect(findInvalidDimension({ type: 'location', length_m: 0 }, 'de'))
      .toEqual({ field: 'length_m', error: 'validation.locationDimensionPositive' });
    expect(findInvalidDimension({ type: 'location', width_m: 'abc' }, 'de'))
      .toEqual({ field: 'width_m', error: 'validation.widthNotANumber' });
  });
});
