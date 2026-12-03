import { unzipSync, type Unzipped } from 'fflate';

/**
 * Bounded extraction of an uploaded ZIP container (ODS, XLSX or an archive of
 * CSV files). The declared sizes are checked before anything is inflated, and
 * fflate inflates into a buffer of the declared size, so a forged header
 * cannot allocate more than the limits allow.
 */
export interface SafeUnzipLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  /** Return false to reject an entry that is not expected in this container. */
  allowEntry?: (name: string) => boolean;
}

export type SafeUnzipErrorCode = 'invalid' | 'too_large' | 'unexpected_entry' | 'duplicate_entry';

export class SafeUnzipError extends Error {
  readonly code: SafeUnzipErrorCode;
  readonly entry?: string;

  constructor(code: SafeUnzipErrorCode, entry?: string) {
    super(`ZIP archive rejected: ${code}${entry ? ` (${entry})` : ''}`);
    this.code = code;
    this.entry = entry;
  }
}

export const SPREADSHEET_ZIP_LIMITS: SafeUnzipLimits = {
  maxEntries: 512,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 128 * 1024 * 1024,
};

/** Rejects absolute paths, traversal, backslashes and control characters. */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.length > 255 || name.startsWith('/') || name.includes('\\')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name) || /^[A-Za-z]:/.test(name)) return false;
  return name.split('/').every((part, index, parts) => (
    part !== '..' && part !== '.' && (part !== '' || index === parts.length - 1)
  ));
}

export function safeUnzip(data: Uint8Array, limits: SafeUnzipLimits): Unzipped {
  const seen = new Set<string>();
  let entries = 0;
  let total = 0;
  let files: Unzipped;
  try {
    files = unzipSync(data, {
      filter(file) {
        const key = file.name.normalize('NFC').toLowerCase();
        if (seen.has(key)) throw new SafeUnzipError('duplicate_entry', file.name);
        seen.add(key);
        entries += 1;
        total += file.originalSize;
        if (entries > limits.maxEntries || file.originalSize > limits.maxEntryBytes
          || total > limits.maxTotalBytes) {
          throw new SafeUnzipError('too_large');
        }
        if (!isSafeEntryName(file.name) || (limits.allowEntry && !limits.allowEntry(file.name))) {
          throw new SafeUnzipError('unexpected_entry', file.name);
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof SafeUnzipError) throw error;
    throw new SafeUnzipError('invalid');
  }
  return files;
}
