import { strToU8, zipSync } from 'fflate';
import { isSafeEntryName, safeUnzip, SafeUnzipError, type SafeUnzipLimits } from '../utils/safeUnzip';

const LIMITS: SafeUnzipLimits = { maxEntries: 2, maxEntryBytes: 16, maxTotalBytes: 24 };

const rejection = (data: Uint8Array, limits = LIMITS): SafeUnzipError | null => {
  try {
    safeUnzip(data, limits);
    return null;
  } catch (error) {
    return error as SafeUnzipError;
  }
};

describe('safeUnzip', () => {
  it('extracts an archive within its limits', () => {
    const files = safeUnzip(zipSync({ 'a.csv': strToU8('x,y') }), LIMITS);
    expect(Object.keys(files)).toEqual(['a.csv']);
  });

  it.each([
    ['too many entries', { 'a.csv': strToU8('1'), 'b.csv': strToU8('2'), 'c.csv': strToU8('3') }],
    ['an entry that is too large', { 'a.csv': strToU8('x'.repeat(17)) }],
    ['too many bytes in total', { 'a.csv': strToU8('x'.repeat(13)), 'b.csv': strToU8('x'.repeat(13)) }],
  ])('rejects %s before inflating it', (_case, entries) => {
    expect(rejection(zipSync(entries))?.code).toBe('too_large');
  });

  it('rejects names that differ only in case as duplicates', () => {
    expect(rejection(zipSync({ 'A.csv': strToU8('1'), 'a.csv': strToU8('2') }))?.code).toBe('duplicate_entry');
  });

  it('rejects an entry the container does not expect', () => {
    const error = rejection(zipSync({ 'a.txt': strToU8('1') }), { ...LIMITS, allowEntry: name => name.endsWith('.csv') });
    expect(error).toMatchObject({ code: 'unexpected_entry', entry: 'a.txt' });
  });

  it('reports a damaged archive as invalid', () => {
    expect(rejection(strToU8('PK\u0003\u0004 broken'))?.code).toBe('invalid');
  });

  it.each(['../a.csv', 'a/../../b.csv', '/etc/passwd', 'C:/a.csv', 'a\\b.csv', 'a\u0000.csv', './a.csv', 'a//b.csv', ''])(
    'treats %j as unsafe', (name) => {
      expect(isSafeEntryName(name)).toBe(false);
    },
  );

  it.each(['a.csv', 'xl/worksheets/sheet1.xml', 'Pictures/', 'Kulturen – Übersicht.csv'])('accepts %j', (name) => {
    expect(isSafeEntryName(name)).toBe(true);
    expect(rejection(zipSync({ [name.endsWith('/') ? `${name}x` : name]: strToU8('1') }), {
      ...LIMITS, maxEntries: 4,
    })).toBeNull();
  });

  it('rejects a traversal entry in an archive', () => {
    expect(rejection(zipSync({ '../a.csv': strToU8('1') }))).toMatchObject({ code: 'unexpected_entry', entry: '../a.csv' });
  });
});
